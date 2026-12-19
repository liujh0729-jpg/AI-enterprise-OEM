import { createHash } from 'node:crypto'
import { canonicalJson, verifyEd25519 } from './crypto.ts'
import { isPeerId, peerIdOf, type NodeIdentity } from './identity.ts'
import { RecordStore, verifyRecord, type SignedRecord } from './record-store.ts'
import { RoutingTable, bucketIndex, type RoutingNode } from './routing.ts'
import { endpointAllowed } from './endpoint.ts'

const ALPHA = 3
const LOOKUP_ROUNDS = 8
const DEFAULT_TTL_MS = 10 * 60_000
/** 网络写入配额：全表与单发布者上限；超出后拒绝新记录，已有记录仍可读。 */
const MAX_STORED_RECORDS = 10_000
const MAX_RECORDS_PER_PUBLISHER = 500

/** DHT 线上的最小 RPC 契约：所有节点（插件、母机、Bootstrap 种子）都实现这几个入口。 */
export interface DhtWire {
  ping(from: NodeInfo): Promise<{ ok: boolean }>
  findNode(from: NodeInfo, target: string): Promise<RoutingNode[]>
  findValue(from: NodeInfo, key: string): Promise<{ record: SignedRecord | null; nodes: RoutingNode[] }>
  store(from: NodeInfo, record: SignedRecord): Promise<{ stored: boolean }>
}

/** 节点自我介绍：id + 对外地址 + 公钥；对端据此验签并回填路由表。 */
export interface NodeInfo {
  peerId: string
  endpoint: string
  publicKey: string
}

export interface DhtOptions {
  identity: NodeIdentity
  /** 对外可达的地址（http://host:port）；空串表示仅出站。 */
  endpoint: () => string
  /** 发送 RPC 到某个节点的 HTTP 客户端。 */
  rpc: (endpoint: string, method: string, body: unknown) => Promise<unknown>
  /** 初始种子节点地址（Bootstrap）；可为空，此时靠局域网发现。 */
  bootstrap: string[]
  clock?: () => number
}

