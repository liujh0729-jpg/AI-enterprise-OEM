import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { BIGDATA_DEFAULTS } from './constants.ts'
import { normalizeManifest, normalizeRegistry } from '../p2p/public.ts'
import { canonicalJson, verifyEd25519 } from '../p2p/public.ts'
import { recordKeyOf, type SignedRecord } from '../p2p/public.ts'
import type { DhtNode } from '../p2p/public.ts'
import type { ManifestSnapshot, RegistryDataset, RegistrySnapshot } from './types.ts'

interface ManifestCache {
  version: 1
  datasets: Record<string, ManifestSnapshot>
}

const EMPTY_REGISTRY: RegistrySnapshot = { registry_version: 0, datasets: [], removed: [], unchanged: false, fetched_at: '' }

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T
  } catch (error) {
    // 首次运行或缓存损坏：返回 null 由调用方重新拉取
    void error
    return null
  }
}

function mergeManifest(base: ManifestSnapshot, patch: ManifestSnapshot): ManifestSnapshot {
  const shards = new Map(base.shards.map(shard => [shard.shard_id, shard]))
  for (const shard of patch.shards) shards.set(shard.shard_id, shard)
  const deltas = new Map(base.deltas.map(delta => [delta.delta_id, delta]))
  for (const delta of patch.deltas) deltas.set(delta.delta_id, delta)
  const watermarks = new Map(base.watermarks.map(item => [item.dataset, item]))
  for (const item of patch.watermarks) watermarks.set(item.dataset, item)
  // 下架是单调事实：任一份清单声明过的 removed_shards 都保留（被重新上架的分片由后续 active 条目覆盖本地状态）
  // oxlint-disable-next-line typescript/no-unnecessary-condition -- 声明为必填，但旧持久化清单可能缺 removed_shards；?? 兜底是刻意的兼容行为
  const removed = new Set([...(base.removed_shards ?? []), ...(patch.removed_shards ?? [])])
  return {
    ...patch,
    shards: [...shards.values()],
    deltas: [...deltas.values()],
    watermarks: [...watermarks.values()],
    removed_shards: [...removed],
    owner_node: patch.owner_node || base.owner_node,
    owner_endpoint: patch.owner_endpoint || base.owner_endpoint,
    verified: patch.verified,
  }
}

async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temp, JSON.stringify(value) + '\n', { mode: 0o600 })
  try {
    await rename(temp, file)
  } catch (error) {
    // 目标被占用时先删后改名，与包内其它落盘语义一致
    void error
    await rm(file, { force: true })
    await rename(temp, file)
  }
}

function ageOk(fetchedAt: string, ttlMs: number, now = Date.now()): boolean {
  const at = Date.parse(fetchedAt)
  return Number.isFinite(at) && now - at < ttlMs
}

/**
 * 数据集目录缓存：面板与工具按 Registry 动态渲染，不写死任何数据集名。
 * 目录与清单都从 DHT 取（发布者签名信封）；未通过验签的清单一律不落盘、不参与路由。
 */
export class RegistryCache {
  private registry: RegistrySnapshot = EMPTY_REGISTRY
  private manifests = new Map<string, ManifestSnapshot>()
  /** 未配置信任公钥时收到的候选发布者公钥：只登记、上报确认，绝不自动参与验签（fail-closed）。 */
  private readonly pendingPins = new Set<string>()
  /** 已上报过的候选公钥：同一公钥每个进程只上报一次，避免反复打扰宿主。 */
  private readonly reportedPins = new Set<string>()

  constructor(
    private readonly dht: DhtNode,
    /** 信任的数据母机发布者公钥（可多个）；数据正文逐个公钥验签。 */
    private readonly pubkeys: () => string[] | string,
    private readonly files: { registry: string; manifests: string },
    private readonly clock: () => number = Date.now,
    /** 显式配置的母机源头地址；为空则不回退（不内置域名）。 */
    private readonly originBase: () => string = () => '',
    /** 随机源：母机兜底按概率触发，测试可固定为必定命中。 */
    private readonly random: () => number = Math.random,
    /** 待确认的发布者公钥上报（供宿主/界面确认后写进配置）；上报本身不构成信任。 */
    private readonly onPin?: (keys: string[]) => Promise<void> | void,
  ) {}

