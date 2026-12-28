export const defaultReminder = { enabled: false, time: '20:00' }

const isReminderTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
const pad = value => String(value).padStart(2, '0')
const localClock = date => `${pad(date.getHours())}:${pad(date.getMinutes())}`

export function readReminder(value) {
  return {
    enabled: value?.enabled === true,
    time: isReminderTime(value?.time) ? value.time : defaultReminder.time,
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

export function reminderCalendarFile(time, now = new Date()) {
  const date = nextReminder(time, now)
  const local = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T${localClock(date).replace(':', '')}00`
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Peach Rhythm//Training Reminder//ZH',
    'CALSCALE:GREGORIAN', 'BEGIN:VEVENT', 'UID:peach-rhythm-daily-training@local',
    `DTSTAMP:${stamp}`, `DTSTART:${local}`, 'DURATION:PT1M', 'RRULE:FREQ=DAILY',
    'SUMMARY:每日训练提醒', 'BEGIN:VALARM', 'ACTION:DISPLAY',
    'TRIGGER:PT0M', 'DESCRIPTION:每日训练提醒', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n')
}
