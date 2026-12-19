/**
 * 多机位自动剪辑（纯函数）：按说话人区间从多机位里切镜头。
 *
 * 参考 OpenReel `multicam/automatic-edit.ts` 的思路：每个说话人区间选择
 * “该说话人对应的机位”，切点落在说话人切换处；同一机位的相邻区间合并，
 * 过短片段并入相邻镜头，避免频繁跳切。
 *
 * 输入是各角度的时间偏移（由 `sync.ts` 对齐）与逐段说话人标注，输出切点表。
 */

export interface Angle {
  /** 机位 id。 */
  readonly id: string
  /** 该角度在时间线上的起点（秒，来自音频同步）。 */
  readonly startSec: number
  /** 该角度覆盖的时长（秒）。 */
  readonly durationSec: number
}

/** 说话人区间：谁在什么时候说话。 */
export interface SpeakerSpan {
  readonly startSec: number
  readonly endSec: number
  /** 1 起编号。 */
  readonly speaker: number
}

/** 一段剪辑结果。 */
export interface MulticamCut {
  readonly angleId: string
  readonly startSec: number
  readonly endSec: number
  /** 该段的说话人；无人说话时为 0。 */
  readonly speaker: number
}

export interface MulticamOptions {
  /** 说话人 → 首选机位 id；缺省按编号轮换。 */
  readonly preferredAngle?: Readonly<Record<number, string>>
  /** 最短片段（秒），更短的切点被合并。默认 0.8。 */
  readonly minShotSec?: number
}

/** 哪台机位在某时刻可用：起点已到且未播完；都不可用时取最后一个。 */
function angleAt(angles: readonly Angle[], timeSec: number): Angle | undefined {
  return angles.find(angle => timeSec >= angle.startSec && timeSec < angle.startSec + angle.durationSec)
    ?? angles[angles.length - 1]
}

/** 该说话人该用哪台机位：首选 → 按编号轮换 → 当前可用。 */
function angleFor(angles: readonly Angle[], options: MulticamOptions, speaker: number, timeSec: number): string {
  const preferred = options.preferredAngle?.[speaker]
  if (preferred && angles.some(angle => angle.id === preferred)) return preferred
  if (speaker > 0) {
    const pick = angles[(speaker - 1) % angles.length]
    if (pick) return pick.id
  }
  return angleAt(angles, timeSec)?.id ?? angles[0]?.id ?? ''
}

/** 合并同机位且首尾相接的相邻段。 */
function mergeAdjacent(cuts: readonly MulticamCut[]): MulticamCut[] {
  const merged: MulticamCut[] = []
  for (const cut of cuts) {
    const previous = merged[merged.length - 1]
    if (previous && previous.angleId === cut.angleId && Math.abs(previous.endSec - cut.startSec) < 1e-6) {
      merged[merged.length - 1] = { ...previous, endSec: cut.endSec }
    } else {
      merged.push(cut)
    }
  }
  return merged
}

/** 把过短的片段并入更长的邻居（保留邻居机位）。 */
function dropShort(cuts: readonly MulticamCut[], minShot: number): MulticamCut[] {
  let current = [...cuts]
  let index = current.findIndex(cut => cut.endSec - cut.startSec < minShot)
  while (index >= 0 && current.length > 1) {
    const cut = current[index]
    if (!cut) break
    const left = current[index - 1]
    const right = current[index + 1]
    const target = left && right
      ? (left.endSec - left.startSec >= right.endSec - right.startSec ? index - 1 : index + 1)
      : left ? index - 1 : index + 1
    const other = current[target]
    if (!other) break
    current[target] = {
      angleId: other.angleId,
      startSec: Math.min(cut.startSec, other.startSec),
      endSec: Math.max(cut.endSec, other.endSec),
      speaker: other.speaker,
    }
    current.splice(index, 1)
    current = mergeAdjacent(current)
    index = current.findIndex(item => item.endSec - item.startSec < minShot)
  }
  return current
}

/**
 * 生成多机位剪辑表。
 *
 * @param angles - 各机位（时间已对齐）。
 * @param speakers - 说话人区间（乱序会先排序）。
 * @param durationSec - 总时长。
 * @param options - 首选机位与最短片段。
 * @returns 按时间排列、无相邻同机位、无过短段的剪辑表。
 */
export function autoMulticam(
  angles: readonly Angle[],
  speakers: readonly SpeakerSpan[],
  durationSec: number,
  options: MulticamOptions = {},
): MulticamCut[] {
  const total = Math.max(0.1, durationSec)
  if (angles.length === 0) return []
  const minShot = Math.max(0.1, options.minShotSec ?? 0.8)
  const sorted = [...speakers]
    .map(span => ({
      startSec: Math.max(0, Math.min(span.startSec, span.endSec)),
      endSec: Math.min(total, Math.max(span.startSec, span.endSec)),
      speaker: span.speaker,
    }))
    .filter(span => span.endSec > span.startSec)
    .sort((left, right) => left.startSec - right.startSec)

  const raw: MulticamCut[] = []
  let cursor = 0
  let lastAngle = angleFor(angles, options, 0, 0)
  for (const span of sorted) {
    if (span.startSec > cursor) raw.push({ angleId: lastAngle, startSec: cursor, endSec: span.startSec, speaker: 0 })
    // 重叠的说话区间从上一个结束处开始。
    const start = Math.max(cursor, span.startSec)
    if (span.endSec <= start) continue
    lastAngle = angleFor(angles, options, span.speaker, start)
    raw.push({ angleId: lastAngle, startSec: start, endSec: span.endSec, speaker: span.speaker })
    cursor = span.endSec
  }
  if (cursor < total) raw.push({ angleId: lastAngle, startSec: cursor, endSec: total, speaker: 0 })
  return dropShort(mergeAdjacent(raw), minShot)
}

/** 剪辑表转时间轴条目：每段一个视频片段。 */
export function cutsToTimeline(cuts: readonly MulticamCut[], fileOf: (angleId: string) => string): Array<{
  id: string
  kind: 'video'
  startSec: number
  durationSec: number
  file: string
  sourceStartSec: number
}> {
  return cuts.flatMap((cut, index) => {
    const file = fileOf(cut.angleId)
    if (!file) return []
    return [{
      id: `cam-${index + 1}`,
      kind: 'video' as const,
      startSec: cut.startSec,
      durationSec: cut.endSec - cut.startSec,
      file,
      // 源入点 = 该段在机位素材内的偏移。
      sourceStartSec: cut.startSec,
    }]
  })
}
