/**
 * 把小世界旧 `world.sqlite` 里的数字云盘台账迁入智慧分析。
 *
 * 按所有者决定「直接迁移并删除」：先复制行与内容 blob，校验条目数、sha256 与分享 token，
 * 全部通过后才递减小世界的文件引用并删除已迁移的云盘行与 blob；任一步失败都保留旧数据不动。
 * 迁移标记记录源库指纹，重跑是空操作。小世界内容附件引用的文件不在此范围。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/assets/migrate
 */
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'

/** 迁移依赖的最小存储面；由 DriveStore 的内部存储提供。 */
export interface MigrationTarget {
  /** 目标 SQLite 连接（node:sqlite DatabaseSync 形状）。 */
  db: {
    exec(sql: string): void
    prepare(sql: string): {
      all(...params: unknown[]): unknown[]
      get(...params: unknown[]): unknown
      run(...params: unknown[]): unknown
    }
    close(): void
  }
  /** 目标内容寻址目录（blob 以 sha256 命名）。 */
  objectRoot: string
  /** 迁移标记文件。 */
  markerFile: string
  /** 打开源库（只读语义由调用方保证：复制一份再迁移）。 */
  openSource(file: string): MigrationTarget['db']
  /** 源 blob 根目录（小世界 `files/objects/<sha256>`）。 */
  sourceObjectRoot: string
}

/** 迁移结果：每一步的计数都可对账。 */
export interface MigrationReport {
  /** 是否执行了迁移；false 表示已迁移过或源库没有云盘数据。 */
  migrated: boolean
  folders: number
  items: number
  versions: number
  shares: number
  metadata: number
  tags: number
  files: number
  /** 删除或递减的源文件引用数。 */
  sourceRefsReleased: number
  /** 删除的源 blob 数。 */
  sourceBlobsRemoved: number
}

const TABLES = ['drive_folders', 'drive_items', 'drive_versions', 'drive_shares', 'drive_metadata', 'drive_item_tags', 'p2p_assets'] as const
const MARKER_VERSION = 1

interface Marker { version: number; source: string; at: string; report: MigrationReport }

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function readMarker(file: string): Promise<Marker | null> {
  try { return JSON.parse(await readFile(file, 'utf8')) as Marker } catch { return null }
}

