/**
 * 平台侧状态的只读来源：配对档案、API 广场授权段、平台积分余额、上游 AWcoin 余额。
 *
 * 与 `awbotdsh-link` 的既有分工一致：配对档案由 link 写在 `$DSH_HOME/awbotdsh-link/link.json`，
 * 本模块只读它，绝不改写，也不回显任何令牌。`GET /api/public/awbotdsh/model-config` 在
 * 既有的渠道清单之外追加 `apiPlaza` 段（`{ enabled, baseUrl, apiKey, reason }`）；
 * 旧版平台没有这一段时按「积分通道不可用」处理，不静默改用 AIPDD 直连。
 * 明文 `ek_` 只写本机凭据库（`AWBOTDSH_API_PLAZA_KEY`），配置文件里只留引用与掩码。
 */
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import { AIPDD_KEY_REF, API_PLAZA_KEY_REF, PLATFORM_KEY_REF } from '../core/credentials.ts'
import { dshHome, readJsonFile, statePath, writeJson0600 } from '../core/fs.ts'
import { recordOf, strOf } from '../core/json.js'
import { isLoopbackHost } from '../core/platform-url.ts'
import type { PlazaState } from './types.ts'

/**
 * 凭据名只在公共内核定义一次，这里继续 re-export（测试与同域模块从 plaza 取名）。
 * - `API_PLAZA_KEY_REF`：平台为 API 广场签发的 Key（与后端方案 §8.3 同一口径）。
 * - `AIPDD_KEY_REF`：与供需服务、AIPDD 多模态、模型 → AIPDD 共用的用户自有 `sk-` Key。
 * - `PLATFORM_KEY_REF`：配对后平台也会写这把站内 Key；`ek_` 缺失时作为积分通道的备用来源。
 */
export { AIPDD_KEY_REF, API_PLAZA_KEY_REF, PLATFORM_KEY_REF, dshHome }
/** AIPDD 直连的上游网关根地址；私有部署可用环境变量覆盖，只接受 http(s)。 */
export const AWCOIN_MEDIA_DEFAULT_BASE = 'https://app.aipdd.work/v1'
const AWCOIN_MEDIA_BASE_ENV = 'AWBOTDSH_MEDIA_AWCOIN_BASE_URL'
const PLAZA_SYNC_MS = 5 * 60_000
const PLAZA_CALL_MS = 20_000
const PLATFORM_SITES_DEFAULT_BASE = 'https://api.aipdd.work'
const AWCOIN_PATHS = ['/user/info', '/wallet', '/wallet/balance', '/balance', '/user/balance', '/account/balance'] as const
const AWCOIN_FIELDS = ['awcoin', 'awcoinbalance', 'availablebalance', 'balance', 'coin', 'amount'] as const
const AWCOIN_TIMEOUT_MS = 5_000

/** 读 `plaza.json`：缺失、不可读或非对象时按空对象处理。 */
async function readJson(path: string): Promise<Record<string, unknown>> {
  return recordOf(await readJsonFile(path))
}

function plazaFile(): string {
  return statePath('awbotdsh-media-api', 'plaza.json')
}

/** 只接受 https（回环可 http）的地址；非法值返回空串，由调用方按「未配置」处理。 */
function cleanHttp(raw: unknown): string {
  const value = strOf(raw).trim().replace(/\/+$/, '')
  if (!value) return ''
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return ''
  }
  if (url.protocol === 'http:') return isLoopbackHost(url.hostname) ? value : ''
  return url.protocol === 'https:' ? value : ''
}

/** 归一网关根地址：站点根补 `/v1`，已带 `/v1` 的原样保留，绝不叠出第二个 `/v1`。 */
export function normalizeGatewayBase(raw: unknown): string {
  const value = cleanHttp(raw)
  if (!value) return ''
  const url = new URL(value)
  let path = url.pathname.replace(/\/+$/, '')
  if (path.endsWith('/api/v1')) path = path.slice(0, -'/api/v1'.length)
  if (path === '' || path === '/') path = '/v1'
  else if (!path.endsWith('/v1')) path = `${path}/v1`
  return `${url.origin}${path}`
}

