import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { FileStore } from '../lib/files.js'
import { Runtime } from '../lib/runtime.js'
import { LocalPlatform } from '../lib/local-platform.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-ops-'))
  const dataDir = path.join(dir, 'data')
  const store = new Store(dataDir)
  const files = await new FileStore(path.join(dataDir, 'files'), store).init()
  await mkdir(path.join(dataDir, 'keys'), { recursive: true, mode: 0o700 })
  const runtime = new Runtime({ dataDir })
  runtime.store = store; runtime.files = files; runtime.dataDir = dataDir; runtime.adapter = {}
  t.after(async () => { try { store.db.close() } catch {} await rm(dir, { recursive: true, force: true }) })
  return { dir, dataDir, store, files, runtime }
}

test('owner connection credential is stored outside SQLite and testable', async (t) => {
  const f = await fixture(t)
  assert.equal(f.runtime.ownerConnectionStatus().connected, false)
  await f.runtime.setOwnerToken('owner-token-1234')
  assert.equal(await f.runtime.getOwnerToken(), 'owner-token-1234')
  assert.equal(f.runtime.ownerConnectionStatus().connected, true)
  assert.equal(f.runtime.ownerConnectionStatus().keySuffix, '1234')
  const raw = await readFile(path.join(f.dataDir, 'keys', 'aiworkin-owner-token'), 'utf8')
  assert.equal(raw, 'owner-token-1234')
  assert.equal(f.store.db.prepare("SELECT COUNT(*) AS n FROM owner_aiworkin_connection WHERE credential_ref LIKE '%token%'").get().n, 1)
  await f.runtime.clearOwnerToken()
  assert.equal(f.runtime.ownerConnectionStatus().connected, false)
})

test('mail client uses bearer owner token and never device token', async () => {
  const calls = []
  const fetchImpl = async (url, options) => {
    calls.push({ url, options })
    return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const platform = new LocalPlatform('https://aiworkin.example', async () => null, fetchImpl, async () => 'owner-token-1234')
  await platform.mailThreads()
  await platform.mailThread(7)
  await platform.mailRead(7)
  await platform.mailReply({ toUserId: 'user-1', subject: 'Hi', body: 'Hello' })
  assert.equal(calls[0].url, 'https://aiworkin.example/sns/mail/threads')
  assert.equal(calls[0].options.headers.authorization, 'Bearer owner-token-1234')
  assert.equal(calls[1].url, 'https://aiworkin.example/sns/mail/threads/7')
  assert.equal(calls[2].options.method, 'POST')
  assert.match(calls[2].url, /threads\/7\/read$/)
  assert.equal(JSON.parse(calls[3].options.body).subject, 'Hi')
  const unconnected = new LocalPlatform('https://aiworkin.example', async () => null, fetchImpl, async () => null)
  await assert.rejects(() => unconnected.mailThreads(), /尚未连接/)
})

test('world export writes outside data dir and delete requires exact confirmation', async (t) => {
  const f = await fixture(t)
  const destination = path.join(f.dir, 'export')
  const result = await f.runtime.exportData(destination)
  assert.equal(result.worldId, f.store.get('world_id'))
  assert.ok((await stat(path.join(destination, 'world.sqlite'))).isFile())
  assert.ok((await stat(path.join(destination, 'manifest.json'))).isFile())
  await assert.rejects(() => f.runtime.exportData(path.join(f.dataDir, 'inside')), /outside/)
  await assert.rejects(() => f.runtime.deleteWorld('DELETE:wrong'), /删除需要确认/)
})

test('selected blog content can be published to AIworkin and keeps only a link map', async (t) => {
  const f = await fixture(t)
  const auth = new LocalAuth(f.store)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const content = new LocalContent(f.store, auth)
  const row = content.create(owner.id, { kind: 'blog', title: 'Publish me', body: 'body', visibility: 'PUBLIC' })
  const calls = []
  f.runtime.localContent = content
  f.runtime.localPlatform = new LocalPlatform('https://aiworkin.example', async () => null, async (url, options) => { calls.push({ url, options }); return new Response(JSON.stringify({ data: { id: 'remote-1' } }), { status: 200, headers: { 'content-type': 'application/json' } }) }, async () => 'owner-token-1234')
  const result = await f.runtime.publishArticlesToAiworkin([row.id])
  assert.equal(result.published, 1)
  assert.equal(result.results[0].remoteArticleId, 'remote-1')
  assert.equal(calls[0].url, 'https://aiworkin.example/sns/articles')
  assert.equal(JSON.parse(calls[0].options.body).title, 'Publish me')
  const link = f.store.db.prepare('SELECT * FROM publish_links WHERE content_id=?').get(row.id)
  assert.equal(link.remote_article_id, 'remote-1')
  await f.runtime.publishArticlesToAiworkin([row.id])
  assert.equal(calls[1].options.method, 'PUT')
  assert.match(calls[1].url, /\/sns\/articles\/remote-1$/)
})

test('profile heartbeat is full first, incremental next, and resyncs when the card changes', async (t) => {
  const f = await fixture(t)
  const auth = new LocalAuth(f.store)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const content = new LocalContent(f.store, auth)
  f.runtime.localAuth = auth; f.runtime.localContent = content; f.runtime.localSocial = { mystery: () => null, rooms: () => [] }; f.runtime.localDht = null
  const bodies = []
  f.runtime.localPlatform = { heartbeat: async (body) => { bodies.push(body); return { seq: body.seq } } }
  await f.runtime.heartbeatProfile()
  await f.runtime.heartbeatProfile()
  assert.equal(bodies[0].full, true)
  assert.equal(bodies[1].full, false)
  assert.equal(bodies[1].baseSeq, 1)
  content.update(owner.id, { id: content.create(owner.id, { kind: 'blog', title: 'One', body: 'body' }).id, title: 'Two' })
  f.store.setSetting('name', 'Renamed')
  await f.runtime.heartbeatProfile()
  assert.equal(bodies[2].full, true)
})

test('live ICE servers are validated and stored in the key directory', async (t) => {
  const f = await fixture(t)
  const saved = f.runtime.setLiveIceServers([{ urls: 'stun:stun.example.com:3478' }, { urls: ['turn:turn.example.com:3478'], username: 'u', credential: 'c' }, { urls: 'https://example.com' }])
  assert.equal(saved.length, 2)
  assert.equal(saved[0].urls[0], 'stun:stun.example.com:3478')
  assert.equal(f.runtime.liveIceServers()[1].username, 'u')
  assert.ok((await stat(path.join(f.dataDir, 'keys', 'live-ice.json'))).isFile())
})