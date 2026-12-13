/**
 * 应用子密钥证书（设计 §14.8.2、§14.8.3）：第三方应用不持有节点私钥。
 *
 * 节点为每个应用签发一把 ed25519 子密钥，证书绑定 `appId` 与 `manifestSha256`、
 * 有效期，并由节点密钥签名。应用用它给自己的记录签名；核心验签时要求
 * 「证书由节点密钥签发 + 记录在 `app:<appId>` 命名空间内 + 记录公钥等于子密钥」。
 * 吊销只失效该应用：撤权后所有 `issuedAt <= 撤销时刻` 的证书不再通过，
 * 重新授权会签发新证书。
 *
 * 节点私钥只经注入的 {@link AppKeySigner} 使用（`NodeIdentity` 直接满足该接口），
 * 本模块既不读取也不导出节点私钥。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/core/bridge/app-keys
 */
import { generateKeyPairSync } from 'node:crypto'
import { canonicalJson, verifyEd25519 } from '../../p2p/crypto.ts'
import { peerIdOf } from '../../p2p/identity.ts'
import { recordKeyOf, verifyRecord, type RecordKind } from '../../p2p/record-store.ts'

/**
 * 节点签名器：只暴露公钥与「签名」动作。`NodeIdentity` 结构上满足该接口，
 * 实现方不得把私钥或可导出的私钥句柄暴露给应用。
 */
export interface AppKeySigner {
  /** 节点公钥，base64 raw 32 字节。 */
  readonly publicKeyBase64: string
  /** 用节点私钥对 UTF-8 文本签名，返回 base64。 */
  sign(message: string): string
}

/** 子密钥证书：自包含，验签只依赖节点公钥与吊销表。 */
export interface AppKeyCertificate {
  version: 1
  /** 应用标识，形如 `app_demo`。 */
  appId: string
  /** 应用清单哈希，64 位小写 hex（可带 `sha256:` 前缀）。 */
  manifestSha256: string
  /** 子密钥公钥，base64 raw 32 字节。 */
  subKeyPublicKey: string
  /** 签发时间（毫秒）。 */
  issuedAt: number
  /** 失效时间（毫秒），必须晚于 `issuedAt`。 */
  notAfter: number
  /** 节点密钥对证书声明的签名，base64。 */
  signature: string
}

/** 签发结果：证书交给核心保存/校验，私钥只交给应用运行域。 */
export interface IssuedAppKey {
  certificate: AppKeyCertificate
  /** 子密钥私钥（PKCS8 PEM）；核心不落盘、不缓存。 */
  privateKeyPem: string
  /** 子密钥公钥（base64 raw 32 字节）。 */
  publicKey: string
}

/** 验签失败原因。 */
export type AppKeyErrorCode =
  | 'CERT_MALFORMED'
  | 'CERT_SIGNATURE'
  | 'CERT_EXPIRED'
  | 'APP_REVOKED'
  | 'NAMESPACE'
  | 'KIND'
  | 'PUBLISHER'
  | 'RECORD_INVALID'
  | 'APP_MISMATCH'
  | 'MANIFEST_MISMATCH'

/** 验签结论：通过时给出应用与命名空间，失败时给原因码。 */
export type AppKeyVerdict =
  | { ok: true; appId: string; namespace: string }
  | { ok: false; code: AppKeyErrorCode }

/** `issue` 参数。 */
export interface IssueAppKeyOptions {
  /** 证书有效期（毫秒），默认 30 天。 */
  ttlMs?: number
  /** 直接给定失效时间（毫秒），优先于 `ttlMs`。 */
  notAfter?: number
}

/** `verify` 参数。 */
export interface VerifyAppKeyOptions {
  /**
   * 绑定强度：`strict`（默认）要求记录正文同时声明 `appId` 与 `manifestSha256`；
   * `app-only` 只要求 `appId`，用于不携带清单哈希的临时记录（如邀请）。
   */
  binding?: 'strict' | 'app-only'
}

/** 子密钥服务参数。 */
export interface AppKeyServiceOptions {
  /** 注入时钟（毫秒），默认 `Date.now`。 */
  now?: () => number
  /** 默认证书有效期，默认 30 天。 */
  ttlMs?: number
}

