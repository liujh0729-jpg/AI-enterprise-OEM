/**
 * 成片质量护栏：切片参数、时间区间整理与成片风险评分。
 *
 * - durationProfile / snapToCues / mergeOverlaps / selectByScore / alignScores 移植自
 *   AutoClip（MIT）的 backend/pipeline/quality.py。
 * - slideshowRisk / checkPacing 参考 OpenMontage（AGPLv3）的 slideshow_risk.py 与
 *   verify_scene_pacing.py 的规格，独立实现，未拷贝其代码。
 */

/** 一个带时间与评分的切片。 */
export interface ScoredClip {
  readonly start: number
  readonly end: number
  readonly score?: number
  readonly [key: string]: unknown
}

/** 一条字幕 cue 的时间范围。 */
export interface Cue {
  readonly start: number
  readonly end: number
}

/** 按时长档位给出的切片参数。 */
export interface DurationProfile {
  readonly minClipSec: number
  readonly maxClipSec: number
  readonly targetClips: number
  readonly promptHint: string
}

/** 风险维度分数（0-5，越低越好）。 */
export interface SlideshowRisk {
  readonly dimensions: Readonly<Record<string, number>>
  readonly score: number
  readonly verdict: 'strong' | 'acceptable' | 'revise' | 'fail'
}

/**
 * 按视频总时长选一组切片参数。
 * @param totalSec - 视频总时长（秒）。
 * @returns 时长上下限、目标切片数与给提示词用的中文一句。
 */
export function durationProfile(totalSec: number): DurationProfile {
  const total = Number.isFinite(totalSec) ? Math.max(0, totalSec) : 0
  if (total < 60) return { minClipSec: 3, maxClipSec: 15, targetClips: 3, promptHint: `素材约 ${Math.round(total)} 秒：切片 3-15 秒，产出 2-3 条。` }
  if (total < 600) return { minClipSec: 10, maxClipSec: 45, targetClips: 5, promptHint: `素材约 ${Math.round(total / 60)} 分钟：切片 10-45 秒，产出 3-6 条。` }
  if (total < 3600) return { minClipSec: 20, maxClipSec: 90, targetClips: 8, promptHint: `素材约 ${Math.round(total / 60)} 分钟：切片 20-90 秒，产出 6-10 条。` }
  return { minClipSec: 30, maxClipSec: 180, targetClips: 12, promptHint: '长素材：切片 30-180 秒，产出 8-12 条，优先完整论点。' }
}

/** 秒数转 SRT 时间码。 */
export function toSrtTime(sec: number): string {
  const totalMs = Math.round(Math.max(0, sec) * 1000)
  const pad = (value: number, size = 2): string => String(Math.floor(value)).padStart(size, '0')
  return `${pad(totalMs / 3600_000)}:${pad((totalMs % 3600_000) / 60_000)}:${pad((totalMs % 60_000) / 1000)},${pad(totalMs % 1000, 3)}`
}

/** SRT 时间码转秒。 */
export function toSeconds(stamp: string): number {
  const match = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(stamp.trim())
  if (!match) throw new Error(`无效时间码：${stamp}`)
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000
}

/**
 * 把区间起止对齐到最近的 cue 边界，并夹在时长范围内。
 * @param interval - 原始区间。
 * @param cues - 字幕 cue 列表（无序也可）。
 * @param limits - 最短 / 最长时长。
 * @returns 对齐后的区间；对齐后越界或过短时返回 null。
 */
export function snapToCues(
  interval: { start: number; end: number },
  cues: readonly Cue[],
  { minSec, maxSec }: { minSec: number; maxSec: number },
): { start: number; end: number } | null {
  if (cues.length === 0) return null
  const firstCueStart = cues[0]?.start ?? 0
  const nearest = (value: number): number => cues.reduce((best, cue) => {
    const candidates = [cue.start, cue.end]
    return candidates.reduce((inner, point) => (Math.abs(point - value) < Math.abs(inner - value) ? point : inner), best)
  }, firstCueStart)
  const start = nearest(interval.start)
  let end = nearest(interval.end)
  if (end <= start) return null
  if (end - start > maxSec) end = start + maxSec
  if (end - start < minSec) return null
  return { start, end }
}

/**
 * 合并重叠或相接的区间，保留最高分。
 * @param clips - 切片列表。
 * @param gapSec - 小于等于该间隔视为相接，默认 0。
 */
export function mergeOverlaps(clips: readonly ScoredClip[], gapSec = 0): ScoredClip[] {
  const sorted = [...clips].sort((a, b) => a.start - b.start)
  const out: ScoredClip[] = []
  for (const clip of sorted) {
    const last = out[out.length - 1]
    if (last !== undefined && clip.start <= last.end + gapSec) {
      const keep = (clip.score ?? 0) > (last.score ?? 0) ? clip : last
      out[out.length - 1] = { ...keep, start: last.start, end: Math.max(last.end, clip.end) }
      continue
    }
    out.push(clip)
  }
  return out
}

