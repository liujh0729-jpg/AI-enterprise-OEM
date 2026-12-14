/**
 * 插件包 P2P 备用通道（Host 半）：GitHub 仍是版本与 tarball 的首选来源，这里只负责
 * 两件互补的事：
 * 1. `seed`：把 GitHub 下载成功（或 P2P 下载到）的插件 tarball 缓存到本机并发布为
 *    P2P 资产记录，供其它已开通 P2P 的节点按 sha256 发现与做种；
 * 2. `fetchFromP2P`：GitHub 不可达时，按索引给出的 sha256 从 P2P 拉取同一份 tarball，
 *    校验通过后返回本地路径，交给插件管理器用 `file:` 安装。
 *
 * 索引与信任边界不变：版本、sha256 仍来自 GitHub 的 `plugins-index.json`；P2P 记录
 * 只提供字节，最终以 sha256 校验，因此伪造成本不低于替换 GitHub 内容。
 * @module awbotdsh-api-link/plugin-packages
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { buildFileManifest } from '@deepseek-ai/dsh-p2p-core'
import { createP2PAssetOps } from '../assets/p2p.ts'
import { dshHome, readJsonFile, renameWithRetry, writeJson0600 } from '../core/fs.ts'
import { isRecord } from '../core/json.ts'

/** 做种分片路由；末尾会再接 `/<piece>`，因此路由按前缀匹配并只取第一段 sha。 */
export const PLUGIN_PACKAGE_PIECE_PREFIX = '/api/platform/link/plugin-packages/serve'

/** 只有本产品自有插件参与 P2P 插件包通道。 */
const MIRRORED_PACKAGE_PREFIX = '@aipdd/'

/** 单个插件 tarball 的大小上限，防止异常响应占满磁盘。 */
const MAX_TARBALL_BYTES = 256 * 1024 * 1024

/** GitHub 下载与 P2P 做种记录的默认有效期（24h）内的续期间隔。 */
const SEED_REFRESH_MS = 6 * 60 * 60 * 1000

/** 同一份包在一小时内不重复签名发布；页面反复检查更新时只读缓存。 */
const SEED_REPUBLISH_MS = 60 * 60 * 1000

/** P2P 资产记录的整数版本；内容身份由 sha256 决定。 */
const ASSET_VERSION = 1

/** 本服务发布与切片共用的分片大小；记录里的 manifest 也按它生成。 */
const PIECE_SIZE = 1024 * 1024

/** `awbotdshP2P` 在插件包场景需要的最小形状。 */
interface PluginP2PBridge {
  publishAsset(input: {
    fileSha256: string
    version: number
    size: number
    pieces: number
    pieceSize: number
    endpoint: string
    name?: string
    expiresAt?: number
    extra?: Record<string, unknown>
  }): Promise<unknown>
}

type P2PDownload = (input: { fileSha256: string; version: number }, destination: string) => Promise<{
  ok: boolean
  bytes: number
  name: string
  error?: string
}>

/** 一个已缓存并做种的插件包。 */
interface SeededPackage {
  name: string
  at: number
}

/** 服务选项：做种开关、做种端点与缓存目录都可替换，便于测试与不同宿主装配。 */
export interface PluginPackageOptions {
  /** 数字资产页的 P2P 开关；未开通的客户端只下载、不做种。 */
  p2pEnabled: () => boolean
  /** 本机对外可访问的做种端点（通常是共享 P2P 配置的 advertiseEndpoint）。 */
  seedEndpoint: () => string
  /** 默认 `$DSH_HOME/plugin-packages`。 */
  cacheDir?: string
}

/** 可注入依赖；生产路径使用 Hermes 默认实现，测试替换网络与缓存。 */
export interface PluginPackageDeps {
  p2p?: () => PluginP2PBridge | null
  download?: P2PDownload
  fetchImpl?: typeof fetch
  now?: () => number
}

/** 插件管理器通过 `ctx.get('awbotdshPluginPackages')` 取用的可选契约。 */
export interface PluginPackageServiceContract {
  fetch(input: { sha256: string; name: string; version: string }): Promise<string>
  seed(input: { url: string; sha256?: string; name: string; version: string }): Promise<void>
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** 计算整份文件的 SHA-256；P2P 资产以这个原始摘要为键，分片清单另存于 extra。 */
async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Uint8Array)
  return hash.digest('hex')
}

function validSha(value: unknown): string {
  const sha = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('缺少有效的插件包 sha256')
  return sha
}

/** 包名前缀不在自有插件范围内时，既不读取也不做种。 */
function isMirroredPackage(name: string): boolean {
  return name.startsWith(MIRRORED_PACKAGE_PREFIX)
}

/** 展示名只保留包名与版本，P2P 搜索时更容易命中。 */
export function pluginPackageName(name: string, version: string): string {
  const base = name.trim().replace(/^@/u, '').replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, '-').replace(/-+/gu, '-')
  const suffix = version.trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, '-')
  return `${base || 'plugin'}${suffix ? `-${suffix}` : ''}.tgz`
}

function seedFile(cacheDir: string): string {
  return join(cacheDir, 'seeds.json')
}

