/**
 * 指挥概览：跨平台 KPI 与各平台矩阵态势，全部由本地库现算。
 * 返回字段与面板 hub-views-overview.js 对应。
 */
import type { HubDeps, HubModule } from './hub.ts'
import { HUB_PLATFORMS } from './hub.ts'

export const PLATFORM_LABELS: Record<string, string> = {
  douyin: '抖音', xhs: '小红书', rednote: '海外小红书', kuaishou: '快手', channels: '视频号', tiktok: 'TikTok',
  bilibili: '哔哩哔哩', instagram: 'Instagram', twitter: 'Twitter', facebook: 'Facebook', youtube: 'YouTube',
  toutiao: '今日头条', wechat_mp: '微信公众号', zhihu: '知乎', baijiahao: '百家号', sohu: '搜狐号',
  netease: '网易号', baidu_baike: '百度百科', wechat_channels: '微信视频号', xiaohongshu: '小红书',
}

export const PLATFORM_COLORS: Record<string, string> = {
  douyin: '#fe2c55', xhs: '#ff2442', rednote: '#e11d48', kuaishou: '#ff7902', channels: '#07c160', tiktok: '#00b8b2',
  bilibili: '#00aeec', instagram: '#e1306c', twitter: '#1d9bf0', facebook: '#1877f2', youtube: '#ff0000',
  toutiao: '#f85959', wechat_mp: '#07c160', zhihu: '#0066ff', baijiahao: '#2932e1', sohu: '#f60',
  netease: '#d92b2b', baidu_baike: '#2932e1', wechat_channels: '#fa9d3b', xiaohongshu: '#ff2442',
}

export function createOverviewModule (): HubModule {
  return {
    name: 'overview',
    actions: ['overview'],
    read: async (deps, action, query) => {
      if (action !== 'overview') throw new Error('接口不存在')
      const platform = (query?.get('platform') ?? '').trim()
      return overview(deps, platform && platform !== 'all' ? platform : '')
    },
  }
}

function overview (deps: HubDeps, platform = ''): Record<string, unknown> {
  const db = deps.store.snapshot()
  const active = <T extends { platform: string }>(rows: T[]): T[] => platform ? rows.filter(item => item.platform === platform) : rows
  const platforms = HUB_PLATFORMS.filter(key => !platform || key === platform).map((key) => {
    const accounts = db.accounts.filter(item => item.platform === key)
    const works = db.works.filter(item => item.platform === key)
    return {
      key,
      label: PLATFORM_LABELS[key] ?? key,
      color: PLATFORM_COLORS[key] ?? '#999',
      online: accounts.filter(item => item.status === 'ACTIVE').length,
      total: accounts.length,
      fans: accounts.reduce((sum, item) => sum + item.followers, 0),
      monitors: db.monitors.filter(item => item.platform === key && item.status === 'RUNNING').length,
      todayCaptured: works.filter(item => item.capturedAt.slice(0, 10) === new Date().toISOString().slice(0, 10)).length,
      unreadDm: db.dmThreads.filter(item => item.platform === key).reduce((sum, item) => sum + item.unread, 0),
      running: db.queueTasks.filter(item => item.platform === key && item.status === 'RUNNING').length,
    }
  })
  const accounts = active(db.accounts)
  const works = active(db.works)
  const monitors = active(db.monitors)
  const queueTasks = active(db.queueTasks)
  const dmThreads = active(db.dmThreads)
  const publishes = active(db.publishes)
  return {
    platform,
    online: accounts.filter(item => item.status === 'ACTIVE').length,
    totalAccounts: accounts.length,
    fans: accounts.reduce((sum, item) => sum + item.followers, 0),
    fansDelta: accounts.reduce((sum, item) => sum + (item.followers - item.prevFollowers), 0),
    published: publishes.filter(item => item.status === 'DONE').length,
    captured: works.length,
    downloaded: works.filter(item => item.downloadStatus === 'DONE').length,
    todayCaptured: works.filter(item => item.capturedAt.slice(0, 10) === new Date().toISOString().slice(0, 10)).length,
    runningMonitors: monitors.filter(item => item.status === 'RUNNING').length,
    comments: db.counters.comments || 0,
    activeTasks: queueTasks.filter(item => item.status === 'RUNNING' || item.status === 'WAITING').length,
    unreadDm: dmThreads.reduce((sum, item) => sum + item.unread, 0),
    platforms,
  }
}
