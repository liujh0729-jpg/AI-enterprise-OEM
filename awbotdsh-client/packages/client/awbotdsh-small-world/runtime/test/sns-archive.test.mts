import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { FileStore } from '../lib/files.js'
import { MediaArchive } from '../lib/media-archive.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-archive-'))
  const store = new Store(path.join(dir, 'data'))
  const files = await new FileStore(path.join(dir, 'data', 'files'), store).init()
  const archive = new MediaArchive(store, files)
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { dir, store, files, archive }
}

test('archive moves old files to year folders without breaking lookups, restore returns them', async (t) => {
  const f = await fixture(t)
  const source = path.join(f.dir, 'clip.mp4')
  await writeFile(source, 'video-bytes')
  const imported = await f.files.importFile(source, 'video/mp4')
  const old = Date.now() - 400 * 24 * 60 * 60 * 1000
  f.store.db.prepare('UPDATE files SET created_at=? WHERE id=?').run(old, imported.id)
  const before = f.archive.status()
  assert.equal(before.archived.n, 0)
  assert.equal(before.active.n, 1)
  const moved = await f.archive.archive({ olderThanDays: 30 })
  assert.equal(moved.moved, 1)
  const row = f.store.db.prepare('SELECT path FROM files WHERE id=?').get(imported.id)
  assert.match(row.path, /^archive\/\d{4}\/[a-f0-9]{64}$/)
  const movedPath = await f.files.pathFor(imported.id)
  assert.equal((await stat(movedPath)).size, 'video-bytes'.length)
  assert.equal(f.archive.status().archived.n, 1)
  const restored = await f.archive.restore()
  assert.equal(restored.moved, 1)
  assert.match(f.store.db.prepare('SELECT path FROM files WHERE id=?').get(imported.id).path, /^objects\//)
  assert.equal((await stat(await f.files.pathFor(imported.id))).size, 'video-bytes'.length)
})

test('archive keeps recent files in place and honors the limit', async (t) => {
  const f = await fixture(t)
  for (let i = 0; i < 3; i += 1) {
    const source = path.join(f.dir, 'old' + i + '.bin')
    await writeFile(source, 'x'.repeat(10 + i))
    const imported = await f.files.importFile(source, 'application/octet-stream')
    f.store.db.prepare('UPDATE files SET created_at=? WHERE id=?').run(Date.now() - 200 * 86400000, imported.id)
  }
  const fresh = path.join(f.dir, 'fresh.bin')
  await writeFile(fresh, 'new')
  await f.files.importFile(fresh, 'application/octet-stream')
  const moved = await f.archive.archive({ olderThanDays: 90, limit: 2 })
  assert.equal(moved.moved, 2)
  assert.equal(f.archive.status().active.n, 2)
})
