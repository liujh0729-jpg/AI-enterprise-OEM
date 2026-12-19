import { chmodSync, existsSync } from 'node:fs'
import { ERROR_CODES, OBLIGATION } from './constants.ts'
import { P2PError } from './errors.ts'
import type { BigdataSettings } from './settings.ts'
import type { BigdataState } from './state-db.ts'
import type { ShardStore } from './shard-store.ts'
import type { ContributionState, ObligationFact, TokenScope, TokenState } from './types.ts'
import { verifyToken } from '../p2p/public.ts'

/** license 表键名；与 Origin 心跳字段保持同名，便于对账。 */
export const LICENSE_KEYS = {
  peerId: 'peer_id',
  peerKey: 'peer_key',
  token: 'token',
  expiresAt: 'expires_at',
  scopes: 'scopes',
  joinedAt: 'joined_at',
  lastHeartbeat: 'last_heartbeat_at',
  revocationSeq: 'revocation_seq',
  revoked: 'revoked',
  endpoint: 'endpoint',
  listenOk: 'listen_ok',
} as const

/**
 * 权利与义务闸门：分片的存储与运营由成员自己承担，工具只对履行该义务的本机开放。
 * - 本机查询：持有分片并通过完整性复核即可，吊销/离线不影响自己的数据。
 * - 联机权限：额外要求令牌有效、未吊销、做种监听在线、心跳新鲜。
 * 判定依据全部是本机可验证的事实，不接受调用方自报状态。
 */
export class LicenseGate {
  /** 令牌只存在于内存与宿主凭据服务；状态库里的 token 行是待清空的旧副本。 */
  private token = ''
  /**
   * 旧 token 行是否仍待迁移：迁移写凭据失败时为 true，此时旧行是唯一副本，
   * tokenValue() 才允许回退读它；迁移成功或行已清空则为 false。
   * 未接凭据服务（测试或旧装配）时旧行本就是唯一来源，默认保持回退。
   */
  private legacyPending = true

  constructor(
    private readonly state: BigdataState,
    private readonly store: ShardStore,
    private readonly settings: () => BigdataSettings,
    private readonly clock: () => number = Date.now,
    private readonly tokenStore?: { write(token: string): Promise<void> },
  ) {
    this.hardenStateFiles()
  }

  /**
   * 状态库的 WAL/SHM 旁文件同样可能带着明文旧行，权限一并收紧到仅属主可读写。
   * 库文件由 BigdataState.open 以 0600 建立；旁文件由 sqlite 自己创建，这里补做。
   */
  private hardenStateFiles(): void {
    for (const suffix of ['-wal', '-shm']) {
      const file = `${this.state.file}${suffix}`
      if (!existsSync(file)) continue
      try {
        chmodSync(file, 0o600)
      } catch {
        // Windows 等平台没有 POSIX 权限位：收紧失败不阻断启动
      }
    }
  }

  /**
   * 从宿主凭据服务恢复令牌；启动时由大数据服务调用。
   * 内存令牌与旧行同值时说明迁移没完成（旧行是唯一副本）：保留回退并告警，
   * 下一次启动会重新尝试迁移，成功后旧行清空、回退自动关闭。
   */
  hydrateToken(token: string): void {
    this.token = token
    this.hardenStateFiles()
    const legacy = this.state.licenseValue(LICENSE_KEYS.token).trim()
    this.legacyPending = !!legacy && legacy === token.trim()
    if (this.legacyPending) {
      console.warn('大数据 Origin 令牌迁移未完成：凭据服务写入失败，旧明文仍留在状态库，下次启动重试')
    }
  }

  /** 当前 Origin 成员令牌，只存在于内存和宿主凭据服务，不落状态库。 */
  tokenValue(): string {
    if (this.token) return this.token
    // 迁移未完成时旧行仍是唯一副本，暂按旧行使用；迁移成功或不存在旧行时不再读库。
    return this.legacyPending ? this.state.licenseValue(LICENSE_KEYS.token) : ''
  }

