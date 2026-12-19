/**
 * 数字资产宿主服务：云盘台账、做种与 P2P 资产记录、以及旧小世界数据的迁移。
 *
 * - 台账与 blob 在 `$DSH_HOME/awbotdsh-ecosystem/assets/`，由 {@link DriveStore} 与 FileStore 持有。
 * - P2P 资产记录走本插件的公共服务 `awbotdshP2P`（无母机：自签记录、纯 DHT 发现、互惠账本）。
 * - 首次启动把旧小世界 `world.sqlite` 的云盘数据直接迁入并删除源数据（所有者决定）。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/assets/service
 */
import { existsSync } from 'node:fs'
import { copyFile, mkdir, open, realpath, rename, rm, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { pluginRoot } from './settings.ts'
import { basename, dirname, join, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { fetchPieceSource, FilePieceSink, PieceScheduler, validateManifest } from '@deepseek-ai/dsh-p2p-core'
import type { PieceManifest } from '@deepseek-ai/dsh-p2p-core'
import { DriveStore } from './assets/drive.mjs'
import { FileStore } from './assets/files.mjs'
import { migrateSmallWorldAssets, type MigrationReport } from './assets/migrate.ts'
import type { P2PService } from './p2p/public.ts'

/** 面板上传落临时文件的子目录（相对 {@link assetsRoot}）。 */
const UPLOAD_TMP_DIR = 'tmp'
/** 允许下载落盘的目录名（相对插件根与资产根各一份）。 */
const DOWNLOADS_DIR = 'downloads'
/** 网络下载一片失败后的重试次数（不含首次请求）。 */
const PIECE_RETRIES = 2
/** 单片请求的超时；发布者掉线时尽快失败并重试。 */
const PIECE_TIMEOUT_MS = 30_000

/** 数据目录：与插件其它数据同一根。 */
export function assetsRoot(): string {
  return join(pluginRoot(), 'assets')
}

/** 旧小世界数据目录；允许环境变量覆盖以配合测试与迁移工具。 */
function legacyWorldDir(): string {
  return process.env.AWBOT_SMALL_WORLD_DATA_DIR || join(process.env.APPDATA || process.env.HOME || process.cwd(), 'AWBotDSH', 'data', 'plugins', 'xiaoshijie')
}

/** 旧分享页需要的对外基址。 */
export interface PublicBase {
  baseUrl(): string
}

/** 数字资产动作的分发结果。 */
export type AssetAction = (action: string, input: Record<string, unknown>) => Promise<unknown>

/** 网络资产下载的请求：按内容摘要找 DHT 记录，再按记录里的分片清单逐片拉取。 */
export interface NetworkDownloadInput {
  fileSha256: string
  /** 指定版本；省略时取记录里可用的最高版本。 */
  version?: number
  /** 落盘文件路径；只允许插件下载目录之内（省略时按下发文件名自动取名）。 */
  destination?: string
}

/** 网络资产下载结果：落盘路径、整体摘要、字节数、分片数与分片来源。 */
export interface NetworkDownloadResult {
  path: string
  sha256: string
  bytes: number
  pieces: number
  endpoint: string
}

/** `findAssets` 记录里本下载关心的字段。 */
interface NetworkRecord {
  fileSha256: string
  version: number
  size: number
  pieces: number
  pieceSize: number
  endpoint: string
  name?: string
  manifest?: unknown
  piecePath?: string
}

/** 通过筛选的一条可下载记录：分片地址模板与已校验的分片清单。 */
interface NetworkSource {
  version: number
  endpoint: string
  piecePath: string
  name: string
  manifest: { size: number; pieceSize: number; pieces: string[] }
}

/** 宿主 workspace-files 的最小结构：按 Session 解析工作区根目录。 */
interface WorkspaceFilesLike {
  scopeOf(sessionId: string, signal?: AbortSignal): Promise<{ workspaceRoot?: string } | undefined>
}

/** 按会话解析工作区根；不可用时返回 undefined。 */
type WorkspaceResolver = (sessionId: string) => Promise<string | undefined>

/** `DriveStore.store` 在 `.mjs` 里没有具体类型；这里只声明本服务用到的 sqlite 面。 */
interface SqliteStatement {
  get(...params: unknown[]): unknown
}
interface DriveSqliteStore {
  db: {
    close(): void
    prepare(sql: string): SqliteStatement
  }
}

/** `DriveStore.files` 同上：只声明按内容摘要取落盘路径。 */
interface DriveFilesLike {
  pathFor(id: string): Promise<string>
}

/** 可做种分享记录（`seedableShares()` 的字段在 `.mjs` 里没有具体类型）。 */
interface SeedableShare {
  fileSha256: string
  version: number
  size: number
  pieces: number
  pieceSize: number
  shareId: string
  name: string
}

/** tsgolint 对 `.mjs` 导出的类型会退化为 error；这里声明本服务真正调用的面。 */
interface DriveStoreLike {
  seedableShares(): SeedableShare[]
  baseUrl(): string
  clock(): number
  seedManifest(sha256: string, version: number): Promise<{ manifest: unknown; fileId: string }>
  createShare(input: Record<string, unknown>): unknown
}

/** 公开分享页里本服务读取的字段。 */
interface SharePageFields {
  item: { name: string; mime: string }
  version: { version: number; file_id: string; size: number; manifest_json?: string | null }
}

/** 已消耗下载次数的分享里本服务读取的字段。 */
interface ConsumedShareFields {
  item: { name: string }
  version: { file_id: string }
}

/**
 * 显式动作表：面板与路由只能转发这里列出的云盘动作。
 * 不在表里的名字一律拒绝，避免把请求体里的任意字符串当成 DriveStore 的方法名调用。
 * 只收录以单个输入对象为参数（或无参数）的动作；位置参数签名的内部方法不经路由暴露。
 * `networkDownload` 由本服务自己实现（需要经 `findAssets` 取 DHT 记录），不转发给云盘。
 */
const DRIVE_ACTIONS: ReadonlySet<string> = new Set<string>([
  'search', 'facets', 'quota', 'stats', 'assets', 'seedableShares',
  'createFolder', 'renameFolder', 'deleteFolder',
  'metadata', 'setMetadata', 'updateMetadata',
  'importFile', 'addVersion', 'createShare', 'setIndexable', 'declareAsset',
  'downloadShare', 'downloadRemote', 'networkManifest', 'seedDownload',
  'networkDownload',
])

/** Windows 路径大小写不敏感；比较前缀前统一大小写。 */
function comparable(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

/** 目标是否位于 root 之内（含 root 自身）。 */
function withinRoot(root: string, target: string): boolean {
  const base = comparable(root)
  const candidate = comparable(target)
  return candidate === base || candidate.startsWith(base.endsWith(sep) ? base : base + sep)
}

/**
 * 取不含符号链接的绝对路径，目标文件本身可以尚不存在：
 * 先解析最近存在的祖先，再把剩余路径段拼回去。
 */
async function canonicalTarget(target: string): Promise<string> {
  const tail: string[] = []
  let current = target
  for (;;) {
    try {
      const base = await realpath(current)
      return tail.length ? join(base, ...tail.reverse()) : base
    } catch {
      // 该级尚不存在，继续向上找存在的祖先。
    }
    const parent = dirname(current)
    if (parent === current) return target
    tail.push(basename(current))
    current = parent
  }
}

/** 内容摘要：统一小写并拒绝非 64 位十六进制。 */
function networkDigest(value: unknown): string {
  const sha = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('fileSha256 必须是 64 位十六进制内容摘要')
  return sha
}

/** 版本号：省略返回 undefined，其它非正整数直接拒绝。 */
function networkVersion(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const version = Number(value)
  if (!Number.isInteger(version) || version <= 0) throw new Error('version 必须是正整数')
  return version
}

/** 只保留单段文件名：去掉目录、控制字符与平台保留字符，空结果用兜底名。 */
function safeFileName(value: unknown, fallback: string): string {
  const last = (typeof value === 'string' ? value : '').split(/[\\/]/).pop() ?? ''
  const cleaned = last.replace(/[\u0000-\u001f<>:"|?*]/g, '').trim().replace(/^\.+/, '')
  return cleaned ? cleaned.slice(0, 120) : fallback
}

/** 目标是否是已存在的目录（用于把目录形式的 destination 当目录用）。 */
async function isDirectory(target: string): Promise<boolean> {
  const info = await stat(target).catch(() => null)
  return info?.isDirectory() === true
}

/**
 * 网络分片地址策略：P2P 对端可能在同一局域网，因此允许私网与回环地址；
 * 但拒绝未指定地址、链路本地（含云元数据服务）与 URL 内嵌凭据。
 */
function networkEndpointIssue(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return '地址格式不正确'
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '只支持 http(s)'
  if (url.username || url.password) return '地址不能内嵌账号密码'
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '')
  if (!host) return '地址缺少主机名'
  const family = isIP(host)
  if (family === 4) {
    const [a = 0, b = 0] = host.split('.').map(Number)
    if (a === 0) return '未指定地址（0.0.0.0/8）'
    if (a === 169 && b === 254) return '链路本地地址（169.254.0.0/16，含云元数据服务）'
    return null
  }
  if (family === 6) {
    const lower = host.toLowerCase()
    if (lower === '::') return '未指定地址（::）'
    if (/^fe[89ab]/.test(lower)) return '链路本地地址（fe80::/10）'
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower)
    if (mapped) {
      const high = Number.parseInt(mapped[1] ?? '', 16)
      const low = Number.parseInt(mapped[2] ?? '', 16)
      return networkEndpointIssue(`http://${[high >> 8, high & 0xff, low >> 8, low & 0xff].join('.')}/`)
    }
    return null
  }
  return /^[A-Za-z0-9.-]+$/.test(host) ? null : '主机名包含不允许的字符'
}

/**
 * 把一条 DHT 资产记录归一成可下载来源；缺 manifest、piecePath 或 endpoint 的记录返回 null。
 * 清单结构交给 p2p-core 校验，避免这里重复实现分片数与哈希格式的规则。
 */
function networkSourceOf(value: unknown): NetworkSource | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Partial<NetworkRecord>
  const endpoint = typeof record.endpoint === 'string' ? record.endpoint.trim().replace(/\/+$/, '') : ''
  if (!endpoint || networkEndpointIssue(endpoint)) return null
  const piecePath = typeof record.piecePath === 'string' ? record.piecePath.trim() : ''
  // 没有 {index} 占位符的模板只会反复请求同一片，无法拼出完整文件。
  if (!piecePath || !piecePath.includes('{index}')) return null
  const manifest = record.manifest as PieceManifest | undefined
  if (!manifest || typeof manifest !== 'object') return null
  if (validateManifest(manifest).length) return null
  if (!manifest.pieces.length) return null
  return {
    version: Number(record.version) || 0,
    endpoint,
    piecePath,
    name: typeof record.name === 'string' ? record.name : '',
    manifest: { size: manifest.size, pieceSize: manifest.pieceSize, pieces: manifest.pieces.map(piece => piece.toLowerCase()) },
  }
}

/**
 * 选一条可下载记录：只取带 manifest、piecePath 与 endpoint 的记录；
 * 同哈希多版本时取最高版本（与做种发布只发最高版本保持一致）。
 */
function pickNetworkSource(records: ReadonlyArray<NetworkRecord>): NetworkSource {
  const usable: NetworkSource[] = []
  for (const record of records) {
    const source = networkSourceOf(record)
    if (source) usable.push(source)
  }
  if (!usable.length) {
    throw new Error(records.length
      ? '网络记录缺少可用的分片清单或分片地址（manifest/piecePath/endpoint），无法安全下载：请让发布者重新开启 P2P 分享后再发布'
      : '网络里没有该文件的可用记录：请确认内容摘要、版本正确，且发布者在线')
  }
  const [best] = usable.sort((left, right) => right.version - left.version)
  if (!best) throw new Error('网络记录缺少可用的分片清单或分片地址（manifest/piecePath/endpoint），无法安全下载')
  return best
}

/** 一片字节的长度：最后一片可能短于 pieceSize。 */
function pieceLength(manifest: NetworkSource['manifest'], index: number): number {
  return Math.min(manifest.pieceSize, manifest.size - index * manifest.pieceSize)
}

/** 按清单长度读取响应体，超过上限立即中止，避免恶意对端用超大响应耗尽内存。 */
async function readPieceBody(response: Response, limit: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > limit) {
    throw new Error(`分片响应声明 ${declared} 字节，超过清单期望的 ${limit} 字节`)
  }
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => undefined)
        throw new Error(`分片响应超过清单期望的 ${limit} 字节`)
      }
      chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

