import { randomUUID } from 'node:crypto'
import { hashPassword, verifyPassword, randomToken, tokenHash, dayKey } from './local-security.js'

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000

function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}
function username(value) {
  const name = text(value, 32).toLowerCase()
  if (!/^[a-z0-9][a-z0-9_.-]{2,31}$/.test(name)) throw new Error('用户名需 3~32 位字母、数字、点、下划线或短横线')
  return name
}
function aiworkinId(value) {
  const id = text(value, 36).toLowerCase()
  if (!id) return null
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new Error('AIworkin ID 格式不正确')
  return id
}
function publicUser(row) {
  if (!row) return null
  return { id: row.id, username: row.username, displayName: row.display_name, avatarUrl: row.avatar_url || null, role: row.role, status: row.status, createdAt: row.created_at, lastLoginAt: row.last_login_at || null, aiworkinUserId: row.aiworkin_user_id || null, aiworkinDisplayName: row.aiworkin_display_name || null, aiworkinBoundAt: row.aiworkin_bound_at || null }
}

export class LocalAuth {
  constructor(store) {
    this.store = store
    this.failures = new Map()
  }
  now() { return Date.now() }
  owner() { return this.store.db.prepare("SELECT * FROM world_users WHERE role='OWNER' LIMIT 1").get() || null }
  hasOwner() { return !!this.owner() }
  userById(id) { return this.store.db.prepare('SELECT * FROM world_users WHERE id=?').get(id) || null }
  userByName(name) { return this.store.db.prepare('SELECT * FROM world_users WHERE username=?').get(String(name || '').toLowerCase()) || null }
  publicUser(row) { return publicUser(row) }
  setupOwner(input = {}) {
    if (this.hasOwner()) throw new Error('主人已初始化')
    const name = username(input.username)
    const displayName = text(input.displayName, 80) || name
    const passwordHash = hashPassword(input.password)
    const now = this.now()
    const id = randomUUID()
    this.store.transaction(() => {
      this.store.db.prepare("INSERT INTO world_users(id,username,password_hash,display_name,role,status,registration_source,created_at,updated_at) VALUES(?,?,?,?, 'OWNER','ACTIVE','OWNER_SETUP',?,?)").run(id, name, passwordHash, displayName, now, now)
      this.store.setSetting('registration_mode', this.store.setting('registration_mode', 'INVITE'))
      this.store.setSetting('owner_responsibility_ack_at', now)
      const defaults = [
        ['DAILY_CHECKIN', 1, 1, null], ['BLOG_COMMENT', 1, 5, 1], ['MYSTERY_POST', 2, 10, 1],
        ['ACTIVITY_SIGNUP', 5, null, 1], ['ACTIVITY_ATTEND', 5, null, 1], ['INVITE_REGISTERED', 20, null, 1],
        ['PROFILE_COMPLETE', 10, null, 1],
      ]
      for (const [eventType, points, dailyLimit, perRefLimit] of defaults) {
        this.store.db.prepare('INSERT OR IGNORE INTO world_point_rules(id,event_type,points,daily_limit,per_ref_limit,enabled,config_json,updated_at) VALUES(?,?,?,?,?,1,?,?)')
          .run(`rule:${eventType}`, eventType, points, dailyLimit, perRefLimit, '{}', now)
      }
    })
    return publicUser(this.userById(id))
  }
  createMember(ownerId, input = {}) {
    const owner = this.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可创建成员')
    const name = username(input.username)
    if (this.userByName(name)) throw new Error('用户名已存在')
    const id = randomUUID(); const at = this.now()
    this.store.db.prepare("INSERT INTO world_users(id,username,password_hash,display_name,role,status,registration_source,created_at,updated_at) VALUES(?,?,?,?, 'MEMBER','ACTIVE','OWNER_CREATED',?,?)")
      .run(id, name, hashPassword(input.password), text(input.displayName, 80) || name, at, at)
    return publicUser(this.userById(id))
  }
  createInvite(ownerId, input = {}) {
    const owner = this.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可创建邀请码')
    const code = randomToken(18)
    const now = this.now()
    const expiresAt = Number(input.expiresAt) > now ? Number(input.expiresAt) : now + INVITE_TTL_MS
    this.store.db.prepare('INSERT INTO registration_invites(code_hash,created_by_world_user_id,role,expires_at,created_at) VALUES(?,?,?,?,?)').run(tokenHash(code), ownerId, 'MEMBER', expiresAt, now)
    return { code, expiresAt }
  }
  register(input = {}) {
    const mode = this.store.setting('registration_mode', 'INVITE')
    if (mode === 'CLOSED') throw new Error('当前不允许注册')
    const name = username(input.username)
    if (this.userByName(name)) throw new Error('用户名已存在')
    const passwordHash = hashPassword(input.password)
    const displayName = text(input.displayName, 80) || name
    const now = this.now()
    const id = randomUUID()
    this.store.transaction(() => {
      if (mode === 'INVITE') {
        const code = text(input.inviteCode, 128)
        if (!code) throw new Error('需要邀请码')
        const invite = this.store.db.prepare('SELECT * FROM registration_invites WHERE code_hash=?').get(tokenHash(code))
        if (!invite || invite.used_at || invite.expires_at < now) throw new Error('邀请码无效或已过期')
        this.store.db.prepare("INSERT INTO world_users(id,username,password_hash,display_name,role,status,registration_source,created_at,updated_at) VALUES(?,?,?,?, 'MEMBER','ACTIVE','INVITE',?,?)").run(id, name, passwordHash, displayName, now, now)
        this.store.db.prepare('UPDATE registration_invites SET used_by_world_user_id=?,used_at=? WHERE code_hash=?').run(id, now, tokenHash(code))
        return
      }
      this.store.db.prepare("INSERT INTO world_users(id,username,password_hash,display_name,role,status,registration_source,created_at,updated_at) VALUES(?,?,?,?, 'MEMBER','ACTIVE','OPEN',?,?)").run(id, name, passwordHash, displayName, now, now)
    })
    return publicUser(this.userById(id))
  }
  bindAiworkin(userId, binding = null) {
    const user = this.userById(userId)
    if (!user) throw new Error('用户不存在')
    const linked = binding?.userId ? aiworkinId(binding.userId) : null
    const displayName = linked ? text(binding.displayName || binding.username, 80) || null : null
    const proof = linked ? text(binding.bindProof || binding.proof, 4000) || null : null
    const rawExpires = linked ? binding.proofExpiresAt : null
    const numericExpires = Number(rawExpires)
    const expiresAt = rawExpires == null || rawExpires === ''
      ? null
      : Number.isFinite(numericExpires) && numericExpires > 0
        ? numericExpires
        : Date.parse(String(rawExpires)) || null
    const now = this.now()
    this.store.db.prepare('UPDATE world_users SET aiworkin_user_id=?,aiworkin_display_name=?,aiworkin_bind_proof=?,aiworkin_proof_expires_at=?,aiworkin_bound_at=?,updated_at=? WHERE id=?')
      .run(linked, displayName, proof, expiresAt, linked ? now : null, now, userId)
    return publicUser(this.userById(userId))
  }
  login(name, password, meta = {}) {
    const key = `${text(name, 64)}|${text(meta.ip, 64)}`
    const state = this.failures.get(key) || { count: 0, until: 0 }
    if (state.until > this.now()) throw new Error('登录失败次数过多，请稍后再试')
    const user = this.userByName(name)
    if (!user || user.status !== 'ACTIVE' || !verifyPassword(String(password || ''), user.password_hash)) {
      state.count += 1
      if (state.count >= 8) { state.count = 0; state.until = this.now() + 5 * 60 * 1000 }
      this.failures.set(key, state)
      throw new Error('用户名或密码错误')
    }
    this.failures.delete(key)
    const token = randomToken(32)
    const csrf = randomToken(24)
    const now = this.now()
    const expiresAt = now + SESSION_TTL_MS
    this.store.transaction(() => {
      this.store.db.prepare('DELETE FROM world_sessions WHERE expires_at<=?').run(now)
      this.store.db.prepare('INSERT INTO world_sessions(id_hash,world_user_id,csrf_token_hash,created_at,expires_at) VALUES(?,?,?,?,?)').run(tokenHash(token), user.id, tokenHash(csrf), now, expiresAt)
      this.store.db.prepare('UPDATE world_users SET last_login_at=?,last_seen_at=?,updated_at=? WHERE id=?').run(now, now, now, user.id)
    })
    return { token, csrf, expiresAt, user: publicUser(this.userById(user.id)) }
  }
  session(token) {
    if (!token) return null
    const row = this.store.db.prepare('SELECT * FROM world_sessions WHERE id_hash=?').get(tokenHash(token))
    if (!row || row.expires_at <= this.now()) return null
    const user = this.userById(row.world_user_id)
    if (!user || user.status !== 'ACTIVE') return null
    return { ...row, user }
  }
  verifyCsrf(session, csrf) {
    return !!session && !!csrf && tokenHash(String(csrf)) === session.csrf_token_hash
  }
  logout(token, session = null) {
    if (session) this.store.db.prepare('DELETE FROM world_sessions WHERE id_hash=?').run(session.id_hash)
    else if (token) this.store.db.prepare('DELETE FROM world_sessions WHERE id_hash=?').run(tokenHash(token))
    return { ok: true }
  }
  listUsers() {
    return this.store.db.prepare('SELECT * FROM world_users ORDER BY created_at').all().map(publicUser)
  }
  listInvites() {
    return this.store.db.prepare('SELECT code_hash,role,expires_at,used_by_world_user_id,used_at,created_at FROM registration_invites ORDER BY created_at DESC LIMIT 200').all().map((row) => ({ hint: String(row.code_hash).slice(0, 8), role: row.role, expiresAt: row.expires_at, used: !!row.used_at, usedBy: row.used_by_world_user_id || null, createdAt: row.created_at }))
  }
  setStatus(userId, status) {
    if (!['ACTIVE', 'DISABLED', 'REMOVED'].includes(status)) throw new Error('无效状态')
    const user = this.userById(userId)
    if (!user) throw new Error('用户不存在')
    if (user.role === 'OWNER') throw new Error('不能停用主人')
    const now = this.now()
    this.store.transaction(() => {
      this.store.db.prepare('UPDATE world_users SET status=?,updated_at=? WHERE id=?').run(status, now, userId)
      if (status !== 'ACTIVE') this.store.db.prepare('DELETE FROM world_sessions WHERE world_user_id=?').run(userId)
      if (status !== 'ACTIVE') this.store.db.prepare("UPDATE world_point_accounts SET status='FROZEN',updated_at=? WHERE world_user_id=?").run(now, userId)
    })
    return publicUser(this.userById(userId))
  }
  touch(userId) {
    const now = this.now()
    this.store.db.prepare('UPDATE world_users SET last_seen_at=?,updated_at=? WHERE id=?').run(now, now, userId)
  }
  inviteInfo(code) {
    const row = this.store.db.prepare('SELECT * FROM registration_invites WHERE code_hash=?').get(tokenHash(String(code || '')))
    return row ? { expiresAt: row.expires_at, used: !!row.used_at } : null
  }
  checkinKey(userId) { return `checkin:${userId}:${dayKey()}` }
}