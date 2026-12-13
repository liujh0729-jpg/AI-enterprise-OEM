import { randomUUID } from 'node:crypto'
import { hashPassword, verifyPassword, randomToken, tokenHash } from './local-security.js'

const UNLOCK_TTL_MS = 12 * 60 * 60 * 1000

export class LocalAccess {
  constructor(store, auth) { this.store = store; this.auth = auth; this.failures = new Map() }
  now() { return Date.now() }
  owner() { return this.auth.owner() }
  enabled() { return String(this.store.setting('access_password_enabled', '0')) === '1' }
  scope() { return this.store.setting('access_password_scope', 'VISITORS_ONLY') }
  version() { return Number(this.store.setting('access_password_version', '0')) }
  hint() { return this.store.setting('access_password_hint', '') }
  status() { return { enabled: this.enabled(), scope: this.scope(), hint: this.hint(), version: this.version() } }
  setPassword(ownerId, input = {}) {
    const owner = this.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可设置访问密码')
    const password = String(input.password || '')
    const hash = hashPassword(password)
    const at = this.now()
    const version = this.version() + 1
    this.store.transaction(() => {
      this.store.setSetting('access_password_enabled', '1')
      this.store.setSetting('access_password_hash', hash)
      this.store.setSetting('access_password_hint', String(input.hint || '').slice(0, 120))
      this.store.setSetting('access_password_scope', input.scope === 'EVERYONE' ? 'EVERYONE' : 'VISITORS_ONLY')
      this.store.setSetting('access_password_version', version)
      this.store.db.prepare('DELETE FROM world_unlock_sessions').run()
      this.store.setSetting('access_password_updated_at', at)
    })
    return this.status()
  }
  disable(ownerId) {
    const owner = this.owner()
    if (!owner || owner.id !== ownerId) throw new Error('仅主人可关闭访问密码')
    this.store.transaction(() => {
      this.store.setSetting('access_password_enabled', '0')
      this.store.setSetting('access_password_version', this.version() + 1)
      this.store.db.prepare('DELETE FROM world_unlock_sessions').run()
    })
    return this.status()
  }
  unlock(password, ip = '') {
    if (!this.enabled()) return { token: null, expiresAt: null }
    const key = String(ip).slice(0, 120)
    const state = this.failures.get(key) || { count: 0, until: 0 }
    if (state.until > this.now()) throw new Error('尝试次数过多，请稍后再试')
    const hash = this.store.setting('access_password_hash')
    if (!verifyPassword(String(password || ''), hash)) {
      state.count += 1
      if (state.count >= 8) { state.count = 0; state.until = this.now() + 5 * 60 * 1000 }
      this.failures.set(key, state)
      throw new Error('访问密码错误')
    }
    this.failures.delete(key)
    const token = randomToken(32)
    const expiresAt = this.now() + UNLOCK_TTL_MS
    this.store.db.prepare('INSERT INTO world_unlock_sessions(id_hash,password_version,ip_hash,created_at,expires_at) VALUES(?,?,?,?,?)').run(tokenHash(token), this.version(), tokenHash(ip), this.now(), expiresAt)
    return { token, expiresAt }
  }
  unlockSession(token) {
    if (!token) return null
    const row = this.store.db.prepare('SELECT * FROM world_unlock_sessions WHERE id_hash=?').get(tokenHash(token))
    if (!row || row.expires_at <= this.now() || row.password_version !== this.version()) return null
    return row
  }
  canRead(viewer, unlockToken) {
    if (!this.enabled()) return true
    if (viewer?.role === 'OWNER') return true
    if (this.scope() === 'VISITORS_ONLY' && viewer) return true
    return !!this.unlockSession(unlockToken)
  }
  clearUnlocks() { this.store.db.prepare('DELETE FROM world_unlock_sessions').run(); return { ok: true } }
  changeVersion() {
    const version = this.version() + 1
    this.store.setSetting('access_password_version', version)
    this.store.db.prepare('DELETE FROM world_unlock_sessions').run()
    return version
  }
}