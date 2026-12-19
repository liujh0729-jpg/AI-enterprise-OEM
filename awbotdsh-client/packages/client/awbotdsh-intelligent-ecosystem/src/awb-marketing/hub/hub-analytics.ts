/**
 * 数据统计快照（移植自 AiToEarn 的 channels/analytics）。
 *
 * 只移植它的纯逻辑：账号 / 作品两套指标口径（analytics.vo.ts）、按指标归一的快照、
 * 指标容错解析与趋势计算；去掉 MongoDB 仓储、凭证刷新与平台 SDK，
 * 改为本地库（HubStore.analyticsSnapshots）+ 内置 Chromium 读页面文本。
 *
 * 约定：
 * - 每次成功抓取写一条 HubAnalyticsSnapshot（scope ACCOUNT|WORK）；
 * - 抓取失败不写脏点，返回上一次快照并注明「数据为上次快照」；
 * - 数值文本（1.2万 / 3,456 / 10w+）统一归一化，解析不到就丢弃该指标。
 */
import { PLATFORM_LOGIN } from './hub-accounts.ts'
import type { HubDeps, HubModule } from './hub.ts'
import type { HubAnalyticsSnapshot } from './hub-store.ts'

export type AnalyticsScope = 'ACCOUNT' | 'WORK'

export interface MetricSpec {
  /** 写入快照 metrics 的键，语义对齐 AiToEarn 的快照字段。 */
  key: string
  label: string
  /** 必须把数值原文捕获在第 1 组。 */
  pattern: RegExp
}

/** 数值原文：可带千分位、中文/英文数量单位与「+」。 */
const NUMBER = String.raw`([\d.,]+\s*(?:亿|万|w|W|k|K|千|百万|m|M)?\s*\+?)`

const spec = (key: string, label: string, labels: string): MetricSpec =>
  ({ key, label, pattern: new RegExp(`(?:${labels})[^\\d]{0,10}${NUMBER}`, 'i') })

/** 账号指标口径：粉丝/关注/作品/阅读/浏览/曝光/触达/点赞/收藏/转发/评论/点击/互动。 */
export const ACCOUNT_METRICS: readonly MetricSpec[] = [
  spec('fans', '粉丝数', '粉丝数?|关注者|fans|followers'),
  spec('following', '关注数', '关注数?|following'),
  spec('works', '作品数', '作品数?|笔记数?|works?'),
  spec('read', '阅读数', '阅读'),
  spec('view', '浏览数', '浏览|观看'),
  spec('impression', '曝光数', '曝光'),
  spec('reach', '触达数', '触达'),
  spec('like', '点赞数', '获赞|点赞|喜欢|likes?'),
  spec('collect', '收藏数', '收藏'),
  spec('forward', '转发数', '转发|分享'),
  spec('comment', '评论数', '评论'),
  spec('click', '点击数', '点击'),
  spec('engagement', '互动数', '互动'),
]

/** 作品指标口径：浏览/播放/曝光/触达/点赞/收藏/评论/分享/保存/点击/互动/观看时长。 */
export const WORK_METRICS: readonly MetricSpec[] = [
  spec('view', '浏览数', '浏览|观看数?|views?'),
  spec('play', '播放数', '播放|plays?'),
  spec('impression', '曝光数', '曝光'),
  spec('reach', '触达数', '触达'),
  spec('like', '点赞数', '点赞|获赞|喜欢|likes?'),
  spec('collect', '收藏数', '收藏'),
  spec('comment', '评论数', '评论'),
  spec('share', '分享数', '分享|转发'),
  spec('save', '保存数', '保存|下载'),
  spec('click', '点击数', '点击'),
  spec('engagement', '互动数', '互动'),
  spec('watchTime', '观看时长（秒）', String.raw`(?:观看时长|播放时长|平均观看)[^\d]{0,10}([\d.,]+\s*秒?)`),
]

/**
 * 把「1.2万」「3,456」「10w+」「1.5k」「2亿」这类文本归一化成整数。
 * 解析不到返回 null（调用方据此丢弃，不写脏点）。
 */
export function parseMetricNumber (raw: string): number | null {
  const text = String(raw).replace(/[,，\s]/g, '').replace(/\+$/, '')
  if (!text) return null
  const match = /^(\d+(?:\.\d+)?)(亿|万|w|W|k|K|千|百万|m|M)?$/.exec(text)
  const numeric = match?.[1]
  if (!numeric) return null
  const value = Number(numeric)
  if (!Number.isFinite(value)) return null
  const unit = match?.[2] || ''
  const scale = unit === '亿'
    ? 1e8
    : unit === '万' || unit === 'w' || unit === 'W'
      ? 1e4
      : unit === '百万' || unit === 'm' || unit === 'M'
        ? 1e6
        : unit === 'k' || unit === 'K' || unit === '千'
          ? 1e3
          : 1
  return Math.round(value * scale)
}

