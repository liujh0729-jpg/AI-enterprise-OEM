/** 无类型输入（请求体、模型 JSON）的收敛小工具；插件内各模块共用一份口径。 */

/** 未知值 → 文本：对象一律取空串，避免 [object Object] 被当成有效内容。 */
export function text(value: unknown, max = 4000): string {
  if (typeof value === 'string') return value.slice(0, max)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).slice(0, max)
  if (Array.isArray(value)) {
    return value.map(item => text(item, max)).filter(Boolean).join(',').slice(0, max)
  }
  return ''
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 非空守卫：配合 map(...).filter(defined) 收窄可空项。 */
export function defined<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined
}

export function str(value: unknown, max = 600): string {
  return text(value).trim().slice(0, max)
}

export function strList(value: unknown, max = 400, limit = 12): string[] {
  if (!Array.isArray(value)) return []
  return value.map(item => str(item, max)).filter(Boolean).slice(0, limit)
}

export function score(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(text(value).replace(/[^\d.-]/g, ''))
  if (!Number.isFinite(parsed)) return 0
  return Math.max(0, Math.min(100, Math.round(parsed)))
}
