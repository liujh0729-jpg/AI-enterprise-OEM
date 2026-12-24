/**
 * 本地模型 P2P 共享：把当前「正在接单」的模型文件发布为可做种资产，
 * 并支持从网络中的其它接单节点分片下载同能力的模型文件。
 *
 * - 只有 CLI 返回的能力（可接单模型范围）参与；只有当前 `aipdd start` 正在接单的
 *   能力才会做种，停止接单后立即停止提供分片。
 * - 做种节点复用 `awbotdshP2P`（智慧生态的大数据 P2P 节点）与 p2p-core 的
 *   分片清单/调度器；做种端点优先 `p2pEnv.advertiseEndpoint`，其次本机 Web 服务地址。
 * - 分片路由是匿名只读的 `/api/local-compute/models/serve/<sha256>/<piece>`，
 *   只服务当前在做种的文件，不暴露目录列表或任意路径。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import {
  DEFAULT_PIECE_SIZE,
  FilePieceSink,
  PieceScheduler,
  buildFileManifest,
  httpPieceSource,
  sha256File,
  validateManifest,
  type PieceManifest,
} from '@deepseek-ai/dsh-p2p-core'
import type { AipddCliCapability } from '../runtime/aipdd-cli.js'
import { safeRelativePath } from './model-source.js'

/** 模型分片做种路由前缀；后接 `/<fileSha256>/<pieceIndex>`。 */
export const MODEL_P2P_PIECE_PREFIX = '/api/local-compute/models/serve'

/** P2P 资产名前缀：`aipdd-model/<capability>/<relativePath>`。 */
export const MODEL_P2P_NAME_PREFIX = 'aipdd-model'

/** 做种记录默认有效期 24h 内每 6h 续期一次。 */
const SEED_REFRESH_MS = 6 * 60 * 60 * 1000

/** 单个能力的模型文件上限，避免异常目录拖垮做种。 */
const MAX_MODEL_FILES = 512

/** 单个模型文件大小的上限（保留大模型空间）。 */
const MAX_MODEL_FILE_BYTES = 1024 * 1024 * 1024 * 1024

/** `awbotdshP2P` 在本模块需要的最小形状。 */
interface ModelP2PBridge {
  node(): { peerId?: string; listening?: boolean; peers?: number } | null
  ensureNetwork?(): Promise<void>
  publishAsset(input: {
    fileSha256: string
    version: number
    size: number
    pieces: number
    pieceSize: number
    endpoint: string
    name?: string
    extra?: Record<string, unknown>
  }): Promise<unknown>
  findAssets(fileSha256: string, version?: number): Promise<Array<{
    fileSha256: string
    version: number
    size: number
    endpoint: string
    name?: string
    manifest?: unknown
    piecePath?: string
  }>>
  searchAssets(keyword: string, limit?: number): Promise<Array<{
    fileSha256: string
    name: string
    version: number
    size: number
    endpoint: string
  }>>
}

/** 一个正在做种的模型文件。 */
export interface LocalModelP2PFile {
  readonly capability: string
  readonly relativePath: string
  readonly name: string
  readonly fileSha256: string
  readonly size: number
}

/** 本地模型 P2P 的对外状态。 */
export interface LocalModelP2PStatus {
  /** P2P 节点与 `awbotdshP2P` 是否可用。 */
  readonly available: boolean
  /** 当前是否在做种（仅当正在接单且模型文件已发布）。 */
  readonly seeding: boolean
  /** 当前正在接单的能力代码；未接单时为空串。 */
  readonly acceptingCapability: string
  /** 当前可接单的能力代码（来自 CLI 能力目录）。 */
  readonly eligibleCapabilities: readonly string[]
  /** 当前在做种的文件。 */
  readonly files: readonly LocalModelP2PFile[]
  /** 最近一次同步时间（ISO 8601）。 */
  readonly lastSyncAt: string
  /** P2P 做种失败/未就绪原因；正常为空串。 */
  readonly error: string
}

/** 一次从 P2P 下载模型的结果。 */
export interface ModelP2PDownloadResult {
  readonly ok: boolean
  readonly capability: string
  readonly files: readonly string[]
  readonly error: string
}