/** 从页面文本里按口径抽取指标；同一指标取第一次出现的可解析值。 */
export function extractMetrics (text: string, specs: readonly MetricSpec[]): Record<string, number> {
  const metrics: Record<string, number> = {}
  if (!text) return metrics
  for (const item of specs) {
    const raw = item.pattern.exec(text)?.[1]
    if (!raw) continue
    const value = parseMetricNumber(raw)
    if (value === null) continue
    metrics[item.key] = value
  }
  return metrics
}

/** refId 允许带平台前缀（douyin:123）或不带（123）。 */
export function matchesRef (stored: string, wanted: string): boolean {
  if (!wanted) return false
  return stored === wanted || stored.endsWith(`:${wanted}`) || wanted.endsWith(`:${stored}`)
}

export interface TrendPoint {
  at: string
  value: number
}

export interface TrendSummary {
  scope: AnalyticsScope
  refId: string
  metric: string
  days: number
  points: TrendPoint[]
  first: number | null
  last: number | null
  delta: number | null
  dailyAvg: number | null
}

/** 纯函数：按时间窗从快照算趋势（首值、末值、差值、日均）。 */
export function analyzeTrend (
  snapshots: readonly HubAnalyticsSnapshot[],
  input: { scope: AnalyticsScope; refId: string; metric: string; days: number; now?: number },
): TrendSummary {
  const now = input.now ?? Date.now()
  const since = now - input.days * 86_400_000
  const points = snapshots
    .filter(item => item.scope === input.scope && matchesRef(item.refId, input.refId))
    .filter(item => {
      const at = Date.parse(item.at)
      return Number.isFinite(at) && at >= since
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .flatMap((item): TrendPoint[] => {
      const value = item.metrics[input.metric]
      return typeof value === 'number' && Number.isFinite(value) ? [{ at: item.at, value }] : []
    })
  const first = points[0]?.value ?? null
  const last = points[points.length - 1]?.value ?? null
  const delta = first === null || last === null ? null : last - first
  const head = points[0]
  const tail = points[points.length - 1]
  const spanDays = head && tail && points.length > 1
    ? Math.max(1, (Date.parse(tail.at) - Date.parse(head.at)) / 86_400_000)
    : input.days
  const dailyAvg = delta === null ? null : Math.round((delta / Math.max(1, spanDays)) * 10) / 10
  return { scope: input.scope, refId: input.refId, metric: input.metric, days: input.days, points, first, last, delta, dailyAvg }
}

export function createAnalyticsModule (): HubModule {
  return {
    name: 'analytics',
    actions: ['analytics'],
    read: (deps, action, query) => handleAnalytics(deps, action, key => query.get(key) || ''),
    write: (deps, action, body) => handleAnalytics(deps, action, key => {
      const value = body[key]
      return value === undefined || value === null ? '' : String(value)
    }),
  }
}

type Param = (key: string) => string

/** GET 与 POST 共用同一套动作实现。 */
export async function handleAnalytics (deps: HubDeps, action: string, param: Param): Promise<unknown> {
  if (action === 'analytics') return overview(deps)
  if (action === 'analytics/account') return accountSnapshot(deps, param)
  if (action === 'analytics/work') return workSnapshot(deps, param)
  if (action === 'analytics/trend') return trendOf(deps, param)
  throw new Error('接口不存在')
}

function overview (deps: HubDeps): unknown {
  const db = deps.store.snapshot()
  const latest = new Map<string, HubAnalyticsSnapshot>()
  for (const row of db.analyticsSnapshots) {
    const key = `${row.scope}:${row.refId}`
    const current = latest.get(key)
    if (!current || current.at < row.at) latest.set(key, row)
  }
  return {
    scopes: ['ACCOUNT', 'WORK'],
    accountMetrics: ACCOUNT_METRICS.map(item => ({ key: item.key, label: item.label })),
    workMetrics: WORK_METRICS.map(item => ({ key: item.key, label: item.label })),
    snapshots: [...latest.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50),
    total: db.analyticsSnapshots.length,
  }
}

async function accountSnapshot (deps: HubDeps, param: Param): Promise<unknown> {
  const platform = param('platform').trim()
  if (!platform) throw new Error('请选择平台')
  const accountId = param('accountId').trim()
  if (!accountId) throw new Error('请选择或填写账号 ID')
  const refId = `${platform}:${accountId}`
  const db = deps.store.snapshot()
  const account = db.accounts.find(item => item.platform === platform && (String(item.id) === accountId || item.handle === accountId)) || null
  const url = param('url').trim() || PLATFORM_LOGIN[platform]?.home || ''
  let metrics: Record<string, number> = {}
  let reason = ''
  try {
    if (!url) throw new Error('未知的平台主页，请通过 url 参数指定账号页')
    metrics = extractMetrics(await pageText(deps, url, 6000), ACCOUNT_METRICS)
  } catch (error) {
    reason = messageOf(error)
  }
  if (!Object.keys(metrics).length) {
    const last = lastSnapshot(deps, 'ACCOUNT', refId)
    if (!last) throw new Error(`账号数据抓取失败${reason ? `：${reason}` : '：页面里没有识别到指标'}`)
    return { scope: 'ACCOUNT', platform, refId, account, metrics: last.metrics, at: last.at, stale: true, note: '数据为上次快照', reason }
  }
  const saved = await saveSnapshot(deps, 'ACCOUNT', platform, refId, metrics)
  return { scope: 'ACCOUNT', platform, refId, account, metrics: saved.metrics, at: saved.at, stale: false, snapshotId: saved.id }
}

async function workSnapshot (deps: HubDeps, param: Param): Promise<unknown> {
  const platform = param('platform').trim()
  if (!platform) throw new Error('请选择平台')
  const workId = param('workId').trim()
  if (!workId) throw new Error('请填写作品 ID')
  const refId = `${platform}:${workId}`
  const url = param('url').trim()
  let metrics: Record<string, number> = {}
  let reason = ''
  try {
    if (!url) throw new Error('请提供作品链接（url），才能在内置浏览器里打开并读取指标')
    metrics = extractMetrics(normalizeDurations(await pageText(deps, url, 8000)), WORK_METRICS)
  } catch (error) {
    reason = messageOf(error)
  }
  if (!Object.keys(metrics).length) {
    const last = lastSnapshot(deps, 'WORK', refId)
    if (!last) throw new Error(`作品数据抓取失败${reason ? `：${reason}` : '：页面里没有识别到指标'}`)
    return { scope: 'WORK', platform, refId, metrics: last.metrics, at: last.at, stale: true, note: '数据为上次快照', reason }
  }
  const saved = await saveSnapshot(deps, 'WORK', platform, refId, metrics)
  return { scope: 'WORK', platform, refId, metrics: saved.metrics, at: saved.at, stale: false, snapshotId: saved.id }
}

function trendOf (deps: HubDeps, param: Param): unknown {
  const raw = (param('scope').trim() || 'ACCOUNT').toUpperCase()
  if (raw !== 'ACCOUNT' && raw !== 'WORK') throw new Error('scope 只能是 ACCOUNT 或 WORK')
  const scope: AnalyticsScope = raw
  const refId = param('refId').trim()
  if (!refId) throw new Error('请指定 refId（如 douyin:12345）')
  const metric = param('metric').trim()
  if (!metric) throw new Error('请指定 metric（如 fans / play）')
  const days = Math.min(365, Math.max(1, Math.round(Number(param('days') || 7) || 7)))
  return analyzeTrend(deps.store.snapshot().analyticsSnapshots, { scope, refId, metric, days })
}

/** 打开页面并读正文；内置浏览器不可用时给出安装「接口能力」插件的提示。 */
async function pageText (deps: HubDeps, url: string, maxChars: number): Promise<string> {
  if (!deps.browser.available()) {
    throw new Error('内置浏览器不可用：请先安装并启用「接口能力」插件（awbotdsh-api-link），再在「应用基础设置 → 浏览器」确认内核已就绪')
  }
  await deps.browser.openTab(url)
  return deps.browser.read({ mode: 'text', maxChars })
}

function lastSnapshot (deps: HubDeps, scope: AnalyticsScope, refId: string): HubAnalyticsSnapshot | undefined {
  return deps.store.snapshot().analyticsSnapshots
    .filter(item => item.scope === scope && matchesRef(item.refId, refId))
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-1)[0]
}

async function saveSnapshot (deps: HubDeps, scope: AnalyticsScope, platform: string, refId: string, metrics: Record<string, number>): Promise<HubAnalyticsSnapshot> {
  return deps.store.mutate((db) => {
    const row: HubAnalyticsSnapshot = { id: deps.store.nextId(db, 'analyticsSnapshots'), scope, platform, refId, at: new Date().toISOString(), metrics }
    db.analyticsSnapshots.push(row)
    return row
  })
}

/** 观看时长常见写法 1:23 / 1:02:03 先换成秒，避免把冒号时间当成普通数字。 */
function normalizeDurations (text: string): string {
  return text.replace(/(\d{1,2}):(\d{2})(?::(\d{2}))?/g, (_full: string, a: string, b: string, c?: string) =>
    c ? `${Number(a) * 3600 + Number(b) * 60 + Number(c)}秒` : `${Number(a) * 60 + Number(b)}秒`)
}

function messageOf (error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
