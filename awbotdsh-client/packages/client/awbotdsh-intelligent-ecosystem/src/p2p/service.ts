/**
 * 本插件的 P2P 公共服务面：节点身份、DHT、签名记录与 IPv6 闸门。
 *
 * 各业务（大数据分片、知识行业包、数字资产）只从这里取用 P2P 能力，
 * 并按自身声明决定是否需要数据母机（Origin）：
 * - `required`：没有母机就返回可行动错误；
 * - `optional`：有母机时获得目录与官方通道，没有时纯 DHT 照常工作；
 * - `none`：从不读取母机目录，也不设发布者白名单。
 * 端口、Bootstrap、磁盘配额等环境配置只读 `ctx.p2pEnv`（由 awbotdsh-api-link 持有）。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/p2p/service
 */
import type { DhtNode } from './dht.ts'
import type { NodeIdentity } from './identity.ts'
import { recordKeyOf, signRecord, type SignedRecord } from './record-store.ts'
import type { Ipv6GateLike } from './ipv6-gate.ts'
import { ipv6GateError } from './ipv6-gate.ts'
import { strOf } from './narrow.ts'

/** 一个业务如何使用 P2P。 */
export interface P2PConsumer {
  /** 业务名，只用于日志与错误文案。 */
  name: string
  /** 对母机的依赖：必需、可选或不使用。 */
  origin: 'required' | 'optional' | 'none'
  /** 是否配置了母机（由业务从自己的设置读取；公共层不猜测）。 */
  originConfigured: () => boolean
}

/** 公共服务的只读节点信息。 */
export interface P2PNodeInfo {
  peerId: string
  publicKey: string
  /** 对外监听是否在线。 */
  listening: boolean
  /** 路由表中的邻居数。 */
  peers: number
}

/** 可做种的资产条目：只描述分片位置与展示元数据，不含文件内容。 */
export interface AssetRecordInput {
  fileSha256: string
  version: number
  size: number
  pieces: number
  pieceSize: number
  endpoint: string
  expiresAt?: number
  /** 展示用文件名；有值时同时发布按名称分词的索引记录，供关键词搜索。 */
  name?: string
  /** 业务附加字段（如 shareId）；原样签名，不做解释。 */
  extra?: Record<string, unknown>
}

/** 名称索引命中的一条网络资产（未下载，只做展示与后续校验下载）。 */
export interface AssetSearchHit {
  fileSha256: string
  name: string
  version: number
  size: number
  endpoint: string
  publisher: string
  expiresAt: number
  /** 命中的分词数，排序用。 */
  matched: number
}

/** 世界目录发布输入：只放公开坐标与展示信息，不放私密内容。 */
export interface WorldRecordInput {
  worldId: string
  name: string
  endpoint: string
  visibility: 'public' | 'unlisted' | 'private'
  tags?: string[]
  ttlMs?: number
  extra?: Record<string, unknown>
}

/** 世界目录读取结果。 */
export interface WorldRecordView {
  worldId: string
  name: string
  endpoint: string
  visibility: 'public' | 'unlisted' | 'private'
  tags: string[]
  publisher: string
  version: number
  expiresAt: number
  updatedAt: number
}

/** 世界搜索命中。 */
export interface WorldSearchHit {
  worldId: string
  name: string
  endpoint: string
  visibility: 'public' | 'unlisted' | 'private'
  publisher: string
  expiresAt: number
  matched: number
}

