const cloud = require('wx-server-sdk');
const cloudbase = require('@cloudbase/node-sdk');

/**
 * 凭证注入：
 * 这个环境跑在 CBF（CloudBase Function）新后端上，TENCENTCLOUD_RUNENV=CBF 而非 SCF，
 * 而 wx-server-sdk 只在 SCF 环境会自动注入凭证 —— 于是一律报 "missing secretId or secretKey"。
 * 解决：显式从环境变量读取 secretId/secretKey 传给 cloud.init()。
 */
const secretId = process.env.APP_SECRET_ID || '';
const secretKey = process.env.APP_SECRET_KEY || '';

cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV,
  ...(secretId && secretKey ? { secretId, secretKey } : {}),
});

// node-sdk 实例：用于云存储（需要显式指定桶）
const cb = cloudbase.init({
  env: 'net-cod-d2g84lgaf8d936382',
  ...(secretId && secretKey ? { secretId, secretKey } : {}),
});

const db = cloud.database();
const _ = db.command;
// 北京时间日序（和小程序端 checkInDay 保持一致）
const checkInDay = () => Math.floor((Date.now() + 28800000) / 86400000);
const STORAGE_BUCKET = process.env.APP_STORAGE_BUCKET || 'default';

const MAX_ROUNDS_PER_DAY = 50;
const MAX_TRAIN_MS = 90 * 1000; // single track is 60s; allow 1.5x
// 提醒扫描：触发器每 5 分钟一次，时间选择也是 5 分钟粒度。
// 只捞「已到点」的记录（留 30s 容差），过期线要大于扫描间隔才不会漏发。
const REMINDER_SCAN_INTERVAL_MS = 5 * 60 * 1000;
const REMINDER_LOOKAHEAD_MS = 30 * 1000;
const REMINDER_EXPIRE_MS = REMINDER_SCAN_INTERVAL_MS * 4;
const REMINDER_TEMPLATE_ID = process.env.APP_REMINDER_TEMPLATE_ID || 'hU4CvfH4_4nj0rOvc6QzFkljH1BoFM52mlOn8sYVvqU';
const REMINDER_PAGE = 'pages/home/index';
// 订阅消息点击后打开的小程序版本：developer 开发版 / trial 体验版 / formal 正式版
const MP_STATE = process.env.APP_MP_STATE || 'developer';

/**
 * mini-rhythm 云函数
 * action:
 *   - saveProfile  { nickname, avatarUrl }  保存用户资料（首次自动建用户）
 *   - getProfile   {}                      拉自己的资料
 *   - submitRound  { roundId, day, trainMs, finishedAt } 上报一次打卡（幂等）
 *   - getMyStats   {}                      我的打卡汇总
 *   - getUnlocks   {}                      我的永久解锁曲目与 7 天活动进度（跨设备权威）
 *   - claimTrack   { num, claimId }         连续打卡满 7 天指定 1 首永久免费（服务端校验，幂等）
 *   - board        { rank }                排行榜（预留，本期不开放入口）
 *   - saveReminder / cancelReminder / cancelAllReminders  一次性订阅提醒
 *   - 定时触发器（无 OPENID 的调用）：发送到点的订阅消息
 */
exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext();
  const { action } = event || {};
  // 定时触发器：没有 OPENID 且不是业务 action。
  // 控制台/CLI 建的 timer 触发器 event 格式不固定（标准 SCF 会带 Type: 'Timer'），
  // 按「无用户上下文 + 无 action」兜底，避免触发参数没配好就发不出去。
  if (!OPENID && !action) {
    try {
      return { code: 0, data: await sendDueReminders() };
    } catch (err) {
      console.error('reminder tick error', err && err.message);
      return { code: 500, message: (err && err.message) || 'reminder tick error' };
    }
  }
  if (!OPENID) return { code: 401, message: 'unauthenticated' };

  try {
    switch (action) {
      case 'saveProfile': return await saveProfile(OPENID, event);
      case 'getProfile': return await getProfile(OPENID);
      case 'getAvatarUrl': return await getAvatarUrl(OPENID);
      case 'submitRound': return await submitRound(OPENID, event);
      case 'getMyStats': return await getMyStats(OPENID);
      case 'getUnlocks': return await getUnlocks(OPENID);
      case 'claimTrack': return await claimTrack(OPENID, event);
      case 'board': return await board(event);
      case 'saveReminder': return await saveReminder(OPENID, event);
      case 'cancelReminder': return await cancelReminder(OPENID, event);
      case 'cancelAllReminders': return await cancelAllReminders(OPENID);
      default: return { code: 400, message: 'unknown action' };
    }
  } catch (err) {
    console.error('mini-rhythm error', action, err && err.message, err && err.errCode);
    return { code: 500, message: (err && err.message) || 'server error', errCode: err && err.errCode, stack: (err && err.stack || '').slice(0, 600) };
  }
};

