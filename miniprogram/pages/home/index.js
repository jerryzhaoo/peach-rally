import { actions, tracks, chart, cue, cuePulse, visibleNotes, sparkAngles, mixVersion, previewNotes } from './rhythm'
import { createPracticeClock, restorePractice, splitPractice } from './practice'
import { readThemeMode, resolveTheme, themeModes } from './theme'
import { createCueSound, defaultSound, readSound } from './sound'
import { calendarModes, checkInCalendar, checkInDay, countCheckIns, monthOffset, restoreDailyPractice, weekLabels } from './calendar'
import { personalScores, rankCategories, sampleBoard } from './leaderboard'
import { defaultProfile, isLoggedIn, nicknameLimit, readProfile } from './profile'
import { defaultReminder, nextReminder, readReminder, reminderDue } from './reminder'
const { envId, storageBucket } = require('../../config')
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
const uid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
  const n = Math.floor(Math.random() * 16)
  return (c === 'x' ? n : (n & 3) | 8).toString(16)
})
const initial = {
  status: 'ready', phase: '准备', hint: '跟着节奏轻夹、放松，不用点屏幕。',
  clock: '00:00', progress: 0, lane: -1, notes: previewNotes, remaining: '', actionProgress: 0,
  pulses: [], sheetOpen: false,
}

