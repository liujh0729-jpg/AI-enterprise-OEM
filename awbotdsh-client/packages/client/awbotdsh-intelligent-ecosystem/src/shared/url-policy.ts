/**
 * 公网 URL 策略：采集、出站 HTTP 与应用中心安装包共用一份判定。
 * 只做字面量校验，不做 DNS 查询；返回中文原因，可访问时返回 null。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/shared/url-policy
 */
import { isIP } from 'node:net'

/** 内部专用域名后缀：云端与局域网环境常用的内部解析名，永远不是公开页面。 */
const INTERNAL_HOST_SUFFIXES = [
  '.internal', '.local', '.localhost', '.localdomain', '.home.arpa',
  '.lan', '.intranet', '.corp', '.private', '.home',
]

/** IPv4 字面量里不允许抓取的网段；返回中文原因，公网地址返回 null。 */
function ipv4Issue(host: string): string | null {
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return 'IPv4 地址格式不正确'
  const [a = 0, b = 0, c = 0] = parts
  if (a === 0) return '未指定地址（0.0.0.0/8）'
  if (a === 10) return '私网地址（10.0.0.0/8）'
  if (a === 127) return '本机回环地址（127.0.0.0/8）'
  if (a === 169 && b === 254) return '链路本地地址（169.254.0.0/16，含云元数据服务）'
  if (a === 172 && b >= 16 && b <= 31) return '私网地址（172.16.0.0/12）'
  if (a === 192 && b === 168) return '私网地址（192.168.0.0/16）'
  if (a === 100 && b >= 64 && b <= 127) return '运营商级 NAT 地址（100.64.0.0/10）'
  if (a === 192 && b === 0 && c === 0) return '保留地址（192.0.0.0/24）'
  if (a === 198 && (b === 18 || b === 19)) return '保留地址（198.18.0.0/15）'
  if (a >= 224) return '组播或保留地址（224.0.0.0/4 及以上）'
  return null
}

/** IPv6 字面量判定；内嵌 IPv4（映射/NAT64）按内嵌地址再判一次，避免绕过回环检查。 */
function ipv6Issue(host: string): string | null {
  const lower = host.toLowerCase()
  if (lower === '::') return '未指定地址（::）'
  if (lower === '::1') return '本机回环地址（::1）'
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower)
  if (mapped) {
    const high = Number.parseInt(mapped[1] ?? '', 16)
    const low = Number.parseInt(mapped[2] ?? '', 16)
    return ipv4Issue([high >> 8, high & 255, low >> 8, low & 255].join('.'))
  }
  if (/^f[cd]/.test(lower)) return '唯一本地地址（fc00::/7）'
  if (/^fe[89ab]/.test(lower)) return '链路本地地址（fe80::/10）'
  if (lower.startsWith('ff')) return '组播地址（ff00::/8）'
  if (lower.startsWith('64:ff9b:')) return 'NAT64 映射地址'
  if (lower.startsWith('2001:db8')) return '文档保留地址（2001:db8::/32）'
  return null
}

/** 网页抓取的地址策略：只放行公网 http(s)，不做 DNS 查询。 */
export function fetchUrlIssue(value: string): string | null {
  const raw = value.trim()
  if (!raw) return '缺少链接'
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return '链接格式不正确'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `只支持 http(s) 链接（当前是 ${url.protocol.replace(':', '')}）`
  if (url.username || url.password) return '链接不能内嵌账号密码'
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host) return '链接缺少主机名'
  const family = isIP(host)
  if (family === 4) return ipv4Issue(host)
  if (family === 6) return ipv6Issue(host)
  if (!/^[A-Za-z0-9.-]+$/.test(host)) return '主机名包含不允许的字符'
  const lower = host.toLowerCase()
  if (lower === 'localhost') return '本机回环地址（localhost）'
  for (const suffix of INTERNAL_HOST_SUFFIXES) if (lower === suffix.slice(1) || lower.endsWith(suffix)) return `内部专用域名（*${suffix}）`
  if (!lower.includes('.')) return '内网主机名（没有顶级域名）'
  return null
}

/** 抓取入口的断言：拒绝回环、私网、链路本地、内部域名与非 http(s)。 */
export function assertFetchableUrl(value: string): string {
  const issue = fetchUrlIssue(value)
  if (issue) {
    throw new Error(
      `拒绝抓取「${value.trim()}」：${issue}。只能抓取公开可访问的 http(s) 页面；`
      + '本机、内网与内部域名的地址不会发起请求。请换成公开链接，或改用「导入文本 / 表格」直接粘贴内容。',
    )
  }
  return value.trim()
}
