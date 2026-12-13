/**
 * AIPDD / AIworkin API Key 的唯一读写入口：与供需服务、AIPDD 多模态、
 * 模型 provider `aipdd`、小世界 AIworkin 连接共用同一个凭据名。
 */
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'

/** 平台各消费方共用的凭据名。 */
export const AIPDD_KEY_REF = 'AIPDD_API_KEY'
/** 与平台签发形态无关：Key 是否有效交给平台验证接口，本地只拒绝空值与空白。 */
export const AIWORKIN_DEFAULT_BASE_URL = 'https://api.aiworkin.com'
/** 平台官网入口；接口主机不是用户认知里的「平台地址」，两个站点都在线。 */
export const AIWORKIN_PLATFORM_SITES = 'https://www.aipdd.work / https://www.aiworkin.com'
/** AIPDD 模型网关：Key 验真走这里的鉴权接口，公开市场列表不能证明 Key 有效。 */
const AIPDD_MODEL_DEFAULT_BASE_URL = 'https://app.aipdd.work/v1'

const VERIFY_TIMEOUT_MS = 20_000
const MAX_BODY_BYTES = 200_000
const SHARED_WITH = '供需服务、AIPDD 多模态、模型 → AIPDD、小世界 AIworkin 连接'
const KEY_REFS = ['AIPDD_API_KEY', 'DEEPSEEK_API_KEY', 'AWBOTDSH_PLATFORM_KEY'] as const

/** 聚合设置页展示的状态；密钥明文永不进入返回值。 */
export interface KeyStatus {
  configured: boolean
  masked: string
  source: string
  verifiedAt: string
  baseUrl: string
  platformSites: string
  sharedWith: string
}

/** 本页验证成功后记录的展示用元数据。 */
export interface KeyMeta {
  masked?: string
  verifiedAt?: string
}

function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function keyMetaFile(): string {
  return join(dshHome(), 'awbotdsh-link', 'api-key.json')
}

export async function readKeyMeta(): Promise<KeyMeta> {
  try {
    const raw: unknown = JSON.parse(await readFile(keyMetaFile(), 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const record = raw as Record<string, unknown>
    return {
      ...(typeof record.masked === 'string' ? { masked: record.masked } : {}),
      ...(typeof record.verifiedAt === 'string' ? { verifiedAt: record.verifiedAt } : {}),
    }
  } catch {
    return {}
  }
}

async function writeKeyMeta(meta: KeyMeta): Promise<void> {
  const file = keyMetaFile()
  const payload: KeyMeta = {}
  if (meta.masked) payload.masked = meta.masked
  if (meta.verifiedAt) payload.verifiedAt = meta.verifiedAt
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temp, JSON.stringify(payload, null, 2), { mode: 0o600 })
  await rename(temp, file)
  await chmod(file, 0o600).catch(() => undefined)
}

/** 上游账户服务根：AWcoin 只读余额从这里取，可用 AIPDD_ACCOUNT_BASE_URL 覆盖。 */
export function aipddAccountBaseUrl(): string {
  const raw = (process.env.AIPDD_ACCOUNT_BASE_URL || 'https://api.aipdd.work').trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('AIPDD_ACCOUNT_BASE_URL 不是合法地址')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('AIPDD_ACCOUNT_BASE_URL 只支持 http/https')
  return raw
}

/** 候选余额端点：与后台 AwcoinClient 的探测顺序一致，`AIPDD_BALANCE_PATH` 可直接指定。 */
const AWCOIN_PATHS = ['/user/info', '/wallet', '/wallet/balance', '/balance', '/user/balance', '/account/balance'] as const
/** 余额字段按名称优先级取；`frozenBalance` 是冻结额，不是可用余额。 */
const AWCOIN_FIELDS = ['awcoin', 'awcoinbalance', 'availablebalance', 'balance', 'coin', 'amount'] as const
const AWCOIN_TIMEOUT_MS = 5_000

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
 * 已配置 AIPDD Key 时读取上游 AWcoin 可用余额；未配置返回 `unbound`，都拿不到返回 `unavailable`。
 * 只读展示，不写入任何凭据或计费状态。
 * @param ctx - Host context carrying the shared AIPDD credential.
 * @returns the numeric balance and the endpoint that answered, or a reason it is absent.
 */
export async function awcoinBalance(ctx: Context): Promise<{ value: number | null; source: string }> {
  const value = await resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF)).catch(() => '')
  const key = (value || '').trim()
  if (!key) return { value: null, source: 'unbound' }
  const base = aipddAccountBaseUrl()
  const configured = (process.env.AIPDD_BALANCE_PATH || '').trim()
  const paths = configured ? [`/${configured.replace(/^\/+/, '')}`] : AWCOIN_PATHS
  for (const path of paths) {
    let response: Response
    try {
      response = await fetch(`${base}${path}`, {
        headers: { accept: 'application/json', 'x-api-key': key },
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(AWCOIN_TIMEOUT_MS),
      })
    } catch {
      // The upstream is unreachable or timed out; later paths share the same host.
      break
    }
    if (!response.ok) continue
    const body = await response.json().catch(() => null) as Record<string, unknown> | null
    let data: unknown = body
    if (body !== null && 'code' in body) {
      const code = Number(body.code)
      if (code !== 0 && code !== 200) continue
      data = body.data
    }
    const amount = awcoinNumber(data)
    if (amount !== null) return { value: amount, source: path }
  }
  return { value: null, source: 'unavailable' }
}

