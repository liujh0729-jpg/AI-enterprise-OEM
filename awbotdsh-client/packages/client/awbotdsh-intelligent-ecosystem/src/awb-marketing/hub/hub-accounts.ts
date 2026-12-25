/**
 * 账号矩阵：多平台的账号托管（登录、Cookie/Token 导入、分组、标签、代理与作品同步）。
 *
 * 多平台托管：
 * - 扫码/网页登录：走内置 Chromium 打开对应平台的登录页 / 创作者中心，用户登录后
 *   「检测并建档」从当前页面读取昵称与主页地址，自动建立账号记录；
 * - Cookie / Token 导入：凭据只写入宿主凭据服务（ctx.credentials），状态库只记
 *   `credentialKind`，不保存明文；
 * - 作品同步：打开该账号的平台主页读取页面，更新同步时间与预览。
 */
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { HubDeps, HubModule } from './hub.ts'
import type { HubAccount, HubAccountGroup } from './hub-store.ts'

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
  // GEO 渠道账号来源平台（key 与 geo-workspace.ts 的 GEO_CHANNEL_CATALOG 一致）。
  toutiao: { name: '今日头条', home: 'https://www.toutiao.com', login: 'https://mp.toutiao.com/' },
  wechat_mp: { name: '微信公众号', home: 'https://mp.weixin.qq.com/', login: 'https://mp.weixin.qq.com/' },
  zhihu: { name: '知乎', home: 'https://www.zhihu.com', login: 'https://www.zhihu.com/signin' },
  baijiahao: { name: '百家号', home: 'https://baijiahao.baidu.com/', login: 'https://baijiahao.baidu.com/' },
  sohu: { name: '搜狐号', home: 'https://mp.sohu.com/', login: 'https://mp.sohu.com/' },
  netease: { name: '网易号', home: 'https://mp.163.com/', login: 'https://mp.163.com/' },
  baidu_baike: { name: '百度百科', home: 'https://baike.baidu.com/', login: 'https://baike.baidu.com/' },
  wechat_channels: { name: '微信视频号', home: 'https://channels.weixin.qq.com/login.html', login: 'https://channels.weixin.qq.com/login.html' },
  xiaohongshu: { name: '小红书', home: 'https://www.xiaohongshu.com', login: 'https://www.xiaohongshu.com' },
}

/** 各平台的创作者中心（发布 / 内容管理入口）。 */
export const PLATFORM_STUDIO: Record<string, string> = {
  douyin: 'https://creator.douyin.com/creator-micro/content/upload',
  xhs: 'https://creator.xiaohongshu.com/publish/publish',
  rednote: 'https://creator.rednote.com',
  kuaishou: 'https://cp.kuaishou.com',
  channels: 'https://channels.weixin.qq.com/platform/post/create',
  tiktok: 'https://www.tiktok.com/tiktokstudio/upload',
  bilibili: 'https://member.bilibili.com/platform/upload/video/frame',
  instagram: 'https://www.instagram.com',
  twitter: 'https://x.com/compose/post',
  facebook: 'https://www.facebook.com',
  youtube: 'https://studio.youtube.com',
  toutiao: 'https://mp.toutiao.com/profile_v4/graphic/publish',
  wechat_mp: 'https://mp.weixin.qq.com/',
  zhihu: 'https://zhuanlan.zhihu.com/write',
  baijiahao: 'https://baijiahao.baidu.com/builder/rc/edit',
  sohu: 'https://mp.sohu.com/mpfe/v4/contentManagement/news/addArticle',
  netease: 'https://mp.163.com/',
  baidu_baike: 'https://baike.baidu.com/',
  wechat_channels: 'https://channels.weixin.qq.com/platform/post/create',
  xiaohongshu: 'https://creator.xiaohongshu.com/publish/publish',
}

export const ACCOUNT_ROLES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'MAIN', label: '创作主号（核心发布/私信）' },
  { value: 'COLLECT', label: '采集小号（监控/批量抓取）' },
  { value: 'GENERAL', label: '综合通用' },
]

/** 页面检测结果：从已登录的平台页面尽力识别昵称与主页地址。 */
export interface DetectedAccount {
  detected: boolean
  name: string
  handle: string
  homeUrl: string
  hint: string
}

