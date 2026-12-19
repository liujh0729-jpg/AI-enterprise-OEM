/**
 * 导出规划与审片记录（纯函数）。
 *
 * 参考 OpenReel `export/segment-plan.ts`、`export/progress-estimator.ts`、
 * `export/smart-render-scan.ts` 与 `review/review-comments.ts`：
 * - 分段计划：把时间轴切成可独立编码的段，标明是否可直通复制；
 * - 进度估算：按已编码帧数与耗时估计剩余时间；
 * - 智能重编码：源区间与导出参数未变的段直接复制码流；
 * - 审片意见：带时间点、镜头与状态的评论，可汇总成待办。
 */

import type { RemakeTimelineItem } from '../../contract/remake.ts'

// ── 分段计划 ────────────────────────────────────────────────

export interface SegmentPlanEntry {
  /** 在时间轴上的起点（秒）。 */
  readonly startSec: number
  readonly durationSec: number
  /** 源素材文件；空表示无媒体（纯字幕段）。 */
  readonly file: string
  /** 源入点（秒）。 */
  readonly sourceStartSec: number
  /** 是否可以直通复制（源未变且参数一致）。 */
  readonly passthrough: boolean
  /** 条目 id，便于回查。 */
  readonly itemId: string
}

/**
 * 生成分段计划：按条目顺序，相邻且同源连续的条目合并为一段。
 *
 * @param items - 时间轴条目。
 * @param unchangedFiles - 源文件指纹未变的文件集合；其中的视频段可直通。
 */
export function planSegments(items: readonly RemakeTimelineItem[], unchangedFiles: ReadonlySet<string> = new Set()): SegmentPlanEntry[] {
  const media = items.filter(item => item.file !== '').sort((left, right) => left.startSec - right.startSec)
  const plan: SegmentPlanEntry[] = []
  for (const item of media) {
    const sourceStart = item.sourceStartSec ?? 0
    const previous = plan[plan.length - 1]
    const contiguous = previous !== undefined
      && previous.file === item.file
      && Math.abs(previous.startSec + previous.durationSec - item.startSec) < 1e-3
      && Math.abs(previous.sourceStartSec + previous.durationSec - sourceStart) < 1e-3
    const passthrough = item.kind === 'video' && unchangedFiles.has(item.file)
    if (contiguous && previous.passthrough === passthrough) {
      plan[plan.length - 1] = { ...previous, durationSec: previous.durationSec + item.durationSec }
    } else {
      plan.push({
        startSec: item.startSec,
        durationSec: item.durationSec,
        file: item.file,
        sourceStartSec: sourceStart,
        passthrough,
        itemId: item.id,
      })
    }
  }
  return plan
}

/** 计划摘要：总段数、可直通段数、可直通时长占比。 */
export function summarizePlan(plan: readonly SegmentPlanEntry[]): { segments: number; passthrough: number; passthroughRatio: number } {
  const total = plan.reduce((sum, entry) => sum + entry.durationSec, 0) || 1
  const passthroughSec = plan.filter(entry => entry.passthrough).reduce((sum, entry) => sum + entry.durationSec, 0)
  return {
    segments: plan.length,
    passthrough: plan.filter(entry => entry.passthrough).length,
    passthroughRatio: Math.round((passthroughSec / total) * 1000) / 1000,
  }
}

// ── 进度估算 ────────────────────────────────────────────────

export interface ProgressEstimate {
  readonly done: number
  readonly total: number
  readonly percent: number
  /** 剩余秒数；刚开始（耗时过短）时为 null。 */
  readonly etaSec: number | null
  /** 编码速度（帧/秒）；不可估计时为 null。 */
  readonly fps: number | null
}

/**
 * 由已完成帧数与耗时估算进度。
 * @param done - 已完成帧数。
 * @param total - 总帧数。
 * @param elapsedSec - 已用秒数。
 * @param minSampleSec - 样本太短时不给 ETA，避免剧烈跳动。
 */
export function estimateProgress(done: number, total: number, elapsedSec: number, minSampleSec = 1): ProgressEstimate {
  const safeTotal = Math.max(1, Math.round(total) || 1)
  const safeDone = Math.min(safeTotal, Math.max(0, Math.round(done) || 0))
  const percent = Math.round((safeDone / safeTotal) * 100)
  const elapsed = Number.isFinite(elapsedSec) ? Math.max(0, elapsedSec) : 0
  if (safeDone <= 0 || elapsed < minSampleSec) return { done: safeDone, total: safeTotal, percent, etaSec: null, fps: null }
  const fps = safeDone / elapsed
  const remaining = (safeTotal - safeDone) / fps
  return { done: safeDone, total: safeTotal, percent, etaSec: Math.round(remaining), fps: Math.round(fps * 10) / 10 }
}

/** 进度格式：`42% · 剩余 12 秒 · 30.5 帧/秒`。 */
export function formatProgress(estimate: ProgressEstimate): string {
  const parts = [`${estimate.percent}%`]
  if (estimate.etaSec !== null) parts.push(`剩余 ${estimate.etaSec} 秒`)
  if (estimate.fps !== null) parts.push(`${estimate.fps} 帧/秒`)
  return parts.join(' · ')
}

// ── 审片意见 ────────────────────────────────────────────────

export type ReviewStatus = 'open' | 'resolved' | 'wontfix'

export interface ReviewComment {
  readonly id: string
  /** 时间点（秒）。 */
  readonly timeSec: number
  /** 关联镜头编号（可选）。 */
  readonly shotIndex?: number
  readonly text: string
  readonly status: ReviewStatus
  readonly createdAt: string
}

export interface ReviewDraft {
  readonly timeSec: number
  readonly shotIndex?: number
  readonly text: string
}

const cleanText = (value: string): string => value.trim().slice(0, 2000)

/**
 * 新增一条审片意见；空文本拒绝。
 * @throws 文本为空时。
 */
export function addComment(comments: readonly ReviewComment[], draft: ReviewDraft, now = new Date().toISOString()): ReviewComment[] {
  const text = cleanText(draft.text)
  if (!text) throw new Error('审片意见不能为空')
  // id 由序列号 + 已用集合保证唯一，不依赖时钟：同一 now 下结果可复现。
  const taken = new Set(comments.map(comment => comment.id))
  let sequence = comments.length + 1
  while (taken.has(`rc-${sequence}`)) sequence += 1
  const next: ReviewComment = {
    id: `rc-${sequence}`,
    timeSec: Math.max(0, draft.timeSec),
    ...(draft.shotIndex === undefined ? {} : { shotIndex: draft.shotIndex }),
    text,
    status: 'open',
    createdAt: now,
  }
  return [...comments, next]
}

/** 修改一条意见的状态。 */
export function setCommentStatus(comments: readonly ReviewComment[], id: string, status: ReviewStatus): ReviewComment[] {
  return comments.map(comment => (comment.id === id ? { ...comment, status } : comment))
}

/** 汇总：按时间排序，统计各状态数量。 */
export function summarizeComments(comments: readonly ReviewComment[]): {
  items: ReviewComment[]
  counts: Record<ReviewStatus, number>
} {
  const counts: Record<ReviewStatus, number> = { open: 0, resolved: 0, wontfix: 0 }
  for (const comment of comments) counts[comment.status] += 1
  return { items: [...comments].sort((left, right) => left.timeSec - right.timeSec), counts }
}
