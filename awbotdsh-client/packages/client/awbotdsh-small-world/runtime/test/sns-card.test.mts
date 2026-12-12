import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { Runtime } from '../lib/runtime.js'

test('world card carries preset, template, theme, langs, tags and story capability only', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-card-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const content = new LocalContent(store, auth)
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  store.setSetting('world_preset', 'SOLO')
  store.setSetting('world_template', 'journal')
  store.setSetting('theme', 'sunset')
  store.setSetting('default_language', 'ja')
  store.setSetting('tagline', '慢慢写')
  store.setSetting('publish_tags', JSON.stringify(['写作', '旅行', '摄影']))
  store.setSetting('world_stories_enabled', '0')
  const context = { store, localAuth: auth, localContent: content, localSocial: { mystery: () => null, rooms: () => [] }, open: true }
  const card = Runtime.prototype.dhtCard.call(context)
  assert.equal(card.preset, 'SOLO')
  assert.equal(card.template, 'journal')
  assert.equal(card.theme, 'sunset')
  assert.deepEqual(card.langs, ['ja'])
  assert.equal(card.tagline, '慢慢写')
  assert.deepEqual(card.tags, ['写作', '旅行', '摄影'])
  assert.equal(card.features.stories, false)
  assert.equal(card.name !== undefined, true)
  assert.equal(card.publicMystery, null)
  const text = JSON.stringify(card)
  assert.equal(text.includes('password'), false)
})
