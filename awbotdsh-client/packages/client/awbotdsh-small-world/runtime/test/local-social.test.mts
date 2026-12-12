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
import { LocalAccess } from '../lib/local-access.js'

async function fixture(t, notifier = null) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-social-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const content = new LocalContent(store, auth)
  const points = new LocalPoints(store, auth)
  const social = new LocalSocial(store, auth, content, points, notifier)
  const access = new LocalAccess(store, auth)
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123', displayName: 'Owner' })
  store.setSetting('registration_mode', 'OPEN')
  const member = auth.register({ username: 'member', password: 'member-pass-123', displayName: 'Member' })
  return { store, auth, content, points, social, access, owner, member }
}

test('access password gates reads and unlocks with scoped sessions', async (t) => {
  const f = await fixture(t)
  assert.equal(f.access.canRead(null, null), true)
  f.access.setPassword(f.owner.id, { password: 'visit-pass-123', scope: 'VISITORS_ONLY' })
  assert.equal(f.access.canRead(null, null), false)
  assert.equal(f.access.canRead(f.member, null), true)
  const unlocked = f.access.unlock('visit-pass-123', '127.0.0.1')
  assert.ok(unlocked.token)
  assert.equal(f.access.canRead(null, unlocked.token), true)
  f.access.setPassword(f.owner.id, { password: 'visit-pass-456', scope: 'EVERYONE' })
  assert.equal(f.access.canRead(f.member, unlocked.token), false)
  assert.equal(f.access.canRead(f.member, f.access.unlock('visit-pass-456', '127.0.0.1').token), true)
})

test('relations, accounts, footprints, chat rooms and mystery basics', async (t) => {
  const f = await fixture(t)
  const memberViewer = { id: f.member.id, role: 'MEMBER', username: 'member', display_name: 'Member' }
  f.social.follow(memberViewer, f.owner.id)
  assert.equal(f.social.relation(f.member.id, f.owner.id).following, true)
  assert.equal(f.social.friendRequest(memberViewer, f.owner.id).status, 'PENDING')
  f.social.friendAccept({ id: f.owner.id, role: 'OWNER' }, f.member.id)
  assert.equal(f.social.relation(f.member.id, f.owner.id).friend, true)

  f.social.setAccount(memberViewer, { kind: 'telegram', value: '@member', visibility: 'PUBLIC' })
  assert.equal(f.social.accounts(f.member.id, null).length, 1)
  assert.equal(f.social.accounts(f.member.id, null)[0].value, '@member')

  f.social.addFootprint(memberViewer, 'hello')
  assert.equal(f.social.footprints({ id: f.owner.id, role: 'OWNER' }).length, 1)
  assert.throws(() => f.social.addFootprint(memberViewer, 'again'), /今天/)

  const room = f.social.createRoom(f.owner.id, { name: 'Lobby', visibility: 'MEMBERS' })
  f.social.joinRoom(memberViewer, room.id)
  f.social.sendMessage(memberViewer, room.id, 'hi')
  assert.equal(f.social.messages(memberViewer, room.id)[0].body, 'hi')

  const mystery = f.social.createMystery(f.owner.id, { name: 'Mystery' })
  const group = f.social.createGroup(f.owner.id, mystery.id, { name: 'Group' })
  assert.throws(() => f.social.addPost(memberViewer, group.id, { title: 'Post', body: 'Body' }), /加入秘境/)
  f.social.joinMystery(memberViewer, mystery.id)
  f.social.addPost(memberViewer, group.id, { title: 'Post', body: 'Body' })
  assert.equal(f.social.posts(memberViewer, group.id).length, 1)
  const activity = f.social.createActivity(f.owner.id, mystery.id, { title: 'Meet' })
  f.social.signup(memberViewer, activity.id)
  f.social.markAttendance(f.owner.id, activity.id, f.member.id)
})

test('local 1v1 chat stays between participants', async (t) => {
  const f = await fixture(t)
  const other = f.auth.register({ username: 'other', password: 'other-pass-123', displayName: 'Other' })
  const member = { id: f.member.id, role: 'MEMBER', username: 'member', display_name: 'Member' }
  const otherViewer = { id: other.id, role: 'MEMBER', username: 'other', display_name: 'Other' }
  const outsider = f.auth.register({ username: 'outsider', password: 'outsider-pass-123', displayName: 'Outsider' })
  const thread = f.social.openDirect(member, other.id)
  f.social.sendDirect(member, thread.id, 'hello')
  assert.equal(f.social.directMessages(otherViewer, thread.id)[0].body, 'hello')
  assert.equal(f.social.directThreads(member)[0].otherName, 'Other')
  assert.throws(() => f.social.directMessages({ id: outsider.id, role: 'MEMBER', username: 'outsider' }, thread.id), /无权/)
  assert.equal(f.social.deleteDirectMessage(member, f.social.directMessages(member, thread.id)[0].id).deleted, true)
})

