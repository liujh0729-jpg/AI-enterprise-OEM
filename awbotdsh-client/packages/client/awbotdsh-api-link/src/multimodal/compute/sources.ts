import { readFile } from 'node:fs/promises'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { statePath } from '../../core/fs.js'
import { recordOf, strOf } from '../../core/json.js'
import type { Context } from '@deepseek-ai/cordis'

export type ComputeSourceId = 'plaza' | 'newapi'
export type ComputeModelKind = 'text' | 'image' | 'video' | 'audio' | 'asr' | 'embedding' | 'rerank' | 'other'

export interface ComputeModel {
  readonly id: string
  readonly kind: ComputeModelKind
  readonly ownedBy: string
  readonly displayName: string
  readonly endpoints: readonly string[]
  readonly billingUnit?: string
  readonly discountRate?: number
}

export interface ComputeSourceConfig {
  readonly id: ComputeSourceId
  readonly label: string
  readonly baseUrl: string
  readonly key: string
  readonly keyRefs: readonly string[]
}

const SOURCE_LABELS: Readonly<Record<ComputeSourceId, string>> = {
  plaza: '本系统算力广场',
  newapi: 'NewAPI 算力网关',
}

const PLAZA_BASE_REFS = ['AWBOTDSH_PLATFORM_BASE_URL', 'PLATFORM_BASE_URL', 'PLATFORM_API_BASE'] as const
const PLAZA_KEY_REFS = ['AWBOTDSH_PLATFORM_KEY', 'PLATFORM_API_KEY'] as const
const NEWAPI_BASE_REFS = ['NEWAPI_BASE_URL', 'NEWAPI_API_BASE', 'NEW_API_BASE_URL'] as const
const NEWAPI_KEY_REFS = ['NEWAPI_API_KEY', 'NEWAPI_KEY', 'NEW_API_KEY'] as const

function envValue(names: readonly string[]): string {
  for (const name of names) {
    const value = strOf(process.env[name]).trim()
    if (value) return value
  }
  return ''
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  try {
    return recordOf(JSON.parse(await readFile(path, 'utf8')))
  } catch {
    return {}
  }
}

async function credentialValue(ctx: Context, names: readonly string[]): Promise<string> {
  for (const name of names) {
    const resolved = await ctx.credentials.resolve(credentialRef(name)).catch(() => undefined)
    const value = strOf(resolved?.value).trim()
    if (value) return value
  }
  return ''
}

/** Normalize a site base or an already-suffixed gateway URL without inventing a second /v1. */
function normalizeBase(raw: string, kind: 'site' | 'gateway'): string {
  const value = strOf(raw).trim().replace(/\/+$/, '')
  if (!value) return ''
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return ''
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
  let path = url.pathname.replace(/\/+$/, '')
  if (kind === 'site') {
    if (path.endsWith('/api/v1')) path = path.slice(0, -'/api/v1'.length)
    if (path === '' || path === '/') path = '/v1'
    else if (!path.endsWith('/v1')) path = `${path}/v1`
  } else if (path === '' || path === '/') {
    path = '/v1'
  } else if (!path.endsWith('/v1')) {
    path = `${path}/v1`
  }
  return `${url.origin}${path}`
}

function isPlatformKey(value: string): boolean {
  return /^(?:lk_|ek_)/.test(value)
}

/** Read the platform address saved by awbotdsh-link without exposing any token. */
export async function readPlatformLink(): Promise<Record<string, unknown>> {
  return readJson(statePath('awbotdsh-link', 'link.json'))
}

/** Read the platform model grant written by awbotdsh-link; the API key stays local. */
export async function readPlatformGrant(): Promise<Record<string, unknown>> {
  return readJson(statePath('awbotdsh-link', 'model.json'))
}