const APP_ID = /^app_[A-Za-z0-9_-]{1,64}$/
const SHA256_HEX = /^(?:sha256:)?[0-9a-f]{64}$/
const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** 应用子密钥允许签发的记录种类：全部落在 `app:<appId>` 命名空间内。 */
export const APP_RECORD_KINDS: readonly RecordKind[] = ['app', 'app-name', 'asset', 'asset-name', 'room', 'invite', 'knowledge', 'knowledge-name']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 归一化清单哈希：接受 `sha256:` 前缀，输出 64 位小写 hex。 */
export function normalizeManifestSha256(value: string): string {
  return value.trim().toLowerCase().replace(/^sha256:/, '')
}

/** 应用命名空间根：`app:<appId>`。 */
export function appNamespace(appId: string): string {
  return `app:${appId}`
}

/** 判断 dataset 是否落在该应用命名空间内（根或 `/` 子路径）。 */
export function inAppNamespace(dataset: string, appId: string): boolean {
  const namespace = appNamespace(appId)
  return dataset === namespace || dataset.startsWith(`${namespace}/`)
}

/** 证书声明（不含签名）：签发与验签都对这份规范化对象做签名。 */
function certificateClaims(certificate: Omit<AppKeyCertificate, 'signature'>): Record<string, unknown> {
  return {
    version: certificate.version,
    appId: certificate.appId,
    manifestSha256: certificate.manifestSha256,
    subKeyPublicKey: certificate.subKeyPublicKey,
    issuedAt: certificate.issuedAt,
    notAfter: certificate.notAfter,
  }
}

function readCertificate(value: unknown): AppKeyCertificate | null {
  if (!isRecord(value)) return null
  if (value.version !== 1) return null
  if (typeof value.appId !== 'string' || !APP_ID.test(value.appId)) return null
  if (typeof value.manifestSha256 !== 'string' || !SHA256_HEX.test(value.manifestSha256)) return null
  if (typeof value.subKeyPublicKey !== 'string' || Buffer.from(value.subKeyPublicKey, 'base64').length !== 32) return null
  if (!Number.isInteger(value.issuedAt) || (value.issuedAt as number) <= 0) return null
  if (!Number.isInteger(value.notAfter) || (value.notAfter as number) <= (value.issuedAt as number)) return null
  if (typeof value.signature !== 'string' || !value.signature.trim()) return null
  return {
    version: 1,
    appId: value.appId,
    manifestSha256: value.manifestSha256,
    subKeyPublicKey: value.subKeyPublicKey,
    issuedAt: value.issuedAt as number,
    notAfter: value.notAfter as number,
    signature: value.signature,
  }
}

/**
 * 应用子密钥服务：一个实例对应一个节点签名器与一份吊销表。
 * 吊销按应用记录撤销时刻，只影响该应用；其他应用与本地能力不受影响。
 */
export class AppKeyService {
  private readonly signer: AppKeySigner
  private readonly clock: () => number
  private readonly defaultTtlMs: number
  private readonly revokedAt = new Map<string, number>()

  constructor(signer: AppKeySigner, options: AppKeyServiceOptions = {}) {
    if (Buffer.from(signer.publicKeyBase64, 'base64').length !== 32) throw new Error('节点公钥必须是 base64 raw 32 字节')
    this.signer = signer
    this.clock = options.now ?? Date.now
    this.defaultTtlMs = options.ttlMs ?? DEFAULT_TTL_MS
  }

  /**
   * 为应用签发子密钥证书。每次调用都生成新密钥对，私钥只在返回值里出现一次。
   * @param appId 应用标识（`app_` 前缀）
   * @param manifestSha256 应用清单哈希（可带 `sha256:` 前缀）
   * @param options 有效期覆盖
   * @returns 证书与子密钥私钥
   */
  issue(appId: string, manifestSha256: string, options: IssueAppKeyOptions = {}): IssuedAppKey {
    if (!APP_ID.test(appId)) throw new Error(`应用标识非法：${appId}`)
    if (!SHA256_HEX.test(manifestSha256.trim().toLowerCase())) throw new Error(`清单哈希非法：${manifestSha256}`)
    const issuedAt = this.clock()
    const notAfter = options.notAfter ?? issuedAt + Math.max(1, Math.floor(options.ttlMs ?? this.defaultTtlMs))
    if (!Number.isInteger(notAfter) || notAfter <= issuedAt) throw new Error('证书失效时间必须晚于签发时间')
    const pair = generateKeyPairSync('ed25519')
    const privateKeyPem = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    const publicDer = pair.publicKey.export({ format: 'der', type: 'spki' })
    const publicKey = publicDer.subarray(publicDer.length - 32).toString('base64')
    const claims = {
      version: 1 as const,
      appId,
      manifestSha256: normalizeManifestSha256(manifestSha256),
      subKeyPublicKey: publicKey,
      issuedAt,
      notAfter,
    }
    const certificate: AppKeyCertificate = { ...claims, signature: this.signer.sign(canonicalJson(claims)) }
    return { certificate, privateKeyPem, publicKey }
  }

