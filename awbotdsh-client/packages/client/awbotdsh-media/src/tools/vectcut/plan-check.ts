import type { AutomationInput } from './automation-types.js'

/** 模型原始分镜里每段的字段；全部 unknown，由归一化逐个校验。 */
export interface RawSegment {
  narration?: unknown
  caption?: unknown
  durationSec?: unknown
  durationMs?: unknown
  visualHint?: unknown
  sourceStartSec?: unknown
  speed?: unknown
  volume?: unknown
  transition?: unknown
  keyframes?: unknown
  emphasis?: unknown
}

/** 模型原始方案：只有 title/segments 参与后续流程。 */
export interface RawPlan {
  title?: unknown
  segments?: unknown
}

/** 与提示词契约保持一致的边界：分段数量、单段时长与字幕长度。 */
export const MAX_SEGMENTS = 60
export const MIN_SEGMENT_MS = 300
export const PROMPT_MIN_SEGMENTS = 4
export const PROMPT_MAX_SEGMENTS = 20
export const PROMPT_MIN_SEGMENT_SEC = 1
export const PROMPT_MAX_SEGMENT_SEC = 12
export const MAX_CAPTION_CHARS = 20
/** 总时长与目标时长允许的最大偏差，超过才算问题。 */
export const TOTAL_DURATION_TOLERANCE = 0.35
/** 分镜自动修复最多追加的模型轮次。 */
export const MAX_REPAIR_ROUNDS = 1

/** 标量转文本并去首尾空白；对象/数组没有文本形式，返回空串。 */
export function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value))
}

/** 从原始方案里取出合法的段对象（与归一化使用同一过滤条件）。 */
export function rawSegmentsOf(raw: RawPlan): RawSegment[] {
  const items = Array.isArray(raw.segments) ? raw.segments : []
  return items
    .filter((item): item is RawSegment => item !== null && typeof item === 'object' && !Array.isArray(item))
    .slice(0, MAX_SEGMENTS)
}

/** 单段的规范化字段：文案截断、时长钳制到可排进时间线的范围。 */
export interface NormalizedSegmentFields {
  narration: string
  caption: string
  durationMs: number
  sourceStartMs: number
  speed: number
  volume: number
  transition?: { type: 'dissolve' | 'fade' | 'wipe' | 'slide'; durationMs: number }
  keyframes?: Array<{ atMs: number; scale?: number; x?: number; y?: number; opacity?: number }>
  emphasis?: number[]
}

const TRANSITION_TYPES = ['dissolve', 'fade', 'wipe', 'slide'] as const

/** 秒数（可为 "3s"/"0:03" 或数字）转毫秒；非法返回 null。 */
function secondsToMs(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) : null
  if (typeof value !== 'string') return null
  const raw = value.trim().replace(/s$/i, '')
  if (raw === '') return null
  const parts = raw.split(':')
  const nums = parts.map(Number)
  if (nums.some(item => !Number.isFinite(item) || item < 0)) return null
  const [a = 0, b = 0, c = 0] = nums
  const seconds = nums.length === 3 ? a * 3600 + b * 60 + c : nums.length === 2 ? a * 60 + b : a
  return Math.round(seconds * 1000)
}

