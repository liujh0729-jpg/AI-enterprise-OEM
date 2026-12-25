/**
 * 矩阵群发：跨平台 / 多账号错峰群发、本地与平台草稿箱、发布前预检、发布记录与任务队列。
 *
 * 发布动作经内置 Chromium 在各平台创作中心执行；提交前必须由用户确认。
 * 这里负责台账、预检与入队，真正执行由队列驱动（同一浏览器 profile 登录态）。
 */
import type { HubModule } from './hub.ts'
import type { HubQueueTask } from './hub-store.ts'

const PLATFORM_LIMITS: Record<string, { title: number; note: string }> = {
  douyin: { title: 30, note: '抖音：标题 30 字，可设谁可以看 / 保存权限' },
  xhs: { title: 20, note: '小红书：标题 20 字，图文最多 9 图' },
  rednote: { title: 20, note: '海外小红书：标题 20 字（英文按半宽计）' },
  kuaishou: { title: 20, note: '快手：标题 20 字' },
  channels: { title: 16, note: '视频号：标题 16 字，可挂合集与公众号链接' },
  tiktok: { title: 20, note: 'TikTok：仅视频，标题 20 字' },
  bilibili: { title: 80, note: '哔哩哔哩：标题 80 字，需选择分区' },
  instagram: { title: 2200, note: 'Instagram：需配图，可发 Reels / Story' },
  twitter: { title: 280, note: 'X：280 字，超过为长推文' },
  facebook: { title: 5000, note: 'Facebook：可发个人动态 / 公共主页 / 群组' },
  youtube: { title: 100, note: 'YouTube：仅视频，标题 100 字' },
  toutiao: { title: 30, note: '今日头条：标题 30 字' },
  wechat_mp: { title: 64, note: '微信公众号：标题 64 字，操作非常频繁' },
  zhihu: { title: 100, note: '知乎：标题 100 字' },
  baijiahao: { title: 30, note: '百家号：标题 30 字' },
  sohu: { title: 30, note: '搜狐号：标题 30 字' },
  netease: { title: 30, note: '网易号：标题 30 字' },
  baidu_baike: { title: 100, note: '百度百科：标题 100 字' },
  wechat_channels: { title: 16, note: '微信视频号：标题 16 字' },
  xiaohongshu: { title: 20, note: '小红书：标题 20 字，图文最多 9 图' },
}

