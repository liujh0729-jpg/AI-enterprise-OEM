import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'
import { ORIGIN_KEY_REF } from '../bigdata/constants.ts'
import { loadBigdataSettings } from '../bigdata/settings.ts'
import { strOf } from '../knowledge/narrow.ts'

/** 平台业务数据通道的错误：Key 缺失、租户权限或上游失败都要给出可行动指引。 */
export class PlatformDataError extends Error {
  constructor(readonly code: string, message: string, readonly guidance: string) {
    super(message)
    this.name = 'PlatformDataError'
  }
}

export const PLATFORM_KEY_GUIDANCE = '请在「智慧分析 · 设置」或供需插件中配置 AIPDD API Key（与平台共用同一凭据）；该能力走官方通道，需要有效的平台身份。'

interface Envelope<T> {
  code?: number
  message?: string
  data?: T
}

export interface PlatformDataClientOptions {
  baseUrl?: () => string
  resolveKey?: () => Promise<string>
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

/**
 * 官方业务通道：营销工具的数据查询仍由平台提供，这里只做 thin client。
 * 只读（GET/POST 查询语义），不写平台状态；Key 每次操作重新解析，变更立即生效。
 */
export class PlatformDataClient {
  private readonly fetchImpl: typeof fetch

  constructor(private readonly options: PlatformDataClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  private async baseUrl(): Promise<string> {
    if (this.options.baseUrl) return this.options.baseUrl().replace(/\/+$/, '')
    const settings = await loadBigdataSettings()
    return settings.originBase.replace(/\/+$/, '')
  }

  private async key(): Promise<string> {
    if (this.options.resolveKey) return this.options.resolveKey()
    return ''
  }

  private async send<T>(method: 'GET' | 'POST', path: string, options: { query?: Record<string, unknown>; body?: unknown } = {}): Promise<T> {
    const key = (await this.key()).trim()
    if (!key) throw new PlatformDataError('AIPDD_KEY_REQUIRED', '未配置 AIPDD API Key', PLATFORM_KEY_GUIDANCE)
    const url = new URL(`${await this.baseUrl()}${path}`)
    for (const [name, value] of Object.entries(options.query ?? {})) {
      if (value === undefined || value === null || value === '') continue
      url.searchParams.set(name, strOf(value))
    }
    const init: RequestInit = {
      method,
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${key}`,
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 20_000),
    }
    if (options.body !== undefined) init.body = JSON.stringify(options.body)
    let response: Response
    try {
      response = await this.fetchImpl(url, init)
    } catch (error) {
      throw new PlatformDataError('PLATFORM_UNREACHABLE', `平台不可达：${error instanceof Error ? error.message : String(error)}`, '检查网络与平台地址后重试。')
    }
    let payload: Envelope<T>
    try {
      payload = await response.json() as Envelope<T>
    } catch (error) {
      // 网关错误页不是 JSON：按上游失败处理，不泄露正文
      void error
      throw new PlatformDataError('PLATFORM_UNREACHABLE', `平台返回非 JSON（HTTP ${response.status}）`, '稍后重试；若持续失败请检查平台地址。')
    }
    if (!response.ok || (typeof payload.code === 'number' && payload.code !== 0)) {
      const message = typeof payload.message === 'string' && payload.message ? payload.message : `HTTP ${response.status}`
      const guidance = response.status === 401 || response.status === 403
        ? '平台身份无效或无租户权限：请检查 AIPDD API Key 与账号权限。'
        : '平台业务接口返回错误：请检查参数与数据范围后重试。'
      throw new PlatformDataError(`PLATFORM_${payload.code ?? response.status}`, message, guidance)
    }
    return (payload.data ?? ({} as T))
  }

  async get<T>(path: string, query: Record<string, unknown> = {}): Promise<T> {
    return this.send<T>('GET', path, { query })
  }

  async post<T>(path: string, body: unknown): Promise<T> {
    return this.send<T>('POST', path, { body })
  }
}

/** 用宿主凭据与大数据域同一平台地址构造客户端。 */
export function createPlatformClient(ctx: Context, options: PlatformDataClientOptions = {}): Promise<PlatformDataClient> {
  return Promise.resolve(new PlatformDataClient({
    ...options,
    resolveKey: async () => ((await resolveCredentialRef(ctx, credentialRef(ORIGIN_KEY_REF)).catch(() => undefined)) ?? '').trim(),
  }))
}
