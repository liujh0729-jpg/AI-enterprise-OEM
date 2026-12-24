/**
 * 说话人分离（纯逻辑）：对 ASR 分段的语音嵌入做聚类，按首次出现顺序编号，
 * 并给每个说话人分配外观（颜色、字幕位置）。
 *
 * 参考 OpenReel `captions/diarization.ts` 的思想；嵌入向量由适配器提供
 * （ASR 模型或本地嵌入模型，经模型网关，由用户自选），本模块只做确定性的聚类。
 * 算法：余弦相似度 + 阈值合并（对时间段相邻的分段更严格），最后按首次出现重编号。
 */

export type SpeakerPosition = 'top' | 'center' | 'bottom'

/** 一条带嵌入的语音分段。 */
export interface SpeakerSegment {
  readonly startSec: number
  readonly endSec: number
  /** 单位向量；长度须一致。 */
  readonly embedding: readonly number[]
}

export interface SpeakerAssignment {
  readonly startSec: number
  readonly endSec: number
  /** 1 起编号，按首次出现排序。 */
  readonly speaker: number
}

export interface SpeakerProfile {
  readonly name: string
  readonly color: string
  /** 0 起编号。 */
  readonly index: number
}

/** 说话人配色（循环使用）。 */
export const SPEAKER_COLORS: readonly string[] = ['#4dabf7', '#f783ac', '#69db7c', '#ffa94d', '#b197fc', '#66d9e8']

/** 余弦相似度；任一向量为零向量返回 0。 */
export function cosine(left: readonly number[], right: readonly number[]): number {
  const size = Math.min(left.length, right.length)
  let dot = 0
  let la = 0
  let lb = 0
  for (let index = 0; index < size; index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    dot += a * b
    la += a * a
    lb += b * b
  }
  return la > 0 && lb > 0 ? dot / Math.sqrt(la * lb) : 0
}

const mean = (vectors: ReadonlyArray<readonly number[]>): number[] => {
  const size = vectors.reduce((max, vector) => Math.max(max, vector.length), 0)
  const sum = new Array<number>(size).fill(0)
  for (const vector of vectors) {
    for (let index = 0; index < vector.length; index += 1) sum[index] = (sum[index] ?? 0) + (vector[index] ?? 0)
  }
  return sum.map(value => value / Math.max(1, vectors.length))
}

/**
 * 聚类并编号。
 *
 * @param segments - 时间有序的语音分段（乱序会先排序）。
 * @param threshold - 合并阈值（余弦相似度），默认 0.72；相邻分段用 `threshold - 0.05`。
 * @returns 与 segments 一一对应的说话人编号。
 */
export function assignSpeakers(segments: readonly SpeakerSegment[], threshold = 0.72): SpeakerAssignment[] {
  const sorted = [...segments].sort((left, right) => left.startSec - right.startSec)
  const clusters: Array<{ centroid: number[]; members: SpeakerSegment[] }> = []
  for (const [position, segment] of sorted.entries()) {
    let best = -1
    let bestScore = -1
    for (const [index, cluster] of clusters.entries()) {
      const score = cosine(segment.embedding, cluster.centroid)
      if (score > bestScore) {
        bestScore = score
        best = index
      }
    }
    const cluster = clusters[best]
    // 同一说话人通常连续出现：与上一段同簇时阈值更严，避免把换人粘到一起。
    const previous = sorted[position - 1]
    const adjacent = previous !== undefined && cluster !== undefined && cluster.members.includes(previous)
    const limit = adjacent ? threshold - 0.05 : threshold
    if (cluster && bestScore >= limit) {
      cluster.members.push(segment)
      cluster.centroid = mean(cluster.members.map(member => member.embedding))
    } else {
      clusters.push({ centroid: [...segment.embedding], members: [segment] })
    }
  }
  // 按首次出现顺序编号：簇内最早的分段越早，编号越小。
  const order = clusters
    .map(cluster => Math.min(...cluster.members.map(member => member.startSec)))
    .map((time, index) => ({ time, index }))
    .sort((left, right) => left.time - right.time)
  const number = new Map(order.map((entry, rank) => [entry.index, rank + 1]))
  return sorted.map((segment) => {
    const clusterIndex = clusters.findIndex(cluster => cluster.members.includes(segment))
    return { startSec: segment.startSec, endSec: segment.endSec, speaker: number.get(clusterIndex) ?? 1 }
  })
}

/** 说话人外观：名称 `说话人 N`，颜色循环，人数上限有界。 */
export function speakerProfiles(count: number): SpeakerProfile[] {
  const total = Math.min(12, Math.max(1, Math.round(count)))
  return Array.from({ length: total }, (_entry, index) => ({
    name: `说话人 ${index + 1}`,
    color: SPEAKER_COLORS[index % SPEAKER_COLORS.length] ?? '#4dabf7',
    index,
  }))
}

/** 把说话人编号写回字幕文本前缀（可选）；空文本跳过。 */
export function labelCue(speaker: number, text: string): string {
  const clean = text.trim()
  return clean ? `[说话人 ${speaker}] ${clean}` : clean
}

/**
 * 说话人分离的标注样式。
 * - `prefix`：在每条字幕前加 `[说话人 N]`；
 * - `color`：只给每位说话人一个颜色，供渲染端着色；
 * - `none`：保持原样，只返回分配结果。
 */
export type SpeakerLabelMode = 'prefix' | 'color' | 'none'

/**
 * 把说话人编号落到字幕行上：每条 cue 取时间中点所在的说话人区间。
 *
 * @param cues - 字幕（有序）。
 * @param assignments - 说话人区间（来自 assignSpeakers，或用户手工给的区间）。
 * @param mode - 标注样式。
 * @returns 标注后的 cue 与出现的说话人档案。
 */
export function applySpeakers(
  cues: ReadonlyArray<{ readonly id: string; readonly startSec: number; readonly endSec: number; readonly text: string }>,
  assignments: readonly SpeakerAssignment[],
  mode: SpeakerLabelMode = 'prefix',
): { cues: Array<{ id: string; startSec: number; endSec: number; text: string; speaker: number }>; speakers: SpeakerProfile[] } {
  const labeled = cues.map((cue) => {
    const middle = (cue.startSec + cue.endSec) / 2
    const hit = assignments.find(item => middle >= item.startSec && middle < item.endSec) ?? assignments.at(-1)
    const speaker = hit?.speaker ?? 1
    const text = mode === 'prefix' ? labelCue(speaker, cue.text) : cue.text
    return { id: cue.id, startSec: cue.startSec, endSec: cue.endSec, text, speaker }
  })
  const count = Math.max(1, ...labeled.map(item => item.speaker))
  return { cues: labeled, speakers: speakerProfiles(count) }
}