/**
 * 按评分筛选：阈值以上全留，不足 minKeep 按分补齐，超过 maxClips 截断。
 * @param clips - 切片列表。
 * @param options - 阈值、最少保留数与最多保留数。
 */
export function selectByScore(
  clips: readonly ScoredClip[],
  { threshold, minKeep = 1, maxClips = 10 }: { threshold: number; minKeep?: number; maxClips?: number },
): ScoredClip[] {
  const ranked = [...clips].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
  const above = ranked.filter(clip => (clip.score ?? 0) >= threshold)
  const keep = above.length >= minKeep ? above : ranked.slice(0, Math.min(minKeep, ranked.length))
  return keep.slice(0, Math.max(0, maxClips))
}

/**
 * 评分数量与大纲不一致时按大纲对齐：多出的丢弃，缺少的补空评分。
 * @param scores - 模型返回的评分（按顺序）。
 * @param outline - 大纲条目数或条目数组。
 */
export function alignScores(scores: readonly number[], outline: number | readonly unknown[]): (number | null)[] {
  const count = typeof outline === 'number' ? outline : outline.length
  return Array.from({ length: Math.max(0, count) }, (_, index) => {
    const score = scores[index]
    return typeof score === 'number' && Number.isFinite(score) ? score : null
  })
}

/** 风险维度名称与权重说明。 */
const RISK_DIMENSIONS = ['repetition', 'decorativeVisuals', 'weakMotion', 'weakShotIntent', 'typographyOverreliance', 'unsupportedCinematicClaims'] as const

/** 场景的最小结构。 */
export interface RiskScene {
  readonly layout?: string
  readonly background?: string
  readonly motion?: string
  readonly shots?: number
  readonly textOnly?: boolean
  readonly cinematic?: boolean
  readonly hasStructure?: boolean
}

/**
 * 评价一个分镜方案是否像 PPT。
 * @param scenes - 场景列表。
 * @param editDecisions - 可选的剪辑决策（`shotIntent` 表示镜头意图说明）。
 * @returns 六维分数（0-5，越低越好）、总分与判定。
 */
export function slideshowRisk(scenes: readonly RiskScene[], editDecisions?: { shotIntent?: string }): SlideshowRisk {
  const count = scenes.length
  if (count === 0) {
    return { dimensions: Object.fromEntries(RISK_DIMENSIONS.map(name => [name, 5])), score: 5, verdict: 'fail' }
  }
  const ratio = (test: (scene: RiskScene) => boolean): number => scenes.filter(test).length / count
  const distinct = (pick: (scene: RiskScene) => string | undefined): number => new Set(scenes.map(pick).filter(Boolean)).size
  const dimensions: Record<string, number> = {
    repetition: clamp5((1 - Math.min(1, distinct(scene => scene.layout) / Math.max(1, Math.min(count, 4)))) * 5),
    decorativeVisuals: clamp5(ratio(scene => scene.textOnly === true) * 5),
    weakMotion: clamp5(ratio(scene => !scene.motion || scene.motion === 'none') * 5),
    weakShotIntent: clamp5((editDecisions?.shotIntent ? 0 : 3) + ratio(scene => !scene.shots) * 2),
    typographyOverreliance: clamp5(ratio(scene => scene.textOnly === true) * 5),
    unsupportedCinematicClaims: clamp5(ratio(scene => scene.cinematic === true && scene.hasStructure !== true) * 5),
  }
  const score = RISK_DIMENSIONS.reduce((sum, name) => sum + (dimensions[name] ?? 0), 0) / RISK_DIMENSIONS.length
  const verdict: SlideshowRisk['verdict'] = score < 2 ? 'strong' : score < 3 ? 'acceptable' : score < 4 ? 'revise' : 'fail'
  return { dimensions, score: Math.round(score * 100) / 100, verdict }
}

function clamp5(value: number): number {
  return Math.min(5, Math.max(0, Math.round(value * 100) / 100))
}

/** 一个带时间的步骤（终端命令、界面动作等）。 */
export interface TimedStep {
  readonly at: number
}

/**
 * 校验旁白 cue 是否都有容差内的步骤。
 * @param steps - 步骤。
 * @param options - 场景起止、旁白 cue 时间点与容差秒数。
 * @returns 没匹配上的 cue；全部匹配时为空数组。不抛异常。
 */
export function checkPacing(
  steps: readonly TimedStep[],
  { sceneStart, sceneEnd, narrationCues, tolerance }: { sceneStart: number; sceneEnd: number; narrationCues: readonly number[]; tolerance: number },
): number[] {
  const inScene = steps.filter(step => step.at >= sceneStart && step.at <= sceneEnd).map(step => step.at)
  return narrationCues.filter(cue => !inScene.some(at => Math.abs(at - cue) <= tolerance))
}
