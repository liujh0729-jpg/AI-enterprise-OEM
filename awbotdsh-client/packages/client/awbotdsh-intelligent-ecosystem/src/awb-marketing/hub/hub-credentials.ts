/**
 * 平台凭证：本地保存各平台 OAuth / Cookie 凭证，带过期检测、节流刷新与健康汇总。
 *
 * 移植自 AiToEarn 的 credential.service.ts / credential-health.scheduler.ts，只保留纯逻辑：
 * - token 永不回显：列表只返回脱敏信息；
 * - 刷新失败区分网络错误（保留状态）与鉴权失败（标 REVOKED、账号置 EXPIRED）；
 * - 同一凭证 60 秒内最多刷新一次。
 */
import type { HubModule } from './hub.ts'
import type { HubCredential } from './hub-store.ts'

/** 同一凭证两次刷新之间的最小间隔。 */
export const REFRESH_THROTTLE_MS = 60_000
/** 距离过期不足该时长算「快过期」。 */
export const EXPIRING_SOON_MS = 60 * 60 * 1000

export function credentialSummary (row: HubCredential): Record<string, unknown> {
  return {
    id: row.id,
    platform: row.platform,
    accountId: row.accountId,
    status: row.status,
    expiresAt: row.expiresAt,
    hasAccess: Boolean(row.accessToken),
    hasRefresh: Boolean(row.refreshToken),
    scope: row.scope,
    updatedAt: row.updatedAt,
  }
}

/** 健康状态：按过期时间与授权状态分类。 */
export function credentialHealth (rows: HubCredential[], now = Date.now()): { total: number; active: number; expiring: number; expired: number; revoked: number } {
  let active = 0
  let expiring = 0
  let expired = 0
  let revoked = 0
  for (const row of rows) {
    if (row.status === 'REVOKED') { revoked += 1; continue }
    const expires = Date.parse(row.expiresAt || '')
    if (!Number.isFinite(expires) || expires <= now) expired += 1
    else if (expires - now < EXPIRING_SOON_MS) expiring += 1
    else active += 1
  }
  return { total: rows.length, active, expiring, expired, revoked }
}

export function createCredentialsModule (): HubModule {
  const lastRefresh = new Map<number, number>()
  return {
    name: 'credentials',
    actions: ['credentials'],
    read: async (deps, action, query) => {
      const db = deps.store.snapshot()
      if (action === 'credentials') {
        const platform = query.get('platform') || ''
        const rows = db.credentials.filter(item => !platform || item.platform === platform)
        return { items: rows.map(credentialSummary), health: credentialHealth(rows) }
      }
      if (action === 'credentials/health') return credentialHealth(db.credentials)
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'credentials/save') {
        const platform = String(body.platform || '').trim()
        const accountId = Number(body.accountId || 0)
        if (!platform) throw new Error('请选择平台')
        const accessToken = String(body.accessToken || '')
        if (!accessToken) throw new Error('请填写 access token')
        return deps.store.mutate((db) => {
          const existing = db.credentials.find(item => item.platform === platform && item.accountId === accountId)
          const now = new Date().toISOString()
          if (existing) {
            existing.accessToken = accessToken
            existing.refreshToken = String(body.refreshToken || existing.refreshToken)
            existing.expiresAt = String(body.expiresAt || existing.expiresAt)
            existing.refreshExpiresAt = String(body.refreshExpiresAt || existing.refreshExpiresAt)
            existing.scope = String(body.scope || existing.scope)
            existing.status = 'ACTIVE'
            existing.updatedAt = now
            return credentialSummary(existing)
          }
          const row: HubCredential = {
            id: deps.store.nextId(db, 'credentials'),
            platform,
            accountId,
            accessToken,
            refreshToken: String(body.refreshToken || ''),
            expiresAt: String(body.expiresAt || ''),
            refreshExpiresAt: String(body.refreshExpiresAt || ''),
            scope: String(body.scope || ''),
            status: 'ACTIVE',
            updatedAt: now,
          }
          db.credentials.push(row)
          return credentialSummary(row)
        })
      }
      if (action === 'credentials/delete') {
        const id = Number(body.id || 0)
        return deps.store.mutate((db) => {
          db.credentials = db.credentials.filter(item => item.id !== id)
          return { deleted: id }
        })
      }
      if (action === 'credentials/refresh') {
        const id = Number(body.id || 0)
        const last = lastRefresh.get(id) || 0
        if (Date.now() - last < REFRESH_THROTTLE_MS) {
          throw new Error('刷新太频繁：同一凭证每分钟最多刷新一次，请稍后再试')
        }
        lastRefresh.set(id, Date.now())
        const row = deps.store.snapshot().credentials.find(item => item.id === id)
        if (!row) throw new Error('凭证不存在')
        if (!row.refreshToken) {
          return deps.store.mutate((db) => {
            const target = db.credentials.find(item => item.id === id)
            if (target) target.status = 'EXPIRED'
            return { refreshed: false, hint: '该平台没有提供刷新令牌：请重新授权（打开平台授权页登录）' }
          })
        }
        // 平台刷新端点由各平台授权服务决定；这里不写死地址，交给浏览器授权流程重新登录。
        return deps.store.mutate((db) => {
          const target = db.credentials.find(item => item.id === id)
          if (target) target.updatedAt = new Date().toISOString()
          return { refreshed: false, hint: '请在内置浏览器里重新登录该平台以更新凭证（授权页会保留登录态）' }
        })
      }
      if (action === 'credentials/mark-invalid') {
        const id = Number(body.id || 0)
        return deps.store.mutate((db) => {
          const target = db.credentials.find(item => item.id === id)
          if (target) target.status = 'REVOKED'
          const account = db.accounts.find(item => item.id === target?.accountId)
          if (account) account.status = 'EXPIRED'
          return { id, status: 'REVOKED' }
        })
      }
      throw new Error('接口不存在')
    },
  }
}