  /**
   * 校验记录：证书有效、应用未吊销、记录在该应用命名空间内、由证书子密钥签名，
   * 且正文声明的 `appId`（严格模式还含 `manifestSha256`）与证书一致。
   * @param record 待校验记录（不可信输入）
   * @param certificate 应用出示的子密钥证书
   * @param options 绑定强度
   * @returns 验签结论
   */
  verify(record: unknown, certificate: unknown, options: VerifyAppKeyOptions = {}): AppKeyVerdict {
    const cert = readCertificate(certificate)
    if (!cert) return { ok: false, code: 'CERT_MALFORMED' }
    const nodePublic = Buffer.from(this.signer.publicKeyBase64, 'base64')
    if (!verifyEd25519(canonicalJson(certificateClaims(cert)), cert.signature, nodePublic)) {
      return { ok: false, code: 'CERT_SIGNATURE' }
    }
    const revoked = this.revokedAt.get(cert.appId)
    if (revoked !== undefined && cert.issuedAt <= revoked) return { ok: false, code: 'APP_REVOKED' }
    if (this.clock() >= cert.notAfter) return { ok: false, code: 'CERT_EXPIRED' }
    if (!isRecord(record)) return { ok: false, code: 'RECORD_INVALID' }
    if (typeof record.dataset !== 'string' || !inAppNamespace(record.dataset, cert.appId)) return { ok: false, code: 'NAMESPACE' }
    if (record.publicKey !== cert.subKeyPublicKey) return { ok: false, code: 'PUBLISHER' }
    if (typeof record.publisher !== 'string' || record.publisher !== peerIdOf(Buffer.from(cert.subKeyPublicKey, 'base64'))) {
      return { ok: false, code: 'PUBLISHER' }
    }
    if (typeof record.kind !== 'string' || !APP_RECORD_KINDS.includes(record.kind as RecordKind)) return { ok: false, code: 'KIND' }
    if (record.recordKey !== recordKeyOf(record.kind as RecordKind, record.dataset)) return { ok: false, code: 'RECORD_INVALID' }
    if (!verifyRecord(record, (message, signature) => verifyEd25519(message, signature, Buffer.from(cert.subKeyPublicKey, 'base64')), cert.subKeyPublicKey)) {
      return { ok: false, code: 'RECORD_INVALID' }
    }
    const binding = options.binding ?? 'strict'
    if (record.payload.appId !== cert.appId) return { ok: false, code: 'APP_MISMATCH' }
    const declared = record.payload.manifestSha256
    if (binding === 'strict' && (typeof declared !== 'string' || normalizeManifestSha256(declared) !== cert.manifestSha256)) {
      return { ok: false, code: 'MANIFEST_MISMATCH' }
    }
    return { ok: true, appId: cert.appId, namespace: appNamespace(cert.appId) }
  }

  /**
   * 吊销一个应用的全部证书：此后 `issuedAt <= 撤销时刻` 的证书一律失效。
   * 只影响该应用；本地功能与其他应用不受影响。
   * @param appId 应用标识
   * @returns 撤销时刻（毫秒）
   */
  revoke(appId: string): number {
    const at = this.clock()
    this.revokedAt.set(appId, at)
    return at
  }

  /**
   * 该应用当前是否被吊销（撤销后签发的新证书仍可通过，见 {@link AppKeyService.verify}）。
   * @param appId 应用标识
   * @returns 是否已撤销
   */
  isRevoked(appId: string): boolean {
    return this.revokedAt.has(appId)
  }
}
