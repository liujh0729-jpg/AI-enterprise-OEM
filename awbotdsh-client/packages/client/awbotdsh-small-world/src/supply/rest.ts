import { platformBaseUrl } from './key.ts'
import {
  SupplyKeyInvalidError,
  SupplyPlatformError,
  SupplyUnavailableError,
  errorMessage,
} from './errors.ts'

const MAX_BODY_BYTES = 2_000_000
const TIMEOUT_MS = 30_000

function timeoutSignal (parent: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort(new Error('timeout')) }, timeoutMs)
  if (!parent) return { signal: controller.signal, dispose: () => { clearTimeout(timer) } }
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([parent, controller.signal]), dispose: () => { clearTimeout(timer) } }
  }
  const abort = (): void => { controller.abort(parent.reason) }
  if (parent.aborted) abort()
  else parent.addEventListener('abort', abort, { once: true })
  return {
    signal: controller.signal,
    dispose: () => { clearTimeout(timer); parent.removeEventListener('abort', abort) },
  }
}

function asRecord (value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** 公开市场读取：同一个 AIPDD Key，固定主机、不跟随跳转、响应大小有上限。 */
async function getJson (apiKey: string, path: string, signal?: AbortSignal, hint = '请稍后重试。'): Promise<unknown> {
  const controller = timeoutSignal(signal, TIMEOUT_MS)
  try {
    const response = await fetch(`${platformBaseUrl()}${path}`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
      redirect: 'manual',
    })
    if (response.status >= 300 && response.status < 400) {
      throw new SupplyPlatformError('AIworkin 返回跳转，已拒绝跟随')
    }
    if (response.status === 401 || response.status === 403) throw new SupplyKeyInvalidError()
    if (response.status === 503) {
      await response.text().catch(() => '')
      throw new SupplyUnavailableError(`AIworkin 服务暂时不可用（上游 HTTP 503）。${hint}`)
    }
    const raw = await response.text()
    if (raw.length > MAX_BODY_BYTES) throw new SupplyPlatformError('AIworkin 返回内容超过大小上限')
    if (!response.ok) {
      throw new SupplyPlatformError(`AIworkin 返回 HTTP ${response.status}${raw ? `：${raw.slice(0, 200)}` : ''}`)
    }
    let body: unknown
    try {
      body = JSON.parse(raw)
    } catch {
      throw new SupplyPlatformError('AIworkin 返回的不是合法 JSON')
    }
    const envelope = asRecord(body)
    if (!envelope) throw new SupplyPlatformError('AIworkin 返回了无法识别的报文')
    const code = Number(envelope.code)
    if (Number.isFinite(code) && code !== 0 && code !== 200) {
      const message = typeof envelope.message === 'string' ? envelope.message : ''
      throw new SupplyPlatformError(`AIworkin 返回失败（code=${code}）${message ? `：${message.slice(0, 300)}` : ''}`)
    }
    return envelope.data
  } catch (error) {
    if (error instanceof SupplyKeyInvalidError || error instanceof SupplyPlatformError) throw error
    if (controller.signal.aborted) throw new SupplyUnavailableError('AIworkin 请求超时')
    throw new SupplyUnavailableError(`AIworkin 平台不可达：${errorMessage(error)}`)
  } finally {
    controller.dispose()
  }
}

export async function marketListings (
  apiKey: string,
  query: {
    direction: string
    keyword?: string
    province?: string
    city?: string
    category?: string
    page?: number
    pageSize?: number
  },
  signal?: AbortSignal,
): Promise<unknown> {
  const search = new URLSearchParams({
    direction: query.direction,
    page: String(query.page ?? 1),
    pageSize: String(query.pageSize ?? 12),
  })
  for (const key of ['keyword', 'province', 'city', 'category'] as const) {
    const value = query[key]
    if (value) search.set(key, value)
  }
  const hint = query.direction === 'SUPPLY'
    ? '公开服务池的大范围查询目前在平台侧失败：先填写关键词、地区或类目再搜索，或切换到需求池；稍后重试。'
    : '公开需求池暂时不可用，请稍后重试。'
  try {
    return await getJson(apiKey, `/market/listings?${search.toString()}`, signal, hint)
  } catch (error) {
    // 平台对部分宽泛查询直接回 400："bad request"。这类拒绝是规则问题而非网络故障，
    // 换成可操作的提示，避免把平台原始报文丢给用户。
    if (error instanceof SupplyPlatformError && /HTTP 400/.test(error.message)) {
      throw new SupplyPlatformError(`${query.direction === 'SUPPLY' ? '服务池' : '需求池'}查询被平台拒绝（HTTP 400）。${hint}`)
    }
    throw error
  }
}

/** 公开类目树（平台 REST）：MCP 权限服务不可用时的退路，只读且与市场筛选同源。 */
export interface PublicCategory {
  id: string
  key: string
  name: string
  nameEn: string
  level: number
  children: PublicCategory[]
}

function categoryOf (value: unknown, level: number): PublicCategory | undefined {
  const row = asRecord(value)
  if (!row || row.enabled === false) return undefined
  const id = typeof row.id === 'string' ? row.id : ''
  const key = typeof row.key === 'string' ? row.key : ''
  if (!id && !key) return undefined
  const children = level === 1 && Array.isArray(row.children)
    ? row.children.map(child => categoryOf(child, 2)).filter((child): child is PublicCategory => child !== undefined)
    : []
  return {
    id,
    key,
    name: typeof row.nameZh === 'string' ? row.nameZh : (typeof row.name === 'string' ? row.name : key),
    nameEn: typeof row.nameEn === 'string' ? row.nameEn : '',
    level,
    children,
  }
}

export async function marketCategories (apiKey: string, direction: string, signal?: AbortSignal): Promise<PublicCategory[]> {
  const payload = await getJson(apiKey, `/market/categories?direction=${encodeURIComponent(direction)}`, signal,
    '类目暂时读不到，请稍后重试。')
  return Array.isArray(payload)
    ? payload.map(row => categoryOf(row, 1)).filter((row): row is PublicCategory => row !== undefined)
    : []
}

export async function marketDetail (apiKey: string, listingId: string, signal?: AbortSignal): Promise<unknown> {
  return getJson(apiKey, `/market/listings/${encodeURIComponent(listingId)}`, signal)
}