function cleanTransition(value: unknown): NormalizedSegmentFields['transition'] {
  if (value === null || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const type = TRANSITION_TYPES.find(item => item === record.type)
  const durationMs = secondsToMs(record.durationSec) ?? Number(record.durationMs)
  return {
    type: type ?? 'dissolve',
    durationMs: clamp(Number.isFinite(durationMs) ? durationMs : 500, 100, 5000),
  }
}

function cleanKeyframes(value: unknown, durationMs: number): NormalizedSegmentFields['keyframes'] {
  if (!Array.isArray(value)) return undefined
  const byTime = new Map<number, NonNullable<NormalizedSegmentFields['keyframes']>[number]>()
  for (const frame of value) {
    if (frame === null || typeof frame !== 'object') continue
    const record = frame as Record<string, unknown>
    const atMs = Math.round(Number(record.atMs))
    if (!Number.isFinite(atMs) || atMs < 0 || atMs > durationMs) continue
    byTime.set(atMs, {
      atMs,
      ...(Number.isFinite(Number(record.scale)) ? { scale: clamp(Number(record.scale), 0.01, 10) } : {}),
      ...(Number.isFinite(Number(record.x)) ? { x: clamp(Number(record.x), -2, 2) } : {}),
      ...(Number.isFinite(Number(record.y)) ? { y: clamp(Number(record.y), -2, 2) } : {}),
      ...(Number.isFinite(Number(record.opacity)) ? { opacity: clamp(Number(record.opacity), 0, 1) } : {}),
    })
  }
  const sorted = [...byTime.values()].sort((left, right) => left.atMs - right.atMs)
  return sorted.length >= 2 ? sorted : undefined
}

function cleanEmphasis(value: unknown, captionLength: number): number[] | undefined {
  if (!Array.isArray(value)) return undefined
  const positions = [...new Set(value.map(Number).filter(item => Number.isInteger(item) && item >= 0 && item < captionLength))]
  return positions.length === 0 ? undefined : positions.sort((left, right) => left - right)
}

export function normalizeSegmentFields(segment: RawSegment): NormalizedSegmentFields {
  const rawSeconds = Number(segment.durationSec)
  const rawMillis = Number(segment.durationMs)
  const durationMs = Number.isFinite(rawMillis) && rawMillis > 0
    ? Math.round(rawMillis)
    : Number.isFinite(rawSeconds) && rawSeconds > 0 ? Math.round(rawSeconds * 1000) : 3000
  const clampedDuration = clamp(durationMs, MIN_SEGMENT_MS, 60_000)
  const caption = text(segment.caption).slice(0, 200)
  return {
    narration: text(segment.narration).slice(0, 2000),
    caption,
    durationMs: clampedDuration,
    sourceStartMs: secondsToMs(segment.sourceStartSec) ?? 0,
    speed: clamp(Number(segment.speed) || 1, 0.1, 10),
    volume: clamp(Number.isFinite(Number(segment.volume)) ? Number(segment.volume) : 1, 0, 2),
    ...(() => {
      const transition = cleanTransition(segment.transition)
      return transition === undefined ? {} : { transition }
    })(),
    ...(() => {
      const keyframes = cleanKeyframes(segment.keyframes, clampedDuration)
      return keyframes === undefined ? {} : { keyframes }
    })(),
    ...(() => {
      const emphasis = cleanEmphasis(segment.emphasis, caption.length)
      return emphasis === undefined ? {} : { emphasis }
    })(),
  }
}

/**
 * 按提示词契约检查模型原始分镜，返回可直接回给模型的中文问题清单。
 * 空数组表示分镜可以进入归一化；每条问题都指明段号或整体原因，便于模型定向修复。
 * @param raw - 模型返回的原始 JSON。
 * @param input - 本次自动化入参（目标时长用于总时长偏差检查）。
 * @param assetDurationsMs - 可选：按段号（下标）对应的素材时长；提供时检查截取区间越界。
 */
export function checkRawPlan(raw: RawPlan, input: AutomationInput, assetDurationsMs: readonly number[] = []): string[] {
  const segments = rawSegmentsOf(raw)
  const issues: string[] = []
  if (segments.length === 0) {
    return ['没有返回 segments 数组（至少 4 段）。']
  }
  if (segments.length < PROMPT_MIN_SEGMENTS) issues.push(`只有 ${segments.length} 段，至少需要 ${PROMPT_MIN_SEGMENTS} 段。`)
  if (segments.length > PROMPT_MAX_SEGMENTS) issues.push(`有 ${segments.length} 段，最多 ${PROMPT_MAX_SEGMENTS} 段。`)
  let totalMs = 0
  const seenCaptions = new Set<string>()
  const seenRanges = new Map<string, number>()
  segments.forEach((segment, index) => {
    const label = `第 ${index + 1} 段`
    const seconds = Number(segment.durationSec)
    if (!Number.isFinite(seconds) || seconds < PROMPT_MIN_SEGMENT_SEC || seconds > PROMPT_MAX_SEGMENT_SEC) {
      issues.push(`${label}的 durationSec「${text(segment.durationSec) || '空'}」不在 ${PROMPT_MIN_SEGMENT_SEC}-${PROMPT_MAX_SEGMENT_SEC} 秒之间。`)
    }
    totalMs += Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 3000
    // 素材越界：只有调用方给了该段素材时长才检查。
    const assetMs = assetDurationsMs[index]
    if (Number.isFinite(seconds) && seconds > 0 && assetMs !== undefined && assetMs > 0) {
      const startMs = secondsToMs(segment.sourceStartSec) ?? 0
      if (startMs + seconds * 1000 > assetMs + 50) {
        issues.push(`${label}需要素材 ${(startMs / 1000 + seconds).toFixed(1)} 秒，但素材只有 ${(assetMs / 1000).toFixed(1)} 秒。`)
      }
      const rangeKey = `${Math.round(startMs)}-${Math.round(seconds * 1000)}`
      const count = seenRanges.get(rangeKey) ?? 0
      if (count === 1) issues.push(`${label}与前面的段引用了同一段素材区间。`)
      seenRanges.set(rangeKey, count + 1)
    }
    const caption = text(segment.caption)
    if (caption.length > MAX_CAPTION_CHARS) issues.push(`${label}的字幕超过 ${MAX_CAPTION_CHARS} 字（${caption.length} 字）。`)
    const key = caption.replace(/\s+/g, '')
    if (key !== '') {
      if (seenCaptions.has(key)) issues.push(`${label}的字幕与前面的段重复：「${caption}」。`)
      seenCaptions.add(key)
    }
    if (text(segment.narration) === '' && caption === '') issues.push(`${label}的 narration 与 caption 都是空的。`)
    const wordRate = caption.length / Math.max(seconds, 0.1)
    if (Number.isFinite(seconds) && caption.length > 0 && wordRate > 8) {
      issues.push(`${label}的字幕对 ${seconds.toFixed(1)} 秒来说太密（约 ${wordRate.toFixed(1)} 字/秒）。`)
    }
    if (Array.isArray(segment.keyframes) && segment.keyframes.length > 0) {
      const frames = segment.keyframes
        .map(frame => (frame !== null && typeof frame === 'object' ? Number((frame as Record<string, unknown>).atMs) : Number.NaN))
        .filter(item => Number.isFinite(item))
      if (frames.some(item => item < 0 || item > seconds * 1000)) issues.push(`${label}有关键帧时间落在片段之外。`)
      if (frames.some((item, position) => position > 0 && item < (frames[position - 1] ?? item))) issues.push(`${label}的关键帧时间没有按升序排列。`)
    }
  })
  const target = input.targetDurationSec * 1000
  if (target > 0 && totalMs > 0 && Math.abs(totalMs - target) > target * TOTAL_DURATION_TOLERANCE) {
    issues.push(`分镜总时长约 ${(totalMs / 1000).toFixed(1)} 秒，与目标 ${input.targetDurationSec} 秒偏差过大。`)
  }
  return issues
}
