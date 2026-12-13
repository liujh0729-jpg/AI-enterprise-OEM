import { BIGDATA_DEFAULTS } from './constants.ts'
import type { DhtNode } from '../p2p/dht.ts'
import { recordKeyOf, signRecord, type SignedRecord } from '../p2p/record-store.ts'
import type { ManifestSnapshot, RegistrySnapshot } from './types.ts'

/**
 * 目录记录：整个 Registry 快照一个键，版本即 registry_version。
 * 记录由持有它的节点签名（传输层）；内层 payload 保留数据母机对目录正文的 publisher_signature。
 */
export function registryRecord(node: DhtNode, registry: RegistrySnapshot): SignedRecord | null {
  if (!registry.datasets.length) return null
  return signRecord(node.identity, {
    recordKey: recordKeyOf('registry', 'all'),
    kind: 'registry',
    dataset: 'all',
    version: Math.max(1, registry.registry_version),
    payload: {
      registry_version: registry.registry_version,
      datasets: registry.datasets,
      removed: registry.removed,
      publisher_signature: registry.signature ?? '',
      publisher_key_id: registry.key_id ?? '',
    },
    expiresAt: Date.now() + BIGDATA_DEFAULTS.registryTtlMs,
  })
}

/** 清单记录：按数据集一个键，版本即 manifest_version；只发布已验签的清单。 */
export function manifestRecord(node: DhtNode, manifest: ManifestSnapshot): SignedRecord | null {
  if (!manifest.verified) return null
  return signRecord(node.identity, {
    recordKey: recordKeyOf('manifest', manifest.dataset),
    kind: 'manifest',
    dataset: manifest.dataset,
    version: Math.max(1, manifest.manifest_version),
    // 原样转发数据母机签名的正文：签名覆盖全部字段，重排或裁剪都会使对端验签失败。
    // 旧缓存没有 raw 时按旧字段重建（与旧客户端发布口径一致）。
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- 声明为必填，但旧持久化快照可能缺 raw；?? 重建分支是刻意的兼容行为
    payload: manifest.raw ?? {
      dataset: manifest.dataset,
      manifest_version: manifest.manifest_version,
      shards: manifest.shards,
      deltas: manifest.deltas,
      watermarks: manifest.watermarks,
      signature: manifest.signature,
      key_id: manifest.key_id,
    },
    expiresAt: Date.now() + BIGDATA_DEFAULTS.manifestTtlMs,
  })
}

export interface DhtPublisherDeps {
  node: DhtNode
  /** 当前目录快照（可为空）。 */
  registry: () => RegistrySnapshot
  /** 按数据集取已验签清单；没有时返回 null。 */
  manifest: (dataset: string) => ManifestSnapshot | null
}

/**
 * 数据母机的发布循环：把全量目录与各数据集清单签名后周期性地写进 DHT（STORE 到最近节点）。
 * 发布者是全量数据节点自己；部分节点跑同样的代码时只是持有同样的记录。
 */
export class DhtPublisher {
  constructor(private readonly deps: DhtPublisherDeps) {}

  async publishOnce(): Promise<{ registry: boolean; manifests: number; replicated: number }> {
    const registry = this.deps.registry()
    let registryDone = false
    let replicated = 0
    const record = registryRecord(this.deps.node, registry)
    if (record) {
      replicated += await this.deps.node.store(record)
      registryDone = true
    }
    let manifests = 0
    for (const dataset of registry.datasets) {
      const manifest = this.deps.manifest(dataset.dataset)
      if (!manifest) continue
      const manifestRec = manifestRecord(this.deps.node, manifest)
      if (!manifestRec) continue
      replicated += await this.deps.node.store(manifestRec)
      manifests += 1
    }
    return { registry: registryDone, manifests, replicated }
  }
}