export function nodeInfoOf(id: string, endpoint: string, publicKey: string): NodeInfo {
  return { peerId: id, endpoint, publicKey }
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** 远端应答是无类型报文：标量转文本，对象等无字符串语义的值按空串处理，避免 [object Object]。 */
function strOf(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/** FIND_NODE / 本机信息应答的节点列表。 */
interface LookupResult {
  nodes: RoutingNode[]
  record: SignedRecord | null
  records: SignedRecord[]
}

/** FIND_VALUE 应答：一份代表记录 + 同键全部记录 + 可选签名信封 + 距离更近的节点。 */
interface FindValueAnswer {
  record: SignedRecord | null
  records: SignedRecord[]
  signed?: Record<string, unknown>
  nodes: RoutingNode[]
}

function nodeFromWire(value: unknown): RoutingNode | null {
  const row = recordOf(value)
  const id = typeof row.id === 'string' ? row.id : ''
  const endpoint = typeof row.endpoint === 'string' ? row.endpoint.replace(/\/+$/, '') : ''
  // 对端自报的地址不可信：只允许公网/局域网 http(s)，拒绝链路本地与组播等 SSRF 目标。
  if (!isPeerId(id) || !endpointAllowed(endpoint)) return null
  return { id, endpoint, publicKey: typeof row.publicKey === 'string' ? row.publicKey : '', lastSeen: Date.now(), reachable: true }
}

/**
 * Kademlia DHT 节点：去中心化发现与记录存储。
 * - 路由表按异或距离分桶；查找是 α 并行、逐轮逼近最近节点。
 * - 记录以节点签名信封流转，未验签一律不入表；同一键可存多个发布者的记录。
 * - 无中心服务器：任意已知节点都可作 Bootstrap，也可以完全靠局域网发现。
 */
export class DhtNode {
  readonly routing: RoutingTable
  readonly records = new RecordStore()
  readonly identity: NodeIdentity
  private readonly options: DhtOptions
  private readonly clock: () => number

  constructor(options: DhtOptions) {
    this.options = options
    this.identity = options.identity
    this.clock = options.clock ?? Date.now
    this.routing = new RoutingTable(this.identity.peerId, this.clock)
  }

  get selfId(): string {
    return this.identity.peerId
  }

  /** 出站 RPC 唯一出口：任何地址在使用前再过一次白名单，防止路由表里的脏数据被访问。 */
  private rpc(endpoint: string, action: string, body: Record<string, unknown>): Promise<unknown> {
    if (!endpointAllowed(endpoint)) return Promise.reject(new Error(`拒绝访问不合规的节点地址：${endpoint}`))
    return this.options.rpc(endpoint, action, body)
  }

  info(): NodeInfo {
    return nodeInfoOf(this.identity.peerId, this.options.endpoint(), this.identity.publicKeyBase64)
  }

  /** 读取公开的 peer 目录：列表是线索不是信任，每个条目都必须分别验 id/地址/公钥。 */
  private seedEndpoints(): string[] {
    return this.options.bootstrap.map(value => value.trim().replace(/\/+$/, '')).filter(value => endpointAllowed(value))
  }

  /** 启动/周期刷新：向种子（及其返回的邻居）做一次 FIND_NODE，逐步填满路由表。 */
  async bootstrap(): Promise<number> {
    const seeds = this.seedEndpoints()
    if (!seeds.length) return 0
    let added = 0
    for (const endpoint of seeds) {
      try {
        const info = recordOf(await this.rpc(endpoint, 'info', {}))
        const node = nodeFromWire({ id: info.peerId, endpoint: info.endpoint || endpoint, publicKey: info.publicKey })
        if (!node) continue
        if (this.routing.touch(node)) added += 1
        const neighbors = await this.findNode(node, this.selfId)
        for (const neighbor of neighbors) if (this.routing.touch(neighbor)) added += 1
      } catch (error) {
        // 单个种子不可达不影响其它种子；下一轮再试
        void error
      }
    }
    return added
  }

  /* ------------------------------------------------------------- 本机入口 */

  /** 对端自报身份后回填路由表；自己发出的报文不回写，避免把本机算进邻居。 */
  private learnPeer(from: NodeInfo): void {
    if (from.peerId === this.selfId || !endpointAllowed(from.endpoint)) return
    this.routing.touch({ id: from.peerId, endpoint: from.endpoint, publicKey: from.publicKey, reachable: true })
  }

  handleInfo(): Promise<NodeInfo> {
    return Promise.resolve(this.info())
  }

  handlePing(from: NodeInfo): Promise<{ ok: boolean }> {
    this.learnPeer(from)
    return Promise.resolve({ ok: true })
  }

  handleFindNode(from: NodeInfo, target: string): Promise<RoutingNode[]> {
    this.learnPeer(from)
    const wanted = isPeerId(target) ? target : ''
    if (!wanted) return Promise.resolve([])
    return Promise.resolve(this.routing.closest(wanted, 20).map(node => ({ ...node, reachable: true })))
  }

  /**
   * 查找记录：同一 DHT 键下可能有多份（多个母机各存各的），全部返回；
   * 应答带存储节点的签名信封时先本地验签，中转篡改会被当场识破。
   */
  handleFindValue(from: NodeInfo, key: string): Promise<FindValueAnswer> {
    this.learnPeer(from)
    const matches = this.records.list().filter(item => hashOfRecordKey(item.recordKey) === key)
    if (matches.length) {
      const record = matches[0] as SignedRecord
      return Promise.resolve({ record, records: matches, signed: this.signedAnswer(key, record), nodes: [] })
    }
    return Promise.resolve({ record: null, records: [], nodes: this.routing.closest(key, 20) })
  }

  /** 存储节点对应答的签名：覆盖 {method,key,recordHash,version,at}。 */
  private signedAnswer(key: string, record: SignedRecord): Record<string, unknown> {
    const body = {
      method: 'find_value',
      key,
      recordHash: createHash('sha256').update(canonicalJson(record)).digest('hex'),
      version: record.version,
      at: Math.floor(Date.now() / 1000),
    }
    return {
      ...body,
      peerId: this.identity.peerId,
      publicKey: this.identity.publicKeyBase64,
      signature: this.identity.sign(canonicalJson(body)),
    }
  }

  handleStore(from: NodeInfo, record: SignedRecord): Promise<{ stored: boolean }> {
    this.learnPeer(from)
    // 网络写入配额：单发布者与全表都要有上限，避免匿名节点把内存表撑爆。
    if (this.records.size() >= MAX_STORED_RECORDS || this.records.countPublisher(record.publisher) >= MAX_RECORDS_PER_PUBLISHER) {
      return Promise.resolve({ stored: false })
    }
    // 公钥随记录携带：只能验记录自身完整性，且 publisher 必须是公钥的哈希
    const publicKey = record.publicKey ?? ''
    if (!publicKey || peerIdOf(Buffer.from(publicKey, 'base64')) !== record.publisher) return Promise.resolve({ stored: false })
    const verify = (message: string, signature: string): boolean => this.identity.verify(message, signature, publicKey)
    if (!verifyRecord(record, verify, publicKey)) return Promise.resolve({ stored: false })
    // 同键同版本来自同一发布者：已存在即视为存储成功（副本幂等）
    const existing = this.records.get(record.recordKey, record.publisher)
    return Promise.resolve({ stored: existing ? existing.version >= record.version : this.records.put(record) })
  }

  /* --------------------------------------------------------------- RPC */

  private async findNode(node: RoutingNode, target: string): Promise<RoutingNode[]> {
    try {
      const raw = await this.rpc(node.endpoint, 'find_node', { from: this.info(), target })
      const list = Array.isArray(recordOf(raw).nodes) ? recordOf(raw).nodes as unknown[] : []
      this.routing.touch({ ...node, reachable: true })
      return list.map(nodeFromWire).filter((item): item is RoutingNode => item !== null)
    } catch (error) {
      void error
      this.routing.markUnreachable(node.id)
      return []
    }
  }

  /** 迭代查找：每轮向最近的 α 个未查询节点发 RPC，直到候选集不再变近。 */
  async lookup(target: string, wantRecord = false): Promise<LookupResult> {
    if (!isPeerId(target)) return { nodes: [], record: null, records: [] }
    const shortlist = new Map<string, RoutingNode>()
    for (const node of this.routing.closest(target, 20)) shortlist.set(node.id, node)
    const queried = new Set<string>()
    const found = new Map<string, SignedRecord>()
    for (let round = 0; round < LOOKUP_ROUNDS; round += 1) {
      const candidates = [...shortlist.values()]
        .filter(node => !queried.has(node.id))
        .sort((a, b) => (a.id === target ? -1 : b.id === target ? 1 : 0))
        .slice(0, ALPHA)
      if (!candidates.length) break
      for (const node of candidates) queried.add(node.id)
      const results = await Promise.all(candidates.map(async (node) => {
        try {
          if (wantRecord) {
            const raw = recordOf(await this.rpc(node.endpoint, 'find_value', { from: this.info(), key: target }))
            this.routing.touch({ ...node, reachable: true })
            const nodes = Array.isArray(raw.nodes) ? raw.nodes.map(nodeFromWire).filter((item): item is RoutingNode => item !== null) : []
            const records = Array.isArray(raw.records) ? (raw.records as SignedRecord[]) : raw.record ? [raw.record as SignedRecord] : []
            // 有签名信封时只保留与信封一致的记录
            const valid = raw.signed ? records.filter(item => verifyAnswerSignature(raw.signed, item)) : records
            return { nodes, records: valid }
          }
          return { nodes: await this.findNode(node, target), records: [] as SignedRecord[] }
        } catch (error) {
          void error
          this.routing.markUnreachable(node.id)
          return { nodes: [] as RoutingNode[], records: [] as SignedRecord[] }
        }
      }))
      for (const result of results) {
        // 网络应答先于本地缓存：同发布者同版本时保留网络上的最新内容
        for (const record of result.records) found.set(record.publisher, record)
        for (const node of result.nodes) if (!shortlist.has(node.id) && node.id !== this.selfId) shortlist.set(node.id, node)
      }
      if (found.size) break
    }
    const records = [...found.values()]
    return { nodes: this.routing.closest(target, 20), record: records[0] ?? null, records }
  }

  /** 存储记录到距键最近的 K 个节点（含自己）。 */
  async store(record: SignedRecord): Promise<number> {
    // 转发别人的记录时同版本也要覆盖：本地缓存可能持有同版本的旧内容
    this.records.put(record, true)
    const key = hashOfRecordKey(record.recordKey)
    // 不含记录地查找路由节点：wantRecord=true 会在拿到记录后提前结束，漏掉真正的存储节点
    const { nodes } = await this.lookup(key)
    // 本机就是离键最近的节点之一：保留本地副本，保证发布者离线时仍可应答
    let stored = this.records.get(record.recordKey, record.publisher) ? 1 : 0
    await Promise.all(nodes.slice(0, 8).map(async (node) => {
      try {
        const raw = recordOf(await this.rpc(node.endpoint, 'store', { from: this.info(), record }))
        if (raw.stored === true) stored += 1
        this.routing.touch({ ...node, reachable: true })
      } catch (error) {
        void error
        this.routing.markUnreachable(node.id)
      }
    }))
    return stored
  }

  /** 按 recordKey 取记录（多母机：同一键下每个存储节点一份）。 */
  async fetch(recordKey: string): Promise<SignedRecord | null> {
    const found = await this.fetchAll(recordKey)
    return found[0] ?? null
  }

  /**
   * 同一键的多份记录。这里只验证记录自身完整性（公钥可验签、publisher = sha256(公钥)）；
   * 数据正文的发布者签名由上层（注册表缓存）用信任公钥复核。
   */
  async fetchAll(recordKey: string): Promise<SignedRecord[]> {
    const out = new Map<string, SignedRecord>()
    const accept = (record: SignedRecord, fromNetwork = false): void => {
      const publicKey = record.publicKey ?? ''
      const verify = (message: string, signature: string): boolean => this.identity.verify(message, signature, publicKey)
      if (!publicKey || !verifyRecord(record, verify, publicKey)) return
      // 网络来的记录同版本也覆盖本地缓存，避免发布者内容更新后客户端永远停留在旧版本
      this.records.put(record, fromNetwork)
      out.set(record.publisher, record)
    }
    for (const local of this.records.all(recordKey)) accept(local)
    const { records } = await this.lookup(hashOfRecordKey(recordKey), true)
    for (const record of records) accept(record, true)
    return [...out.values()]
  }

  /** 外部节点发来的“加入”提示：把 from 回填进路由表。 */
  touchFrom(from: NodeInfo): void {
    if (from.peerId === this.selfId || !isPeerId(from.peerId)) return
    this.routing.touch({ id: from.peerId, endpoint: from.endpoint, publicKey: from.publicKey, reachable: true })
  }

  /** 局域网发现得到的节点（已验签宣告）：直接加入路由表，无需种子。 */
  addDiscovered(peer: { id: string; endpoint: string; publicKey: string }): boolean {
    if (!endpointAllowed(peer.endpoint)) return false
    return this.routing.touch({ ...peer, reachable: true })
  }

  /** 桶满时先探活最久未见者，失败再淘汰，符合 Kademlia 的 LRU 语义。 */
  async touchOrEvict(from: NodeInfo): Promise<void> {
    if (from.peerId === this.selfId || !isPeerId(from.peerId) || !endpointAllowed(from.endpoint)) return
    if (this.routing.touch({ id: from.peerId, endpoint: from.endpoint, publicKey: from.publicKey, reachable: true })) return
    const index = bucketIndex(this.selfId, from.peerId)
    const oldest = this.routing.bucket(index)[0]
    if (oldest && endpointAllowed(oldest.endpoint)) {
      try {
        await this.rpc(oldest.endpoint, 'ping', { from: this.info() })
      } catch (error) {
        void error
        this.routing.markUnreachable(oldest.id)
      }
    }
    this.routing.evictStale(index)
    this.routing.touch({ id: from.peerId, endpoint: from.endpoint, publicKey: from.publicKey, reachable: true })
  }

  prune(ttlMs = DEFAULT_TTL_MS): { nodes: number; records: number } {
    return { nodes: this.routing.prune(ttlMs, this.clock()), records: this.records.prune(this.clock()) }
  }
}

/** 记录键的哈希 = sha256(recordKey)，作为 DHT 的 160 位目标（取前 40 hex）。 */
export function hashOfRecordKey(recordKey: string): string {
  return createHash('sha256').update(recordKey).digest('hex').slice(0, 40)
}

/**
 * 校验应答节点的签名信封：签名覆盖 {method,key,recordHash,version,at}，peerId 即其身份。
 * 记录正文的哈希必须与信封一致，否则视为被篡改。
 */
export function verifyAnswerSignature(signed: unknown, record: SignedRecord): boolean {
  const row = signed && typeof signed === 'object' && !Array.isArray(signed) ? signed as Record<string, unknown> : null
  if (!row) return false
  const peerId = typeof row.peerId === 'string' ? row.peerId : ''
  const signature = typeof row.signature === 'string' ? row.signature : ''
  const publicKey = typeof row.publicKey === 'string' ? row.publicKey : ''
  if (!isPeerId(peerId) || !signature || !publicKey) return false
  const body = {
    method: strOf(row.method),
    key: strOf(row.key),
    recordHash: strOf(row.recordHash),
    version: Number(row.version ?? 0),
    at: Number(row.at ?? 0),
  }
  if (body.recordHash !== createHash('sha256').update(canonicalJson(record)).digest('hex')) return false
  if (body.version !== record.version) return false
  const raw = Buffer.from(publicKey, 'base64')
  if (raw.length !== 32 || peerIdOf(raw) !== peerId) return false
  return verifyEd25519(canonicalJson(body), signature, raw)
}
