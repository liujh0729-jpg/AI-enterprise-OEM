import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalFeed } from '../lib/local-feed.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-feed-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  const member = auth.createMember(owner.id, { username: 'member', password: 'member-pass-123' })
  const other = auth.createMember(owner.id, { username: 'other', password: 'other-pass-123' })
  const content = new LocalContent(store, auth)
  const feed = new LocalFeed(store, auth, content)
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  const as = (user) => ({ id: user.id, role: user.role, username: user.username })
  return { store, auth, owner, member, other, content, feed, asOwner: as(owner), asMember: as(member), asOther: as(other) }
}
function follow(store, followerId, followeeId) {
  store.db.prepare('INSERT INTO world_follows(follower_world_user_id,followee_world_user_id,created_at) VALUES(?,?,?)').run(followerId, followeeId, Date.now())
}
function befriend(store, a, b) {
  store.db.prepare("INSERT INTO world_friendships(user_a_id,user_b_id,status,created_at) VALUES(?,?, 'ACTIVE', ?)").run(a, b, Date.now())
}

test('feed hides non-public content from strangers and shows it to followers', async (t) => {
  const f = await fixture(t)
  f.content.create(f.owner.id, { kind: 'blog', title: '公开', body: 'hi', visibility: 'PUBLIC' })
  f.content.create(f.owner.id, { kind: 'blog', title: '关注可见', body: 'secret', visibility: 'FOLLOWERS' })
  const anon = f.feed.feed(null, {}).items.map((item) => item.content.title)
  assert.deepEqual(anon, ['公开'])
  const stranger = f.feed.feed(f.asMember, {}).items.map((item) => item.content.title)
  assert.deepEqual(stranger, ['公开'])
  follow(f.store, f.member.id, f.owner.id)
  const follower = f.feed.feed(f.asMember, {}).items.map((item) => item.content.title)
  assert.deepEqual(follower.sort(), ['公开', '关注可见'].sort())
})

test('reaction toggles, switches kind and counts uniquely per user', async (t) => {
  const f = await fixture(t)
  const created = f.content.create(f.owner.id, { kind: 'blog', title: 'x', body: 'y', visibility: 'PUBLIC' })
  let result = f.feed.react(f.asMember, created.id, 'like')
  assert.equal(result.mine, 'like')
  assert.equal(result.counts.like, 1)
  result = f.feed.react(f.asMember, created.id, 'love')
  assert.equal(result.mine, 'love')
  assert.equal(result.counts.like, undefined)
  assert.equal(result.counts.love, 1)
  result = f.feed.react(f.asMember, created.id, 'love')
  assert.equal(result.mine, null)
  assert.equal(result.total, 0)
  assert.throws(() => f.feed.react(f.asMember, created.id, 'angry'), /回应/)
  assert.throws(() => f.feed.react(null, created.id, 'like'), /登录/)
})

test('share visibility can only narrow, never widen, and respects followers', async (t) => {
  const f = await fixture(t)
  const created = f.content.create(f.owner.id, { kind: 'blog', title: 'f', body: 'b', visibility: 'FOLLOWERS' })
  follow(f.store, f.member.id, f.owner.id)
  const share = f.feed.share(f.asMember, created.id, { body: '转发带话', visibility: 'PUBLIC' })
  assert.equal(share.visibility, 'FOLLOWERS')
  assert.equal(f.feed.feed(null, { type: 'share' }).items.length, 0)
  assert.equal(f.feed.feed(f.asMember, { type: 'share' }).items.length, 1)
  assert.equal(f.feed.feed(f.asMember, { type: 'share' }).items[0].body, '转发带话')
})

test('saves are private and stories expire', async (t) => {
  const f = await fixture(t)
  const created = f.content.create(f.owner.id, { kind: 'blog', title: 's', body: 'b', visibility: 'PUBLIC' })
  f.feed.save(f.asMember, created.id, true)
  assert.equal(f.feed.saved(f.asMember).length, 1)
  assert.equal(f.feed.saved(f.asOther).length, 0)
  f.feed.save(f.asMember, created.id, false)
  assert.equal(f.feed.saved(f.asMember).length, 0)

  const story = f.feed.addStory(f.asOwner, { caption: '今天', visibility: 'PUBLIC' })
  assert.equal(f.feed.stories(null).length, 1)
  f.store.db.prepare('UPDATE stories SET expires_at=? WHERE id=?').run(Date.now() - 1, story.id)
  assert.equal(f.feed.stories(null).length, 0)
  assert.equal(f.feed.cleanupStories(), 1)
})

test('hide, report and meta defaults behave', async (t) => {
  const f = await fixture(t)
  const created = f.content.create(f.owner.id, { kind: 'blog', title: 'h', body: 'b', visibility: 'PUBLIC' })
  f.feed.hide(f.asMember, created.id, 7)
  assert.equal(f.feed.feed(f.asMember, {}).items.length, 0)
  assert.equal(f.feed.feed(f.asOther, {}).items.length, 1)
  const report = f.feed.report(f.asMember, created.id, '不合适')
  assert.equal(f.feed.reports()[0].status, 'OPEN')
  f.feed.resolveReport(report.id, 'RESOLVED')
  assert.equal(f.feed.reports()[0].status, 'RESOLVED')
  const meta = f.feed.meta()
  assert.equal(meta.preset, 'SNS')
  assert.equal(meta.feedSort, 'time')
  assert.deepEqual(meta.themeSet, ['forest', 'ocean', 'sunset', 'midnight'])
})

test('feed pagination returns a stable cursor', async (t) => {
  const f = await fixture(t)
  for (let i = 0; i < 25; i += 1) f.content.create(f.owner.id, { kind: 'blog', title: `p${i}`, body: 'b', visibility: 'PUBLIC' })
  const first = f.feed.feed(null, { limit: 10 })
  assert.equal(first.items.length, 10)
  assert.ok(first.nextBefore)
  const second = f.feed.feed(null, { limit: 10, before: first.nextBefore })
  assert.equal(second.items.length, 10)
  assert.ok(!first.items.some((item) => second.items.some((next) => next.id === item.id)))
})