/** 确保用户存在；返回 users 文档 */
async function ensureUser(openid) {
  const users = db.collection('users');
  const found = await users.where({ openid }).limit(1).get();
  if (found.data.length) {
    const first = found.data[0];
    // PG 环境的文档主键字段可能是 _id 或 id，两种都兼容
    return { id: first._id || first.id, doc: first };
  }
  const payload = {
    openid,
    nickname: '',
    avatarUrl: '',
    createdAt: db.serverDate(),
    updatedAt: db.serverDate(),
  };
  const added = await users.add({ data: payload });
  return { id: added._id || added.id, doc: { ...payload } };
}

async function saveProfile(openid, { nickname, avatarUrl }) {
  const name = String(nickname || '').trim().slice(0, 20);
  if (!name) return { code: 400, message: 'nickname required' };
  // 头像：云存储 fileID，或 chooseAvatar 的临时路径也可先存下来
  const url = typeof avatarUrl === 'string' ? avatarUrl.slice(0, 300) : '';
  const user = await ensureUser(openid);
  const patch = { nickname: name, avatarUrl: url, updatedAt: db.serverDate() };
  if (user.id) {
    // 用 doc(id).update() 而非 where().update()：后者在 PG 环境下语义受限且易静默失败
    await db.collection('users').doc(user.id).update({ data: patch });
  } else {
    await db.collection('users').add({ data: { openid, ...patch } });
  }
  return { code: 0, data: { nickname: name, avatarUrl: url } };
}

async function getProfile(openid) {
  const u = await ensureUser(openid);
  return { code: 0, data: { nickname: u.doc.nickname || '', avatarUrl: u.doc.avatarUrl || '' } };
}

/**
 * 用云端存的 fileID 换取临时 http 链接。
 * 小程序端 <image src="cloud://..."> 每次渲染都要走云存储解析，会有 1~2 秒空白；
 * 换成临时链接后图片本体直接加载，秒开。
 */
async function getAvatarUrl(openid) {
  const u = await ensureUser(openid);
  const fileId = u.doc.avatarUrl || '';
  if (!fileId || !fileId.startsWith('cloud://')) {
    return { code: 0, data: { avatarUrl: fileId, fileId } };
  }
  try {
    const res = await cloud.getTempFileURL({ fileList: [fileId] });
    const item = res && res.fileList && res.fileList[0];
    return { code: 0, data: { avatarUrl: (item && item.tempFileURL) || '', fileId } };
  } catch (e) {
    console.error('getAvatarUrl error', e && e.message);
    return { code: 0, data: { avatarUrl: '', fileId } };
  }
}


/**
 * 上报一次作战完成 —— 按天聚合，一天一条记录。
 * 集合 daily: { openid, day, rounds, trainMs, firstAt, lastAt, updatedAt }
 * 幂等键 = day：同一天重复上报会累加，因此客户端需带 roundId 做去重。
 */
async function submitRound(openid, { roundId, day, trainMs, finishedAt }) {
  const rid = String(roundId || '');
  if (!rid) return { code: 400, message: 'roundId required' };
  const today = Number(day);
  if (!Number.isInteger(today)) return { code: 400, message: 'day required' };
  const ms = Number(trainMs) || 0;
  if (ms < 0 || ms > MAX_TRAIN_MS) return { code: 400, message: 'trainMs out of range' };

  const daily = db.collection('daily');

  // 幂等：同一天已经上报过同一个 roundId 就不重复累加
  // （客户端本地用 roundId 去重，云端用「该日已处理的 roundId 集合」判断）
  const existing = await daily.where({ openid, day: today }).limit(1).get();
  const doc = existing.data[0];

  if (doc) {
    const seen = Array.isArray(doc.roundIds) ? doc.roundIds : [];
    if (seen.indexOf(rid) >= 0) return { code: 0, data: { duplicated: true } };
    if ((doc.rounds || 0) >= MAX_ROUNDS_PER_DAY) {
      return { code: 429, message: 'daily limit reached' };
    }
    // 只保留最近 50 个 roundId，用于幂等判断，避免数组无限增长
    const nextIds = seen.concat(rid).slice(-50);
    await daily.doc(doc._id).update({
      data: {
        rounds: (doc.rounds || 0) + 1,
        trainMs: (doc.trainMs || 0) + ms,
        lastAt: Number(finishedAt) || Date.now(),
        roundIds: nextIds,
        updatedAt: db.serverDate(),
      },
    });
    return { code: 0, data: { saved: true, rounds: (doc.rounds || 0) + 1 } };
  }

  await daily.add({
    data: {
      openid,
      day: today,                        // 北京时间日序
      rounds: 1,                         // 当天完成次数
      trainMs: ms,                       // 当天累计作战时长
      firstAt: Number(finishedAt) || Date.now(),
      lastAt: Number(finishedAt) || Date.now(),
      roundIds: [rid],                   // 已处理的 roundId（幂等用，保留最近 50 个）
      updatedAt: db.serverDate(),         // 服务端接收时间（审计用）
    },
  });
  return { code: 0, data: { saved: true, rounds: 1 } };
}

