import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import { Store } from '../lib/storage.js'
import { LocalAuth } from '../lib/local-auth.js'
import { LocalPoints } from '../lib/local-points.js'
import { LocalPayment } from '../lib/local-payment.js'

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'small-payment-'))
  const store = new Store(path.join(dir, 'data'))
  const auth = new LocalAuth(store)
  const points = new LocalPoints(store, auth)
  const payment = new LocalPayment(store, auth, points, path.join(dir, 'data'))
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })
  return { dir, store, auth, points, payment }
}
function configuredPayment(f) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return f.payment.setConfig(f.auth.owner().id, {
    enabled: true,
    appId: '2026000000000000',
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    alipayPublicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  })
}

test('alipay precreate/query credits points only once and verifies amount', async (t) => {
  const f = await fixture(t)
  const owner = f.auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  f.store.setSetting('registration_mode', 'OPEN')
  const member = f.auth.register({ username: 'member', password: 'member-pass-123' })
  f.store.setSetting('points_enabled', '1')
  f.store.setSetting('points_purchase_enabled', '1')
  await configuredPayment(f)
  const pack = f.payment.createPackage(owner.id, { name: '10 points', priceCents: 100, points: 10 })
  let queryCalls = 0
  const fetchImpl = async (_url, options) => {
    const method = new URLSearchParams(options.body).get('method')
    if (method === 'alipay.trade.precreate') return new Response(JSON.stringify({ alipay_trade_precreate_response: { code: '10000', qr_code: 'https://qr.alipay.com/test' } }), { status: 200 })
    queryCalls += 1
    const biz = JSON.parse(new URLSearchParams(options.body).get('biz_content'))
    return new Response(JSON.stringify({ alipay_trade_query_response: { code: '10000', trade_status: 'TRADE_SUCCESS', out_trade_no: biz.out_trade_no, total_amount: '1.00', trade_no: 'trade-1' } }), { status: 200 })
  }
  const order = await f.payment.createOrder(member.id, pack.id, { fetchImpl, verify: false })
  assert.equal(order.status, 'QR_READY')
  assert.equal(order.amountCents, 100)
  let result = await f.payment.queryOrder(order.id, member.id, { fetchImpl, verify: false })
  assert.equal(result.status, 'CREDITED')
  assert.equal(f.points.publicAccount(member.id).balance, 10)
  result = await f.payment.queryOrder(order.id, member.id, { fetchImpl, verify: false })
  assert.equal(result.status, 'CREDITED')
  assert.equal(f.points.publicAccount(member.id).balance, 10)
  assert.equal(queryCalls, 1)
})

test('alipay amount mismatch never credits and requires owner configuration', async (t) => {
  const f = await fixture(t)
  const owner = f.auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  f.store.setSetting('registration_mode', 'OPEN')
  const member = f.auth.register({ username: 'member', password: 'member-pass-123' })
  f.store.setSetting('points_enabled', '1')
  f.store.setSetting('points_purchase_enabled', '1')
  await configuredPayment(f)
  const pack = f.payment.createPackage(owner.id, { name: 'pack', priceCents: 100, points: 10 })
  const fetchImpl = async (_url, options) => {
    const method = new URLSearchParams(options.body).get('method')
    if (method === 'alipay.trade.precreate') return new Response(JSON.stringify({ alipay_trade_precreate_response: { code: '10000', qr_code: 'qr' } }), { status: 200 })
    return new Response(JSON.stringify({ alipay_trade_query_response: { code: '10000', trade_status: 'TRADE_SUCCESS', total_amount: '9.99', trade_no: 'trade-2' } }), { status: 200 })
  }
  const order = await f.payment.createOrder(member.id, pack.id, { fetchImpl, verify: false })
  await assert.rejects(() => f.payment.queryOrder(order.id, member.id, { fetchImpl, verify: false }), /金额不匹配/)
  assert.equal(f.points.publicAccount(member.id).balance, 0)
  const empty = await fixture(t)
  empty.auth.setupOwner({ username: 'owner', password: 'owner-pass-123' })
  assert.equal(empty.payment.config().enabled, false)
})