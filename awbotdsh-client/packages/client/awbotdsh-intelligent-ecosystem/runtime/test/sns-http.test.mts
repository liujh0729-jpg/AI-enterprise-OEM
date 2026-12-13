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
  const dir = await mkdtemp(path.join(tmpdir(), 'small-sns-http-'))
  const store = new Store(path.join(dir, 'data'))
  const localAuth = new LocalAuth(store)
  const localContent = new LocalContent(store, localAuth)
  const localPoints = new LocalPoints(store, localAuth)
  const localFeed = new LocalFeed(store, localAuth, localContent)
  const runtime = { open: true, store, localAuth, localContent, localPoints, localFeed, address: () => '::1', room: { status: {} }, files: { descriptor: () => ({}), pathFor: async () => '' }, sourceDir: dir }
  const server = await createLocalServer(runtime, { host: '::1', port: 0 })
  const port = server.address().port
  store.setSetting('port', String(port))
  t.after(() => { server.closeAllConnections?.(); server.close() })
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  const base = `http://[::1]:${port}`
  const owner = localAuth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const member = localAuth.createMember(owner.id, { username: 'member', password: 'member-pass-123' })
  return { store, localContent, localFeed, base, owner, member }
}
async function call(base, route, options = {}) {
  return fetch(`${base}${route}`, { ...options, headers: { host: new URL(base).host, ...(options.headers || {}) } })
}
async function login(base, username, password) {
  const response = await call(base, '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) })
  const body = await response.json()
  const cookie = response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
  return { cookie, csrf: body.csrf }
}
const write = (auth, body = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', cookie: auth.cookie, 'x-csrf-token': auth.csrf }, body: JSON.stringify(body) })
const read = (auth = null) => ({ headers: auth ? { cookie: auth.cookie } : {} })

test('anonymous feed exposes only public content and world meta', async (t) => {
  const f = await fixture(t)
  f.localContent.create(f.owner.id, { kind: 'blog', title: '公开帖', body: 'hello', visibility: 'PUBLIC' })
  f.localContent.create(f.owner.id, { kind: 'blog', title: '好友帖', body: 'hi', visibility: 'FRIENDS' })
  let response = await call(f.base, '/api/feed', read())
  const feed = await response.json()
  assert.equal(feed.items.length, 1)
  assert.equal(feed.items[0].content.title, '公开帖')
  response = await call(f.base, '/api/world/meta', read())
  const meta = await response.json()
  assert.equal(meta.meta.preset, 'SNS')
  assert.equal(meta.name, '小世界')
})

test('reaction requires login and CSRF, and toggles through HTTP', async (t) => {
  const f = await fixture(t)
  const created = f.localContent.create(f.owner.id, { kind: 'blog', title: 'x', body: 'y', visibility: 'PUBLIC' })
  let response = await call(f.base, `/api/contents/${created.id}/reaction`, { method: 'POST', headers: { host: new URL(f.base).host, 'content-type': 'application/json' }, body: '{"kind":"like"}' })
  assert.equal(response.status, 401)
  const member = await login(f.base, 'member', 'member-pass-123')
  response = await call(f.base, `/api/contents/${created.id}/reaction`, { method: 'POST', headers: { host: new URL(f.base).host, 'content-type': 'application/json', cookie: member.cookie }, body: '{"kind":"like"}' })
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /CSRF/)
  response = await call(f.base, `/api/contents/${created.id}/reaction`, write(member, { kind: 'haha' }))
  const result = await response.json()
  assert.equal(result.mine, 'haha')
  assert.equal(result.counts.haha, 1)
  const listed = await (await call(f.base, `/api/contents/${created.id}/reactions`, read(member))).json()
  assert.equal(listed.summary.total, 1)
})

test('share narrows visibility and save stays private over HTTP', async (t) => {
  const f = await fixture(t)
  const created = f.localContent.create(f.owner.id, { kind: 'blog', title: 'f', body: 'b', visibility: 'FRIENDS' })
  const owner = await login(f.base, 'owner', 'owner-pass-123')
  let response = await call(f.base, `/api/contents/${created.id}/share`, write(owner, { body: '看看', visibility: 'PUBLIC' }))
  const share = await response.json()
  assert.equal(share.visibility, 'FRIENDS')
  response = await call(f.base, `/api/contents/${created.id}/save`, write(owner))
  assert.equal((await response.json()).saved, true)
  const saved = await (await call(f.base, '/api/saved', read(owner))).json()
  assert.equal(saved.list.length, 1)
})

test('stories post and admin preset/discoverability round-trip', async (t) => {
  const f = await fixture(t)
  const owner = await login(f.base, 'owner', 'owner-pass-123')
  let response = await call(f.base, '/api/stories', write(owner, { caption: '今天开张', visibility: 'PUBLIC' }))
  assert.equal(response.status, 200)
  const stories = await (await call(f.base, '/api/stories', read())).json()
  assert.equal(stories.list.length, 1)
  response = await call(f.base, '/api/admin/sns/preset', write(owner, { preset: 'SOLO', template: 'journal', density: 'compact', themeSet: ['forest'] }))
  const meta = await response.json()
  assert.equal(meta.preset, 'SOLO')
  assert.equal(meta.template, 'journal')
  assert.deepEqual(meta.themeSet, ['forest'])
  response = await call(f.base, '/api/admin/sns/discoverability', write(owner, { searchable: false, platformCard: true }))
  const discover = await response.json()
  assert.equal(discover.searchable, false)
  assert.equal(discover.discover.platformCard, true)
  const member = await login(f.base, 'member', 'member-pass-123')
  response = await call(f.base, '/api/admin/sns/preset', write(member, { preset: 'SNS' }))
  assert.equal(response.status, 403)
})