/** 公共服务对业务暴露的最小面。 */
export interface P2PService {
  /** 节点信息；DHT 尚未启动时为 null。 */
  node(): P2PNodeInfo | null
  /** 确保共享 P2P 网络已开通并处于监听状态（本地算力接单时自动调用）。 */
  ensureNetwork?(): Promise<void>
  /** 校验业务声明的母机依赖；不满足时抛出带指引的错误。 */
  admit(consumer: P2PConsumer): void
  /** 检查 IPv6 闸门；双栈环境下 IPv4 可用即放行。 */
  requireNetwork(ipv4Available?: boolean): Promise<void>
  /** 发布一条自签记录；返回存储到的节点数。 */
  publish(record: SignedRecord): Promise<number>
  /** 按 recordKey 查找记录（验签后返回）。 */
  find(recordKey: string): Promise<SignedRecord[]>
  /** 发布一条资产记录（无母机：不经 Registry，也不查发布者白名单）。 */
  publishAsset(input: AssetRecordInput): Promise<{ recordKey: string; stored: number }>
  /** 按文件哈希查找资产记录（同键多份，各自验签）。 */
  findAssets(
    fileSha256: string,
    version?: number,
  ): Promise<Array<AssetRecordInput & { publisher: string; expiresAt: number; manifest?: unknown; piecePath?: string }>>
  /** 按关键词搜索 DHT 上的名称索引；返回按命中数排序的去重命中。 */
  searchAssets(keyword: string, limit?: number): Promise<AssetSearchHit[]>
  /** 发布世界目录记录与名称索引（自签，无母机）。 */
  publishWorld(input: WorldRecordInput): Promise<{ recordKey: string; stored: number; version: number }>
  /** 按世界 ID 取最新有效记录。 */
  findWorld(worldId: string): Promise<WorldRecordView | null>
  /** 按名称关键词搜索世界目录。 */
  searchWorlds(keyword: string, limit?: number): Promise<WorldSearchHit[]>
  /** 发布一个知识包记录（自签，无母机）；同 ID 新内容即更高版本。 */
  publishKnowledgePack(pack: KnowledgePackInput): Promise<{ packId: string; version: number; stored: number }>
  /** 按知识包 ID 取最新版本的有效知识包；不存在或已过期返回 null。 */
  findKnowledgePack(packId: string): Promise<KnowledgePackInput | null>
  /** 列出 DHT 上全部有效知识包（按标题分词索引去重）。 */
  listKnowledgePacks(limit?: number): Promise<KnowledgePackSummary[]>
}

/** 知识包：条目正文随记录发布，接收方直接导入本地知识库。 */
export interface KnowledgePackInput {
  packId: string
  title: string
  description?: string
  industry?: string
  visibility?: 'PUBLIC' | 'ORG'
  tags?: string[]
  entries: Array<{ id: string; title: string; body: string; type?: string; project?: string; tags?: string[] }>
}

/** 目录里展示的知识包摘要（不含条目正文）。 */
export interface KnowledgePackSummary {
  packId: string
  title: string
  description: string
  industry: string
  visibility: string
  entryCount: number
  version: number
  publisher: string
  updatedAt: number
}

/** 知识包记录的有效期：30 天，与节点在线期间做种一致。 */
const KNOWLEDGE_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** 单个知识包的正文上限，避免超过 DHT 单记录容量。 */
const KNOWLEDGE_PACK_MAX_BYTES = 240 * 1024

/**
 * 公共服务持有的内部依赖。
 * `dht` 与 `identity` 来自大数据层同一张网；大数据未能启动时两者为 null，
 * 公共層据此降级为「P2P 尚未启动」，而不是另建一套身份。
 */
export interface P2PDeps {
  dht: DhtNode | null
  identity: NodeIdentity | null
  ipv6Gate: () => Promise<Ipv6GateLike | null>
  ipv4Available: () => Promise<boolean>
  logger: { warn(message: string): void }
  /** 确保底层 P2P 网络开启；由大数据服务实现。 */
  ensureNetwork?: () => Promise<void>
}

/** 母机缺失时的统一错误文案。 */
function originMissing(consumer: P2PConsumer): Error {
  return new Error(`「${consumer.name}」需要数据母机（Origin）：请在「环境监测 → P2P」配置母机地址后重试`)
}

/** 资产记录的默认有效期：一天，与旧小世界一致。 */
const ASSET_TTL_MS = 24 * 60 * 60 * 1000
/** 世界目录默认有效期：15 分钟；在线节点持续续期，离线后自然消失。 */
const WORLD_TTL_MS = 15 * 60 * 1000
const WORLD_TTL_MIN_MS = 60 * 1000
const WORLD_TTL_MAX_MS = 24 * 60 * 60 * 1000

