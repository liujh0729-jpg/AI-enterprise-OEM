import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalRss } from '../lib/local-rss.js'
import { LocalSocial } from '../lib/local-social.js'
import { FileStore } from '../lib/files.js'
import { importAsset } from '../lib/management.js'
import { createLocalServer } from '../lib/http.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-rss-media-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const content = new LocalContent(store, auth)
  const social = new LocalSocial(store, auth, content, null)
  const files = await new FileStore(path.join(dir, 'data', 'files'), store).init()
  let base = ''
  const localRss = new LocalRss(store, auth, content, () => base)
  const runtime = { open: true, store, localAuth: auth, localContent: content, localSocial: social, localRss, files, address: () => '::1', room: { status: { active: false, supported: false } }, sourceDir: dir }
  const server = await createLocalServer(runtime, { host: '::1', port: 0 })
  const port = server.address().port
  store.setSetting('port', String(port))
  base = `http://[::1]:${port}`
  t.after(() => { server.closeAllConnections?.(); server.close() })
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { store, auth, content, social, files, localRss, base, dir }
}
async function call(base, route, options = {}) {
  return fetch(`${base}${route}`, { ...options, headers: { host: new URL(base).host, ...(options.headers || {}) } })
}
async function attachImage(f, contentId) {
  const file = path.join(f.dir, `image-${Date.now()}.png`)
  await writeFile(file, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]))
  return importAsset(f.store, f.files, { sourcePath: file, contentId, mime: 'image/png' })
}

test('own feed emits image enclosure and public media serves only public content', async (t) => {
  const f = await fixture(t)
  const owner = f.auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const post = f.content.create(owner.id, { kind: 'blog', title: 'With image', body: 'body', visibility: 'PUBLIC' })
  const asset = await attachImage(f, post.id)
  f.store.setSetting('rss_enabled', '1')
  f.store.setSetting('rss_public_enabled', '1')
  const response = await call(f.base, '/rss.xml')
  assert.equal(response.status, 200)
  const xml = await response.text()
  assert.match(xml, /<enclosure /)
  assert.match(xml, /\/rss\/media\/public\//)
  const media = await call(f.base, `/rss/media/public/${encodeURIComponent(post.id)}/${encodeURIComponent(asset.id)}`)
  assert.equal(media.status, 200)
  assert.equal(media.headers.get('content-type'), 'image/png')

  const hidden = f.content.create(owner.id, { kind: 'blog', title: 'Hidden', body: 'body', visibility: 'FOLLOWERS' })
  const hiddenAsset = await attachImage(f, hidden.id)
  const denied = await call(f.base, `/rss/media/public/${encodeURIComponent(hidden.id)}/${encodeURIComponent(hiddenAsset.id)}`)
  assert.equal(denied.status, 404)
  const publicXml = await (await call(f.base, '/rss.xml')).text()
  assert.doesNotMatch(publicXml, /Hidden/)
})

test('token feed validates scope, relationship changes and serves token media', async (t) => {
  const f = await fixture(t)
  const owner = f.auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  f.store.setSetting('registration_mode', 'OPEN')
  const member = f.auth.register({ username: 'member', password: 'member-pass-123' })
  const memberViewer = { id: member.id, role: 'MEMBER', username: 'member', display_name: 'Member' }
  const post = f.content.create(owner.id, { kind: 'blog', title: 'Members post', body: 'body', visibility: 'FOLLOWERS' })
  const asset = await attachImage(f, post.id)
  f.store.setSetting('rss_enabled', '1')
  f.store.setSetting('rss_public_enabled', '1')

  const token = f.localRss.createToken(owner.id, { feedType: 'WORLD', scope: 'FOLLOWERS', worldUserId: member.id })
  assert.equal(f.localRss.resolveToken(token.token), null)
  let response = await call(f.base, `/rss/subscribe/${encodeURIComponent(token.token)}.xml`)
  assert.equal(response.status, 401)

  f.social.follow(memberViewer, owner.id)
  response = await call(f.base, `/rss/subscribe/${encodeURIComponent(token.token)}.xml`)
  assert.equal(response.status, 200)
  const xml = await response.text()
  assert.match(xml, /Members post/)
  assert.match(xml, new RegExp(`/rss/media/${token.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`))
  const media = await call(f.base, `/rss/media/${encodeURIComponent(token.token)}/${encodeURIComponent(post.id)}/${encodeURIComponent(asset.id)}`)
  assert.equal(media.status, 200)

  f.social.unfollow(memberViewer, owner.id)
  response = await call(f.base, `/rss/subscribe/${encodeURIComponent(token.token)}.xml`)
  assert.equal(response.status, 401)
})

test('public feeds support conditional requests', async (t) => {
  const f = await fixture(t)
  const owner = f.auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  f.content.create(owner.id, { kind: 'blog', title: 'Feed', body: 'body', visibility: 'PUBLIC' })
  f.store.setSetting('rss_enabled', '1')
  f.store.setSetting('rss_public_enabled', '1')
  const first = await call(f.base, '/rss.xml')
  const etag = first.headers.get('etag')
  assert.ok(etag)
  const second = await call(f.base, '/rss.xml', { headers: { 'if-none-match': etag } })
  assert.equal(second.status, 304)
})