/** CLI 状态中本模块需要的部分。 */
export interface ModelP2PCliState {
  readonly running: boolean
  readonly capability: string
  readonly capabilities: readonly AipddCliCapability[]
}

interface CollectedFile {
  readonly path: string
  readonly relativePath: string
  readonly size: number
  readonly mtimeMs: number
}

function emptyStatus(available = false, error = ''): LocalModelP2PStatus {
  return {
    available,
    seeding: false,
    acceptingCapability: '',
    eligibleCapabilities: [],
    files: [],
    lastSyncAt: new Date().toISOString(),
    error,
  }
}

/** 把模型文件路径转成 P2P 资产展示名。 */
export function modelP2PName(capability: string, relativePath: string): string {
  const rel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  return `${MODEL_P2P_NAME_PREFIX}/${capability}/${rel}`
}

/** 递归收集一个模型目录下的普通文件；跳过符号链接、临时文件与空文件。 */
async function collectModelFiles(root: string): Promise<CollectedFile[]> {
  const info = await stat(root).catch(() => null)
  if (info === null) return []
  if (info.isFile()) {
    if (info.size <= 0 || info.size > MAX_MODEL_FILE_BYTES) return []
    return [{ path: root, relativePath: basename(root), size: info.size, mtimeMs: info.mtimeMs }]
  }
  if (!info.isDirectory()) return []
  const files: CollectedFile[] = []
  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > 32 || files.length >= MAX_MODEL_FILES) return
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (files.length >= MAX_MODEL_FILES) return
      const path = join(current, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        await walk(path, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (/\.(?:part|tmp|msc)$/i.test(entry.name)) continue
      const info = await stat(path).catch(() => null)
      if (info === null || !info.isFile() || info.size <= 0 || info.size > MAX_MODEL_FILE_BYTES) continue
      const relativePath = path.slice(root.length).replace(/^[\\/]+/, '').split(sep).join('/')
      if (!safeRelativePath(relativePath)) continue
      files.push({ path, relativePath, size: info.size, mtimeMs: info.mtimeMs })
    }
  }
  await walk(root, 0)
  return files
}

/** 解析模型路径下的安全目标文件，防止 peer 发来的文件名越界。 */
function safeModelTarget(root: string, relativePath: string): string {
  const rel = safeRelativePath(relativePath)
  if (rel === null) throw new Error(`模型文件路径非法：${relativePath}`)
  const base = resolve(root)
  const target = resolve(base, rel)
  if (target === base || !target.startsWith(base + sep)) throw new Error(`模型文件路径越界：${relativePath}`)
  return target
}

/**
 * 本地模型 P2P 管理器。
 */
export class ModelP2PManager {
  private activeFiles = new Map<string, { path: string; capability: string; relativePath: string; name: string; size: number }>()
  private seededSignature = ''
  private seededAt = 0
  private lastStatus: LocalModelP2PStatus = emptyStatus()
  private syncPending: Promise<LocalModelP2PStatus> | null = null

  constructor(
    private readonly ctx: Context,
    private readonly options: { endpoint?: () => string } = {},
  ) {}

  private p2p(): ModelP2PBridge | null {
    return (this.ctx.get('awbotdshP2P') as ModelP2PBridge | undefined) ?? null
  }

