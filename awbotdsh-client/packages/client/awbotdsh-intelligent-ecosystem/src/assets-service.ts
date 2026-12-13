/**
 * 数字资产宿主服务：云盘台账、做种与 P2P 资产记录、以及旧小世界数据的迁移。
 *
 * - 台账与 blob 在 `$DSH_HOME/awbotdsh-intelligent-work/assets/`，由 {@link DriveStore} 与 FileStore 持有。
 * - P2P 资产记录走本插件的公共服务 `awbotdshP2P`（无母机：自签记录、纯 DHT 发现、互惠账本）。
 * - 首次启动把旧小世界 `world.sqlite` 的云盘数据直接迁入并删除源数据（所有者决定）。
 * @module @aipdd/dsh-awbotdsh-intelligent-work/assets/service
 */
import { existsSync } from 'node:fs'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { pluginRoot } from './settings.ts'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import * as p2pCore from '@deepseek-ai/dsh-p2p-core'
import { DriveStore } from './assets/drive.js'
import { FileStore } from './assets/files.js'
import { migrateSmallWorldAssets, type MigrationReport } from './assets/migrate.ts'
import type { P2PService } from './p2p/service.ts'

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

/**
 * 资产服务：一个实例持有旧库连接、云盘与做种状态。
 * `p2p` 为 null 表示公共服务未挂载，此时本地台账照常工作，只有网络搜索与做种发布不可用。
 */
export class AssetsService {
  private constructor(
    private readonly drive: DriveStore,
    private readonly p2p: P2PService | null,
    private readonly migration: MigrationReport | null,
  ) {}

  /** 插件退出时释放库句柄，让数据目录可以被删除或备份。 */
  dispose(): void {
    try { this.drive.store.db.close() } catch { /* 已关闭或未打开 */ }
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
      p2pCore,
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
    const service = new AssetsService(drive, p2p, migration)
    if (p2p) await this.publishSeedable(p2p, drive).catch((error: unknown) => {
      ctx.logger.warn(`数字资产做种记录发布失败：${error instanceof Error ? error.message : String(error)}`)
    })
    return service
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
    const seedable = drive.seedableShares() as Array<{ fileSha256: string; version: number; size: number; pieces: number; pieceSize: number; shareId: string; name: string }>
    const latest = new Map<string, typeof seedable[number]>()
    for (const entry of seedable) {
      const current = latest.get(entry.fileSha256)
      if (!current || current.version < entry.version) latest.set(entry.fileSha256, entry)
    }
    for (const entry of latest.values()) {
      await p2p.publishAsset({
        fileSha256: entry.fileSha256,
        version: entry.version,
        size: entry.size,
        pieces: entry.pieces,
        pieceSize: entry.pieceSize,
        endpoint: drive.baseUrl(),
        name: entry.name,
        extra: { shareId: entry.shareId },
      })
    }
  }

  /** 公开分享页：条目、版本与元数据。 */
  sharePage(token: string): ReturnType<DriveStore['publicSharePage']> {
    return this.drive.publicSharePage(token)
  }

  /** 公开分享的清单信息（旧 `/api/drive/share/<token>` 的兼容面）。 */
  shareInfo(token: string): Record<string, unknown> {
    const page = this.drive.publicSharePage(token)
    return {
      item: { name: page.item.name, mime: page.item.mime },
      version: { version: page.version.version, sha256: this.fileShaOf(page.version.file_id), size: page.version.size },
      manifest: page.version.manifest_json ? JSON.parse(page.version.manifest_json as string) : null,
      token_hash: page.share.token_hash,
    }
  }

  /** 公开分片：按有效分享返回一片字节及其摘要。 */
  publicPiece(token: string, version: number, index: number): Promise<{ body: Buffer; sha256: string }> {
    return this.drive.publicPiece(token, version, index)
  }

  /** DHT 搜索命中的下载入口：返回清单与一小时有效的分片 token（仅可做种的公开分享）。 */
  networkManifest(input: Record<string, unknown>): Promise<unknown> {
    return this.drive.networkManifest(input)
  }

  /** 公开下载：消耗一次下载计数并打开内容流。 */
  async openShareDownload(token: string): Promise<{ stream: NodeJS.ReadableStream; size: number; name: string }> {
    const resolved = this.drive.consumeShare(token)
    const filePath = await this.drive.files.pathFor(resolved.version.file_id)
    const { createReadStream, statSync } = await import('node:fs')
    const size = statSync(filePath).size
    return { stream: createReadStream(filePath), size, name: resolved.item.name }
  }

  /** 文件行的内容摘要，供分享信息回显。 */
  private fileShaOf(fileId: string): string {
    const row = this.drive.store.db.prepare('SELECT sha256 FROM files WHERE id=?').get(fileId) as { sha256?: string } | undefined
    return row?.sha256 ?? ''
  }

  /** 面板与 Agent 的统一动作入口。 */
  async dispatch(action: string, input: Record<string, unknown>): Promise<unknown> {
    if (action === 'search') return await this.drive.search(input)
    if (action === 'network-search') return await this.networkSearch(input)
    if (action === 'migration') return this.migration
    if (action === 'seedable') return await this.drive.seedableShares()
    if (action === 'import-base64') return await this.importBase64(input)
    if (action === 'share') {
      const share = await this.drive.createShare(input)
      if (this.p2p) await AssetsService.publishSeedable(this.p2p, this.drive)
      return share
    }
    if (action === 'peers') {
      const fileSha256 = typeof input.fileSha256 === 'string' ? input.fileSha256 : ''
      return this.p2p ? await this.p2p.findAssets(fileSha256) : []
    }
    return await this.driveAction(action, input)
  }

  /** 网络数据资产搜索：按标题/描述/标签过滤本机索引，再列出可做种的 DHT 记录。 */
  private async networkSearch(input: Record<string, unknown>): Promise<unknown> {
    const query = typeof input.query === 'string' ? input.query : ''
    const local = await this.drive.search({ query, limit: 50 }) as { items?: Array<Record<string, unknown>> }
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
