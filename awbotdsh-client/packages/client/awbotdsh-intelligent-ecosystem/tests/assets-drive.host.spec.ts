/**
 * 数字云盘 DriveStore 的行为测试：由小世界 runtime 的 drive 测试移植，
 * 断言语义保持一致（文件夹/条目/版本、元数据与搜索、分享与回收、索引化、端到端分片下载）。
 */
/* oxlint-disable typescript/no-unsafe-member-access, typescript/no-unsafe-assignment */
/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unnecessary-type-assertion, typescript/no-unsafe-call */
// 移植自小世界 runtime 的 drive 测试，驱动未类型化的 vendored drive.mjs；声明面见 src/assets/drive.d.mts。
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DriveStore } from '../src/assets/drive.mjs'
import { FileStore } from '../src/assets/files.mjs'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) { try { await rm(root, { recursive: true, force: true }) } catch { /* Windows 句柄未释放时留给系统清理 */ } }
})

async function openStore(dir: string) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(dir, 'assets.sqlite'))
  db.exec('PRAGMA foreign_keys=ON')
  db.exec('CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL, ref_count INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS files_sha ON files(sha256);')
  return {
    db,
    transaction: <T>(work: () => T): T => {
      db.exec('BEGIN')
      try { const value = work(); db.exec('COMMIT'); return value } catch (error) { db.exec('ROLLBACK'); throw error }
    },
  }
}

async function fixture(options: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'insight-drive-'))
  roots.push(dir)
  const store = await openStore(dir)
  const files = await new FileStore(join(dir, 'files'), store).init()
  const drive = new DriveStore({ store, files, ...options })
  drive.init()
  return { dir, store, files, drive }
}

async function sourceFile(dir: string, name: string, content: string | Buffer): Promise<string> {
  const file = join(dir, name)
  await writeFile(file, content)
  return file
}

describe('drive folders, items and versions', () => {
  it('manages folders, imports, versions and quotas', async () => {
    const { dir, drive, store } = await fixture()
    const root = drive.root()
    expect(root.name).toBe('我的云盘')
    expect(() => drive.deleteFolder({ id: root.id })).toThrow(/root/)

    const docs = drive.createFolder({ name: '文档' })
    const child = drive.createFolder({ parentId: docs.id, name: '子目录' })
    expect(drive.folders(root.id)).toHaveLength(1)
    expect(drive.folders(docs.id)).toHaveLength(1)
    expect(drive.renameFolder({ id: child.id, name: '归档' }).name).toBe('归档')
    expect(() => drive.deleteFolder({ id: docs.id })).toThrow(/not empty/)
    expect(drive.deleteFolder({ id: child.id }).deleted).toBe(true)

    const source = await sourceFile(dir, 'notes.txt', 'hello cloud drive')
    const item = await drive.importFile({ sourcePath: source, folderId: docs.id, mime: 'text/plain' })
    expect(item.name).toBe('notes.txt')
    expect(item.version).toBe(1)
    expect(drive.list(docs.id)).toHaveLength(1)
    expect(drive.versions(item.id)).toHaveLength(1)

    const next = await sourceFile(dir, 'notes-v2.txt', 'hello cloud drive v2')
    const updated = await drive.addVersion({ itemId: item.id, sourcePath: next })
    expect(updated.version).toBe(2)
    expect(drive.versions(item.id)).toHaveLength(2)
    const manifest = { version: '2', size: 19, pieceSize: 16, pieces: [], root: '' }
    expect(JSON.parse(drive.setManifest(item.id, 2, manifest).manifest_json!).version).toBe('2')
    expect(drive.quota().bytes).toBeGreaterThan(0)
    expect(drive.stats().items).toBe(1)

    await drive.deleteItem(item.id)
    expect((store.db.prepare('SELECT COUNT(*) AS count FROM drive_items').get() as { count: number }).count).toBe(0)
    expect(drive.quota().files).toBe(0)
  })

  it('enforces share expiry, revocation and download limits', async () => {
    const { dir, drive, store } = await fixture()
    const source = await sourceFile(dir, 'share.txt', 'shared bytes')
    const item = await drive.importFile({ sourcePath: source })

    const created = drive.createShare({ itemId: item.id, maxDownloads: 1, allowP2P: true, encrypted: true })
    expect(created.allow_p2p).toBe(1)
    expect(drive.resolveShare(created.token).item.id).toBe(item.id)
    drive.consumeShare(created.token)
    expect(() => drive.resolveShare(created.token)).toThrow(/limit/)
    expect(drive.revokeShare(created.id).revoked).toBe(true)

    const expiring = drive.createShare({ itemId: item.id, expiresAt: Date.now() + 60_000 })
    store.db.prepare('UPDATE drive_shares SET expires_at=1 WHERE id=?').run(expiring.id)
    expect(() => drive.resolveShare(expiring.token)).toThrow(/expired/)
    expect(() => drive.resolveShare('missing-token')).toThrow(/not found/)
  })

  it('stores injected piece manifests for every version', async () => {
    const manifestOf = async (_filePath: string, version: number) => ({
      version: String(version), size: 3, pieceSize: 3, pieces: ['a'.repeat(64)], root: 'b'.repeat(64),
    })
    const { dir, drive } = await fixture({ manifestOf })
    const item = await drive.importFile({ sourcePath: await sourceFile(dir, 'manifest.bin', 'abc') })
    expect(JSON.parse(drive.versions(item.id)[0]!.manifest_json!).version).toBe('1')
    const updated = await drive.addVersion({ itemId: item.id, sourcePath: await sourceFile(dir, 'manifest-v2.bin', 'abcd') })
    expect(updated.version).toBe(2)
    const second = drive.versions(item.id).find((row: { version: number }) => row.version === 2)
    expect(JSON.parse(second!.manifest_json!).version).toBe('2')
  })
})