Page({
  data: {
    ...initial, tracks, actions, track: 0, tab: 0, rank: 0, muted: false,
    statusBarHeight: 20, navHeight: 44, safeBottom: 0, trainingHeight: 600,
    theme: 'night', themeMode: 'auto', themeModes, sound: defaultSound,
    reminder: defaultReminder, trainingDue: false, calendarAvailable: false, reminderMessage: '', addingReminderCalendar: false, calendarHelpOpen: false,
    profile: defaultProfile, profileDraft: defaultProfile, profileFileId: '', nicknameLimit, profileMessage: '', editingProfile: false,
    loginOpen: false,
    online: cloudEnabled, syncLabel: '', board: [],
    calendarModes, weekLabels, calendarMode: 'month', calendarOffset: 0, calendarUnit: '月',
    calendarSelected: null, calendar: { period: '', checkedDays: 0, rounds: 0, cells: [], duration: splitPractice(0) },
    todayCount: 0, personalScore: 0, rankCategories, sampleRows: sampleBoard(0),
    tabs: [{ name: '训练', icon: 'wave' }, { name: '打卡', icon: 'calendar' }, { name: '榜单', icon: 'trophy', hidden: true }, { name: '设置', icon: 'settings' }],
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
    this.dailyCounts = wx.getStorageSync(countsKey) || countCheckIns(this.logs.map(log => log.day))
    this.savedPractice = restorePractice(wx.getStorageSync(practiceKey), this.logs.length)
    this.practiceClock = createPracticeClock(this.savedPractice)
    this.device = wx.getStorageSync('peach-rhythm-device') || uid()
    wx.setStorageSync('peach-rhythm-device', this.device)
    this.refresh()
  },
  onShow() {
    this.refreshTheme()
    this.refreshReminder()
    clearInterval(this.themeTimer)
    this.themeTimer = setInterval(() => {
      this.refreshTheme()
      if (this.logs && this.calendarDay !== checkInDay()) this.refresh()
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
    if (this.data.trainingDue !== trainingDue) this.setData({ trainingDue })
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
  toggleReminder() { this.saveReminder({ ...this.data.reminder, enabled: !this.data.reminder.enabled }) },
  changeReminderTime(event) { this.saveReminder({ ...this.data.reminder, time: event.detail.value }) },
  openReminder() { this.selectTab(3, '#reminder-settings') },
  toggleCalendarHelp() { this.setData({ calendarHelpOpen: !this.data.calendarHelpOpen }) },
  addReminderCalendar() {
    const { reminder, calendarAvailable, addingReminderCalendar } = this.data
    if (!reminder.enabled || !calendarAvailable || addingReminderCalendar) return
    const startTime = Math.floor(nextReminder(reminder.time).getTime() / 1000)
    this.setData({ addingReminderCalendar: true, reminderMessage: '' })
    wx.addPhoneRepeatCalendar({
      title: '每日训练提醒', startTime, endTime: startTime + 60,
      repeatInterval: 'day', alarm: true, alarmOffset: 0,
      success: () => this.setData({ reminderMessage: `已添加每天 ${reminder.time} 的日历提醒。` }),
      fail: () => this.setData({ reminderMessage: '未添加日历提醒，请检查权限后重试。' }),
      complete: () => this.setData({ addingReminderCalendar: false }),
    })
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
  async sync() {
    if (!cloudEnabled || this.syncing) return
    // 只上传未同步的；结构版本与云端不一致的也要重传（rounds → daily 迁移）
    const pending = this.logs.filter(r => !r.synced || r.v !== SYNC_VERSION)
    // 没有待补传的记录时不必拉全量汇总，省云函数调用
    if (!pending.length) return
    this.syncing = true
    this.setData({ syncLabel: '同步中…' })
    try {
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
      // 拉云端汇总（云端是权威：跨设备一致），覆盖本机对应数据
      const stats = await callCloud('getMyStats')
      if (stats && stats.byDay) {
        for (const [dayStr, v] of Object.entries(stats.byDay)) {
          const day = Number(dayStr)
          const rounds = (v && v.rounds) || 0
          const ms = (v && v.trainMs) || 0
          if (rounds > 0) {
            // 云端为准：本机时长与次数都覆盖（换设备/清缓存后也能恢复）
            this.dailyPractice[day] = ms
            this.dailyCounts[day] = rounds
          }
        }
        wx.setStorageSync(dailyKey, this.dailyPractice)
        wx.setStorageSync(countsKey, this.dailyCounts)
      }
      this.remote = stats || null
      this.setData({ syncLabel: '已同步 · 点按刷新' })
      this.refresh()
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
    this.setData(tab === 3 ? { tab } : { tab, editingProfile: false, calendarHelpOpen: false }, () => {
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
      title: '训练指南', showCancel: false, confirmText: '知道了', confirmColor: '#633d99',
      content: '听到提示音或看到光环亮起，就跟着轻夹。短夹一下后放松；长夹保持到倒计时结束。花瓣随提示收拢，放松时展开。不用触碰屏幕，没有判定或评分。如有不适请停止。',
    })
  },
  chooseTrack() {
    this.pause()
    this.setData({ sheetOpen: true })
  },
  closeSheet() {
    this.setData({ sheetOpen: false })
  },
  noop() {},
  pickTrack(event) {
    const index = Number(event.currentTarget.dataset.index)
    if (!tracks[index]) return
    this.setData({ sheetOpen: false })
    if (index === this.data.track) return
    this.dispose()
    this.setData({ ...initial, track: index })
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
      status: 'paused', phase: '训练暂停', hint: '先放松，准备好后再继续',
      lane: -1, remaining: '', actionProgress: 0, pulses: [],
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
    this.lastCue = null
    this.chart = chart(tracks[index].bpm)
    this.setData({ ...initial, notes: [], status: 'loading', hint: '正在加载配乐…' })
    const fs = wx.getFileSystemManager()
    const path = `${wx.env.USER_DATA_PATH}/peach-rhythm-${mixVersion}-${index}.mp3`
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
    try {
      try { fs.accessSync(path) } catch {
        fs.writeFileSync(path, fs.readFileSync(`assets/track${index}.mp3`))
      }
      audio.src = path
      audio.play()
    } catch { this.audioFailed() }
  },
  audioFailed() {
    this.reset()
    wx.showToast({ title: '配乐播放失败，请重试', icon: 'none' })
  },
  tick() {
    if (!this.audio) return
    const t = this.audio.currentTime
    this.recordPractice(t)
    const sec = Math.min(59, Math.floor(t))
    const phase = cue(this.chart, tracks[this.data.track].bpm, t)
    const beat = cuePulse(this.chart, t)
    if (beat && this.lastCue !== beat.id) {
      this.lastCue = beat.id
      if (this.data.sound.enabled) this.cueSound?.play(beat.lane, this.data.sound.volume)
    }
    const previous = this.data.pulses[0]
    this.setData({
      ...phase, notes: visibleNotes(this.chart, t),
      ...(beat && previous?.id !== beat.id ? { pulses: [{ id: beat.id, color: beat.color, sparks: sparkAngles }] } : !beat && previous ? { pulses: [] } : {}),
      clock: `00:${String(sec).padStart(2, '0')}`, progress: Math.min(100, t / 0.6),
    })
  },
  finish() {
    this.recordPractice(60, true)
    this.dispose()
    const day = checkInDay()
    // 本机当日次数 +1（与云端 daily 表同口径）
    this.dailyCounts[day] = (this.dailyCounts[day] || 0) + 1
    try { wx.setStorageSync(countsKey, this.dailyCounts) } catch {}
    this.logs.push({ id: uid(), day, ms: 60000, at: Date.now(), synced: false, v: SYNC_VERSION })
    wx.setStorageSync('peach-rhythm-log', this.logs)
    this.setData({
      status: 'done', phase: '训练完成', hint: '本次跟练已打卡。',
      lane: -1, notes: [], progress: 100, clock: '01:00', pulses: [],
      remaining: '', actionProgress: 0,
    })
    this.refresh()
    this.sync()
  },
})
