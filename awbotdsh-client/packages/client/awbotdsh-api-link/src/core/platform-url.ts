/**
 * Platform URL rules. The enterprise API lives under `/api/backend`; every
 * outbound base URL passes through here so the routing prefix is not repeated.
 */

/** Enterprise API base: keep `/api/backend`, convert the old `/api/v1` spelling, else append it. */
export function apiRoot(raw: string): string {
  const base = raw.replace(/\/+$/, '')
  if (/\/api\/backend$/i.test(base)) return base
  if (/\/api\/v1$/i.test(base)) return base.replace(/\/api\/v1$/i, '/api/backend')
  return base + '/api/backend'
}

/** Validate and normalize a user-entered platform address. */
export function cleanBase(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : ''
  if (!value) throw new Error('请填写平台地址')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('平台地址格式不正确')
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('平台地址只支持 http/https')
  return value
}

/** Lower-case origin of a URL; malformed input becomes the empty string. */
export function originOf(raw: string): string {
  try {
    return new URL(raw).origin.toLowerCase()
  } catch {
    return ''
  }
}
