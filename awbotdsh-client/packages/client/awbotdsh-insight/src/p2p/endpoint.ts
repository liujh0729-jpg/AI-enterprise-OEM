import { isIP } from 'node:net'

/**
 * 防 SSRF：peer/母机提供的 endpoint 只能是 http(s) 的公网或局域网地址。
 * 拒绝链路本地（含云元数据 169.254.169.254）、未指定与组播地址；
 * 私网与 loopback 允许（P2P 的正常部署形态：母机可与客户端同机，局域网互访）。
 * IP 字面量直接判定，域名只做语法检查，实际解析由连接方负责，这里不发起 DNS 查询。
 */
export function endpointAllowed(endpoint: string): boolean {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host) return false
  const family = isIP(host)
  // 域名：拒绝 localhost；其余交给连接时的解析，接口层不做 DNS
  if (family === 0) return host.toLowerCase() !== 'localhost'
  if (family === 4) return ipv4Allowed(host)
  const lower = host.toLowerCase()
  // IPv4 映射地址（::ffff:127.0.0.1）按内嵌的 IPv4 判定，否则可绕过 loopback 检查
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
  if (mapped) return ipv4Allowed(mapped[1] ?? '')
  if (lower === '::') return false
  if (/^fe[89ab]/.test(lower)) return false
  if (lower.startsWith('ff')) return false
  return true
}

function ipv4Allowed(host: string): boolean {
  const [a = 0, b = 0] = host.split('.').map(Number)
  if (a === 0) return false
  if (a === 169 && b === 254) return false
  return a < 224
}
