/**
 * 断言 / 提取表达式求值（JMESPath 子集），对齐 HttpRunner v5 的响应对象结构：
 * - 顶层字段：`status_code`、`headers`、`cookies`、`body`、`proto`、`elapsed_ms`、`text`；
 * - 点号路径：`body.args.foo1`、`headers.Content-Type`（带连字符的键需写成 `headers."Content-Type"`）；
 * - 方括号下标：`body.items[0].id`；
 * - 管道与投影等高级语法不支持，表达式无法解析时返回表达式本身（与 HttpRunner 行为一致，不抛错）。
 */

/** 表达式求值结果。 */
export interface ExpressionResult {
  /** 取到的值；字段不存在时为 undefined。 */
  value: unknown
  /** 表达式是否被成功支持并求值。 */
  resolved: boolean
}

/**
 * 把表达式拆成路径片段：支持 `a.b[0]."c-d"`、`['a-b']`、`a[0][1]`。
 * @param expr - 表达式文本。
 * @returns 片段数组：字符串为对象键，数字为数组下标；解析失败返回 null。
 */
export function tokenizeExpression(expr: string): Array<string | number> | null {
  const tokens: Array<string | number> = []
  let i = 0
  const text = expr.trim()
  if (text === '') return null
  while (i < text.length) {
    const ch = text[i]
    if (ch === '.') { i += 1; continue }
    if (ch === '[') {
      const close = text.indexOf(']', i)
      if (close < 0) return null
      const inner = text.slice(i + 1, close).trim()
      if (/^-?\d+$/.test(inner)) {
        tokens.push(Number(inner))
      } else {
        const quoted = inner.replace(/^['"]|['"]$/g, '')
        if (quoted === '') return null
        tokens.push(quoted)
      }
      i = close + 1
      continue
    }
    if (ch === '"' || ch === '\'') {
      const close = text.indexOf(ch, i + 1)
      if (close < 0) return null
      tokens.push(text.slice(i + 1, close))
      i = close + 1
      continue
    }
    let end = i
    while (end < text.length && text[end] !== '.' && text[end] !== '[') end += 1
    const key = text.slice(i, end)
    if (key === '') return null
    tokens.push(key)
    i = end
  }
  return tokens
}

/**
 * 在响应对象上按表达式取值。
 * @param expr - 表达式（如 `status_code`、`headers."Content-Type"`、`body.data.list[0].id`）。
 * @param source - 响应对象。
 * @returns 求值结果。
 */
export function searchExpression(expr: string, source: unknown): ExpressionResult {
  const tokens = tokenizeExpression(expr)
  if (tokens === null) return { value: expr, resolved: false }
  let current: unknown = source
  for (const token of tokens) {
    if (current === null || current === undefined) return { value: undefined, resolved: true }
    if (typeof token === 'number') {
      if (!Array.isArray(current)) return { value: undefined, resolved: true }
      const index = token < 0 ? current.length + token : token
      current = current[index]
      continue
    }
    if (Array.isArray(current)) {
      // 对数组投影取每个元素的键（JMESPath 的 `arr[].key` / `arr.key` 简化语义）
      current = current.map(item => item !== null && typeof item === 'object' ? (item as Record<string, unknown>)[token] : undefined)
      continue
    }
    if (typeof current !== 'object') return { value: undefined, resolved: true }
    const record = current as Record<string, unknown>
    if (token in record) {
      current = record[token]
      continue
    }
    // 头字段大小写不敏感：`headers.Content-Type` 也能命中 `content-type`。
    const lower = token.toLowerCase()
    const matchedKey = Object.keys(record).find(key => key.toLowerCase() === lower)
    current = matchedKey === undefined ? undefined : record[matchedKey]
  }
  return { value: current, resolved: true }
}
