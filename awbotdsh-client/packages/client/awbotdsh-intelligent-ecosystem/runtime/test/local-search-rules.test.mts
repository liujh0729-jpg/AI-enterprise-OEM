import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalIndex } from '../lib/local-index.js'
import { LocalSocial } from '../lib/local-social.js'
import { LocalPoints } from '../lib/local-points.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-index-rules-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const content = new LocalContent(store, auth)
  const points = new LocalPoints(store, auth)
  const social = new LocalSocial(store, auth, content, points)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const index = new LocalIndex(store, auth, content, () => 'http://[::1]:17630')
  content.create(owner.id, { kind: 'blog', title: 'Public alpha', body: 'alpha body', visibility: 'PUBLIC' })
  content.create(owner.id, { kind: 'blog', title: 'Secret alpha', body: 'alpha secret', visibility: 'FOLLOWERS' })
  content.create(owner.id, { kind: 'gallery', title: 'Album alpha', body: 'alpha album', visibility: 'PUBLIC' })
  const mystery = social.createMystery(owner.id, { name: 'Public Mystery', visibility: 'PUBLIC' })
  const group = social.createGroup(owner.id, mystery.id, { name: 'Public group', visibility: 'PUBLIC' })
  social.addPost({ id: owner.id, role: 'OWNER' }, group.id, { title: 'Mystery alpha', body: 'alpha mystery' })
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { store, auth, content, index, owner, social }
}

test('search indexes only public content and honors include switches', async (t) => {
  const f = await fixture(t)
  f.index.updateSettings(f.owner.id, { enabled: true, level: 'FULLTEXT' })
  let rebuilt = f.index.rebuild(f.owner.id)
  assert.equal(rebuilt.indexed, 3)
  let result = f.index.search('alpha')
  assert.equal(result.list.length, 3)
  assert.equal(result.list.some((row) => row.title === 'Secret alpha'), false)

  f.index.updateSettings(f.owner.id, { includeAlbum: false, includeMystery: false })
  rebuilt = f.index.rebuild(f.owner.id)
  assert.equal(rebuilt.indexed, 1)
  result = f.index.search('alpha')
  assert.deepEqual(result.list.map((row) => row.title), ['Public alpha'])
})

test('search refuses to enable or publish behind a password or non-public world', async (t) => {
  const f = await fixture(t)
  f.store.setSetting('access_password_enabled', '1')
  assert.throws(() => f.index.updateSettings(f.owner.id, { enabled: true }), /不能开启/)
  f.store.setSetting('access_password_enabled', '0')
  f.store.setSetting('world_visibility', 'FOLLOWERS')
  assert.throws(() => f.index.updateSettings(f.owner.id, { enabled: true }), /不能开启/)
  f.store.setSetting('world_visibility', 'PUBLIC')
  f.index.updateSettings(f.owner.id, { enabled: true })
  f.index.rebuild(f.owner.id)
  assert.equal(f.index.search('alpha').list.length, 3)
  f.store.setSetting('access_password_enabled', '1')
  const rebuilt = f.index.rebuild(f.owner.id)
  assert.equal(rebuilt.enabled, false)
  assert.equal(rebuilt.reason, 'PASSWORD_ENABLED')
  assert.equal(f.index.search('alpha').list.length, 0)
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM search_doc_index').get().n, 0)
})

test('search output applies sensitive rules and drops blocked documents', async (t) => {
  const f = await fixture(t)
  f.social.addSensitiveRule(f.owner.id, { pattern: 'alpha', action: 'MASK', replacement: '***' })
  f.index.updateSettings(f.owner.id, { enabled: true })
  f.index.rebuild(f.owner.id)
  const masked = f.index.search('alpha')
  assert.equal(masked.list.length, 3)
  assert.equal(masked.list.every((row) => row.title.includes('***')), true)
  f.social.addSensitiveRule(f.owner.id, { pattern: 'public alpha', action: 'BLOCK' })
  f.index.rebuild(f.owner.id)
  const filtered = f.index.search('alpha')
  assert.equal(filtered.list.some((row) => row.title.includes('Public')), false)
})