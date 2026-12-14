import { BIGDATA_DEFAULTS, OBLIGATION } from './constants.ts'
import { failureMessage } from './errors.ts'
import type { LicenseGate } from './license.ts'
import type { RegistryCache } from './registry.ts'
import type { BigdataSettings } from './settings.ts'
import { deltasDir } from './settings.ts'
import type { BigdataState } from './state-db.ts'
import type { ShardStore } from './shard-store.ts'
import type { Downloader } from '../p2p/public.ts'
import type { ProtocolClient } from '../p2p/public.ts'
import type { DhtNode } from '../p2p/public.ts'
import { endpointAllowed } from '../p2p/public.ts'
import { compactDeltas } from '../p2p/public.ts'
import { manifestRecord, registryRecord } from './dht-publish.ts'
import type { ManifestDelta, ManifestSnapshot, ManifestShard, PeerHeartbeatRequest } from './types.ts'

/** 注册上报的客户端标识；版本跟随插件 dsh 清单，升级时同步修改。 */
export const APP_PLATFORM = 'awbotdsh-insight'
export const APP_VERSION = '0.1.0'

export interface SyncDeps {
  state: BigdataState
  store: ShardStore
  license: LicenseGate
  registry: RegistryCache
  downloader: Downloader
  client: ProtocolClient
  dht: DhtNode
  settings: () => BigdataSettings
  /** peer_key 只放宿主凭据服务；读写都经回调，绝不落 state.db。 */
  readPeerKey: () => Promise<string>
  writePeerKey: (key: string) => Promise<void>
  /** 数据集目录的发布者公钥：用于验签 DHT 取回的清单/目录记录。 */
  publisherPubkey: () => string
  clock?: () => number
}

export interface SyncReport {
  at: string
  registered: boolean
  heartbeat: boolean
  registry_version: number
  manifests: number
  queued: number
  downloaded: number
  failed: number
  deltas: number
  delta_failed: number
  declared: number
  verified: number
  dht_nodes: number
  dht_published: number
  error: string
}

/**
 * 同步循环：挂在 insight 既有每分钟 tick 上。
 * 身份与心跳本地自签，发现走 DHT；Origin 只作为 Bootstrap 种子与官方查询通道。
 * 只推进事实：引导/发布/心跳/清单/下载/声明/复核/GC；任务失败不抛给宿主，留在报告里。
 */
export class SyncLoop {
  private running = false
  private lastReport: SyncReport | null = null
  private readonly clock: () => number

  constructor(private readonly deps: SyncDeps) {
    this.clock = deps.clock ?? Date.now
  }

  last(): SyncReport | null {
    return this.lastReport
  }

  async tick(): Promise<SyncReport> {
    const report: SyncReport = {
      at: new Date(this.clock()).toISOString(),
      registered: false,
      heartbeat: false,
      registry_version: 0,
      manifests: 0,
      queued: 0,
      downloaded: 0,
      failed: 0,
      deltas: 0,
      delta_failed: 0,
      declared: 0,
      verified: 0,
      dht_nodes: 0,
      dht_published: 0,
      error: '',
    }
    if (this.running) return report
    this.running = true
    try {
      const settings = this.deps.settings()
      if (!settings.enabled) return report
      await this.ensureRegistered(report, settings)
      if (!report.registered) return report
      await this.dhtBootstrap(report)
      // 先取目录再取清单：它们都是 DHT 记录，取回后才知道有哪些数据集与分片可供下载
      await this.deps.registry.refresh()
      for (const dataset of this.deps.registry.snapshot().datasets) {
        await this.deps.registry.manifest(dataset.dataset).catch(() => null)
      }
      report.registry_version = this.deps.registry.snapshot().registry_version
      this.sendHeartbeat(report, settings)
      report.dht_published = await this.publishToDht()
      await this.pullManifests(report)
      const summary = await this.deps.downloader.runOnce()
      report.downloaded = summary.downloaded.length
      report.failed = summary.failed.length
      // 先复核再声明：本轮下载的片通过复核后立即对外声明，避免滞后一拍
      report.verified = await this.verifyHeld()
      report.declared = this.declareShards(settings)
      await this.compact()
      await this.deps.store.gc()
    } catch (error) {
      report.error = failureMessage(error)
    } finally {
      this.running = false
      this.lastReport = report
    }
    return report
  }

