import { COLLECT_WINDOW_END_HOUR, COLLECT_WINDOW_START_HOUR } from './constants.ts'

/** 本地时间当天 00:00。 */
function startOfDay(date: Date): Date {
  const next = new Date(date)
  next.setHours(0, 0, 0, 0)
  return next
}

/** 本期的归属周：最近的周日 00:00（今天是周日则取今天）。 */
export function weekStartOf(now: Date): Date {
  const day = startOfDay(now)
  day.setDate(day.getDate() - day.getDay())
  return day
}

/** ISO 周标签，例如 2026-W49。 */
export function weekLabelOf(weekStart: Date): string {
  const day = new Date(weekStart)
  day.setHours(0, 0, 0, 0)
  day.setDate(day.getDate() + 4 - (day.getDay() || 7))
  const yearStart = new Date(day.getFullYear(), 0, 1)
  const week = Math.ceil((((day.getTime() - yearStart.getTime()) / 86400000) + 1) / 7)
  return `${day.getFullYear()}-W${String(week).padStart(2, '0')}`
}

function windowOfDay(day: Date): { start: Date; end: Date } {
  const start = startOfDay(day)
  start.setHours(COLLECT_WINDOW_START_HOUR, 0, 0, 0)
  const end = startOfDay(day)
  end.setHours(COLLECT_WINDOW_END_HOUR, 0, 0, 0)
  return { start, end }
}

/** 本周内下一个尚未结束的采集窗口（周日起逐日同窗口）。 */
export function nextWindowOf(now: Date, weekStart: Date): { start: Date; end: Date } | null {
  for (let offset = 0; offset < 7; offset += 1) {
    const day = new Date(weekStart)
    day.setDate(day.getDate() + offset)
    const window = windowOfDay(day)
    if (window.end.getTime() > now.getTime()) return window
  }
  return null
}

/** 当前是否处于任一采集窗口（每日 02:00–06:00）。 */
export function isInWindow(now: Date): boolean {
  const window = windowOfDay(now)
  return now >= window.start && now < window.end
}

export function formatWindow(window: { start: Date; end: Date } | null): string {
  if (!window) return '本期已无可用窗口'
  const days = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  const time = (value: Date): string =>
    `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`
  return `${days[window.start.getDay()]} ${time(window.start)}–${time(window.end)}`
}