function worldKey(worldId: string): string {
  return recordKeyOf('world', worldId)
}

function worldNameKey(token: string): string {
  return recordKeyOf('world-name', token)
}

function visibilityOf(value: unknown): 'public' | 'unlisted' | 'private' | null {
  return value === 'public' || value === 'unlisted' || value === 'private' ? value : null
}

function endpointOfService(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (!raw || raw.length > 500) return ''
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    if (url.username || url.password) return ''
    return url.toString().replace(/\/+$/, '')
  } catch {
    return ''
  }
}

function worldViewOf(record: SignedRecord): WorldRecordView | null {
  if (record.kind !== 'world') return null
  const payload = record.payload
  const worldId = strOf(payload.worldId)
  const endpoint = endpointOfService(payload.endpoint)
  const visibility = visibilityOf(payload.visibility)
  if (!worldId || !endpoint || !visibility) return null
  return {
    worldId,
    name: strOf(payload.name).slice(0, 120) || worldId,
    endpoint,
    visibility,
    tags: Array.isArray(payload.tags) ? payload.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 12) : [],
    publisher: record.publisher,
    version: record.version,
    expiresAt: record.expiresAt,
    updatedAt: Number(payload.updatedAt) || record.expiresAt,
  }
}

/** 资产记录的 recordKey：同一文件哈希聚合，版本放在 payload 里。 */
function assetKey(fileSha256: string): string {
  return `asset:${fileSha256.toLowerCase()}`
}

/** 资产记录里的文件哈希必须是 64 位十六进制。 */
function assetSha(value: unknown): string {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return /^[0-9a-f]{64}$/.test(normalized) ? normalized : ''
}

/** 单条名称最多贡献的分词数，防止长文件名刷爆 DHT。 */
const NAME_TOKEN_LIMIT = 16

/**
 * 把名称切成可检索的分词：拉丁字母与数字按分隔符切；CJK 段取整段并补二元组合，
 * 让「产品手册」能被「手册」命中。发布与查询共用同一算法，口径天然一致。
 */
export function nameTokens(raw: unknown): string[] {
  const name = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (!name) return []
  const out = new Set<string>()
  for (const segment of name.split(/[^a-z0-9\u4e00-\u9fff]+/)) {
    if (!segment) continue
    out.add(segment.slice(0, 40))
    const cjk = segment.match(/[\u4e00-\u9fff]+/g) ?? []
    for (const run of cjk) {
      if (run.length > 1) for (let i = 0; i + 1 < run.length && out.size < NAME_TOKEN_LIMIT; i += 1) out.add(run.slice(i, i + 2))
    }
  }
  return [...out].slice(0, NAME_TOKEN_LIMIT)
}

/** 名称索引记录的键：kind `asset-name`、dataset 为分词，走与主记录同一键规则。 */
function assetNameKey(token: string): string {
  return recordKeyOf('asset-name', token)
}

/** 知识包主记录的键与检索索引的键。 */
function knowledgeKey(packId: string): string {
  return recordKeyOf('knowledge', packId)
}
function knowledgeNameKey(token: string): string {
  return recordKeyOf('knowledge-name', token)
}

