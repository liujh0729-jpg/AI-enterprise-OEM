/**
 * 数据报表：跨平台的账号 / 作品指标汇总与导出（CSV / JSON）。
 *
 * 移植自 AiToEarn / CreatorHub 的统计口径，数据全部来自本地快照与本地库，
 * 不请求任何外部服务。导出内容由调用方决定写到哪里（数字资产本地仓库）。
 */
import type { HubModule } from './hub.ts'

export const REPORT_RANGES: ReadonlyArray<{ value: string; label: string; days: number }> = [
  { value: '7d', label: '近 7 天', days: 7 },
  { value: '30d', label: '近 30 天', days: 30 },
  { value: '90d', label: '近 90 天', days: 90 },
]

export interface ReportRow { platform: string; accounts: number; works: number; plays: number; likes: number; comments: number }

/** 按平台汇总作品指标。 */
export function summarizeByPlatform (rows: Array<{ platform: string; plays: number; likes: number; comments: number }>, accountCounts: Record<string, number>): ReportRow[] {
  const map = new Map<string, ReportRow>()
  for (const row of rows) {
    const entry = map.get(row.platform) || { platform: row.platform, accounts: accountCounts[row.platform] || 0, works: 0, plays: 0, likes: 0, comments: 0 }
    entry.works += 1
    entry.plays += row.plays
    entry.likes += row.likes
    entry.comments += row.comments
    map.set(row.platform, entry)
  }
  for (const [platform, count] of Object.entries(accountCounts)) {
    if (!map.has(platform)) map.set(platform, { platform, accounts: count, works: 0, plays: 0, likes: 0, comments: 0 })
  }
  return [...map.values()].sort((a, b) => b.plays - a.plays)
}

/** 行集合 → CSV（字段转义引号与逗号）。 */
export function toCsv (rows: Array<Record<string, unknown>>): string {
  if (!rows.length) return ''
  const keys = Object.keys(rows[0] ?? {})
  const escape = (value: unknown): string => {
    const text = value === undefined || value === null ? '' : String(value)
    return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text
  }
  return [keys.join(',')].concat(rows.map(row => keys.map(key => escape(row[key])).join(','))).join('\n')
}

export function createReportModule (): HubModule {
  return {
    name: 'report',
    actions: ['report'],
    read: async (deps, action, query) => {
      if (action !== 'report') throw new Error('接口不存在')
      const range = REPORT_RANGES.find(item => item.value === query.get('range')) ?? REPORT_RANGES[0] ?? { value: '7d', label: '近 7 天', days: 7 }
      const since = Date.now() - range.days * 86_400_000
      const db = deps.store.snapshot()
      const works = db.works.filter(item => !item.capturedAt || new Date(item.capturedAt).getTime() >= since)
      const accountCounts: Record<string, number> = {}
      for (const account of db.accounts) accountCounts[account.platform] = (accountCounts[account.platform] || 0) + 1
      const rows = summarizeByPlatform(works, accountCounts)
      const totals = rows.reduce((sum, row) => ({
        works: sum.works + row.works, plays: sum.plays + row.plays, likes: sum.likes + row.likes, comments: sum.comments + row.comments,
      }), { works: 0, plays: 0, likes: 0, comments: 0 })
      return { range: range.value, ranges: REPORT_RANGES, rows, totals, generatedAt: new Date().toISOString() }
    },
    write: async (deps, action, body) => {
      if (action === 'report/export') {
        const format = body.format === 'json' ? 'json' : 'csv'
        const db = deps.store.snapshot()
        const rows = db.works.map(item => ({ id: item.id, platform: item.platform, title: item.title, author: item.author, plays: item.plays, likes: item.likes, comments: item.comments, capturedAt: item.capturedAt }))
        const content = format === 'json' ? JSON.stringify(rows, null, 2) : toCsv(rows)
        return { fileName: `matrix-report-${new Date().toISOString().slice(0, 10)}.${format}`, content, count: rows.length }
      }
      if (action === 'report/save') {
        const fileName = String(body.fileName || 'matrix-report.csv')
        const content = String(body.content || '')
        if (!content) throw new Error('没有可保存的报表内容：先生成报表')
        const path = await deps.saveAsset(fileName, new TextEncoder().encode(content))
        return { saved: true, path }
      }
      throw new Error('接口不存在')
    },
  }
}
