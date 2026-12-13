import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalFeed } from '../lib/local-feed.js'
import { FileStore } from '../lib/files.js'
import { Runtime } from '../lib/runtime.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-hot-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const content = new LocalContent(store, auth)
  const feed = new LocalFeed(store, auth, content)
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { dir, store, auth, owner, content, feed }
}

test('hot sort ranks engagement above recency while time sort stays chronological', async (t) => {
  const f = await fixture(t)
  const older = f.content.create(f.owner.id, { kind: 'blog', title: '旧但热', body: 'a', visibility: 'PUBLIC' })
  await new Promise((resolve) => setTimeout(resolve, 5))
  const newer = f.content.create(f.owner.id, { kind: 'blog', title: '新但冷', body: 'b', visibility: 'PUBLIC' })
  for (const name of ['u2', 'u3', 'u4']) f.store.db.prepare("INSERT INTO world_users(id,username,password_hash,display_name,role,status,created_at,updated_at) VALUES(?,?,'x',?,'MEMBER','ACTIVE',1,1)").run(name, name, name.toUpperCase())
  const kinds = ['like', 'love', 'haha']
  for (const [index, name] of ['u2', 'u3', 'u4'].entries()) f.store.db.prepare('INSERT INTO content_reactions(content_id,world_user_id,kind,created_at) VALUES(?,?,?,?)').run(older.id, name, kinds[index], Date.now())
  const hot = f.feed.feed(null, { sort: 'hot' }).items.map((item) => item.content.title)
  assert.equal(hot[0], '旧但热')
  const byTime = f.feed.feed(null, { sort: 'time' }).items.map((item) => item.content.title)
  assert.equal(byTime[0], '新但冷')
  assert.equal(f.feed.feed(null, { sort: 'hot' }).sort, 'hot')
})

test('video contents only accept video assets and roll back rejected uploads', async (t) => {
  const f = await fixture(t)
  const files = await new FileStore(path.join(f.dir, 'data', 'files'), f.store).init()
  const context = { store: f.store, files }
  const video = f.content.create(f.owner.id, { kind: 'video', title: '视频', body: 'v', visibility: 'PUBLIC' })
  const textFile = path.join(f.dir, 'note.txt')
  await writeFile(textFile, 'not a video')
  await assert.rejects(Runtime.prototype.importAsset.call(context, { sourcePath: textFile, contentId: video.id, mime: 'text/plain' }), /视频内容只能附加视频文件/)
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM content_assets WHERE content_id=?').get(video.id).n, 0)
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM files').get().n, 0)
  const clip = path.join(f.dir, 'clip.mp4')
  await writeFile(clip, Buffer.alloc(64))
  const accepted = await Runtime.prototype.importAsset.call(context, { sourcePath: clip, contentId: video.id, mime: 'video/mp4', duration: 42 })
  assert.equal(accepted.mime, 'video/mp4')
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM content_assets WHERE content_id=?').get(video.id).n, 1)
  assert.equal(f.store.db.prepare('SELECT duration FROM media_files WHERE file_id=?').get(accepted.id).duration, 42)
  const reels = f.feed.reels(null, {})
  assert.equal(reels.items[0].duration, 42)
})
