/**
 * 混剪工作台的纯逻辑：多机位切点、导出计划、互操作格式。
 *
 * 熔炼自 OpenReel 的 multicam / export / interchange 模块，这里把它们接成
 * 一个工具的输入输出：给各机位时长与说话人区间，产出切点表、导出计划与
 * OTIO / FCPXML / EDL 文本。文件处理（探测、切片）仍由执行器用 ffmpeg 完成。
 */
import type { RemakeTimelineItem } from '../contract/remake.ts'
import { autoMulticam, cutsToTimeline, type Angle, type MulticamCut, type SpeakerSpan } from '../studio/multicam/auto-edit.ts'
import { planSegments, summarizePlan, type SegmentPlanEntry } from '../studio/export/plan.ts'
import { toEdl, toFcpxml, toOtio } from '../studio/interchange/export.ts'
import { syncAngles, timelineStarts, type Envelope, type SyncResult } from '../studio/multicam/sync.ts'

/** 一个机位的输入：文件相对路径与时长。 */
export interface AngleInput {
  readonly file: string
  readonly durationSec: number
}

/** 解析说话人区间文本：每行「起-止 说话人」或「起-止 机位序号」。 */
export function parseSpeakerSpans(raw: string): SpeakerSpan[] {
  const spans: SpeakerSpan[] = []
  for (const line of raw.split(/\r?\n/u)) {
    const match = /^\s*([\d.]+)\s*(?:-|–|~|,)\s*([\d.]+)\s+(.+)$/u.exec(line)
    if (!match) continue
    const startSec = Number(match[1])
    const endSec = Number(match[2])
    const speaker = Number.parseInt(match[3] ?? '1', 10)
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) continue
    spans.push({ startSec, endSec, speaker: Number.isFinite(speaker) ? speaker : 1 })
  }
  return spans
}

/**
 * 多机位切点：先按机位顺序对齐（起点依次累加），再按说话人切镜头。
 * @param angles - 各机位文件与时长。
 * @param spans - 说话人区间（空则整条用第一个机位）。
 * @param minShotSec - 最短片段。
 * @param starts - 可选的机位起点（来自音频同步）；缺省全部从 0 开始。
 * @returns 切点表与总时长。
 */
export function planMulticam(
  angles: readonly AngleInput[],
  spans: readonly SpeakerSpan[],
  minShotSec = 0.8,
  starts?: readonly number[],
): { cuts: MulticamCut[]; totalSec: number; angles: Angle[] } {
  const aligned: Angle[] = angles.map((angle, index) => ({ id: `cam${index + 1}`, startSec: starts?.[index] ?? 0, durationSec: angle.durationSec }))
  if (aligned.length === 0) return { cuts: [], totalSec: 0, angles: [] }
  const totalSec = Math.max(...aligned.map(angle => angle.startSec + angle.durationSec))
  const cuts = autoMulticam(aligned, spans, totalSec, { minShotSec })
  return { cuts, totalSec, angles: aligned }
}

/**
 * 由各机位音量包络求同步偏移，换算成统一时间线上的起点。
 *
 * @param envelopes - 每个机位的包络（同 rate，由音频 RMS 得到）。
 * @returns 每个机位的起点秒数与对齐结果；第一条恒为 0 偏移。
 */
export function planSync(envelopes: readonly Envelope[]): { starts: number[]; results: SyncResult[] } {
  const results = syncAngles(envelopes)
  return { starts: timelineStarts(results.map(result => result.offsetSec)), results }
}

/**
 * 按同步结果重排说话人区间：区间是在主机位时间上标注的，
 * 其它机位起点平移后，切镜仍按绝对时间线取。
 * @param spans - 说话人区间。
 * @returns 按起点排序、去掉空区间。
 */
export function normalizeSpans(spans: readonly SpeakerSpan[]): SpeakerSpan[] {
  return spans
    .map(span => ({ startSec: Math.max(0, span.startSec), endSec: Math.max(0, span.endSec), speaker: span.speaker }))
    .filter(span => span.endSec > span.startSec)
    .sort((left, right) => left.startSec - right.startSec)
}

/**
 * 从灰度音频样本抽取音量包络：按窗口求 RMS，再归一化到 0..1。
 * @param samples - 单声道 PCM（-1..1）。
 * @param rate - 每秒样本数。
 * @param windowSec - 每个包络样本的窗口长度。
 */
export function envelopeFromSamples(samples: ArrayLike<number>, rate: number, windowSec = 0.05): Envelope {
  const windowSize = Math.max(1, Math.round(rate * windowSec))
  const out: number[] = []
  for (let start = 0; start < samples.length; start += windowSize) {
    let sum = 0
    const end = Math.min(samples.length, start + windowSize)
    for (let index = start; index < end; index += 1) sum += (samples[index] ?? 0) ** 2
    out.push(Math.sqrt(sum / Math.max(1, end - start)))
  }
  const peak = Math.max(1e-9, ...out)
  return { rate: Math.max(1, Math.round(1 / windowSec)), samples: out.map(value => value / peak) }
}

/** 切点表转时间轴条目（供导出计划与互操作导出复用）。 */
export function cutsAsTimeline(cuts: readonly MulticamCut[], angles: readonly AngleInput[]): RemakeTimelineItem[] {
  const fileOf = (angleId: string): string => {
    const index = Number.parseInt(angleId.replace(/^cam/u, ''), 10) - 1
    return angles[index]?.file ?? ''
  }
  return cutsToTimeline(cuts, fileOf).map(item => ({
    id: item.id,
    kind: 'video',
    startSec: item.startSec,
    durationSec: item.durationSec,
    file: item.file,
    sourceStartSec: item.sourceStartSec,
  }))
}

/** 导出计划 + 摘要。 */
export function planExport(items: readonly RemakeTimelineItem[], unchanged: readonly string[] = []): {
  plan: SegmentPlanEntry[]
  summary: { segments: number; passthrough: number; passthroughRatio: number }
} {
  const plan = planSegments(items, new Set(unchanged))
  return { plan, summary: summarizePlan(plan) }
}

/** 互操作导出的三种格式。 */
export type InterchangeFormat = 'otio' | 'fcpxml' | 'edl'

/**
 * 导出互操作文本。
 * @param items - 时间轴条目。
 * @param format - 目标格式。
 * @param options - 标题与帧率。
 */
export function exportInterchange(
  items: readonly RemakeTimelineItem[],
  format: InterchangeFormat,
  options: { title: string; fps: number },
): string {
  if (format === 'fcpxml') return toFcpxml(items, options)
  if (format === 'edl') return toEdl(items, options)
  return toOtio(items, options)
}

/** 格式对应的文件扩展名。 */
export function interchangeExtension(format: InterchangeFormat): string {
  if (format === 'fcpxml') return 'fcpxml'
  if (format === 'edl') return 'edl'
  return 'otio'
}