  /**
   * 自签身份：令牌由本机节点私钥签署（无中心签发者），只做结构与过期校验；
   * 准入的实际依据是本机可验证的存储/运营事实（evaluate 的 facts），不是令牌本身。
   */
  tokenState(): TokenState {
    const token = this.tokenValue()
    const peerId = this.peerId()
    const verified = verifyToken(token, '', this.clock(), { allowUnsigned: true })
    if (verified.verdict !== 'valid') return verified
    if (peerId && this.isRevoked(peerId)) return { verdict: 'revoked', claims: verified.claims, seconds_left: 0 }
    return verified
  }

  peerId(): string {
    return this.state.licenseValue(LICENSE_KEYS.peerId)
  }

  joined(): boolean {
    return !!this.peerId()
  }

  isRevoked(peerId: string): boolean {
    if (!peerId) return false
    if (this.state.licenseValue(LICENSE_KEYS.revoked) === '1') return true
    return this.state.get<{ peer_id: string }>('SELECT peer_id FROM revocations WHERE peer_id = ?', peerId) !== null
  }

  /** peer 面监听状态由 server 写入；重启后归零，需重新监听才恢复联机权限。 */
  setListening(ok: boolean): void {
    this.state.setMeta(LICENSE_KEYS.listenOk, ok ? '1' : '0')
  }

  listening(): boolean {
    return this.state.metaValue(LICENSE_KEYS.listenOk) === '1'
  }

  markHeartbeat(at = this.clock()): void {
    this.state.setLicense(LICENSE_KEYS.lastHeartbeat, new Date(at).toISOString())
  }

  heartbeatAgeSeconds(): number {
    const raw = this.state.licenseValue(LICENSE_KEYS.lastHeartbeat)
    const at = Date.parse(raw)
    if (!Number.isFinite(at)) return Number.POSITIVE_INFINITY
    return Math.max(0, Math.floor((this.clock() - at) / 1000))
  }

  /**
   * 令牌续期/换发：先写凭据服务再更新内存与清旧行。
   * 写入失败时内存与旧行都保持原状，避免唯一副本丢失。
   * 未接凭据服务（测试或旧装配）时退回状态库同行，此时它就是唯一副本。
   */
  setToken(token: string, expiresAt: string, scopes: string[] = []): Promise<void> {
    if (!this.tokenStore) {
      this.token = token
      this.state.setLicense(LICENSE_KEYS.token, token)
      this.state.setLicense(LICENSE_KEYS.expiresAt, expiresAt)
      this.state.setLicense(LICENSE_KEYS.scopes, JSON.stringify(scopes))
      return Promise.resolve()
    }
    const tokenStore = this.tokenStore
    const task = (async (): Promise<void> => {
      await tokenStore.write(token)
      this.token = token
      this.state.setLicense(LICENSE_KEYS.expiresAt, expiresAt)
      this.state.setLicense(LICENSE_KEYS.scopes, JSON.stringify(scopes))
      this.state.setLicense(LICENSE_KEYS.token, '')
      // 凭据服务已持有新副本，旧行清空后不再回退
      this.legacyPending = false
    })()
    // 旧调用方（同步循环）不 await：拒绝仍会通过返回值暴露给 await 方，
    // 但未处理的拒绝不能升成进程级异常。
    task.catch(() => undefined)
    return task
  }

  revocationSeq(): number {
    // 空串/非法值经 Number 后由 || 0 归零，与旧 `?? 0` 兜底结果一致。
    return Number(this.state.licenseValue(LICENSE_KEYS.revocationSeq)) || 0
  }

  applyRevocations(peerIds: string[], seq: number): void {
    const peerId = this.peerId()
    this.state.tx(() => {
      for (const id of peerIds) {
        this.state.run(
          'INSERT INTO revocations (peer_id, seen_at, revocation_seq) VALUES (?, ?, ?) ON CONFLICT(peer_id) DO UPDATE SET revocation_seq = excluded.revocation_seq',
          id, new Date(this.clock()).toISOString(), seq,
        )
      }
      this.state.setLicense(LICENSE_KEYS.revocationSeq, String(seq))
      if (peerId && peerIds.includes(peerId)) this.state.setLicense(LICENSE_KEYS.revoked, '1')
    })
  }