function decodeEntities (text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/giu, (_m, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/gu, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/giu, (match, name: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' })[name.toLowerCase()] ?? match)
}

/** 从页面 HTML 中提取一个字段（meta og:title 或 JSON 里的 nickname）。 */
function firstMatch (patterns: RegExp[], html: string): string {
  for (const pattern of patterns) {
    const match = pattern.exec(html)
    const value = (match?.[1] ?? '').trim()
    if (value) return decodeEntities(value).replace(/\s+/gu, ' ').trim()
  }
  return ''
}

/** 去掉标题里平台自带的尾巴，例如「张三 - 抖音」「李四_哔哩哔哩_bilibili」。 */
function cleanTitle (title: string): string {
  return title
    .replace(/\s*[-_|–—]\s*(抖音|小红书|快手|视频号|哔哩哔哩|bilibili|TikTok|Instagram|X|Twitter|Facebook|YouTube|RedNote|今日头条|头条|微信公众号|公众号|知乎|百家号|搜狐号|网易号|百度百科|微信视频号).*$/iu, '')
    .replace(/^\(?\d+\)?\s*/u, '')
    .trim()
}

/**
 * 从已登录页面识别账号信息。
 * 只从页面本身可见的内容提取，识别不到就返回 detected=false 并提示手动填写。
 * @param html - 当前页面 HTML。
 * @param url - 当前页面地址。
 * @param platform - 选择的平台。
 */
export function detectAccountFromPage (html: string, url: string, platform: string): DetectedAccount {
  const site = PLATFORM_LOGIN[platform]
  const homeGuess = (() => {
    try {
      const parsed = new URL(url)
      const path = parsed.pathname
      if (/\/user\/profile\/[^/]+/u.test(path) || /\/space\/[^/]+/u.test(path) || /\/u\/[^/]+/u.test(path) || /\/profile\/[^/]+/u.test(path) || /^\/@[^/]+/u.test(path) || /^\/[A-Za-z0-9_.]{3,}$/u.test(path)) return parsed.origin + path.replace(/\/$/u, '')
    } catch { /* 页面地址不可解析时退回主页 */ }
    return site?.home ?? url
  })()
  const title = firstMatch([/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/iu, /<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:title["']/iu, /<title[^>]*>([\s\S]*?)<\/title>/iu], html)
  const jsonName = firstMatch([
    /"nickname"\s*:\s*"([^"]{1,40})"/u,
    /"nickName"\s*:\s*"([^"]{1,40})"/u,
    /"userName"\s*:\s*"([^"]{1,40})"/u,
    /"screen_name"\s*:\s*"([^"]{1,40})"/u,
    /"authorName"\s*:\s*"([^"]{1,40})"/u,
    /"unique_id"\s*:\s*"([^"]{1,40})"/u,
    /"mid"\s*:\s*"([^"]{1,40})"/u,
  ], html)
  const rawName = jsonName || cleanTitle(title)
  // 未登录首页的通用标题（如「抖音-记录美好生活」）不要当昵称。
  const genericTitle = /^(抖音|小红书|快手|视频号|哔哩哔哩|bilibili|TikTok|Instagram|X|Twitter|Facebook|YouTube|RedNote|今日头条|微信公众号|公众号|知乎|百家号|搜狐号|网易号|百度百科|微信视频号|首页|登录|Login|Home)[-_|–—\s]/iu
  const name = rawName && rawName.length <= 40 && !genericTitle.test(rawName) && !/^(抖音|小红书|快手|视频号|哔哩哔哩|TikTok|Instagram|Twitter|Facebook|YouTube|今日头条|微信公众号|公众号|知乎|百家号|搜狐号|网易号|百度百科|微信视频号)$/iu.test(rawName)
    ? rawName
    : ''
  const handle = firstMatch([
    /"unique_id"\s*:\s*"([^"]{1,60})"/u,
    /"user_id"\s*:\s*"([^"]{1,60})"/u,
    /"sec_uid"\s*:\s*"([^"]{1,80})"/u,
  ], html) || (() => {
    const match = /\/(?:user\/profile|space|u|profile)\/([A-Za-z0-9_.-]+)/u.exec(url) ?? /^https?:\/\/[^/]+\/@([A-Za-z0-9_.-]+)/u.exec(url)
    return match?.[1] ?? ''
  })()
  if (!name && !handle) {
    return { detected: false, name: '', handle: '', homeUrl: homeGuess, hint: `未从当前页面识别到登录账号（平台：${site?.name ?? platform}）：请在浏览器里打开「我的主页」或登录后重试，或直接手动填写账号信息。` }
  }
  return { detected: true, name: name || handle, handle, homeUrl: homeGuess, hint: '已从当前页面识别账号信息，请核对后保存。' }
}