async function writeMarker(file: string, marker: Marker): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  await writeFile(temp, `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o600 })
  await rename(temp, file)
}

/**
 * 源库指纹：路径 + 当前云盘条目数。
 * 迁移成功后条目数为 0，标记里记的正是这个迁移后状态：重跑时指纹相等即为空操作；
 * 若旧库后来又出现云盘条目（数量不同），会重新迁移。
 */
function fingerprint(source: string, db: MigrationTarget['db']): string {
  const items = ((db.prepare('SELECT COUNT(*) AS n FROM drive_items').get() as { n?: number } | undefined)?.n ?? 0)
  return `${source}:${items}`
}

/**
 * 执行迁移。
 * @param target - 目标库、blob 目录、标记文件与源库读取面。
 * @param sourceDb - 源 `world.sqlite` 路径（调用方先复制到临时位置再传入）。
 * @returns 迁移报告。
 */
export async function migrateSmallWorldAssets(target: MigrationTarget, sourceDb: string): Promise<MigrationReport> {
  const empty: MigrationReport = {
    migrated: false, folders: 0, items: 0, versions: 0, shares: 0, metadata: 0, tags: 0, files: 0,
    sourceRefsReleased: 0, sourceBlobsRemoved: 0,
  }
  const src = target.openSource(sourceDb)
  try {
    const hasDrive = (src.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='drive_items'").get() as { name?: string } | undefined)?.name === 'drive_items'
    if (!hasDrive) return empty
    const marker = await readMarker(target.markerFile)
    if (marker?.source === fingerprint(sourceDb, src)) return { ...marker.report, migrated: false }

    // 目标表由 DriveStore.init 建好；源表逐行复制，保留原 id 与 sha256。
    const counts: Record<string, number> = {}
    for (const table of TABLES) {
      const exists = (src.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table) as { name?: string } | undefined)?.name === table
      if (!exists) { counts[table] = 0; continue }
      const rows = src.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]
      for (const row of rows) {
        const columns = Object.keys(row)
        target.db.prepare(`INSERT OR REPLACE INTO ${table}(${columns.join(',')}) VALUES(${columns.map(() => '?').join(',')})`)
          .run(...columns.map(column => row[column] as never))
      }
      counts[table] = rows.length
    }

    // 云盘版本引用的文件行与 blob：复制文件文本内容，校验 sha256 后写入目标。
    const fileRows = src.prepare(
      'SELECT DISTINCT f.* FROM files f WHERE f.id IN (SELECT file_id FROM drive_versions)',
    ).all() as Array<{ id: string; path: string; sha256: string; size: number; mime: string; ref_count: number; created_at: number }>
    for (const file of fileRows) {
      const bytes = await readFile(join(target.sourceObjectRoot, file.path))
      if (sha256(bytes) !== file.sha256) throw new Error(`源文件校验失败：${file.path}`)
      const destination = join(target.objectRoot, 'objects', file.sha256)
      await mkdir(dirname(destination), { recursive: true })
      await copyFile(join(target.sourceObjectRoot, file.path), destination)
      target.db.prepare('INSERT OR REPLACE INTO files(id,path,sha256,size,mime,ref_count,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(file.id, `objects/${file.sha256}`, file.sha256, file.size, file.mime, file.ref_count, file.created_at)
    }

    // 校验：条目数与每个内容的 sha256、分享 token 哈希一致才允许删除源数据。
    const verify = (): void => {
      for (const table of TABLES) {
        const srcCount = ((src.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n?: number } | undefined)?.n ?? 0)
        const dstCount = ((target.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n?: number } | undefined)?.n ?? 0)
        if (srcCount > dstCount) throw new Error(`迁移校验失败：${table} 源 ${srcCount} 条，目标 ${dstCount} 条`)
      }
      const tokens = src.prepare('SELECT token_hash FROM drive_shares').all() as Array<{ token_hash: string }>
      for (const { token_hash } of tokens) {
        if (!target.db.prepare('SELECT 1 AS ok FROM drive_shares WHERE token_hash=?').get(token_hash)) throw new Error('迁移校验失败：分享 token 不一致')
      }
      const hashes = src.prepare('SELECT DISTINCT f.sha256 FROM files f WHERE f.id IN (SELECT file_id FROM drive_versions)').all() as Array<{ sha256: string }>
      for (const { sha256: hash } of hashes) {
        if (!target.db.prepare('SELECT 1 AS ok FROM files WHERE sha256=?').get(hash)) throw new Error('迁移校验失败：文件哈希不一致')
      }
    }
    verify()

    // 删除源：先递减 files.ref_count（归零才删行），再删云盘行；blob 只在无引用时删除。
    let sourceRefsReleased = 0
    let sourceBlobsRemoved = 0
    src.exec('PRAGMA foreign_keys=OFF')
    src.exec('BEGIN IMMEDIATE')
    try {
      for (const file of fileRows) {
        const row = src.prepare('SELECT ref_count FROM files WHERE id=?').get(file.id) as { ref_count: number } | undefined
        if (!row) continue
        if (row.ref_count > 1) {
          src.prepare('UPDATE files SET ref_count=ref_count-1 WHERE id=?').run(file.id)
        } else {
          src.prepare('DELETE FROM files WHERE id=?').run(file.id)
          await rm(join(target.sourceObjectRoot, file.path), { force: true })
          sourceBlobsRemoved += 1
        }
        sourceRefsReleased += 1
      }
      for (const table of TABLES) src.prepare(`DELETE FROM ${table}`).run()
      src.exec('COMMIT')
    } catch (error) {
      src.exec('ROLLBACK')
      throw error
    } finally {
      src.exec('PRAGMA foreign_keys=ON')
    }

    const report: MigrationReport = {
      migrated: true,
      folders: counts.drive_folders ?? 0,
      items: counts.drive_items ?? 0,
      versions: counts.drive_versions ?? 0,
      shares: counts.drive_shares ?? 0,
      metadata: counts.drive_metadata ?? 0,
      tags: counts.drive_item_tags ?? 0,
      files: fileRows.length,
      sourceRefsReleased,
      sourceBlobsRemoved,
    }
    // 记录迁移后的指纹（条目数为 0），重跑即命中空操作分支。
    await writeMarker(target.markerFile, {
      version: MARKER_VERSION, source: fingerprint(sourceDb, src), at: new Date().toISOString(), report,
    })
    return report
  } finally {
    src.close()
  }
}