  /** 首次入网：写入自签身份（peer_id + 公钥）与自签令牌，不访问任何服务器。 */
  private async ensureRegistered(report: SyncReport, _settings: BigdataSettings): Promise<void> {
    if (this.deps.license.joined()) {
      report.registered = true
      return
    }
    try {
      const registered = this.deps.client.registerLocal({ peerId: this.deps.dht.selfId, publicKey: this.deps.dht.info().publicKey })
      await this.commitRegistration(registered)
      report.registered = true
    } catch (error) {
      // 自签身份写盘失败（凭据服务不可用等）：留在报告里，下一轮重试，不阻断同步的其它步骤
      report.error = failureMessage(error)
    }
  }

  private async commitRegistration(registered: { peer_key: string; peer_id: string; token: string; expires_at: string }): Promise<void> {
    await this.deps.writePeerKey(registered.peer_key)
    this.deps.state.tx(() => {
      this.deps.state.setLicense('peer_id', registered.peer_id)
      this.deps.state.setLicense('joined_at', new Date(this.clock()).toISOString())
      this.deps.state.setLicense('revoked', '0')
    })
    void this.deps.license.setToken(registered.token, registered.expires_at, ['query', 'download', 'ingest', 'seed'])
  }

  private async dhtBootstrap(report: SyncReport): Promise<void> {
    await this.deps.dht.bootstrap()
    report.dht_nodes = this.deps.dht.routing.size()
    this.recordPeers()
  }

  /**
   * 把 DHT 邻居写进 peers_cache，并按本机持有的分片登记 placements：
   * 下载器与 Delta 换源都从这里取来源，台账为空时任何 P2P 传输都找不到对象。
   * 邻居只提供地址线索，分片的正确性仍以已验签清单的哈希为准。
   */
  private recordPeers(): void {
    const routing = this.deps.dht.routing as { nodes?: () => Array<{ id: string; endpoint: string; reachable: boolean }> } | undefined
    if (typeof routing?.nodes !== 'function') return
    const nodes = routing.nodes().filter(node => node.reachable && endpointAllowed(node.endpoint))
    if (!nodes.length) return
    const at = new Date(this.clock()).toISOString()
    const held = this.deps.store.list('', ['active', 'holding'])
    this.deps.state.tx(() => {
      for (const node of nodes.slice(0, 40)) {
        this.deps.state.run(
          `INSERT INTO peers_cache (peer_id, endpoint, health, last_seen, queryable, relay_only) VALUES (?, ?, ?, ?, 1, 0)
           ON CONFLICT(peer_id) DO UPDATE SET endpoint = excluded.endpoint, last_seen = excluded.last_seen, queryable = 1`,
          node.id, node.endpoint.replace(/\/+$/, ''), node.reachable ? 50 : 0, at,
        )
        for (const shard of held) {
          this.deps.state.run(
            `INSERT INTO placements (shard_id, peer_id, health, updated_at) VALUES (?, ?, 50, ?)
             ON CONFLICT(shard_id, peer_id) DO UPDATE SET updated_at = excluded.updated_at`,
            shard.shard_id, node.id, at,
          )
        }
      }
    })
  }

  /** 把本机目录/清单签名后存进 DHT，供其它节点按 recordKey 发现。 */
  private async publishToDht(): Promise<number> {
    const pubkey = this.deps.publisherPubkey()
    if (!pubkey) return 0
    let published = 0
    const registry = this.deps.registry.snapshot()
    if (registry.datasets.length) {
      const record = registryRecord(this.deps.dht, registry)
      if (record) published += await this.deps.dht.store(record)
    }
    for (const dataset of registry.datasets) {
      const manifest = this.deps.registry.manifestSnapshot(dataset.dataset)
      if (!manifest?.verified) continue
      const record = manifestRecord(this.deps.dht, manifest)
      if (record) published += await this.deps.dht.store(record)
    }
    return published
  }

  private sendHeartbeat(report: SyncReport, settings: BigdataSettings): void {
    const age = this.deps.license.heartbeatAgeSeconds()
    // 从未心跳过（age 为 Infinity）也必须发一次，否则 join 后永远不算在线
    if (Number.isFinite(age) && age * 1000 < settings.heartbeatMs) return
    const stats = this.deps.state.todayStats()
    const request: PeerHeartbeatRequest = {
      peer_id: this.deps.license.peerId(),
      token: this.deps.state.licenseValue('token'),
      endpoint: settings.advertiseEndpoint,
      holds: this.deps.store.declaredHolds(),
      watermark: this.watermarks(),
      stats: { uptime_s: stats.online_s, served_q: stats.served_q, sent_bytes: stats.sent_bytes, avg_latency_ms: 0 },
      revocation_seq: this.deps.license.revocationSeq(),
    }
    const response = this.deps.client.heartbeatLocal({ body: request, registryVersion: report.registry_version })
    if (response.token) void this.deps.license.setToken(response.token, response.expires_at, ['query', 'download', 'ingest', 'seed'])
    // 心跳成功本身必须刷新时间戳：换发令牌不等于“心跳过”
    this.deps.license.markHeartbeat()
    report.heartbeat = true
  }

