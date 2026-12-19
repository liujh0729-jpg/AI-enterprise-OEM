/**
 * 按日日志：每天一条记录、按月聚合、连续记录天数与 Markdown 导出。
 *
 * 借鉴 AFFiNE 的 journal 模块，只做纯数据层；存储交给调用方的 JSON 库。
 */

/** 一天的日志。 */
export interface JournalEntry {
  /** YYYY-MM-DD。 */
  date: string
  title: string
  body: string
  tags: string[]
  updatedAt: string
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const MAX_BODY = 200_000

/**
 * 把日期对象或可解析字符串转成日期键。
 * @param value - 日期对象或 ISO 风格字符串。
 * @param timeZone - IANA 时区；省略时用本机时区。
 * @returns YYYY-MM-DD。
 * @throws 无法解析时抛出中文错误。
 */
export function journalDate(value: Date | string, timeZone?: string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) throw new Error('日期无效')
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
    if (!DATE.test(parts)) throw new Error('日期无效')
    return parts
  }
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * 归一化一组日志记录：非法日期跳过，同一天只留最新一条。
 * @param raw - 未经信任的数组。
 * @returns 按日期倒序的记录。
 */
export function parseEntries(raw: unknown): JournalEntry[] {
  const byDate = new Map<string, JournalEntry>()
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    const date = typeof row.date === 'string' && DATE.test(row.date) ? row.date : ''
    if (!date || Number.isNaN(Date.parse(date))) continue
    const title = (typeof row.title === 'string' ? row.title.trim().slice(0, 120) : '') || `${date} 的日志`
    const body = typeof row.body === 'string' ? row.body.slice(0, MAX_BODY) : ''
    const tags = [...new Set((Array.isArray(row.tags) ? row.tags : []).filter((tag): tag is string => typeof tag === 'string').map(tag => tag.trim().slice(0, 30)).filter(Boolean))].slice(0, 12)
    const updatedAt = typeof row.updatedAt === 'string' && !Number.isNaN(Date.parse(row.updatedAt)) ? row.updatedAt : `${date}T00:00:00.000Z`
    const previous = byDate.get(date)
    if (!previous || previous.updatedAt < updatedAt) byDate.set(date, { date, title, body, tags, updatedAt })
  }
  return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date))
}

/**
 * 按日统计聚合到月。
 * @param days - 每天一行：日期、标签与条数。
 * @returns 月份倒序、月内日期升序。
 */
export function mergeDaily(days: Array<{ date: string; label: string; count: number }>): Array<{ month: string; total: number; days: Array<{ date: string; label: string; count: number }> }> {
  const months = new Map<string, Array<{ date: string; label: string; count: number }>>()
  for (const day of days) {
    if (!DATE.test(day.date)) continue
    const month = day.date.slice(0, 7)
    const bucket = months.get(month) ?? []
    bucket.push({ date: day.date, label: day.label, count: Math.max(0, Math.floor(day.count) || 0) })
    months.set(month, bucket)
  }
  return [...months.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([month, list]) => ({ month, total: list.reduce((sum, day) => sum + day.count, 0), days: list.sort((a, b) => a.date.localeCompare(b.date)) }))
}

/**
 * 一天的日志导出为 Markdown。
 * @param entry - 日志记录。
 * @returns 「# 标题」、日期与标签行、正文。
 */
export function entryMarkdown(entry: JournalEntry): string {
  const meta = [`日期：${entry.date}`, entry.tags.length ? `标签：${entry.tags.join('、')}` : ''].filter(Boolean).join(' · ')
  return `# ${entry.title}\n\n${meta}\n\n${entry.body}\n`
}

/**
 * 截至 today 的连续记录天数。
 * @param dates - 已有记录的日期（YYYY-MM-DD，可重复、可乱序）。
 * @param today - 今天，YYYY-MM-DD。
 * @returns 连续天数；今天没有记录时为 0。
 */
export function streakOf(dates: string[], today: string): number {
  const set = new Set(dates.filter(date => DATE.test(date)))
  if (!set.has(today)) return 0
  const day = new Date(`${today}T00:00:00Z`)
  let streak = 0
  while (set.has(day.toISOString().slice(0, 10))) {
    streak += 1
    day.setUTCDate(day.getUTCDate() - 1)
  }
  return streak
}