describe('drive metadata, search and lifecycle', () => {
  it('indexes metadata and answers search and facets', async () => {
    const { dir, drive } = await fixture()
    const music = await drive.importFile({
      sourcePath: await sourceFile(dir, 'song.mp3', 'music'), name: '夜曲.mp3', mime: 'audio/mpeg',
      metadata: { mediaKind: 'audio', title: '夜曲', creator: '测试艺人', album: '专辑', category: '音乐', year: 2005, genres: ['流行'], tags: ['经典'] },
    })
    const movie = await drive.importFile({
      sourcePath: await sourceFile(dir, 'movie.mkv', 'movie'), name: '剧集.mkv', mime: 'video/x-matroska',
      metadata: { mediaKind: 'video', title: '剧集', category: '电视剧', year: 2019, season: 1, episode: 1, genres: ['古装'] },
    })

    expect(drive.metadata(music.id).metadata!.title).toBe('夜曲')
    expect(drive.search({ query: '测试艺人' }).total).toBe(1)
    expect(drive.search({ genre: '古装' }).total).toBe(1)
    expect(drive.search({ mediaKind: 'video' }).total).toBe(1)
    expect(drive.search({ year: 2019 }).total).toBe(1)
    expect(drive.search({ tag: '经典' }).total).toBe(1)
    expect(drive.search({ query: '不存在' }).total).toBe(0)
    expect(drive.search({ sort: 'year', direction: 'desc' }).items[0]!.year).toBe(2019)

    const facets = drive.facets()
    expect(facets.media.find((entry: { value: string }) => entry.value === 'audio')!.count).toBe(1)

    drive.trashItem(movie.id)
    expect(drive.list(undefined)).toHaveLength(1)
    expect(drive.list(undefined, { trash: true })).toHaveLength(1)
    expect(drive.restoreItem(movie.id).trashed).toBe(false)
    expect(drive.declareAsset({ itemId: movie.id }).declared).toBe(1)
    expect(drive.assets()).toHaveLength(1)
  })

  it('connects indexable items to share tokens', async () => {
    const { dir, drive } = await fixture()
    const item = await drive.importFile({
      sourcePath: await sourceFile(dir, 'paper.txt', '分布式搜索白皮书正文'),
      mime: 'text/plain',
      metadata: { title: '分布式搜索白皮书', mediaKind: 'document', category: '技术文档' },
    })
    expect(drive.assetEntries()).toHaveLength(0)

    const indexed = drive.setIndexable({ itemId: item.id, indexable: true })
    expect(indexed.index_token).toBeTruthy()
    const entries = drive.assetEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0]!.kind).toBe('asset')
    expect(entries[0]!.entry).toBe(`/s/${indexed.index_token!}`)
    expect(drive.resolveShare(indexed.index_token!).item.id).toBe(item.id)

    const next = await drive.addVersion({ itemId: item.id, sourcePath: await sourceFile(dir, 'roadmap.md', '路线图正文'), mime: 'text/markdown' })
    expect(next.index_token).not.toBe(indexed.index_token)
    expect(() => drive.resolveShare(indexed.index_token!)).toThrow(/revoked/)
  })
})

