/**
 * 平台数据洞察：从作品 / 账号数据快照里算出选题洞察（AiToEarn 与 CreatorHub 共有的分析口径）。
 *
 * - 话题效率榜：按话题聚合播放 / 点赞 / 收藏 / 评论；
 * - 黑马与爆款信号：相对同平台中位数的超额倍数；
 * - 时长与体裁分布：按作品类型与时长区间统计；
 * - 推流重合：多账号共现的作品数。
 * 全部为本地纯计算，不请求外部服务。
 */
import type { HubModule } from './hub.ts'

export const DURATION_BUCKETS: ReadonlyArray<{ label: string; max: number }> = [
  { label: '≤15s', max: 15 }, { label: '15-30s', max: 30 }, { label: '30-60s', max: 60 },
  { label: '1-3min', max: 180 }, { label: '3-10min', max: 600 }, { label: '>10min', max: Number.MAX_SAFE_INTEGER },
]

export function durationBucket (seconds: number): string {
  return (DURATION_BUCKETS.find(bucket => seconds <= bucket.max) || DURATION_BUCKETS[DURATION_BUCKETS.length - 1])?.label ?? '>10min'
}

/** 中位数（偶数取中间两数平均）。 */
export function median (values: number[]): number {
  if (!values.length) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? (sorted[mid] ?? 0) : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

export interface InsightWork { id: number; platform: string; title: string; topics: string[]; plays: number; likes: number; saves: number; comments: number; duration: number; kind: string; accounts: string[] }

/** 话题效率榜：按总互动排序。 */
export function topicRanking (works: InsightWork[]): Array<{ topic: string; count: number; plays: number; likes: number; saves: number; comments: number; score: number }> {
  const map = new Map<string, { topic: string; count: number; plays: number; likes: number; saves: number; comments: number }>()
  for (const work of works) {
    for (const topic of work.topics.length ? work.topics : ['（无话题）']) {
      const entry = map.get(topic) || { topic, count: 0, plays: 0, likes: 0, saves: 0, comments: 0 }
      entry.count += 1
      entry.plays += work.plays
      entry.likes += work.likes
      entry.saves += work.saves
      entry.comments += work.comments
      map.set(topic, entry)
    }
  }
  return [...map.values()].map(entry => ({ ...entry, score: Math.round((entry.likes + entry.saves * 2 + entry.comments) / Math.max(1, entry.count)) })).sort((a, b) => b.score - a.score)
}

/** 黑马：同平台内播放高于中位数 medianFactor 倍的作品。 */
export function darkHorses (works: InsightWork[], medianFactor = 2): Array<InsightWork & { ratio: number }> {
  return works.flatMap((work) => {
    const peers = works.filter(item => item.platform === work.platform).map(item => item.plays)
    const mid = median(peers) || 1
    const ratio = work.plays / mid
    return ratio >= medianFactor ? [{ ...work, ratio: Math.round(ratio * 10) / 10 }] : []
  }).sort((a, b) => b.ratio - a.ratio).slice(0, 50)
}

/** 时长与体裁分布。 */
export function distribution (works: InsightWork[]): { byKind: Record<string, number>; byDuration: Record<string, number> } {
  const byKind: Record<string, number> = {}
  const byDuration: Record<string, number> = {}
  for (const work of works) {
    byKind[work.kind || '未知'] = (byKind[work.kind || '未知'] || 0) + 1
    const bucket = durationBucket(work.duration)
    byDuration[bucket] = (byDuration[bucket] || 0) + 1
  }
  return { byKind, byDuration }
}

/** 多账号推流重合：被多个账号共现的作品数，以及两两重合矩阵。 */
export function overlapMatrix (works: InsightWork[]): { coOccurred: number; pairs: Array<{ a: string; b: string; count: number }> } {
  const pairs = new Map<string, number>()
  let coOccurred = 0
  for (const work of works) {
    const accounts = [...new Set(work.accounts)].sort()
    if (accounts.length > 1) coOccurred += 1
    for (let i = 0; i < accounts.length; i += 1) {
      for (let j = i + 1; j < accounts.length; j += 1) {
        const key = accounts[i] + '|' + accounts[j]
        pairs.set(key, (pairs.get(key) || 0) + 1)
      }
    }
  }
  return { coOccurred, pairs: [...pairs.entries()].map(([key, count]) => { const [a = '', b = ''] = key.split('|'); return { a, b, count } }).sort((x, y) => y.count - x.count) }
}

/** 把本地库的作品行归一化为洞察输入。 */
export function insightWorksOf (works: Array<{ id: number; platform: string; title: string; likes: number; comments: number; plays: number; kind?: string; capturedAt?: string }>): InsightWork[] {
  return works.map(work => ({
    id: work.id, platform: work.platform, title: work.title, topics: [], plays: work.plays, likes: work.likes,
    saves: 0, comments: work.comments, duration: 0, kind: work.kind === 'GALLERY' ? '图文' : '视频', accounts: [],
  }))
}

export function createInsightsModule (): HubModule {
  return {
    name: 'insights',
    actions: ['insights'],
    read: async (deps, action, query) => {
      if (action !== 'insights') throw new Error('接口不存在')
      const platform = query.get('platform') || ''
      const db = deps.store.snapshot()
      const works = insightWorksOf(db.works.filter(item => !platform || item.platform === platform))
      const dist = distribution(works)
      return {
        works: works.length,
        topics: topicRanking(works).slice(0, 20),
        horses: darkHorses(works),
        byKind: dist.byKind,
        byDuration: dist.byDuration,
        overlap: overlapMatrix(works),
      }
    },
  }
}
