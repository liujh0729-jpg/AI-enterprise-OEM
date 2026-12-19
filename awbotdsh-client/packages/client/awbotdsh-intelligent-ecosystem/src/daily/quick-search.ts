/**
 * 本地速查：跨知识库、表格、PPT、演示画布等本地产物的统一检索与排序（纯排序层）。
 *
 * 借鉴 AFFiNE 的 quicksearch：各域只提供 QuickItem，打分、过滤与分组集中在这里，
 * 保证同样的查询在任何入口得到同样的顺序。
 */

/** 可检索的产物种类。 */
export type QuickItemKind =
  | 'knowledge' | 'table' | 'row' | 'ppt' | 'slide' | 'presentation' | 'frame'
  | 'word' | 'excel' | 'mindmap' | 'flowchart' | 'prototype' | 'pdf' | 'memo' | 'code' | 'file'
  | 'collection' | 'journal' | 'clip'

/** 一个可检索条目；text 是正文或说明，不参与展示。 */
export interface QuickItem {
  id: string
  kind: QuickItemKind
  title: string
  text?: string
  updatedAt?: string
  favorites?: number
}

/** 命中条目：分数与命中的最高依据。 */
export interface QuickHit extends QuickItem {
  score: number
  reason: string
}

const DAY = 24 * 60 * 60 * 1000

/** 时间加成：7 天内 +10，30 天内 +5，其余 0；无法解析按最旧处理。 */
function recencyBonus(updatedAt: string | undefined, now: number): number {
  const time = updatedAt ? Date.parse(updatedAt) : Number.NaN
  if (Number.isNaN(time)) return 0
  const age = now - time
  return age <= 7 * DAY ? 10 : age <= 30 * DAY ? 5 : 0
}

/** 查询里每个字符都出现在文本中时视为包含（中文逐字命中）。 */
function looseIncludes(haystack: string, needle: string): boolean {
  if (haystack.includes(needle)) return true
  let index = 0
  for (const character of needle) {
    index = haystack.indexOf(character, index)
    if (index < 0) return false
    index += character.length
  }
  return true
}

/** 单条打分；不命中任何词时返回 null。 */
function scoreItem(item: QuickItem, terms: string[], now: number): { score: number; reason: string } | null {
  const title = item.title.toLowerCase()
  const body = (item.text ?? '').toLowerCase()
  let score = 0
  let reason = ''
  const raise = (points: number, why: string): void => {
    score += points
    if (!reason || points > 40) reason = why
  }
  for (const term of terms) {
    const titleHas = looseIncludes(title, term)
    const bodyHas = looseIncludes(body, term)
    if (!titleHas && !bodyHas) return null
    if (title === term) raise(100, '标题完全匹配')
    else if (title.startsWith(term)) raise(60, '标题前缀匹配')
    else if (titleHas) raise(40, '标题包含')
    else raise(15, '正文包含')
    if (titleHas) score += 10
  }
  score += Math.min(50, Math.max(0, Math.floor(item.favorites ?? 0)) * 5)
  score += recencyBonus(item.updatedAt, now)
  if (!reason) reason = terms.length ? '命中' : '最近更新'
  return { score, reason }
}

/**
 * 检索并排序条目。
 * @param items - 候选条目。
 * @param query - 查询串；为空时按最近更新排序。
 * @param options - 数量上限（默认 20，最大 100）、种类过滤与只看收藏。
 * @returns 按分数、更新时间、id 稳定排序的命中。
 */
export function searchItems(
  items: readonly QuickItem[],
  query: string,
  options: { limit?: number; kinds?: QuickItemKind[]; favoritesOnly?: boolean } = {},
): QuickHit[] {
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 20) || 20))
  const allowed = options.kinds ? new Set(options.kinds) : undefined
  const pool = items.filter(item => (!allowed || allowed.has(item.kind)) && (!options.favoritesOnly || (item.favorites ?? 0) > 0))
  const now = Date.now()
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const hits: QuickHit[] = []
  for (const item of pool) {
    if (!terms.length) {
      hits.push({ ...item, score: recencyBonus(item.updatedAt, now), reason: '最近更新' })
      continue
    }
    const scored = scoreItem(item, terms, now)
    if (scored) hits.push({ ...item, ...scored })
  }
  return hits
    .sort((a, b) => b.score - a.score
      || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
      || a.id.localeCompare(b.id))
    .slice(0, limit)
}

/**
 * 按种类分组，组顺序取首次出现的顺序。
 * @param hits - 已排序的命中。
 * @returns 各组及其条目。
 */
export function groupHits(hits: readonly QuickHit[]): Array<{ kind: QuickItemKind; items: QuickHit[] }> {
  const groups = new Map<QuickItemKind, QuickHit[]>()
  for (const hit of hits) {
    const list = groups.get(hit.kind) ?? []
    list.push(hit)
    groups.set(hit.kind, list)
  }
  return [...groups.entries()].map(([kind, items]) => ({ kind, items }))
}