  /**
   * 源头回退：DHT 无可用目录时直连母机 HTTP 拉取，并验签。
   * 信任公钥优先取用户配置；没有配置时向该端点 `/p2p/pubkey` 主动发现——
   * 端点本身即身份来源，用户只需知道 P2P 地址，不必预先登记公钥。
   */
  private async originRegistries(at: string): Promise<RegistrySnapshot[]> {
    const base = this.originBase().replace(/\/+$/, '')
    if (!base || !/^https?:\/\//i.test(base)) return []
    try {
      const keys = this.publishers().length ? this.publishers() : await this.discoverOriginKeys(base)
      const response = await fetch(`${base}/p2p/registry`, { signal: AbortSignal.timeout(BIGDATA_DEFAULTS.originTimeoutMs) })
      if (!response.ok) return []
      const payload: unknown = await response.json()
      const root = payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>).data ?? payload : payload
      const snapshot = normalizeRegistry(root, at)
      // 母机 HTTP 响应用 signature/key_id；DHT 记录用 publisher_signature：两种字段名都接受
      const row = root && typeof root === 'object' && !Array.isArray(root) ? root as Record<string, unknown> : {}
      const signed = snapshot.signature || (typeof row.signature === 'string' ? row.signature : '')
      if (!signed) return []
      // 与 DHT 路径同一验签口径：签名覆盖除 signature/key_id/publisher_* 外的全部正文
      const body: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(root as Record<string, unknown>)) {
        if (key === 'signature' || key === 'key_id' || key === 'publisher_signature' || key === 'publisher_key_id') continue
        body[key] = value
      }
      const canonical = canonicalJson(body)
      const trusted = keys.some((publicKey) => {
        const raw = Buffer.from(publicKey, 'base64')
        return raw.length === 32 && verifyEd25519(canonical, signed, raw)
      })
      return trusted ? [snapshot] : []
    } catch (error) {
      // 网络失败或非 JSON：回退失败不影响后续 DHT 重试
      void error
      return []
    }
  }

  /** 向母机端点发现其数据发布公钥；结果随本次校验使用，不写入用户配置。 */
  private async discoverOriginKeys(base: string): Promise<string[]> {
    try {
      const response = await fetch(`${base}/p2p/pubkey`, { signal: AbortSignal.timeout(BIGDATA_DEFAULTS.originTimeoutMs) })
      if (!response.ok) return []
      const payload: unknown = await response.json()
      const root = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : {}
      const data = root.data && typeof root.data === 'object' ? root.data as Record<string, unknown> : root
      const key = typeof data.public_key === 'string' ? data.public_key.trim() : ''
      return key ? [key] : []
    } catch {
      return []
    }
  }

  private publishers(): string[] {
    const value: unknown = this.pubkeys()
    const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
    // 唯一信任来源是用户配置（含宿主写入的已确认公钥）；pending 候选不并入
    return [...new Set(list.filter((item): item is string => typeof item === 'string' && !!item))]
  }

  private verifyWith(publicKey: string, message: string, signature: string): boolean {
    const raw = Buffer.from(publicKey, 'base64')
    return raw.length === 32 && verifyEd25519(message, signature, raw)
  }

  /** 用信任公钥验证数据发布者对正文的 Ed25519 签名。 */
  private signedByPublisher(message: string, signature: string): boolean {
    return this.publishers().some(publicKey => this.verifyWith(publicKey, message, signature))
  }

  /** 把待确认的发布者公钥上报宿主（界面确认/持久化）；不改变本进程的信任集合。 */
  private async reportPending(): Promise<void> {
    const keys = [...this.pendingPins].filter(key => !this.reportedPins.has(key))
    if (!keys.length) return
    for (const key of keys) this.reportedPins.add(key)
    await this.onPin?.(keys)
  }

  /** 数据正文的发布者验签：目录正文必须由信任的数据母机公钥签出，未签名的一律拒收。 */
  private verifiedRegistries(records: SignedRecord[], at: string): RegistrySnapshot[] {
    const out: RegistrySnapshot[] = []
    for (const record of records) {
      const snapshot = normalizeRegistry(record.payload, at)
      // 母机记录把正文签名放在 payload.signature；第三方转发者也可能用 publisher_signature
      const signed = [record.payload.publisher_signature, record.payload.signature]
        .find((value): value is string => typeof value === 'string' && !!value) ?? ''
      if (signed) {
        // 与母机 sign_obj 一致：签名覆盖除 signature/key_id 外的全部正文
        const body: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(record.payload)) {
          if (key !== 'signature' && key !== 'key_id' && key !== 'publisher_signature' && key !== 'publisher_key_id') body[key] = value
        }
        const canonical = canonicalJson(body)
        if (!this.signedByPublisher(canonical, signed)) {
          // 未显式配置信任公钥时只登记待确认（pending）发布者公钥，交给宿主/界面确认；
          // 目录本次不采信（fail-closed）：只有公钥进了配置，后续同步才可能通过验签，
          // 避免首个发布者劫持数据集。配置过公钥则只认配置，未知发布者的目录同样丢弃。
          const configured = Array.isArray(this.pubkeys()) ? this.pubkeys() as string[] : [this.pubkeys() as string]
          const embedded = typeof record.payload.publisher_key_id === 'string' ? record.payload.publisher_key_id.trim() : ''
          if (configured.filter(Boolean).length > 0 || !embedded || !this.verifyWith(embedded, canonical, signed)) continue
          // 待确认清单有上限：避免未知发布者刷记录把内存撑大
          if (this.pendingPins.size < 8 || this.pendingPins.has(embedded)) this.pendingPins.add(embedded)
          continue
        }
      } else if (!this.publishers().includes(record.publicKey ?? '')) {
        // 旧格式无正文签名：只接受由信任节点本身存储的记录（信任委托）
        continue
      }
      out.push(snapshot)
    }
    return out
  }

  async load(): Promise<RegistrySnapshot> {
    const cached = await readJson<RegistrySnapshot>(this.files.registry)
    if (cached && Array.isArray(cached.datasets)) this.registry = cached
    const manifests = await readJson<ManifestCache>(this.files.manifests)
    if (manifests?.datasets) {
      for (const [dataset, manifest] of Object.entries(manifests.datasets)) this.manifests.set(dataset, manifest)
    }
    return this.registry
  }

  snapshot(): RegistrySnapshot {
    return structuredClone(this.registry)
  }

  dataset(key: string): RegistryDataset | null {
    return this.registry.datasets.find(dataset => dataset.dataset === key) ?? null
  }

  /**
   * 多母机：每个数据母机各取一份目录记录，按数据集合并。
   * 只有「所有母机都不再列出」的数据集才算移除，避免一台母机下线就误删别家的数据集。
   */
  async refresh(force = false): Promise<RegistrySnapshot> {
    if (
      !force
      && ageOk(this.registry.fetched_at, BIGDATA_DEFAULTS.registryTtlMs, this.clock())
      && this.registry.datasets.length
    ) return this.registry
    const records = await this.dht.fetchAll(recordKeyOf('registry', 'all'))
    const at = new Date(this.clock()).toISOString()
    let snapshots = this.verifiedRegistries(records, at)
    await this.reportPending()
    if (!snapshots.length && this.random() < BIGDATA_DEFAULTS.originSyncProbability) snapshots = await this.originRegistries(at)
    if (!snapshots.length) {
      // DHT 暂无可信目录记录：保留既有缓存，仅刷新时间戳，等待下一次同步
      this.registry = { ...this.registry, fetched_at: at }
      return this.registry
    }
    const byDataset = new Map<string, RegistrySnapshot['datasets'][number]>()
    const removedByPublisher = new Set<string>()
    let version = 0
    for (const snapshot of snapshots) {
      version = Math.max(version, snapshot.registry_version)
      for (const dataset of snapshot.datasets) byDataset.set(dataset.dataset, dataset)
      for (const name of snapshot.removed) removedByPublisher.add(name)
    }
    // 仍被任一母机列出的数据集不算移除
    const removed = [...removedByPublisher].filter(name => !byDataset.has(name))
    // 本地缓存里仍有效的条目并进合并结果：单台母机只发布部分数据集时不会把其它的丢掉
    const fromDht = new Set(byDataset.keys())
    const kept = this.registry.datasets.filter(dataset => !fromDht.has(dataset.dataset) && !removed.includes(dataset.dataset))
    this.registry = {
      registry_version: Math.max(this.registry.registry_version, version),
      datasets: [...kept, ...byDataset.values()],
      removed: [...new Set([...this.registry.removed, ...removed])],
      unchanged: false,
      fetched_at: at,
    }
    for (const dataset of removed) this.manifests.delete(dataset)
    await writeJsonAtomic(this.files.registry, this.registry)
    return this.registry
  }

  /**
   * 多母机：同一数据集的清单可能来自不同母机，各自验签、按版本合并，
   * 分片取并集（同一 shard_id 保留版本最高的一份）。
   */
  async manifest(dataset: string, force = false): Promise<ManifestSnapshot> {
    const cached = this.manifests.get(dataset)
    if (!force && cached?.verified && ageOk(cached.fetched_at, BIGDATA_DEFAULTS.manifestTtlMs, this.clock())) return cached
    const records = await this.dht.fetchAll(recordKeyOf('manifest', dataset))
    const at = new Date(this.clock()).toISOString()
    if (!records.length) {
      if (cached) return cached
      // 无记录时返回未验签的占位清单：调用方据 verified=false 跳过，不伪造数据
      return normalizeManifest({}, dataset, '', at)
    }
    const verified: ManifestSnapshot[] = []
    let unverified: ManifestSnapshot | null = null
    for (const record of records) {
      // 逐个信任公机验签：记录里的签名是数据发布者的，与存储节点公钥无关
      const candidates = this.publishers().map(publicKey => normalizeManifest(record.payload, dataset, publicKey, at))
      const good = candidates.find(snapshot => snapshot.verified)
      if (good) verified.push(good)
      else unverified ??= candidates[0] ?? normalizeManifest({}, dataset, '', at)
    }
    // 未通过签名时绝不并入缓存，避免污染路由
    if (!verified.length) {
      const fallback = unverified ?? normalizeManifest({}, dataset, '', at)
      this.manifests.set(dataset, fallback)
      return fallback
    }
    verified.sort((a, b) => b.manifest_version - a.manifest_version)
    // 合并结果必须保持 verified=true：它只由已验签的快照合成
    let merged: ManifestSnapshot = { ...(verified[0] as ManifestSnapshot), verified: true }
    for (const snapshot of verified.slice(1)) merged = { ...mergeManifest(merged, snapshot), verified: true }
    // 本地缓存里的旧分片同样保留（母机增量清单只带变更项）；清单版本取最大值
    const best = cached?.verified
      ? {
        ...mergeManifest(cached, merged),
        manifest_version: Math.max(cached.manifest_version, merged.manifest_version),
        // 合并结果来自已验签的快照：保留验签标记
        verified: true,
      }
      : merged
    this.manifests.set(dataset, best)
    await this.persistManifests()
    return best
  }

  /** owner 线索（清单携带时）：只读辅助，由同步循环决定是否落库。 */
  ownerOf(dataset: string): { node: string; endpoint: string } | null {
    const manifest = this.manifests.get(dataset)
    if (!manifest?.owner_node && !manifest?.owner_endpoint) return null
    return { node: manifest.owner_node, endpoint: manifest.owner_endpoint }
  }

  manifestSnapshot(dataset: string): ManifestSnapshot | null {
    return this.manifests.get(dataset) ?? null
  }

  private async persistManifests(): Promise<void> {
    const datasets: Record<string, ManifestSnapshot> = {}
    for (const [dataset, manifest] of this.manifests) if (manifest.verified) datasets[dataset] = manifest
    await writeJsonAtomic(this.files.manifests, { version: 1, datasets } satisfies ManifestCache)
  }

  /** 过滤值按 Registry 声明的类型转换；未知字段拒绝，杜绝注入面扩大。 */
  coerceFilter(dataset: RegistryDataset, key: string, value: string | number): string | number | null {
    const field = dataset.filter_fields.find(item => item.key === key)
    if (!field) return null
    if (field.value_type === 'number') {
      const parsed = Number(value)
      return Number.isFinite(parsed) ? parsed : null
    }
    const text = String(value).trim()
    return text ? text.slice(0, 200) : null
  }
}
