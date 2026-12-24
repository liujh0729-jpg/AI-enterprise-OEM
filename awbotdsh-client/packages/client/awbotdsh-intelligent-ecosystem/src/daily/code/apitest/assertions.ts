/**
 * 断言比较器（名字与语义对齐 HttpRunner v5 的 internal/builtin/assertion.go 与 docs/builtin.md）：
 * eq / equals / equal、lt / less_than、le / less_or_equals、gt / greater_than、ge / greater_or_equals、
 * ne / not_equal、str_eq / string_equals、equal_fold、len_eq / length_equals / length_equal、
 * len_gt / count_gt / length_greater_than、len_ge / count_ge / length_greater_or_equals、
 * len_lt / count_lt / length_less_than、len_le / count_le / length_less_or_equals、
 * contains、contained_by、type_match、regex_match、startswith、endswith。
 */

/** 比较器函数：actual 为实际值，expected 为期望值，返回是否通过。 */
export type Comparator = (actual: unknown, expected: unknown) => boolean

/** 支持的值类型名（用于 type_match）。 */
function typeName(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** 把期望的长度值解析成非负整数；非法时返回 null。 */
function lengthOf(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const n = Number(value)
  if (!Number.isFinite(n) || !Number.isInteger(n)) return null
  return n
}

/** 可测长度的实际值：字符串、数组、对象（键数量）；其余返回 null。 */
function actualLength(value: unknown): number | null {
  if (typeof value === 'string' || Array.isArray(value)) return value.length
  if (value !== null && typeof value === 'object') return Object.keys(value).length
  return null
}

/** 宽松相等（对应 testify EqualValues）：数字按数值比较（不做字符串到数字的隐式转换），对象按 JSON 语义比较。 */
function looseEqual(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true
  if (typeof actual === 'number' && typeof expected === 'number') return Number.isFinite(actual) && Number.isFinite(expected) && actual === expected
  if (actual !== null && expected !== null && typeof actual === 'object' && typeof expected === 'object') {
    return JSON.stringify(actual) === JSON.stringify(expected)
  }
  return false
}

/** 数值比较：任一侧无法转成有限数字时判失败。 */
function numericCompare(actual: unknown, expected: unknown): number | null {
  if (typeof actual === 'boolean' || typeof expected === 'boolean') return null
  if (actual === null || actual === undefined || expected === null || expected === undefined) return null
  const a = Number(actual)
  const e = Number(expected)
  if (!Number.isFinite(a) || !Number.isFinite(e)) return null
  return a - e
}

/**
 * 构造长度比较器：实际值可测长度、期望值是非负整数时用 `compare(length, expectedLength)` 判定。
 * @param compare - 长度比较函数。
 * @returns 比较器。
 */
function lengthComparator(compare: (length: number, expectedLength: number) => boolean): Comparator {
  return (actual, expected) => {
    const expectedLength = lengthOf(expected)
    const length = actualLength(actual)
    return expectedLength !== null && length !== null && compare(length, expectedLength)
  }
}

/** 包含判断：数组按元素（宽松相等），对象按键，字符串按子串。 */
function looseContains(container: unknown, item: unknown): boolean {
  if (typeof container === 'string') return container.includes(String(item))
  if (Array.isArray(container)) return container.some(entry => looseEqual(entry, item))
  if (container !== null && typeof container === 'object') {
    return Object.prototype.hasOwnProperty.call(container, String(item))
  }
  return false
}

/** 断言比较器表：键为 HttpRunner 的 assert 名，值为比较器。 */
export const COMPARATORS: Record<string, Comparator> = {
  eq: looseEqual,
  equals: looseEqual,
  equal: looseEqual,
  ne: (actual, expected) => !looseEqual(actual, expected),
  not_equal: (actual, expected) => !looseEqual(actual, expected),
  lt: (actual, expected) => { const diff = numericCompare(actual, expected); return diff !== null && diff < 0 },
  less_than: (actual, expected) => { const diff = numericCompare(actual, expected); return diff !== null && diff < 0 },
  le: (actual, expected) => { const diff = numericCompare(actual, expected); return diff !== null && diff <= 0 },
  less_or_equals: (actual, expected) => { const diff = numericCompare(actual, expected); return diff !== null && diff <= 0 },
  gt: (actual, expected) => { const diff = numericCompare(actual, expected); return diff !== null && diff > 0 },
  greater_than: (actual, expected) => { const diff = numericCompare(actual, expected); return diff !== null && diff > 0 },
  ge: (actual, expected) => { const diff = numericCompare(actual, expected); return diff !== null && diff >= 0 },
  greater_or_equals: (actual, expected) => { const diff = numericCompare(actual, expected); return diff !== null && diff >= 0 },
  str_eq: (actual, expected) => String(actual) === String(expected),
  string_equals: (actual, expected) => String(actual) === String(expected),
  equal_fold: (actual, expected) => {
    if (typeof actual !== 'string' || typeof expected !== 'string') return false
    return actual.toLowerCase() === expected.toLowerCase()
  },
  len_eq: lengthComparator((length, expectedLength) => length === expectedLength),
  length_equals: lengthComparator((length, expectedLength) => length === expectedLength),
  length_equal: lengthComparator((length, expectedLength) => length === expectedLength),
  len_gt: lengthComparator((length, expectedLength) => length > expectedLength),
  count_gt: lengthComparator((length, expectedLength) => length > expectedLength),
  length_greater_than: lengthComparator((length, expectedLength) => length > expectedLength),
  len_ge: lengthComparator((length, expectedLength) => length >= expectedLength),
  count_ge: lengthComparator((length, expectedLength) => length >= expectedLength),
  length_greater_or_equals: lengthComparator((length, expectedLength) => length >= expectedLength),
  len_lt: lengthComparator((length, expectedLength) => length < expectedLength),
  count_lt: lengthComparator((length, expectedLength) => length < expectedLength),
  length_less_than: lengthComparator((length, expectedLength) => length < expectedLength),
  len_le: lengthComparator((length, expectedLength) => length <= expectedLength),
  count_le: lengthComparator((length, expectedLength) => length <= expectedLength),
  length_less_or_equals: lengthComparator((length, expectedLength) => length <= expectedLength),
  contains: looseContains,
  contained_by: (actual, expected) => looseContains(expected, actual),
  type_match: (actual, expected) => typeName(actual) === typeName(expected),
  regex_match: (actual, expected) => {
    if (typeof actual !== 'string' || typeof expected !== 'string') return false
    try {
      return new RegExp(expected).test(actual)
    } catch {
      return false
    }
  },
  startswith: (actual, expected) => typeof actual === 'string' && typeof expected === 'string' && actual.startsWith(expected),
  endswith: (actual, expected) => typeof actual === 'string' && typeof expected === 'string' && actual.endsWith(expected),
}

/**
 * 按断言名执行一次比较。
 * @param comparator - HttpRunner 的 assert 名。
 * @param actual - 实际值。
 * @param expected - 期望值。
 * @returns 是否通过；未知断言名抛错。
 */
export function compareValues(comparator: string, actual: unknown, expected: unknown): boolean {
  const fn = COMPARATORS[comparator]
  if (fn === undefined) throw new Error(`不支持的断言方法：${comparator}`)
  return fn(actual, expected)
}