/** 组合出「账号可用的主页地址」：优先已记录主页，其次平台主页。 */
export function homeUrlOf (account: Pick<HubAccount, 'platform' | 'homeUrl'>): string {
  return account.homeUrl || PLATFORM_LOGIN[account.platform]?.home || ''
}

/** 从页面头部读 canonical / og:url，作为未显式传入地址时的兜底。 */
function canonicalUrlOf (html: string): string {
  const match = /<link[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/iu.exec(html)
    ?? /<link[^>]*href=["']([^"']+)["'][^>]*rel=["']canonical["']/iu.exec(html)
    ?? /<meta[^>]*property=["']og:url["'][^>]*content=["']([^"']+)["']/iu.exec(html)
  return match?.[1] ?? ''
}

export function createAccountsModule (): HubModule {
  /** 保存导入的 Cookie / Token 到宿主凭据服务；不写入状态库。 */
  const saveSecret = async (deps: HubDeps, platform: string, accountId: number, secret: string): Promise<void> => {
    const credentials = deps.ctx.get('credentials') as { set?: (ref: unknown, value: string) => Promise<unknown> } | undefined
    if (!credentials || typeof credentials.set !== 'function') {
      throw new Error('宿主凭据服务不可用：无法安全保存 Cookie / Token，请检查宿主凭据配置后重试')
    }
    await credentials.set(credentialRef(`HUB_ACCOUNT_${platform.toUpperCase()}_${accountId}`), secret)
  }
  const groupsOf = (deps: HubDeps): Array<{ id: number, name: string, count: number, color: string, region: string, note: string }> => {
    const db = deps.store.snapshot()
    const counts = new Map<string, number>()
    for (const account of db.accounts) if (account.group) counts.set(account.group, (counts.get(account.group) ?? 0) + 1)
    const merged: Array<{ id: number, name: string, count: number, color: string, region: string, note: string }> = db.accountGroups.map(group => ({
      id: group.id, name: group.name, count: counts.get(group.name) ?? 0, color: group.color, region: group.region, note: group.note,
    }))
    for (const [name, count] of counts) {
      if (!merged.some(group => group.name === name)) merged.push({ id: 0, name, count, color: '', region: '', note: '' })
    }
    return merged
  }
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
        return { accounts, groups: groupsOf(deps), roles: ACCOUNT_ROLES, platforms: PLATFORM_LOGIN, studio: PLATFORM_STUDIO, health }
      }
      if (action === 'groups') {
        return { groups: groupsOf(deps).map(group => group.name) }
      }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'accounts/login') {
        const platform = String(body.platform || '')
        const target = PLATFORM_LOGIN[platform]
        if (!target) throw new Error('未知的平台')
        const entry = body.entry === 'studio' ? 'studio' : 'login'
        const url = entry === 'studio' ? (PLATFORM_STUDIO[platform] || target.home) : target.login
        const text = await deps.browser.openTab(url)
        return {
          platform, entry, opened: true,
          hint: entry === 'studio'
            ? '已在内置浏览器打开发布后台，请完成登录；登录后在「账号矩阵」点「检测并建档」补充账号信息'
            : '已在内置浏览器打开登录页，请在窗口里完成扫码登录；完成后点「检测并建档」补充账号信息',
          detail: text.slice(0, 300),
        }
      }
      if (action === 'accounts/detect') {
        const platform = String(body.platform || '')
        if (!PLATFORM_LOGIN[platform]) throw new Error('未知的平台')
        let html = ''
        try {
          html = await deps.browser.read({ mode: 'html', maxChars: 12_000 })
        } catch {
          html = await deps.browser.read({ mode: 'text', maxChars: 2_000 }).catch(() => '')
        }
        const result = detectAccountFromPage(html, String(body.url || '') || canonicalUrlOf(html), platform)
        return result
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
            group: String(body.group || ''), followers: 0, prevFollowers: 0, lastSyncAt: '',
            createdAt: new Date().toISOString(),
            credentialKind: body.credentialKind === 'cookie' || body.credentialKind === 'token' || body.credentialKind === 'qr' ? body.credentialKind : 'qr',
            tags: Array.isArray(body.tags) ? body.tags.map((tag: unknown) => String(tag)).filter(Boolean) : [],
            pinned: body.pinned === true,
            homeUrl: String(body.homeUrl || ''),
          }
          db.accounts.push(row)
          return row
        })
      }
      if (action === 'accounts/import') {
        const platform = String(body.platform || '')
        if (!PLATFORM_LOGIN[platform]) throw new Error('未知的平台')
        const secret = String(body.secret ?? body.cookie ?? body.token ?? '').trim()
        if (!secret) throw new Error('请粘贴 Cookie 或 Token')
        const kind = body.kind === 'cookie' ? 'cookie' : 'token'
        const handle = String(body.handle || '').trim()
        const name = String(body.name || '').trim() || handle || `${PLATFORM_LOGIN[platform]!.name}账号`
        // 先建账号拿到 id，再把凭据写进宿主凭据服务；凭据失败则回滚账号记录。
        const created = await deps.store.mutate((db) => {
          const id = deps.store.nextId(db, 'accounts')
          const row: HubAccount = {
            id, platform, name, handle, avatar: '', profileDir: `${platform}-${id}`,
            proxy: String(body.proxy || ''), status: 'ACTIVE', role: String(body.role || 'GENERAL'),
            group: String(body.group || ''), followers: 0, prevFollowers: 0, lastSyncAt: '',
            createdAt: new Date().toISOString(), credentialKind: kind, tags: [], pinned: false, homeUrl: String(body.homeUrl || ''),
          }
          db.accounts.push(row)
          return row
        })
        try {
          await saveSecret(deps, platform, created.id, secret)
        } catch (error) {
          await deps.store.mutate((db) => {
            db.accounts = db.accounts.filter(item => item.id !== created.id)
          })
          throw error
        }
        return { id: created.id, account: created, saved: 'host-credentials' }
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
          if (typeof body.homeUrl === 'string') account.homeUrl = body.homeUrl
          if (Array.isArray(body.tags)) account.tags = body.tags.map((tag: unknown) => String(tag).trim()).filter(Boolean)
          if (typeof body.pinned === 'boolean') account.pinned = body.pinned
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
          if (body.action === 'delete') {
            db.accounts = db.accounts.filter(item => !ids.includes(item.id))
          }
          return { affected: targets.length }
        })
      }
      if (action === 'accounts/group/save') {
        const name = String(body.name || '').trim()
        if (!name) throw new Error('请填写分组名称')
        return deps.store.mutate((db) => {
          const existing = db.accountGroups.find(group => group.name === name)
          if (existing) {
            existing.color = String(body.color ?? existing.color)
            existing.region = String(body.region ?? existing.region)
            existing.note = String(body.note ?? existing.note)
            return { id: existing.id, name: existing.name, updated: true }
          }
          const group: HubAccountGroup = {
            id: deps.store.nextId(db, 'groups'), name,
            color: String(body.color || ''), region: String(body.region || ''), note: String(body.note || ''),
            createdAt: new Date().toISOString(),
          }
          db.accountGroups.push(group)
          return { id: group.id, name: group.name, created: true }
        })
      }
      if (action === 'accounts/group/delete') {
        const id = Number(body.id || 0)
        const name = String(body.name || '')
        return deps.store.mutate((db) => {
          const target = db.accountGroups.find(group => (id && group.id === id) || (name && group.name === name))
          if (!target) throw new Error('分组不存在或已被删除')
          db.accountGroups = db.accountGroups.filter(group => group.id !== target.id)
          return { deleted: target.name }
        })
      }
      if (action === 'accounts/sync-works') {
        const db = deps.store.snapshot()
        const id = Number(body.id || 0)
        const account = id ? db.accounts.find(item => item.id === id) : db.accounts[0]
        if (!account) throw new Error('没有可同步的账号：请先在账号矩阵接入账号')
        const url = homeUrlOf(account)
        if (!url) throw new Error(`平台 ${account.platform} 没有可打开的主页地址`)
        const opened = await deps.browser.openTab(url).catch((error: unknown) => {
          throw new Error(`无法打开账号主页：${error instanceof Error ? error.message : String(error)}`)
        })
        const text = await deps.browser.read({ mode: 'text', maxChars: 2000 }).catch(() => '')
        return deps.store.mutate((state) => {
          const row = state.accounts.find(item => item.id === account.id)
          if (row) row.lastSyncAt = new Date().toISOString()
          return { accountId: account.id, platform: account.platform, home: url, preview: (opened || text).slice(0, 400) }
        })
      }
      throw new Error('接口不存在')
    },
  }
}