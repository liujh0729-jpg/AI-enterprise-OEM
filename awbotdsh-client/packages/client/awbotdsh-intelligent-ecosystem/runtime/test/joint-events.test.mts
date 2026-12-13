import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalEvents } from '../lib/local-events.js'
import { SocialService } from '../lib/social.js'
import { Runtime } from '../lib/runtime.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-joint-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const events = new LocalEvents(store)
  const credentials = new Map()
  const social = new SocialService(store, {
    async getCredential(name) { return credentials.get(name) || null },
    async setCredential(name, value) { if (value) credentials.set(name, value); else credentials.delete(name) },
  })
  const runtime = new Runtime({ dataDir: path.join(dir, 'data') })
  runtime.store = store
  runtime.localAuth = auth
  runtime.socialService = social
  runtime.localEvents = events
  store.set('world_id', '11111111-1111-4111-8111-111111111111')
  t.after(async () => { try { store.db.close() } catch {} ; await rm(dir, { recursive: true, force: true }) })
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  store.setSetting('registration_mode', 'OPEN')
  const member = auth.register({ username: 'alice', password: 'alice-pass-123', displayName: 'Alice' })
  return { store, auth, events, social, runtime, owner, member }
}

test('joint events are signed, cached, joined with a local ticket and verified', async (t) => {
  const f = await fixture(t)
  let created = null
  let cancelled = null
  f.runtime.localPlatform = {
    createEvent: async (body) => {
      created = body
      return { id: 'event-1', hostWorldId: body.payload.hostWorldId, ...body.payload, publicKey: body.publicKey, signature: body.signature, payload: body.payload }
    },
    listEvents: async () => ({ list: [] }),
    cancelEvent: async (id) => { cancelled = id; return { cancelled: true } },
  }
  const event = await f.runtime.createJointEvent(f.owner, { title: '联合读书会', startAt: Date.now() + 60_000 })
  assert.equal(event.id, 'event-1')
  assert.equal(created.payload.type, 'small-world-event')
  assert.ok(created.signature)
  assert.equal(f.runtime.jointEvents(f.member)[0].joined, false)

  const ticket = await f.runtime.joinJointEvent(f.member, 'event-1')
  assert.equal(ticket.payload.type, 'small-world-event-ticket')
  assert.equal(ticket.payload.eventId, 'event-1')
  assert.equal(f.runtime.jointEvents(f.member)[0].joined, true)
  const claims = f.runtime.verifyJointTicket(ticket)
  assert.equal(claims.attendeeUserId, f.member.id)

  const tampered = { ...ticket, payload: { ...ticket.payload, attendeeUserId: 'someone-else' } }
  assert.throws(() => f.runtime.verifyJointTicket(tampered), /票据签名无效/)

  await f.runtime.cancelJointEvent(f.owner, 'event-1')
  assert.equal(cancelled, 'event-1')
  await assert.rejects(f.runtime.createJointEvent(f.member, { title: 'x', startAt: Date.now() }), /仅主人/)
})