test('sensitive rules mask or block local social content', async (t) => {
  const f = await fixture(t)
  f.social.addSensitiveRule(f.owner.id, { pattern: 'bad', action: 'MASK', replacement: '***' })
  assert.equal(f.social.applySensitive('a bad word'), 'a *** word')
  f.social.addSensitiveRule(f.owner.id, { pattern: 'blocked', action: 'BLOCK' })
  assert.throws(() => f.social.applySensitive('blocked'), /不允许/)
})

test('AIworkin notifications target owners and bound members only', async (t) => {
  const events = []
  const f = await fixture(t, (event) => { events.push(event) })
  const bound = f.auth.register({ username: 'bound', password: 'bound-pass-123', displayName: 'Bound' })
  f.auth.bindAiworkin(bound.id, { userId: '4f1c0f6c-6d63-4d2b-9b4a-1a1c2d3e4f50', username: 'Bound', displayName: 'Bound', proof: 'proof-bound', proofExpiresAt: Date.now() + 60_000 })
  const unbound = f.auth.register({ username: 'unbound', password: 'unbound-pass-123', displayName: 'Unbound' })
  const viewer = { id: f.member.id, role: 'MEMBER', username: 'member', display_name: 'Member' }

  f.social.follow(viewer, f.owner.id)
  assert.deepEqual(events.at(-1), {
    eventType: 'FOLLOW', eventId: `follow:${f.member.id}:${f.owner.id}`, actorName: 'Member', path: '/', targetType: 'OWNER',
  })

  const boundId = '4f1c0f6c-6d63-4d2b-9b4a-1a1c2d3e4f50'
  f.social.follow(viewer, bound.id)
  assert.deepEqual(events.at(-1), {
    eventType: 'FOLLOW', eventId: `follow:${f.member.id}:${bound.id}`, actorName: 'Member', path: '/', targetType: 'MEMBER', targetUserId: boundId, targetMemberId: bound.id, targetProof: 'proof-bound',
  })

  const beforeUnbound = events.length
  f.social.follow(viewer, unbound.id)
  assert.equal(events.length, beforeUnbound)

  const boundViewer = { id: bound.id, role: 'MEMBER', username: 'bound', display_name: 'Bound' }
  const ownerThread = f.social.openDirect(boundViewer, f.owner.id)
  f.social.sendDirect(boundViewer, ownerThread.id, 'private body')
  const ownerDirect = events.at(-1)
  assert.equal(ownerDirect.eventType, 'DIRECT_MESSAGE')
  assert.equal(ownerDirect.targetType, 'OWNER')
  assert.equal(ownerDirect.actorName, 'Bound')
  assert.equal(ownerDirect.path, `/#chat-direct-${ownerThread.id}`)
  assert.ok(!JSON.stringify(ownerDirect).includes('private body'))

  const bound2 = f.auth.register({ username: 'bound2', password: 'bound2-pass-123', displayName: 'Bound2' })
  f.auth.bindAiworkin(bound2.id, { userId: '5f1c0f6c-6d63-4d2b-9b4a-1a1c2d3e4f51', username: 'Bound2', displayName: 'Bound2', proof: 'proof-bound2', proofExpiresAt: Date.now() + 60_000 })
  const memberThread = f.social.openDirect(boundViewer, bound2.id)
  f.social.sendDirect(boundViewer, memberThread.id, 'peer body')
  const memberDirect = events.at(-1)
  assert.equal(memberDirect.eventType, 'DIRECT_MESSAGE')
  assert.equal(memberDirect.targetType, 'MEMBER')
  assert.equal(memberDirect.targetUserId, '5f1c0f6c-6d63-4d2b-9b4a-1a1c2d3e4f51')
  assert.equal(memberDirect.targetMemberId, bound2.id)
  assert.equal(memberDirect.targetProof, 'proof-bound2')
  assert.equal(memberDirect.path, `/#chat-direct-${memberThread.id}`)
  assert.ok(!JSON.stringify(memberDirect).includes('peer body'))

  const beforeUnboundDirect = events.length
  const quietThread = f.social.openDirect(boundViewer, unbound.id)
  f.social.sendDirect(boundViewer, quietThread.id, 'quiet body')
  assert.equal(events.length, beforeUnboundDirect)
})

test('local binding stores the proof returned by the platform but never exposes it', async (t) => {
  const f = await fixture(t)
  const account = '4f1c0f6c-6d63-4d2b-9b4a-1a1c2d3e4f50'
  const user = f.auth.register({ username: 'proof-bound', password: 'proof-pass-123', displayName: 'Proof Bound' })
  const publicUser = f.auth.bindAiworkin(user.id, {
    userId: account,
    username: 'proof-bound',
    displayName: 'Proof Bound',
    bindProof: 'header.payload.signature',
    proofExpiresAt: Date.now() + 60_000,
  })
  assert.equal(publicUser.aiworkinUserId, account)
  assert.equal(publicUser.aiworkinDisplayName, 'Proof Bound')
  assert.equal('aiworkinBindProof' in publicUser, false)
  const row = f.auth.userById(user.id)
  assert.equal(row.aiworkin_bind_proof, 'header.payload.signature')
  assert.equal(row.aiworkin_proof_expires_at > Date.now(), true)
})