import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { readJsonFile, writeJsonFile } from '../shared/json-store.ts'
import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import {
  BIGDATA_DEFAULTS,
  OBLIGATION,
  ORIGIN_KEY_REF,
  ORIGIN_TOKEN_REF,
  PEER_KEY_REF,
  QUERY_LIMITS,
} from './constants.ts'
import { QueryEngine } from './engine.ts'
import { P2PError, isP2PError } from './errors.ts'
import { IngestQueue } from './ingest.ts'
import { LicenseGate } from './license.ts'
import { Downloader } from '../p2p/public.ts'
import { ipv6GateError, type Ipv6GateLike } from '../p2p/public.ts'
import { ProtocolClient } from '../p2p/public.ts'
import { PeerServer } from '../p2p/public.ts'
import { Watermarker } from '../p2p/public.ts'
import { DhtNode } from '../p2p/public.ts'
import { DhtServer } from '../p2p/public.ts'
import { httpDhtRpc } from '../p2p/public.ts'
import { NodeIdentity } from '../p2p/public.ts'
import { LanDiscovery } from '../p2p/public.ts'
import { LAN_ANNOUNCE_MS, LAN_ANNOUNCE_TTL_MS, LAN_DISCOVERY_PORT } from './constants.ts'
import { verifyToken } from '../p2p/public.ts'
import { RegistryCache } from './registry.ts'
import {
  bigdataRoot,
  bigdataSettingsFile,
  deltasDir,
  loadBigdataSettings,
  manifestCacheFile,
  registryCacheFile,
  saveBigdataSettings,
  trustedPublishers,
  stateDbFile,
  watermarkLedgerFile,
  type BigdataSettings,
} from './settings.ts'
import { BigdataState } from './state-db.ts'
import { ShardStore } from './shard-store.ts'
import { SyncLoop, type SyncReport } from './sync.ts'
import type { QueryRequest, QueryResult } from './types.ts'

export type QueryRequester = 'owner' | 'tool' | 'mcp' | 'peer'

const IPV6_GATE_TTL_MS = 5 * 60_000

/** 磁盘行与宿主回调入参是无类型边界：标量转文本，对象等无字符串语义的值按空串处理，避免 [object Object]。 */
function strOf(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/** 回环判定：127.0.0.0/8、::1 与 IPv4 映射形式（::ffff:127.0.0.1）。 */
function isLoopbackHost(host: string): boolean {
  const lower = host.toLowerCase()
  if (isIP(lower) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower)
    if (mapped) return (mapped[1] ?? '').startsWith('127.')
    return lower === '::1'
  }
  return lower.startsWith('127.')
}

/** 本机非回环 IPv4，保持系统枚举顺序；没有可用网卡时为空（离线、仅回环）。 */
function externalIpv4Addresses(): string[] {
  const addresses: string[] = []
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue
      addresses.push(entry.address)
    }
  }
  return addresses
}

/** URL 主机段：IPv6 字面量必须加方括号。 */
function hostLiteral(host: string): string {
  return isIP(host) === 6 ? `[${host}]` : host
}

/**
 * 局域网通告地址。跨机发现只能拿到这里给出的 endpoint，因此不能总是回落到回环：
 * 显式配置的 advertiseEndpoint 原样优先；绑定回环时如实通告回环（本机本就不对外）；
 * 绑定 0.0.0.0/:: 时通告本机首个非回环 IPv4（无网卡才回落回环）；绑定具体地址则原样通告。
 */
export function lanAdvertiseEndpoint(
  settings: Pick<BigdataSettings, 'peerBind' | 'advertiseEndpoint'>,
  port: number,
  ipv4s: () => readonly string[] = externalIpv4Addresses,
): string {
  const explicit = settings.advertiseEndpoint.trim()
  if (explicit) return explicit
  const bind = settings.peerBind.trim()
  if (isLoopbackHost(bind)) return `http://${hostLiteral(bind)}:${port}`
  if (bind === '' || bind === '0.0.0.0' || bind === '::') {
    const first = ipv4s().find(candidate => isIP(candidate) === 4 && !isLoopbackHost(candidate))
    return `http://${first ?? '127.0.0.1'}:${port}`
  }
  return `http://${hostLiteral(bind)}:${port}`
}

/**
 * 三面共用的服务核：闸门、配额、scene 校验、水印与归一化都在这一层，
 * Cordis 工具、MCP 与 peer 面不得各自实现一套权限逻辑。
 * 身份自签、发现走 DHT；没有中心 owner 面，也就没有配对密钥。
 */
