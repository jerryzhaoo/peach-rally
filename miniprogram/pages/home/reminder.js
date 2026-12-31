import { checkInDay } from './calendar'

export const defaultReminder = { enabled: false, time: '20:30', calendarAdded: false, calendarTime: '', subscriptions: [] }

// 快速选择的时间
export const reminderPresets = [
  { label: '晨间开练', time: '09:00' },
  { label: '午后一组', time: '13:30' },
  { label: '睡前收尾', time: '20:30' },
]

const isReminderTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
const pad = value => String(value).padStart(2, '0')
const localClock = date => `${pad(date.getHours())}:${pad(date.getMinutes())}`

export function readReminder(value) {
  const subscriptions = Array.isArray(value?.subscriptions)
    ? value.subscriptions
      .filter(item => item && typeof item.id === 'string' && Number.isInteger(item.day) && isReminderTime(item.time) && Number.isFinite(item.remindAt))
      .map(item => ({ id: item.id, day: item.day, time: item.time, remindAt: Number(item.remindAt) }))
    : []
  return {
    enabled: value?.enabled === true,
    time: isReminderTime(value?.time) ? value.time : defaultReminder.time,
    calendarAdded: value?.calendarAdded === true,
    calendarTime: isReminderTime(value?.calendarTime) ? value.calendarTime : '',
    subscriptions,
  }
}

export function reminderDue(reminder, now = new Date()) {
  return reminder.enabled && localClock(now) >= reminder.time
}

export function nextReminder(time, now = new Date()) {
  const validTime = isReminderTime(time) ? time : defaultReminder.time
  const [hour, minute] = validTime.split(':').map(Number)
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute)
  return next > now ? next : new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hour, minute)
}

/**
 * 北京时间日序 + 时间 → 毫秒时间戳。
 * day 与 checkInDay() 同口径：day = floor((ts + 8h) / 1d)
 */
export function reminderAt(day, time) {
  const [hour, minute] = time.split(':').map(Number)
  return day * 86400000 - 28800000 + (hour * 60 + minute) * 60000
}

/** 「今天 / 明天 / X 天后」+ 时间 */
export function reminderDayLabel(day, time, today = checkInDay()) {
  const offset = day - today
  if (offset === 0) return `今天 ${time}`
  if (offset === 1) return `明天 ${time}`
  return `第 ${offset} 天 ${time}`
}

export function reminderCalendarFile(time, now = new Date()) {
  const date = nextReminder(time, now)
  const local = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T${localClock(date).replace(':', '')}00`
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Peach Rally//Training Reminder//ZH',
    'CALSCALE:GREGORIAN', 'BEGIN:VEVENT', 'UID:peach-rally-daily-training@local',
    `DTSTAMP:${stamp}`, `DTSTART:${local}`, 'DURATION:PT1M', 'RRULE:FREQ=DAILY',
    'SUMMARY:每日提肛作战提醒', 'BEGIN:VALARM', 'ACTION:DISPLAY',
    'TRIGGER:PT0M', 'DESCRIPTION:每日提肛作战提醒', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n')
}