describe('anonymous network manifest', () => {
  it('mints no credential and only reuses an existing public share', async () => {
    const { dir, drive, store } = await fixture()
    const item = await drive.importFile({ sourcePath: await sourceFile(dir, 'net.bin', 'network bytes'), mime: 'application/octet-stream' })
    // 无分享：拒绝，且不创建任何分享行。
    await expect(drive.networkManifest({ fileSha256: (store.db.prepare('SELECT sha256 FROM files WHERE id=?').get(item.file_id) as { sha256: string }).sha256 })).rejects.toThrow('no active public share')
    // 有公开分享：返回清单与 shareId，绝不返回 token。
    const share = drive.createShare({ itemId: item.id, allowP2P: true })
    const manifest = await drive.networkManifest({ fileSha256: (store.db.prepare('SELECT sha256 FROM files WHERE id=?').get(item.file_id) as { sha256: string }).sha256 })
    expect(manifest).toMatchObject({ shareId: share.id, token: null })
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM drive_shares').get() as { n: number }).n).toBe(1)
  })
})

describe('drive p2p download', () => {
  it('downloads a remote share through piece routes and verifies bytes', async () => {
    const p2pCore = await import('@deepseek-ai/dsh-p2p-core')
    const owner = await fixture({
      p2pCore,
      manifestOf: (filePath: string, version: number) => p2pCore.buildFileManifest(filePath, { version: String(version) }),
    })
    const payload = Buffer.concat([Buffer.from('x'.repeat(500)), Buffer.from('y'.repeat(260))])
    const source = await sourceFile(owner.dir, 'remote.bin', payload)
    const item = await owner.drive.importFile({ sourcePath: source, mime: 'application/octet-stream' })
    const share = owner.drive.createShare({ itemId: item.id, allowP2P: true })
    await owner.drive.ensureManifest(item.id, item.version)

    // 公开的分享面：与 registerAssetsRoutes 相同的三个入口。
    const server = createServer((req, res) => {
      void handle(req, res)
    })
    async function handle(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): Promise<void> {
      const url = new URL(req.url ?? '/', 'http://local')
      try {
        if (url.pathname === `/api/drive/share/${share.token}`) {
          const page = owner.drive.publicSharePage(share.token)
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            item: { name: page.item.name, mime: page.item.mime },
            version: { version: page.version.version, sha256: (owner.store.db.prepare('SELECT sha256 FROM files WHERE id=?').get(page.version.file_id) as { sha256: string }).sha256, size: page.version.size },
            manifest: JSON.parse(page.version.manifest_json!),
          }))
          return
        }
        const piece = /^\/api\/drive\/piece\/[^/]+\/(\d+)\/(\d+)$/.exec(url.pathname)
        if (piece) {
          const result = await owner.drive.publicPiece(share.token, Number(piece[1]), Number(piece[2]))
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-piece-sha256': result.sha256 })
          res.end(result.body)
          return
        }
        res.writeHead(404); res.end()
      } catch (error) {
        res.writeHead(500); res.end(error instanceof Error ? error.message : 'error')
      }
    }
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const base = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`

    const puller = await fixture({ p2pCore })
    const result = await puller.drive.downloadRemote({ shareUrl: `${base}/s/${share.token}`, seed: false })
    expect(result.ok).toBe(true)
    const downloaded = await readFile(result.path)
    expect(downloaded.equals(payload)).toBe(true)

    server.closeAllConnections?.()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
    owner.store.db.close()
    puller.store.db.close()
  })
})
