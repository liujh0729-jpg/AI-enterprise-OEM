/**
 * 文献检索：本机知识库 + 网页检索合并成文献行。
 * 知识库摘录按空行分段（首行标题、其余为片段）；网页结果保留链接与摘要。
 */
import { randomUUID } from 'node:crypto'
import type { TenderWeb } from '../tender-service.ts'
import type { LiteratureRow } from './types.ts'

export interface LiteratureDeps {
  /** 本机知识检索：按项目名与查询词返回可注入的条目文本。 */
  knowledge(project: string, query: string, limit: number): string
  web: TenderWeb
}

export interface LiteratureQuery {
  query?: string
  limit?: number
  /** 项目标题与目标：查询词缺省时用它们检索。 */
  projectTitle: string
  goal: string
}

const DEFAULT_LIMIT = 10
const MAX_LIMIT = 30

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** 把一条文献归一成合法行；没有标题的行丢弃。 */
export function normalizeLiterature(raw: unknown): LiteratureRow | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const title = text(row.title, 300)
  if (!title) return null
  return {
    id: text(row.id, 80) || randomUUID(),
    title,
    url: text(row.url, 800),
    snippet: text(row.snippet, 1200),
    source: row.source === 'knowledge' ? 'knowledge' : 'web',
    picked: row.picked === true,
    addedAt: text(row.addedAt, 40),
  }
}

/**
 * 知识库摘录转文献行：每段（空行分隔）首行是标题，其余是片段。
 * @param excerpt - knowledge() 返回的文本。
 * @param now - 入库时间戳。
 */
export function literatureFromKnowledge(excerpt: string, now: string): LiteratureRow[] {
  return excerpt
    .split(/\n{2,}/)
    .map(block => block.trim())
    .filter(Boolean)
    .map((block) => {
      const [first = '', ...rest] = block.split('\n')
      return {
        id: randomUUID(),
        title: first.trim().slice(0, 300),
        url: '',
        snippet: rest.join('\n').trim().slice(0, 1200),
        source: 'knowledge' as const,
        picked: false,
        addedAt: now,
      }
    })
    .filter(row => row.title)
}

/** 去重键：有链接按链接，否则按标题。 */
export function literatureKey(row: LiteratureRow): string {
  return (row.url || row.title).trim().toLowerCase()
}

/**
 * 检索一次文献：知识库与本机网页检索并行取回，按链接/标题去重。
 * 网页检索失败时只返回知识库结果，离线也能继续。
 * @returns 本次检索到的新行（未与已有文献合并）。
 */
export async function collectLiterature(deps: LiteratureDeps, input: LiteratureQuery, signal?: AbortSignal): Promise<LiteratureRow[]> {
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(input.limit ?? DEFAULT_LIMIT)))
  const query = text(input.query, 200) || `${input.projectTitle} ${input.goal}`.trim()
  if (!query) throw new Error('请先填写项目标题或检索关键词')
  const now = new Date().toISOString()
  const rows: LiteratureRow[] = literatureFromKnowledge(
    deps.knowledge(input.projectTitle, query, Math.min(limit, 6)),
    now,
  )
  const found = await deps.web.search({ query, maxResults: limit }, signal).catch(() => ({ sources: [] }))
  for (const item of found.sources) {
    if (!/^https?:\/\//i.test(item.url)) continue
    rows.push({
      id: randomUUID(),
      title: text(item.title, 300) || item.url,
      url: item.url.slice(0, 800),
      snippet: text(item.snippet ?? item.summary, 1200),
      source: 'web',
      picked: false,
      addedAt: now,
    })
  }
  const seen = new Set<string>()
  return rows.filter((row) => {
    const key = literatureKey(row)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
