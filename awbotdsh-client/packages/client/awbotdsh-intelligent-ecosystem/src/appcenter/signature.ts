/**
 * 应用中心索引的可选管理员签名校验。
 *
 * 签名对象是去掉 `signature` 字段后的规范化 JSON；公钥接受 PEM 或 base64 DER(SPKI)。
 * 未配置公钥时不做校验（TOFU 哈希固定仍生效）；配置后签名缺失或不匹配即拒绝该来源。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/appcenter/signature
 */
import { createPublicKey, verify } from 'node:crypto'
import { canonicalJson } from '../p2p/crypto.ts'
import type { AppCenterIndex } from './manifest.ts'

export interface SignatureVerdict {
  ok: boolean
  reason?: string
}

function publicKeyOf(raw: string) {
  const text = raw.trim()
  if (!text) return null
  try {
    return createPublicKey(text.includes('BEGIN PUBLIC KEY') ? text : {
      key: Buffer.from(text, 'base64'),
      format: 'der',
      type: 'spki',
    })
  } catch {
    return null
  }
}

/** 校验 `index.signature`；无签名时按配置返回 missing。 */
export function verifyIndexSignature(index: AppCenterIndex, publicKey: string): SignatureVerdict {
  const key = publicKeyOf(publicKey)
  if (!key) return { ok: false, reason: '管理员公钥无法解析' }
  const signature = typeof index.signature === 'string' ? index.signature.trim() : ''
  if (!signature) return { ok: false, reason: '索引缺少签名' }
  const body = { ...index } as Record<string, unknown>
  delete body.signature
  let bytes: Buffer
  try {
    bytes = Buffer.from(signature, 'base64url')
  } catch {
    return { ok: false, reason: '签名不是合法的 base64url' }
  }
  try {
    return verify(null, Buffer.from(canonicalJson(body), 'utf8'), key, bytes)
      ? { ok: true }
      : { ok: false, reason: '签名不匹配' }
  } catch {
    return { ok: false, reason: '签名校验失败' }
  }
}
