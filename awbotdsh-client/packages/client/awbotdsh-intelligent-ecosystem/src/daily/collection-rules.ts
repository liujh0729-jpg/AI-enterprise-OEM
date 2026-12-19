/**
 * 集合规则集：把筛选 / 排序 / 分组 / 聚合保存成带名字的视图预设。
 *
 * 借鉴 AFFiNE 的 collection-rules，但这里只做纯函数解析与描述：按真实列定义校验列键，
 * 把中英文条件别名归一化为 data-view 的 FilterOp，未知字段一律忽略，不接触存储、文件系统与网络。
 */
import type { DailyField } from './types.ts'
import type { AggregateOp, FilterOp, ViewFilter, ViewSpec, ViewSort } from './data-view.ts'
import { allowedOps } from './data-view.ts'

/** 一条可保存的规则集：视图预设加上展示用的名字与说明。 */
export interface CollectionRuleSet {
  id: string
  name: string
  description: string
  view: ViewSpec
}

const MAX_ID = 80
const MAX_NAME = 60
const MAX_DESCRIPTION = 200
const UNNAMED = '未命名规则集'

/** 条件别名：中文与英文都指向 data-view 的规范 FilterOp。 */
const OP_ALIASES: ReadonlyMap<string, FilterOp> = new Map<string, FilterOp>([
  ['等于', 'is'], ['is', 'is'],
  ['不等于', 'is-not'], ['is-not', 'is-not'],
  ['为空', 'is-empty'], ['is-empty', 'is-empty'],
  ['非空', 'is-not-empty'], ['is-not-empty', 'is-not-empty'],
  ['包含', 'contains'], ['contains', 'contains'],
  ['不包含', 'not-contains'], ['not-contains', 'not-contains'],
  ['大于', 'gt'], ['gt', 'gt'],
  ['大于等于', 'gte'], ['gte', 'gte'],
  ['小于', 'lt'], ['lt', 'lt'],
  ['小于等于', 'lte'], ['lte', 'lte'],
  ['早于', 'before'], ['before', 'before'],
  ['晚于', 'after'], ['after', 'after'],
])

/** 摘要里展示的中文条件名。 */
const OP_LABELS: ReadonlyMap<FilterOp, string> = new Map<FilterOp, string>([
  ['is', '等于'], ['is-not', '不等于'], ['is-empty', '为空'], ['is-not-empty', '非空'],
  ['contains', '包含'], ['not-contains', '不包含'], ['gt', '大于'], ['gte', '大于等于'],
  ['lt', '小于'], ['lte', '小于等于'], ['before', '早于'], ['after', '晚于'],
])

