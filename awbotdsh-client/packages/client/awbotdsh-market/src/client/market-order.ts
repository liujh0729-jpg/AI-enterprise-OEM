/**
 * 插件广场列表的排序、合并与重试节奏（纯函数，便于单测）。
 *
 * 优先级：GitHub releases > 本地/远程目录（catalog.json + plugins-index.json）> SkillHub 目录。
 * 同一插件（name + owner 相同）只保留一行，高优先级来源覆盖低优先级；其余保持原顺序。
 */

/** 插件卡片行：市场端点返回异构 JSON，字段都可能是空的。 */
export interface MarketRow {
  name?: string
  owner?: string
  source?: string
  [field: string]: unknown
}

/** GitHub releases 源在列表中的排位。 */
const GITHUB_RANK = 0
/** 随包与远程目录插件。 */
const CATALOG_RANK = 1
/** SkillHub 插件目录（仅展示，不可安装）。 */
const SKILLHUB_RANK = 2

/**
 * 来源的展示优先级。
 * @param source - 行上的 source 字段。
 * @returns 0 表示 GitHub releases，2 表示 SkillHub，其余目录来源（bundled/remote）为 1。
 */
export function sourceRank(source: unknown): number {
  if (source === 'github-releases') return GITHUB_RANK
  if (source === 'skillhub') return SKILLHUB_RANK
  return CATALOG_RANK
}

/**
 * 行的去重键。
 * @param row - 插件行。
 * @returns `name + owner`；两者都为空时为空串。
 */
export function marketKey(row: MarketRow): string {
  return `${row.name ?? ''}\u0000${row.owner ?? ''}`
}

/**
 * 稳定排序：先按来源优先级，再按传入顺序。
 * @param rows - 待排序的行。
 * @returns 新数组，原序在同优先级内保持不变。
 */
export function sortMarketRows<T extends MarketRow>(rows: readonly T[]): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => sourceRank(left.row.source) - sourceRank(right.row.source) || left.index - right.index)
    .map(entry => entry.row)
}

/**
 * 合并新到的一批行：新批次决定顺序，同键时保留优先级更高的一行，旧列表里未被覆盖的行接在后面。
 * @param current - 当前列表。
 * @param incoming - 新到的行（通常是完整的一次搜索结果）。
 * @returns 合并后的新数组。
 */
export function mergeMarketRows<T extends MarketRow>(current: readonly T[], incoming: readonly T[]): T[] {
  const existing = new Map<string, T>()
  for (const row of current) existing.set(marketKey(row), row)
  const merged: T[] = []
  const placed = new Set<string>()
  for (const row of incoming) {
    const key = marketKey(row)
    if (placed.has(key)) continue
    placed.add(key)
    const previous = existing.get(key)
    merged.push(previous !== undefined && sourceRank(previous.source) < sourceRank(row.source) ? previous : row)
  }
  for (const row of current) {
    const key = marketKey(row)
    if (placed.has(key)) continue
    placed.add(key)
    merged.push(row)
  }
  return sortMarketRows(merged)
}

/** 骨架屏卡片数：一行 3 列的整行。 */
export const SKELETON_CARDS = 6

export { nextRetryDelay } from '../retry.ts'
