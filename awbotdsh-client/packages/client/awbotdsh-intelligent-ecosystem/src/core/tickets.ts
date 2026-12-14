import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { canonicalJson } from '../p2p/crypto.ts'

/**
 * 统一票据服务（设计 §5.4）：`visitor` 访客浏览、`download` 资产下载、`room` 入房、`invite` 邀请兑换。
 * 签发与校验只此一处：票据绑定作用域、目标、过期时间与一次性 nonce，并带 epoch 以支持批量吊销。
 * 实现只用 `node:crypto` 的 HMAC-SHA256，不引入新依赖，也不碰节点私钥（票据与记录签名是两套钥匙）。
 */
export type TicketScope = 'visitor' | 'download' | 'room' | 'invite'

/** 全部合法作用域；新增作用域必须同时出现在这里，否则签发被拒。 */
export const TICKET_SCOPES: readonly TicketScope[] = ['visitor', 'download', 'room', 'invite']

/** 票据载荷：`issuedAt` / `expiresAt` 为秒级时间戳，`nonce` 一次性，`epoch` 对应吊销代数。 */
export type TicketClaims = {
  scope: TicketScope
  target: string
  issuedAt: number
  expiresAt: number
  nonce: string
  epoch: number
}

/** 校验失败的具体原因，调用方按码分支，不解析文案。 */
export type TicketErrorCode = 'MALFORMED' | 'SIGNATURE' | 'EXPIRED' | 'SCOPE' | 'TARGET' | 'EPOCH' | 'REPLAY'

export type TicketVerdict =
  | { ok: true; claims: TicketClaims }
  | { ok: false; code: TicketErrorCode }

/**
 * nonce 消费接口：核心注入内存实现，需要跨重启去重时可换成持久化实现。
 * `consume` 返回 false 表示该 nonce 之前已被消费（重放），实现必须是原子的一次性写入。
 */
export interface NonceStore {
  consume(nonce: string, expiresAt: number): boolean | Promise<boolean>
  /** 可选清理：删除已过期条目，避免无界增长。 */
  prune?(now: number): void
}

/** 默认内存 nonce 表：键为 nonce，值为票据失效秒级时间戳。 */
export class MemoryNonceStore implements NonceStore {
  private readonly used = new Map<string, number>()

  consume(nonce: string, expiresAt: number): boolean {
    if (this.used.has(nonce)) return false
    this.used.set(nonce, expiresAt)
    return true
  }

  prune(now: number): void {
    for (const [nonce, expiresAt] of this.used) {
      if (expiresAt <= now) this.used.delete(nonce)
    }
  }

  /** 当前仍在表中的已消费 nonce 数（供诊断与测试）。 */
  get size(): number {
    return this.used.size
  }
}

export interface TicketServiceOptions {
  /** HMAC 密钥：由宿主凭据服务注入的随机串或字节，绝不能是节点私钥。 */
  key: string | Uint8Array
  /** nonce 一次性表；默认内存实现。 */
  nonces?: NonceStore
  /** 注入时钟（毫秒），便于测试过期与吊销。 */
  now?: () => number
  /** 初始 epoch，默认 0。 */
  epoch?: number
  /** epoch 变化时回调；宿主用它把吊销代数持久化到磁盘。 */
  onEpochChange?: (epoch: number) => void
}

type TokenEnvelope = TicketClaims & { v: number; mac: string }

const TOKEN_VERSION = 1
/** 单张票据的字符上限：票据只装声明，装正文即视为异常输入。 */
const MAX_TOKEN_CHARS = 4096
const BASE64URL = /^[A-Za-z0-9_-]+$/

function hmac(key: Buffer, input: string): Buffer {
  return createHmac('sha256', key).update(input, 'utf8').digest()
}

/** MAC 覆盖版本与全部声明：任何字段被改写都会失配。 */
function macInput(claims: TicketClaims): string {
  return canonicalJson({
    v: TOKEN_VERSION,
    scope: claims.scope,
    target: claims.target,
    issuedAt: claims.issuedAt,
    expiresAt: claims.expiresAt,
    nonce: claims.nonce,
    epoch: claims.epoch,
  })
}

function isScope(value: unknown): value is TicketScope {
  return typeof value === 'string' && TICKET_SCOPES.includes(value as TicketScope)
}

