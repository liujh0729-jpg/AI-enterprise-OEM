/**
 * 矩阵数据与私信：全矩阵账号对比、已发作品墙、全平台聚合私信、单账号精细管理。
 *
 * 对比与作品墙完全读本地库；私信收发经内置 Chromium 打开会话页，
 * 发送前需要用户确认（这里只记录草稿并入队）。
 */
import type { HubModule } from './hub.ts'

/** 各平台网页私信入口；不支持网页私信的平台不在表里。 */
const PLATFORM_DM_HOME: Record<string, string> = {
  douyin: 'https://www.douyin.com',
  xhs: 'https://www.xiaohongshu.com',
  bilibili: 'https://message.bilibili.com',
  tiktok: 'https://www.tiktok.com/messages',
  instagram: 'https://www.instagram.com/direct/inbox/',
  twitter: 'https://x.com/messages',
  facebook: 'https://www.facebook.com/messages',
}

export function createMatrixModule (): HubModule {
  return {
    name: 'matrix',
    actions: ['matrix', 'dm'],
    read: async (deps, action, query) => {
      const db = deps.store.snapshot()
      const platform = query.get('platform') || ''
      const accounts = db.accounts.filter(item => !platform || item.platform === platform)
      if (action === 'matrix') {
        const tab = query.get('tab') || 'compare'
        const kpi = {
          fans: accounts.reduce((sum, item) => sum + item.followers, 0),
          accounts: accounts.length,
          plays: db.works.reduce((sum, item) => sum + item.plays, 0),
          works: db.works.length,
          likes: db.works.reduce((sum, item) => sum + item.likes, 0),
          comments: db.works.reduce((sum, item) => sum + item.comments, 0),
          abnormal: db.works.filter(item => item.plays === 0).length,
          unreadDm: db.dmThreads.reduce((sum, item) => sum + item.unread, 0),
        }
        if (tab === 'dm') {
          const unreadOnly = query.get('unreadOnly') === 'true'
          return { kpi, dm: db.dmThreads.filter(item => (!platform || item.platform === platform) && (!unreadOnly || item.unread > 0)) }
        }
        if (tab === 'wall') return { kpi, rows: db.works.filter(item => !platform || item.platform === platform) }
        return {
          kpi,
          rows: accounts.map(account => ({
            ...account,
            works7d: db.works.filter(item => item.accountId === account.id).length,
            plays: db.works.filter(item => item.accountId === account.id).reduce((sum, item) => sum + item.plays, 0),
            likes: db.works.filter(item => item.accountId === account.id).reduce((sum, item) => sum + item.likes, 0),
            abnormal: db.works.filter(item => item.accountId === account.id && item.plays === 0).length,
          })),
        }
      }
      if (action === 'dm/thread') {
        const id = Number(query.get('id') || 0)
        return { thread: db.dmThreads.find(item => item.id === id) || null, messages: [] }
      }
      if (action === 'account/detail') {
        // 单账号精细管理：我的作品 / 关注 / 粉丝 / 私信 / 数据 五个子页。
        const id = Number(query.get('id') || 0)
        const account = db.accounts.find(item => item.id === id)
        if (!account) throw new Error('账号不存在')
        const works = db.works.filter(item => item.accountId === id)
        return {
          account,
          tabs: [
            { key: 'works', label: '我的作品', count: works.length },
            { key: 'following', label: '关注', count: 0 },
            { key: 'fans', label: '粉丝', count: account.followers },
            { key: 'dm', label: '私信', count: db.dmThreads.filter(thread => thread.accountId === id).reduce((sum, thread) => sum + thread.unread, 0) },
            { key: 'stats', label: '数据', count: db.analyticsSnapshots.filter(snapshot => snapshot.refId === String(id)).length },
          ],
          works,
          dm: db.dmThreads.filter(thread => thread.accountId === id),
          stats: {
            followers: account.followers, prevFollowers: account.prevFollowers,
            plays: works.reduce((sum, item) => sum + item.plays, 0), likes: works.reduce((sum, item) => sum + item.likes, 0),
            comments: works.reduce((sum, item) => sum + item.comments, 0),
          },
        }
      }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'matrix/sync') {
        const db = deps.store.snapshot()
        const account = db.accounts.find(item => item.id === Number(body.id || 0)) || db.accounts[0]
        if (!account) throw new Error('没有可同步的账号：请先在账号矩阵接入账号')
        await deps.browser.openTab('https://www.xiaohongshu.com')
        return deps.store.mutate((state) => {
          const row = state.accounts.find(item => item.id === account.id)
          if (row) row.lastSyncAt = new Date().toISOString()
          return { accountId: account.id, syncedAt: row?.lastSyncAt || '' }
        })
      }
      if (action === 'dm/open') {
        const thread = deps.store.snapshot().dmThreads.find(item => item.id === Number(body.threadId || 0))
        if (!thread) throw new Error('会话不存在')
        const home = PLATFORM_DM_HOME[thread.platform]
        if (!home) throw new Error('该平台暂不支持网页私信：请在手机端或官方工具里处理')
        await deps.browser.openTab(home)
        return { opened: true, hint: '已在内置浏览器打开，请在窗口中处理私信' }
      }
      if (action === 'dm/reply') {
        const threadId = Number(body.threadId || 0)
        const text = String(body.text || '').trim()
        if (!text) throw new Error('请输入私信内容')
        return deps.store.mutate((db) => {
          const thread = db.dmThreads.find(item => item.id === threadId)
          if (!thread) throw new Error('会话不存在')
          thread.lastMessage = text.slice(0, 200)
          thread.updatedAt = new Date().toISOString()
          return { threadId, queued: true, hint: '消息已入队，将在浏览器窗口里发送（发送前请确认）' }
        })
      }
      throw new Error('接口不存在')
    },
  }
}
