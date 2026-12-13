import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalPoints } from '../lib/local-points.js'
import { LocalRss } from '../lib/local-rss.js'
import { LocalIndex } from '../lib/local-index.js'
import { createLocalServer } from '../lib/http.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-local-http-'))
  const store = new Store(path.join(dir, 'data'))
  const localAuth = new LocalAuth(store)
  const localContent = new LocalContent(store, localAuth)
  const localPoints = new LocalPoints(store, localAuth)
  let base = ''
  const localRss = new LocalRss(store, localAuth, localContent, () => base)
  const localIndex = new LocalIndex(store, localAuth, localContent, () => base)
  const runtime = { open: true, store, localAuth, localContent, localPoints, localRss, localIndex, files: { descriptor: () => ({}), pathFor: async () => '' }, address: () => '::1', room: { status: {} }, sourceDir: dir }
  const server = await createLocalServer(runtime, { host: '::1', port: 0 })
  const port = server.address().port
  store.setSetting('port', String(port))
  base = `http://[::1]:${port}`
  t.after(() => { server.closeAllConnections?.(); server.close() })
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { store, localAuth, localContent, localPoints, localRss, localIndex, runtime, server, base }
}
async function call(base, route, options = {}) {
  return fetch(`${base}${route}`, { ...options, headers: { host: new URL(base).host, ...(options.headers || {}) } })
}
function cookies(response) {
  return response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
}
function rawStatus(base, route, hostHeader) {
  return new Promise((resolve, reject) => {
    const target = new URL(base)
    const request = http.request({ hostname: target.hostname.replace(/^\[|\]$/g, ''), port: target.port, path: route, headers: { host: hostHeader } }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode))
    })
    request.on('error', reject)
    request.end()
  })
}

test('local HTTP supports setup/login/content/comments/points with CSRF', async (t) => {
  const f = await fixture(t)
  const owner = f.localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123', displayName: 'Owner' })
  f.store.setSetting('registration_mode', 'OPEN')
  f.localContent.create(owner.id, { kind: 'blog', title: 'Hello', body: 'World', visibility: 'PUBLIC' })
  let response = await call(f.base, '/api/contents')
  assert.equal(response.status, 200)
  assert.equal((await response.json()).list[0].title, 'Hello')

  response = await call(f.base, '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member', password: 'member-pass-123', displayName: 'Member' }) })
  assert.equal(response.status, 200)
  response = await call(f.base, '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member', password: 'member-pass-123' }) })
  assert.equal(response.status, 200)
  const auth = await response.json()
  assert.ok(auth.csrf)
  const cookie = cookies(response)
  assert.match(cookie, /awsw_session=/)
  assert.match(cookie, /awsw_csrf=/)

  const contentId = (await (await call(f.base, '/api/contents')).json()).list[0].id
  response = await call(f.base, `/api/contents/${contentId}/comments`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': auth.csrf }, body: JSON.stringify({ body: 'Nice' }) })
  assert.equal(response.status, 200, await response.clone().text())
  response = await call(f.base, `/api/contents/${contentId}/comments`)
  assert.equal((await response.json()).list.length, 1)

  f.store.setSetting('points_enabled', '1')
  response = await call(f.base, '/api/points/checkin', { method: 'POST', headers: { cookie, 'x-csrf-token': auth.csrf } })
  assert.equal(response.status, 200, await response.clone().text())
  response = await call(f.base, '/api/points/account', { headers: { cookie } })
  assert.equal((await response.json()).balance, 1)
})

test('local RSS output and owner token feed work', async (t) => {
  const f = await fixture(t)
  const owner = f.localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  f.localContent.create(owner.id, { kind: 'blog', title: 'Feed item', body: 'Feed body', visibility: 'PUBLIC' })
  f.store.setSetting('rss_enabled', '1')
  f.store.setSetting('rss_public_enabled', '1')
  let response = await call(f.base, '/rss.xml')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /application\/rss\+xml/)
  assert.match(await response.text(), /Feed item/)
  const token = f.localRss.createToken(owner.id, { feedType: 'BLOG', scope: 'OWNER', label: 'test' })
  response = await call(f.base, `/rss/subscribe/${encodeURIComponent(token.token)}.xml`)
  assert.equal(response.status, 200)
  assert.match(await response.text(), /Feed item/)
  f.localRss.revokeToken(owner.id, token.id)
  response = await call(f.base, `/rss/subscribe/${encodeURIComponent(token.token)}.xml`)
  assert.equal(response.status, 401)
})

