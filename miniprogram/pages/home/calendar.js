const dayMs = 86400000
export const weekLabels = [...'一二三四五六日']

/** @typedef {'month' | 'year'} CalendarMode */
/** @type {{ id: CalendarMode, label: string }[]} */
export const calendarModes = [{ id: 'month', label: '月' }, { id: 'year', label: '年' }]

// Keep the Beijing day numbering used by existing check-ins.
export const checkInDay = () => Math.floor((Date.now() + 28800000) / dayMs)
/** @param {number} day */
const utcDate = day => new Date(day * dayMs)
/** @param {number} day */
export const weekStart = day => day - (day + 3) % 7
/** @param {number} year @param {number} month */
const monthStart = (year, month) => Date.UTC(year, month, 1) / dayMs
/** @param {number} day */
export const monthOffset = (day, current) => {
  const a = utcDate(day), b = utcDate(current)
  return (a.getUTCFullYear() - b.getUTCFullYear()) * 12 + a.getUTCMonth() - b.getUTCMonth()
}

/** @param {unknown} saved @param {Map<number, number>} counts @returns {Record<number, number>} */
export function restoreDailyPractice(saved, counts) {
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    return Object.fromEntries(Object.entries(saved).filter(([day, ms]) => Number.isInteger(Number(day)) && typeof ms === 'number' && Number.isFinite(ms) && ms >= 0))
  }
  return Object.fromEntries([...counts].map(([day, rounds]) => [day, rounds * 60_000]))
}

/** @param {Iterable<number>} logs */
export function countCheckIns(logs) {
  /** @type {Map<number, number>} */
  const counts = new Map()
  for (const day of logs) counts.set(day, (counts.get(day) || 0) + 1)
  return counts
}

/** @param {Map<number, number>} counts @param {Record<number,number>} daily @param {CalendarMode} mode @param {number} offset @param {number} today @param {number|null} [selected] */
export function checkInCalendar(counts, daily, mode, offset, today, selected = null) {
  const current = utcDate(today)
  const year = current.getUTCFullYear()
  const month = current.getUTCMonth()
  const start = mode === 'year' ? monthStart(year + offset, 0) : monthStart(year, month + offset)
  const end = mode === 'year' ? monthStart(year + offset + 1, 0) : monthStart(year, month + offset + 1)
  const first = utcDate(start)
  const actualYear = first.getUTCFullYear()
  const period = mode === 'year' ? `${actualYear}年` : `${actualYear}年${first.getUTCMonth() + 1}月`
  const chosen = mode === 'month' && selected !== null && selected >= start && selected < end ? selected : null
  const matches = (/** @type {number} */ day) => chosen === null ? day >= start && day < end : day === chosen
  const rows = [...counts].filter(([day]) => matches(day))
  const checkedDays = rows.length
  const rounds = rows.reduce((total, [, count]) => total + count, 0)
  const seconds = Math.floor(Object.entries(daily).reduce((sum, [day, ms]) => matches(Number(day)) ? sum + ms : sum, 0) / 1000)
  const yearCounts = Array(12).fill(0)
  if (mode === 'year') for (const [day] of rows) yearCounts[utcDate(day).getUTCMonth()]++
  const blanks = mode === 'month' ? start - weekStart(start) : 0
  const cells = mode === 'year'
    ? yearCounts.map((count, i) => ({
      key: monthStart(actualYear, i), label: `${i + 1}月`, detail: `${count} 天`, checked: count > 0, blank: false,
      future: monthStart(actualYear, i) > today, selected: false,
      current: actualYear === year && i === month, accessible: `${actualYear}年${i + 1}月，打卡${count}天`,
    }))
    : Array.from({ length: blanks + end - start }, (_, i) => {
      const day = start + i - blanks
      const blank = i < blanks
      const count = blank ? 0 : counts.get(day) || 0
      return {
        key: day, blank, label: String(utcDate(day).getUTCDate()),
        detail: '', checked: count > 0, current: day === today, future: day > today, selected: day === chosen,
        accessible: `${utcDate(day).toISOString().slice(0, 10)}${day === today ? '，今天' : ''}，${count ? `打卡${count}次` : '未打卡'}`,
      }
    })
  return { period, checkedDays, rounds, seconds, cells, selected: chosen, summary: chosen === null ? (mode === 'year' ? '年度时段合计' : '月度时段合计') : `${utcDate(chosen).getUTCMonth() + 1}月${utcDate(chosen).getUTCDate()}日` }
}

// 连续打卡奖励：满 STREAK_GOAL 天可指定一首曲目永久免费，领取后重新计数
export const STREAK_GOAL = 7
/** @param {Map<number, number>} counts @param {number} today @param {number} startDay */
export function streakDays(counts, today, startDay = 0) {
  // 今天还没打卡时保留到昨天为止的连续进度；断签或到本轮活动起点即止
  let cursor = (counts.get(today) || 0) > 0 ? today : today - 1
  let days = 0
  while (cursor >= startDay && (counts.get(cursor) || 0) > 0) { days++; cursor-- }
  return days
}
