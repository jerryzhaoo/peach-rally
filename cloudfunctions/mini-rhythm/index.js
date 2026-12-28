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

/**
 * mini-rhythm 云函数
 * action:
 *   - saveProfile  { nickname, avatarUrl }  保存用户资料（首次自动建用户）
 *   - getProfile   {}                      拉自己的资料
 *   - submitRound  { roundId, day, trainMs, finishedAt } 上报一次打卡（幂等）
 *   - getMyStats   {}                      我的打卡汇总
 *   - board        { rank }                排行榜（预留，本期不开放入口）
 */
exports.main = async (event, context) => {
  const { OPENID } = cloud.getWXContext();
  const { action } = event || {};
  if (!OPENID) return { code: 401, message: 'unauthenticated' };

  try {
    switch (action) {
      case 'saveProfile': return await saveProfile(OPENID, event);
      case 'getProfile': return await getProfile(OPENID);
      case 'getAvatarUrl': return await getAvatarUrl(OPENID);
      case 'submitRound': return await submitRound(OPENID, event);
      case 'getMyStats': return await getMyStats(OPENID);
      case 'board': return await board(event);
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
 * 上报一次训练完成 —— 按天聚合，一天一条记录。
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
      trainMs: ms,                       // 当天累计训练时长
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

async function board({ rank }) {
  // 预留：rank 0=日 1=周 2=月 3=连续。本期榜单入口隐藏，先返回空。
  return { code: 0, data: { rows: [] } };
}

