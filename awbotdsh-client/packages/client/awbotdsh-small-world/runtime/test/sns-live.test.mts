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
import { createLocalServer } from '../lib/http.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-live-'))
  const store = new Store(path.join(dir, 'data'))
  const localAuth = new LocalAuth(store)
  const localContent = new LocalContent(store, localAuth)
  const localPoints = new LocalPoints(store, localAuth)
  const localFeed = new LocalFeed(store, localAuth, localContent)
  const calls = { publish: 0, remove: 0 }
  const runtime = {
    open: true, store, localAuth, localContent, localPoints, localFeed, address: () => '::1', room: { status: {} },
    files: { descriptor: () => ({}), pathFor: async () => '' }, sourceDir: dir,
    publishProfile: async () => { calls.publish += 1; return { ok: true } },
    removeProfile: async () => { calls.remove += 1; return { ok: true } },
  }
  const server = await createLocalServer(runtime, { host: '::1', port: 0 })
  const port = server.address().port
  store.setSetting('port', String(port))
  t.after(() => { server.closeAllConnections?.(); server.close() })
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  const base = `http://[::1]:${port}`
  const owner = localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  return { store, runtime, calls, base, owner }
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

test('live topology is computed from measured uplink and stored for the active session', async (t) => {
  const f = await fixture(t)
  const auth = await login(f.base)
  f.store.db.prepare("INSERT INTO live_sessions(id,status,mode,topology_json,created_at) VALUES('s1','ACTIVE','LIVE',NULL,?)").run(Date.now())
  let response = await call(f.base, '/api/live/topology', write(auth, { measuredKbps: 40000, bitrateKbps: 2500 }))
  const first = await response.json()
  assert.ok(first.topology.relays.length > 0)
  assert.ok(first.topology.viewerCapacity >= 4)
  assert.equal(first.sessionId, 's1')
  const stored = JSON.parse(f.store.db.prepare("SELECT topology_json FROM live_sessions WHERE id='s1'").get().topology_json)
  assert.equal(stored.relays.length, first.topology.relays.length)
  response = await call(f.base, '/api/live/topology', { headers: { cookie: auth.cookie } })
  assert.equal((await response.json()).topology.relays.length, first.topology.relays.length)
})

test('relay opt-in is per member and platform card follows the discoverability switch', async (t) => {
  const f = await fixture(t)
  const auth = await login(f.base)
  let response = await call(f.base, '/api/live/relay-optin', write(auth, { enabled: true }))
  assert.equal((await response.json()).relayOptIn, true)
  assert.equal(f.store.setting('relay_optin:' + f.owner.id, '0'), '1')
  await call(f.base, '/api/admin/sns/discoverability', write(auth, { platformCard: true }))
  assert.equal(f.calls.publish, 1)
  await call(f.base, '/api/admin/sns/discoverability', write(auth, { platformCard: false }))
  assert.equal(f.calls.remove, 1)
})
