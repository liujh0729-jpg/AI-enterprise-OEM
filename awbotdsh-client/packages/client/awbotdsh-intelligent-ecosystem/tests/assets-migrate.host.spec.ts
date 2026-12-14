import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateSmallWorldAssets, type MigrationTarget } from '../src/assets/migrate.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      /* Windows 仍持有打开的库句柄时留给系统清理 */
    }
  }
})

function dir(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'insight-assets-')))
  roots.push(root)
  return root
}

const body = Buffer.from('hello asset')
const sha = createHash('sha256').update(body).digest('hex')

async function harness() {
  const root = dir()
  const sourceRoot = join(root, 'source-files')
  const objectRoot = join(root, 'target')
  mkdirSync(join(sourceRoot, 'objects'), { recursive: true })
  writeFileSync(join(sourceRoot, 'objects', sha), body)
  // 源库：云盘最小表集 + files 行
  const { DatabaseSync } = await import('node:sqlite')
  const source = new DatabaseSync(join(root, 'world.sqlite'))
  source.exec(`CREATE TABLE files(id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL, ref_count INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE drive_folders(id TEXT PRIMARY KEY, parent_id TEXT, name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE drive_items(id TEXT PRIMARY KEY, folder_id TEXT NOT NULL, file_id TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1, indexable INTEGER NOT NULL DEFAULT 0, index_token TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, trashed_at INTEGER);
CREATE TABLE drive_versions(item_id TEXT NOT NULL, version INTEGER NOT NULL, file_id TEXT NOT NULL, size INTEGER NOT NULL, manifest_json TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(item_id, version));
CREATE TABLE drive_shares(id TEXT PRIMARY KEY, item_id TEXT NOT NULL, version INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE, scope TEXT NOT NULL DEFAULT 'download', expires_at INTEGER, max_downloads INTEGER, downloads INTEGER NOT NULL DEFAULT 0, allow_p2p INTEGER NOT NULL DEFAULT 1, encrypted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, revoked_at INTEGER);
CREATE TABLE drive_metadata(item_id TEXT PRIMARY KEY, media_kind TEXT NOT NULL DEFAULT 'other', title TEXT, description TEXT, creator TEXT, album TEXT, category TEXT, year INTEGER, duration_ms INTEGER, season INTEGER, episode INTEGER, resolution TEXT, language TEXT, extra_json TEXT, updated_at INTEGER NOT NULL);
CREATE TABLE drive_item_tags(item_id TEXT NOT NULL, kind TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY(item_id, kind, tag));
CREATE TABLE p2p_assets(file_id TEXT NOT NULL, version INTEGER NOT NULL, size INTEGER NOT NULL, declared INTEGER NOT NULL DEFAULT 0, verified_at INTEGER, last_served_at INTEGER, priority INTEGER NOT NULL DEFAULT 100, PRIMARY KEY(file_id, version));`)
  source.prepare('INSERT INTO files VALUES(?,?,?,?,?,?,?)').run('f1', `objects/${sha}`, sha, body.length, 'text/plain', 1, 1)
  source.prepare('INSERT INTO drive_folders VALUES(?,?,?,?,?)').run('root', null, '我的云盘', 1, 1)
  source.prepare('INSERT INTO drive_items VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('i1', 'root', 'f1', 'a.txt', 'text/plain', body.length, 1, 0, null, 1, 1, null)
  source.prepare('INSERT INTO drive_versions VALUES(?,?,?,?,?,?)').run('i1', 1, 'f1', body.length, null, 1)
  source.prepare('INSERT INTO drive_shares VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('s1', 'i1', 1, 'tok', 'download', null, null, 0, 1, 0, 1, null)
  source.close()

  mkdirSync(objectRoot, { recursive: true })
  const targetDb = new DatabaseSync(join(root, 'target', 'assets.sqlite'))
  targetDb.exec(`CREATE TABLE files(id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL, ref_count INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
CREATE TABLE drive_folders(id TEXT PRIMARY KEY, parent_id TEXT, name TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE drive_items(id TEXT PRIMARY KEY, folder_id TEXT NOT NULL, file_id TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1, indexable INTEGER NOT NULL DEFAULT 0, index_token TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, trashed_at INTEGER);
CREATE TABLE drive_versions(item_id TEXT NOT NULL, version INTEGER NOT NULL, file_id TEXT NOT NULL, size INTEGER NOT NULL, manifest_json TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(item_id, version));
CREATE TABLE drive_shares(id TEXT PRIMARY KEY, item_id TEXT NOT NULL, version INTEGER NOT NULL, token_hash TEXT NOT NULL UNIQUE, scope TEXT NOT NULL DEFAULT 'download', expires_at INTEGER, max_downloads INTEGER, downloads INTEGER NOT NULL DEFAULT 0, allow_p2p INTEGER NOT NULL DEFAULT 1, encrypted INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, revoked_at INTEGER);
CREATE TABLE drive_metadata(item_id TEXT PRIMARY KEY, media_kind TEXT NOT NULL DEFAULT 'other', title TEXT, description TEXT, creator TEXT, album TEXT, category TEXT, year INTEGER, duration_ms INTEGER, season INTEGER, episode INTEGER, resolution TEXT, language TEXT, extra_json TEXT, updated_at INTEGER NOT NULL);
CREATE TABLE drive_item_tags(item_id TEXT NOT NULL, kind TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY(item_id, kind, tag));
CREATE TABLE p2p_assets(file_id TEXT NOT NULL, version INTEGER NOT NULL, size INTEGER NOT NULL, declared INTEGER NOT NULL DEFAULT 0, verified_at INTEGER, last_served_at INTEGER, priority INTEGER NOT NULL DEFAULT 100, PRIMARY KEY(file_id, version));`)
  const target: MigrationTarget = {
    db: targetDb,
    objectRoot,
    markerFile: join(root, 'target', 'migration.json'),
    openSource: file => new DatabaseSync(file),
    sourceObjectRoot: sourceRoot,
  }
  return { root, target, sourceDb: join(root, 'world.sqlite'), targetDb }
}

describe('migrateSmallWorldAssets', () => {
  it('moves rows and blobs, verifies, deletes the source, and is idempotent', async () => {
    const { target, sourceDb, targetDb } = await harness()
    const report = await migrateSmallWorldAssets(target, sourceDb)
    expect(report).toMatchObject({
      migrated: true,
      items: 1,
      versions: 1,
      shares: 1,
      files: 1,
      sourceRefsReleased: 1,
      sourceBlobsRemoved: 1,
    })
    const { DatabaseSync } = await import('node:sqlite')
    const source = new DatabaseSync(sourceDb)
    expect((source.prepare('SELECT COUNT(*) AS n FROM drive_items').get() as { n: number }).n).toBe(0)
    expect((source.prepare('SELECT COUNT(*) AS n FROM files').get() as { n: number }).n).toBe(0)
    source.close()
    expect((targetDb.prepare('SELECT token_hash FROM drive_shares').get() as { token_hash: string }).token_hash).toBe('tok')
    expect(readFileSync(join(target.objectRoot, 'objects', sha)).toString()).toBe('hello asset')
    const again = await migrateSmallWorldAssets(target, sourceDb)
    expect(again.migrated).toBe(false)
  })

  it('keeps a shared source file when its reference count is above one', async () => {
    const { target, sourceDb } = await harness()
    const { DatabaseSync } = await import('node:sqlite')
    const source = new DatabaseSync(sourceDb)
    source.prepare('UPDATE files SET ref_count=2').run()
    source.close()
    const report = await migrateSmallWorldAssets(target, sourceDb)
    expect(report.sourceBlobsRemoved).toBe(0)
    const reread = new DatabaseSync(sourceDb)
    expect((reread.prepare('SELECT ref_count FROM files').get() as { ref_count: number }).ref_count).toBe(1)
    reread.close()
  })
})