test('loopback control initializes owner and reads local status', async (t) => {
  const f = await fixture(t)
  const token = 'c'.repeat(43)
  const control = await createLocalServer(f.runtime, { host: '127.0.0.1', port: 0, control: true, token })
  t.after(() => { control.closeAllConnections?.(); control.close() })
  const base = `http://127.0.0.1:${control.address().port}`
  let response = await fetch(`${base}/api/control/setup-owner`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-awbot-session-token': token }, body: JSON.stringify({ username: 'owner', password: 'owner-pass-123', displayName: 'Owner' }) })
  assert.equal(response.status, 200, await response.clone().text())
  assert.equal((await response.json()).role, 'OWNER')
  response = await fetch(`${base}/api/control/local-status`, { headers: { 'x-awbot-session-token': token } })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).ownerConfigured, true)
  response = await fetch(`${base}/mail`)
  assert.equal(response.status, 200)
  assert.match(await response.text(), /主人私信/)
  response = await fetch(`${base}/mail.js`)
  assert.match(await response.text(), new RegExp(token))
})

test('bot search endpoint, album list and about page respond', async (t) => {
  const f = await fixture(t)
  const owner = f.localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  f.localContent.create(owner.id, { kind: 'blog', title: 'Search me', body: 'local search body', visibility: 'PUBLIC' })
  f.localContent.create(owner.id, { kind: 'gallery', title: 'Album', body: '', visibility: 'PUBLIC' })
  f.localIndex.updateSettings(owner.id, { enabled: true })
  f.localIndex.rebuild(owner.id)
  let response = await call(f.base, '/api/bot/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ q: 'search' }) })
  assert.equal(response.status, 200, await response.clone().text())
  assert.equal((await response.json()).list[0].title, 'Search me')
  response = await call(f.base, '/api/albums/list')
  assert.equal(response.status, 200)
  assert.equal((await response.json()).list[0].title, 'Album')
  response = await call(f.base, '/api/live/list')
  assert.deepEqual((await response.json()).list, [])
  response = await call(f.base, '/about')
  assert.equal(response.status, 200)
  assert.match(await response.text(), /数据与责任/)
})

test('DHT search endpoints expose head, shard, doc and provider', async (t) => {
  const f = await fixture(t)
  const owner = f.localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  f.localContent.create(owner.id, { kind: 'blog', title: 'Feed item', body: 'searchable body', visibility: 'PUBLIC' })
  f.localIndex.updateSettings(owner.id, { enabled: true, level: 'FULLTEXT' })
  f.localIndex.rebuild(owner.id)
  let response = await call(f.base, '/dht/health')
  assert.equal(response.status, 200)
  const tokenHash = createHash('sha256').update('feed').digest('hex')
  response = await call(f.base, `/dht/search/head?tokenHash=${tokenHash}`)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).bucket_count, 1)
  response = await call(f.base, `/dht/search/shard?tokenHash=${tokenHash}&bucket=0`)
  assert.equal(response.status, 200)
  const posting = (await response.json()).postings[0]
  assert.equal(posting.docId.length > 0, true)
  const docHash = createHash('sha256').update(`${posting.worldId}:${posting.kind}:${posting.docId}`).digest('hex')
  response = await call(f.base, `/dht/search/doc?docHash=${docHash}`)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).title, 'Feed item')
  const worldHash = createHash('sha256').update(f.store.get('world_id')).digest('hex')
  response = await call(f.base, `/dht/provider?worldHash=${worldHash}`)
  assert.equal(response.status, 200)
})

test('local HTTP rejects missing CSRF and unauthenticated points', async (t) => {
  const f = await fixture(t)
  f.localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  let response = await call(f.base, '/api/points/account')
  assert.equal(response.status, 400)
  response = await call(f.base, '/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member', password: 'member-pass-123' }) })
  assert.equal(response.status, 400)
})

