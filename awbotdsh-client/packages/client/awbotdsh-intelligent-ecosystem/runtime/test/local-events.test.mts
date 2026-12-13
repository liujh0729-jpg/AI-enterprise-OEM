import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalEvents } from '../lib/local-events.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-events-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const events = new LocalEvents(store)
  t.after(async () => { try { store.db.close() } catch {} ; await rm(dir, { recursive: true, force: true }) })
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  store.setSetting('registration_mode', 'OPEN')
  const member = auth.register({ username: 'alice', password: 'alice-pass-123' })
  return { store, auth, events, owner, member }
}

test('world events are idempotent and read state is per member', async (t) => {
  const f = await fixture(t)
  const payload = [
    { id: 'event-1', eventType: 'ANNOUNCEMENT', title: '平台公告', summary: '维护', url: 'https://aiworkin.example/notice', publishedAt: 1000 },
    { id: 'event-2', eventType: 'WORLD_FEATURED', title: '世界上榜', summary: '', url: null, publishedAt: 2000 },
  ]
  assert.equal(f.events.upsertMany(payload), 2)
  assert.equal(f.events.upsertMany(payload), 0)
  assert.equal(f.events.list(f.owner).length, 2)
  assert.equal(f.events.list(f.owner)[0].id, 'event-2')
  assert.equal(f.events.unreadCount(f.owner), 2)
  f.events.markRead(f.owner, 'event-1')
  assert.equal(f.events.unreadCount(f.owner), 1)
  assert.equal(f.events.list(f.owner).find((item) => item.id === 'event-1').read, true)
  assert.equal(f.events.unreadCount(f.member), 2)
})