/** awbotdsh-link 的配对档案：平台地址与主机令牌，只读。 */
export interface LinkProfile {
  baseUrl: string
  paired: boolean
  loggedIn: boolean
  siteName: string
  token: string
  userToken: string
}

/** 读 link.json；未配对时各字段为空，不抛错。 */
export async function readLinkProfile(): Promise<LinkProfile> {
  const raw = await readJson(statePath('awbotdsh-link', 'link.json'))
  const baseUrl = cleanHttp(raw.baseUrl)
  const token = strOf(raw.token).trim()
  const userToken = strOf(raw.userToken).trim()
  return {
    baseUrl,
    token,
    userToken,
    siteName: strOf(raw.siteName),
    paired: Boolean(baseUrl && token),
    loggedIn: Boolean(baseUrl && userToken),
  }
}

/** AIPDD 直连通道的出站根地址：只来自环境变量或内置常量，不接受调用方传入的 URL。 */
export function awcoinMediaBase(): string {
  const raw = (process.env[AWCOIN_MEDIA_BASE_ENV] || AWCOIN_MEDIA_DEFAULT_BASE).trim()
  const base = normalizeGatewayBase(raw)
  if (!base) throw new Error(`${AWCOIN_MEDIA_BASE_ENV} 不是合法的 http(s) 地址`)
  return base
}

/** 平台站点根地址（设置面板跳 `/api-plaza` 看目录与文档）。 */
export function platformSiteBase(link: LinkProfile): string {
  return link.baseUrl
}

/** 平台「API 广场」页面地址；未配对时返回空串，面板按不可跳转处理。 */
export function platformCatalogUrl(baseUrl: string): string {
  const site = cleanHttp(baseUrl)
  return site ? `${site}/api-plaza` : ''
}

/** 掩码后的 Key，永不含明文。 */
export function maskSecret(value: string): string {
  const clean = value.trim()
  if (!clean) return ''
  return clean.length <= 7 ? '****' : `${clean.slice(0, 3)}****${clean.slice(-4)}`
}

/**
 * 带 `x-bot-token` 的只读平台调用。
 * 固定 `redirect: 'manual'`：跳转会换 origin，主机令牌不该跟着出去。
 * @param base - 平台站点根地址。
 * @param token - 主机令牌，仅用于本次请求头。
 * @param path - 平台路径。
 * @returns 解析后的 JSON，非 2xx 或非法 JSON 时抛错。
 */
