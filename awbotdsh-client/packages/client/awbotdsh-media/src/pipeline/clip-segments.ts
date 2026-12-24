/**
 * clip_segments 标准文档（熔炼自 douyin-video-skill 的混剪层）。
 *
 * 混剪层的输出只做一件事：把长素材切成带分数与说明的短片段，
 * 交给脚本层写口播、渲染层切镜。这里定义文档形状与纯校验/归一化，
 * 选片本身复用 `quality-guard` 与 `highlight-clip` 已有的评分流程。
 */

/** 一个高光片段。 */
export interface ClipSegment {
  readonly clipId: number
  readonly start: number
  readonly end: number
  readonly durationSec: number
  readonly score: number
  readonly description: string
}

/** 混剪层的标准产物。 */
export interface ClipSegmentsDocument {
  readonly sourceVideo: string
  readonly totalDurationSec: number
  readonly method: string
  readonly clips: readonly ClipSegment[]
}

/** 原始候选：来自评分或兜底。 */
export interface RawClip {
  readonly start: number
  readonly end: number
  readonly score: number
  readonly description?: string
}

/**
 * 归一化候选片段：排序、去重叠、过滤过短/非法的段、重新编号。
 * @param clips - 原始候选。
 * @param options - 最短时长（默认 2s）与最多保留条数。
 * @returns 按时间排序的片段。
 */
export function normalizeClips(clips: readonly RawClip[], options: { minSec?: number; maxClips?: number } = {}): ClipSegment[] {
  const minSec = options.minSec ?? 2
  const maxClips = options.maxClips ?? 50
  const valid = clips
    .filter(clip => Number.isFinite(clip.start) && Number.isFinite(clip.end) && clip.end - clip.start >= minSec && clip.start >= 0)
    .sort((left, right) => left.start - right.start)
  const kept: RawClip[] = []
  for (const clip of valid) {
    const last = kept.at(-1)
    // 与上一段重叠：保留分数更高者，并吸收较长的区间。
    if (last !== undefined && clip.start < last.end) {
      const start = Math.min(last.start, clip.start)
      const end = Math.max(last.end, clip.end)
      const better = clip.score > last.score ? clip : last
      kept[kept.length - 1] = { ...better, start, end }
      continue
    }
    kept.push(clip)
  }
  return kept
    .sort((left, right) => right.score - left.score)
    .slice(0, maxClips)
    .sort((left, right) => left.start - right.start)
    .map((clip, index) => ({
      clipId: index,
      start: round3(clip.start),
      end: round3(clip.end),
      durationSec: round3(clip.end - clip.start),
      score: Math.round(clip.score * 100) / 100,
      description: clip.description?.trim() ?? '',
    }))
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * 组装标准文档。
 * @param sourceVideo - 原素材相对路径。
 * @param totalDurationSec - 原素材总时长。
 * @param clips - 已归一化的片段。
 * @param method - 选片方法（autoclip / scoring / fallback）。
 */
export function buildClipDocument(
  sourceVideo: string,
  totalDurationSec: number,
  clips: readonly ClipSegment[],
  method: string,
): ClipSegmentsDocument {
  return { sourceVideo, totalDurationSec: round3(totalDurationSec), method, clips }
}

/**
 * 校验文档：区间在素材内、时长一致、编号连续、分数在 0–1。
 * @param doc - 待校验文档。
 * @returns 问题列表（空表示通过）。
 */
export function validateClipDocument(doc: ClipSegmentsDocument): string[] {
  const problems: string[] = []
  if (!doc.sourceVideo.trim()) problems.push('缺少 sourceVideo')
  if (!(doc.totalDurationSec > 0)) problems.push('totalDurationSec 必须为正')
  doc.clips.forEach((clip, index) => {
    const where = `片段 ${index + 1}`
    if (clip.clipId !== index) problems.push(`${where}：clipId 应为 ${index}`)
    if (!(clip.end > clip.start)) problems.push(`${where}：end 必须晚于 start`)
    if (clip.end > doc.totalDurationSec + 1e-6) problems.push(`${where}：超出素材时长`)
    if (Math.abs(clip.durationSec - (clip.end - clip.start)) > 0.01) problems.push(`${where}：durationSec 与区间不一致`)
    if (clip.score < 0 || clip.score > 1) problems.push(`${where}：score 应在 0–1`)
  })
  return problems
}

/** 总时长：所有片段之和（成片上限参考）。 */
export function totalClipSeconds(clips: readonly ClipSegment[]): number {
  return round3(clips.reduce((sum, clip) => sum + clip.durationSec, 0))
}

/**
 * 按目标时长挑选：先高分后低分，直到凑满目标时长（最后一刀可截断）。
 * @param clips - 归一化后的片段。
 * @param targetSec - 目标成片时长。
 */
export function pickForDuration(clips: readonly ClipSegment[], targetSec: number): ClipSegment[] {
  const byScore = [...clips].sort((left, right) => right.score - left.score)
  const picked: ClipSegment[] = []
  let total = 0
  for (const clip of byScore) {
    if (total >= targetSec) break
    const room = targetSec - total
    if (clip.durationSec <= room) { picked.push(clip); total += clip.durationSec; continue }
    if (room >= 2) picked.push({ ...clip, end: round3(clip.start + room), durationSec: round3(room) })
    total += room
  }
  return picked.sort((left, right) => left.start - right.start)
}