test('account bind codes create and clear a local AIworkin mapping', async (t) => {
  const f = await fixture(t)
  const accountId = '4f1c0f6c-6d63-4d2b-9b4a-1a1c2d3e4f50'
  const actions = []
  f.runtime.bindAiworkin = async (user, code) => {
    actions.push(['bind', code])
    return f.localAuth.bindAiworkin(user.id, {
      userId: accountId,
      username: 'Member',
      displayName: 'Member',
      proof: 'proof-1',
      proofExpiresAt: Date.now() + 60_000,
    })
  }
  f.runtime.unbindAiworkin = (user) => {
    actions.push(['unbind'])
    return f.localAuth.bindAiworkin(user.id, null)
  }
  f.localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  f.store.setSetting('registration_mode', 'OPEN')

  let response = await call(f.base, '/api/auth/register', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'member', password: 'member-pass-123', displayName: 'Member' }),
  })
  assert.equal(response.status, 200, await response.clone().text())
  assert.equal((await response.json()).user.aiworkinUserId, null)

  response = await call(f.base, '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'member', password: 'member-pass-123' }),
  })
  const auth = await response.json()
  const cookie = cookies(response)
  response = await call(f.base, '/api/account/bind-code', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': auth.csrf },
    body: JSON.stringify({ code: 'ABCD-EFGH-JKLM' }),
  })
  assert.equal(response.status, 200, await response.clone().text())
  assert.equal((await response.json()).user.aiworkinUserId, accountId)
  assert.deepEqual(actions, [['bind', 'ABCD-EFGH-JKLM']])

  response = await call(f.base, '/api/account/bind-code', {
    method: 'DELETE', headers: { cookie, 'x-csrf-token': auth.csrf },
  })
  assert.equal(response.status, 200, await response.clone().text())
  assert.equal((await response.json()).user.aiworkinUserId, null)
  assert.deepEqual(actions, [['bind', 'ABCD-EFGH-JKLM'], ['unbind']])
})

test('owner-created members have no binding and disabling clears a local mapping', async (t) => {
  const f = await fixture(t)
  const accountId = '6f1c0f6c-6d63-4d2b-9b4a-1a1c2d3e4f52'
  f.localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const login = await call(f.base, '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'owner-pass-123' }),
  })
  const auth = await login.json()
  const cookie = cookies(login)

  let response = await call(f.base, '/api/admin/users', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': auth.csrf },
    body: JSON.stringify({ username: 'created', password: 'created-pass-123', displayName: 'Created' }),
  })
  assert.equal(response.status, 200, await response.clone().text())
  const created = await response.json()
  assert.equal(created.aiworkinUserId, null)
  f.localAuth.bindAiworkin(created.id, {
    userId: accountId,
    username: 'Created',
    displayName: 'Created',
    proof: 'proof-2',
    proofExpiresAt: Date.now() + 60_000,
  })

  response = await call(f.base, '/api/admin/users/status', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': auth.csrf },
    body: JSON.stringify({ userId: created.id, status: 'DISABLED' }),
  })
  assert.equal(response.status, 200, await response.clone().text())
  assert.equal(f.localAuth.userById(created.id).aiworkin_user_id, null)
})

test('admin DDNS routes require the owner and forward settings', async (t) => {
  const f = await fixture(t)
  f.localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const saved = []
  f.runtime.localDdns = {
    status: async () => ({ enabled: true, host: 'world.example.com', ipv6: '2409:8a6c::1', dnsValue: '2409:8a6c::1', synced: true }),
    saveSettings: async (data) => { saved.push(data); return { enabled: true } },
    sync: async () => ({ changed: false }),
    clearCredentials: () => ({ cleared: true }),
  }

  let response = await call(f.base, '/api/admin/ddns/status')
  assert.equal(response.status, 403)

  const login = await call(f.base, '/api/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'owner-pass-123' }),
  })
  const auth = await login.json()
  const cookie = cookies(login)

  response = await call(f.base, '/api/admin/ddns/status', { headers: { cookie } })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).host, 'world.example.com')

  response = await call(f.base, '/api/admin/ddns/settings', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': auth.csrf },
    body: JSON.stringify({ enabled: true, domain: 'example.com', rr: 'world' }),
  })
  assert.equal(response.status, 200)
  assert.deepEqual(saved[0], { enabled: true, domain: 'example.com', rr: 'world' })

  response = await call(f.base, '/api/admin/ddns/sync', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': auth.csrf },
    body: JSON.stringify({}),
  })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).changed, false)

  response = await call(f.base, '/api/admin/ddns/clear', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': auth.csrf },
    body: JSON.stringify({}),
  })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).cleared, true)
})

test('public server accepts the configured DDNS host and rejects unknown hosts', async (t) => {
  const f = await fixture(t)
  f.store.setSetting('ddns_domain', 'example.com')
  f.store.setSetting('ddns_rr', 'world')
  const port = f.store.setting('port')

  let response = await call(f.base, '/api/world')
  assert.equal(response.status, 200)
  assert.equal(await rawStatus(f.base, '/api/world', 'world.example.com'), 200)
  assert.equal(await rawStatus(f.base, '/api/world', `world.example.com:${port}`), 200)
  assert.equal(await rawStatus(f.base, '/api/world', 'evil.example.com'), 403)
})