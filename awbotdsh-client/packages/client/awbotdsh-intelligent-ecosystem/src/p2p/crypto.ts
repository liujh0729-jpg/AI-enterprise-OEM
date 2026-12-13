import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}

export async function sha256File(path: string): Promise<string> {
  const handle = await readFile(path)
  return sha256Hex(handle)
}

/** base64（含 base64url）→ 32 字节 Ed25519 raw 公钥；长度不符返回 null。 */
export function decodeRawPublicKey(value: string): Buffer | null {
  const normalized = value.trim().replace(/-/g, '+').replace(/_/g, '/')
  if (!normalized) return null
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
  const raw = Buffer.from(padded, 'base64')
  return raw.length === 32 ? raw : null
}

export function publicKeyFromRaw(raw: Buffer): ReturnType<typeof createPublicKey> {
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: 'der', type: 'spki' })
}

/** base64url 签名（允许标准 base64 与缺位填充）→ Buffer；非法返回 null。 */
export function decodeSignature(value: string): Buffer | null {
  const normalized = value.trim().replace(/-/g, '+').replace(/_/g, '/')
  if (!normalized || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) return null
  const raw = Buffer.from(normalized, 'base64')
  return raw.length === 64 ? raw : null
}

export function verifyEd25519(message: string, signatureBase64: string, publicKeyRaw: Buffer): boolean {
  const signature = decodeSignature(signatureBase64)
  if (!signature) return false
  try {
    return cryptoVerify(null, Buffer.from(message, 'utf8'), publicKeyFromRaw(publicKeyRaw), signature)
  } catch (error) {
    // 签名格式或公钥异常一律视为验签失败，绝不放行
    void error
    return false
  }
}

/**
 * 签名用的规范化 JSON：键按字典序、无空白。与 Origin Builder 共用同一口径，
 * 任何一侧改变序列化方式都会导致验签失败（属预期失败，不降级）。
 */
export function canonicalJson(value: unknown): string {
  // undefined 时 JSON.stringify 返回 undefined，旧口径以 'null' 文本代替。
  if (value === undefined || value === null) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).filter(key => record[key] !== undefined).sort()
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
}

/**
 * Merkle 根：叶子为 piece 摘要的原始字节，自底向上两两拼接取 sha256；
 * 奇数个节点时复制末位。与 Origin 侧 Builder 的实现保持一致。
 */
export function merkleRoot(leaves: string[]): string {
  const clean = leaves.map(leaf => leaf.trim().toLowerCase()).filter(leaf => /^[0-9a-f]{64}$/.test(leaf))
  if (!clean.length) return ''
  let level: Buffer[] = clean.map(leaf => Buffer.from(leaf, 'hex'))
  while (level.length > 1) {
    const next: Buffer[] = []
    for (let index = 0; index < level.length; index += 2) {
      const left = level[index] as Buffer
      const right = level[index + 1] ?? left
      next.push(createHash('sha256').update(left).update(right).digest())
    }
    level = next
  }
  return (level[0] as Buffer).toString('hex')
}

export function bytesOf(value: string | Uint8Array): number {
  return typeof value === 'string' ? Buffer.byteLength(value) : value.length
}
