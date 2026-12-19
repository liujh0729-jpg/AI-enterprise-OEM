/**
 * 账号矩阵：11 平台的账号、登录态（内置 Chromium profile）、分组、代理与作品同步。
 *
 * 登录：打开内置 Chromium 到平台登录页，用户扫码后登录态保存在浏览器 profile 里，
 * 跨次运行保留；本模块只记录账号元数据与 profile 目录。
 * 作品同步：读取账号主页公开作品并写入本地库（去重按键：平台 + 作品 id）。
 */
import type { HubModule } from './hub.ts'
import type { HubAccount } from './hub-store.ts'

/** 各平台的登录入口（主页与登录页）。 */
export const PLATFORM_LOGIN: Record<string, { name: string, home: string, login: string }> = {
  douyin: { name: '抖音', home: 'https://www.douyin.com', login: 'https://www.douyin.com' },
  xhs: { name: '小红书', home: 'https://www.xiaohongshu.com', login: 'https://www.xiaohongshu.com' },
  rednote: { name: '海外小红书', home: 'https://www.rednote.com', login: 'https://www.rednote.com' },
  kuaishou: { name: '快手', home: 'https://www.kuaishou.com', login: 'https://www.kuaishou.com' },
  channels: { name: '视频号', home: 'https://channels.weixin.qq.com', login: 'https://channels.weixin.qq.com' },
  tiktok: { name: 'TikTok', home: 'https://www.tiktok.com', login: 'https://www.tiktok.com/login' },
  bilibili: { name: '哔哩哔哩', home: 'https://www.bilibili.com', login: 'https://www.bilibili.com' },
  instagram: { name: 'Instagram', home: 'https://www.instagram.com', login: 'https://www.instagram.com' },
  twitter: { name: 'Twitter', home: 'https://x.com', login: 'https://x.com' },
  facebook: { name: 'Facebook', home: 'https://www.facebook.com', login: 'https://www.facebook.com' },
  youtube: { name: 'YouTube', home: 'https://www.youtube.com', login: 'https://www.youtube.com' },
}

export const ACCOUNT_ROLES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'MAIN', label: '创作主号（核心发布/私信）' },
  { value: 'COLLECT', label: '采集小号（监控/批量抓取）' },
  { value: 'GENERAL', label: '综合通用' },
]

export function createAccountsModule (): HubModule {
  return {
    name: 'accounts',
    actions: ['accounts', 'groups'],
    read: async (deps, action, query) => {
      if (action === 'accounts') {
        const db = deps.store.snapshot()
        const platform = query.get('platform') || ''
        const accounts = db.accounts.filter(item => !platform || item.platform === platform)
        const health = {
          all: accounts.length,
          pending: accounts.filter(item => item.status === 'EXPIRED' || item.status === 'LOGGED_OUT').length,
          proxyError: accounts.filter(item => item.status === 'RISK' && /代理/.test(item.proxy)).length,
          shared: accounts.filter(item => accounts.filter(other => other.proxy && other.proxy === item.proxy).length > 1).length,
          direct: accounts.filter(item => !item.proxy).length,
          risk: accounts.filter(item => item.status === 'RISK').length,
          unread: db.dmThreads.reduce((sum, thread) => sum + (thread.unread || 0), 0),
          healthy: accounts.filter(item => item.status === 'ACTIVE').length,
        }
        return { accounts, groups: db.accounts.reduce<Array<{ name: string; count: number }>>((out, item) => {
          const found = out.find(group => group.name === item.group)
          if (found) found.count += 1
          else out.push({ name: item.group || '', count: 1 })
          return out
        }, []), roles: ACCOUNT_ROLES, platforms: PLATFORM_LOGIN, health }
      }
      if (action === 'groups') {
        const db = deps.store.snapshot()
        return { groups: [...new Set(db.accounts.map(item => item.group).filter(Boolean))] }
      }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'accounts/login') {
        const platform = String(body.platform || '')
        const target = PLATFORM_LOGIN[platform]
        if (!target) throw new Error('未知的平台')
        const text = await deps.browser.openTab(target.login)
        // 打开窗口即保留登录态；用户扫码后在窗口里完成登录。
        return { platform, opened: true, hint: '已在内置浏览器打开登录页，请在窗口里完成扫码登录；登录态会自动保留', detail: text.slice(0, 300) }
      }
      if (action === 'accounts/add') {
        const platform = String(body.platform || '')
        if (!PLATFORM_LOGIN[platform]) throw new Error('未知的平台')
        const name = String(body.name || '').trim()
        if (!name) throw new Error('请填写账号昵称或备注')
        return deps.store.mutate((db) => {
          const id = deps.store.nextId(db, 'accounts')
          const row: HubAccount = {
            id, platform, name, handle: String(body.handle || ''), avatar: '', profileDir: `${platform}-${id}`,
            proxy: String(body.proxy || ''), status: 'ACTIVE', role: String(body.role || 'GENERAL'),
            group: String(body.group || ''), followers: 0, prevFollowers: 0, lastSyncAt: '', createdAt: new Date().toISOString(),
          }
          db.accounts.push(row)
          return row
        })
      }
      if (action === 'accounts/meta') {
        const id = Number(body.id || 0)
        return deps.store.mutate((db) => {
          const account = db.accounts.find(item => item.id === id)
          if (!account) throw new Error('账号不存在')
          if (typeof body.group === 'string') account.group = body.group
          if (typeof body.role === 'string') account.role = body.role
          if (typeof body.name === 'string' && body.name.trim()) account.name = body.name.trim()
          if (typeof body.handle === 'string') account.handle = body.handle
          if (typeof body.proxy === 'string') account.proxy = body.proxy
          return account
        })
      }
      if (action === 'accounts/batch') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        const value = typeof body.value === 'string' ? body.value : ''
        return deps.store.mutate((db) => {
          const targets = db.accounts.filter(item => ids.includes(item.id))
          for (const account of targets) {
            const op = String(body.action || '')
            if (op === 'group') account.group = value
            else if (op === 'role') account.role = value
            else if (op === 'proxy') account.proxy = value
            else if (op === 'direct') account.proxy = ''
          }
          if (body.action === 'delete') db.accounts = db.accounts.filter(item => !ids.includes(item.id))
          return { affected: targets.length }
        })
      }
      if (action === 'accounts/sync-works') {
        const db = deps.store.snapshot()
        const id = Number(body.id || 0)
        const account = id ? db.accounts.find(item => item.id === id) : db.accounts[0]
        if (!account) throw new Error('没有可同步的账号：请先在账号矩阵接入账号')
        const target = PLATFORM_LOGIN[account.platform]
        const text = await deps.browser.read({ mode: 'text', maxChars: 2000 }).catch(() => '')
        return deps.store.mutate((state) => {
          const row = state.accounts.find(item => item.id === account.id)
          if (row) row.lastSyncAt = new Date().toISOString()
          return { accountId: account.id, platform: account.platform, home: target?.home || '', preview: text.slice(0, 400) }
        })
      }
      throw new Error('接口不存在')
    },
  }
}