  /** 心跳上报「已连续应用」水位（applied_seq），不是「已下载」水位：缺口未补齐时不能对外宣称已同步。 */
  private watermarks(): Record<string, number> {
    const rows = this.deps.state.all<{ dataset: string; applied_seq: number }>('SELECT dataset, applied_seq FROM dataset_watermark')
    const out: Record<string, number> = {}
    for (const row of rows) out[row.dataset] = row.applied_seq
    return out
  }

  /**
   * 清单与水位：每个数据集只补足「首片」目标（默认 1~3 片，取体积最小的活性分片），
   * 覆盖度不足由本机按 DHT 清单自行决定，不再依赖中心指派，避免一入网就把整库往本机拉。
   */
  private async pullManifests(report: SyncReport): Promise<void> {
    const settings = this.deps.settings()
    const target = Math.max(OBLIGATION.minShardsHeld, settings.initialShards)
    const datasets = this.deps.registry.snapshot().datasets.filter(dataset => dataset.p2p_status === 'active')
    for (const dataset of datasets) {
      let manifest: ManifestSnapshot
      try {
        manifest = await this.deps.registry.manifest(dataset.dataset)
      } catch (error) {
        // 单数据集清单拉取失败不影响其它数据集
        void error
        continue
      }
      report.manifests += 1
      if (!manifest.verified) continue
      this.rememberOwner(dataset.dataset, manifest)
      this.retireRemoved(dataset.dataset, manifest.removed_shards)
      const held = this.deps.store.list(dataset.dataset, ['active', 'holding', 'swapping']).length
      const need = Math.max(0, target - held)
      if (need > 0) {
        const fresh = manifest.shards
          .filter(shard => shard.status === 'active' && !this.deps.store.get(shard.shard_id))
          .sort((a, b) => a.bytes - b.bytes)
          .slice(0, need)
        for (const shard of fresh) if (this.deps.downloader.enqueue(shard, 50)) report.queued += 1
      }
      // 被取代的 Base 片：优先下载 replaced_by 指向的新片，旧片交给 GC 宽限期
      for (const shard of manifest.shards) {
        if (shard.status !== 'superseded' || !shard.replaced_by.length) continue
        for (const next of shard.replaced_by) {
          const fresh = manifest.shards.find(item => item.shard_id === next && item.status === 'active')
          if (fresh && this.deps.downloader.enqueue(fresh, 10)) report.queued += 1
        }
      }
      await this.catchUpDeltas(dataset.dataset, manifest.deltas, report)
    }
    await this.retryFailedDeltas(report)
  }

  /**
   * Delta 追赶：按已下载水位取缺失的全部 Delta（单轮上限 deltaBatch），而不是只看最后 3 个，
   * 长时间离线后也能补齐；剩余下一轮继续。
   */
  private async catchUpDeltas(dataset: string, deltas: ManifestDelta[], report: SyncReport): Promise<void> {
    const watermark = this.deps.state.get<{ delta_seq: number }>('SELECT delta_seq FROM dataset_watermark WHERE dataset = ?', dataset)
    const floor = watermark?.delta_seq ?? 0
    const missing = deltas
      .filter(delta => delta.seq > floor)
      .sort((a, b) => a.seq - b.seq)
      .slice(0, BIGDATA_DEFAULTS.deltaBatch)
    for (const delta of missing) {
      const seen = this.deps.state.get('SELECT seq FROM deltas_seen WHERE dataset = ? AND seq = ? AND status = ?', dataset, delta.seq, 'held')
      if (seen) continue
      if (await this.deps.downloader.downloadDelta(dataset, delta)) report.deltas += 1
      else report.delta_failed += 1
    }
  }

  /** 退避到期的失败 Delta 再试一轮；超过重试上限的保留在面板供手动处理。 */
  private async retryFailedDeltas(report: SyncReport): Promise<void> {
    for (const failure of this.deps.downloader.dueDeltaFailures()) {
      if (failure.attempt >= BIGDATA_DEFAULTS.deltaRetryMax) continue
      const delta = this.deltaOf(failure.dataset, failure.seq)
      if (!delta) continue
      if (await this.deps.downloader.downloadDelta(failure.dataset, delta)) report.deltas += 1
      else report.delta_failed += 1
    }
  }

