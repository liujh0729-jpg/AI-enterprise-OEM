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
import { LocalChannels } from '../lib/local-channels.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-channel-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const content = new LocalContent(store, auth)
  const points = new LocalPoints(store, auth)
  const social = new LocalSocial(store, auth, content, points)
  const channels = new LocalChannels(store, auth, social)
  t.after(async () => { try { store.db.close() } catch {} ; await rm(dir, { recursive: true, force: true }) })
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  return { store, auth, social, channels, owner }
}

test('private channels issue one-time invites and serve subscribed messages', async (t) => {
  const f = await fixture(t)
  const room = f.social.createRoom(f.owner.id, { name: '会员频道', visibility: 'MEMBERS' })
  f.social.sendMessage(f.owner, room.id, '欢迎加入')
  const channel = f.channels.create(f.owner.id, {
    roomId: room.id,
    name: '会员频道',
    summary: '邀请制',
    entryUrl: 'http://[2001:db8::1]:17630',
  })
  assert.equal(channel.roomId, room.id)
  const invite = f.channels.createInvite(f.owner.id, channel.id)
  assert.ok(invite.code)
  const redeemed = f.channels.redeem(channel.id, invite.code, { worldId: 'guest-world', name: 'Guest', publicKey: 'guest-pk' })
  assert.ok(redeemed.token)
  const feed = f.channels.feed(channel.id, redeemed.token)
  assert.equal(feed.channel.id, channel.id)
  assert.ok(feed.messages.some((item) => item.body === '欢迎加入'))
  assert.throws(() => f.channels.feed(channel.id, 'bad-token'), /订阅凭证无效/)
  assert.throws(() => f.channels.redeem(channel.id, invite.code, {}), /邀请码无效或已过期/)
})

test('channel feed is encrypted with a wrapped channel key', async (t) => {
  const f = await fixture(t)
  const room = f.social.createRoom(f.owner.id, { name: '加密频道', visibility: 'MEMBERS' })
  f.social.sendMessage(f.owner, room.id, '机密消息')
  const channel = f.channels.create(f.owner.id, {
    roomId: room.id,
    name: '加密频道',
    entryUrl: 'http://[2001:db8::1]:17630',
  })
  const invite = f.channels.createInvite(f.owner.id, channel.id)
  const guest = f.channels.guestKeypair()
  const redeemed = f.channels.redeem(channel.id, invite.code, { encryptionPublicKey: guest.publicKey })
  assert.ok(redeemed.keyWrap?.ephemeralPublicKey)
  const channelKey = f.channels.unwrapChannelKey(redeemed.keyWrap, guest.privateKey)
  assert.equal(channelKey, f.channels.channelKey(channel.id))
  const plain = f.channels.feed(channel.id, redeemed.token)
  const envelope = f.channels.encryptFeed(channel.id, plain, Date.now())
  assert.ok(!JSON.stringify(envelope).includes('机密消息'))
  const decoded = f.channels.decryptFeed({ channelId: channel.id, channelKey }, envelope)
  assert.ok(decoded.messages.some((item) => item.body === '机密消息'))
  const tampered = { ...envelope, ciphertext: Buffer.from('tampered').toString('base64') }
  assert.throws(() => f.channels.decryptFeed({ channelId: channel.id, channelKey }, tampered))
})

test('guest caches channel cards, subscriptions and messages locally', async (t) => {
  const f = await fixture(t)
  f.channels.upsertCards([{
    id: 'card-1',
    hostWorldId: 'host-world',
    roomId: 'room-1',
    title: '会员频道',
    summary: '邀请制',
    entryUrl: 'http://[2001:db8::1]:17630',
    publicKey: 'host-pk',
    signature: 'sig',
    payload: { type: 'small-world-channel' },
  }])
  assert.equal(f.channels.cards()[0].title, '会员频道')
  f.channels.saveSubscription(f.channels.cards()[0], 'token-1')
  assert.equal(f.channels.subscriptions()[0].token, 'token-1')
  f.channels.upsertMessages('card-1', [{ id: 'm1', author: 'Owner', body: 'hello', createdAt: 1 }])
  f.channels.upsertMessages('card-1', [{ id: 'm1', author: 'Owner', body: 'hello', createdAt: 1 }])
  assert.equal(f.channels.messages('card-1').length, 1)
})
