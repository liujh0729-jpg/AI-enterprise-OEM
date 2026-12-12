import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalPoints } from '../lib/local-points.js'
import { LocalSocial } from '../lib/local-social.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-sensitive-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const content = new LocalContent(store, auth)
  const points = new LocalPoints(store, auth)
  const social = new LocalSocial(store, auth, content, points)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  store.setSetting('registration_mode', 'OPEN')
  const member = auth.register({ username: 'member', password: 'member-pass-123' })
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { store, auth, content, points, social, owner, member, viewer: { id: member.id, role: 'MEMBER', username: 'member', display_name: 'Member' } }
}

test('comments mask or block by rule and honor the comment toggle', async (t) => {
  const f = await fixture(t)
  f.social.addSensitiveRule(f.owner.id, { pattern: 'bad', action: 'MASK', replacement: '***' })
  const row = f.content.create(f.owner.id, { kind: 'blog', title: 'Post', body: 'body' })
  const masked = f.content.addComment(f.viewer, row.id, 'a bad word')
  assert.equal(masked.body, 'a *** word')
  assert.equal(masked.masked, true)
  f.social.addSensitiveRule(f.owner.id, { pattern: 'blocked', action: 'BLOCK' })
  assert.throws(() => f.content.addComment(f.viewer, row.id, 'blocked text'), /不允许/)
  f.store.setSetting('sensitive_comments_enabled', '0')
  const raw = f.content.addComment(f.viewer, row.id, 'a bad word')
  assert.equal(raw.body, 'a bad word')
  assert.equal(raw.masked, false)
  assert.ok(f.store.db.prepare('SELECT COUNT(*) AS n FROM sensitive_hits').get().n >= 2)
})

test('chat messages and mystery posts always pass the sensitive filter when enabled', async (t) => {
  const f = await fixture(t)
  f.social.addSensitiveRule(f.owner.id, { pattern: 'secret', action: 'MASK', replacement: '###' })
  f.store.setSetting('sensitive_chat_enabled', '1')
  const room = f.social.createRoom(f.owner.id, { name: 'Lobby' })
  f.social.joinRoom(f.viewer, room.id)
  f.social.sendMessage(f.viewer, room.id, 'a secret message')
  assert.equal(f.social.messages(f.viewer, room.id)[0].body, 'a ### message')
  f.store.setSetting('sensitive_chat_enabled', '0')
  f.social.sendMessage(f.viewer, room.id, 'a secret message')
  assert.equal(f.social.messages(f.viewer, room.id)[1].body, 'a secret message')

  f.social.addSensitiveRule(f.owner.id, { pattern: 'forbidden', action: 'BLOCK' })
  const mystery = f.social.createMystery(f.owner.id, { name: 'M' })
  const group = f.social.createGroup(f.owner.id, mystery.id, { name: 'G' })
  f.social.joinMystery(f.viewer, mystery.id)
  assert.throws(() => f.social.addPost(f.viewer, group.id, { title: 'forbidden', body: 'x' }), /不允许/)
  assert.throws(() => f.social.addFootprint(f.viewer, 'forbidden'), /不允许/)
})