async function readSeeds(cacheDir: string): Promise<Record<string, SeededPackage>> {
  const parsed = await readJsonFile(seedFile(cacheDir))
  if (!isRecord(parsed)) return {}
  const result: Record<string, SeededPackage> = {}
  for (const [sha, value] of Object.entries(parsed)) {
    if (!/^[0-9a-f]{64}$/.test(sha) || !isRecord(value)) continue
    if (typeof value.name === 'string' && typeof value.at === 'number') result[sha] = { name: value.name, at: value.at }
  }
  return result
}

async function writeSeeds(cacheDir: string, seeds: Record<string, SeededPackage>): Promise<void> {
  await writeJson0600(seedFile(cacheDir), seeds)
}

/**
 * 插件包缓存与 P2P 做种服务。所有网络失败都向上抛给调用方，由插件管理器决定是否
 * 回退到 GitHub 原地址；本服务不做静默重试。
 */
export class PluginPackageService implements PluginPackageServiceContract {
  private readonly cacheDir: string
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private timer: ReturnType<typeof setInterval> | undefined
  private seeds: Record<string, SeededPackage> = {}
  private ready = false

  constructor(
    private readonly ctx: Context,
    private readonly options: PluginPackageOptions,
    private readonly deps: PluginPackageDeps = {},
  ) {
    this.cacheDir = options.cacheDir ?? join(dshHome(), 'plugin-packages')
    this.fetchImpl = deps.fetchImpl ?? fetch
    this.now = deps.now ?? Date.now
  }

  private p2p(): PluginP2PBridge | null {
    if (this.deps.p2p !== undefined) return this.deps.p2p()
    return (this.ctx.get('awbotdshP2P') as PluginP2PBridge | undefined) ?? null
  }

  private download(): P2PDownload {
    return this.deps.download ?? ((input, destination) => createP2PAssetOps(this.ctx).download(input, destination))
  }

  private packagePath(sha: string): string {
    return join(this.cacheDir, `${sha}.tgz`)
  }

  /** 建目录并载入做种清单；重复调用无副作用。 */
  async start(): Promise<void> {
    if (this.ready) return
    this.ready = true
    await mkdir(this.cacheDir, { recursive: true, mode: 0o700 })
    this.seeds = await readSeeds(this.cacheDir)
    // P2P 记录默认 24h 过期；启动补种一次，之后每 6h 续期，离线不会影响本地缓存。
    void this.refreshSeeds()
    this.timer = setInterval(() => { void this.refreshSeeds() }, SEED_REFRESH_MS)
    this.timer.unref()
  }

