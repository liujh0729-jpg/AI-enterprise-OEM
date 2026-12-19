/** Kademlia 路由表：160 位键空间，每 bit 一个 k-bucket，每个桶最多 K 个节点，最久未见者 LRU 淘汰。 */

export const K_BUCKET = 20
const ID_BITS = 160

export interface RoutingNode {
  /** 40 位 hex peer_id。 */
  id: string
  endpoint: string
  publicKey: string
  /** 毫秒时间戳；用于 LRU 与过期清理。 */
  lastSeen: number
  /** 是否可达（最近一次探测是否成功）。 */
  reachable: boolean
}

/** 两个 160 位 id 的异或距离（BigInt 便于按位比较）。 */
export function xorDistance(a: string, b: string): bigint {
  return BigInt(`0x${a}`) ^ BigInt(`0x${b}`)
}

/** 目标 id 与节点 id 的共同前缀长度（0-160），即该节点应落进的 bucket 序号。 */
export function bucketIndex(selfId: string, otherId: string): number {
  const distance = xorDistance(selfId, otherId)
  if (distance === 0n) return -1
  return ID_BITS - distance.toString(2).length
}

function hexOfId(id: string): string {
  return /^[0-9a-f]{40}$/.test(id) ? id : ''
}

export class RoutingTable {
  private readonly buckets: Map<number, RoutingNode[]> = new Map()

  constructor(readonly selfId: string, private readonly clock: () => number = Date.now) {
    if (!hexOfId(selfId)) throw new Error('路由表需要 40 位 hex 的节点 id')
  }

  /** 所有已知节点（去重、按最近活跃排序）。 */
  nodes(): RoutingNode[] {
    return [...this.buckets.values()].flat().sort((a, b) => b.lastSeen - a.lastSeen)
  }

  /** 桶内节点副本，最久未见者在前：调用方据此决定先探活谁、淘汰谁。 */
  bucket(count: number): RoutingNode[] {
    return [...(this.buckets.get(count) ?? [])].sort((a, b) => a.lastSeen - b.lastSeen)
  }

  /**
   * 加入或刷新一个节点；桶满且新节点未知时返回 false（调用方应先探测桶内最久未见者再决定）。
   */
  touch(node: Omit<RoutingNode, 'lastSeen' | 'reachable'> & Partial<Pick<RoutingNode, 'lastSeen' | 'reachable'>>): boolean {
    const id = hexOfId(node.id)
    if (!id || id === this.selfId) return false
    const index = bucketIndex(this.selfId, id)
    if (index < 0) return false
    const list = this.buckets.get(index) ?? []
    const existing = list.find(item => item.id === id)
    const at = node.lastSeen ?? this.clock()
    if (existing) {
      existing.endpoint = node.endpoint || existing.endpoint
      existing.publicKey = node.publicKey || existing.publicKey
      existing.lastSeen = at
      existing.reachable = node.reachable ?? existing.reachable
      this.buckets.set(index, list)
      return true
    }
    if (list.length >= K_BUCKET) return false
    list.push({ id, endpoint: node.endpoint, publicKey: node.publicKey, lastSeen: at, reachable: node.reachable ?? true })
    this.buckets.set(index, list)
    return true
  }

  /** 桶满时淘汰最久未见的不可达节点；成功返回被淘汰者，失败返回 null。 */
  evictStale(index: number): RoutingNode | null {
    const list = this.buckets.get(index)
    if (!list) return null
    const victim = list.filter(item => !item.reachable).sort((a, b) => a.lastSeen - b.lastSeen)[0]
    if (!victim) return null
    this.buckets.set(index, list.filter(item => item.id !== victim.id))
    return victim
  }

  markUnreachable(id: string): void {
    const index = bucketIndex(this.selfId, id)
    const list = this.buckets.get(index)
    const node = list?.find(item => item.id === id)
    if (node) node.reachable = false
  }

  remove(id: string): void {
    const index = bucketIndex(this.selfId, id)
    const list = this.buckets.get(index)
    if (list) this.buckets.set(index, list.filter(item => item.id !== id))
  }

  /** 距目标最近的 K 个节点：Kademlia 查找的候选集。 */
  closest(target: string, count = K_BUCKET): RoutingNode[] {
    const wanted = hexOfId(target)
    if (!wanted) return []
    return this.nodes()
      .sort((a, b) => (xorDistance(a.id, wanted) < xorDistance(b.id, wanted) ? -1 : 1))
      .slice(0, count)
  }

  /** 清理超过 ttl 未见的节点，避免路由表长期膨胀。 */
  prune(ttlMs: number, now = this.clock()): number {
    let removed = 0
    for (const [index, list] of this.buckets) {
      const kept = list.filter(item => now - item.lastSeen <= ttlMs)
      removed += list.length - kept.length
      this.buckets.set(index, kept)
    }
    return removed
  }

  size(): number {
    return this.nodes().length
  }
}
