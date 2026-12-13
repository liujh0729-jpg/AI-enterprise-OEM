import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'

/** DataForSEO 凭据：登录名与密码都存宿主凭据服务，界面只显示掩码。 */
export const DATAFORSEO_LOGIN_REF = 'DATAFORSEO_LOGIN'
export const DATAFORSEO_PASSWORD_REF = 'DATAFORSEO_PASSWORD'
export const DATAFORSEO_ENDPOINT = 'https://api.dataforseo.com/v3'

export class DataForSeoError extends Error {
  constructor (readonly code: string, message: string, readonly guidance: string) {
    super(message)
    this.name = 'DataForSeoError'
  }
}

export interface DataForSeqKeyword {
  keyword: string
  volume: number | null
  cpc: number | null
  difficulty: number | null
  intent: string
}

interface Options {
  resolveLogin?: () => Promise<string>
  resolvePassword?: () => Promise<string>
  fetchImpl?: typeof fetch
  endpoint?: string
  timeoutMs?: number
}

function num (value: unknown): number | null {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** DataForSEO 客户端：只用用户自己的 Key，缺 Key 时抛出可行动错误。 */
export class DataForSeoClient {
  private readonly fetchImpl: typeof fetch

  constructor (private readonly options: Options = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  static fromContext (ctx: Context, options: Options = {}): DataForSeoClient {
    return new DataForSeoClient({
      ...options,
      resolveLogin: options.resolveLogin ?? (async () => ((await resolveCredentialRef(ctx, credentialRef(DATAFORSEO_LOGIN_REF)).catch(() => undefined)) ?? '').trim()),
      resolvePassword: options.resolvePassword ?? (async () => ((await resolveCredentialRef(ctx, credentialRef(DATAFORSEO_PASSWORD_REF)).catch(() => undefined)) ?? '').trim()),
    })
  }

  async ready (): Promise<boolean> {
    return Boolean((await this.options.resolveLogin?.()) && (await this.options.resolvePassword?.()))
  }

  /** 关键词搜索量：调用 DataForSEO Labs 关键词概览。 */
  async keywordOverview (keywords: string[], locationCode = 2840, languageCode = 'zh'): Promise<DataForSeqKeyword[]> {
    const login = (await this.options.resolveLogin?.()) ?? ''
    const password = (await this.options.resolvePassword?.()) ?? ''
    if (!login || !password) {
      throw new DataForSeoError('DATAFORSEO_KEY_REQUIRED', '未配置 DataForSEO 凭据', '请到「营销工具 → SEO → 设置」填写 DataForSEO 登录名与密码。')
    }
    const endpoint = this.options.endpoint ?? DATAFORSEO_ENDPOINT
    const url = `${endpoint}/keywords_data/google_ads/search_volume/live`
    const body = [{ keywords: keywords.slice(0, 700), location_code: locationCode, language_code: languageCode }]
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Basic ' + Buffer.from(`${login}:${password}`).toString('base64'),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 60_000),
      })
    } catch (error) {
      throw new DataForSeoError('DATAFORSEO_UNREACHABLE', `DataForSEO 不可达：${error instanceof Error ? error.message : String(error)}`, '检查网络后重试。')
    }
    const payload = await response.json().catch(() => null) as Record<string, unknown> | null
    if (!response.ok) {
      throw new DataForSeoError(`DATAFORSEO_${response.status}`, `DataForSEO HTTP ${response.status}`, response.status === 401 ? '凭据无效：请更新 DataForSEO 登录名与密码。' : '稍后重试。')
    }
    const tasks = Array.isArray((payload as { tasks?: unknown }).tasks) ? (payload as { tasks: Array<Record<string, unknown>> }).tasks : []
    const result = tasks[0]?.result
    const rows = Array.isArray(result) ? result as Array<Record<string, unknown>> : []
    return rows.map(row => ({
      keyword: String(row.keyword ?? ''),
      volume: num(row.search_volume),
      cpc: num(row.cpc),
      difficulty: num(row.competition_index ?? row.competition),
      intent: '',
    })).filter(row => row.keyword)
  }
}