  /** 停止续期定时器；缓存与已发布记录保留。 */
  dispose(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  /**
   * 按 sha256 从 P2P 拉取插件 tarball 到本地缓存。
   * @returns 校验通过的本地文件路径；不存在或校验失败时抛错。
   */
  async fetch(input: { sha256: string; name: string; version: string }): Promise<string> {
    if (!isMirroredPackage(input.name)) throw new Error('只有 @aipdd 插件参与 P2P 备用通道')
    const sha = validSha(input.sha256)
    const target = this.packagePath(sha)
    const existing = await stat(target).catch(() => null)
    if (existing?.isFile() && existing.size > 0) return target
    if (!this.options.p2pEnabled() || this.p2p() === null) throw new Error('P2P 未开通或未就绪')
    await mkdir(this.cacheDir, { recursive: true, mode: 0o700 })
    const temp = `${target}.${String(process.pid)}.part`
    await rm(temp, { force: true })
    const result = await this.download()({ fileSha256: sha, version: ASSET_VERSION }, temp)
    if (!result.ok) {
      await rm(temp, { force: true })
      throw new Error(`P2P 下载失败：${result.error || '没有可用的做种节点'}`)
    }
    await renameWithRetry(temp, target)
    await this.remember(sha, pluginPackageName(input.name, input.version))
    // 下载者也可以顺手做种，扩大可用副本；失败不影响本次安装。
    void this.publishCached(sha).catch((error: unknown) => {
      this.ctx.logger.warn(`插件包做种失败 ${sha.slice(0, 12)}：${error instanceof Error ? error.message : String(error)}`)
    })
    return target
  }

  /**
   * 缓存一份来自 GitHub 的插件 tarball 并发布为 P2P 资产。
   * 仅在数字资产 P2P 已开通、`awbotdshP2P` 就绪且存在做种端点时生效。
   */
  async seed(input: { url: string; sha256?: string; name: string; version: string }): Promise<void> {
    if (!isMirroredPackage(input.name)) return
    if (!this.options.p2pEnabled() || this.p2p() === null || this.options.seedEndpoint() === '') return
    const expected = input.sha256 === undefined ? '' : validSha(input.sha256)
    let sha = expected
    let target = sha === '' ? '' : this.packagePath(sha)
    if (target !== '') {
      const existing = await stat(target).catch(() => null)
      if (existing?.isFile() && existing.size > 0) {
        const seeded = this.seeds[sha]
        if (seeded !== undefined && this.now() - seeded.at < SEED_REPUBLISH_MS) return
        await this.remember(sha, pluginPackageName(input.name, input.version))
        await this.publishCached(sha)
        return
      }
    }
    const response = await this.fetchImpl(input.url, {
      headers: { accept: 'application/octet-stream' },
      signal: AbortSignal.timeout(120_000),
    })
    if (!response.ok) throw new Error(`下载插件包失败：HTTP ${String(response.status)}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength > MAX_TARBALL_BYTES) throw new Error('插件包超过大小上限，未做种')
    sha = sha256Hex(bytes)
    if (expected !== '' && sha !== expected) throw new Error('插件包 sha256 与索引不一致，未做种')
    target = this.packagePath(sha)
    await mkdir(this.cacheDir, { recursive: true, mode: 0o700 })
    const temp = `${target}.${String(process.pid)}.tmp`
    await writeFile(temp, bytes, { mode: 0o600 })
    await renameWithRetry(temp, target)
    await this.remember(sha, pluginPackageName(input.name, input.version))
    await this.publishCached(sha)
  }

  /** 把缓存中的一个 tarball 发布为可做种资产；清单根必须等于缓存文件名。 */
  private async publishCached(sha: string): Promise<void> {
    if (!this.options.p2pEnabled()) return
    const service = this.p2p()
    const endpoint = this.options.seedEndpoint()
    if (service === null || endpoint === '') return
    const file = this.packagePath(sha)
    const info = await stat(file).catch(() => null)
    if (info?.isFile() !== true || info.size === 0) return
    // 资产以原始 tarball 的 sha256 为键；清单的 Merkle 根只用于分片校验，二者不相等。
    if (await sha256File(file) !== sha) throw new Error('缓存文件与 sha256 不一致，拒绝做种')
    const manifest = await buildFileManifest(file, { version: '1', pieceSize: PIECE_SIZE })
    const seeded = this.seeds[sha]
    await service.publishAsset({
      fileSha256: sha,
      version: ASSET_VERSION,
      size: manifest.size,
      pieces: manifest.pieces.length,
      pieceSize: manifest.pieceSize,
      endpoint,
      ...(seeded === undefined ? {} : { name: seeded.name }),
      extra: { manifest, piecePath: `${PLUGIN_PACKAGE_PIECE_PREFIX}/${sha}` },
    })
  }

  private async remember(sha: string, name: string): Promise<void> {
    this.seeds = { ...this.seeds, [sha]: { name, at: this.now() } }
    await mkdir(this.cacheDir, { recursive: true, mode: 0o700 })
    await writeSeeds(this.cacheDir, this.seeds)
  }

  /** 续期所有仍在本地的做种记录。 */
  private async refreshSeeds(): Promise<void> {
    if (!this.options.p2pEnabled() || this.p2p() === null || this.options.seedEndpoint() === '') return
    for (const sha of Object.keys(this.seeds)) {
      await this.publishCached(sha).catch((error: unknown) => {
        this.ctx.logger.warn(`插件包续种失败 ${sha.slice(0, 12)}：${error instanceof Error ? error.message : String(error)}`)
      })
    }
  }

  /**
   * 匿名分片路由：`<prefix>/<sha>/<piece>` 返回该 tarball 的对应字节区间。
   * 记录里的 manifest 与路由共用同一分片大小；路由不暴露目录列表或越界路径。
   */
  async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET'
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '不支持的方法' }))
      return
    }
    const url = new URL(req.url || '/', 'http://local')
    const rest = url.pathname.slice(PLUGIN_PACKAGE_PIECE_PREFIX.length).replace(/^\/+/u, '')
    const [shaPart, piecePart] = rest.split('/')
    const sha = shaPart?.toLowerCase() ?? ''
    const piece = Number(piecePart)
    if (!/^[0-9a-f]{64}$/.test(sha)) {
      res.writeHead(403, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '无效的插件包哈希' }))
      return
    }
    if (!Number.isSafeInteger(piece) || piece < 0) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '无效的分片序号' }))
      return
    }
    const file = this.packagePath(sha)
    const info = await stat(file).catch(() => null)
    if (info?.isFile() !== true) {
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '插件包不在本机' }))
      return
    }
    const start = piece * PIECE_SIZE
    if (start >= info.size) {
      res.writeHead(416, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: '分片超出文件范围' }))
      return
    }
    const end = Math.min(info.size, start + PIECE_SIZE)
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
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(file, { start, end: end - 1 })
      stream.once('error', reject)
      res.once('close', () => { stream.destroy(); resolve() })
      res.once('finish', resolve)
      stream.pipe(res)
    })
  }

  /** 供装配层判定是否注册分片路由（P2P 关闭时仍可注册，路由只服务本地缓存）。 */
  get directory(): string {
    return this.cacheDir
  }
}

/** 建出服务实例；装配层负责 `start`、`dispose` 与路由注册。 */
export function createPluginPackageService(
  ctx: Context,
  options: PluginPackageOptions,
  deps: PluginPackageDeps = {},
): PluginPackageService {
  return new PluginPackageService(ctx, options, deps)
}
