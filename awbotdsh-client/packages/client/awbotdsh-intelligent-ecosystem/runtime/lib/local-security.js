import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'

const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEY_LEN = 64

export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 256) throw new Error('密码至少 8 位且不超过 256 位')
  const salt = randomBytes(16)
  const key = scryptSync(password, salt, KEY_LEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P })
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${key.toString('base64url')}`
}

export function verifyPassword(password, encoded) {
  try {
    const parts = String(encoded).split('$')
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false
    const [, n, r, p, salt, expected] = parts
    const key = scryptSync(password, Buffer.from(salt, 'base64url'), KEY_LEN, { N: Number(n), r: Number(r), p: Number(p) })
    const target = Buffer.from(expected, 'base64url')
    return target.length === key.length && timingSafeEqual(target, key)
  } catch { return false }
}

export function randomToken(bytes = 32) { return randomBytes(bytes).toString('base64url') }
export function tokenHash(token) { return createHash('sha256').update(String(token)).digest('hex') }
export function tokenHint() { return randomBytes(4).toString('hex') }
export function safeEqual(a, b) {
  const left = Buffer.from(String(a)); const right = Buffer.from(String(b))
  return left.length === right.length && timingSafeEqual(left, right)
}
export function parseCookies(header) {
  const result = {}
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    result[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim())
  }
  return result
}
export function dayKey(now = Date.now()) { return new Date(now).toISOString().slice(0, 10) }