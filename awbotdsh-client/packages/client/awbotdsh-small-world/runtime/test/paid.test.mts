import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalContent } from '../lib/local-content.js'
import { LocalPoints } from '../lib/local-points.js'
import { LocalPaidAccess } from '../lib/local-paid.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-paid-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const content = new LocalContent(store, auth)
  const points = new LocalPoints(store, auth)
  const paid = new LocalPaidAccess(store, auth, points)
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  const owner = auth.setupOwner({ username: 'owner', password: 'owner-pass-1' })
  const member = auth.createMember(owner.id, { username: 'alice', password: 'alice-pass-1' })
  const buyer = auth.createMember(owner.id, { username: 'bob', password: 'bob-pass-1' })
  store.setSetting('points_enabled', '1')
  const ownerRow = auth.userById(owner.id)
  const memberRow = auth.userById(member.id)
  const buyerRow = auth.userById(buyer.id)
  return { store, auth, content, points, paid, owner: ownerRow, member: memberRow, buyer: buyerRow }
}

test('付费阅读：买家扣灵晶、作者入账、主人免费', async (t) => {
  const f = await fixture(t)
  const post = f.content.create(f.owner.id, { kind: 'blog', title: '付费文章', body: '正文' })
  f.paid.setContentPrice(f.owner.id, post.id, 5)
  f.points.add(f.buyer.id, 20, 'TEST_GRANT', { idempotencyKey: 'grant-bob' })
  f.points.add(f.member.id, 20, 'TEST_GRANT', { idempotencyKey: 'grant-alice' })

  // 主人自己读不收费。
  assert.deepEqual(f.paid.contentAccess(post.id, f.owner), { price: 5, unlocked: true })

  // 未解锁时只拿到锁定视图。
  assert.deepEqual(f.paid.contentAccess(post.id, f.buyer), { price: 5, unlocked: false })

  const result = f.paid.unlockContent(f.buyer, post.id)
  assert.equal(result.unlocked, true)
  assert.equal(f.points.accountRow(f.buyer.id).balance, 15)
  assert.equal(f.points.accountRow(f.member.id).balance, 20)
  assert.equal(f.paid.contentAccess(post.id, f.buyer).unlocked, true)

  // 重复购买幂等：不再扣费。
  const again = f.paid.unlockContent(f.buyer, post.id)
  assert.equal(again.duplicate, true)
  assert.equal(f.points.accountRow(f.buyer.id).balance, 15)
})

test('付费下载：附件价格生效，重复解锁不重复扣费', async (t) => {
  const f = await fixture(t)
  f.store.db.prepare("INSERT INTO files(id,path,sha256,size,mime,ref_count,created_at) VALUES('file-1','p','s',10,'text/plain',1,?)").run(Date.now())
  f.paid.setFilePrice(f.owner.id, 'file-1', 3)
  f.points.add(f.buyer.id, 10, 'TEST_GRANT', { idempotencyKey: 'grant-bob' })
  assert.equal(f.paid.fileAccess('file-1', f.buyer).unlocked, false)
  f.paid.unlockFile(f.buyer, 'file-1')
  assert.equal(f.points.accountRow(f.buyer.id).balance, 7)
  assert.equal(f.paid.fileAccess('file-1', f.buyer).unlocked, true)
  f.paid.unlockFile(f.buyer, 'file-1')
  assert.equal(f.points.accountRow(f.buyer.id).balance, 7)
})

test('余额不足时拒绝购买且不解锁', async (t) => {
  const f = await fixture(t)
  const post = f.content.create(f.owner.id, { kind: 'blog', title: '付费文章', body: '正文' })
  f.paid.setContentPrice(f.owner.id, post.id, 50)
  f.points.add(f.buyer.id, 5, 'TEST_GRANT', { idempotencyKey: 'grant-bob' })
  assert.throws(() => f.paid.unlockContent(f.buyer, post.id), /余额不足/)
  assert.equal(f.paid.contentAccess(post.id, f.buyer).unlocked, false)
  assert.equal(f.points.accountRow(f.buyer.id).balance, 5)
})

test('只有主人能设置价格，负价被拒', async (t) => {
  const f = await fixture(t)
  const post = f.content.create(f.owner.id, { kind: 'blog', title: 'x', body: 'y' })
  assert.throws(() => f.paid.setContentPrice(f.member.id, post.id, 5), /仅主人/)
  assert.throws(() => f.paid.setContentPrice(f.owner.id, post.id, -1), /非负整数/)
})