  /** 做种端点：共享 P2P 配置的对外地址优先，其次本机 Web 服务地址。 */
  private endpoint(): string {
    const env = this.ctx.get('p2pEnv') as { get?: () => { advertiseEndpoint?: string } } | undefined
    const advertised = (env?.get?.()?.advertiseEndpoint ?? '').trim()
    if (advertised && /^https?:\/\//i.test(advertised)) return advertised.replace(/\/+$/, '')
    const fromOption = (this.options.endpoint?.() ?? '').trim()
    if (fromOption && /^https?:\/\//i.test(fromOption)) return fromOption.replace(/\/+$/, '')
    const web = this.ctx.get('webServer') as { getOrigin?: () => string } | undefined
    const origin = (web?.getOrigin?.() ?? '').trim()
    return /^https?:\/\//i.test(origin) ? origin.replace(/\/+$/, '') : ''
  }

  /** 当前状态快照。 */
  getStatus(): LocalModelP2PStatus {
    const files: LocalModelP2PFile[] = []
    for (const [fileSha256, item] of this.activeFiles) {
      files.push({ capability: item.capability, relativePath: item.relativePath, name: item.name, fileSha256, size: item.size })
    }
    return { ...this.lastStatus, files, seeding: this.activeFiles.size > 0 && this.lastStatus.seeding }
  }

  /**
   * 按 CLI 当前状态同步做种：
   * - 只有当前正在接单的能力才做种；其它能力即使可接单也不做种；
   * - 停止接单或切换能力后立即停止服务旧文件。
   */
  sync(cli: ModelP2PCliState): Promise<LocalModelP2PStatus> {
    if (this.syncPending !== null) return this.syncPending
    this.syncPending = this.doSync(cli).catch((cause: unknown): LocalModelP2PStatus => {
      const message = cause instanceof Error ? cause.message : String(cause)
      this.activeFiles.clear()
      this.seededSignature = ''
      this.lastStatus = {
        ...emptyStatus(this.p2p() !== null, `P2P 模型同步失败：${message}`),
        acceptingCapability: cli.running ? cli.capability : '',
        eligibleCapabilities: cli.capabilities.map(item => item.capability),
      }
      return this.getStatus()
    }).finally(() => { this.syncPending = null })
    return this.syncPending
  }

  private async syncEnabled(): Promise<void> {
    const p2p = this.p2p()
    if (p2p?.ensureNetwork) await p2p.ensureNetwork()
  }

  private async doSync(cli: ModelP2PCliState): Promise<LocalModelP2PStatus> {
    const eligibleCapabilities = cli.capabilities.map(item => item.capability)
    const acceptingCapability = cli.running ? cli.capability : ''
    const base = {
      acceptingCapability,
      eligibleCapabilities,
      lastSyncAt: new Date().toISOString(),
    }
    if (!acceptingCapability) {
      this.activeFiles.clear()
      this.seededSignature = ''
      this.lastStatus = { ...base, available: this.p2p() !== null, seeding: false, files: [], error: '' }
      return this.getStatus()
    }
    const capability = cli.capabilities.find(item => item.capability === acceptingCapability)
    if (capability === undefined) {
      this.activeFiles.clear()
      this.seededSignature = ''
      this.lastStatus = { ...base, available: this.p2p() !== null, seeding: false, files: [], error: `CLI 未返回当前接单能力：${acceptingCapability}` }
      return this.getStatus()
    }
    const p2p = this.p2p()
    if (p2p === null) {
      this.activeFiles.clear()
      this.seededSignature = ''
      this.lastStatus = { ...base, available: false, seeding: false, files: [], error: 'P2P 服务未就绪：请启用「智慧生态」插件' }
      return this.getStatus()
    }
    let networkError = ''
    try {
      await this.syncEnabled()
      if (p2p.node() === null) networkError = 'P2P 节点未启动'
    } catch (cause: unknown) {
      networkError = cause instanceof Error ? cause.message : String(cause)
      if (p2p.node() === null) networkError = `P2P 节点未启动：${networkError}`
    }
    if (networkError) {
      this.activeFiles.clear()
      this.seededSignature = ''
      this.lastStatus = { ...base, available: false, seeding: false, files: [], error: networkError }
      return this.getStatus()
    }
    const endpoint = this.endpoint()
    if (!endpoint) {
      this.activeFiles.clear()
      this.seededSignature = ''
      this.lastStatus = { ...base, available: true, seeding: false, files: [], error: '缺少可访问的本机 P2P 做种端点（请在 P2P 设置中配置对外地址）' }
      return this.getStatus()
    }
    const root = capability.localModel.trim()
    if (!root) {
      this.activeFiles.clear()
      this.seededSignature = ''
      this.lastStatus = { ...base, available: true, seeding: false, files: [], error: `能力 ${acceptingCapability} 未返回本地模型目录` }
      return this.getStatus()
    }
    const collected = await collectModelFiles(root)
    if (collected.length === 0) {
      this.activeFiles.clear()
      this.seededSignature = ''
      this.lastStatus = { ...base, available: true, seeding: false, files: [], error: `能力 ${acceptingCapability} 的本地模型目录中没有可做种文件` }
      return this.getStatus()
    }
    const signature = [
      acceptingCapability,
      endpoint,
      ...collected.map(item => `${item.relativePath}:${item.size}:${item.mtimeMs}`),
    ].join('|')
    if (signature === this.seededSignature && this.activeFiles.size > 0 && Date.now() - this.seededAt < SEED_REFRESH_MS) {
      this.lastStatus = { ...base, available: true, seeding: true, files: [], error: '' }
      const files = this.filesOf(acceptingCapability)
      this.lastStatus = { ...this.lastStatus, files }
      return this.getStatus()
    }
    const errors: string[] = []
    const nextFiles = new Map<string, { path: string; capability: string; relativePath: string; name: string; size: number }>()
    for (const file of collected) {
      try {
        const fileSha256 = await sha256File(file.path)
        const manifest = await buildFileManifest(file.path, { pieceSize: DEFAULT_PIECE_SIZE })
        const name = modelP2PName(acceptingCapability, file.relativePath)
        await p2p.publishAsset({
          fileSha256,
          version: 1,
          size: file.size,
          pieces: manifest.pieces.length,
          pieceSize: manifest.pieceSize,
          endpoint,
          name,
          extra: {
            manifest,
            piecePath: `${MODEL_P2P_PIECE_PREFIX}/${fileSha256}`,
            capability: acceptingCapability,
            relativePath: file.relativePath,
          },
        })
        nextFiles.set(fileSha256, {
          path: file.path,
          capability: acceptingCapability,
          relativePath: file.relativePath,
          name,
          size: file.size,
        })
      } catch (cause: unknown) {
        errors.push(`${file.relativePath}：${cause instanceof Error ? cause.message : String(cause)}`)
      }
    }
    // 替换为本次成功发布的文件：旧的、非当前能力的文件立即停止提供分片。
    this.activeFiles = nextFiles
    if (nextFiles.size > 0) {
      this.seededSignature = signature
      this.seededAt = Date.now()
    } else {
      this.seededSignature = ''
    }
    const files = this.filesOf(acceptingCapability)
    this.lastStatus = {
      ...base,
      available: true,
      seeding: nextFiles.size > 0,
      files,
      error: errors.length > 0 ? `部分模型文件做种失败：${errors.slice(0, 3).join('；')}` : '',
    }
    return this.getStatus()
  }

  private filesOf(capability: string): LocalModelP2PFile[] {
    const files: LocalModelP2PFile[] = []
    for (const [fileSha256, item] of this.activeFiles) {
      if (item.capability === capability) {
        files.push({ capability: item.capability, relativePath: item.relativePath, name: item.name, fileSha256, size: item.size })
      }
    }
    return files
  }

  /** 匿名分片路由：只返回当前做种文件的指定分片。 */
  async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET'
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '不支持的方法' }))
      return
    }
    const url = new URL(req.url || '/', 'http://local')
    if (!url.pathname.startsWith(`${MODEL_P2P_PIECE_PREFIX}/`)) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '接口不存在' }))
      return
    }
    const rest = url.pathname.slice(MODEL_P2P_PIECE_PREFIX.length + 1)
    const [shaPart, piecePart] = rest.split('/')
    const sha = (shaPart ?? '').toLowerCase()
    const piece = Number(piecePart)
    if (!/^[0-9a-f]{64}$/.test(sha)) {
      res.writeHead(403, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '无效的模型文件哈希' }))
      return
    }
    if (!Number.isSafeInteger(piece) || piece < 0) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '无效的分片序号' }))
      return
    }
    const active = this.activeFiles.get(sha)
    if (active === undefined) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '该模型文件当前未在做种' }))
      return
    }
    const info = await stat(active.path).catch(() => null)
    if (info?.isFile() !== true) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '做种文件不在本机' }))
      return
    }
    const start = piece * DEFAULT_PIECE_SIZE
    if (start >= info.size) {
      res.writeHead(416, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '分片超出文件范围' }))
      return
    }
    const end = Math.min(info.size, start + DEFAULT_PIECE_SIZE)
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': String(end - start),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    if (method === 'HEAD') {
      res.end()
      return
    }
    await new Promise<void>((resolvePromise, reject) => {
      const stream = createReadStream(active.path, { start, end: end - 1 })
      stream.once('error', reject)
      res.once('close', () => { stream.destroy(); resolvePromise() })
      res.once('finish', resolvePromise)
      stream.pipe(res)
    })
  }

  /**
   * 从 P2P 网络下载一项可接单能力的模型文件到本地模型目录。
   * 只有 CLI 能力目录中存在的模型才允许下载；没有命中或校验失败时返回失败，由调用方回退官方 setup。
   */
  async downloadCapability(capability: AipddCliCapability, cliDataDir: string): Promise<ModelP2PDownloadResult> {
    const code = capability.capability
    const fail = (error: string, files: string[] = []): ModelP2PDownloadResult => ({ ok: false, capability: code, files, error })
    const p2p = this.p2p()
    if (p2p === null) return fail('P2P 服务未就绪：请启用「智慧生态」插件')
    try {
      await this.syncEnabled()
      if (p2p.node() === null) return fail('P2P 节点未启动')
    } catch (cause: unknown) {
      return fail(cause instanceof Error ? cause.message : String(cause))
    }
    const hits = await p2p.searchAssets(`${MODEL_P2P_NAME_PREFIX} ${code}`, 200).catch((): [] => [])
    const prefix = `${MODEL_P2P_NAME_PREFIX}/${code}/`
    const byRelative = new Map<string, typeof hits>()
    for (const hit of hits) {
      if (!hit.name.startsWith(prefix)) continue
      const relativePath = hit.name.slice(prefix.length)
      if (!safeRelativePath(relativePath)) continue
      const list = byRelative.get(relativePath) ?? []
      list.push(hit)
      byRelative.set(relativePath, list)
    }
    if (byRelative.size === 0) return fail(`P2P 网络中没有找到 ${code} 的在线接单节点`)
    const root = capability.localModel.trim() || join(cliDataDir, 'models', capability.executor || code)
    await mkdir(root, { recursive: true })
    const downloaded: string[] = []
    const errors: string[] = []
    for (const [relativePath, candidates] of byRelative) {
      let target: string
      try {
        target = safeModelTarget(root, relativePath)
      } catch (cause: unknown) {
        errors.push(cause instanceof Error ? cause.message : String(cause))
        continue
      }
      let done = false
      // 已有同哈希文件时直接视为完成，避免重复下载。
      const existing = await stat(target).catch(() => null)
      if (existing?.isFile()) {
        for (const hit of candidates) {
          if (existing.size !== hit.size) continue
          const actual = await sha256File(target).catch(() => '')
          if (actual === hit.fileSha256) { done = true; break }
        }
      }
      for (const hit of candidates) {
        if (done) break
        const records = await p2p.findAssets(hit.fileSha256, hit.version).catch(() => [])
        for (const record of records) {
          if (!record.endpoint || !record.piecePath || !record.manifest) continue
          const manifest = record.manifest as PieceManifest
          if (validateManifest(manifest).length > 0) continue
          const sources = [httpPieceSource({
            label: `model-seed:${record.endpoint}`,
            baseUrl: record.endpoint,
            pathFor: index => `${record.piecePath}/${String(index)}`,
            timeoutMs: 30_000,
          })]
          const result = await new PieceScheduler().run({
            manifest,
            sources,
            sink: new FilePieceSink(target, hit.fileSha256),
            concurrency: 4,
          }).catch(() => null)
          if (result?.ok === true) {
            done = true
            break
          }
          await rm(`${target}.part`, { force: true }).catch(() => undefined)
        }
        if (done) break
      }
      if (done) downloaded.push(relativePath)
      else errors.push(`${relativePath}：未找到可用分片源或校验失败`)
    }
    const ok = downloaded.length === byRelative.size
    return {
      ok,
      capability: code,
      files: downloaded,
      error: ok ? '' : errors.slice(0, 3).join('；') || 'P2P 模型下载未完成',
    }
  }
}

/**
 * 建出模型 P2P 管理器。
 * @param ctx - Host context，可读取 awbotdshP2P / p2pEnv / webServer。
 * @param options - 可覆盖做种端点（测试使用）。
 */
export function createModelP2PManager(ctx: Context, options: { endpoint?: () => string } = {}): ModelP2PManager {
  return new ModelP2PManager(ctx, options)
}
