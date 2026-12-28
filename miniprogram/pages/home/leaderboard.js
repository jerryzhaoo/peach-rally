import { monthOffset, weekStart } from './calendar'

export const rankCategories = [
  { label: '日榜', description: '今日完成次数', unit: '次', legacyIndex: 0 },
  { label: '周榜', description: '本周完成次数', unit: '次', legacyIndex: 1 },
  { label: '月榜', description: '本月完成次数', unit: '次', legacyIndex: null },
  { label: '连续打卡榜', description: '当前连续打卡天数', unit: '天', legacyIndex: 2 },
]

const examples = [
  { name: '小满', scores: [8, 24, 68, 10] },
  { name: '今天也练', scores: [6, 18, 85, 8] },
  { name: '向阳日记', scores: [4, 21, 52, 14] },
]

/** @param {number} rank */
export function sampleBoard(rank) {
  return examples.map(({ name, scores }) => ({ name, score: scores[rank] }))
    .sort((a, b) => b.score - a.score)
}

/** @param {Map<number, number>} counts @param {number} today */
export function personalScores(counts, today) {
  const daily = counts.get(today) || 0
  const monday = weekStart(today)
  let weekly = 0, monthly = 0, streak = 0
  for (const [day, count] of counts) {
    if (day > today) continue
    if (day >= monday) weekly += count
    if (monthOffset(day, today) === 0) monthly += count
  }
  let day = daily ? today : today - 1
  while (counts.has(day--)) streak++
  return [daily, weekly, monthly, streak]
}
