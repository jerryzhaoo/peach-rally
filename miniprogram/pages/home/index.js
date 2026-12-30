import { actions, tracks, chart, cue, cuePulse, visibleNotes, sparkAngles, mixVersion, previewNotes } from './rhythm'
import { trackFileIds } from './playlist'
import { createPracticeClock, restorePractice, splitPractice } from './practice'
import { readThemeMode, resolveTheme, themeModes } from './theme'
import { createCueSound, defaultSound, readSound } from './sound'
import { calendarModes, checkInCalendar, checkInDay, countCheckIns, monthOffset, restoreDailyPractice, streakDays, STREAK_GOAL, weekLabels } from './calendar'
import { personalScores, rankCategories, sampleBoard } from './leaderboard'
import { defaultProfile, isLoggedIn, nicknameLimit, readProfile } from './profile'
import { defaultReminder, nextReminder, readReminder, reminderDue, reminderAt, reminderDayLabel, reminderPresets } from './reminder'
const { envId, storageBucket, bucketId, reminderTemplateId, rewardedAdUnitId } = require('../../config')
const cloudEnabled = Boolean(envId) && typeof wx !== 'undefined' && wx.cloud
// 调用云函数：cloudEnabled 为 false 时返回 null（离线模式）
const callCloud = (action, data = {}) => new Promise((resolve, reject) => {
  if (!cloudEnabled) return resolve(null)
  wx.cloud.callFunction({
    name: 'mini-rhythm',
    data: { action, ...data },
    success: res => {
      const r = res.result
      if (r && r.code === 0) resolve(r.data)
      else reject(new Error(r && r.message || 'cloud error'))
    },
    fail: reject,
  })
})
const practiceKey = 'peach-rhythm-practice-ms'
const dailyKey = 'peach-rhythm-practice-by-day'
const countsKey = 'peach-rhythm-counts-by-day'
// 同步结构版本：云端存储结构变化时递增，触发本机历史记录重新上报
const SYNC_VERSION = 2
const themeKey = 'peach-rhythm-theme'
const soundKey = 'peach-rhythm-cue-sound'
const profileKey = 'peach-rhythm-profile'
const reminderKey = 'peach-rhythm-training-reminder'
const unlockKey = 'peach-rhythm-unlocked-tracks'
const streakKey = 'peach-rhythm-streak-reward'
const claimsKey = 'peach-rhythm-pending-claims'
// 连续打卡奖励：{ cycleStart: 本轮起点日序, permanentNums: 已永久解锁的曲目编号 }
const readClaims = () => {
  try {
    const saved = wx.getStorageSync(claimsKey)
    return Array.isArray(saved) ? saved : []
  } catch { return [] }
}
const readStreak = () => {
  try {
    const saved = wx.getStorageSync(streakKey)
    return {
      cycleStart: Number.isInteger(saved?.cycleStart) ? saved.cycleStart : 0,
      permanentNums: Array.isArray(saved?.permanentNums) ? saved.permanentNums : [],
    }
  } catch { return { cycleStart: 0, permanentNums: [] } }
}
const uid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
  const n = Math.floor(Math.random() * 16)
  return (c === 'x' ? n : (n & 3) | 8).toString(16)
})
const initial = {
  status: 'ready', phase: '准备', hint: '跟着节奏轻夹、放松，不用点屏幕。',
  clock: '00:00', progress: 0, lane: -1, notes: previewNotes, remaining: '', actionProgress: 0,
  pulses: [], combo: 0, comboBursts: [], holdSparks: [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((deg, i) => ({ deg, delay: (i * 0.055).toFixed(2) })), sheetOpen: false,
  section: '', prep: '', feedback: '',
}
const clockText = seconds => {
  const { minutes, seconds: rest } = splitPractice(Math.floor(Math.max(0, seconds)))
  return `${String(minutes).padStart(2, '0')}:${rest}`
}
// 歌单分类：免费最前，难度与免费可重叠，最后是全部
const sheetCats = [
  { id: 'free', name: '免费' },
  { id: 'low', name: '低难度' },
  { id: 'medium', name: '中难度' },
  { id: 'high', name: '高难度' },
  { id: 'all', name: '全部' },
]
// 每日轮换：按北京时间日序从 daily 池挑当天免费的那几首
const DAILY_FREE_COUNT = 1
const dailyPool = tracks.filter(t => t.unlock === 'daily')
const todayFreeNums = day => dailyPool.length
  ? Array.from({ length: Math.min(DAILY_FREE_COUNT, dailyPool.length) },
      (_, i) => dailyPool[(day + i) % dailyPool.length].num)
  : []
// 解锁记录按曲目编号存，跨日自动失效；看一次视频只解锁点的那一首
const readUnlocked = day => {
  try {
    const saved = wx.getStorageSync(unlockKey)
    return saved && saved.day === day && Array.isArray(saved.nums) ? saved.nums : []
  } catch { return [] }
}
const unlockState = () => {
  const day = checkInDay()
  return { day, unlockedNums: readUnlocked(day), freeNums: todayFreeNums(day),
    permanentNums: readStreak().permanentNums }
}
const canPlay = (track, state) =>
  track.unlock === 'free' || state.freeNums.includes(track.num) ||
  state.unlockedNums.includes(track.num) || (state.permanentNums || []).includes(track.num)
// 常驻免费 > 永久免费 > 今日轮换免费 > 已解锁单曲 > 其他轮换 > 需解锁
const sheetRank = (item, state) =>
  item.unlock === 'free' ? 0 : (state.permanentNums || []).includes(item.num) ? 1
    : state.freeNums.includes(item.num) ? 2 : state.unlockedNums.includes(item.num) ? 3
      : item.unlock === 'daily' ? 4 : 5
const sheetTracksFor = (cat, state = { freeNums: [], unlockedNums: [], permanentNums: [] }) => tracks
  .map((item, index) => {
    const isFree = item.unlock === 'free'
    const isPermanent = (state.permanentNums || []).includes(item.num)
    const isToday = state.freeNums.includes(item.num)
    const isUnlocked = state.unlockedNums.includes(item.num)
    const key = isFree ? 'free' : isPermanent ? 'permanent' : isToday ? 'today'
      : isUnlocked ? 'unlocked' : 'locked'
    const stateLabel = isFree ? '常驻免费' : isPermanent ? '永久免费'
      : isToday ? '今日免费 · 轮换' : isUnlocked ? '今日已解锁' : '看视频解锁'
    return { ...item, index, state: key, stateLabel }
  })
  .filter(item => cat === 'all' ||
    (cat === 'free' ? item.unlock === 'free' || state.freeNums.includes(item.num) ||
      (state.permanentNums || []).includes(item.num) : item.difficulty === cat))
  .sort((a, b) => sheetRank(a, state) - sheetRank(b, state))

const burstWords = ['漂亮', '冲呀', '稳住', '连击', '火力', '好样']
const burstSlots = ['left', 'mid', 'right']
let burstSeq = 0
function makeBurst(combo) {
  return {
    id: ++burstSeq,
    combo,
    slot: burstSlots[Math.floor(Math.random() * burstSlots.length)],
    style: 1 + Math.floor(Math.random() * 4),
    word: burstWords[Math.floor(Math.random() * burstWords.length)],
  }
}

Page({
  data: {
    ...initial, tracks, actions, track: 0, tab: 0, rank: 0, muted: false,
    totalClock: clockText(tracks[0].duration),
    sheetCats, sheetCat: 'free', sheetTracks: [], unlockedCount: 0, sheetFoot: '',
    streakLabel: '', streakReady: false,
    statusBarHeight: 20, navHeight: 44, safeBottom: 0, trainingHeight: 600,
    theme: 'night', themeMode: 'auto', themeModes, sound: defaultSound,
    reminder: defaultReminder, trainingDue: false, calendarAvailable: false, reminderMessage: '', addingReminderCalendar: false,
    reminderSummary: '', reminderChip: '', reminderSheet: false, reminderDay: 0, reminderDraftTime: '20:30',
    reminderPresets, reminderSheetMessage: '', reminderSubscribing: false, reminderPending: [],
    profile: defaultProfile, profileDraft: defaultProfile, profileFileId: '', nicknameLimit, profileMessage: '', editingProfile: false,
    loginOpen: false,
    online: cloudEnabled, syncLabel: '', board: [],
    calendarModes, weekLabels, calendarMode: 'month', calendarOffset: 0, calendarUnit: '月',
    calendarSelected: null, calendar: { period: '', checkedDays: 0, rounds: 0, cells: [], duration: splitPractice(0) },
    todayCount: 0, personalScore: 0, rankCategories, sampleRows: sampleBoard(0),
    tabs: [{ name: '作战', icon: 'wave' }, { name: '打卡', icon: 'calendar' }, { name: '榜单', icon: 'trophy', hidden: true }, { name: '设置', icon: 'settings' }],
  },
  onLoad() {
    try {
      const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      const sb = sys.statusBarHeight || 20
      const sh = sys.screenHeight || sys.windowHeight || 667
      const safeBottom = (sys.safeAreaInsets && sys.safeAreaInsets.bottom) || 0
      // shell 从屏幕顶部开始（nav 是 fixed 不占文档流），padding-top 在 border-box 内部推内容
      // 所以 shell 高度只需扣掉底部 tabbar(60)，nav 占用通过 padding-top 在盒内消化
      this.setData({ statusBarHeight: sb, safeBottom, trainingHeight: sh - 80 })
    } catch {}
    this.themeMode = 'auto'
    try { this.themeMode = readThemeMode(wx.getStorageSync(themeKey)) } catch {}
    try { this.setData({ sound: readSound(wx.getStorageSync(soundKey)) }) } catch {}
    try { this.setData({ reminder: readReminder(wx.getStorageSync(reminderKey)) }) } catch {}
    this.setData({ calendarAvailable: typeof wx.addPhoneRepeatCalendar === 'function' })
    try {
      const profile = readProfile(wx.getStorageSync(profileKey))
      this.setData({ profile, profileDraft: profile })
      // 缓存里没有头像链接时，向云端换取临时 http 链接（图片本体，秒开）
      if (profile.nickname && !profile.avatarUrl) this.refreshAvatarUrl()
    } catch {}
    this.refreshTheme()
    this.logs = wx.getStorageSync('peach-rhythm-log') || []
    this.dailyPractice = restoreDailyPractice(wx.getStorageSync(dailyKey), countCheckIns(this.logs.map(log => log.day)))
    // 本机每日次数（与云端 daily 表同口径）
    // dailyCounts 一律用普通对象（countCheckIns 返回的是 Map，后面按对象读写）
    this.dailyCounts = wx.getStorageSync(countsKey) || Object.fromEntries(countCheckIns(this.logs.map(log => log.day)))
    this.savedPractice = restorePractice(wx.getStorageSync(practiceKey), this.logs.length)
    this.practiceClock = createPracticeClock(this.savedPractice)
    this.device = wx.getStorageSync('peach-rhythm-device') || uid()
    wx.setStorageSync('peach-rhythm-device', this.device)
    this.refresh()
    this.refreshUnlock()
  },
  onShow() {
    this.refreshUnlock()
    this.refreshTheme()
    this.refreshReminder()
    clearInterval(this.themeTimer)
    this.themeTimer = setInterval(() => {
      this.refreshTheme()
      if (this.logs && this.calendarDay !== checkInDay()) { this.refresh(); this.refreshUnlock() }
      this.refreshReminder()
    }, 1000)
    if (this.logs) { this.refresh(); this.sync() }
    // 开启右上角菜单的「分享给好友 / 分享朋友圈」按钮
    wx.showShareMenu({ withShareTicket: false, menus: ['shareAppMessage', 'shareTimeline'] })
  },
  onHide() { clearInterval(this.themeTimer); this.pause() },
  // 右上角「···」菜单：转发好友
  onShareAppMessage() {
    return {
      title: '提肛大作战 · 跟着节拍练盆底肌',
      path: '/pages/home/index',
      imageUrl: '/assets/share-card.jpg',
    }
  },
  // 右上角「···」菜单：分享朋友圈
  onShareTimeline() {
    return {
      title: '提肛大作战 · 跟着节拍练盆底肌',
      query: '',
      imageUrl: '/assets/share-card.jpg',
    }
  },
  onUnload() {
    clearInterval(this.themeTimer)
    this.dispose()
    Promise.resolve(this.cueSound?.close()).catch(() => {})
    this.cueSound = null
  },
  refreshTheme() {
    const themeMode = this.themeMode || 'auto'
    const theme = resolveTheme(themeMode)
    if (this.appliedTheme !== theme) {
      this.appliedTheme = theme
      wx.setNavigationBarColor({
        frontColor: theme === 'day' ? '#000000' : '#ffffff',
        backgroundColor: theme === 'day' ? '#fffcf8' : '#141022',
      })
    }
    if (themeMode !== this.data.themeMode || theme !== this.data.theme) {
      this.setData({ theme, themeMode })
    }
  },
  chooseTheme(event) {
    this.themeMode = readThemeMode(event.currentTarget.dataset.mode)
    try { wx.setStorageSync(themeKey, this.themeMode) } catch {}
    this.refreshTheme()
  },
  refreshReminder() {
    const trainingDue = !this.data.todayCount && reminderDue(this.data.reminder)
    const now = Date.now()
    const today = checkInDay()
    const pending = (this.data.reminder.subscriptions || []).slice().sort((a, b) => a.remindAt - b.remindAt)
    const upcoming = pending.filter(item => item.remindAt > now)
    const summary = pending.length
      ? (upcoming.length
        ? `待发提醒：${upcoming.map(item => reminderDayLabel(item.day, item.time, today)).join('、')}`
        : '待发提醒已过期，可重新订阅')
      : ''
    const chip = upcoming.length ? reminderDayLabel(upcoming[0].day, upcoming[0].time, today) : ''
    const patch = {}
    if (this.data.trainingDue !== trainingDue) patch.trainingDue = trainingDue
    if (this.data.reminderSummary !== summary) patch.reminderSummary = summary
    if (this.data.reminderChip !== chip) patch.reminderChip = chip
    if (Object.keys(patch).length) this.setData(patch)
  },
  saveReminder(next) {
    const reminder = readReminder(next)
    try { wx.setStorageSync(reminderKey, reminder) } catch {
      this.setData({ reminderMessage: '无法保存提醒设置，请重试。' })
      return
    }
    this.setData({ reminder, reminderMessage: '' })
    this.refreshReminder()
  },
  toggleReminder() {
    if (!this.data.reminder.enabled) {
      // 开启前先让用户选时间并订阅（或添加手机日历）
      this.openReminderSheet()
      return
    }
    // 关闭：取消云端待发提醒
    callCloud('cancelAllReminders').catch(() => null)
    const reminder = readReminder({ ...this.data.reminder, enabled: false, subscriptions: [] })
    this.saveReminder(reminder)
    this.setData({ reminderMessage: '已关闭每日作战提醒，待发提醒已取消。' })
  },
  openReminder() { this.openReminderSheet() },
  openReminderSheet() {
    const today = checkInDay()
    const now = Date.now()
    const pending = (this.data.reminder.subscriptions || []).filter(item => item.remindAt > now).sort((a, b) => a.remindAt - b.remindAt)
    let day = 0
    let time = this.data.reminder.time
    if (pending.length) {
      day = Math.max(0, Math.min(1, pending[0].day - today))
      time = pending[0].time
    } else if (reminderAt(today, time) <= now + 60000) {
      day = 1
    }
    this.setData({
      reminderSheet: true,
      reminderDay: day,
      reminderDraftTime: time,
      reminderSheetMessage: '',
      reminderSubscribing: false,
      reminderPending: pending.map(item => ({ ...item, label: reminderDayLabel(item.day, item.time, today) })),
    })
  },
  closeReminderSheet() {
    this.setData({ reminderSheet: false, reminderSheetMessage: '' })
  },
  chooseReminderDay(event) {
    this.setData({ reminderDay: Number(event.currentTarget.dataset.day), reminderSheetMessage: '' })
  },
  pickReminderPreset(event) {
    this.setData({ reminderDraftTime: event.currentTarget.dataset.time, reminderSheetMessage: '' })
  },
  chooseReminderTime(event) {
    this.setData({ reminderDraftTime: event.detail.value, reminderSheetMessage: '' })
  },
  reminderDraftTarget() {
    const day = checkInDay() + Number(this.data.reminderDay || 0)
    const time = this.data.reminderDraftTime
    return { day, time, remindAt: reminderAt(day, time) }
  },
  subscribeReminder() {
    if (this.data.reminderSubscribing) return
    const { day, time, remindAt } = this.reminderDraftTarget()
    if (remindAt <= Date.now() + 60000) {
      this.setData({ reminderSheetMessage: '这个时间已经过了，换一个时间或选明天。' })
      return
    }
    const pending = (this.data.reminder.subscriptions || []).filter(item => item.day === day && item.remindAt > Date.now())
    if (pending.length >= 3) {
      this.setData({ reminderSheetMessage: '这一天已经保留 3 条待发提醒了。' })
      return
    }
    if (!cloudEnabled || !reminderTemplateId || typeof wx.requestSubscribeMessage !== 'function') {
      this.setData({ reminderSheetMessage: '当前环境无法订阅微信提醒，可改用手机日历。' })
      return
    }
    this.setData({ reminderSubscribing: true, reminderSheetMessage: '' })
    wx.requestSubscribeMessage({
      tmplIds: [reminderTemplateId],
      success: res => {
        if (res[reminderTemplateId] !== 'accept') {
          this.setData({ reminderSubscribing: false, reminderSheetMessage: '未允许订阅消息，可改用手机日历提醒。' })
          return
        }
        callCloud('saveReminder', { day, time, remindAt })
          .then(data => {
            const id = data && data.id
            if (!id) throw new Error('保存提醒失败')
            const reminder = readReminder({
              ...this.data.reminder,
              enabled: true,
              time,
              subscriptions: [...(this.data.reminder.subscriptions || []), { id, day, time, remindAt }],
            })
            this.saveReminder(reminder)
            this.setData({
              reminderSubscribing: false,
              reminderSheetMessage: `已订阅 ${reminderDayLabel(day, time)} 的微信提醒。`,
              reminderPending: reminder.subscriptions
                .filter(item => item.remindAt > Date.now())
                .sort((a, b) => a.remindAt - b.remindAt)
                .map(item => ({ ...item, label: reminderDayLabel(item.day, item.time) })),
            })
            this.refreshReminder()
          })
          .catch(err => {
            this.setData({ reminderSubscribing: false, reminderSheetMessage: `订阅失败：${(err && err.message) || err}` })
          })
      },
      fail: err => {
        this.setData({ reminderSubscribing: false, reminderSheetMessage: `订阅失败：${(err && err.errMsg) || err}` })
      },
    })
  },
  cancelReminder(event) {
    const id = event.currentTarget.dataset.id
    if (!id) return
    callCloud('cancelReminder', { id })
      .then(() => {
        const reminder = readReminder({ ...this.data.reminder, subscriptions: (this.data.reminder.subscriptions || []).filter(item => item.id !== id) })
        this.saveReminder(reminder)
        this.setData({
          reminderSheetMessage: '已取消这条提醒。',
          reminderPending: reminder.subscriptions
            .filter(item => item.remindAt > Date.now())
            .sort((a, b) => a.remindAt - b.remindAt)
            .map(item => ({ ...item, label: reminderDayLabel(item.day, item.time) })),
        })
      })
      .catch(err => this.setData({ reminderSheetMessage: `取消失败：${(err && err.message) || err}` }))
  },
  addReminderCalendar() {
    const { calendarAvailable, addingReminderCalendar } = this.data
    if (!calendarAvailable || addingReminderCalendar) return
    // 弹窗内按选中的时间添加，否则用已保存的提醒时间
    const time = this.data.reminderSheet ? this.data.reminderDraftTime : this.data.reminder.time
    const startTime = Math.floor(nextReminder(time).getTime() / 1000)
    this.setData({ addingReminderCalendar: true, reminderMessage: '' })
    wx.addPhoneRepeatCalendar({
      title: '每日作战提醒', startTime, endTime: startTime + 60,
      repeatInterval: 'day', alarm: true, alarmOffset: 0,
      success: () => {
        const updated = readReminder({ ...this.data.reminder, enabled: true, time, calendarAdded: true, calendarTime: time })
        this.saveReminder(updated)
        this.setData({
          reminderMessage: `已添加每天 ${time} 的手机日历提醒。`,
          reminderSheetMessage: `已添加每天 ${time} 的手机日历提醒。`,
        })
      },
      fail: () => this.setData({ reminderMessage: '未添加日历提醒，请检查权限后重试。', reminderSheetMessage: '未添加日历提醒，请检查日历权限后重试。' }),
      complete: () => this.setData({ addingReminderCalendar: false }),
    })
  },
  // 未登录时资料卡与铅笔都弹「登录提肛大作战」；登录后仍是原来的资料编辑
  onProfileTap() {
    if (!isLoggedIn(this.data.profile)) return this.openLogin()
    return this.toggleProfileEditor()
  },
  onProfileBannerTap() {
    if (!isLoggedIn(this.data.profile)) this.openLogin()
  },
  toggleProfileEditor() {
    this.setData({ editingProfile: !this.data.editingProfile, profileDraft: { ...this.data.profile }, profileMessage: '' })
  },
  editNickname(event) {
    this.setData({ 'profileDraft.nickname': event.detail.value, profileMessage: '' })
  },
  // 向云端换取头像的临时 http 链接（图片本体秒开），结果写回本地缓存
  refreshAvatarUrl() {
    return callCloud('getAvatarUrl').then(res => {
      const url = res && res.avatarUrl
      if (!url) return null
      const fileId = (res && res.fileId) || ''
      const profile = { ...this.data.profile, avatarUrl: url }
      try { wx.setStorageSync(profileKey, profile) } catch {}
      this.setData({
        profile, profileDraft: { ...this.data.profileDraft, avatarUrl: url },
        profileFileId: fileId || this.data.profileFileId,
      })
      return url
    }).catch(() => null)
  },
  // 微信 chooseAvatar：默认带出微信头像，也可从相册另选；直接上传云存储
  onChooseAvatar(event) {
    const tempPath = event.detail && event.detail.avatarUrl
    if (!tempPath) return
    this.setData({ profileMessage: '' })
    if (!cloudEnabled) {
      // 离线：先用微信临时路径占位
      this.setData({ 'profileDraft.avatarUrl': tempPath })
      return
    }
    this.setData({ profileMessage: '正在上传头像…' })
    const ext = (tempPath.match(/\.(\w+)$/) || [,'png'])[1].toLowerCase()
    const bucket = storageBucket ? `${storageBucket}/` : ''
    const cloudPath = `${bucket}avatars/${Date.now()}-${Math.floor(Math.random() * 1e6)}.${ext}`
    wx.cloud.uploadFile({
      cloudPath,
      filePath: tempPath,
      success: up => {
        // profileDraft.avatarUrl = 临时 http 链接（显示用，秒开）
        // profileFileId = cloud:// fileID（存云端，永久）
        this.setData({ 'profileDraft.avatarUrl': up.fileID, profileFileId: up.fileID, profileMessage: '' })
        wx.cloud.getTempFileURL({
          fileList: [up.fileID],
          success: r => {
            const url = r && r.fileList && r.fileList[0] && r.fileList[0].tempFileURL
            if (url) this.setData({ 'profileDraft.avatarUrl': url })
          },
        })
      },
      fail: err => {
        console.error('avatar upload failed:', err)
        // 上传失败不阻塞保存：回退到微信临时路径（本次会话内有效）
        this.setData({ 'profileDraft.avatarUrl': tempPath, profileFileId: '', profileMessage: '头像暂存本地，保存后生效' })
      },
    })
  },
  // 登录弹窗
  openLogin() {
    this.pause()
    this.setData({ loginOpen: true, profileDraft: { ...this.data.profile }, profileMessage: '' })
  },
  closeLogin() {
    this.setData({ loginOpen: false })
  },
  saveProfile() {
    const draft = this.data.profileDraft
    if (!draft.nickname.trim()) {
      this.setData({ profileMessage: '请输入昵称。' })
      return
    }
    const profile = readProfile(draft)
    const fileId = this.data.profileFileId || ''
    const current = this.data.profile
    const unchanged = current.nickname === profile.nickname && profile.avatarUrl === current.avatarUrl
    // 内容没变就不调云函数，省调用次数
    if (unchanged) {
      this.setData({ profileDraft: { ...profile }, editingProfile: false, loginOpen: false, profileMessage: '' })
      wx.showToast({ title: '没有改动', icon: 'none' })
      return
    }
    this.setData({ profileMessage: '' })
    // 云端存 fileID（永久），本地存临时链接（即时显示）
    const cloudAvatar = fileId || profile.avatarUrl
    callCloud('saveProfile', { nickname: profile.nickname, avatarUrl: cloudAvatar })
      .then(() => {
        try { wx.setStorageSync(profileKey, profile) } catch {}
        this.setData({
          profile, profileDraft: { ...profile }, profileFileId: fileId,
          editingProfile: false, loginOpen: false, profileMessage: '',
        })
        wx.showToast({ title: '已登录', icon: 'success' })
      })
      .catch((e) => {
        console.error('saveProfile failed:', e && (e.message || e))
        this.setData({ profileMessage: `保存失败：${(e && e.message) || e}` })
      })
  },
  saveSound(next) {
    const sound = readSound(next)
    if (!sound.enabled || !sound.volume) this.cueSound?.stop()
    this.setData({ sound })
    try { wx.setStorageSync(soundKey, sound) } catch {}
  },
  toggleCueSound() { this.saveSound({ ...this.data.sound, enabled: !this.data.sound.enabled }) },
  toggleVibration() { this.saveSound({ ...this.data.sound, vibration: !this.data.sound.vibration }) },
  // 音量滑块：点击轨道跳转 + 按住拖动连续调节（位置在首次触摸时缓存，拖动中不重复查询）
  setCueVolume(event) {
    if (this.data.sound.enabled === false) return
    const type = event.type || event.currentTarget.type
    const x = event.detail.x ?? (event.touches && event.touches[0] && event.touches[0].clientX)
    if (x == null) return
    const apply = rect => {
      if (!rect || !rect.width) return
      this.sliderRect = rect
      const pct = Math.max(0, Math.min(100, Math.round((x - rect.left) / rect.width * 100)))
      if (pct !== this.data.sound.volume) this.saveSound({ ...this.data.sound, volume: pct })
    }
    if (this.sliderRect && (type === 'touchmove')) return apply(this.sliderRect)
    wx.createSelectorQuery().select('.settings-slider').boundingClientRect(apply).exec()
  },
  async wakeSound() {
    try {
      if (!this.cueSound) this.cueSound = createCueSound(wx.createWebAudioContext())
      await this.cueSound.wake()
      return this.cueSound
    } catch { return null }
  },
  async previewCueSound() {
    if (!this.data.sound.enabled || !this.data.sound.volume) return
    const cueSound = await this.wakeSound()
    if (!cueSound) return wx.showToast({ title: '当前设备无法试听音效', icon: 'none' })
    if (this.data.tab === 3 && this.data.sound.enabled) cueSound.play(0, this.data.sound.volume)
  },
  refresh() {
    const date = checkInDay()
    this.calendarDay = date
    // 每日次数：优先用 dailyCounts（含云端同步来的数据），本机 logs 兜底
    const local = countCheckIns(this.logs.map(log => log.day))
    const counts = new Map()
    for (const [d, n] of Object.entries(this.dailyCounts || {})) counts.set(Number(d), n)
    for (const [d, n] of local) if (!counts.has(d)) counts.set(d, n)
    this.calendarCounts = counts
    const rank = this.data.rank
    const scores = personalScores(counts, date)
    const { legacyIndex } = rankCategories[rank]
    const board = (this.remote?.rows || [])
      .map(r => ({ ...r, score: legacyIndex === null ? r.monthlyScore : r.scores[legacyIndex] }))
      .filter(r => r.score > 0)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    this.setData({
      board, todayCount: scores[0], personalScore: scores[rank], sampleRows: sampleBoard(rank),
      calendar: this.getCalendar(this.data.calendarMode, this.data.calendarOffset, this.data.calendarSelected),
    })
    this.refreshReminder()
  },
  selectCalendar(event) {
    const selected = calendarModes.find(mode => mode.id === event.currentTarget.dataset.mode)
    if (selected && selected.id !== this.data.calendarMode) {
      const offset = selected.id === 'year' ? Math.floor((new Date(checkInDay() * 86400000).getUTCMonth() + this.data.calendarOffset) / 12) : 0
      this.updateCalendar(selected, offset)
    }
  },
  stepCalendar(event) {
    const delta = Number(event.currentTarget.dataset.delta)
    const selected = calendarModes.find(mode => mode.id === this.data.calendarMode)
    if (selected && (delta === -1 || delta === 1)) {
      this.updateCalendar(selected, Math.min(0, this.data.calendarOffset + delta))
    }
  },
  selectCalendarCell(event) {
    const key = Number(event.currentTarget.dataset.key)
    const cell = this.data.calendar.cells.find(item => item.key === key)
    if (!cell || cell.future || cell.blank) return
    if (this.data.calendarMode === 'year') this.updateCalendar(calendarModes[0], monthOffset(key, checkInDay()))
    else this.updateCalendar(calendarModes[0], this.data.calendarOffset, cell.selected ? null : key)
  },
  clearCalendarDay() { this.updateCalendar(calendarModes[0], this.data.calendarOffset) },
  getCalendar(mode, offset, day) {
    const calendar = checkInCalendar(this.calendarCounts, this.dailyPractice, mode, offset, checkInDay(), day)
    return { ...calendar, duration: splitPractice(calendar.seconds) }
  },
  updateCalendar(selected, offset, day = null) {
    this.setData({
      calendarMode: selected.id, calendarOffset: offset, calendarUnit: selected.label,
      calendarSelected: day, calendar: this.getCalendar(selected.id, offset, day),
    })
  },
  // 云端 daily 汇总是权威数据：清缓存/换设备后靠它恢复日历、次数与累计时长
  async pullStats() {
    const stats = await callCloud('getMyStats')
    if (stats && stats.byDay) {
      let totalMs = 0
      for (const [dayStr, v] of Object.entries(stats.byDay)) {
        const day = Number(dayStr)
        const rounds = (v && v.rounds) || 0
        const ms = (v && v.trainMs) || 0
        if (rounds > 0) {
          // 云端为准：本机时长与次数都覆盖
          this.dailyPractice[day] = ms
          this.dailyCounts[day] = rounds
        }
        totalMs += ms
      }
      wx.setStorageSync(dailyKey, this.dailyPractice)
      wx.setStorageSync(countsKey, this.dailyCounts)
      // 本机累计时长被清掉时，用云端各日时长之和恢复（播放中不重建时钟）
      if (totalMs > 0 && !this.savedPractice && this.data.status !== 'playing') {
        this.savedPractice = totalMs
        this.practiceClock = createPracticeClock(totalMs)
        wx.setStorageSync(practiceKey, totalMs)
      }
    }
    this.remote = stats || null
    this.refresh()
    this.refreshUnlock()
  },
  async sync() {
    if (!cloudEnabled || this.syncing) return
    this.syncing = true
    this.setData({ syncLabel: '同步中…' })
    try {
      // 只上传未同步的；结构版本与云端不一致的也要重传（rounds → daily 迁移）
      const pending = this.logs.filter(r => !r.synced || r.v !== SYNC_VERSION)
      // 逐条上报未同步的打卡（云端按天聚合，同一 roundId 只累加一次）
      for (const log of pending) {
        await callCloud('submitRound', {
          roundId: log.id,
          day: log.day,
          trainMs: log.ms || 0,
          finishedAt: log.at || Date.now(),
        })
        log.synced = true
        log.v = SYNC_VERSION
        wx.setStorageSync('peach-rhythm-log', this.logs)
      }
      // 无条件拉汇总：本机一条 pending 都没有时（清缓存/换设备）也必须恢复历史
      await this.pullStats()
      this.setData({ syncLabel: '已同步 · 点按刷新' })
      // 打卡已入云端后，再提交待领取的奖励，服务端校验才有完整连续天数
      await this.syncUnlocks()
    } catch {
      this.setData({ syncLabel: '同步失败 · 点按重试' })
    } finally {
      this.syncing = false
    }
  },
  switchTab(event) {
    this.selectTab(Number(event.currentTarget.dataset.index))
  },
  selectTab(tab, selector) {
    if ((tab === 3) !== (this.data.tab === 3)) wx.setNavigationBarTitle({ title: tab === 3 ? '设置' : '提肛大作战' })
    this.cueSound?.stop()
    if (tab !== 0) this.pause()
    if (tab === 1 && this.data.tab !== 1) this.updateCalendar(calendarModes[0], 0)
    this.setData(tab === 3 ? { tab } : { tab, editingProfile: false }, () => {
      wx.pageScrollTo(selector ? { selector, offsetTop: -8, duration: 0 } : { scrollTop: 0, duration: 0 })
    })
    if (tab === 2) this.sync()
  },
  setRank(event) {
    const rank = Number(event.currentTarget.dataset.index)
    if (!rankCategories[rank] || rank === this.data.rank) return
    this.setData({ rank })
    this.refresh()
  },
  guide() {
    this.pause()
    wx.showModal({
      title: '作战指南', showCancel: false, confirmText: '知道了', confirmColor: '#342539',
      content: '听到提示音或看到中间的「夹」按钮变色，就跟着轻夹。短夹一下后放松；长夹保持到倒计时结束。每次夹拍会累积 COMBO，花瓣随提示收拢、放松时展开；震动可在设置里关闭。不用触碰屏幕，没有判定或评分。如有不适请停止。',
    })
  },
  // 连续打卡奖励：用合并后的每日次数（含云端同步）算当前连续段
  streakState() {
    const saved = readStreak()
    const day = checkInDay()
    const streak = streakDays(this.calendarCounts || new Map(), day, saved.cycleStart)
    const candidates = tracks.filter(t => t.unlock !== 'free' && !saved.permanentNums.includes(t.num))
    return { ...saved, day, streak, candidates,
      ready: streak >= STREAK_GOAL && candidates.length > 0 }
  },
  // 当日单曲解锁状态：跨日自动失效，并刷新歌单标签、奖励进度与底部说明
  refreshUnlock() {
    const state = unlockState()
    const list = sheetTracksFor(this.data.sheetCat || 'free', state)
    const streak = this.streakState()
    this.setData({
      unlockedCount: state.unlockedNums.length,
      sheetTracks: list,
      streakReady: streak.ready,
      streakLabel: !streak.candidates.length ? '全部曲目已永久免费'
        : streak.ready ? `连续打卡 ${STREAK_GOAL} 天达成 · 点锁定曲目选「永久解锁」`
          : `连续打卡 ${streak.streak}/${STREAK_GOAL} 天 · 满 7 天可指定 1 首永久免费`,
      sheetFoot: `共 ${list.length} 首 · ` + (state.unlockedNums.length
        ? `今日已解锁 ${state.unlockedNums.length} 首，明天需重新解锁`
        : '点「看视频解锁」的曲目，看 1 次视频解锁这一首；免费与今日轮换可直接玩'),
    })
    return state
  },
  chooseTrack() {
    this.pause()
    this.refreshUnlock()
    this.setData({ sheetOpen: true })
  },
  selectSheetCat(event) {
    const cat = event.currentTarget.dataset.cat
    if (!sheetCats.some(item => item.id === cat)) return
    this.setData({ sheetCat: cat, sheetTracks: sheetTracksFor(cat, unlockState()) })
  },
  closeSheet() {
    this.setData({ sheetOpen: false })
  },
  noop() {},
  pickTrack(event) {
    const index = Number(event.currentTarget.dataset.index)
    const track = tracks[index]
    if (!track) return
    const state = unlockState()
    if (!canPlay(track, state)) return this.requestUnlock(index)
    this.applyTrack(index)
  },
  applyTrack(index) {
    this.setData({ sheetOpen: false })
    if (index === this.data.track) return
    this.dispose()
    this.setData({ ...initial, track: index, totalClock: clockText(tracks[index].duration) })
  },
  // 点需解锁的曲目：看一次激励视频，只解锁这一首（当天有效）
  requestUnlock(index) {
    const track = tracks[index]
    if (!track) return
    this.pendingUnlockIndex = index
    if (unlockState().unlockedNums.includes(track.num)) return this.applyTrack(index)
    // 连续打卡奖励可领时，让用户选曲：永久解锁 或 照常看视频
    if (this.streakState().ready) {
      return wx.showActionSheet({
        itemList: ['用 7 天打卡奖励永久解锁', rewardedAdUnitId ? '看视频解锁今日' : '模拟解锁今日', '暂不'],
        success: res => {
          if (res.tapIndex === 0) this.grantPermanent(index)
          else if (res.tapIndex === 1) this.playRewardAd()
          else this.pendingUnlockIndex = null
        },
        fail: () => { this.pendingUnlockIndex = null },
      })
    }
    wx.showModal({
      title: `解锁《${track.name}》`,
      content: rewardedAdUnitId
        ? `看一次视频，今天可反复玩《${track.name}》；其它曲目仍需各自解锁，明天需重新解锁。`
        : `看一次视频解锁《${track.name}》（当前未配置广告位，用模拟确认代替）；其它曲目仍需各自解锁。`,
      confirmText: rewardedAdUnitId ? '看视频解锁' : '模拟解锁',
      cancelText: '暂不',
      success: res => {
        if (res.confirm) this.playRewardAd()
        else this.pendingUnlockIndex = null
      },
    })
  },
  playRewardAd() {
    if (!rewardedAdUnitId || !wx.createRewardedVideoAd) return this.grantUnlock(true)
    if (!this.rewardAd) {
      this.rewardAd = wx.createRewardedVideoAd({ adUnitId: rewardedAdUnitId })
      this.rewardAd.onClose(res => { if (res && res.isEnded) this.grantUnlock(false) })
      this.rewardAd.onError(err => console.error('[ad]', err))
    }
    this.rewardAd.show().catch(() =>
      this.rewardAd.load().then(() => this.rewardAd.show()).catch(() => this.grantUnlock(true)))
  },
  grantUnlock(simulated) {
    const index = this.pendingUnlockIndex
    this.pendingUnlockIndex = null
    if (typeof index !== 'number' || !tracks[index]) return
    const track = tracks[index]
    const state = unlockState()
    const nums = state.unlockedNums.includes(track.num)
      ? state.unlockedNums : [...state.unlockedNums, track.num]
    try { wx.setStorageSync(unlockKey, { day: state.day, nums }) } catch {}
    this.refreshUnlock()
    wx.showToast({ title: simulated ? `模拟解锁《${track.name}》` : `《${track.name}》今日已解锁`, icon: 'none' })
    this.applyTrack(index)
  },
  // 用连续打卡奖励指定一首永久免费，并把 7 天活动重置到今天重新开始
  async grantPermanent(index) {
    const track = tracks[index]
    const streak = this.streakState()
    this.pendingUnlockIndex = null
    if (!track || !streak.ready || streak.permanentNums.includes(track.num)) return
    // 先本机乐观生效，再把领取记录排队提交云端（断网/云函数失败也不白打卡）
    const claimId = uid()
    try {
      wx.setStorageSync(claimsKey, readClaims().concat({ claimId, num: track.num, day: streak.day }))
      wx.setStorageSync(streakKey, {
        cycleStart: streak.day,
        permanentNums: [...streak.permanentNums, track.num],
      })
    } catch {}
    this.refreshUnlock()
    wx.showToast({ title: `《${track.name}》永久免费 · 新一轮 7 天开启`, icon: 'none' })
    this.applyTrack(index)
    await this.sync()
  },
  // 重放待提交的领取，服务端按 claimId 幂等；被服务端否决时撤销本机乐观状态
  async flushClaims() {
    if (!cloudEnabled || this.flushingClaims) return
    const claims = readClaims()
    if (!claims.length) return
    this.flushingClaims = true
    try {
      const remains = []
      let rejected = []
      for (const claim of claims) {
        try {
          await callCloud('claimTrack', { num: claim.num, claimId: claim.claimId })
        } catch (err) {
          if (String(err && err.message) === 'streak not reached') {
            rejected = claims.slice(claims.indexOf(claim)).map(c => c.num)
            break
          }
          // 网络或服务端临时错误：保留队列，下次自动重试
          remains.push(...claims.slice(claims.indexOf(claim)))
          break
        }
      }
      try { wx.setStorageSync(claimsKey, remains) } catch {}
      if (rejected.length) {
        const local = readStreak()
        try {
          wx.setStorageSync(streakKey, { cycleStart: 0,
            permanentNums: local.permanentNums.filter(n => !rejected.includes(n)) })
        } catch {}
        this.refreshUnlock()
        wx.showToast({ title: '云端校验未通过，请以云端打卡记录为准', icon: 'none' })
      }
    } finally { this.flushingClaims = false }
  },
  // 云端 users 文档是永久解锁的权威来源，换设备/清缓存后靠它恢复
  async pullUnlocks() {
    if (!cloudEnabled) return
    const remote = await callCloud('getUnlocks')
    if (!remote) return
    const local = readStreak()
    const merged = Array.from(new Set([...(remote.permanentNums || []), ...local.permanentNums]))
    try {
      wx.setStorageSync(streakKey, {
        cycleStart: Math.max(remote.cycleStart || 0, readClaims().length ? local.cycleStart : 0),
        permanentNums: merged,
      })
    } catch {}
    this.refreshUnlock()
  },
  async syncUnlocks() {
    if (!cloudEnabled) return
    try { await this.flushClaims(); await this.pullUnlocks() }
    catch (err) { console.error('[unlock] sync failed', err) }
  },
  toggleMute() {
    const muted = !this.data.muted
    if (this.audio) this.audio.volume = muted ? 0 : 1
    this.setData({ muted })
  },
  recordPractice(t, stop = false) {
    if (!this.practiceClock) return
    const total = this.practiceClock[stop ? 'stop' : 'sample'](t, Date.now())
    const seconds = Math.floor(total / 1000)
    if (stop ? total === this.savedPractice : seconds === Math.floor(this.savedPractice / 1000)) return
    const date = checkInDay()
    this.dailyPractice[date] = (this.dailyPractice[date] || 0) + total - this.savedPractice
    this.savedPractice = total
    try { wx.setStorageSync(practiceKey, total); wx.setStorageSync(dailyKey, this.dailyPractice) } catch {}
  },
  reset() { this.dispose(); this.setData(initial) },
  dispose() {
    this.cueSound?.stop()
    clearInterval(this.timer)
    if (this.audio) this.recordPractice(this.audio.currentTime, true)
    if (this.audio) { const audio = this.audio; this.audio = null; audio.destroy() }
  },
  pause(alreadyPaused = false) {
    this.cueSound?.stop()
    if (!this.audio || !['playing', 'loading'].includes(this.data.status)) return
    clearInterval(this.timer)
    this.recordPractice(this.audio.currentTime, true)
    this.setData({
      status: 'paused', phase: '作战暂停', hint: '先放松，准备好后再继续',
      lane: -1, remaining: '', actionProgress: 0, pulses: [], comboBursts: [],
    })
    if (!alreadyPaused) this.audio.pause()
  },
  toggle() {
    if (this.data.status === 'playing') return this.pause()
    if (!isLoggedIn(this.data.profile)) return this.openLogin()
    if (this.data.status === 'loading') return
    if (this.data.sound.enabled) this.wakeSound()
    this.setData({ status: 'loading', hint: '正在加载配乐…' })
    if (this.audio) return this.audio.play()
    const index = this.data.track
    const track = tracks[index]
    this.lastCue = null
    this.chart = chart(track)
    this.practiceClock.setLimit(track.duration)
    this.setData({ ...initial, notes: [], status: 'loading', hint: '正在加载配乐…',
      totalClock: clockText(track.duration) })
    const fs = wx.getFileSystemManager()
    const path = `${wx.env.USER_DATA_PATH}/peach-rhythm-${mixVersion}-${track.num || index}.mp3`
    const audio = wx.createInnerAudioContext()
    this.audio = audio
    audio.volume = this.data.muted ? 0 : 1
    audio.onPlay(() => {
      if (this.audio !== audio) return
      if (this.data.status !== 'loading') return audio.pause()
      this.practiceClock.resume(audio.currentTime, Date.now())
      this.setData({ status: 'playing' })
      clearInterval(this.timer)
      this.timer = setInterval(() => this.tick(), 40)
      this.tick()
    })
    audio.onPause(() => { if (this.audio === audio && this.data.status === 'playing') this.pause(true) })
    audio.onEnded(() => { if (this.audio === audio && this.data.status === 'playing') this.finish() })
    audio.onError(() => { if (this.audio === audio) this.audioFailed() })
    const play = src => { audio.src = src; audio.play() }
    try { fs.accessSync(path); return play(path) } catch {}
    // 曲目音频放云存储：首次下载 ~400KB 后缓存到本地，之后离线也能播
    const cloudPath = `${storageBucket}/${track.cloudPath}`
    // 微信云开发标准 fileID 形如 cloud://<env>.<bucketId>/default/tracks/01.mp3
    const candidates = trackFileIds[track.num] ? [trackFileIds[track.num]] : cloudEnabled
      ? [...(bucketId ? [`cloud://${envId}.${bucketId}/${cloudPath}`] : []),
         `cloud://${envId}/${cloudPath}`]
      : []
    const onDownloaded = res => {
      if (this.audio !== audio) return
      try { fs.copyFileSync(res.tempFilePath, path) } catch {}
      play(res.tempFilePath)
    }
    const trySource = i => {
      const source = candidates[i]
      if (!source) return this.trackNotReady()
      const onFailed = err => {
        console.error('[track] download failed', source, err)
        trySource(i + 1)
      }
      // 也支持直接填 http 临时链接（云存储控制台「生成临时链接」）
      if (source.startsWith('http')) {
        wx.downloadFile({ url: source, success: onDownloaded, fail: onFailed })
      } else {
        wx.cloud.downloadFile({ fileID: source, success: onDownloaded, fail: onFailed })
      }
    }
    trySource(0)
  },
  audioFailed() {
    this.reset()
    wx.showToast({ title: '配乐播放失败，请重试', icon: 'none' })
  },
  trackNotReady() {
    this.reset()
    wx.showToast({ title: cloudEnabled ? '云曲目读取失败，请检查桶 RLS 与文件 ID' : '离线模式无法加载云曲目，请先配置云环境',
      icon: 'none', duration: 3000 })
  },
  tick() {
    if (!this.audio) return
    const t = this.audio.currentTime
    this.recordPractice(t)
    const duration = tracks[this.data.track].duration || 60
    const phase = cue(this.chart, tracks[this.data.track].bpm, t)
    const beat = cuePulse(this.chart.notes, t)
    const previous = this.data.pulses[0]
    let pulseUpdate = {}
    if (beat && this.lastCue !== beat.id) {
      this.lastCue = beat.id
      if (this.data.sound.enabled) this.cueSound?.play(beat.lane, this.data.sound.volume)
      if (this.data.sound.vibration !== false && typeof wx.vibrateShort === 'function') {
        try { wx.vibrateShort({ type: 'light' }) } catch {}
      }
      const nextCombo = this.data.combo + 1
      pulseUpdate = {
        pulses: [{ id: beat.id, color: beat.color, sparks: sparkAngles }],
        combo: nextCombo,
        comboBursts: [makeBurst(nextCombo)],
      }
    } else if (!beat && previous) {
      pulseUpdate = { pulses: [] }
    } else if (!beat && this.data.comboBursts.length) {
      pulseUpdate = { comboBursts: [] }
    }
    this.setData({
      ...phase, notes: visibleNotes(this.chart.notes, t),
      ...pulseUpdate,
      clock: clockText(t), progress: Math.min(100, t / duration * 100),
    })
  },
  finish() {
    const duration = tracks[this.data.track].duration || 60
    this.recordPractice(duration, true)
    this.dispose()
    const day = checkInDay()
    // 本机当日次数 +1（与云端 daily 表同口径）
    this.dailyCounts[day] = (this.dailyCounts[day] || 0) + 1
    try { wx.setStorageSync(countsKey, this.dailyCounts) } catch {}
    this.logs.push({ id: uid(), day, ms: Math.round(duration * 1000), at: Date.now(), synced: false, v: SYNC_VERSION })
    wx.setStorageSync('peach-rhythm-log', this.logs)
    this.setData({
      status: 'done', phase: '作战完成',
      hint: this.data.combo ? `本次作战已打卡 · 连击 ${this.data.combo}` : '本次作战已打卡。',
      lane: -1, notes: [], progress: 100, clock: clockText(duration), pulses: [],
      remaining: '', actionProgress: 0, section: '', prep: '', feedback: '',
    })
    this.refresh()
    this.refreshUnlock()
    this.sync()
  },
})