async function getMyStats(openid) {
  // 日聚合表：一天一条，数据量小，全量返回即可
  const res = await db.collection('daily').where({ openid }).get();
  const byDay = {};
  for (const r of res.data) {
    byDay[r.day] = { rounds: r.rounds || 0, trainMs: r.trainMs || 0 };
  }
  return { code: 0, data: { byDay, total: res.data.length } };
}

/* ============ 连续打卡奖励：永久解锁曲目（按 openid，跨设备有效） ============ */

const STREAK_GOAL = 7;
const TRACK_NUM = /^(0[1-9]|1[0-2])$/;

/** users 文档里的奖励字段：unlockedTracks / streakCycleStart */
function unlockFields(doc) {
  return {
    permanentNums: Array.isArray(doc && doc.unlockedTracks)
      ? doc.unlockedTracks.filter(n => TRACK_NUM.test(String(n))).map(String) : [],
    cycleStart: Number.isInteger(doc && doc.streakCycleStart) ? doc.streakCycleStart : 0,
  };
}

/** 服务端复核连续打卡天数：以 daily 集合为准，且不能越过本轮活动起点 */
async function streakSince(openid, startDay = 0) {
  const res = await db.collection('daily').where({ openid }).limit(400).get();
  const days = new Set(res.data.filter(item => (item.rounds || 0) > 0).map(item => item.day));
  let day = checkInDay();
  if (!days.has(day)) day -= 1;
  let count = 0;
  while (day >= startDay && days.has(day)) { count += 1; day -= 1; }
  return count;
}

async function unlockSnapshot(openid, user) {
  const u = user || await ensureUser(openid);
  const fields = unlockFields(u.doc);
  return { ...fields, id: u.id, doc: u.doc,
    streak: await streakSince(openid, fields.cycleStart) };
}

async function getUnlocks(openid) {
  const s = await unlockSnapshot(openid);
  return { code: 0, data: {
    permanentNums: s.permanentNums, cycleStart: s.cycleStart, streak: s.streak,
  } };
}

/**
 * 指定一首曲目永久免费。服务端校验连续 7 天，领取后把活动起点重置为当天，
 * 因此一轮只能领一次；claimId 保证网络重试幂等。
 */
async function claimTrack(openid, { num, claimId }) {
  const n = String(num || '');
  const cid = String(claimId || '').slice(0, 64);
  if (!TRACK_NUM.test(n)) return { code: 400, message: 'invalid track' };
  if (!cid) return { code: 400, message: 'claimId required' };

  const u = await ensureUser(openid);
  const fields = unlockFields(u.doc);
  const done = () => ({ code: 0, data: {
    permanentNums: fields.permanentNums, cycleStart: fields.cycleStart, duplicated: true,
  } });
  // 幂等重放或已解锁过的曲目，直接返回成功，客户端队列不会卡住
  if ((u.doc && u.doc.lastClaimId === cid) || fields.permanentNums.includes(n)) return done();

  const streak = await streakSince(openid, fields.cycleStart);
  if (streak < STREAK_GOAL) return { code: 403, message: 'streak not reached' };

  const today = checkInDay();
  const nextNums = fields.permanentNums.concat(n);
  const patch = {
    unlockedTracks: nextNums,
    streakCycleStart: today,
    lastClaimId: cid,
    lastClaimAt: db.serverDate(),
    updatedAt: db.serverDate(),
  };
  if (u.id) await db.collection('users').doc(u.id).update({ data: patch });
  else await db.collection('users').add({ data: { openid, ...patch } });
  return { code: 0, data: {
    permanentNums: nextNums, cycleStart: today,
    streak: await streakSince(openid, today),
  } };
}

async function board({ rank }) {
  // 预留：rank 0=日 1=周 2=月 3=连续。本期榜单入口隐藏，先返回空。
  return { code: 0, data: { rows: [] } };
}

/* ================= 一次性订阅提醒 ================= */

let remindersReady = false;
async function ensureRemindersCollection() {
  if (remindersReady) return;
  try { await db.createCollection('reminders'); } catch (err) { /* 已存在时忽略 */ }
  remindersReady = true;
}

