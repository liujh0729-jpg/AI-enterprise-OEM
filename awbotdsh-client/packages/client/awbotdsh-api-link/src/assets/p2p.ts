/**
 * P2P 数字资产桥接（Host 半）：把智慧工作插件的公共服务 `awbotdshP2P`
 * 适配成数字资产服务的 `P2PAssetOps`，并用 p2p-core 的分片调度器完成下载。
 *
 * api-link 是底层插件，不 import 业务插件的值：这里只用 cordis 服务名做
 * 结构化取用（与知识中心读 `ctx.p2pEnv` 同一模式）。DHT 记录已验签，
 * 做种端点只来自记录本身；下载以文件 sha256 为唯一内容承诺。
 * @module awbotdsh-api-link/assets-p2p
 */
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { FilePieceSink, PieceScheduler, buildFileManifest, httpPieceSource, validateManifest, type PieceManifest } from '@deepseek-ai/dsh-p2p-core'
import type { P2PAssetHit, P2PAssetOps } from './service.ts'

/** 一条验签后的可做种记录（DHT 主记录形状）。 */
interface SeedRecord {
  fileSha256: string
  version: number
  size: number
  pieces: number
  pieceSize: number
  endpoint: string
  name?: string
  publisher: string
  expiresAt: number
  manifest?: PieceManifest
  piecePath?: string
}

/** 发布一条做种记录所需的字段。 */
interface PublishRecordInput {
  fileSha256: string
  version: number
  size: number
  pieces: number
  pieceSize: number
  endpoint: string
  name?: string
  expiresAt?: number
  extra?: Record<string, unknown>
}

/** 做种节点按需回的清单信息；旧节点可能缺字段或整体不可用。 */
interface RemoteManifestInfo {
  manifest?: unknown
  token?: string
  name?: string
  version?: number
}

/** `awbotdshP2P` 服务在本桥接面上的最小形状（签名同智慧工作的 P2PService）。 */
interface P2PBridgeService {
  node(): { peerId: string; publicKey: string; listening: boolean; peers: number } | null
  searchAssets(keyword: string, limit?: number): Promise<P2PAssetHit[]>
  findAssets(fileSha256: string, version?: number): Promise<SeedRecord[]>
  publishAsset(input: PublishRecordInput): Promise<{ recordKey: string; stored: number }>
}

/** 只做 http(s) 端点；DHT 记录里的其它文本一律拒绝。 */
function safeEndpoint(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().replace(/\/+$/, '') : ''
  return /^https?:\/\//i.test(raw) ? raw : ''
}

/**
 * 建出桥接面。宿主上 `awbotdshP2P` 可能晚于本插件挂载（或「智慧工作」未启用），
 * 所有方法都在调用时读取服务，取不到时如实报「未就绪」。
 * @param ctx - api-link 的 Host context。
 */
export function createP2PAssetOps(ctx: Context): P2PAssetOps {
  const service = (): P2PBridgeService | null => (ctx.get('awbotdshP2P') as P2PBridgeService | undefined) ?? null
  return {
    node: () => {
      const node = service()?.node()
      return node ? { peerId: node.peerId, peers: node.peers } : null
    },
    search: async (keyword, limit = 50) => {
      const svc = service()
      if (!svc) throw new Error('P2P 服务未就绪：请启用「智慧工作」插件')
      return (await svc.searchAssets(keyword, limit))
        .map(hit => ({ ...hit, endpoint: safeEndpoint(hit.endpoint) }))
        .filter(hit => hit.endpoint !== '')
    },
    find: async (fileSha256, version) => {
      const svc = service()
      if (!svc) return []
      return (await svc.findAssets(fileSha256, version))
        .map(record => ({ ...record, endpoint: safeEndpoint(record.endpoint) }))
        .filter(record => record.endpoint !== '')
    },
    publish: async (input) => {
      const svc = service()
      if (!svc) throw new Error('P2P 服务未就绪：请启用「智慧工作」插件')
      const endpoint = safeEndpoint(input.endpoint)
      if (!endpoint) throw new Error('缺少可访问的本机做种端点')
      // 清单按真实内容分片；做种端点用相对路径，任何节点拼上自己的基址都能取到同一片。
      const manifest = await buildFileManifest(input.filePath, { version: '1' })
      const rel = encodeURIComponent(input.name)
      await svc.publishAsset({
        fileSha256: manifest.root,
        version: 1,
        size: manifest.size,
        pieces: manifest.pieces.length,
        pieceSize: manifest.pieceSize,
        endpoint,
        name: input.name,
        extra: { manifest, piecePath: `/api/platform/link/assets/serve?rel=${rel}` },
      })
      return { fileSha256: manifest.root, version: 1 }
    },
    download: async (hit, destination, onProgress) => {
      const svc = service()
      if (!svc) return { ok: false, bytes: 0, name: '', error: 'P2P 服务未就绪：请启用「智慧工作」插件' }
      const seeders = (await svc.findAssets(hit.fileSha256, hit.version))
        .map(record => ({ ...record, endpoint: safeEndpoint(record.endpoint) }))
        .filter(record => record.endpoint !== '')
      const primary = seeders[0]
      if (!primary) return { ok: false, bytes: 0, name: '', error: '网络中没有在线做种节点' }
      // 优先用记录里随签名发布的清单与分片路径；旧记录没有时向做种节点索取清单与临时 token。
      let manifest: PieceManifest | null = null
      let piecePath = ''
      let name = primary.name ?? ''
      if (primary.manifest) {
        manifest = primary.manifest
        piecePath = primary.piecePath ?? ''
      } else {
        const response = await fetch(`${primary.endpoint}/api/drive/network/manifest?sha=${encodeURIComponent(hit.fileSha256)}&version=${String(hit.version)}`, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(20_000),
        }).catch((error: unknown) => { throw new Error(`连不上做种节点：${error instanceof Error ? error.message : String(error)}`) })
        if (!response.ok) return { ok: false, bytes: 0, name: '', error: `做种节点返回 HTTP ${response.status}` }
        const info = await response.json().catch((): null => null) as RemoteManifestInfo | null
        manifest = info && typeof info.manifest === 'object' && info.manifest !== null ? info.manifest as PieceManifest : null
        const token = info && typeof info.token === 'string' ? info.token : ''
        if (!manifest || !token) return { ok: false, bytes: 0, name: '', error: '做种节点未返回有效清单' }
        const version = Number(info?.version) || hit.version
        piecePath = `/api/drive/piece/${encodeURIComponent(token)}/${String(version)}`
        name = typeof info?.name === 'string' ? info.name : name
      }
      const problems = validateManifest(manifest)
      if (problems.length) return { ok: false, bytes: 0, name: '', error: `清单无效：${problems[0]}` }
      const sources = [httpPieceSource({
        label: `seed:${primary.endpoint}`,
        baseUrl: primary.endpoint,
        pathFor: index => `${piecePath}/${String(index)}`,
        timeoutMs: 30_000,
      })]
      await mkdir(dirname(destination), { recursive: true })
      const result = await new PieceScheduler().run({
        manifest,
        sources,
        sink: new FilePieceSink(destination, hit.fileSha256),
        concurrency: 4,
        ...(onProgress ? { onProgress: (state: { completedPieces: number; totalPieces: number }) => onProgress(state.completedPieces, state.totalPieces) } : {}),
      })
      return {
        ok: result.ok,
        bytes: result.receivedBytes,
        name,
        ...(result.ok ? {} : { error: result.error || `分片 ${String(result.completed)}/${String(result.total)} 完成，校验未通过` }),
      }
    },
  }
}
