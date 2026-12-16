import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { pluginRoot } from '../settings.js'

const LINK_TTL_SECONDS = 24 * 60 * 60

function secretFile(): string {
  return `${pluginRoot()}/asset-link.key`
}

let cachedSecret: Buffer | null = null

async function secret(): Promise<Buffer> {
  if (cachedSecret) return cachedSecret
  try {
    const raw = (await readFile(secretFile(), 'utf8')).trim()
    const parsed = Buffer.from(raw, 'base64url')
    if (parsed.length >= 32) {
      cachedSecret = parsed
      return parsed
    }
  } catch {
    // 首次生成
  }
  const next = randomBytes(32)
  await mkdir(dirname(secretFile()), { recursive: true })
  await writeFile(secretFile(), next.toString('base64url'), { mode: 0o600 })
  await chmod(secretFile(), 0o600).catch(() => undefined)
  cachedSecret = next
  return next
}

function sign(value: string, key: Buffer): string {
  return createHmac('sha256', key).update(value).digest('base64url')
}

export interface AssetLinkToken {
  projectId: string
  relative: string
  expiresAt: number
}

export async function createAssetToken(
  projectId: string,
  relative: string,
  ttlSeconds = LINK_TTL_SECONDS,
): Promise<{ token: string; expiresAt: number }> {
  const expiresAt = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(7 * 24 * 60 * 60, Math.round(ttlSeconds)))
  const payload = Buffer.from(JSON.stringify({ p: projectId, r: relative, e: expiresAt }), 'utf8').toString('base64url')
  const token = `${payload}.${sign(payload, await secret())}`
  return { token, expiresAt }
}

export async function verifyAssetToken(token: string): Promise<AssetLinkToken> {
  const [payload, signature] = (token || '').split('.')
  if (!payload || !signature) throw new Error('资产外链无效')
  const expected = sign(payload, await secret())
  const left = Buffer.from(signature)
  const right = Buffer.from(expected)
  if (left.length !== right.length || !timingSafeEqual(left, right)) throw new Error('资产外链签名不匹配')
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    throw new Error('资产外链内容无效')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('资产外链内容无效')
  const fields = parsed as Record<string, unknown>
  const projectId = typeof fields.p === 'string' ? fields.p : ''
  const relative = typeof fields.r === 'string' ? fields.r : ''
  const expiresAt = Number(fields.e)
  if (!projectId || !relative || !Number.isFinite(expiresAt)) throw new Error('资产外链内容无效')
  if (expiresAt * 1000 < Date.now()) throw new Error('资产外链已过期')
  return { projectId, relative, expiresAt }
}

/** 本地直连需要本机对外公开的基址；相对地址只在本浏览器内可读，外部模型无法访问。 */
export const LOCAL_PUBLIC_URL_REQUIRED =
  '本地直连缺少可用的公开地址：外部模型无法访问相对地址。请在「设置 → 创作 → 数字资产」填写本机可被外部访问的 IPv6/域名（如 http://[240e::1]:3080），或启用 AWBotDSH 数字资产管理'

/** 公开地址格式错误：只接受 http/https、带主机、无查询/片段/凭据的地址。 */
export const ASSET_PUBLIC_URL_INVALID =
  '资产公开地址格式无效：只支持 http/https、必须带主机，且不能包含查询参数、片段或账号密码；IPv6 地址需用方括号，例如 http://[240e::1]:3080'

/** 主机部分有多个冒号且没有方括号：几乎一定是漏了方括号的 IPv6 字面量。 */
function looksLikeBareIpv6(raw: string): boolean {
  const authority = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split(/[/?#]/)[0] || ''
  if (authority.startsWith('[')) return false
  const host = authority.replace(/^[^@]*@/, '')
  return host.split(':').length > 2
}

/**
 * 规范化本机对外公开地址（IPv6 字面量或域名）。
 *
 * 空值表示不使用直连，返回空串；非空值必须是 http/https、带主机、
 * 不带查询/片段/凭据的地址，末尾斜杠会被去掉。IPv6 字面量必须加方括号。
 * @param value - 设置里的公开地址。
 */
export function normalizeAssetPublicBaseUrl(value: string | undefined): string {
  const raw = (value || '').trim()
  if (!raw) return ''
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(looksLikeBareIpv6(raw) ? `${ASSET_PUBLIC_URL_INVALID}（IPv6 地址需写成 http://[地址]:端口）` : ASSET_PUBLIC_URL_INVALID)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(ASSET_PUBLIC_URL_INVALID)
  if (!url.hostname) throw new Error(ASSET_PUBLIC_URL_INVALID)
  if (url.username || url.password) throw new Error(ASSET_PUBLIC_URL_INVALID)
  if (url.search || url.hash) throw new Error(ASSET_PUBLIC_URL_INVALID)
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`
}

/** 本地通道是否具备可被外部访问的公开地址；地址格式无效时同样视为不可达。 */
export function localAssetReachable(publicBaseUrl: string | undefined): boolean {
  try {
    return normalizeAssetPublicBaseUrl(publicBaseUrl) !== ''
  } catch {
    return false
  }
}

/**
 * 生成浏览器可访问的本地资产地址。没有公开基址时直接报错：
 * 返回相对地址会让调用方误以为外部模型可读取。
 */
export function localAssetUrl(publicBaseUrl: string, token: string): string {
  const base = normalizeAssetPublicBaseUrl(publicBaseUrl)
  if (!base) throw new Error(LOCAL_PUBLIC_URL_REQUIRED)
  return `${base}/drama-asset/${token}`
}
