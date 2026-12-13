import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalPoints } from '../lib/local-points.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-local-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const content = new LocalContent(store, auth)
  const points = new LocalPoints(store, auth)
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { store, auth, content, points }
}

test('owner setup, member invite, login and session', async (t) => {
  const { auth, store } = await fixture(t)
  assert.equal(auth.hasOwner(), false)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123', displayName: 'Owner' })
  assert.equal(owner.role, 'OWNER')
  assert.equal(auth.hasOwner(), true)
  assert.throws(() => auth.setupOwner({ username: 'other', password: 'other-pass-123' }), /主人已初始化/)
  store.setSetting('registration_mode', 'INVITE')
  const invite = auth.createInvite(owner.id)
  const member = auth.register({ username: 'member', password: 'member-pass-123', inviteCode: invite.code })
  assert.equal(member.role, 'MEMBER')
  assert.throws(() => auth.register({ username: 'second', password: 'second-pass-123', inviteCode: invite.code }), /邀请码/)
  const login = auth.login('member', 'member-pass-123', { ip: '127.0.0.1' })
  assert.ok(login.token && login.csrf)
  const session = auth.session(login.token)
  assert.equal(session.user.id, member.id)
  assert.equal(auth.verifyCsrf(session, login.csrf), true)
  assert.equal(auth.verifyCsrf(session, 'wrong'), false)
})

test('content visibility, comments and soft delete', async (t) => {
  const { store, auth, content } = await fixture(t)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123', displayName: 'Owner' })
  store.setSetting('registration_mode', 'OPEN')
  const member = auth.register({ username: 'member', password: 'member-pass-123' })
  const hidden = content.create(owner.id, { kind: 'blog', title: 'Hidden', body: 'secret', visibility: 'FOLLOWERS' })
  const publicRow = content.create(owner.id, { kind: 'blog', title: 'Public', body: 'hello', visibility: 'PUBLIC' })
  assert.equal(content.list(null).some((row) => row.id === hidden.id), false)
  assert.equal(content.list(null).some((row) => row.id === publicRow.id), true)
  assert.equal(content.list({ id: member.id, role: 'MEMBER', username: 'member', display_name: 'Member' }).some((row) => row.id === hidden.id), false)
  assert.throws(() => content.create(member.id, { title: 'nope' }), /仅主人/)
  const comment = content.addComment({ id: member.id, role: 'MEMBER', username: 'member', display_name: 'Member' }, publicRow.id, 'nice')
  assert.equal(comment.body, 'nice')
  assert.equal(content.comments(publicRow.id, null).length, 1)
  content.remove(owner.id, publicRow.id)
  assert.equal(content.list(null).some((row) => row.id === publicRow.id), false)
  assert.equal(content.world(null).defaultLanguage, 'zh-CN')
  content.updateSettings(owner.id, { defaultLanguage: 'ja' })
  assert.equal(content.world(null).defaultLanguage, 'ja')
  assert.throws(() => content.updateSettings(owner.id, { defaultLanguage: 'xx' }), /语言/)
})

test('points are idempotent, never negative, and expire rewards atomically', async (t) => {
  const { store, auth, points } = await fixture(t)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123', displayName: 'Owner' })
  store.setSetting('registration_mode', 'OPEN')
  const member = auth.register({ username: 'member', password: 'member-pass-123' })
  store.setSetting('points_enabled', '1')
  points.updateRule(owner.id, { eventType: 'DAILY_CHECKIN', points: 3, dailyLimit: 1, enabled: true })
  const first = points.checkin(member.id)
  assert.equal(first.duplicate, false)
  assert.equal(points.publicAccount(member.id).balance, 3)
  const second = points.checkin(member.id)
  assert.equal(second, null)
  assert.throws(() => points.adjust(owner.id, member.id, -10, 'too much'), /余额不足/)
  const reward = points.createReward(owner.id, { name: 'Badge', cost: 2, rewardType: 'BADGE', stock: 1 })
  const redeemed = points.redeem(member.id, reward.id, 'redeem-1')
  assert.equal(redeemed.duplicate, false)
  assert.equal(points.publicAccount(member.id).balance, 1)
  assert.equal(points.badges(member.id).length, 1)
  const duplicate = points.redeem(member.id, reward.id, 'redeem-1')
  assert.equal(duplicate.duplicate, true)
  assert.equal(points.publicAccount(member.id).balance, 1)

  const fulfilled = points.fulfillRedemption(owner.id, redeemed.redemption.id)
  assert.equal(fulfilled.status, 'FULFILLED')
  const sticker = points.createReward(owner.id, { name: 'Sticker', cost: 1, rewardType: 'CUSTOM', stock: 1 })
  const secondRedeem = points.redeem(member.id, sticker.id, 'redeem-2')
  assert.equal(points.publicAccount(member.id).balance, 0)
  const cancelled = points.cancelRedemption(owner.id, secondRedeem.redemption.id)
  assert.equal(cancelled.status, 'CANCELLED')
  assert.equal(points.publicAccount(member.id).balance, 1)
  assert.equal(points.rewards().find((row) => row.id === sticker.id).stock, 1)
})