/** 解码为声明对象；结构不合规返回 null（按 MALFORMED 处理，不做任何信任）。 */
function decodeEnvelope(token: string): TokenEnvelope | null {
  if (!BASE64URL.test(token) || token.length > MAX_TOKEN_CHARS) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'))
  } catch (error) {
    // 非 base64url 或非 JSON：一律按畸形票据处理
    void error
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const row = parsed as Record<string, unknown>
  if (row.v !== TOKEN_VERSION) return null
  if (!isScope(row.scope)) return null
  if (typeof row.target !== 'string' || !row.target.trim()) return null
  if (typeof row.nonce !== 'string' || !row.nonce.trim()) return null
  if (typeof row.mac !== 'string' || !row.mac.trim()) return null
  if (typeof row.issuedAt !== 'number' || !Number.isInteger(row.issuedAt)) return null
  if (typeof row.expiresAt !== 'number' || !Number.isInteger(row.expiresAt)) return null
  if (typeof row.epoch !== 'number' || !Number.isInteger(row.epoch)) return null
  return {
    v: TOKEN_VERSION,
    scope: row.scope,
    target: row.target,
    issuedAt: row.issuedAt,
    expiresAt: row.expiresAt,
    nonce: row.nonce,
    epoch: row.epoch,
    mac: row.mac,
  }
}

/**
 * 票据签发与校验：一个实例对应一份密钥与一个 epoch 代数。
 * `revokeEpoch()` 提升代数后，旧票全部按 `EPOCH` 失效（用于撤销某个应用/房间的全部票据）。
 */
export class TicketService {
  private readonly key: Buffer
  private readonly nonces: NonceStore
  private readonly clock: () => number
  private readonly onEpochChange: ((epoch: number) => void) | undefined
  private currentEpoch: number

  constructor(options: TicketServiceOptions) {
    const key = typeof options.key === 'string' ? Buffer.from(options.key, 'utf8') : Buffer.from(options.key)
    if (!key.length) throw new Error('票据密钥不能为空')
    this.key = key
    this.nonces = options.nonces ?? new MemoryNonceStore()
    this.clock = options.now ?? Date.now
    this.onEpochChange = options.onEpochChange
    this.currentEpoch = Number.isInteger(options.epoch) ? options.epoch as number : 0
  }

  /** 当前吊销代数；票据里的 epoch 与它不一致即失效。 */
  get epoch(): number {
    return this.currentEpoch
  }

  private nowSeconds(): number {
    return Math.floor(this.clock() / 1000)
  }

  /**
   * 签发票据：返回单段 base64url 令牌，内含全部声明与 HMAC。
   * `ttlSec` 必须为正整数秒；`target` 是绑定的目标（worldId / assetSha256 / roomId / inviteId）。
   */
  issue(scope: TicketScope, target: string, ttlSec: number): string {
    if (!isScope(scope)) throw new Error(`票据作用域无效：${String(scope)}`)
    if (typeof target !== 'string' || !target.trim()) throw new Error('票据目标不能为空')
    if (!Number.isFinite(ttlSec) || ttlSec <= 0) throw new Error('票据 TTL 必须是正整数秒')
    const issuedAt = this.nowSeconds()
    const claims: TicketClaims = {
      scope,
      target,
      issuedAt,
      expiresAt: issuedAt + Math.floor(ttlSec),
      nonce: randomBytes(16).toString('base64url'),
      epoch: this.currentEpoch,
    }
    const envelope: TokenEnvelope = { ...claims, v: TOKEN_VERSION, mac: hmac(this.key, macInput(claims)).toString('base64url') }
    return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url')
  }

  /**
   * 校验票据：依次判定结构 → 签名 → 吊销代数 → 过期 → 作用域 → 目标 → 一次性 nonce。
   * nonce 只在前面全部通过后消费，避免错目标的尝试烧掉合法票据。
   */
  async verify(token: string, scope: TicketScope, target: string): Promise<TicketVerdict> {
    const envelope = decodeEnvelope(typeof token === 'string' ? token.trim() : '')
    if (!envelope) return { ok: false, code: 'MALFORMED' }
    const claims: TicketClaims = {
      scope: envelope.scope,
      target: envelope.target,
      issuedAt: envelope.issuedAt,
      expiresAt: envelope.expiresAt,
      nonce: envelope.nonce,
      epoch: envelope.epoch,
    }
    const expected = hmac(this.key, macInput(claims))
    const actual = Buffer.from(envelope.mac, 'base64url')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return { ok: false, code: 'SIGNATURE' }
    if (claims.epoch !== this.currentEpoch) return { ok: false, code: 'EPOCH' }
    const now = this.nowSeconds()
    if (claims.expiresAt <= now) return { ok: false, code: 'EXPIRED' }
    if (claims.scope !== scope) return { ok: false, code: 'SCOPE' }
    if (claims.target !== target) return { ok: false, code: 'TARGET' }
    this.nonces.prune?.(now)
    const fresh = await this.nonces.consume(claims.nonce, claims.expiresAt)
    if (!fresh) return { ok: false, code: 'REPLAY' }
    return { ok: true, claims }
  }

  /** 吊销当前代全部票据：后续校验旧票一律 `EPOCH`；返回新的代数。 */
  revokeEpoch(): number {
    this.currentEpoch += 1
    this.onEpochChange?.(this.currentEpoch)
    return this.currentEpoch
  }
}

/** 便捷构造：与 `new TicketService(options)` 等价。 */
export function createTicketService(options: TicketServiceOptions): TicketService {
  return new TicketService(options)
}