  /**
   * 入网事实核算；sync/面板/工具都只读这一份判定。
   * 应答对端请求时传入请求方已验签的令牌状态：请求方身份以请求头为准，
   * 本机存储里的令牌只代表本机自己。
   */
  evaluate(requesterToken?: TokenState): ContributionState {
    const settings = this.settings()
    const peerId = this.peerId()
    const joined = !!peerId
    const token = requesterToken ?? this.tokenState()
    const revoked = peerId ? this.isRevoked(peerId) : false
    const shards = this.store.list('', ['active', 'holding'])
    const verified = shards.filter(shard => !this.store.verifyWindowStale(shard))
    const stale = shards.length - verified.length
    const heartbeatAge = this.heartbeatAgeSeconds()
    const listening = this.listening()
    const minShards = OBLIGATION.minShardsHeld

    const facts: ObligationFact[] = [
      { key: 'shards_held', satisfied: shards.length >= minShards, detail: `持有 ${shards.length} 片，门槛 ${minShards} 片` },
      { key: 'integrity_verified', satisfied: verified.length >= minShards, detail: `已完成完整性复核 ${verified.length} 片，待复核 ${stale} 片` },
      { key: 'seeding_online', satisfied: listening, detail: listening ? `做种监听见于 :${settings.peerPort}` : '做种监听未启动' },
      { key: 'heartbeat_fresh', satisfied: heartbeatAge <= OBLIGATION.heartbeatStaleSeconds, detail: Number.isFinite(heartbeatAge) ? `最近心跳 ${heartbeatAge}s 前` : '尚无心跳' },
      { key: 'declared_scope', satisfied: token.verdict === 'valid', detail: `令牌状态 ${token.verdict}` },
    ]
    const byKey = (key: ObligationFact['key']): boolean => facts.find(fact => fact.key === key)?.satisfied ?? false

    const storageDone = settings.enabled && joined && byKey('shards_held') && byKey('integrity_verified')
    const networkAllowed = storageDone && !revoked && byKey('declared_scope') && byKey('seeding_online') && byKey('heartbeat_fresh')

    const localCode = storageDone ? '' : 'P2P_NO_LICENSE'
    const networkCode = networkAllowed
      ? ''
      : revoked
        ? 'P2P_REVOKED'
        : !storageDone
          ? 'P2P_NO_LICENSE'
          : token.verdict === 'expired'
            ? 'P2P_TOKEN_EXPIRED'
            : 'P2P_NO_LICENSE'
    const code = networkCode || localCode
    const guidance = code && code in ERROR_CODES ? ERROR_CODES[code as keyof typeof ERROR_CODES] : null

    return {
      joined,
      peer_id: peerId,
      token_verdict: token.verdict,
      token_seconds_left: token.seconds_left,
      token_scopes: token.claims?.scope ?? [],
      shards_held: shards.length,
      shards_verified: verified.length,
      held_bytes: shards.reduce((sum, shard) => sum + shard.bytes, 0),
      stale_shards: stale,
      seeding_online: listening,
      listen_port: settings.peerPort,
      last_heartbeat_age_s: Number.isFinite(heartbeatAge) ? heartbeatAge : -1,
      served_q: this.state.todayStats().served_q,
      uptime_s: 0,
      facts,
      allowed: storageDone,
      error_code: localCode,
      network_allowed: networkAllowed,
      network_error_code: networkCode,
      guidance_zh: guidance?.zh ?? '',
      guidance_en: guidance?.en ?? '',
    }
  }

  /** 本机查询闸门：未完成存储义务即硬拒（不降级到官方通道）。 */
  requireLocal(detail = ''): ContributionState {
    const state = this.evaluate()
    if (!state.allowed) throw new P2PError(state.error_code as 'P2P_NO_LICENSE', detail || '未完成分片存储义务', { retryable: false })
    return state
  }

  /** 联机闸门：对外查询/下载/上报/做种应答前调用，缺任一运营事实即拒。 */
  requireNetwork(scope: TokenScope, detail = '', requesterToken?: TokenState): ContributionState {
    const state = this.evaluate(requesterToken)
    if (!state.allowed) throw new P2PError(state.error_code as 'P2P_NO_LICENSE', detail || '未完成分片存储义务')
    if (!state.network_allowed) throw new P2PError(state.network_error_code as 'P2P_NO_LICENSE', detail || '联机运营义务未满足')
    if (!state.token_scopes.includes(scope)) throw new P2PError('P2P_NO_LICENSE', `令牌缺少 ${scope} 权限`)
    return state
  }
}