async function plazaConfig(ctx: Context): Promise<ComputeSourceConfig> {
  const explicitBase = normalizeBase(envValue(PLAZA_BASE_REFS), 'site')
  const link = await readPlatformLink()
  const grant = await readPlatformGrant()
  const siteBase = normalizeBase(strOf(link.baseUrl), 'site') || explicitBase
  const grantKey = strOf(grant.apiKey).trim()
  const grantBase = normalizeBase(strOf(grant.baseUrl), 'gateway')
  const credentialKey = await credentialValue(ctx, PLAZA_KEY_REFS)
  const key = isPlatformKey(grantKey)
    ? grantKey
    : [envValue(PLAZA_KEY_REFS), credentialKey].find(isPlatformKey) || ''
  if (!key) {
    const current = grantKey || credentialKey
    throw new Error(current
      ? '当前平台授权不是算力广场 Key：算力广场需要 ek_（API Key 管理签发）或 lk_（站内 LocalAPI），AIPDD sk- 走 AIPDD 工具或 source=newapi'
      : '尚未配置本系统算力广场：请先在 AWBotDSH 登录并配对平台账号，或在 API Key 管理签发 ek_ 后设置 AWBOTDSH_PLATFORM_KEY')
  }
  const baseUrl = explicitBase || (isPlatformKey(grantKey) ? siteBase || grantBase : grantBase || siteBase)
  if (!baseUrl) {
    throw new Error('缺少本系统平台地址：请先在 AWBotDSH 登录平台，或设置 AWBOTDSH_PLATFORM_BASE_URL')
  }
  return { id: 'plaza', label: SOURCE_LABELS.plaza, baseUrl, key, keyRefs: PLAZA_KEY_REFS }
}

async function newapiConfig(ctx: Context): Promise<ComputeSourceConfig> {
  const baseUrl = normalizeBase(envValue(NEWAPI_BASE_REFS), 'gateway')
  if (!baseUrl) {
    throw new Error('尚未配置 NewAPI 算力：请设置 NEWAPI_BASE_URL（OpenAI 兼容 Base URL，如 https://newapi.example.com/v1）')
  }
  const key = envValue(NEWAPI_KEY_REFS) || await credentialValue(ctx, NEWAPI_KEY_REFS)
  if (!key) {
    throw new Error('NewAPI 缺少 API Key：请设置 NEWAPI_API_KEY（或 NEWAPI_KEY / NEW_API_KEY）')
  }
  return { id: 'newapi', label: SOURCE_LABELS.newapi, baseUrl, key, keyRefs: NEWAPI_KEY_REFS }
}

export async function resolveComputeSource(ctx: Context, raw?: unknown): Promise<ComputeSourceConfig> {
  const id = strOf(raw).trim().toLowerCase()
  if (id === 'plaza' || id === 'platform' || id === 'square') return plazaConfig(ctx)
  if (id === 'newapi' || id === 'new-api') return newapiConfig(ctx)
  if (id) throw new Error(`未知算力源：${id}；可用 plaza（本系统算力广场）与 newapi`)
  try {
    return await plazaConfig(ctx)
  } catch {
    return newapiConfig(ctx)
  }
}

export function modelKindFromId(id: string): ComputeModelKind {
  if (/embed/i.test(id)) return 'embedding'
  if (/rerank/i.test(id)) return 'rerank'
  if (/whisper|transcrib|\basr\b|sensevoice/i.test(id)) return 'asr'
  if (/tts|speech|audio|music|suno/i.test(id)) return 'audio'
  if (/video|veo|sora|kling|seedance|t2v|i2v|hailuo|runway/i.test(id)) return 'video'
  if (/image|dall|flux|seedream|imagen|t2i|midjourney|stable-diffusion|\bsd[-_]|gpt-image/i.test(id)) return 'image'
  if (/chat|llm|gpt|claude|deepseek|qwen|glm|kimi|doubao|llama|mistral|gemini|instruct|omni/i.test(id)) return 'text'
  return 'other'
}
