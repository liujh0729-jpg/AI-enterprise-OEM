import { createSign, createVerify, randomBytes, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

function now() { return Date.now() }
function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function money(cents) { return (Number(cents) / 100).toFixed(2) }
function timestamp() {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')
}
function canonical(params) {
  return Object.keys(params).filter((key) => key !== 'sign' && params[key] !== undefined && params[key] !== null).sort().map((key) => `${key}=${params[key]}`).join('&')
}
function parseAlipayResponse(payload, method) {
  if (!payload || typeof payload !== 'object') throw new Error('支付宝响应为空')
  const key = `${method.replace(/\./g, '_')}_response`
  const node = payload[key]
  if (!node || typeof node !== 'object') throw new Error('支付宝响应格式错误')
  return { node, sign: node.sign || payload.sign || null }
}
function verifyNode(node, sign, publicKey) {
  if (!sign) throw new Error('支付宝响应缺少签名')
  const copy = { ...node }; delete copy.sign
  const verifier = createVerify('RSA-SHA256'); verifier.update(JSON.stringify(copy)); verifier.end()
  if (!verifier.verify(publicKey, sign, 'base64')) throw new Error('支付宝响应验签失败')
}

export class LocalPayment {
  constructor(store, auth, points, dataDir) {
    this.store = store; this.auth = auth; this.points = points; this.dataDir = path.resolve(dataDir)
    this.keyFile = path.join(this.dataDir, 'keys', 'alipay-private.pem')
  }
  owner() { return this.auth.owner() }
  isOwner(userId) { const owner = this.owner(); return !!owner && owner.id === userId }
  enabled() { return String(this.store.setting('points_purchase_enabled', '0')) === '1' && this.config().enabled }
  config() {
    const row = this.store.db.prepare('SELECT * FROM point_payment_config WHERE id=1').get()
    return {
      provider: row?.provider || 'ALIPAY_F2F', enabled: !!row?.enabled, appId: row?.app_id || '',
      alipayPublicKey: row?.alipay_public_key || '', gateway: row?.gateway || 'https://openapi.alipay.com/gateway.do',
      keySuffix: row?.key_suffix || '', hasPrivateKey: !!row?.private_key_ref,
    }
  }
  async setConfig(ownerId, input = {}) {
    if (!this.isOwner(ownerId)) throw new Error('仅主人可配置支付宝')
    const existing = this.store.db.prepare('SELECT * FROM point_payment_config WHERE id=1').get()
    const appId = text(input.appId, 64)
    const publicKey = text(input.alipayPublicKey, 5000)
    const gateway = text(input.gateway, 300) || 'https://openapi.alipay.com/gateway.do'
    if (!/^https:\/\//.test(gateway)) throw new Error('支付宝网关必须是 HTTPS')
    let keySuffix = existing?.key_suffix || ''
    let privateKeyRef = existing?.private_key_ref || null
    if (input.privateKey !== undefined) {
      const key = text(input.privateKey, 20000)
      if (!key || !key.includes('PRIVATE KEY')) throw new Error('应用私钥格式错误')
      await mkdir(path.dirname(this.keyFile), { recursive: true, mode: 0o700 })
      await writeFile(this.keyFile, key, { mode: 0o600 }); await chmod(this.keyFile, 0o600)
      privateKeyRef = 'alipay-private.pem'
      keySuffix = key.split('\n').filter((line) => line && !line.includes('PRIVATE KEY')).join('').slice(-8)
    }
    await mkdir(path.dirname(this.keyFile), { recursive: true, mode: 0o700 })
    const at = now()
    this.store.db.prepare('INSERT INTO point_payment_config(id,provider,enabled,app_id,private_key_ref,alipay_public_key,gateway,key_suffix,updated_at) VALUES(1,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,app_id=excluded.app_id,private_key_ref=excluded.private_key_ref,alipay_public_key=excluded.alipay_public_key,gateway=excluded.gateway,key_suffix=excluded.key_suffix,updated_at=excluded.updated_at')
      .run('ALIPAY_F2F', input.enabled === undefined ? 0 : input.enabled ? 1 : 0, appId, privateKeyRef, publicKey, gateway, keySuffix, at)
    return this.config()
  }
  async privateKey() {
    if (!this.config().hasPrivateKey) throw new Error('未配置支付宝应用私钥')
    return readFile(this.keyFile, 'utf8')
  }
  async call(method, biz, options = {}) {
    const config = this.config()
    if (!config.enabled || !config.appId || !config.alipayPublicKey) throw new Error('支付宝当面付未启用')
    const params = {
      app_id: config.appId, method, format: 'JSON', charset: 'utf-8', sign_type: 'RSA2',
      timestamp: timestamp(), version: '1.0', biz_content: JSON.stringify(biz),
    }
    const signer = createSign('RSA-SHA256'); signer.update(canonical(params)); signer.end()
    params.sign = signer.sign(await this.privateKey(), 'base64')
    const fetchImpl = options.fetchImpl || fetch
    const body = new URLSearchParams(params)
    const response = await fetchImpl(config.gateway, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' }, body, signal: AbortSignal.timeout(Number(options.timeoutMs) || 10000) })
    const payload = await response.json().catch(() => null)
    const parsed = parseAlipayResponse(payload, method)
    if (options.verify === false) return parsed
    verifyNode(parsed.node, parsed.sign, config.alipayPublicKey)
    return parsed
  }
  packages() {
    return this.store.db.prepare("SELECT id,name,price_cents,points,bonus_points,daily_limit,sort FROM point_purchase_packages WHERE enabled=1 ORDER BY sort,created_at").all().map((row) => ({ id: row.id, name: row.name, priceCents: row.price_cents, price: money(row.price_cents), points: row.points, bonusPoints: row.bonus_points, dailyLimit: row.daily_limit, sort: row.sort }))
  }
  createPackage(ownerId, input = {}) {
    if (!this.isOwner(ownerId)) throw new Error('仅主人可配置灵晶包')
    const price = Number(input.priceCents)
    const points = Number(input.points)
    if (!Number.isInteger(price) || price <= 0) throw new Error('价格必须为正整数分')
    if (!Number.isInteger(points) || points <= 0) throw new Error('灵晶必须为正整数')
    const id = randomUUID(); const at = now()
    this.store.db.prepare('INSERT INTO point_purchase_packages(id,name,price_cents,points,bonus_points,enabled,sort,daily_limit,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .run(id, text(input.name, 80) || '灵晶包', price, points, Number(input.bonusPoints) || 0, input.enabled === false ? 0 : 1, Number(input.sort) || 0, input.dailyLimit === undefined ? null : Number(input.dailyLimit), at, at)
    return this.packages().find((row) => row.id === id)
  }
  async createOrder(userId, packageId, options = {}) {
    if (!this.enabled()) throw new Error('灵晶购买未开启')
    if (!this.points.enabled()) throw new Error('灵晶功能未开启')
    const row = this.store.db.prepare('SELECT * FROM point_purchase_packages WHERE id=? AND enabled=1').get(packageId)
    if (!row) throw new Error('灵晶包不可用')
    if (row.daily_limit) {
      const start = new Date(); start.setHours(0, 0, 0, 0)
      const count = this.store.db.prepare('SELECT COUNT(*) AS n FROM point_purchase_orders WHERE world_user_id=? AND created_at>=?').get(userId, start.getTime()).n
      if (count >= row.daily_limit) throw new Error('今日购买次数已达上限')
    }
    const at = now(); const id = randomUUID()
    const outTradeNo = `SW${at}${randomBytes(6).toString('hex')}`.slice(0, 64)
    const snapshot = { name: row.name, priceCents: row.price_cents, points: row.points, bonusPoints: row.bonus_points }
    const expiresAt = at + (Number(this.store.setting('points_purchase_order_ttl_minutes', '15')) || 15) * 60000
    this.store.db.prepare('INSERT INTO point_purchase_orders(id,out_trade_no,world_user_id,package_id,package_snapshot_json,amount_cents,points,bonus_points,status,expires_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, outTradeNo, userId, row.id, JSON.stringify(snapshot), row.price_cents, row.points, row.bonus_points, 'CREATED', expiresAt, at, at)
    try {
      const { node } = await this.call('alipay.trade.precreate', { out_trade_no: outTradeNo, total_amount: money(row.price_cents), subject: `灵晶购买-${row.name}`.slice(0, 256), timeout_express: `${Number(this.store.setting('points_purchase_order_ttl_minutes', '15')) || 15}m` }, options)
      if (node.code !== '10000' || !node.qr_code) throw new Error(node.sub_msg || node.msg || '支付宝未返回二维码')
      this.store.db.prepare("UPDATE point_purchase_orders SET status='QR_READY',qr_code=?,updated_at=? WHERE id=?").run(node.qr_code, now(), id)
      return this.order(id, userId)
    } catch (error) {
      this.store.db.prepare("UPDATE point_purchase_orders SET status='FAILED',failure_code=?,failure_message=?,updated_at=? WHERE id=?").run('PRECREATE_FAILED', text(error.message, 500), now(), id)
      throw error
    }
  }
  order(id, userId) {
    const row = this.store.db.prepare('SELECT * FROM point_purchase_orders WHERE id=?').get(id)
    if (!row) throw new Error('订单不存在')
    if (row.world_user_id !== userId && !this.isOwner(userId)) throw new Error('无权查看订单')
    return this.publicOrder(row)
  }
  publicOrder(row) {
    return { id: row.id, outTradeNo: row.out_trade_no, packageId: row.package_id, amountCents: row.amount_cents, amount: money(row.amount_cents), points: row.points, bonusPoints: row.bonus_points, status: row.status, qrCode: row.qr_code || null, expiresAt: row.expires_at, paidAt: row.paid_at || null, creditedAt: row.credited_at || null, failureMessage: row.failure_message || null, createdAt: row.created_at }
  }
  async queryOrder(orderId, userId, options = {}) {
    const row = this.store.db.prepare('SELECT * FROM point_purchase_orders WHERE id=?').get(orderId)
    if (!row) throw new Error('订单不存在')
    if (row.world_user_id !== userId && !this.isOwner(userId)) throw new Error('无权查询订单')
    if (row.status === 'CREDITED') return this.publicOrder(row)
    const at = now()
    this.store.db.prepare('UPDATE point_purchase_orders SET query_count=query_count+1,last_query_at=?,updated_at=? WHERE id=?').run(at, at, orderId)
    let node
    try {
      ({ node } = await this.call('alipay.trade.query', { out_trade_no: row.out_trade_no }, options))
    } catch (error) {
      this.store.db.prepare("UPDATE point_purchase_orders SET status='RECONCILIATION_REQUIRED',failure_code=?,failure_message=?,updated_at=? WHERE id=?").run('QUERY_FAILED', text(error.message, 500), at, orderId)
      return this.publicOrder(this.store.db.prepare('SELECT * FROM point_purchase_orders WHERE id=?').get(orderId))
    }
    const status = node.trade_status
    if (status === 'WAIT_BUYER_PAY') {
      this.store.db.prepare("UPDATE point_purchase_orders SET status='WAITING',failure_code=NULL,failure_message=NULL,updated_at=? WHERE id=?").run(at, orderId)
      return this.publicOrder(this.store.db.prepare('SELECT * FROM point_purchase_orders WHERE id=?').get(orderId))
    }
    if (status === 'TRADE_CLOSED') {
      this.store.db.prepare("UPDATE point_purchase_orders SET status='CLOSED',updated_at=? WHERE id=?").run(at, orderId)
      return this.publicOrder(this.store.db.prepare('SELECT * FROM point_purchase_orders WHERE id=?').get(orderId))
    }
    if (status !== 'TRADE_SUCCESS' && status !== 'TRADE_FINISHED') {
      this.store.db.prepare("UPDATE point_purchase_orders SET status='RECONCILIATION_REQUIRED',failure_code=?,failure_message=?,updated_at=? WHERE id=?").run('ALIPAY_STATUS', `未知状态 ${status || ''}`, at, orderId)
      return this.publicOrder(this.store.db.prepare('SELECT * FROM point_purchase_orders WHERE id=?').get(orderId))
    }
    const expected = money(row.amount_cents)
    const config = this.config()
    try {
      if (node.out_trade_no && node.out_trade_no !== row.out_trade_no) throw new Error('订单号不匹配')
      if (String(node.total_amount) !== expected) throw new Error('支付金额不匹配')
      if (node.app_id && node.app_id !== config.appId) throw new Error('应用 ID 不匹配')
      if (node.seller_id && this.store.setting('alipay_seller_id', '') && node.seller_id !== this.store.setting('alipay_seller_id', '')) throw new Error('卖家 ID 不匹配')
    } catch (error) {
      this.store.db.prepare("UPDATE point_purchase_orders SET status='RECONCILIATION_REQUIRED',failure_code=?,failure_message=?,updated_at=? WHERE id=?").run('VERIFY_FAILED', text(error.message, 500), at, orderId)
      throw error
    }
    const ledgerKey = `alipay:${row.out_trade_no}`
    this.points.add(row.world_user_id, row.points + row.bonus_points, 'PURCHASE', { idempotencyKey: ledgerKey, refType: 'alipay_order', refId: row.id, note: row.out_trade_no })
    this.store.transaction(() => {
      this.store.db.prepare("UPDATE point_purchase_orders SET status='CREDITED',alipay_trade_no=?,paid_at=?,credited_at=?,failure_code=NULL,failure_message=NULL,updated_at=? WHERE id=?").run(node.trade_no || null, at, at, at, orderId)
      this.store.db.prepare('INSERT INTO point_payment_events(id,order_id,event,alipay_status,code,message,created_at) VALUES(?,?,?,?,?,?,?)').run(randomUUID(), orderId, 'CREDIT', status, node.code || null, null, at)
    })
    return this.publicOrder(this.store.db.prepare('SELECT * FROM point_purchase_orders WHERE id=?').get(orderId))
  }
  async closeOrder(orderId, ownerId) {
    if (!this.isOwner(ownerId)) throw new Error('仅主人可关闭订单')
    const row = this.store.db.prepare('SELECT * FROM point_purchase_orders WHERE id=?').get(orderId)
    if (!row) throw new Error('订单不存在')
    if (row.status === 'CREDITED' || row.status === 'CLOSED') return this.publicOrder(row)
    try {
      if (this.config().enabled) await this.call('alipay.trade.close', { out_trade_no: row.out_trade_no })
    } catch {}
    const at = now()
    this.store.transaction(() => {
      this.store.db.prepare("UPDATE point_purchase_orders SET status='CLOSED',failure_code='OWNER_CLOSED',failure_message='主人关闭订单',updated_at=? WHERE id=?").run(at, orderId)
      this.store.db.prepare('INSERT INTO point_payment_events(id,order_id,event,alipay_status,code,message,created_at) VALUES(?,?,?,?,?,?,?)').run(randomUUID(), orderId, 'CLOSE', row.status, 'OWNER_CLOSED', '主人关闭订单', at)
    })
    return this.publicOrder(this.store.db.prepare('SELECT * FROM point_purchase_orders WHERE id=?').get(orderId))
  }
  orders() {
    return this.store.db.prepare('SELECT * FROM point_purchase_orders ORDER BY created_at DESC LIMIT 200').all().map((row) => this.publicOrder(row))
  }
}