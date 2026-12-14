/**
 * 邀请码：只携带公开坐标与一次性票据，不含私钥与存档。
 * @module @aipdd/dsh-awbotdsh-secret-realm/net/invite
 */

export interface InvitePayload {
  v: 1
  realmId: string
  peerId: string
  name: string
  endpoint: string
  ticket: string
  expiresAt: number
}

const MAX_INVITE_CHARS = 4096
const BASE64URL = /^[A-Za-z0-9_-]+$/

/** 由节点身份得到稳定洞府 id。 */
export function realmIdOf(peerId: string): string {
  return `realm_${peerId.slice(0, 16)}`
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function normalizeEndpoint(value: unknown): string {
  const raw = text(value, 500)
  if (!raw) return ''
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    if (url.username || url.password) return ''
    url.hash = ''
    url.search = ''
    return url.toString().replace(/\/+$/, '')
  } catch {
    return ''
  }
}

/**
 * 把邀请载荷编码为 base64url 文本。
 * @param payload - 邀请载荷。
 * @returns 可复制/扫码的邀请码。
 */
export function encodeInvite(payload: InvitePayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

/**
 * 解码邀请码；结构不合法一律返回 null，不做“尽力修复”。
 * @param code - 邀请码文本。
 * @returns 邀请载荷或 null。
 */
export function decodeInvite(code: string): InvitePayload | null {
  const raw = code.trim()
  if (!raw || raw.length > MAX_INVITE_CHARS || !BASE64URL.test(raw)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  const row = parsed as Record<string, unknown>
  if (row.v !== 1) return null
  const realmId = text(row.realmId, 80)
  const peerId = text(row.peerId, 64)
  const name = text(row.name, 80)
  const endpoint = normalizeEndpoint(row.endpoint)
  const ticket = text(row.ticket, 4096)
  const expiresAt = Number(row.expiresAt)
  if (!realmId || !peerId || !name || !endpoint || !ticket || !Number.isFinite(expiresAt)) return null
  return { v: 1, realmId, peerId, name, endpoint, ticket, expiresAt }
}

/** 从世界域状态里取对外 endpoint：优先 baseUrl，其次 ipv6 + port。 */
export function endpointOf(status: unknown): string | null {
  if (typeof status !== 'object' || status === null) return null
  const row = status as Record<string, unknown>
  const base = normalizeEndpoint(row.baseUrl)
  if (base) return base
  const host = text(row.ipv6, 200).replace(/^\[|\]$/g, '')
  const port = Number(row.port)
  if (host && Number.isInteger(port) && port > 0 && port <= 65535) {
    const literal = host.includes(':') ? `[${host}]` : host
    return normalizeEndpoint(`http://${literal}:${port}`)
  }
  return null
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return true
  const [a, b] = parts as [number, number, number, number]
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 192 && b === 168)
    || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127)
}

function isPrivateIpv6(host: string): boolean {
  const value = host.toLowerCase()
  return value === '::1' || value === '::' || value.startsWith('fc') || value.startsWith('fd')
    || value.startsWith('fe80') || value.startsWith('::ffff:127.') || value.startsWith('::ffff:10.')
    || value.startsWith('::ffff:192.168.') || value.startsWith('::ffff:172.')
}

/**
 * 公网-only 的 SSRF 防线：拒绝本机、内网、链路本地与 CGNAT 地址。
 * DDNS 域名允许；解析后的地址是否公网由本机网络栈决定，这里只挡显式私网字面量。
 */
export function isPublicEndpoint(endpoint: string): boolean {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost')) return false
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return !isPrivateIpv4(host)
  if (host.includes(':')) return !isPrivateIpv6(host)
  return true
}