/** 建出公共服务；`dht` 为 null 表示本机 P2P 尚未启动，读取接口据此降级。 */
export function createP2PService(deps: P2PDeps): P2PService {
  return {
    node: () => deps.dht === null || deps.identity === null
      ? null
      : { peerId: deps.identity.peerId, publicKey: deps.identity.publicKeyBase64, listening: true, peers: deps.dht.routing.size() },
    ensureNetwork: async () => {
      if (deps.ensureNetwork) await deps.ensureNetwork()
    },
    admit: (consumer) => {
      if (consumer.origin === 'required' && !consumer.originConfigured()) throw originMissing(consumer)
      if (consumer.origin === 'none' && consumer.originConfigured()) {
        deps.logger.warn(`「${consumer.name}」不使用母机，已忽略配置的母机地址`)
      }
    },
    requireNetwork: async (ipv4Available = false) => {
      const gate = await deps.ipv6Gate()
      const ipv4 = ipv4Available || await deps.ipv4Available()
      const error = ipv6GateError(gate, ipv4)
      if (error) throw error
    },
    publish: async (record) => {
      if (deps.dht === null) throw new Error('P2P 尚未启动：请稍后重试')
      return await deps.dht.store(record)
    },
    find: async (recordKey) => {
      if (deps.dht === null) return []
      return await deps.dht.fetchAll(recordKey)
    },
    publishAsset: async (input) => {
      const fileSha256 = assetSha(input.fileSha256)
      if (!fileSha256) throw new Error('资产记录缺少有效的文件哈希')
      if (deps.dht === null || deps.identity === null) throw new Error('P2P 尚未启动：请稍后重试')
      const dht = deps.dht
      const identity = deps.identity
      const now = Date.now()
      const name = typeof input.name === 'string' ? input.name.trim().slice(0, 200) : ''
      const payload = {
        fileSha256,
        version: Math.max(1, Math.floor(input.version)),
        size: Math.max(0, Math.floor(input.size)),
        pieces: Math.max(0, Math.floor(input.pieces)),
        pieceSize: Math.max(0, Math.floor(input.pieceSize)),
        endpoint: input.endpoint,
        expiresAt: Math.min(input.expiresAt ?? now + ASSET_TTL_MS, now + ASSET_TTL_MS),
        updatedAt: now,
        ...(name ? { name } : {}),
        ...(input.extra ?? {}),
      }
      const record = signRecord(identity, {
        recordKey: assetKey(fileSha256),
        kind: 'asset',
        dataset: fileSha256,
        version: payload.version,
        payload,
        expiresAt: payload.expiresAt,
      })
      const stored = await dht.store(record)
      // 名称索引与主记录同签名同有效期；单条索引失败不影响主记录已生效的事实。
      const tokens = name ? nameTokens(name) : []
      if (tokens.length) {
        const indexPayload = { fileSha256, version: payload.version, size: payload.size, endpoint: payload.endpoint, name, updatedAt: now }
        const failures: string[] = []
        await Promise.all(tokens.map(async (token) => {
          const index = signRecord(identity, {
            recordKey: assetNameKey(token),
            kind: 'asset-name',
            dataset: token,
            version: payload.version,
            payload: indexPayload,
            expiresAt: payload.expiresAt,
          })
          await dht.store(index).catch((error: unknown) => { failures.push(`${token}:${error instanceof Error ? error.message : String(error)}`) })
        }))
        if (failures.length) deps.logger.warn(`资产名称索引部分发布失败：${failures.slice(0, 3).join(', ')}`)
      }
      return { recordKey: record.recordKey, stored }
    },
    findAssets: async (fileSha256, version) => {
      const fileSha = assetSha(fileSha256)
      if (!fileSha || deps.dht === null) return []
      const wanted = version !== undefined && Number.isInteger(version) && version > 0 ? version : null
      const records = await deps.dht.fetchAll(assetKey(fileSha))
      const now = Date.now()
      const found = new Map<string, AssetRecordInput & { publisher: string; expiresAt: number; manifest?: unknown; piecePath?: string }>()
      for (const record of records) {
        if (record.kind !== 'asset' || record.expiresAt <= now) continue
        const payload = record.payload
        if (assetSha(payload.fileSha256) !== fileSha) continue
        if (wanted !== null && Number(payload.version) !== wanted) continue
        const current = found.get(record.publisher)
        if (current && current.version >= Number(payload.version)) continue
        found.set(record.publisher, {
          fileSha256: fileSha,
          version: Number(payload.version) || 1,
          size: Number(payload.size) || 0,
          pieces: Number(payload.pieces) || 0,
          pieceSize: Number(payload.pieceSize) || 0,
          endpoint: typeof payload.endpoint === 'string' ? payload.endpoint : '',
          ...(typeof payload.name === 'string' && payload.name ? { name: payload.name } : {}),
          ...(payload.manifest && typeof payload.manifest === 'object' ? { manifest: payload.manifest } : {}),
          ...(typeof payload.piecePath === 'string' && payload.piecePath ? { piecePath: payload.piecePath } : {}),
          expiresAt: record.expiresAt,
          publisher: record.publisher,
        })
      }
      return [...found.values()]
    },
    searchAssets: async (keyword, limit = 50) => {
      if (deps.dht === null) return []
      const query = nameTokens(keyword)
      if (!query.length) return []
      const dht = deps.dht
      const now = Date.now()
      const wanted = Math.max(1, Math.min(200, Math.floor(limit)))
      const hits = new Map<string, AssetSearchHit>()
      const freshness = new Map<string, number>()
      const matched = new Map<string, number>()
      await Promise.all(query.map(async (token) => {
        const records = await dht.fetchAll(assetNameKey(token)).catch((): [] => [])
        const seen = new Set<string>()
        for (const record of records) {
          if (record.kind !== 'asset-name' || record.expiresAt <= now) continue
          const payload = record.payload
          const fileSha = assetSha(payload.fileSha256)
          if (!fileSha || typeof payload.name !== 'string' || !payload.name) continue
          const id = `${fileSha}:${Math.max(1, Math.floor(Number(payload.version) || 1))}`
          if (!seen.has(id)) {
            seen.add(id)
            matched.set(id, (matched.get(id) ?? 0) + 1)
          }
          const updatedAt = Number(payload.updatedAt) || 0
          if (hits.has(id) && (freshness.get(id) ?? 0) >= updatedAt) continue
          freshness.set(id, updatedAt)
          hits.set(id, {
            fileSha256: fileSha,
            name: payload.name.slice(0, 200),
            version: Math.max(1, Math.floor(Number(payload.version) || 1)),
            size: Math.max(0, Math.floor(Number(payload.size) || 0)),
            endpoint: typeof payload.endpoint === 'string' ? payload.endpoint : '',
            publisher: record.publisher,
            expiresAt: record.expiresAt,
            matched: 0,
          })
        }
      }))
      for (const [id, hit] of hits) hit.matched = matched.get(id) ?? 1
      return [...hits.values()].sort((a, b) => b.matched - a.matched || a.name.localeCompare(b.name)).slice(0, wanted)
    },
    publishWorld: async (input) => {
      if (deps.dht === null || deps.identity === null) throw new Error('P2P 尚未启动：请稍后重试')
      const worldId = typeof input.worldId === 'string' ? input.worldId.trim().slice(0, 80) : ''
      const name = typeof input.name === 'string' ? input.name.trim().slice(0, 120) : ''
      const endpoint = endpointOfService(input.endpoint)
      const visibility = visibilityOf(input.visibility)
      if (!worldId || !name || !endpoint || !visibility) throw new Error('世界目录字段不完整：worldId / name / endpoint / visibility')
      const tags = Array.isArray(input.tags) ? input.tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0).map(tag => tag.trim().slice(0, 32)).slice(0, 12) : []
      const ttl = Math.min(WORLD_TTL_MAX_MS, Math.max(WORLD_TTL_MIN_MS, Math.floor(input.ttlMs ?? WORLD_TTL_MS)))
      const now = Date.now()
      const dht = deps.dht
      const identity = deps.identity
      const existing = await dht.fetchAll(worldKey(worldId))
      const version = existing.reduce((max, record) => Math.max(max, record.version), 0) + 1
      const payload = { worldId, name, endpoint, visibility, tags, updatedAt: now, ...(input.extra ?? {}) }
      const record = signRecord(identity, {
        recordKey: worldKey(worldId),
        kind: 'world',
        dataset: worldId,
        version,
        payload,
        expiresAt: now + ttl,
      })
      const stored = await dht.store(record)
      const tokens = nameTokens(name)
      const indexPayload = { worldId, name, endpoint, visibility, updatedAt: now }
      const failures: string[] = []
      await Promise.all(tokens.map(async (token) => {
        await dht.store(signRecord(identity, {
          recordKey: worldNameKey(token),
          kind: 'world-name',
          dataset: token,
          version,
          payload: { ...indexPayload, token },
          expiresAt: now + ttl,
        })).catch((error: unknown) => { failures.push(`${token}:${error instanceof Error ? error.message : String(error)}`) })
      }))
      if (failures.length) deps.logger.warn(`世界名称索引部分发布失败：${failures.slice(0, 3).join(', ')}`)
      return { recordKey: record.recordKey, stored, version }
    },
    findWorld: async (worldId) => {
      const id = typeof worldId === 'string' ? worldId.trim().slice(0, 80) : ''
      if (!id || deps.dht === null) return null
      const records = await deps.dht.fetchAll(worldKey(id))
      const now = Date.now()
      const latest = records
        .filter(record => record.kind === 'world' && record.expiresAt > now)
        .sort((a, b) => b.version - a.version)[0]
      return latest ? worldViewOf(latest) : null
    },
    searchWorlds: async (keyword, limit = 50) => {
      if (deps.dht === null) return []
      const query = nameTokens(keyword)
      if (!query.length) return []
      const dht = deps.dht
      const wanted = Math.max(1, Math.min(100, Math.floor(limit)))
      const hits = new Map<string, WorldSearchHit>()
      const matched = new Map<string, number>()
      const freshness = new Map<string, number>()
      await Promise.all(query.map(async (token) => {
        const records = await dht.fetchAll(worldNameKey(token)).catch((): [] => [])
        for (const record of records) {
          if (record.kind !== 'world-name' || record.expiresAt <= Date.now()) continue
          const payload = record.payload
          const worldId = strOf(payload.worldId)
          const name = strOf(payload.name)
          const endpoint = endpointOfService(payload.endpoint)
          const visibility = visibilityOf(payload.visibility)
          if (!worldId || !name || !endpoint || !visibility) continue
          matched.set(worldId, (matched.get(worldId) ?? 0) + 1)
          const updatedAt = Number(payload.updatedAt) || 0
          if (hits.has(worldId) && (freshness.get(worldId) ?? 0) >= updatedAt) continue
          freshness.set(worldId, updatedAt)
          hits.set(worldId, {
            worldId,
            name: name.slice(0, 120),
            endpoint,
            visibility,
            publisher: record.publisher,
            expiresAt: record.expiresAt,
            matched: 0,
          })
        }
      }))
      for (const [worldId, hit] of hits) hit.matched = matched.get(worldId) ?? 1
      return [...hits.values()]
        .sort((a, b) => b.matched - a.matched || a.name.localeCompare(b.name))
        .slice(0, wanted)
    },
    publishKnowledgePack: async (pack) => {
      if (deps.dht === null || deps.identity === null) throw new Error('P2P 尚未启动：请稍后重试')
      // 闭包内不保留 `deps` 的空值收窄，先取出已校验的节点与身份。
      const dht = deps.dht
      const identity = deps.identity
      const packId = pack.packId.trim()
      if (!packId) throw new Error('知识包 ID 无效')
      if (!pack.entries.length) throw new Error('知识包没有条目')
      const payload = {
        packId,
        title: pack.title.trim().slice(0, 120),
        description: (pack.description ?? '').slice(0, 500),
        industry: (pack.industry ?? '').slice(0, 60),
        visibility: pack.visibility === 'ORG' ? 'ORG' : 'PUBLIC',
        tags: (pack.tags ?? []).slice(0, 12),
        entries: pack.entries.slice(0, 500).map(entry => ({
          id: entry.id, title: entry.title.slice(0, 200), body: entry.body,
          type: entry.type ?? 'note', project: entry.project ?? '', tags: (entry.tags ?? []).slice(0, 12),
        })),
        updatedAt: Date.now(),
      }
      if (JSON.stringify(payload).length > KNOWLEDGE_PACK_MAX_BYTES) throw new Error('知识包过大：请减少条目后再分享')
      const now = Date.now()
      const expiresAt = now + KNOWLEDGE_TTL_MS
      const existing = await dht.fetchAll(knowledgeKey(packId))
      const version = existing.reduce((max, record) => Math.max(max, record.version), 0) + 1
      const record = signRecord(identity, {
        recordKey: knowledgeKey(packId), kind: 'knowledge', dataset: packId, version, payload, expiresAt,
      })
      const stored = await dht.store(record)
      // 标题分词索引：让目录能按关键词发现知识包；索引失败不影响主记录已发布的事实。
      const tokens = pack.title ? nameTokens(pack.title) : []
      const indexPayload = {
        packId,
        title: payload.title,
        industry: payload.industry,
        visibility: payload.visibility,
        entryCount: payload.entries.length,
        updatedAt: payload.updatedAt,
      }
      await Promise.all(tokens.map(async (token) => {
        await dht.store(signRecord(identity, {
          recordKey: knowledgeNameKey(token), kind: 'knowledge-name', dataset: token, version, payload: indexPayload, expiresAt,
        })).catch(() => undefined)
      }))
      return { packId, version, stored }
    },
    findKnowledgePack: async (packId) => {
      if (deps.dht === null) return null
      const records = await deps.dht.fetchAll(knowledgeKey(packId.trim()))
      const now = Date.now()
      const latest = records.filter(record => record.kind === 'knowledge' && record.expiresAt > now)
        .sort((a, b) => b.version - a.version)[0]
      if (!latest) return null
      const payload = latest.payload
      return {
        packId: strOf(payload.packId) || packId,
        title: strOf(payload.title),
        description: strOf(payload.description),
        industry: strOf(payload.industry),
        visibility: payload.visibility === 'ORG' ? 'ORG' : 'PUBLIC',
        tags: Array.isArray(payload.tags) ? payload.tags.map(strOf) : [],
        entries: Array.isArray(payload.entries) ? payload.entries.map((entry) => {
          const row = entry as Record<string, unknown>
          return {
            id: strOf(row.id), title: strOf(row.title), body: strOf(row.body), type: strOf(row.type) || 'note',
            project: strOf(row.project), tags: Array.isArray(row.tags) ? row.tags.map(strOf) : [],
          }
        }) : [],
      }
    },
    listKnowledgePacks: async (limit = 100) => {
      if (deps.dht === null) return []
      // 以索引记录为入口：遍历本地记录表里已缓存的 knowledge-name 键不可行，
      // 因此直接扫描 DHT 路由中已同步的索引分词，再回查主记录去重。
      const seen = new Map<string, KnowledgePackSummary>()
      const tokens = new Set<string>()
      for (const record of deps.dht.records.list('knowledge-name')) {
        if (record.expiresAt > Date.now()) tokens.add(record.dataset)
      }
      const now = Date.now()
      for (const token of [...tokens].slice(0, 200)) {
        const indexes = await deps.dht.fetchAll(knowledgeNameKey(token)).catch((): [] => [])
        for (const index of indexes) {
          if (index.kind !== 'knowledge-name' || index.expiresAt <= now) continue
          const packId = strOf(index.payload.packId)
          if (!packId) continue
          const current = seen.get(packId)
          const updatedAt = Number(index.payload.updatedAt) || 0
          if (current && current.version >= index.version) continue
          seen.set(packId, {
            packId,
            title: strOf(index.payload.title),
            description: '',
            industry: strOf(index.payload.industry),
            visibility: strOf(index.payload.visibility) || 'PUBLIC',
            entryCount: Number(index.payload.entryCount) || 0,
            version: index.version,
            publisher: index.publisher,
            updatedAt,
          })
        }
      }
      return [...seen.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, Math.max(1, limit))
    },
  }
}
