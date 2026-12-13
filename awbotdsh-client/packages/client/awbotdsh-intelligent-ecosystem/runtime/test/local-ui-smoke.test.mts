import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalPoints } from '../lib/local-points.js'
import { LocalRss } from '../lib/local-rss.js'
import { LocalPayment } from '../lib/local-payment.js'
import { LocalAccess } from '../lib/local-access.js'
import { LocalSocial } from '../lib/local-social.js'
import { LocalReader } from '../lib/local-reader.js'
import { LocalIndex } from '../lib/local-index.js'
import { createLocalServer } from '../lib/http.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-ui-'))
  const store = new Store(path.join(dir, 'data'))
  const localAuth = new LocalAuth(store)
  const localContent = new LocalContent(store, localAuth)
  const localPoints = new LocalPoints(store, localAuth)
  let base = ''
  const localRss = new LocalRss(store, localAuth, localContent, () => base)
  const localPayment = new LocalPayment(store, localAuth, localPoints, path.join(dir, 'data'))
  const localAccess = new LocalAccess(store, localAuth)
  const localSocial = new LocalSocial(store, localAuth, localContent, localPoints)
  const localReader = new LocalReader(store, localAuth, path.join(dir, 'data'), { allowPrivate: true })
  const localIndex = new LocalIndex(store, localAuth, localContent, () => base)
  const runtime = { open: true, store, localAuth, localContent, localPoints, localRss, localPayment, localAccess, localSocial, localReader, localIndex, files: { descriptor: () => ({}), pathFor: async () => '' }, address: () => '::1', room: { status: { active: false, supported: false } }, sourceDir: dir }
  const server = await createLocalServer(runtime, { host: '::1', port: 0 })
  const port = server.address().port
  store.setSetting('port', String(port))
  base = `http://[::1]:${port}`
  t.after(() => { server.closeAllConnections?.(); server.close() })
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { store, localAuth, localContent, localSocial, base }
}
async function call(base, route, options = {}) {
  return fetch(`${base}${route}`, { ...options, headers: { host: new URL(base).host, ...(options.headers || {}) } })
}
function cookies(response) { return response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ') }

test('web pages and owner admin endpoints respond end to end', async (t) => {
  const f = await fixture(t)
  f.localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123', displayName: 'Owner' })
  f.localContent.create(f.localAuth.owner().id, { kind: 'blog', title: 'Hello', body: 'World', visibility: 'PUBLIC' })
  f.localSocial.createRoom(f.localAuth.owner().id, { name: 'Lobby', visibility: 'PUBLIC_READ' })
  f.localSocial.createMystery(f.localAuth.owner().id, { name: 'Mystery' })
  for (const route of ['/', '/app.js', '/styles.css', '/admin', '/admin.js', '/about']) {
    const response = await call(f.base, route)
    assert.equal(response.status, 200, route)
  }
  let response = await call(f.base, '/api/chat/rooms')
  assert.equal((await response.json()).list[0].name, 'Lobby')
  response = await call(f.base, '/api/mysteries')
  assert.equal((await response.json()).mystery.name, 'Mystery')
  response = await call(f.base, '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'owner-pass-123' }) })
  assert.equal(response.status, 200)
  const cookie = cookies(response)
  const csrf = (await response.json()).csrf
  for (const route of ['/api/admin/summary', '/api/admin/users', '/api/admin/invites', '/api/admin/contents', '/api/admin/chat-rooms', '/api/admin/mystery', '/api/admin/points/accounts', '/api/admin/points/redemptions', '/api/admin/points/orders', '/api/admin/rss/tokens', '/api/admin/reader/subscriptions', '/api/admin/sensitive-rules', '/api/admin/sensitive-hits', '/api/admin/dht/status', '/api/admin/aiworkin/status', '/api/admin/live-settings']) {
    response = await call(f.base, route, { headers: { cookie } })
    assert.equal(response.status, 200, route)
  }
  response = await call(f.base, '/api/admin/contents', { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrf }, body: JSON.stringify({ kind: 'blog', title: 'New', body: 'Body', visibility: 'PUBLIC' }) })
  assert.equal(response.status, 200, await response.clone().text())
})