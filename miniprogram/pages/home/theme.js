/** @typedef {'auto' | 'day' | 'night'} ThemeMode */

/** @type {{ id: ThemeMode; label: string; description: string }[]} */
export const themeModes = [
  { id: 'auto', label: '自动', description: '按设备时间切换' },
  { id: 'day', label: '白天', description: '始终使用浅色' },
  { id: 'night', label: '黑夜', description: '始终使用深色' },
]

/** @param {unknown} saved @returns {ThemeMode} */
export function readThemeMode(saved) {
  return saved === 'day' || saved === 'night' ? saved : 'auto'
}

/** @param {ThemeMode} mode @param {Date} [date] @returns {'day' | 'night'} */
export function resolveTheme(mode, date = new Date()) {
  if (mode !== 'auto') return mode
  const hour = date.getHours()
  return hour >= 6 && hour < 18 ? 'day' : 'night'
}
