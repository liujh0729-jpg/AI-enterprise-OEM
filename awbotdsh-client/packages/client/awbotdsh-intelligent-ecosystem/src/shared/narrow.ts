/**
 * 无类型 JSON 边界上的收窄工具：外部数据（模型返回、HTTP body、宿主服务）先经
 * 这里转成可检查的 Record/数组/标量，再进入业务逻辑；不改变原有取值语义。
 *
 * 与 `knowledge/narrow.ts` 同源：知识库是独立 tsconfig 子工程（rootDir 限定在
 * `src/knowledge`），不能反向依赖 `shared`；非知识域一律从本文件取用。
 */

/** 判断是否为纯对象（非数组、非 null）。 */
function isRecord (value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 收窄为对象；数组、null、标量一律得到空对象。 */
export function record (value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

/** 收窄为记录数组；非数组得到空数组，非对象成员被剔除。 */
export function records (value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

/** 收窄为数组；非数组得到空数组。 */
export function list (value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** 读取标量文本：字符串原样，有限数字/布尔转文本，其它得到 fallback。 */
export function text (value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return String(value)
  return fallback
}

/** 读取数值：数字原样，数字字符串转数值，其它得到 fallback。 */
export function num (value: unknown, fallback = 0): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback
  if (typeof value === 'string') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  return fallback
}

/** 读取布尔：非布尔得到 fallback。 */
export function flag (value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * Read a scalar as text.
 * @param value - the value to read.
 * @returns strings unchanged, finite numbers and booleans stringified, and everything else empty.
 */
export function strOf (value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/** 读取错误对象的 code 字段（ENOENT/EEXIST 一类）；其它得到空字符串。 */
export function codeOf (value: unknown): string {
  return text(record(value).code)
}

/** 读取 Error.message；非 Error 或无 message 时按标量文本处理，其它得到空字符串。 */
export function messageOf (value: unknown): string {
  const message = record(value).message
  return typeof message === 'string' ? message : ''
}

/** 读取正则/切分结果的组：越界或非字符串得到空串，屏蔽两套 tsconfig 的索引严格度差异。 */
export function group (values: ArrayLike<string> | null | undefined, index: number): string {
  return values === null || values === undefined ? '' : text(values[index])
}