async function botCall(base: string, token: string, path: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${base}${path}`, {
    headers: { accept: 'application/json', 'x-bot-token': token },
    redirect: 'manual',
    signal: AbortSignal.timeout(PLAZA_CALL_MS),
  }).catch(() => null)
  if (response === null) throw new Error('平台不可达，无法读取 API 广场授权状态')
  if (response.status >= 300 && response.status < 400) throw new Error('平台返回跳转，已拒绝跟随')
  const data = recordOf(await response.json().catch(() => null))
  if (response.status === 401) throw new Error('主机令牌已失效，请在「设置 → 账号与余额」重新配对')
  if (!response.ok || data.ok !== true) {
    throw new Error(strOf(data.message) || `平台返回 HTTP ${response.status}`)
  }
  return data
}

/** 本机缓存的广场状态（不含明文 Key）。 */
interface PlazaCache {
  state: PlazaState
  fetchedAt: number
}

/**
 * API 广场授权的读取与同步：`model-config` 的 `apiPlaza` 段落进本机凭据库与 `plaza.json`。
 * 平台未启用、字段缺失或旧版平台没有该段时，只记录原因，不做任何通道兜底。
 */
export class PlazaProbe {
  private cache: PlazaCache | null = null

  constructor(private readonly ctx: Context) {}

  /** 不触发网络的本地视图：先取内存，再取落盘，最后才是「尚未同步」。 */
  async cached(): Promise<PlazaState> {
    if (this.cache !== null && Date.now() - this.cache.fetchedAt < PLAZA_SYNC_MS) return this.cache.state
    const stored = await readJson(plazaFile())
    if (Object.keys(stored).length > 0) {
      const state: PlazaState = {
        paired: Boolean(cleanHttp(stored.baseUrl) || stored.paired === true),
        enabled: stored.enabled === true,
        baseUrl: normalizeGatewayBase(stored.baseUrl),
        reason: strOf(stored.reason),
        keyConfigured: stored.keyConfigured === true,
        masked: strOf(stored.masked),
        syncedAt: strOf(stored.syncedAt),
      }
      this.cache = { state, fetchedAt: Date.now() }
      return state
    }
    const link = await readLinkProfile()
    return {
      paired: link.paired,
      enabled: false,
      baseUrl: '',
      reason: link.paired
        ? '尚未取到平台的 API 广场配置：打开「设置 → 接口能力」点「重新读取平台配置」，或稍后由心跳自动同步'
        : '还没有配对平台账号：请到「设置 → 账号与余额」完成设备绑定',
      keyConfigured: await this.hasPlazaKey(),
      masked: await this.maskedPlazaKey(),
      syncedAt: '',
    }
  }

  /**
   * 向平台取一次 `apiPlaza` 并落盘。
   * @param force - false 时命中 5 分钟缓存直接返回。
   * @returns 最新的广场状态；网络失败保留上一次状态并带上失败原因。
   */
  async sync(force: boolean = true): Promise<PlazaState> {
    if (!force) return this.cached()
    const link = await readLinkProfile()
    if (!link.paired) {
      const state: PlazaState = {
        paired: false, enabled: false, baseUrl: '', keyConfigured: false, masked: '', syncedAt: '',
        reason: '还没有配对平台账号：请到「设置 → 账号与余额」用平台地址 + 绑定码完成配对',
      }
      await this.remember(state)
      return state
    }
    try {
      const data = await botCall(link.baseUrl, link.token, '/api/public/awbotdsh/model-config')
      const plaza = recordOf(data.apiPlaza)
      const hasSection = Object.keys(plaza).length > 0
      const apiKey = strOf(plaza.apiKey).trim()
      if (apiKey) await this.storePlazaKey(apiKey)
      const state: PlazaState = {
        paired: true,
        enabled: hasSection && plaza.enabled === true,
        baseUrl: normalizeGatewayBase(plaza.baseUrl) || normalizeGatewayBase(link.baseUrl),
        reason: !hasSection
          ? '平台未提供 API 广场配置（旧版平台或未上架接口）：请升级平台，或在「设置 → 接口能力」改用 AIPDD 直连通道'
          : plaza.enabled === true
            ? strOf(plaza.reason)
            : strOf(plaza.reason) || '平台已关闭 API 广场：请在平台后台「API 广场 → 策略」打开对接总开关',
        keyConfigured: Boolean(apiKey) || await this.hasPlazaKey(),
        masked: apiKey ? maskSecret(apiKey) : await this.maskedPlazaKey(),
        syncedAt: new Date().toISOString(),
      }
      await this.remember(state)
      return state
    } catch (error) {
      const state: PlazaState = {
        ...(await this.cached()),
        paired: true,
        reason: error instanceof Error ? error.message : String(error),
      }
      return state
    }
  }

  /** 凭据库里是否已有平台签发的 `ek_` / `lk_`。 */
  async hasPlazaKey(): Promise<boolean> {
    return (await this.plazaKey()) !== ''
  }

  /** 积分通道可用的 Key：优先广场专用凭据，其次配对时下发的站内 Key。 */
  async plazaKey(): Promise<string> {
    const stored = (await resolveCredentialRef(this.ctx, credentialRef(API_PLAZA_KEY_REF)).catch(() => '') || '').trim()
    if (/^(?:ek_|lk_)/.test(stored)) return stored
    const fallback = (await resolveCredentialRef(this.ctx, credentialRef(PLATFORM_KEY_REF)).catch(() => '') || '').trim()
    return /^(?:ek_|lk_)/.test(fallback) ? fallback : ''
  }

  /** 掩码后的 Key，供状态与面板展示。 */
  async maskedPlazaKey(): Promise<string> {
    const key = await this.plazaKey()
    if (key) return maskSecret(key)
    const stored = await readJson(plazaFile())
    return strOf(stored.masked)
  }

  /** 取用户平台的积分余额；未登录或平台不返回时给出 `null` 与原因。 */
  async pointsBalance(): Promise<{ value: number | null; source: string }> {
    const link = await readLinkProfile()
    if (!link.loggedIn) return { value: null, source: 'unpaired' }
    try {
      const data = await botCall(link.baseUrl, link.userToken, '/api/public/awbotdsh/session')
      const balance = Number(recordOf(data.points).balance)
      return Number.isFinite(balance) ? { value: balance, source: '/api/public/awbotdsh/session' } : { value: null, source: 'unavailable' }
    } catch {
      return { value: null, source: 'unavailable' }
    }
  }

  private async storePlazaKey(apiKey: string): Promise<void> {
    if (!/^(?:ek_|lk_)/.test(apiKey)) return
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) return
    await credentials.set(credentialRef(API_PLAZA_KEY_REF), apiKey).catch(() => undefined)
  }

  private async remember(state: PlazaState): Promise<void> {
    this.cache = { state, fetchedAt: Date.now() }
    // plaza.json carries channel addresses and key masks: reuse the 0700 directory /
    // 0600 file writer so an existing world-readable file is tightened too.
    await writeJson0600(plazaFile(), {
      paired: state.paired,
      enabled: state.enabled,
      baseUrl: state.baseUrl,
      reason: state.reason,
      keyConfigured: state.keyConfigured,
      masked: state.masked,
      keyRef: API_PLAZA_KEY_REF,
      syncedAt: state.syncedAt,
    }).catch(() => undefined)
  }
}

/** 上游账户服务根：与 awbotdsh-link 的 `aipddAccountBaseUrl()` 同一口径。 */
export function aipddAccountBase(): string {
  return cleanHttp(process.env.AIPDD_ACCOUNT_BASE_URL || PLATFORM_SITES_DEFAULT_BASE) || PLATFORM_SITES_DEFAULT_BASE
}

function awcoinNumber(raw: unknown): number | null {
  const flat = new Map<string, unknown>()
  const walk = (node: unknown, depth: number): void => {
    if (!node || typeof node !== 'object' || depth > 3) return
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      const name = key.toLowerCase().replace(/_/g, '')
      if (!flat.has(name)) flat.set(name, value)
      if (value && typeof value === 'object' && depth < 2) walk(value, depth + 1)
    }
  }
  walk(raw, 0)
  for (const field of AWCOIN_FIELDS) {
    const value = flat.get(field)
    const amount = Number(value)
    if (value !== null && value !== undefined && value !== '' && Number.isFinite(amount)) return amount
  }
  return null
}

/**
 * 已绑定 `sk-` Key 时读取上游 AWcoin 可用余额；未绑定 `unbound`，都拿不到 `unavailable`。
 * 端点顺序与 awbotdsh-link 的余额探测保持一致（同一上游账户服务）。
 * @param ctx - Host context carrying the shared AIPDD credential.
 * @returns the numeric balance and the endpoint that answered.
 */
export async function awcoinBalance(ctx: Context): Promise<{ value: number | null; source: string }> {
  const key = (await resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF)).catch(() => '') || '').trim()
  if (!key) return { value: null, source: 'unbound' }
  const base = aipddAccountBase()
  const configured = (process.env.AIPDD_BALANCE_PATH || '').trim()
  const paths = configured ? [`/${configured.replace(/^\/+/, '')}`] : AWCOIN_PATHS
  for (const path of paths) {
    const response = await fetch(`${base}${path}`, {
      headers: { accept: 'application/json', 'x-api-key': key },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(AWCOIN_TIMEOUT_MS),
    }).catch(() => null)
    if (response === null) break
    if (!response.ok) continue
    const body = recordOf(await response.json().catch(() => null))
    let data: unknown = body
    if (Object.keys(body).length > 0 && 'code' in body) {
      const code = Number(body.code)
      if (code !== 0 && code !== 200) continue
      data = body.data
    }
    const amount = awcoinNumber(data)
    if (amount !== null) return { value: amount, source: path }
  }
  return { value: null, source: 'unavailable' }
}
