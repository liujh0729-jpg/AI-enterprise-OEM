import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalPoints } from '../lib/local-points.js'
import { LocalFeed } from '../lib/local-feed.js'
import { LiveSignaling } from '../lib/live.js'
import { createLocalServer } from '../lib/http.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-call-'))
  const store = new Store(path.join(dir, 'data'))
  const localAuth = new LocalAuth(store)
  const localContent = new LocalContent(store, localAuth)
  const localPoints = new LocalPoints(store, localAuth)
  const localFeed = new LocalFeed(store, localAuth, localContent)
  const live = new LiveSignaling(store)
  const runtime = { open: true, store, localAuth, localContent, localPoints, localFeed, live, address: () => '::1', room: { status: {} }, files: { descriptor: () => ({}), pathFor: async () => '' }, sourceDir: dir }
  const server = await createLocalServer(runtime, { host: '::1', port: 0 })
  const port = server.address().port
  store.setSetting('port', String(port))
  t.after(() => { server.closeAllConnections?.(); server.close() })
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  const base = `http://[::1]:${port}`
  const owner = localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  return { store, live, base, owner }
}
async function call(base, route, options = {}) {
  return fetch(`${base}${route}`, { ...options, headers: { host: new URL(base).host, ...(options.headers || {}) } })
}
async function login(base) {
  const response = await call(base, '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'owner-pass-123' }) })
  const body = await response.json()
  return { cookie: response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; '), csrf: body.csrf }
}
const write = (auth, body = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', cookie: auth.cookie, 'x-csrf-token': auth.csrf }, body: JSON.stringify(body) })

test('CALL mode allows peer-to-peer signaling, LIVE mode still forbids it', async (t) => {
  const f = await fixture(t)
  f.live.start({ id: 'call_abc123', title: '连麦' }, 'CALL')
  f.live.join('call_abc123', 'peerAAA111')
  f.live.join('call_abc123', 'peerBBB222')
  f.live.send('call_abc123', 'peerAAA111', 'peerBBB222', 'offer', { sdp: 'x' })
  const inbox = f.live.poll('call_abc123', 'peerBBB222', 0)
  assert.equal(inbox.messages.length, 1)
  assert.equal(inbox.messages[0].sender, 'peerAAA111')

  f.live.start({ id: 'live_abc123', title: '直播' })
  f.live.join('live_abc123', 'peerAAA111')
  assert.throws(() => f.live.send('live_abc123', 'peerAAA111', 'peerBBB222', 'offer', {}), /viewer-to-viewer/)
})

test('CALL mode enforces the participant cap', async (t) => {
  const f = await fixture(t)
  f.store.setSetting('call_max_participants', '2')
  f.live.start({ id: 'call_cap123', title: '连麦' }, 'CALL')
  f.live.join('call_cap123', 'peerONE111')
  f.live.join('call_cap123', 'peerTWO222')
  assert.throws(() => f.live.join('call_cap123', 'peerTHREE3'), /人数已满/)
  assert.doesNotThrow(() => f.live.join('call_cap123', 'peerONE111'))
})

test('call endpoints create, join, signal, poll and leave over HTTP', async (t) => {
  const f = await fixture(t)
  const auth = await login(f.base)
  let response = await call(f.base, '/api/call', write(auth, { title: '茶话会' }))
  const { sessionId } = await response.json()
  assert.match(sessionId, /^call_/)
  await call(f.base, '/api/call/join', write(auth, { sessionId, peerId: 'peerAAA111' }))
  await call(f.base, '/api/call/join', write(auth, { sessionId, peerId: 'peerBBB222' }))
  await call(f.base, '/api/call/signal', write(auth, { sessionId, sender: 'peerAAA111', recipient: 'peerBBB222', kind: 'ice', payload: { candidate: 'c1' } }))
  response = await call(f.base, `/api/call/poll?sessionId=${sessionId}&peer=peerBBB222&after=0`, { headers: { cookie: auth.cookie } })
  const inbox = await response.json()
  assert.equal(inbox.messages[0].candidate, 'c1')
  const listed = await (await call(f.base, '/api/call', { headers: { cookie: auth.cookie } })).json()
  assert.equal(listed.participants.length, 2)
  await call(f.base, '/api/call/leave', write(auth, { sessionId, peerId: 'peerBBB222' }))
  const after = await (await call(f.base, '/api/call', { headers: { cookie: auth.cookie } })).json()
  assert.equal(after.participants.length, 1)
})