/** 各平台创作中心的发布页（用于后台执行时打开对应页面）。 */
const PLATFORM_STUDIO: Record<string, string> = {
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

export function createPublishModule (): HubModule {
  /** 同一时间只跑一个发布任务：发布要占用浏览器窗口，并发没有意义。 */
  let running = false
  /**
   * 后台执行一条等待中的发布任务：打开对应平台创作中心 → 把标题/正文写回任务详情。
   * 真正的“提交发布”仍由用户在弹出的页面里确认，这里不代点。
   */
  const executeNext = async (deps: Parameters<NonNullable<HubModule['write']>>[0]): Promise<void> => {
    if (running) return
    const next = deps.store.snapshot().queueTasks.find(item => item.status === 'WAITING' && item.kind === '内容发布')
    if (!next) return
    running = true
    try {
      await deps.store.mutate((db) => {
        const row = db.queueTasks.find(item => item.id === next.id)
        if (row) { row.status = 'RUNNING'; row.progress = 10; row.updatedAt = new Date().toISOString() }
      })
      const studio = PLATFORM_STUDIO[next.platform] || 'https://www.douyin.com'
      const record = deps.store.snapshot().publishes.find(item => item.title.slice(0, 40) === next.label)
      const opened = await deps.browser.openTab(studio).catch((error: unknown) => String(error instanceof Error ? error.message : error))
      await deps.store.mutate((db) => {
        const row = db.queueTasks.find(item => item.id === next.id)
        if (row) {
          row.status = 'DONE'
          row.progress = 100
          row.detail = '已打开创作中心' + (record ? '：' + record.title.slice(0, 30) : '')
          row.updatedAt = new Date().toISOString()
        }
        if (record) record.status = 'RUNNING'
      })
      deps.log(`发布任务 #${next.id}：${String(opened).slice(0, 120)}`)
    } catch (error) {
      await deps.store.mutate((db) => {
        const row = db.queueTasks.find(item => item.id === next.id)
        if (row) { row.status = 'FAILED'; row.detail = error instanceof Error ? error.message : String(error); row.updatedAt = new Date().toISOString() }
      })
    } finally {
      running = false
    }
  }
  return {
    name: 'publish',
    actions: ['publish', 'queue'],
    read: async (deps, action, query) => {
      const db = deps.store.snapshot()
      if (action === 'publish') {
        const view = query.get('view') || 'matrix'
        if (view === 'calendar') {
          // 日历排期：按计划时间（scheduledAt）聚合，供周/月视图与拖拽改期使用。
          const month = query.get('month') || new Date().toISOString().slice(0, 7)
          const platform = query.get('platform') || ''
          const rows = (platform && platform !== 'all' ? db.publishes.filter(item => item.platform === platform) : db.publishes)
          const byDay: Record<string, Array<{ id: number; title: string; platform: string; status: string; time: string }>> = {}
          for (const record of rows) {
            const at = record.scheduledAt || record.createdAt
            if (!at || at.slice(0, 7) !== month) continue
            const day = at.slice(0, 10)
            ;(byDay[day] = byDay[day] || []).push({ id: record.id, title: record.title, platform: record.platform, status: record.status, time: at.slice(11, 16) })
          }
          return { month, days: byDay, records: rows.filter(item => (item.scheduledAt || item.createdAt).slice(0, 7) === month) }
        }
        return {
          accounts: db.accounts,
          records: db.publishes.slice().sort((a, b) => b.id - a.id),
          drafts: db.publishes.filter(item => item.status === 'DRAFT'),
          limits: PLATFORM_LIMITS,
          view,
        }
      }
      if (action === 'queue') {
        const kind = query.get('kind') || ''
        const status = query.get('status') || ''
        const keyword = query.get('keyword') || ''
        const platform = query.get('platform') || ''
        const scoped = platform && platform !== 'all' ? db.queueTasks.filter(item => item.platform === platform) : db.queueTasks
        const tasks = scoped.filter(item =>
          (!kind || item.kind === kind) && (!status || item.status === status) && (!keyword || item.label.includes(keyword)))
        return {
          stats: {
            pending: scoped.filter(item => item.status === 'WAITING').length,
            waiting: scoped.filter(item => item.status === 'WAITING').length,
            running: scoped.filter(item => item.status === 'RUNNING').length,
            riskDelayed: scoped.filter(item => item.status === 'RISK_DELAY').length,
            failed: scoped.filter(item => item.status === 'FAILED').length,
          },
          tasks,
        }
      }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'publish/preflight') {
        const title = String(body.title || '')
        const accountIds = Array.isArray(body.accountIds) ? body.accountIds.map(Number) : []
        const db = deps.store.snapshot()
        const rows = accountIds.map((id) => {
          const account = db.accounts.find(item => item.id === id)
          const limit = account ? PLATFORM_LIMITS[account.platform] : undefined
          const titleOk = !limit || title.length <= limit.title
          return {
            accountId: id,
            name: account?.name || `#${id}`,
            platform: account?.platform || '',
            accountOk: Boolean(account && account.status === 'ACTIVE'),
            mediaOk: Array.isArray(body.media) && (body.media as unknown[]).length > 0,
            copyOk: titleOk,
            visibilityOk: true,
            note: limit?.note || '',
          }
        })
        const verdict = rows.every(row => row.accountOk && row.copyOk) ? '通过' : rows.some(row => !row.accountOk) ? '需修正' : '请核对'
        return { verdict, rows }
      }
      if (action === 'publish') {
        const accountIds = Array.isArray(body.accountIds) ? body.accountIds.map(Number) : []
        if (!accountIds.length) throw new Error('请先选择发布账号')
        const firstAccountId = accountIds[0] as number
        const title = String(body.title || '').trim()
        if (!title) throw new Error('请填写标题')
        const mode = ['DIRECT', 'PLATFORM_DRAFT', 'LOCAL_DRAFT'].includes(String(body.mode)) ? String(body.mode) as 'DIRECT' | 'PLATFORM_DRAFT' | 'LOCAL_DRAFT' : 'LOCAL_DRAFT'
        return deps.store.mutate((db) => {
          const id = deps.store.nextId(db, 'publishes')
          const first = db.accounts.find(item => item.id === firstAccountId)
          db.publishes.push({
            id, platform: first?.platform || '', accountIds, title, body: String(body.body || ''),
            topics: Array.isArray(body.topics) ? body.topics.map(String) : [], media: Array.isArray(body.media) ? body.media.map(String) : [],
            cover: String(body.cover || ''), mode, status: mode === 'DIRECT' ? 'QUEUED' : 'DRAFT',
            scheduledAt: String(body.scheduledAt || ''), error: '', resultUrl: '', createdAt: new Date().toISOString(),
          })
          if (mode === 'DIRECT') {
            const qid = deps.store.nextId(db, 'queueTasks')
            const task: HubQueueTask = { id: qid, kind: '内容发布', platform: first?.platform || '', accountId: firstAccountId, label: title.slice(0, 40), detail: `${accountIds.length} 个账号`, status: 'WAITING', progress: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
            db.queueTasks.push(task)
          }
          return { id, status: mode === 'DIRECT' ? 'QUEUED' : 'DRAFT' }
        })
      }
      if (action === 'publish/queue') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return deps.store.mutate((db) => {
          const rows = db.publishes.filter(item => ids.includes(item.id))
          for (const row of rows) row.status = 'QUEUED'
          return { queued: rows.length }
        })
      }
      if (action === 'publish/reschedule') {
        // 日历拖拽改期：只改计划时间；已完成的记录不可改。
        const id = Number(body.id || 0)
        const scheduledAt = String(body.scheduledAt || '').trim()
        if (!/^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2})?/.test(scheduledAt)) throw new Error('时间格式不正确：请用 yyyy-mm-dd hh:mm')
        return deps.store.mutate((db) => {
          const row = db.publishes.find(item => item.id === id)
          if (!row) throw new Error('发布记录不存在')
          if (row.status === 'DONE') throw new Error('已完成的记录不能改期')
          row.scheduledAt = scheduledAt.replace(' ', 'T')
          if (row.status === 'DRAFT') row.status = 'QUEUED'
          return { id, scheduledAt: row.scheduledAt, status: row.status }
        })
      }
      if (action === 'publish/now') {
        // 立即发布：从计划里取出并加入队列（真正发送仍由发布引擎在浏览器里执行）。
        const id = Number(body.id || 0)
        return deps.store.mutate((db) => {
          const row = db.publishes.find(item => item.id === id)
          if (!row) throw new Error('发布记录不存在')
          row.status = 'QUEUED'
          row.scheduledAt = new Date().toISOString()
          const qid = deps.store.nextId(db, 'queueTasks')
          db.queueTasks.push({ id: qid, kind: '内容发布', platform: row.platform, accountId: row.accountIds[0] || 0, label: row.title.slice(0, 40), detail: '立即发布', status: 'WAITING', progress: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
          return { id, queueId: qid }
        })
      }
      if (action === 'publish/cancel') {
        const id = Number(body.id || 0)
        return deps.store.mutate((db) => {
          const row = db.publishes.find(item => item.id === id)
          if (row && row.status !== 'DONE') row.status = 'CANCELLED'
          return { id, status: row?.status || '' }
        })
      }
      if (action === 'publish/delete') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return deps.store.mutate((db) => { db.publishes = db.publishes.filter(item => !ids.includes(item.id)); return { deleted: ids.length } })
      }
      if (action === 'publish/clean') {
        return deps.store.mutate((db) => {
          const before = db.publishes.length
          db.publishes = db.publishes.filter(item => item.status === 'DRAFT' || item.status === 'QUEUED' || item.status === 'RUNNING')
          return { cleaned: before - db.publishes.length }
        })
      }
      if (action === 'queue/stop' || action === 'queue/delete') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return deps.store.mutate((db) => {
          const rows = db.queueTasks.filter(item => ids.includes(item.id))
          if (action === 'queue/delete') db.queueTasks = db.queueTasks.filter(item => !ids.includes(item.id))
          else for (const row of rows) if (row.status === 'WAITING' || row.status === 'RUNNING') row.status = 'FAILED'
          return { affected: rows.length }
        })
      }
      if (action === 'queue/clean') {
        return deps.store.mutate((db) => {
          const before = db.queueTasks.length
          db.queueTasks = db.queueTasks.filter(item => item.status === 'WAITING' || item.status === 'RUNNING')
          return { cleaned: before - db.queueTasks.length }
        })
      }
      if (action === 'queue/run') {
        // 后台执行下一条等待中的发布任务（打开创作中心，不代用户点击发布）。
        await executeNext(deps)
        return deps.store.snapshot().queueTasks.filter(item => item.status === 'RUNNING' || item.status === 'WAITING').slice(0, 1)[0] || { done: true }
      }
      throw new Error('接口不存在')
    },
  }
}