const pad2 = value => String(value).padStart(2, '0');
function formatReminderTime(ts) {
  const d = new Date(ts + 28800000);
  return `${d.getUTCFullYear()}年${d.getUTCMonth() + 1}月${d.getUTCDate()}日 ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

/** 连续打卡天数（截至今天，今天没打卡则从昨天往前数） */
async function streakOf(openid) {
  const res = await db.collection('daily').where({ openid }).limit(400).get();
  const days = new Set(res.data.filter(item => (item.rounds || 0) > 0).map(item => item.day));
  let day = checkInDay();
  if (!days.has(day)) day -= 1;
  let count = 0;
  while (days.has(day)) { count += 1; day -= 1; }
  return count;
}

/**
 * 保存一条一次性订阅提醒。
 * 同一天最多保留 3 条待发（前端也限制）。
 */
async function saveReminder(openid, { day, time, remindAt }) {
  const dayNum = Number(day);
  const at = Number(remindAt);
  if (!Number.isInteger(dayNum)) return { code: 400, message: 'day required' };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(time || ''))) return { code: 400, message: 'time required' };
  if (!Number.isFinite(at) || at <= Date.now() + 30000) return { code: 400, message: 'remindAt must be in the future' };

  await ensureRemindersCollection();
  const countRes = await db.collection('reminders').where({ openid, day: dayNum, status: 'pending' }).count();
  if (countRes.total >= 3) return { code: 429, message: '每天最多保留 3 条待发提醒' };

  const added = await db.collection('reminders').add({
    data: {
      openid,
      day: dayNum,
      time: String(time),
      remindAt: at,
      status: 'pending',
      createdAt: db.serverDate(),
      updatedAt: db.serverDate(),
    },
  });
  return { code: 0, data: { id: added._id || added.id } };
}

async function cancelReminder(openid, { id }) {
  if (!id) return { code: 400, message: 'id required' };
  await ensureRemindersCollection();
  const res = await db.collection('reminders').where({ _id: id, openid, status: 'pending' }).update({
    data: { status: 'cancelled', updatedAt: db.serverDate() },
  });
  return { code: 0, data: { updated: res && res.stats && res.stats.updated || 0 } };
}

async function cancelAllReminders(openid) {
  await ensureRemindersCollection();
  const res = await db.collection('reminders').where({ openid, status: 'pending' }).update({
    data: { status: 'cancelled', updatedAt: db.serverDate() },
  });
  return { code: 0, data: { updated: res && res.stats && res.stats.updated || 0 } };
}

/** 定时触发器：发送到点的订阅消息 */
async function sendDueReminders() {
  await ensureRemindersCollection();
  const now = Date.now();
  const due = await db.collection('reminders').where({ status: 'pending', remindAt: _.lte(now + REMINDER_LOOKAHEAD_MS) }).limit(50).get();
  const result = { due: due.data.length, sent: 0, failed: 0, skipped: 0 };

  for (const item of due.data) {
    const id = item._id || item.id;
    // 超过过期线（远大于 5 分钟扫描间隔）的旧提醒不再补发
    if (item.remindAt < now - REMINDER_EXPIRE_MS) {
      await db.collection('reminders').doc(id).update({ data: { status: 'expired', updatedAt: db.serverDate() } });
      result.skipped += 1;
      continue;
    }
    try {
      // 当天已经练过并同步，就不再打扰
      const done = await db.collection('daily').where({ openid: item.openid, day: item.day }).limit(1).get();
      if (done.data.length && (done.data[0].rounds || 0) > 0) {
        await db.collection('reminders').doc(id).update({ data: { status: 'skipped', updatedAt: db.serverDate() } });
        result.skipped += 1;
        continue;
      }
      const streak = await streakOf(item.openid);
      await cloud.openapi.subscribeMessage.send({
        touser: item.openid,
        templateId: REMINDER_TEMPLATE_ID,
        page: REMINDER_PAGE,
        data: {
          thing1: { value: '提肛大作战' },
          time2: { value: formatReminderTime(item.remindAt) },
          number18: { value: String(streak) },
        },
        miniprogramState: MP_STATE,
      });
      await db.collection('reminders').doc(id).update({ data: { status: 'sent', sentAt: db.serverDate() } });
      result.sent += 1;
    } catch (err) {
      result.failed += 1;
      await db.collection('reminders').doc(id).update({
        data: {
          status: 'failed',
          error: String((err && err.message) || err).slice(0, 200),
          errCode: (err && (err.errCode || err.errcode)) || 0,
          updatedAt: db.serverDate(),
        },
      });
      console.error('send reminder failed', id, err && err.message, err && err.errCode);
    }
  }
  return result;
}