/** 平台地址可私有部署；只接受 http/https，非法值直接报错。 */
export function platformBaseUrl(): string {
  const raw = (process.env.AIWORKIN_BASE_URL || AIWORKIN_DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('AIWORKIN_BASE_URL 不是合法地址')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('AIWORKIN_BASE_URL 只支持 http/https')
  return raw
}

export function validateKeyFormat(value: unknown): string {
  const key = typeof value === 'string' ? value.trim() : ''
  if (!key) throw new Error('请填写 AIPDD API Key')
  // 不做长度或前缀判断：Key 的有效性以平台验证接口为准，避免合法 Key 被本地规则误拒。
  if (/\s/u.test(key)) throw new Error('AIPDD API Key 不能包含空白字符')
  if (key.includes('*')) throw new Error('不要粘贴掩码后的 Key，请填写完整 Key')
  return key
}

export function maskKey(key: string): string {
  const clean = key.trim()
  return clean.length <= 7 ? 'sk-****' : `${clean.slice(0, 3)}****${clean.slice(-4)}`
}

/** AIPDD 模型网关根：模型与鉴权接口同源，可用 AIPDD_BASE_URL 覆盖。 */
function aipddModelBaseUrl(): string {
  const raw = (process.env.AIPDD_BASE_URL || AIPDD_MODEL_DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('AIPDD_BASE_URL 不是合法地址')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('AIPDD_BASE_URL 只支持 http/https')
  return raw
}

/** 用需要鉴权的模型列表验真；401/403 视为 Key 无效，固定主机、不跟随跳转。 */
export async function verifyAipddKey(key: string): Promise<void> {
  let response: Response
  try {
    response = await fetch(`${aipddModelBaseUrl()}/models`, {
      headers: { accept: 'application/json', authorization: `Bearer ${key}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    })
  } catch {
    throw new Error('AIPDD 模型网关不可达，无法验证 AIPDD API Key')
  }
  if (response.status === 401 || response.status === 403) throw new Error('AIPDD API Key 无效或已被平台拒绝')
  if (response.status >= 300 && response.status < 400) throw new Error('AIPDD 网关返回跳转，已拒绝跟随')
  if (!response.ok) throw new Error(`AIPDD 网关返回 HTTP ${response.status}`)
  const body = await response.arrayBuffer()
  if (body.byteLength > MAX_BODY_BYTES) throw new Error('AIPDD 网关返回内容超过大小上限')
}

export async function describeKey(ctx: Context): Promise<KeyStatus> {
  const credentials = ctx.get('credentials')
  let configured = false
  let source = ''
  let masked = ''
  if (credentials !== undefined) {
    try {
      const info = await credentials.describe(credentialRef(AIPDD_KEY_REF))
      configured = info.configured
      source = typeof info.source === 'string' ? info.source : ''
      if (configured) {
        const value = await resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF))
        masked = value ? maskKey(value) : (typeof info.masked === 'string' ? info.masked : '')
      }
    } catch {
      configured = false
    }
  }
  const meta = await readKeyMeta()
  let baseUrl = ''
  try {
    baseUrl = platformBaseUrl()
  } catch {
    baseUrl = ''
  }
  return {
    configured,
    masked: configured ? (masked || meta.masked || '') : '',
    source: configured ? source : '',
    verifiedAt: configured ? (meta.verifiedAt || '') : '',
    baseUrl,
    platformSites: AIWORKIN_PLATFORM_SITES,
    sharedWith: SHARED_WITH,
  }
}

/**
 * 读 AIPDD API Key 明文：手机拉设置时要把本机已有 Key 下发到同一条加密连接上。
 *
 * 两端按字段对齐：电脑在 `AIPDD_API_KEY` 凭据里保存，手机写入自己同一个
 * 「AIPDD API Key」字段（settingsProvider.apiKey，社交入口读的也是它）。
 * 读取只判断字段有没有值，不做格式、长度或来源猜测。
 * @param ctx - Host context carrying the shared AIPDD credential.
 * @returns the trimmed raw key, or '' when absent or unreadable.
 */
export async function readAipddKeyRaw(ctx: Context): Promise<string> {
  try {
    return (await resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF)) || '').trim()
  } catch {
    /* 凭据服务不可用：按未配置处理，不向上抛。 */
    return ''
  }
}

/** 先真实验证再写入凭据，避免把不可用的 Key 存成“已配置”。 */
export async function saveKey(ctx: Context, value: unknown): Promise<KeyStatus> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) throw new Error('凭据服务不可用，无法保存 AIPDD API Key')
  const key = validateKeyFormat(value)
  await verifyAipddKey(key)
  await credentials.set(credentialRef(AIPDD_KEY_REF), key)
  await writeKeyMeta({ masked: maskKey(key), verifiedAt: new Date().toISOString() }).catch(() => undefined)
  return describeKey(ctx)
}

export async function testKey(ctx: Context): Promise<KeyStatus> {
  const value = await resolveCredentialRef(ctx, credentialRef(AIPDD_KEY_REF))
  const key = (value || '').trim()
  if (!key) throw new Error('尚未配置 AIPDD API Key：请先在「基础设置 → API 聚合设置」填写')
  await verifyAipddKey(key)
  await writeKeyMeta({ masked: maskKey(key), verifiedAt: new Date().toISOString() }).catch(() => undefined)
  return describeKey(ctx)
}

export async function clearKey(ctx: Context): Promise<KeyStatus> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) throw new Error('凭据服务不可用，无法清除 AIPDD API Key')
  await credentials.unset(credentialRef(AIPDD_KEY_REF))
  await writeKeyMeta({}).catch(() => undefined)
  return describeKey(ctx)
}

/** 首次引导判定：任一密钥已配置即不再拦截。 */
export async function anyKeyConfigured(ctx: Context): Promise<boolean> {
  const credentials = ctx.get('credentials')
  if (credentials === undefined) return false
  for (const ref of KEY_REFS) {
    try {
      const info = await credentials.describe(credentialRef(ref))
      if (info.configured) return true
    } catch {
      /* 该引用不可读时继续检查其它提供商 */
    }
  }
  return false
}
