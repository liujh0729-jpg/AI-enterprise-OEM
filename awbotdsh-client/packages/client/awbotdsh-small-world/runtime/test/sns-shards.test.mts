import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalFeed } from '../lib/local-feed.js'
import { LocalIndex } from '../lib/local-index.js'
import { LocalDht } from '../lib/local-dht.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-shard-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const content = new LocalContent(store, auth)
  const feed = new LocalFeed(store, auth, content)
  const index = new LocalIndex(store, auth, content, () => 'http://[::1]:1')
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { store, auth, owner, content, feed, index, dir }
}

test('reels list only video contents that carry a video file and are visible', async (t) => {
  const f = await fixture(t)
  const { randomUUID } = await import('node:crypto')
  const video = f.content.create(f.owner.id, { kind: 'video', title: '短片', body: 'x', visibility: 'PUBLIC' })
  const blog = f.content.create(f.owner.id, { kind: 'blog', title: '文章', body: 'y', visibility: 'PUBLIC' })
  const fileId = randomUUID()
  f.store.db.prepare('INSERT INTO files(id,path,sha256,size,mime,ref_count,created_at) VALUES(?,?,?,?,?,?,?)').run(fileId, 'v.mp4', 'a'.repeat(64), 1024, 'video/mp4', 1, Date.now())
  f.store.db.prepare('INSERT INTO content_assets(content_id,file_id,position) VALUES(?,?,0)').run(video.id, fileId)
  const audio = randomUUID()
  f.store.db.prepare('INSERT INTO files(id,path,sha256,size,mime,ref_count,created_at) VALUES(?,?,?,?,?,?,?)').run(audio, 'a.mp3', 'b'.repeat(64), 10, 'audio/mpeg', 1, Date.now())
  f.store.db.prepare('INSERT INTO content_assets(content_id,file_id,position) VALUES(?,?,0)').run(blog.id, audio)
  const reels = f.feed.reels(null, {})
  assert.equal(reels.items.length, 1)
  assert.equal(reels.items[0].title, '短片')
  assert.equal(reels.items[0].mime, 'video/mp4')
  assert.throws(() => f.feed.addStory({ id: f.owner.id, role: 'OWNER' }, { caption: 'c', mediaFileId: 'missing' }), /配图/)
})

test('shard manifest builds a verifiable root over index buckets', async (t) => {
  const f = await fixture(t)
  f.store.setSetting('world_visibility', 'PUBLIC')
  f.store.db.prepare("INSERT INTO bot_search_settings(id,enabled,level,include_blog,include_album,include_mystery,index_version,updated_at) VALUES(1,1,'META',1,1,1,1,?) ON CONFLICT(id) DO UPDATE SET enabled=1").run(Date.now())
  f.index.rebuild(f.owner.id)
  const built = f.index.shardManifest()
  assert.match(built.rootHash, /^[a-f0-9]{64}$/)
  assert.ok(built.signature)
  const state = f.index.shardState()
  assert.equal(state.rootHash, built.rootHash)
  assert.equal(f.index.verifyShardManifest().ok, true)
  f.store.db.prepare('UPDATE shard_manifest SET root_hash=? WHERE id=?').run('f'.repeat(64), 'current')
  assert.equal(f.index.verifyShardManifest().ok, false)
})

test('discoverability switches gate the index and DHT publication', async (t) => {
  const f = await fixture(t)
  f.store.setSetting('world_visibility', 'PUBLIC')
  f.store.db.prepare("INSERT INTO bot_search_settings(id,enabled,level,include_blog,include_album,include_mystery,index_version,updated_at) VALUES(1,1,'META',1,1,1,1,?) ON CONFLICT(id) DO UPDATE SET enabled=1").run(Date.now())
  assert.equal(f.index.gate().ok, true)
  f.store.setSetting('search_enabled', '0')
  assert.equal(f.index.gate().reason, 'INDEX_DISABLED')
  f.store.setSetting('search_enabled', '1')
  f.store.setSetting('world_searchable', '0')
  assert.equal(f.index.gate().reason, 'WORLD_NOT_SEARCHABLE')
  const dht = new LocalDht({ store: f.store, auth: f.auth, content: f.content, social: null, index: f.index, dataDir: f.dir, baseUrl: () => 'http://[::1]:1', worldCard: () => ({ name: 'w' }), liveStatus: () => ({}), allowPrivate: false })
  assert.equal(dht.gate().reason, 'WORLD_NOT_SEARCHABLE')
  f.store.setSetting('world_searchable', '1')
  f.store.setSetting('dht_enabled', '0')
  assert.equal(dht.gate().reason, 'DHT_DISABLED')
})