/** 取一片并校验摘要：HTTP 状态、`x-piece-sha256`、长度与内容哈希任一不符都算失败。 */
async function requestPiece(url: string, expected: string, length: number): Promise<Buffer> {
  // 不跟随重定向：否则公开地址可以 302 到链路本地/元数据服务，绕过 endpoint 检查。
  const response = await fetch(url, {
    method: 'GET',
    headers: { accept: 'application/octet-stream' },
    redirect: 'error',
    signal: AbortSignal.timeout(PIECE_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`分片请求失败 HTTP ${response.status}`)
  const header = (response.headers.get('x-piece-sha256') ?? '').trim().toLowerCase()
  if (!header) throw new Error('分片响应缺少 x-piece-sha256，无法确认来源')
  if (header !== expected) throw new Error(`x-piece-sha256 ${header.slice(0, 12)}… 与清单 ${expected.slice(0, 12)}… 不一致`)
  const body = await readPieceBody(response, length)
  if (body.byteLength !== length) throw new Error(`分片长度 ${body.byteLength} 字节，与清单期望的 ${length} 字节不符`)
  const actual = createHash('sha256').update(body).digest('hex')
  if (actual !== expected) throw new Error(`分片内容摘要 ${actual.slice(0, 12)}… 与清单 ${expected.slice(0, 12)}… 不一致`)
  return body
}

/**
 * 拼出一片的请求地址。记录来自 DHT，`piecePath` 不以 `/` 开头时可用
 * `@host` 之类的写法改掉 URL 的主机，因此拼完必须核对 origin 仍是发布者端点。
 */
function pieceUrlOf(endpoint: string, piecePath: string, index: number): string {
  const url = new URL(`${endpoint}${piecePath.replace(/\{index\}/g, String(index))}`)
  if (url.origin !== new URL(endpoint).origin) throw new Error(`分片地址 ${piecePath.slice(0, 80)} 越出了发布者主机`)
  return url.href
}

/** 带重试地取一片；连续失败 {@link PIECE_RETRIES} 次后抛可行动错误。 */
async function fetchVerifiedPiece(url: string, expected: string, length: number, index: number): Promise<Buffer> {
  let reason = ''
  for (let attempt = 0; attempt <= PIECE_RETRIES; attempt += 1) {
    try {
      return await requestPiece(url, expected, length)
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error)
    }
  }
  throw new Error(`网络分片 ${index} 下载失败（已重试 ${PIECE_RETRIES} 次）：${reason}；请稍后重试或换一个发布者`)
}

/**
 * 资产服务：一个实例持有旧库连接、云盘与做种状态。
 * `p2p` 为 null 表示公共服务未挂载，此时本地台账照常工作，只有网络搜索与做种发布不可用。
 */
export class AssetsService {
  private constructor(
    private readonly drive: DriveStore,
    private readonly p2p: P2PService | null,
    private readonly migration: MigrationReport | null,
    private readonly workspaceOf: WorkspaceResolver,
  ) {}

  /** 插件退出时释放库句柄，让数据目录可以被删除或备份。 */
  dispose(): void {
    const store = this.drive.store as DriveSqliteStore
    try { store.db.close() } catch { /* 已关闭或未打开 */ }
  }

  /** 建出服务并完成首次迁移与做种恢复。 */
  static async create(ctx: Context, publicBase: PublicBase): Promise<AssetsService> {
    const root = assetsRoot()
    await mkdir(root, { recursive: true })
    const { DatabaseSync } = await import('node:sqlite')
    const db = new DatabaseSync(join(root, 'assets.sqlite'))
    db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON')
    // 内容寻址文件表；小世界原由 migrations 建表，迁入后由本服务持有 schema。
    db.exec('CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL, ref_count INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS files_sha ON files(sha256);')
    const store = { db, transaction: <T>(work: () => T): T => { db.exec('BEGIN'); try { const value = work(); db.exec('COMMIT'); return value } catch (error) { db.exec('ROLLBACK'); throw error } } }
    const files = await new FileStore(join(root, 'files'), store).init()
    const p2p = (ctx.get('awbotdshP2P') as P2PService | undefined) ?? null
    const drive = new DriveStore({
      store,
      files,
      p2pCore: { fetchPieceSource, FilePieceSink, PieceScheduler, validateManifest },
      baseUrl: () => publicBase.baseUrl(),
      findPeers: async ({ fileSha256 }: { fileSha256: string }) => (p2p ? await p2p.findAssets(fileSha256) : []),
      onSeeded: async () => { if (p2p) await this.publishSeedable(p2p, drive) },
    })
    drive.init()

    // 迁移是尽力而为：旧库损坏或正被占用时记录警告，服务照常启动，下次启动重试。
    let migration: MigrationReport | null = null
    try {
      migration = await this.runMigration(db, root)
    } catch (error) {
      ctx.logger.warn(`数字资产迁移未完成，下次启动重试：${error instanceof Error ? error.message : String(error)}`)
    }
    const service = new AssetsService(drive, p2p, migration, AssetsService.workspaceResolver(ctx))
    if (p2p) await this.publishSeedable(p2p, drive).catch((error: unknown) => {
      ctx.logger.warn(`数字资产做种记录发布失败：${error instanceof Error ? error.message : String(error)}`)
    })
    return service
  }

  /** 会话工作区解析器：没有 workspace-files 服务或会话不可用时返回 undefined。 */
  private static workspaceResolver(ctx: Context): WorkspaceResolver {
    const workspaces = ctx.get('workspaceFiles') as WorkspaceFilesLike | undefined
    return async (sessionId: string) => {
      if (!workspaces) return undefined
      try {
        const scope = await workspaces.scopeOf(sessionId)
        return scope?.workspaceRoot || undefined
      } catch {
        return undefined
      }
    }
  }

  /** 首次启动的迁移：旧库存在才执行；迁移标记让重跑成为空操作。 */
  private static async runMigration(db: import('./assets/migrate.ts').MigrationTarget['db'], root: string): Promise<MigrationReport | null> {
    const legacyDir = legacyWorldDir()
    const legacyDb = join(legacyDir, 'world.sqlite')
    if (!existsSync(legacyDb)) return null
    // 先复制一份源库再迁移：迁移过程中源库仍被小世界插件使用，直接读写会撞锁。
    const work = join(root, 'migration-source.sqlite')
    await copyFile(legacyDb, work)
    for (const suffix of ['-wal', '-shm']) if (existsSync(`${legacyDb}${suffix}`)) await copyFile(`${legacyDb}${suffix}`, `${work}${suffix}`)
    try {
      const { DatabaseSync } = await import('node:sqlite')
      return await migrateSmallWorldAssets({
        db,
        objectRoot: join(root, 'files'),
        markerFile: join(root, 'migration.json'),
        openSource: file => new DatabaseSync(file),
        sourceObjectRoot: join(legacyDir, 'files'),
      }, work)
    } finally {
      await rm(work, { force: true }).catch(() => undefined)
      await rm(`${work}-wal`, { force: true }).catch(() => undefined)
      await rm(`${work}-shm`, { force: true }).catch(() => undefined)
    }
  }

  /** 把可做种的分享声明为资产记录（含展示名，供 DHT 名称索引搜索）；同一文件只发最高版本。 */
  private static async publishSeedable(p2p: P2PService, drive: DriveStore): Promise<void> {
    const seedable = (drive as unknown as DriveStoreLike).seedableShares()
    const latest = new Map<string, SeedableShare>()
    for (const entry of seedable) {
      const current = latest.get(entry.fileSha256)
      if (!current || current.version < entry.version) latest.set(entry.fileSha256, entry)
    }
    for (const entry of latest.values()) {
      let shareId = entry.shareId
      let manifest: unknown
      try {
        const info = await drive.networkManifest({ fileSha256: entry.fileSha256, version: entry.version }) as {
          manifest?: unknown
          shareId?: string
        }
        manifest = info.manifest
        if (info.shareId) shareId = info.shareId
      } catch {
        // 没有有效的公开做种分享就不发布记录，避免网络上的“假资产”。
        continue
      }
      // 本包的 P2P 记录结构只把 manifest/piecePath 当作业务附加字段原样签名，
      // 因此随 `extra` 一起发布；对端 `findAssets` 会把它们提升回记录顶层。
      await p2p.publishAsset({
        fileSha256: entry.fileSha256,
        version: entry.version,
        size: entry.size,
        pieces: entry.pieces,
        pieceSize: entry.pieceSize,
        endpoint: (drive as unknown as DriveStoreLike).baseUrl(),
        name: entry.name,
        extra: {
          shareId,
          ...(manifest ? { manifest } : {}),
          piecePath: `/api/drive/network/piece/${encodeURIComponent(shareId)}/${entry.version}/{index}`,
        },
      })
    }
  }

  /** 公开分享页：条目、版本与元数据。 */
  sharePage(token: string): ReturnType<DriveStore['publicSharePage']> {
    return this.drive.publicSharePage(token)
  }

  /** 公开分享的清单信息（旧 `/api/drive/share/<token>` 的兼容面）；不回显分享票据的任何摘要。 */
  shareInfo(token: string): Record<string, unknown> {
    const page = this.drive.publicSharePage(token) as SharePageFields
    return {
      item: { name: page.item.name, mime: page.item.mime },
      version: { version: page.version.version, sha256: this.fileShaOf(page.version.file_id), size: page.version.size },
      manifest: page.version.manifest_json ? JSON.parse(page.version.manifest_json) : null,
    }
  }

  /** 公开分片：按有效分享返回一片字节及其摘要。 */
  publicPiece(token: string, version: number, index: number): Promise<{ body: Buffer; sha256: string }> {
    return this.drive.publicPiece(token, version, index)
  }

  /**
   * 按公开做种分享 ID 取分片；只服务 allow_p2p 且未撤销/未过期的分享。
   *
   * 本包的 `DriveStore` 只按分享 token 提供分片，这里用分享 ID 反查内容摘要，
   * 再经 `seedManifest`（同一套做种闸门）取清单与文件行，协议仍保持
   * `/api/drive/network/piece/<share>/<version>/<index>` 不变。
   */
  async networkPiece(shareId: string, version: number, index: number): Promise<{ body: Buffer; sha256: string }> {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(shareId)) throw new Error('分享 ID 无效')
    if (!Number.isInteger(version) || version <= 0) throw new Error('version 必须是正整数')
    if (!Number.isInteger(index) || index < 0) throw new Error('index 必须是非负整数')
    const store = this.drive.store as DriveSqliteStore
    const row = store.db.prepare(
      `SELECT f.sha256 AS sha256 FROM drive_shares s
         JOIN drive_items i ON i.id = s.item_id
         JOIN drive_versions v ON v.item_id = s.item_id AND v.version = s.version
         JOIN files f ON f.id = v.file_id
        WHERE s.id = ? AND s.version = ? AND s.allow_p2p = 1 AND s.encrypted = 0
          AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?)
          AND i.trashed_at IS NULL
        LIMIT 1`,
    ).get(shareId, version, (this.drive as unknown as DriveStoreLike).clock()) as { sha256?: string } | undefined
    if (!row?.sha256) throw new Error('该分享未开放 P2P 做种或已失效')
    const seeded = await (this.drive as unknown as DriveStoreLike).seedManifest(row.sha256, version)
    const manifest = seeded.manifest as { size: number; pieceSize: number; pieces: string[] }
    if (index >= manifest.pieces.length) throw new Error('分片序号超出清单范围')
    const start = index * manifest.pieceSize
    const length = Math.min(manifest.pieceSize, manifest.size - start)
    const handle = await open(await (this.drive.files as DriveFilesLike).pathFor(seeded.fileId), 'r')
    try {
      const buffer = Buffer.alloc(length)
      // 一次 read 可能只返回部分字节；读满清单长度才敢按清单摘要对外声明。
      let offset = 0
      while (offset < length) {
        const { bytesRead } = await handle.read(buffer, offset, length - offset, start + offset)
        if (bytesRead === 0) throw new Error(`分片 ${index} 读取不完整：清单期望 ${length} 字节，实际只有 ${offset} 字节`)
        offset += bytesRead
      }
      const sha256 = manifest.pieces[index]
      if (!sha256) throw new Error('分片清单缺少该分片摘要')
      return { body: buffer, sha256 }
    } finally {
      await handle.close()
    }
  }

  /** DHT 搜索命中的下载入口：返回清单与一小时有效的分片 token（仅可做种的公开分享）。 */
  networkManifest(input: Record<string, unknown>): Promise<unknown> {
    return this.drive.networkManifest(input)
  }

  /**
   * 网络资产下载：按 `fileSha256` 取 DHT 记录，逐片校验后写入插件下载目录。
   *
   * 协议：记录里的 `piecePath` 是 `{index}` 占位模板，每片请求 `${endpoint}${piecePath}`；
   * 响应必须带与清单一致的 `x-piece-sha256`，且内容摘要与长度都要对得上。
   * 单片失败重试 {@link PIECE_RETRIES} 次；整包摘要与 `fileSha256` 不一致时删除半成品。
   * 写入先落 `.part` 临时文件，校验通过才原子改名到目标路径，避免留下可误用的残缺文件。
   */
  async networkDownload(input: NetworkDownloadInput): Promise<NetworkDownloadResult> {
    const fileSha256 = networkDigest(input.fileSha256)
    if (!this.p2p) throw new Error('网络资产下载需要 P2P 公共服务（awbotdshP2P）：请先在设置里启用共享大数据网络')
    const version = networkVersion(input.version)
    const records = await this.p2p.findAssets(fileSha256, version) as NetworkRecord[]
    const source = pickNetworkSource(records)
    const destination = await this.networkDestination(input.destination, source.name, fileSha256)
    await mkdir(dirname(destination), { recursive: true })
    const partial = join(dirname(destination), `.${basename(destination)}.${process.pid.toString(36)}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 8)}.part`)
    const digest = createHash('sha256')
    let bytes = 0
    const handle = await open(partial, 'wx', 0o600)
    try {
      for (let index = 0; index < source.manifest.pieces.length; index += 1) {
        const expected = source.manifest.pieces[index]
        if (!expected) throw new Error(`分片清单缺少第 ${index} 片摘要`)
        const url = pieceUrlOf(source.endpoint, source.piecePath, index)
        const body = await fetchVerifiedPiece(url, expected, pieceLength(source.manifest, index), index)
        digest.update(body)
        await handle.write(body)
        bytes += body.byteLength
      }
    } catch (error) {
      await handle.close().catch(() => undefined)
      await rm(partial, { force: true }).catch(() => undefined)
      throw error
    }
    await handle.close()
    const sha256 = digest.digest('hex')
    if (bytes !== source.manifest.size || sha256 !== fileSha256) {
      await rm(partial, { force: true }).catch(() => undefined)
      throw new Error(`网络资产整体校验失败：清单 ${source.manifest.size} 字节 / ${fileSha256.slice(0, 12)}…，实际 ${bytes} 字节 / ${sha256.slice(0, 12)}…；已删除半成品`)
    }
    try {
      await rename(partial, destination)
    } catch (error) {
      await rm(partial, { force: true }).catch(() => undefined)
      throw error
    }
    return { path: destination, sha256, bytes, pieces: source.manifest.pieces.length, endpoint: source.endpoint }
  }

  /**
   * 网络下载目标：只允许插件下载目录（`downloads/` 与 `assets/downloads/` 两个历史落点）；
   * 省略时按记录名或摘要取一个安全文件名。
   */
  private async networkDestination(value: unknown, name: string, sha256: string): Promise<string> {
    const root = join(pluginRoot(), DOWNLOADS_DIR)
    await mkdir(root, { recursive: true })
    const base = await realpath(root)
    const fallback = `network-${sha256.slice(0, 16)}.bin`
    if (value === undefined || value === null || value === '') return join(base, safeFileName(name, fallback))
    if (typeof value !== 'string' || value.includes('\0')) throw new Error('destination 必须是文件路径')
    const canonical = await canonicalTarget(resolve(value))
    const roots = [base]
    const assetRoot = await realpath(join(assetsRoot(), DOWNLOADS_DIR)).catch(() => null)
    if (assetRoot) roots.push(assetRoot)
    if (!roots.some(candidate => withinRoot(candidate, canonical))) throw new Error('网络资产只能下载到插件下载目录')
    if (roots.includes(canonical) || await isDirectory(canonical)) return join(canonical, safeFileName(name, fallback))
    return canonical
  }

  /** 公开下载：消耗一次下载计数并打开内容流。 */
  async openShareDownload(token: string): Promise<{ stream: NodeJS.ReadableStream; size: number; name: string }> {
    const resolved = this.drive.consumeShare(token) as ConsumedShareFields
    const filePath = await (this.drive.files as DriveFilesLike).pathFor(resolved.version.file_id)
    const { createReadStream, statSync } = await import('node:fs')
    const size = statSync(filePath).size
    return { stream: createReadStream(filePath), size, name: resolved.item.name }
  }

  /** 文件行的内容摘要，供分享信息回显。 */
  private fileShaOf(fileId: string): string {
    const store = this.drive.store as DriveSqliteStore
    const row = store.db.prepare('SELECT sha256 FROM files WHERE id=?').get(fileId) as { sha256?: string } | undefined
    return row?.sha256 ?? ''
  }

  /** 面板与 Agent 的统一动作入口；只有表内动作会转发给云盘，文件路径另行限定目录。 */
  async dispatch(action: string, input: Record<string, unknown>): Promise<unknown> {
    if (action === 'search') return  this.drive.search(input)
    if (action === 'network-search') return await this.networkSearch(input)
    if (action === 'migration') return this.migration
    if (action === 'seedable') return  (this.drive as unknown as DriveStoreLike).seedableShares()
    if (action === 'import-base64') return await this.importBase64(input)
    if (action === 'share') {
      const share =  (this.drive as unknown as DriveStoreLike).createShare(input)
      if (this.p2p) await AssetsService.publishSeedable(this.p2p, this.drive)
      return share
    }
    if (action === 'peers') {
      const fileSha256 = typeof input.fileSha256 === 'string' ? input.fileSha256 : ''
      return this.p2p ? await this.p2p.findAssets(fileSha256) : []
    }
    if (!DRIVE_ACTIONS.has(action)) throw new Error(`不支持的数字资产操作：${action.slice(0, 40)}`)
    if (action === 'networkDownload') {
      return await this.networkDownload({
        fileSha256: typeof input.fileSha256 === 'string' ? input.fileSha256 : '',
        ...(input.version === undefined || input.version === null || input.version === '' ? {} : { version: Number(input.version) }),
        ...(typeof input.destination === 'string' && input.destination ? { destination: input.destination } : {}),
      })
    }
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId : ''
    if (action === 'importFile' || action === 'addVersion') {
      const sourcePath = await this.resolveSourcePath(input.sourcePath, sessionId)
      return await this.driveAction(action, { ...input, sourcePath })
    }
    if (action === 'downloadShare' || action === 'downloadRemote') {
      const destination = await this.resolveDestination(input.destination, sessionId)
      return await this.driveAction(action, destination ? { ...input, destination } : input)
    }
    return await this.driveAction(action, input)
  }

  /** 允许作为导入源的目录：临时上传目录、插件下载目录与会话工作区。 */
  private async allowedSourceRoots(sessionId: string): Promise<string[]> {
    const roots = [join(assetsRoot(), UPLOAD_TMP_DIR), join(pluginRoot(), DOWNLOADS_DIR)]
    const workspace = sessionId ? await this.workspaceOf(sessionId) : undefined
    if (workspace) roots.push(workspace)
    return roots
  }

  /** 允许落盘的目录：插件下载目录、资产下载目录与会话工作区。 */
  private async allowedDestinationRoots(sessionId: string): Promise<string[]> {
    const roots = [join(pluginRoot(), DOWNLOADS_DIR), join(assetsRoot(), DOWNLOADS_DIR)]
    const workspace = sessionId ? await this.workspaceOf(sessionId) : undefined
    if (workspace) roots.push(workspace)
    return roots
  }

  /** 解析并校验导入源：realpath 后必须落在允许目录内。 */
  private async resolveSourcePath(value: unknown, sessionId: string): Promise<string> {
    if (typeof value !== 'string' || !value || value.includes('\0')) throw new Error('sourcePath is required')
    const target = await realpath(value).catch(() => {
      throw new Error('源文件不存在或不可读')
    })
    for (const root of await this.allowedSourceRoots(sessionId)) {
      const base = await realpath(root).catch(() => null)
      if (base && withinRoot(base, target)) return target
    }
    throw new Error('只能导入临时上传目录、下载目录或会话工作区里的文件')
  }

  /** 解析并校验下载目标：目录可以尚不存在，但其最近存在的祖先进 realpath 后仍须在允许目录内。 */
  private async resolveDestination(value: unknown, sessionId: string): Promise<string | undefined> {
    if (value === undefined || value === null || value === '') return undefined
    if (typeof value !== 'string' || value.includes('\0')) throw new Error('destination 必须是文件路径')
    const canonical = await canonicalTarget(resolve(value))
    for (const root of await this.allowedDestinationRoots(sessionId)) {
      await mkdir(root, { recursive: true }).catch(() => undefined)
      const base = await realpath(root).catch(() => null)
      if (base && withinRoot(base, canonical)) return canonical
    }
    throw new Error('只能下载到下载目录或会话工作区')
  }

  /** 网络数据资产搜索：按标题/描述/标签过滤本机索引，再列出可做种的 DHT 记录。 */
  private async networkSearch(input: Record<string, unknown>): Promise<unknown> {
    const query = typeof input.query === 'string' ? input.query : ''
    const local =  this.drive.search({ query, limit: 50 }) as { items?: Array<Record<string, unknown>> }
    const sha = typeof input.fileSha256 === 'string' ? input.fileSha256 : ''
    let remote: unknown[] = []
    const wantedVersion = typeof input.version === 'number' ? input.version : undefined
    if (this.p2p) {
      // 查询串本身是 64 位十六进制时先按哈希精确查找，未命中再走名称索引。
      if (/^[0-9a-f]{64}$/i.test(query)) {
        remote = await this.p2p.findAssets(query, wantedVersion)
        if (!remote.length) remote = await this.p2p.searchAssets(query, 50)
      } else if (query) remote = await this.p2p.searchAssets(query, 50)
      else if (sha) remote = await this.p2p.findAssets(sha, wantedVersion)
    }
    return { local: local.items ?? [], remote }
  }

  /** 面板上传：base64 落到临时文件后按内容寻址导入，再删临时文件。 */
  private async importBase64(input: Record<string, unknown>): Promise<unknown> {
    const encoded = typeof input.base64 === 'string' ? input.base64 : ''
    if (!encoded) throw new Error('base64 is required')
    if (encoded.length > 70 * 1024 * 1024) throw new Error('file is too large')
    const bytes = Buffer.from(encoded, 'base64')
    if (!bytes.length) throw new Error('file is empty')
    const tempDir = join(assetsRoot(), 'tmp')
    await mkdir(tempDir, { recursive: true })
    const temp = join(tempDir, `import-${Date.now()}-${Math.random().toString(16).slice(2)}.bin`)
    const { writeFile } = await import('node:fs/promises')
    await writeFile(temp, bytes, { mode: 0o600 })
    try {
      return await this.drive.importFile({ ...input, sourcePath: temp })
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
  }

  /** 其余动作直接交给 DriveStore 的同名方法。 */
  private async driveAction(action: string, input: Record<string, unknown>): Promise<unknown> {
    const target = this.drive as unknown as Record<string, (value: Record<string, unknown>) => unknown>
    const method = target[action]
    if (typeof method !== 'function') throw new Error(`不支持的数字资产操作：${action.slice(0, 40)}`)
    return await method.call(this.drive, input)
  }
}
