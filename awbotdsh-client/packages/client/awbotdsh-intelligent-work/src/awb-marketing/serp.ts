import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'

/** Google 潜客搜索走 SerpAPI（https://serpapi.com/）；Key 只存宿主凭据服务。 */
export const SERPAPI_KEY_REF = 'SERPAPI_API_KEY'
export const SERPAPI_ENDPOINT = 'https://serpapi.com/search.json'

export class SerpApiError extends Error {
  constructor(readonly code: string, message: string, readonly guidance: string) {
    super(message)
    this.name = 'SerpApiError'
  }
}

export interface SerpSource {
  title: string
  url: string
  snippet: string
}

export interface SerpResult {
  answer: string
  sources: SerpSource[]
}

interface SerpOptions {
  resolveKey?: () => Promise<string>
  fetchImpl?: typeof fetch
  endpoint?: string
  timeoutMs?: number
}

function text (value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeSources (raw: unknown): SerpSource[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item, index) => {
    if (!item || typeof item !== 'object') return []
    const row = item as Record<string, unknown>
    const url = text(row.link) || text(row.url)
    if (!url) return []
    return [{
      title: text(row.title) || `结果 ${index + 1}`,
      url,
      snippet: text(row.snippet) || text(row.description),
    }]
  })
}

function answerOf (payload: Record<string, unknown>): string {
  const direct = text(payload.answer)
  if (direct) return direct
  const box = payload.answer_box
  if (box && typeof box === 'object' && !Array.isArray(box)) {
    const row = box as Record<string, unknown>
    return text(row.answer) || text(row.snippet) || text(row.result)
  }
  const graph = payload.knowledge_graph
  if (graph && typeof graph === 'object' && !Array.isArray(graph)) {
    return text((graph as Record<string, unknown>).description)
  }
  return ''
}

export class SerpApiClient {
  private readonly fetchImpl: typeof fetch

  constructor (private readonly options: SerpOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  static fromContext (ctx: Context, options: SerpOptions = {}): SerpApiClient {
    return new SerpApiClient({
      ...options,
      resolveKey: options.resolveKey ?? (async () => ((await resolveCredentialRef(ctx, credentialRef(SERPAPI_KEY_REF)).catch(() => undefined)) ?? '').trim()),
    })
  }

  async search (query: string, maxResults = 10): Promise<SerpResult> {
    const clean = query.trim()
    if (!clean) throw new SerpApiError('PARAM_INVALID', '请填写搜索关键词或场景', '输入关键词后再搜索。')
    const key = ((await this.options.resolveKey?.()) ?? '').trim()
    if (!key) {
      throw new SerpApiError('SERPAPI_KEY_REQUIRED', '未配置 SerpAPI Key', '请到「营销工具 · 设置」填写 SerpAPI API Key（https://serpapi.com/ 控制台可复制）。')
    }
    const endpoint = this.options.endpoint ?? SERPAPI_ENDPOINT
    const url = new URL(endpoint)
    url.searchParams.set('engine', 'google')
    url.searchParams.set('q', clean)
    url.searchParams.set('num', String(Math.max(1, Math.min(20, Math.floor(maxResults || 10)))))
    url.searchParams.set('hl', 'zh-cn')
    url.searchParams.set('api_key', key)
    let response: Response
    try {
      response = await this.fetchImpl(url, { signal: AbortSignal.timeout(this.options.timeoutMs ?? 30_000) })
    } catch (error) {
      throw new SerpApiError('SERPAPI_UNREACHABLE', `SerpAPI 不可达：${error instanceof Error ? error.message : String(error)}`, '检查网络后重试。')
    }
    let payload: unknown = null
    try {
      payload = await response.json()
    } catch {
      // 网关错误页不是 JSON：按上游失败处理
    }
    if (!response.ok) {
      const message = typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `HTTP ${response.status}`
      const guidance = response.status === 401 || response.status === 403
        ? 'SerpAPI Key 无效或无权限：请到「营销工具 · 设置」更新 Key。'
        : 'SerpAPI 返回错误：请稍后重试。'
      throw new SerpApiError(`SERPAPI_${response.status}`, message, guidance)
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new SerpApiError('SERPAPI_INVALID_RESPONSE', 'SerpAPI 返回数据异常', '稍后重试；若持续失败请检查 SerpAPI 账户状态。')
    }
    const page = payload as Record<string, unknown>
    const upstreamError = text(page.error)
    if (upstreamError) {
      throw new SerpApiError('SERPAPI_ERROR', upstreamError, '检查 SerpAPI Key 与账户额度后重试。')
    }
    return { answer: answerOf(page), sources: normalizeSources(page.organic_results) }
  }
}