const AGGREGATE_OPS: readonly AggregateOp[] = ['count', 'count-values', 'sum', 'avg', 'min', 'max']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 取字符串并按码点截断，避免截断代理对。 */
function clip(value: string, max: number): string {
  const chars = Array.from(value)
  return chars.length > max ? chars.slice(0, max).join('') : value
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseFilters(raw: unknown, byKey: Map<string, DailyField>): ViewFilter[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const filters: ViewFilter[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const key = text(item.key)
    if (!key) continue
    const field = byKey.get(key)
    if (!field) throw new Error(`筛选列「${key}」不存在`)
    const opText = text(item.op) || 'is'
    const op = OP_ALIASES.get(opText.toLowerCase())
    if (!op || !allowedOps(field.fieldType).includes(op)) throw new Error(`列「${key}」不支持条件「${opText}」`)
    const filter: ViewFilter = { key, op }
    if ('value' in item) filter.value = item.value
    filters.push(filter)
  }
  return filters.length ? filters : undefined
}

function parseSorts(raw: unknown, byKey: Map<string, DailyField>): ViewSort[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const sorts: ViewSort[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const key = text(item.key)
    if (!key) continue
    if (!byKey.has(key)) throw new Error(`排序列「${key}」不存在`)
    sorts.push({ key, direction: item.direction === 'desc' ? 'desc' : 'asc' })
  }
  return sorts.length ? sorts : undefined
}

function parseGroupBy(raw: unknown, byKey: Map<string, DailyField>): string | undefined {
  const key = text(raw)
  if (!key) return undefined
  if (!byKey.has(key)) throw new Error(`分组列「${key}」不存在`)
  return key
}

function parseAggregates(raw: unknown, byKey: Map<string, DailyField>): Record<string, AggregateOp> | undefined {
  if (!isRecord(raw)) return undefined
  const entries: Array<[string, AggregateOp]> = []
  for (const [key, value] of Object.entries(raw)) {
    if (!byKey.has(key)) throw new Error(`聚合列「${key}」不存在`)
    const opText = text(value)
    const op = AGGREGATE_OPS.find(candidate => candidate === opText)
    if (!op) throw new Error(`列「${key}」不支持聚合「${opText || String(value)}」`)
    entries.push([key, op])
  }
  return entries.length ? Object.fromEntries(entries) : undefined
}

/**
 * 校验并归一化一条规则集。
 * @param raw - 原始规则集（通常来自保存的配置 JSON）。
 * @param fields - 表的列定义，用于校验列键与条件。
 * @returns 归一化后的规则集；id / name / description 按长度上限截断，name 为空时为「未命名规则集」。
 * @throws 筛选、排序、分组、聚合引用了不存在的列，或条件 / 聚合函数不被该列类型支持时，抛出中文错误。
 */
export function parseRuleSet(raw: unknown, fields: readonly DailyField[]): CollectionRuleSet {
  if (!isRecord(raw)) throw new Error('规则集必须是对象')
  const byKey = new Map(fields.map(field => [field.fieldKey, field]))
  const viewRaw = isRecord(raw.view) ? raw.view : {}
  const view: ViewSpec = {}
  const filters = parseFilters(viewRaw.filters, byKey)
  if (filters) view.filters = filters
  const sorts = parseSorts(viewRaw.sorts, byKey)
  if (sorts) view.sorts = sorts
  const groupBy = parseGroupBy(viewRaw.groupBy, byKey)
  if (groupBy) view.groupBy = groupBy
  const aggregates = parseAggregates(viewRaw.aggregates, byKey)
  if (aggregates) view.aggregates = aggregates
  return {
    id: clip(text(raw.id), MAX_ID) || 'rule-set',
    name: clip(text(raw.name), MAX_NAME) || UNNAMED,
    description: clip(text(raw.description), MAX_DESCRIPTION),
    view,
  }
}

/**
 * 解析一组规则集：输入是数组时逐条调用 parseRuleSet。
 * @param raw - 原始规则集数组；非数组输入视为空。
 * @param fields - 表的列定义。
 * @returns 合法的规则集，以及被跳过条目的下标与原因。
 */
export function ruleSetsOf(raw: unknown, fields: readonly DailyField[]): {
  sets: CollectionRuleSet[]
  skipped: Array<{ index: number; reason: string }>
} {
  const sets: CollectionRuleSet[] = []
  const skipped: Array<{ index: number; reason: string }> = []
  if (Array.isArray(raw)) {
    raw.forEach((item, index) => {
      try {
        sets.push(parseRuleSet(item, fields))
      } catch (error) {
        skipped.push({ index, reason: error instanceof Error ? error.message : String(error) })
      }
    })
  }
  return { sets, skipped }
}

function valueText(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

/**
 * 生成一行人类可读摘要，例如「客户表：城市 等于 北京，按 金额 降序，按 城市 分组（金额: sum）」。
 * @param set - 已归一化的规则集。
 * @returns 规则集名字加上筛选、排序、分组与聚合的简述。
 */
export function describeRuleSet(set: CollectionRuleSet): string {
  const parts: string[] = []
  for (const filter of set.view.filters ?? []) {
    const label = OP_LABELS.get(filter.op) ?? filter.op
    const value = filter.op === 'is-empty' || filter.op === 'is-not-empty' ? '' : valueText(filter.value)
    parts.push(value ? `${filter.key} ${label} ${value}` : `${filter.key} ${label}`)
  }
  for (const sort of set.view.sorts ?? []) {
    parts.push(`按 ${sort.key} ${sort.direction === 'desc' ? '降序' : '升序'}`)
  }
  const aggregates = Object.entries(set.view.aggregates ?? {}).map(([key, op]) => `${key}: ${op}`)
  if (set.view.groupBy) {
    parts.push(`按 ${set.view.groupBy} 分组${aggregates.length ? `（${aggregates.join('，')}）` : ''}`)
  } else if (aggregates.length) {
    parts.push(`聚合 ${aggregates.join('，')}`)
  }
  return `${set.name}：${parts.length ? parts.join('，') : '空规则'}`
}
