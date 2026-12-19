/**
 * 数据视图：在本地多维表格之上做筛选、排序、分组与聚合，只读计算，不改动存储。
 *
 * 设计借鉴 AFFiNE 的 data-view 预设（filter / sort / group / aggregation 各自独立组合），
 * 但落到本机表模型（DailyField / DailyRow）上，字段类型闭集与 local-tables 保持一致。
 */
import type { DailyField, DailyFieldType, DailyRow } from './types.ts'

/** 一条筛选条件：op 的可用集合由列类型决定。 */
export interface ViewFilter {
  /** 列键（DailyField.fieldKey）。 */
  key: string
  op: FilterOp
  value?: unknown
}

export type FilterOp =
  | 'is'
  | 'is-not'
  | 'is-empty'
  | 'is-not-empty'
  | 'contains'
  | 'not-contains'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'before'
  | 'after'

/** 一条排序规则。 */
export interface ViewSort {
  key: string
  direction: 'asc' | 'desc'
}

/** 聚合函数的闭集。 */
export type AggregateOp = 'count' | 'count-values' | 'sum' | 'avg' | 'min' | 'max'

/** 一个分组：分组值、行数与可选聚合。 */
export interface ViewGroup {
  value: string
  count: number
  aggregates: Record<string, number | null>
}

/** 视图定义与结果。 */
export interface ViewSpec {
  filters?: ViewFilter[]
  sorts?: ViewSort[]
  groupBy?: string
  aggregates?: Record<string, AggregateOp>
}

export interface ViewResult {
  rows: DailyRow[]
  /** 过滤前总行数。 */
  total: number
  /** 过滤后行数。 */
  matched: number
  groups: ViewGroup[]
}

const compareOps = new Set<FilterOp>(['gt', 'gte', 'lt', 'lte', 'before', 'after'])

/** 列类型允许的条件：比较类只用于数值与日期。 */
export function allowedOps(type: DailyFieldType): FilterOp[] {
  const common: FilterOp[] = ['is', 'is-not', 'is-empty', 'is-not-empty']
  switch (type) {
    case 'number':
      return [...common, 'gt', 'gte', 'lt', 'lte']
    case 'date':
      return [...common, 'before', 'after']
    case 'text':
      return [...common, 'contains', 'not-contains']
    default:
      return common
  }
}

function empty(value: unknown): boolean {
  return value === undefined || value === null || value === ''
}

function numberLike(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function timeLike(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? null : parsed
  }
  return null
}

function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'object' || typeof b === 'object') return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  return String(a ?? '') === String(b ?? '')
}

function matches(row: DailyRow, filter: ViewFilter, field: DailyField | undefined): boolean {
  const actual = row.data[filter.key]
  switch (filter.op) {
    case 'is-empty': return empty(actual)
    case 'is-not-empty': return !empty(actual)
    case 'is': return same(actual, filter.value)
    case 'is-not': return !same(actual, filter.value)
    case 'contains': return String(actual ?? '').toLowerCase().includes(String(filter.value ?? '').toLowerCase())
    case 'not-contains': return !String(actual ?? '').toLowerCase().includes(String(filter.value ?? '').toLowerCase())
    default: break
  }
  if (!field || !compareOps.has(filter.op)) return true
  if (field.fieldType === 'date') {
    const left = timeLike(actual)
    const right = timeLike(filter.value)
    if (left === null || right === null) return false
    return filter.op === 'before' ? left < right : filter.op === 'after' ? left > right
      : filter.op === 'gte' ? left >= right : filter.op === 'lte' ? left <= right : left === right
  }
  const left = numberLike(actual)
  const right = numberLike(filter.value)
  if (left === null || right === null) return false
  switch (filter.op) {
    case 'gt': return left > right
    case 'gte': return left >= right
    case 'lt': return left < right
    case 'lte': return left <= right
    default: return left === right
  }
}

function sortValue(value: unknown): number | string {
  const numeric = numberLike(value)
  if (numeric !== null) return numeric
  const time = timeLike(value)
  if (time !== null && typeof value === 'string' && /[-/:]/.test(value)) return time
  return String(value ?? '')
}

/**
 * 执行一个视图：先筛选，再排序，最后按 groupBy 分组并计算聚合。
 * @param fields - 表的列定义。
 * @param rows - 表的全部行（调用方先取齐，分页在视图之后）。
 * @param spec - 视图定义。
 * @returns 过滤后的行、计数与分组结果。
 */
export function runView(fields: readonly DailyField[], rows: readonly DailyRow[], spec: ViewSpec = {}): ViewResult {
  const byKey = new Map(fields.map(field => [field.fieldKey, field]))
  const filters = (spec.filters ?? []).filter(filter => byKey.has(filter.key))
  let matched = rows.filter(row => filters.every(filter => matches(row, filter, byKey.get(filter.key))))
  const sorts = (spec.sorts ?? []).filter(sort => byKey.has(sort.key))
  if (sorts.length) {
    matched = [...matched].sort((a, b) => {
      for (const sort of sorts) {
        const left = sortValue(a.data[sort.key])
        const right = sortValue(b.data[sort.key])
        const order = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right), 'zh')
        if (order !== 0) return sort.direction === 'desc' ? -order : order
      }
      return b.id - a.id
    })
  }
  const groups: ViewGroup[] = []
  if (spec.groupBy && byKey.has(spec.groupBy)) {
    const buckets = new Map<string, DailyRow[]>()
    for (const row of matched) {
      const raw = row.data[spec.groupBy]
      const value = empty(raw) ? '（空）' : Array.isArray(raw) ? raw.map(String).join(', ') : String(raw)
      const bucket = buckets.get(value) ?? []
      bucket.push(row)
      buckets.set(value, bucket)
    }
    const aggregates = Object.entries(spec.aggregates ?? {}) as Array<[string, AggregateOp]>
    for (const [value, bucket] of [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh'))) {
      const result: Record<string, number | null> = {}
      for (const [key, op] of aggregates) result[key] = aggregate(op, bucket, key)
      groups.push({ value, count: bucket.length, aggregates: result })
    }
  }
  return { rows: matched, total: rows.length, matched: matched.length, groups }
}

/**
 * 对一组行的一列做聚合。
 * @param op - 聚合函数。
 * @param rows - 参与聚合的行。
 * @param key - 列键；count 忽略它。
 * @returns 聚合值；该列没有可用值时返回 null。
 */
export function aggregate(op: AggregateOp, rows: readonly DailyRow[], key: string): number | null {
  if (op === 'count') return rows.length
  const values = rows.map(row => row.data[key]).filter(value => !empty(value))
  if (op === 'count-values') return values.length
  const numbers = values.map(numberLike).filter((value): value is number => value !== null)
  if (!numbers.length) return null
  switch (op) {
    case 'sum': return numbers.reduce((sum, value) => sum + value, 0)
    case 'avg': return numbers.reduce((sum, value) => sum + value, 0) / numbers.length
    case 'min': return Math.min(...numbers)
    case 'max': return Math.max(...numbers)
    default: return null
  }
}