export class BigDataService {
  private timer: ReturnType<typeof setInterval> | undefined
  private startedAt = 0
  private readonly qpsWindow: number[] = []
  private activeQueries = 0
  private disposed = false
  private ipv6Snapshot: Ipv6GateLike | null = null
  private ipv6At = 0
  private ipv6Warned = ''
  private settingsRef!: { value: BigdataSettings }
  private keyHolder: { value: string } = { value: '' }
  private platformKeyValue = ''
  private lan: LanDiscovery | null = null

  private constructor(
    private readonly ctx: Context,
    private settingsValue: BigdataSettings,
    private readonly state: BigdataState,
    private readonly store: ShardStore,
    private readonly license: LicenseGate,
    private readonly registry: RegistryCache,
    private readonly client: ProtocolClient,
    private readonly engine: QueryEngine,
    private readonly sync: SyncLoop,
    private readonly ingest: IngestQueue,
    private readonly watermark: Watermarker,
    private readonly server: PeerServer,
    private readonly dht: DhtNode,
    readonly identity: NodeIdentity,
  ) {}

  static async create(ctx: Context): Promise<BigDataService> {
    // 必须带 ctx：DHT 种子、做种端口等能力项以共享的 p2pEnv 为唯一真源。
    const settings = await loadBigdataSettings(ctx)
    const state = await BigdataState.open(stateDbFile())
    const store = await ShardStore.create(state, undefined, settings.diskBytes)
    const settingsRef = { value: settings }
    const keyHolder = { value: '' }
    const identity = await NodeIdentity.loadOrCreate(join(bigdataRoot(), 'node-identity.pem'))

    // Origin 成员令牌只放宿主凭据服务；旧版本可能已把它写进 license 表，启动时迁移并清空。
    const storedToken = await resolveCredentialRef(ctx, credentialRef(ORIGIN_TOKEN_REF)).catch(() => undefined)
    const legacyToken = state.licenseValue('token').trim()
    const originToken = (storedToken ?? '').trim() || legacyToken
    if (!storedToken && legacyToken) {
      // 凭据写入失败时保留旧行：下次启动还能重试，不能先把唯一副本清掉。
      try {
        await ctx.credentials.set(credentialRef(ORIGIN_TOKEN_REF), legacyToken)
        state.setLicense('token', '')
      } catch { /* 保留 legacy token，内存仍可用 */ }
    } else if (legacyToken) {
      state.setLicense('token', '')
    }
    const license = new LicenseGate(state, store, () => settingsRef.value, Date.now, {
      write: async (token) => { await ctx.credentials.set(credentialRef(ORIGIN_TOKEN_REF), token) },
    })
    license.hydrateToken(originToken)

    const selfEndpoint = ''
    // 无引导节点也能重返网络：用上次见过的可连节点做种子（自动发现，无需用户填写）。
    const remembered = state.all<{ endpoint: string }>(
      "SELECT endpoint FROM peers_cache WHERE health >= 20 AND endpoint <> '' ORDER BY last_seen DESC LIMIT 24",
    )
      .map(row => row.endpoint.trim().replace(/\/+$/, ''))
      .filter(endpoint => /^https?:\/\//i.test(endpoint))
    const dht = new DhtNode({
      identity,
      endpoint: () => selfEndpoint,
      rpc: httpDhtRpc(),
      // 引导种子来自共享 P2P 配置与上次发现的节点；两者都为空时仅靠局域网发现。
      bootstrap: [...new Set([...settings.bootstrap, ...remembered])],
    })
    const dhtServer = new DhtServer(dht, () => ({ host: settingsRef.value.peerBind, port: settingsRef.value.peerPort }))

    const client = new ProtocolClient({
      baseUrl: () => settingsRef.value.originBase,
      token: () => license.tokenValue(),
      platformKey: () => keyHolder.value,
      originPubkey: () => settingsRef.value.originPubkey,
      sign: message => identity.sign(message),
      nodePublicKey: () => identity.publicKeyBase64,
    })
    const pinPublisher = async (keys: string[]): Promise<void> => {
      // 未配置信任公钥时只记录候选，不自动并入 originPubkeys；等用户在界面确认后再信任。
      const file = join(bigdataRoot(), 'pending-pins.json')
      const raw = await readJsonFile(file)
      const current = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : []
      const merged = [...new Set([...current, ...keys])].slice(-50)
      await writeJsonFile(file, merged)
      ctx.logger.warn(`发现未信任的目录公钥：${keys.join(', ')}；已记录到 ${file}，请在设置中确认后再写入 originPubkeys`)
    }
    const registry = new RegistryCache(
      dht, () => trustedPublishers(settingsRef.value),
      { registry: registryCacheFile(), manifests: manifestCacheFile() },
      Date.now,
      () => settingsRef.value.originBase,
      Math.random,
      pinPublisher,
    )
    await registry.load()
    const engine = new QueryEngine(state, store, registry)
    let syncRef: SyncLoop | null = null
    const downloader = new Downloader({
      state,
      store,
      client,
      deltasDir: () => deltasDir(),
      settings: () => settingsRef.value,
      token: () => license.tokenValue(),
      resolveShard: shardId => resolveShard(registry, shardId),
      onReceived: (bytes) =>{  state.bumpStats({ recv_bytes: bytes }) },
      deltaSources: () => syncRef?.deltaSources() ?? (settingsRef.value.originBase ? [settingsRef.value.originBase] : []),
    })
    const sync = new SyncLoop({
      state,
      store,
      license,
      registry,
      downloader,
      client,
      dht,
      settings: () => settingsRef.value,
      readPeerKey: async () => (await resolveCredentialRef(ctx, credentialRef(PEER_KEY_REF)).catch(() => undefined)) ?? '',
      writePeerKey: async (key) => { await ctx.credentials.set(credentialRef(PEER_KEY_REF), key) },
      publisherPubkey: () => trustedPublishers(settingsRef.value)[0] ?? '',
    })
    syncRef = sync
    const ingest = new IngestQueue({ state, client, license, contributeBack: () => settingsRef.value.contributeBack })
    const watermark = new Watermarker(watermarkLedgerFile(), state.licenseValue('peer_id') || 'self')
    const server = new PeerServer({
      state,
      store,
      license,
      engine,
      watermark,
      deltasDir: () => deltasDir(),
      settings: () => settingsRef.value,
      originPubkey: () => settingsRef.value.originPubkey,
      dht: dhtServer,
      onServed: (queries, bytes) =>{  state.bumpStats({ served_q: queries, sent_bytes: bytes }) },
    })
    const service = new BigDataService(
      ctx, settings, state, store, license, registry, client, engine, sync, ingest, watermark, server, dht, identity,
    )
    service.keyHolder = keyHolder
    service.settingsRef = settingsRef
    await service.refreshPlatformKey()
    return service
  }

  /** 与构造期闭包共享的配置引用：更新配置后所有后台闭包立即生效。 */
  private get dhtBootstrap(): string[] {
    const configured = this.settingsValue.bootstrap
    const legacy = this.settingsValue.originBase
    return [...new Set([...configured, legacy].filter(Boolean))]
  }

  /** 平台 Key 只在内存缓存一份供官方通道使用；不写日志、不进状态库。 */
  private async refreshPlatformKey(): Promise<void> {
    try {
      this.platformKeyValue = await this.readPlatformKey()
      this.keyHolder.value = this.platformKeyValue
    } catch (error) {
      // 凭据服务暂不可用：保持空值，官方通道会按缺 Key 处理
      void error
      this.platformKeyValue = ''
      this.keyHolder.value = ''
    }
  }

  private async readPlatformKey(): Promise<string> {
    return ((await resolveCredentialRef(this.ctx, credentialRef(ORIGIN_KEY_REF)).catch(() => undefined)) ?? '').trim()
  }

  private async readIpv6Gate(force: boolean): Promise<Ipv6GateLike | null> {
    const env = this.ctx.get('awbotdshEnv') as { ipv6Gate?: (fresh?: boolean) => Promise<Ipv6GateLike> } | undefined
    if (!env || typeof env.ipv6Gate !== 'function') return null
    try {
      return await env.ipv6Gate(force)
    } catch (error) {
      this.ctx.logger.warn(`IPv6 检测失败：${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  private async refreshIpv6Gate(force = false): Promise<Ipv6GateLike | null> {
    if (!force && this.ipv6Snapshot && Date.now() - this.ipv6At < IPV6_GATE_TTL_MS) return this.ipv6Snapshot
    this.ipv6Snapshot = await this.readIpv6Gate(force)
    this.ipv6At = Date.now()
    return this.ipv6Snapshot
  }

  /**
   * 网络业务要求可用的网络地址（双栈）：IPv4 或 IPv6 任一可用即放行；
   * 只有 IPv6 未就绪且本机也没有可用 IPv4 地址时才阻断，此时再强制复检一次 IPv6。
   */
  private async requireIpv6(): Promise<void> {
    let gate = await this.refreshIpv6Gate(false)
    if (gate && !gate.ready) gate = await this.refreshIpv6Gate(true)
    const error = ipv6GateError(gate, await this.ipv4Available())
    if (error) throw error
  }

  /** 本机是否有可用的 IPv4 地址：用 UDP socket 向公网目的地址探路，不发任何包。 */
  private async ipv4Available(): Promise<boolean> {
    const { createSocket } = await import('node:dgram')
    const probe = (family: 'udp4' | 'udp6', host: string): Promise<boolean> => new Promise((resolve) => {
      const socket = createSocket(family)
      const done = (ok: boolean): void => { try { socket.close() } catch { /* 已关闭 */ } resolve(ok) }
      socket.once('error', () =>{  done(false) })
      try {
        socket.connect(53, host, () =>{  done(true) })
      } catch {
        done(false)
      }
    })
    const v4 = await probe('udp4', '10.255.255.255')
    if (v4) return true
    // 纯 IPv6 网络没有 IPv4 默认路由：再由 IPv6 连通性决定
    return probe('udp6', '2001:4860:4860::8888')
  }

  start(): void {
    if (this.timer) return
    this.startedAt = Date.now()
    // 启动期副作用没有调用方接住拒绝：UDP 端口/局域网绑定或凭据探测失败都要降级成日志，
    // 否则一次失败就是宿主进程的未处理拒绝（桌面端表现为 host exited with 1）。
    void this.refreshIpv6Gate().catch((error: unknown) => {
      this.warnBackground('大数据 IPv6 检测失败，按未就绪继续', error)
    })
    if (this.settingsValue.enabled) {
      void this.applyNetworkState().catch((error: unknown) => {
        this.warnBackground('大数据网络状态切换失败，已按离线继续', error)
      })
    }
    this.timer = setInterval(() => { void this.tick() }, 60_000)
    this.timer.unref()
    const first = setTimeout(() => { void this.tick() }, 7000)
    first.unref()
  }

  /** 后台路径没有调用方接住拒绝：统一记录告警，绝不把拒绝漏给宿主进程。 */
  private warnBackground(message: string, error: unknown): void {
    this.ctx.logger.warn(`${message}：${error instanceof Error ? error.message : String(error)}`)
  }

  private async tick(): Promise<void> {
    if (this.disposed || !this.settingsValue.enabled) return
    try {
      const gate = await this.refreshIpv6Gate(false)
      if (gate && !gate.ready) {
        if (this.ipv6Warned !== gate.reason) {
          this.ctx.logger.warn(`大数据同步暂停：${gate.message.zh}`)
          this.ipv6Warned = gate.reason
        }
        return
      }
      this.ipv6Warned = ''
      this.platformKeyValue = await this.readPlatformKey()
      if (this.server.listening) this.state.bumpStats({ online_s: 60 })
      const report = await this.sync.tick()
      if (report.error) this.ctx.logger.warn(`大数据同步失败：${report.error}`)
      await this.ingest.flush()
      this.enforceDiskQuota()
      this.dht.prune()
    } catch (error) {
      this.ctx.logger.warn(`大数据同步失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 磁盘配额：先淘汰未声明的旧片；仍不足则释放声明（保留 7 天宽限），绝不静默删已声明片。 */
  private enforceDiskQuota(): void {
    const used = this.store.usedBytes()
    if (used <= this.settingsValue.diskBytes) return
    const need = used - this.settingsValue.diskBytes
    const plan = this.store.pickEvictions(need)
    for (const shard of plan.candidates) {
      // 淘汰在定时同步里触发：文件被占用（Windows EBUSY）或状态库已关闭都会让删除失败，
      // 这里没有调用方接住，必须自己记录，不能让一次删除失败退出宿主进程。
      void this.store.drop(shard.shard_id).catch((error: unknown) => {
        this.warnBackground(`大数据淘汰分片 ${shard.shard_id} 失败`, error)
      })
    }
    if (plan.available < need) {
      for (const shard of plan.declared) {
        if (this.store.usedBytes() <= this.settingsValue.diskBytes) break
        this.store.setDeclared(shard.shard_id, false)
        this.store.setStatus(shard.shard_id, 'deprecated')
      }
    }
  }

  private async applyNetworkState(): Promise<void> {
    if (!this.settingsValue.enabled) {
      await this.server.stop()
      this.stopLan()
      return
    }
    const gate = await this.refreshIpv6Gate(false)
    if (gate && !gate.ready) {
      if (this.server.listening) await this.server.stop()
      this.stopLan()
      return
    }
    if (!this.server.listening) {
      try {
        await this.server.start()
      } catch (error) {
        this.ctx.logger.warn(`做种端口 ${this.settingsValue.peerPort} 启动失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    await this.startLan()
  }

  /** 局域网发现：无需种子即可在家庭/办公网内发现母机与其它节点。 */
  private async startLan(): Promise<void> {
    if (this.lan?.active || !this.settingsValue.lanDiscovery) return
    const endpoint = lanAdvertiseEndpoint(this.settingsValue, this.server.listeningPort)
    const lan = new LanDiscovery({
      port: this.settingsValue.lanDiscoveryPort || LAN_DISCOVERY_PORT,
      endpoint: () => endpoint,
      identity: () => this.identity,
      onPeer: (peer) => { this.dht.addDiscovered(peer) },
      ttlMs: LAN_ANNOUNCE_TTL_MS,
      announceMs: LAN_ANNOUNCE_MS,
      logger: { info: (message) =>{  this.ctx.logger.info(message) } },
    })
    this.lan = lan
    await lan.start()
  }

  private stopLan(): void {
    this.lan?.stop()
    this.lan = null
  }

  dispose(): void {
    this.disposed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.stopLan()
    // 拆除期同样没有调用方接住拒绝：端口关闭失败只记录，不能让卸载阶段的异常冒出进程。
    void this.server.stop().catch((error: unknown) => {
      this.warnBackground('大数据做种端口关闭失败', error)
    })
    this.watermark.close()
    this.store.close()
    this.state.close()
  }

  /* ------------------------------------------------------------ 查询闸门 */

  async query(body: unknown, requester: QueryRequester = 'owner'): Promise<QueryResult> {
    await this.requireIpv6()
    const request = this.normalizeQuery(body, requester)
    this.checkQuota()
    this.activeQueries += 1
    try {
      this.license.requireLocal('查询共享数据需要先完成分片存储义务')
      const dataset = this.registry.dataset(request.dataset)
      // 没有中心 Origin 时不存在“官方通道”：只在部署方显式配置了地址才允许兜底
      const official = !!this.settingsValue.originBase
      if (dataset?.freshness_strict && official) return await this.queryOfficial(request, requester)
      try {
        const result = await this.engine.query(request, { maxScan: QUERY_LIMITS.maxScannedRows })
        return result
      } catch (error) {
        if (official && isP2PError(error) && error.code === 'P2P_SHARD_NOT_HELD') return await this.queryOfficial(request, requester)
        throw error
      }
    } finally {
      this.activeQueries -= 1
    }
  }

  private async queryOfficial(request: QueryRequest, requester: QueryRequester): Promise<QueryResult> {
    if (!this.platformKeyValue) {
      throw new P2PError('P2P_FRESHNESS_REQUIRED', '需要官方通道：请在设置中配置 AIPDD API Key')
    }
    const dataset = this.registry.dataset(request.dataset)
    const result = await this.client.queryOfficial(request, dataset?.api_path ?? '')
    if (requester !== 'owner') {
      const code = await this.watermark.record({
        dataset: request.dataset,
        requester,
        scene: request.scene,
        filters: request.filters,
        rows: result.data,
      })
      void code
    }
    return result
  }

  private normalizeQuery(body: unknown, requester: QueryRequester): QueryRequest {
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const dataset = typeof input.dataset === 'string' ? input.dataset.trim() : ''
    if (!dataset) throw new P2PError('P2P_DECLARATION_MISSING', '缺少 dataset')
    const scene = typeof input.scene === 'string' ? input.scene.trim() : ''
    if (!scene && requester !== 'owner' && requester !== 'tool') throw new P2PError('P2P_DECLARATION_MISSING', '联机查询必须声明 scene')
    const rawFilters = input.filters && typeof input.filters === 'object' && !Array.isArray(input.filters) ? input.filters as Record<string, unknown> : {}
    const filters: Record<string, string | number> = {}
    for (const [key, value] of Object.entries(rawFilters)) {
      if (typeof value === 'string' || typeof value === 'number') filters[key] = value
    }
    const requested = Math.floor(Number(input.limit ?? this.settingsValue.queryLimit))
    const limit = Math.min(QUERY_LIMITS.max, Math.max(QUERY_LIMITS.min, requested || QUERY_LIMITS.default))
    return { dataset, filters, limit, scene: scene || '智慧分析本机查询' }
  }

  private checkQuota(): void {
    const now = Date.now()
    while (this.qpsWindow.length && now - (this.qpsWindow[0] ?? 0) > 1000) this.qpsWindow.shift()
    if (this.qpsWindow.length >= this.settingsValue.queryQps) throw new P2PError('P2P_QUOTA_EXCEEDED', `本机查询 QPS 上限 ${this.settingsValue.queryQps}`)
    if (this.activeQueries >= this.settingsValue.queryConcurrency) throw new P2PError('P2P_QUOTA_EXCEEDED', `本机查询并发上限 ${this.settingsValue.queryConcurrency}`)
    this.qpsWindow.push(now)
  }

  /** 本机 DHT 节点（与 P2P 公共服务共用同一张网）；未启动时为 null。 */
  dhtNode(): DhtNode | null {
    return this.disposed ? null : this.dht
  }

  /** 本机节点身份；供公共服务签名资产记录，不另建身份。 */
  identityNode(): NodeIdentity | null {
    return this.disposed ? null : this.identity
  }

  /* -------------------------------------------------------------- 只读面 */

  status(): Record<string, unknown> {
    const contribution = this.license.evaluate()
    const queue = this.state.all<Record<string, unknown>>('SELECT shard_id, dataset, revision, state, attempts, last_error FROM download_queue ORDER BY priority, updated_at LIMIT 50')
    const datasets = this.registry.snapshot().datasets.map((dataset) => {
      const shards = this.store.list(dataset.dataset, ['active', 'holding', 'swapping'])
      const watermark = this.state.get<{ delta_seq: number; last_base_revision: number }>('SELECT delta_seq, last_base_revision FROM dataset_watermark WHERE dataset = ?', dataset.dataset)
      return {
        dataset: dataset.dataset,
        label: dataset.label,
        p2p_status: dataset.p2p_status,
        shards: shards.length,
        bytes: shards.reduce((sum, shard) => sum + shard.bytes, 0),
        delta_seq: watermark?.delta_seq ?? 0,
        base_revision: watermark?.last_base_revision ?? 0,
      }
    })
    return {
      enabled: this.settingsValue.enabled,
      ipv6: this.ipv6Snapshot,
      node: { peer_id: this.identity.peerId, public_key: this.identity.publicKeyBase64, role: 'partial' },
      bootstrap: this.dhtBootstrap,
      dht: { nodes: this.dht.routing.size(), records: this.dht.records.list().length },
      origin_base: this.settingsValue.originBase,
      origin_pubkey_configured: trustedPublishers(this.settingsValue).length > 0,
      trusted_publishers: trustedPublishers(this.settingsValue).length,
      trusted_publishers_list: trustedPublishers(this.settingsValue),
      platform_key_configured: !!this.platformKeyValue,
      contribute_back: this.settingsValue.contributeBack,
      contribution,
      disk: { used: this.store.usedBytes(), limit: this.settingsValue.diskBytes },
      listen: { ok: this.server.listening, port: this.server.listeningPort },
      queue,
      holdings: this.store.list('', ['active', 'holding', 'swapping', 'deprecated']).map(shard => ({
        shard_id: shard.shard_id,
        dataset: shard.dataset,
        revision: shard.revision,
        bytes: shard.bytes,
        status: shard.status,
        declared: shard.declared === 1,
      })),
      datasets,
      registry_version: this.registry.snapshot().registry_version,
      ingestion: this.ingest.stats(),
      stats: this.state.todayStats(),
      last_sync: this.sync.last(),
      uptime_s: this.startedAt ? Math.floor((Date.now() - this.startedAt) / 1000) : 0,
    }
  }

  datasets(): Record<string, unknown> {
    const registry = this.registry.snapshot()
    return {
      registry_version: registry.registry_version,
      datasets: registry.datasets.map((dataset) => {
        const manifest = this.registry.manifestSnapshot(dataset.dataset)
        const shards = this.store.list(dataset.dataset, ['active', 'holding'])
        return {
          dataset: dataset.dataset,
          label: dataset.label,
          schema_version: dataset.schema_version,
          p2p_status: dataset.p2p_status,
          freshness_strict: dataset.freshness_strict,
          columns: dataset.columns,
          filter_fields: dataset.filter_fields,
          shard_dimensions: dataset.shard_dimensions,
          local_shards: shards.length,
          local_bytes: shards.reduce((sum, shard) => sum + shard.bytes, 0),
          manifest_verified: manifest?.verified ?? false,
          manifest_shards: manifest?.shards.filter(shard => shard.status === 'active').length ?? 0,
        }
      }),
    }
  }

  shardStatus(): Record<string, unknown> {
    const contribution = this.license.evaluate()
    const holdings = this.store.list('', ['active', 'holding', 'swapping', 'deprecated']).map(shard => ({
      shard_id: shard.shard_id,
      dataset: shard.dataset,
      revision: shard.revision,
      rows: shard.rows,
      bytes: shard.bytes,
      status: shard.status,
      declared: shard.declared === 1,
      verified_at: shard.last_verified_at,
      queried_at: shard.last_queried_at,
    }))
    const queue = this.state.all<Record<string, unknown>>('SELECT * FROM download_queue ORDER BY priority, updated_at LIMIT 50')
      .map(row => ({
        shard_id: strOf(row.shard_id),
        dataset: strOf(row.dataset),
        revision: Number(row.revision ?? 0),
        piece_count: Number(row.piece_count ?? 0),
        state: strOf(row.state),
        attempts: Number(row.attempts ?? 0),
        last_error: strOf(row.last_error),
      }))
    const deltaFailures = this.state.all<Record<string, unknown>>(
      'SELECT dataset, seq, attempt, next_at, error, updated_at FROM delta_failures ORDER BY updated_at DESC LIMIT 10',
    )
    const watermark = this.state.all<Record<string, unknown>>(
      'SELECT dataset, delta_seq, applied_seq FROM dataset_watermark ORDER BY dataset',
    ).map(row => ({
      dataset: strOf(row.dataset),
      downloaded_seq: Number(row.delta_seq ?? 0),
      applied_seq: Number(row.applied_seq ?? 0),
      gap: Math.max(0, Number(row.delta_seq ?? 0) - Number(row.applied_seq ?? 0)),
    }))
    return { contribution, holdings, queue, delta_failures: deltaFailures, watermark, receipts: this.ingest.receipts(20) }
  }

  networkStats(): Record<string, unknown> {
    const datasets = this.registry.snapshot().datasets.map((dataset) => {
      const manifest = this.registry.manifestSnapshot(dataset.dataset)
      const active = manifest?.shards.filter(shard => shard.status === 'active') ?? []
      return {
        dataset: dataset.dataset,
        shards: active.length,
        rows: active.reduce((sum, shard) => sum + shard.rows, 0),
        bytes: active.reduce((sum, shard) => sum + shard.bytes, 0),
      }
    })
    const peers = this.state.get<{ n: number }>('SELECT COUNT(*) AS n FROM peers_cache')
    const revocations = this.state.get<{ n: number }>('SELECT COUNT(*) AS n FROM revocations')
    return {
      registry_version: this.registry.snapshot().registry_version,
      datasets,
      dht_nodes: this.dht.routing.size(),
      dht_records: this.dht.records.list().length,
      peers_cached: peers?.n ?? 0,
      revocations_seen: revocations?.n ?? 0,
      today: this.state.todayStats(),
    }
  }

  async report(body: unknown): Promise<Record<string, unknown>> {
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const provenance = input.provenance && typeof input.provenance === 'object' && !Array.isArray(input.provenance)
      ? input.provenance as Record<string, unknown>
      : {}
    const row = this.ingest.enqueue({
      dataset: typeof input.dataset === 'string' ? input.dataset : '',
      op: input.op === 'insert' ? 'insert' : 'upsert',
      natural_key: typeof input.natural_key === 'string' ? input.natural_key : '',
      payload: input.payload && typeof input.payload === 'object' && !Array.isArray(input.payload) ? input.payload : {},
      provenance,
    })
    return Promise.resolve({ inbox: row, stats: this.ingest.stats(), contribute_back: this.settingsValue.contributeBack })
  }

  inbox(limit = 50): Record<string, unknown> {
    return { rows: this.ingest.list('', limit), receipts: this.ingest.receipts(limit), stats: this.ingest.stats() }
  }

  /**
   * 记录一次知识包导入交付（由知识中心导入完成后回调）。
   * 客户端只记录事实，不管理包的生命周期。
   */
  recordImport(input: {
    pack_id: string
    revision?: number
    target_kb?: string
    entries?: number
    status?: string
    error?: string
  }): { id: number } {
    const packId = strOf(input.pack_id).trim().slice(0, 200)
    if (!packId) throw new P2PError('P2P_DECLARATION_MISSING', '缺少 pack_id')
    this.state.run(
      'INSERT INTO import_records (pack_id, revision, target_kb, entries, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      packId,
      Math.max(1, Math.floor(Number(input.revision) || 1)),
      strOf(input.target_kb).slice(0, 100),
      Math.max(0, Math.floor(Number(input.entries) || 0)),
      strOf(input.status ?? 'done').slice(0, 20),
      strOf(input.error).slice(0, 300),
      new Date().toISOString(),
    )
    const id = this.state.get<{ id: number }>('SELECT last_insert_rowid() AS id')?.id ?? 0
    return { id }
  }

  imports(limit = 20): Array<Record<string, unknown>> {
    return this.state.all<Record<string, unknown>>('SELECT * FROM import_records ORDER BY id DESC LIMIT ?', Math.min(100, Math.max(1, limit)))
  }

  async flushIngest(): Promise<Record<string, unknown>> {
    await this.requireIpv6()
    const result = await this.ingest.flush()
    return { ...result, stats: this.ingest.stats() }
  }

  async traces(input: { code?: string; requester?: string; limit?: number }): Promise<Array<Record<string, unknown>>> {
    return this.watermark.traces(input)
  }

  /* --------------------------------------------------------------- 配置 */

  settings(): Record<string, unknown> {
    return {
      ...this.settingsValue,
      settings_file: bigdataSettingsFile(),
      platform_key_configured: !!this.platformKeyValue,
      node: { peer_id: this.identity.peerId, public_key: this.identity.publicKeyBase64 },
      defaults: BIGDATA_DEFAULTS,
      obligation: OBLIGATION,
    }
  }

  async updateSettings(body: unknown): Promise<Record<string, unknown>> {
    const input = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
    const before = this.settingsValue
    this.settingsValue = await saveBigdataSettings(input, this.ctx)
    this.settingsRef.value = this.settingsValue
    const changed = before.enabled !== this.settingsValue.enabled
      || before.peerPort !== this.settingsValue.peerPort
      || before.peerBind !== this.settingsValue.peerBind
    if (changed) {
      await this.server.stop()
      if (this.settingsValue.enabled) await this.applyNetworkState()
    }
    return this.settings()
  }

  async ensureNetwork(): Promise<void> {
    if (!this.settingsValue.enabled) {
      await this.requireIpv6()
      this.settingsValue = await saveBigdataSettings({ enabled: true }, this.ctx)
      this.settingsRef.value = this.settingsValue
    }
    await this.applyNetworkState()
  }

  async join(): Promise<Record<string, unknown>> {
    await this.requireIpv6()
    this.settingsValue = await saveBigdataSettings({ enabled: true }, this.ctx)
    await this.applyNetworkState()
    const report = await this.syncNow()
    return { settings: this.settings(), sync: report, status: this.status() }
  }

  /** 退出网络：清除本地自签令牌并停止做种；mode=delete 时同时删除分片与水印台账。 */
  async leave(mode: 'keep' | 'delete'): Promise<Record<string, unknown>> {
    this.settingsValue = await saveBigdataSettings({ enabled: false }, this.ctx)
    this.settingsRef.value = this.settingsValue
    await this.server.stop()
    this.state.tx(() => {
      this.state.removeLicense(['token', 'peer_id', 'expires_at', 'scopes', 'joined_at', 'last_heartbeat_at'])
    })
    if (mode === 'delete') {
      for (const shard of this.store.list('', ['active', 'holding', 'swapping', 'deprecated'])) await this.store.drop(shard.shard_id)
      await this.watermark.purge()
      this.state.run('DELETE FROM placements')
      this.state.run('DELETE FROM peers_cache')
    }
    return { settings: this.settings(), status: this.status() }
  }

  async syncNow(): Promise<SyncReport> {
    await this.requireIpv6()
    this.platformKeyValue = await this.readPlatformKey()
    const report = await this.sync.tick()
    await this.ingest.flush()
    return report
  }

  /** 本机自签令牌：header 带本机公钥并用节点私钥签名，MCP 面调用方以 Bearer 形式使用。 */
  selfToken(): string {
    const now = Math.floor(Date.now() / 1000)
    const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', pk: this.identity.publicKeyBase64 })).toString('base64url')
    const payload = Buffer.from(JSON.stringify({
      sub: this.identity.peerId,
      scope: ['query', 'download', 'ingest', 'seed'],
      verified: 'self',
      iat: now,
      exp: now + 24 * 3600,
      jti: `${this.identity.peerId}:${now}`,
    })).toString('base64url')
    return `${header}.${payload}.${this.identity.sign(`${header}.${payload}`)}`
  }

  /** MCP 面鉴权：令牌必须解析为有效三段式、未过期且 sub 等于本机 peer_id。 */
  acceptsToken(token: string): boolean {
    if (!token) return false
    const verdict = verifyToken(token, '', Date.now(), { allowUnsigned: true })
    return verdict.verdict === 'valid' && verdict.claims?.sub === this.identity.peerId
  }
}

function resolveShard(registry: RegistryCache, shardId: string) {
  for (const dataset of registry.snapshot().datasets) {
    const found = registry.manifestSnapshot(dataset.dataset)?.shards.find(shard => shard.shard_id === shardId)
    if (found) return found
  }
  return null
}
