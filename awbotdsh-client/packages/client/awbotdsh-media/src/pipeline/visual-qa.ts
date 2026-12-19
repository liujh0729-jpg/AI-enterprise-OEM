/**
 * 画面质量检测：黑帧/冻帧/静止段/亮度与对比度，以及讲者画面检测。
 *
 * 规格参考 OpenMontage（AGPLv3）tools/analysis/visual_qa.py 与 autoclip（MIT）
 * studio/framing_parts/detection.py 的能力划分，独立实现。
 */

/** 单帧统计（0-255 灰度）。 */
export interface FrameStats {
  readonly luma: number
  readonly stddev: number
}

/** 检测结果。 */
export interface VisualIssue {
  readonly kind: 'black' | 'frozen' | 'static' | 'too-bright' | 'too-dark' | 'low-contrast'
  readonly startSec: number
  readonly endSec: number
  readonly detail: string
}

const BLACK_LUMA = 16
const BRIGHT_LUMA = 235
const DARK_LUMA = 24
const LOW_CONTRAST = 8
const STATIC_PIXEL_DELTA = 0.5

/**
 * 从逐帧统计中找出问题段。
 * @param frames - 逐帧统计，按时间顺序。
 * @param fps - 帧率，用于把帧号换算成秒。
 * @param options - 最短持续秒数（默认 0.5）。
 * @returns 问题列表；同一类问题连续帧合并成一段。
 */
export function detectVisualIssues(frames: readonly FrameStats[], fps: number, options: { minSec?: number } = {}): VisualIssue[] {
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 30
  const minFrames = Math.max(1, Math.round((options.minSec ?? 0.5) * rate))
  const issues: VisualIssue[] = []
  const kindsOf = (frame: FrameStats): VisualIssue['kind'][] => {
    const kinds: VisualIssue['kind'][] = []
    if (frame.luma <= BLACK_LUMA) kinds.push('black')
    if (frame.luma >= BRIGHT_LUMA) kinds.push('too-bright')
    else if (frame.luma <= DARK_LUMA) kinds.push('too-dark')
    if (frame.stddev <= LOW_CONTRAST && frame.luma > BLACK_LUMA) kinds.push('low-contrast')
    return kinds
  }
  const open = new Map<VisualIssue['kind'], number>()
  const close = (kind: VisualIssue['kind'], endIndex: number): void => {
    const start = open.get(kind)
    if (start === undefined) return
    open.delete(kind)
    if (endIndex - start < minFrames) return
    issues.push({ kind, startSec: round(start / rate), endSec: round(endIndex / rate), detail: detailOf(kind) })
  }
  frames.forEach((frame, index) => {
    const kinds = new Set(kindsOf(frame))
    if (index > 0 && Math.abs((frames[index - 1]?.luma ?? 0) - frame.luma) < STATIC_PIXEL_DELTA && Math.abs((frames[index - 1]?.stddev ?? 0) - frame.stddev) < STATIC_PIXEL_DELTA) kinds.add('static')
    for (const kind of open.keys()) if (!kinds.has(kind)) close(kind, index)
    for (const kind of kinds) if (!open.has(kind)) open.set(kind, index)
  })
  for (const kind of open.keys()) close(kind, frames.length)
  return issues.sort((a, b) => a.startSec - b.startSec)
}

function detailOf(kind: VisualIssue['kind']): string {
  switch (kind) {
    case 'black': return '黑帧段：检查素材缺失或转场过长'
    case 'too-dark': return '过暗：考虑提亮或加曝光'
    case 'too-bright': return '过曝：考虑压高光'
    case 'low-contrast': return '低对比：画面发灰'
    case 'static': return '静止画面：可能是卡帧或未动镜头'
    default: return '冻帧'
  }
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * 判断画面里是否有讲者（人脸占据足够比例）。
 * @param faces - 每帧检测到的人脸框面积占比（0-1）。
 * @param minRatio - 单帧视为「有人脸」的最小占比，默认 0.02。
 * @param minShare - 有人脸帧占比达到该值才判定为讲者画面，默认 0.5。
 */
export function isTalkingHead(faces: readonly number[], minRatio = 0.02, minShare = 0.5): boolean {
  if (faces.length === 0) return false
  const hits = faces.filter(area => area >= minRatio).length
  return hits / faces.length >= minShare
}
