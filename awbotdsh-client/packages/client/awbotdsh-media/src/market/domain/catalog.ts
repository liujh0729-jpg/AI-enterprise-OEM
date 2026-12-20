/**
 * 工作流市场的纯领域逻辑：排序、筛选、封面兜底与分页。
 *
 * 数据来源由适配器提供（本机 ComfyUI userdata / 平台创意社区）；
 * 这里只做不依赖 IO 的变换，便于单测覆盖排序与边界。
 */
import type { MarketSort, MarketWorkflowCard } from '../../contract/market.js'

/** 排序：推荐按来源给的推荐序（原序），热门按运行+点赞，最新按更新时间。 */
export function sortMarket<T extends MarketWorkflowCard>(rows: readonly T[], sort: MarketSort): T[] {
  const copy = [...rows]
  if (sort === 'hot') {
    return copy.sort((left, right) => (right.runCount + right.likeCount) - (left.runCount + left.likeCount))
  }
  if (sort === 'new') {
    return copy.sort((left, right) => timestamp(right.updatedAt) - timestamp(left.updatedAt))
  }
  return copy
}

/** ISO 时间戳；非法值为 0，保证排序稳定不抛错。 */
function timestamp(value: string): number {
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** 关键字过滤：标题、简介、标签、作者，忽略大小写。 */
export function filterMarket<T extends MarketWorkflowCard>(rows: readonly T[], keyword: string): T[] {
  const needle = keyword.trim().toLowerCase()
  if (!needle) return [...rows]
  return rows.filter(row => [row.title, row.summary, row.author, ...row.tags, row.categoryLabel]
    .some(text => text.toLowerCase().includes(needle)))
}

/** 分类过滤；空字符串表示全部。 */
export function filterCategory<T extends MarketWorkflowCard>(rows: readonly T[], category: string): T[] {
  if (!category) return [...rows]
  return rows.filter(row => row.category === category)
}

/** 切一页；页码从 1 开始，越界时给空页而不是抛错。 */
export function paginate<T>(rows: readonly T[], page: number, pageSize: number): { items: T[]; total: number; page: number } {
  const size = Math.max(1, Math.trunc(pageSize))
  const current = Math.max(1, Math.trunc(page))
  const start = (current - 1) * size
  return { items: rows.slice(start, start + size), total: rows.length, page: current }
}

/**
 * 封面兜底：没有封面时返回 null，由界面渲染默认封面（黑底白字 AIPDD）。
 * @param covers - 封面地址列表。
 * @returns 第一张封面或 null。
 */
export function firstCover(covers: readonly string[]): string | null {
  const first = covers.find(cover => typeof cover === 'string' && cover.trim() !== '')
  return first ?? null
}

/** 从分类计数里生成页签：按出现顺序，附带计数。 */
export function categoryTabs<T extends { category: string; categoryLabel: string }>(
  rows: readonly T[],
): Array<{ key: string; label: string; count: number }> {
  const counts = new Map<string, { label: string; count: number }>()
  for (const row of rows) {
    const entry = counts.get(row.category) ?? { label: row.categoryLabel, count: 0 }
    entry.count += 1
    counts.set(row.category, entry)
  }
  return [...counts.entries()].map(([key, value]) => ({ key, label: value.label, count: value.count }))
}
