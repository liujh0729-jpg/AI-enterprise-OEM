/**
 * 视频复刻的参考解析（纯函数部分）：镜头边界合并、节奏标签、台词归镜。
 *
 * 真实视频的切分、抽帧与转写发生在适配器（ffmpeg / ASR）；这里只处理已得到
 * 的原始数据，便于单元测试：坏数据被修正而不是抛异常。
 */

import type { RemakeShot, RemakeSpeechLine } from '../../contract/remake.ts'

export interface RawSceneCut {
  /** 切点时间（秒）。 */
  readonly timeSec: number
}

const round = (value: number, digits = 3): number => {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

/**
 * 把切点转换成镜头区间。
 *
 * 切点去重排序，并丢弃与上一个切点距离小于 `minShotSec` 的（场景检测在闪白、
 * 快速剪辑时会连发）。首镜从 0 开始，末镜到 `durationSec`。
 * @param cuts - ffmpeg 场景检测得到的切点。
 * @param durationSec - 原片时长。
 * @param minShotSec - 最短镜头时长，默认 0.6 秒。
 */
export function shotsFromCuts(
  cuts: readonly RawSceneCut[],
  durationSec: number,
  minShotSec = 0.6,
): Array<{ startSec: number; endSec: number }> {
  const total = Math.max(0.1, durationSec)
  const times = [...new Set(cuts.map(cut => round(cut.timeSec)))]
    .filter(time => time > 0.05 && time < total - 0.05)
    .sort((a, b) => a - b)
  const kept: number[] = []
  for (const time of times) {
    const previous = kept[kept.length - 1] ?? 0
    if (time - previous >= minShotSec) kept.push(time)
  }
  const bounds: number[] = [0, ...kept, total]
  return bounds.slice(0, -1).map((start, index) => ({ startSec: start, endSec: bounds[index + 1] ?? total }))
}

/** 节奏标签：按镜头时长与中位数比较。 */
export function paceLabels(shots: ReadonlyArray<{ startSec: number; endSec: number }>): Array<'fast' | 'mid' | 'slow'> {
  const durations = shots.map(shot => shot.endSec - shot.startSec).sort((a, b) => a - b)
  // 取较低中位数：偶数个镜头时偏向较短的一侧，避免把正常长度误标为 slow。
  const median = durations[Math.floor((durations.length - 1) / 2)] ?? 2
  return shots.map((shot) => {
    const duration = shot.endSec - shot.startSec
    if (duration < median * 0.75) return 'fast'
    if (duration > median * 1.5) return 'slow'
    return 'mid'
  })
}

/** 把带时间戳的台词分配到镜头：按台词中点所在镜头。 */
export function speechByShot(speech: readonly RemakeSpeechLine[], shots: ReadonlyArray<{ startSec: number; endSec: number }>): string[] {
  const captions = shots.map(() => [] as string[])
  for (const line of speech) {
    const middle = (line.startSec + line.endSec) / 2
    let index = shots.findIndex(shot => middle >= shot.startSec && middle < shot.endSec)
    if (index < 0) index = shots.length - 1
    const bucket = captions[index]
    if (bucket && line.text.trim()) bucket.push(line.text.trim())
  }
  return captions.map(parts => parts.join(' '))
}

/** 组装镜头记录；`motion` 与 `visual` 由调用方补齐。 */
export function assembleShots(
  bounds: ReadonlyArray<{ startSec: number; endSec: number }>,
  captions: readonly string[],
  motion: readonly number[],
  visual: readonly string[],
  boundary: RemakeShot['boundary'],
): RemakeShot[] {
  return bounds.map((bound, index) => ({
    index: index + 1,
    startSec: round(bound.startSec),
    endSec: round(bound.endSec),
    boundary,
    motion: Math.min(1, Math.max(0, motion[index] ?? 0)),
    visual: visual[index] ?? '',
    caption: captions[index] ?? '',
  }))
}
