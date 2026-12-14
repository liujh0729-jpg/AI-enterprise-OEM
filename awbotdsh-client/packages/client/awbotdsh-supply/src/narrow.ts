/**
 * 未类型化 JSON 的取值助手：把来源不明、结构化的值收敛成可比较的标量文本，
 * 避免直接 String() 得到 '[object Object]' 之类的默认格式。
 */

/**
 * 把任意值读成纯文本。
 * @param value - 待读取的值。
 * @returns 字符串原样返回，有限数字与布尔转成文本，其余（含对象、数组、假值）为空串。
 */
export function strOf(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}
