import { randomUUID } from 'node:crypto'
import { dayKey } from './local-security.js'

function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function now() { return Date.now() }
function startOfDay() { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime() }

export class LocalPoints {
  constructor(store, auth) { this.store = store; this.auth = auth }
  owner() { return this.auth.owner() }
  isOwner(viewer) { return !!viewer && viewer.role === 'OWNER' }
  enabled() { return String(this.store.setting('points_enabled', '0')) === '1' }
  requireEnabled() { if (!this.enabled()) throw new Error('灵晶功能未开启') }
  accountRow(userId) { return this.store.db.prepare('SELECT * FROM world_point_accounts WHERE world_user_id=?').get(userId) || null }
  ensureAccount(userId) {
    const user = this.auth.userById(userId)
    if (!user) throw new Error('用户不存在')
    if (user.role === 'OWNER') throw new Error('主人不参与灵晶')
    let row = this.accountRow(userId)
    if (!row) {
      this.store.db.prepare('INSERT INTO world_point_accounts(world_user_id,balance,lifetime_earned,lifetime_spent,status,leaderboard_visible,version,updated_at) VALUES(?,0,0,0,\'ACTIVE\',1,0,?)').run(userId, now())
      row = this.accountRow(userId)
    }
    return row
  }
  publicAccount(userId) {
    const row = this.accountRow(userId)
    if (!row) return { balance: 0, lifetimeEarned: 0, lifetimeSpent: 0, status: 'ACTIVE', leaderboardVisible: true, badges: [] }
    return { balance: row.balance, lifetimeEarned: row.lifetime_earned, lifetimeSpent: row.lifetime_spent, status: row.status, leaderboardVisible: !!row.leaderboard_visible, badges: this.badges(userId) }
  }
  badges(userId) {
    return this.store.db.prepare('SELECT id,kind,label,source_reward_id,granted_at,expires_at FROM world_user_badges WHERE world_user_id=? AND (expires_at IS NULL OR expires_at>?) ORDER BY granted_at DESC').all(userId, now()).map((row) => ({ id: row.id, kind: row.kind, label: row.label, sourceRewardId: row.source_reward_id || null, grantedAt: row.granted_at, expiresAt: row.expires_at || null }))
  }
  ledger(userId, limit = 50) {
    return this.store.db.prepare('SELECT id,delta,balance_after,reason,ref_type,ref_id,note,created_at FROM world_point_ledger WHERE world_user_id=? ORDER BY created_at DESC LIMIT ?').all(userId, Math.max(1, Math.min(Number(limit) || 50, 200))).map((row) => ({ id: row.id, delta: row.delta, balanceAfter: row.balance_after, reason: row.reason, refType: row.ref_type || null, refId: row.ref_id || null, note: row.note || null, createdAt: row.created_at }))
  }
  add(userId, delta, reason, options = {}) {
    const amount = Number(delta)
    if (!Number.isInteger(amount) || amount === 0) throw new Error('灵晶变动必须是非零整数')
    if (!reason) throw new Error('缺少灵晶原因')
    const idempotencyKey = text(options.idempotencyKey, 160) || `manual:${randomUUID()}`
    const existing = this.store.db.prepare('SELECT * FROM world_point_ledger WHERE idempotency_key=?').get(idempotencyKey)
    if (existing) return { account: this.publicAccount(existing.world_user_id), ledger: existing, duplicate: true }
    const account = this.ensureAccount(userId)
    if (account.status !== 'ACTIVE') throw new Error('灵晶账户已冻结')
    const balanceAfter = account.balance + amount
    if (balanceAfter < 0) throw new Error('灵晶余额不足')
    const at = now()
    const ledgerId = randomUUID()
    this.store.transaction(() => {
      this.store.db.prepare('UPDATE world_point_accounts SET balance=?,lifetime_earned=lifetime_earned+?,lifetime_spent=lifetime_spent+?,version=version+1,updated_at=? WHERE world_user_id=?')
        .run(balanceAfter, amount > 0 ? amount : 0, amount < 0 ? -amount : 0, at, userId)
      this.store.db.prepare('INSERT INTO world_point_ledger(id,world_user_id,delta,balance_after,reason,ref_type,ref_id,idempotency_key,operator_world_user_id,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(ledgerId, userId, amount, balanceAfter, reason, options.refType || null, options.refId || null, idempotencyKey, options.operatorId || null, options.note || null, at)
    })
    return { account: this.publicAccount(userId), ledger: this.store.db.prepare('SELECT * FROM world_point_ledger WHERE id=?').get(ledgerId), duplicate: false }
  }
  adjust(operatorId, targetId, delta, note) {
    const owner = this.owner()
    if (!owner || owner.id !== operatorId) throw new Error('仅主人可调整灵晶')
    const reason = Number(delta) < 0 ? 'REVOKE' : 'ADJUST'
    return this.add(targetId, Number(delta), reason, { operatorId, note: text(note, 500) || null, idempotencyKey: `adjust:${randomUUID()}` })
  }
  rules() {
    return this.store.db.prepare('SELECT * FROM world_point_rules ORDER BY event_type').all().map((row) => ({ id: row.id, eventType: row.event_type, points: row.points, dailyLimit: row.daily_limit, perRefLimit: row.per_ref_limit, enabled: !!row.enabled, config: row.config_json ? JSON.parse(row.config_json) : null }))
  }
  updateRule(operatorId, input = {}) {
    const owner = this.owner()
    if (!owner || owner.id !== operatorId) throw new Error('仅主人可修改灵晶规则')
    if (!input.eventType) throw new Error('缺少事件类型')
    const existing = this.store.db.prepare('SELECT * FROM world_point_rules WHERE event_type=?').get(input.eventType)
    const id = existing?.id || randomUUID()
    const points = Number(input.points ?? existing?.points ?? 0)
    if (!Number.isInteger(points)) throw new Error('灵晶必须是整数')
    const dailyLimit = input.dailyLimit === undefined ? existing?.daily_limit ?? null : Number(input.dailyLimit)
    const perRefLimit = input.perRefLimit === undefined ? existing?.per_ref_limit ?? null : Number(input.perRefLimit)
    this.store.db.prepare('INSERT INTO world_point_rules(id,event_type,points,daily_limit,per_ref_limit,enabled,config_json,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(event_type) DO UPDATE SET points=excluded.points,daily_limit=excluded.daily_limit,per_ref_limit=excluded.per_ref_limit,enabled=excluded.enabled,config_json=excluded.config_json,updated_at=excluded.updated_at')
      .run(id, input.eventType, points, dailyLimit, perRefLimit, input.enabled === undefined ? 1 : input.enabled ? 1 : 0, JSON.stringify(input.config || {}), now())
    return this.rules().find((row) => row.eventType === input.eventType)
  }
  award(userId, eventType, refType = null, refId = null) {
    if (!this.enabled()) return null
    const rule = this.store.db.prepare('SELECT * FROM world_point_rules WHERE event_type=? AND enabled=1').get(eventType)
    if (!rule || !rule.points) return null
    const idempotencyKey = `event:${eventType}:${userId}:${refType || ''}:${refId || ''}`
    if (this.store.db.prepare('SELECT 1 FROM world_point_ledger WHERE idempotency_key=?').get(idempotencyKey)) return null
    if (rule.daily_limit) {
      const count = this.store.db.prepare('SELECT COUNT(*) AS n FROM world_point_ledger WHERE world_user_id=? AND reason=? AND created_at>=?').get(userId, eventType, startOfDay()).n
      if (count >= rule.daily_limit) return null
    }
    if (rule.per_ref_limit && refType && refId) {
      const count = this.store.db.prepare('SELECT COUNT(*) AS n FROM world_point_ledger WHERE world_user_id=? AND reason=? AND ref_type=? AND ref_id=?').get(userId, eventType, refType, refId).n
      if (count >= rule.per_ref_limit) return null
    }
    return this.add(userId, rule.points, eventType, { refType, refId, idempotencyKey })
  }
  checkin(userId) {
    this.requireEnabled()
    return this.award(userId, 'DAILY_CHECKIN', 'day', dayKey())
  }
  rewards() {
    return this.store.db.prepare("SELECT * FROM world_point_rewards WHERE status='ACTIVE' AND (starts_at IS NULL OR starts_at<=?) AND (ends_at IS NULL OR ends_at>=?) ORDER BY cost").all(now(), now()).map((row) => ({ id: row.id, name: row.name, description: row.description, cost: row.cost, stock: row.stock, perUserLimit: row.per_user_limit, rewardType: row.reward_type, fulfillmentMode: row.fulfillment_mode, startsAt: row.starts_at, endsAt: row.ends_at }))
  }
  createReward(operatorId, input = {}) {
    const owner = this.owner()
    if (!owner || owner.id !== operatorId) throw new Error('仅主人可管理兑换项')
    const id = randomUUID(); const at = now()
    const cost = Number(input.cost)
    if (!Number.isInteger(cost) || cost <= 0) throw new Error('兑换灵晶必须为正整数')
    const type = input.rewardType || 'CUSTOM'
    if (!['BADGE', 'TITLE', 'CUSTOM'].includes(type)) throw new Error('不支持的兑换类型')
    this.store.db.prepare('INSERT INTO world_point_rewards(id,name,description,cost,stock,per_user_limit,reward_type,fulfillment_mode,grant_payload,status,starts_at,ends_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, text(input.name, 80) || '未命名兑换', text(input.description, 500), cost, input.stock === undefined ? -1 : Number(input.stock), input.perUserLimit === undefined ? null : Number(input.perUserLimit), type, type === 'CUSTOM' ? 'OWNER' : 'AUTO', input.grantPayload ? JSON.stringify(input.grantPayload) : null, 'ACTIVE', input.startsAt || null, input.endsAt || null, at, at)
    return this.rewards().find((row) => row.id === id)
  }
  redeem(userId, rewardId, idempotencyKey = null) {
    this.requireEnabled()
    const reward = this.store.db.prepare('SELECT * FROM world_point_rewards WHERE id=?').get(rewardId)
    if (!reward || reward.status !== 'ACTIVE') throw new Error('兑换项不可用')
    const at = now()
    if (reward.starts_at && reward.starts_at > at) throw new Error('兑换未开始')
    if (reward.ends_at && reward.ends_at < at) throw new Error('兑换已结束')
    const key = text(idempotencyKey, 160) || `redeem:${userId}:${rewardId}:${randomUUID()}`
    const duplicate = this.store.db.prepare('SELECT * FROM world_point_redemptions WHERE idempotency_key=?').get(key)
    if (duplicate) return { redemption: duplicate, duplicate: true }
    const account = this.ensureAccount(userId)
    if (account.status !== 'ACTIVE') throw new Error('灵晶账户已冻结')
    if (account.balance < reward.cost) throw new Error('灵晶余额不足')
    if (reward.stock !== -1 && reward.stock <= 0) throw new Error('库存不足')
    if (reward.per_user_limit) {
      const count = this.store.db.prepare("SELECT COUNT(*) AS n FROM world_point_redemptions WHERE reward_id=? AND world_user_id=? AND status<>'CANCELLED'").get(rewardId, userId).n
      if (count >= reward.per_user_limit) throw new Error('已达到兑换上限')
    }
    const redemptionId = randomUUID()
    this.store.transaction(() => {
      const balanceAfter = account.balance - reward.cost
      this.store.db.prepare('UPDATE world_point_accounts SET balance=?,lifetime_spent=lifetime_spent+?,version=version+1,updated_at=? WHERE world_user_id=?').run(balanceAfter, reward.cost, at, userId)
      this.store.db.prepare('INSERT INTO world_point_ledger(id,world_user_id,delta,balance_after,reason,ref_type,ref_id,idempotency_key,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), userId, -reward.cost, balanceAfter, 'REDEEM', 'reward', rewardId, key, reward.name, at)
      this.store.db.prepare('INSERT INTO world_point_redemptions(id,reward_id,world_user_id,cost,status,idempotency_key,created_at) VALUES(?,?,?,?,?,?,?)').run(redemptionId, rewardId, userId, reward.cost, 'REDEEMED', key, at)
      if (reward.stock !== -1) this.store.db.prepare('UPDATE world_point_rewards SET stock=stock-1,updated_at=? WHERE id=? AND stock>0').run(at, rewardId)
      if (reward.fulfillment_mode === 'AUTO' && (reward.reward_type === 'BADGE' || reward.reward_type === 'TITLE')) {
        this.store.db.prepare('INSERT INTO world_user_badges(id,world_user_id,kind,label,source_reward_id,granted_at) VALUES(?,?,?,?,?,?)').run(randomUUID(), userId, reward.reward_type, reward.name, rewardId, at)
      }
    })
    return { redemption: this.store.db.prepare('SELECT * FROM world_point_redemptions WHERE id=?').get(redemptionId), duplicate: false }
  }
  redemptions(limit = 100) {
    return this.store.db.prepare("SELECT r.*,u.display_name,u.username,w.name AS reward_name FROM world_point_redemptions r JOIN world_users u ON u.id=r.world_user_id LEFT JOIN world_point_rewards w ON w.id=r.reward_id ORDER BY r.created_at DESC LIMIT ?").all(Math.max(1, Math.min(Number(limit) || 100, 500))).map((row) => ({ id: row.id, rewardId: row.reward_id, rewardName: row.reward_name, userId: row.world_user_id, userName: row.display_name || row.username, cost: row.cost, status: row.status, createdAt: row.created_at, fulfilledAt: row.fulfilled_at || null, cancelledAt: row.cancelled_at || null }))
  }
  fulfillRedemption(operatorId, redemptionId) {
    const owner = this.owner(); if (!owner || owner.id !== operatorId) throw new Error('仅主人可发放兑换')
    const row = this.store.db.prepare('SELECT * FROM world_point_redemptions WHERE id=?').get(redemptionId)
    if (!row) throw new Error('兑换记录不存在')
    if (row.status === 'FULFILLED') return { ...row, duplicate: true }
    if (row.status === 'CANCELLED') throw new Error('已取消的兑换不能发放')
    this.store.db.prepare("UPDATE world_point_redemptions SET status='FULFILLED',fulfilled_at=? WHERE id=?").run(now(), redemptionId)
    return { ...row, status: 'FULFILLED', duplicate: false }
  }
  cancelRedemption(operatorId, redemptionId) {
    const owner = this.owner(); if (!owner || owner.id !== operatorId) throw new Error('仅主人可取消兑换')
    const row = this.store.db.prepare('SELECT * FROM world_point_redemptions WHERE id=?').get(redemptionId)
    if (!row) throw new Error('兑换记录不存在')
    if (row.status === 'CANCELLED') return { ...row, duplicate: true }
    if (row.status === 'FULFILLED') throw new Error('已发放的兑换不能取消')
    const reward = this.store.db.prepare('SELECT * FROM world_point_rewards WHERE id=?').get(row.reward_id)
    const at = now()
    this.store.transaction(() => {
      this.store.db.prepare("UPDATE world_point_redemptions SET status='CANCELLED',cancelled_at=? WHERE id=?").run(at, redemptionId)
      const account = this.ensureAccount(row.world_user_id)
      const balanceAfter = account.balance + row.cost
      this.store.db.prepare('UPDATE world_point_accounts SET balance=?,lifetime_spent=MAX(0,lifetime_spent-?),version=version+1,updated_at=? WHERE world_user_id=?').run(balanceAfter, row.cost, at, row.world_user_id)
      this.store.db.prepare('INSERT OR IGNORE INTO world_point_ledger(id,world_user_id,delta,balance_after,reason,ref_type,ref_id,idempotency_key,operator_world_user_id,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(randomUUID(), row.world_user_id, row.cost, balanceAfter, 'REDEEM_CANCEL', 'redemption', redemptionId, `redeem-cancel:${redemptionId}`, operatorId, '取消兑换退回灵晶', at)
      if (reward && reward.stock !== -1) this.store.db.prepare('UPDATE world_point_rewards SET stock=stock+1,updated_at=? WHERE id=?').run(at, reward.id)
      if (reward?.fulfillment_mode === 'AUTO') this.store.db.prepare('DELETE FROM world_user_badges WHERE id=(SELECT id FROM world_user_badges WHERE source_reward_id=? AND world_user_id=? LIMIT 1)').run(reward.id, row.world_user_id)
    })
    return { ...row, status: 'CANCELLED', duplicate: false }
  }
  updateLeaderboardVisibility(userId, visible) {
    this.ensureAccount(userId)
    this.store.db.prepare('UPDATE world_point_accounts SET leaderboard_visible=?,updated_at=? WHERE world_user_id=?').run(visible ? 1 : 0, now(), userId)
    return this.publicAccount(userId)
  }
  leaderboard() {
    const rows = this.store.db.prepare("SELECT a.world_user_id,a.balance,a.lifetime_earned,u.display_name,u.username FROM world_point_accounts a JOIN world_users u ON u.id=a.world_user_id WHERE a.status='ACTIVE' AND a.leaderboard_visible=1 AND u.role='MEMBER' AND u.status='ACTIVE' ORDER BY a.balance DESC,a.lifetime_earned DESC LIMIT 20").all()
    return rows.map((row, index) => ({ rank: index + 1, userId: row.world_user_id, displayName: row.display_name || row.username, balance: row.balance, lifetimeEarned: row.lifetime_earned }))
  }
}