  private deltaOf(dataset: string, seq: number): ManifestDelta | null {
    const manifest = this.deps.registry.manifestSnapshot(dataset)
    return manifest?.deltas.find(delta => delta.seq === seq) ?? null
  }

  /** 母机下架的分片：标记 deprecated 并撤销做种声明（文件留给 GC 宽限期）。 */
  private retireRemoved(dataset: string, removed: string[]): void {
    if (!removed.length) return
    for (const shardId of removed) {
      const shard = this.deps.store.get(shardId)
      if (!shard || shard.dataset !== dataset) continue
      this.deps.store.setDeclared(shardId, false)
      this.deps.store.setStatus(shardId, 'deprecated')
    }
  }

  /** owner 线索落库：多母机时客户端据此把上报送到 owner，而不是任意一台。 */
  private rememberOwner(dataset: string, manifest: ManifestSnapshot): void {
    if (!manifest.owner_node && !manifest.owner_endpoint) return
    this.deps.state.run(
      `INSERT INTO dataset_owner (dataset, owner_node, owner_endpoint, epoch, updated_at) VALUES (?, ?, ?, 0, ?)
       ON CONFLICT(dataset) DO UPDATE SET owner_node = excluded.owner_node, owner_endpoint = excluded.owner_endpoint, updated_at = excluded.updated_at`,
      dataset, manifest.owner_node, manifest.owner_endpoint, new Date(this.clock()).toISOString(),
    )
  }

  /**
   * 本地 Delta 压实：查询已经按连续序列推进到 applied_seq 后，把这段 Delta 合并成一个基线文件，
   * 避免查询期打开的文件数随 Delta 数量线性增长。失败不影响查询，下一轮再试。
   */
  private async compact(): Promise<void> {
    const datasets = this.deps.state.all<{ dataset: string }>('SELECT DISTINCT dataset FROM dataset_watermark WHERE applied_seq > 0')
    for (const row of datasets) await compactDeltas(this.deps.state, row.dataset, { deltasDir, keepAfter: BIGDATA_DEFAULTS.deltaBatch })
  }

  /** Delta 的 peer 之外的来源：owner 母机地址优先，其次显式回退地址（originBase）。 */
  deltaSources(): string[] {
    const owners = this.deps.state.all<{ owner_endpoint: string }>(
      'SELECT owner_endpoint FROM dataset_owner WHERE owner_endpoint != ? ORDER BY updated_at DESC LIMIT 4', '',
    ).map(row => row.owner_endpoint)
    return [...new Set([...owners, this.deps.settings().originBase].filter(Boolean))]
  }

  /**
   * 声明持有：凡已通过完整性复核的活性分片都对外声明（声明即做种义务）。
   * initialShards 只限制首次下载目标，不限制声明；已声明片不自动回收。
   */
  private declareShards(_settings: BigdataSettings): number {
    const candidates = this.deps.store.list('', ['active'])
      .filter(shard => !shard.declared && !this.deps.store.verifyWindowStale(shard))
    for (const shard of candidates) this.deps.store.setDeclared(shard.shard_id, true)
    return candidates.length
  }

  /** 复核窗口外的分片逐个重算摘要；失配立即降级，避免把坏片当库存。 */
  private async verifyHeld(): Promise<number> {
    const stale = this.deps.store.list('', ['active', 'holding']).filter(shard => this.deps.store.verifyWindowStale(shard))
    let verified = 0
    for (const shard of stale.slice(0, 4)) {
      const manifest = this.deps.registry.manifestSnapshot(shard.dataset)
      const definition = manifest?.shards.find(item => item.shard_id === shard.shard_id)
      const report = await this.deps.store.verifyIntegrity(shard, definition?.pieces ?? [])
      if (report.ok) {
        this.deps.store.markVerified(shard.shard_id)
        verified += 1
      } else {
        this.deps.store.setStatus(shard.shard_id, 'deprecated')
      }
    }
    return verified
  }

  /** 清单解析：供下载器按 shard_id 取最新定义。 */
  resolveShard(shardId: string): ManifestShard | null {
    for (const dataset of this.deps.registry.snapshot().datasets) {
      const manifest = this.deps.registry.manifestSnapshot(dataset.dataset)
      const found = manifest?.shards.find(shard => shard.shard_id === shardId)
      if (found) return found
    }
    return null
  }
}
