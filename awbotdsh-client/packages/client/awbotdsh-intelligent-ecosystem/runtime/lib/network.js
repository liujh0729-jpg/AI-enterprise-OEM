import { isIP } from 'node:net'

export function expandIPv6(input) {
  if (typeof input !== 'string' || input.length > 64 || /[%\s/]/.test(input) || input.includes(':::') || input.includes('.')) return null
  let s = input
  if (s.includes('.')) {
    const v4 = s.slice(s.lastIndexOf(':') + 1)
    const parts = v4.split('.').map(Number)
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255) || isIP(v4) !== 4) return null
    s = `${s.slice(0, s.lastIndexOf(':') + 1)}${((parts[0] << 8) | parts[1]).toString(16)}:${((parts[2] << 8) | parts[3]).toString(16)}`
  }
  if (!/^[0-9a-f:]+$/i.test(s) || isIP(s) !== 6) return null
  const [left, right] = s.split('::')
  if (s.split('::').length > 2) return null
  const a = left ? left.split(':') : []
  const b = right !== undefined && right ? right.split(':') : []
  if ([...a, ...b].some((x) => x.length > 4)) return null
  const missing = 8 - a.length - b.length
  if (s.includes('::') ? missing < 1 : missing !== 0) return null
  const words = s.includes('::') ? [...a, ...Array(missing).fill('0'), ...b] : a
  const hex = words.map((x) => parseInt(x, 16).toString(16).padStart(4, '0')).join(':')
  return { address: new URL(`http://[${hex}]/`).hostname.slice(1, -1), words: words.map((x) => parseInt(x, 16)) }
}

export function normalizeIPv6(input) {
  return expandIPv6(input)?.address ?? null
}

export function isGlobalUnicastIPv6(input) {
  const parsed = expandIPv6(input)
  if (!parsed) return false
  const w = parsed.words
  if ((w[0] & 0xe000) !== 0x2000) return false
  return ![
    [0x2001, 0x0db8, -1, -1, -1, -1, -1, -1],
    [0x2001, 0x0010, -1, -1, -1, -1, -1, -1],
    [0x2001, 0x0020, -1, -1, -1, -1, -1, -1],
    [0x2001, 0x0002, -1, -1, -1, -1, -1, -1],
    [0x2002, -1, -1, -1, -1, -1, -1, -1],
    [0x3fff, -1, -1, -1, -1, -1, -1, -1],
  ].some((prefix) => prefix.every((word, index) => word === -1 || word === w[index]))
}

export function parseHost(host, port) {
  if (typeof host !== 'string') return false
  const m = host.match(/^\[([^\]]+)\](?::(\d+))?$/)
  const value = m ? m[1] : host
  const p = Number(m?.[2] ?? port)
  return isGlobalUnicastIPv6(value) && Number.isInteger(p) && p > 0 && p <= 65535
}

export function ipv6Url(address, port) {
  if (!isGlobalUnicastIPv6(address)) throw new Error('Not a global-unicast IPv6 address')
  return `http://[${normalizeIPv6(address)}]:${port}`
}

export function inspectAddresses(addresses, routes = []) {
  const list = [...new Set((addresses || []).map(normalizeIPv6).filter(Boolean))]
  return {
    globalAddresses: list.filter(isGlobalUnicastIPv6),
    preferredAddress: list.find(isGlobalUnicastIPv6) ?? null,
    defaultRoute: (routes || []).some((r) => r.destination === '::/0'),
    usable: list.some(isGlobalUnicastIPv6) && (routes || []).some((r) => r.destination === '::/0'),
  }
}
