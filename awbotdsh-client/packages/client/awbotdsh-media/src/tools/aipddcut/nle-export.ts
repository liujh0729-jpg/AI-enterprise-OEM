/**
 * NLE 工程导出：把 AIPDDCut 项目渲染成其他剪辑软件可导入的工程文件。
 *
 * 先转成统一的中间模型 NleTimeline，再分别渲染：
 *   - `toPremiereXml`：XMEML v4（Premiere / DaVinci 等可导入）
 *   - `toFcpXml`：FCP 7 xmeml（Final Cut Pro 7 / 部分第三方工具）
 *   - `toEdl`：CMX3600 剪辑决策表（通用纯文本）
 *
 * 格式规范参考 AutoClip（MIT）backend/services/studio/nle_export，独立实现。
 */
import type { Project, ProjectItem } from './types.js'
import { isClipItem, isTextItem } from './types.js'

/** 中间模型里的一条轨道。 */
export interface NleTrack {
  readonly kind: 'video' | 'audio' | 'text'
  readonly clips: readonly NleClip[]
}

/** 中间模型里的一个片段（时间单位：秒）。 */
export interface NleClip {
  readonly start: number
  readonly end: number
  /** 媒体绝对路径；文字片段没有来源文件。 */
  readonly source?: string
  readonly text?: string
  readonly style?: { readonly fontSize?: number; readonly color?: string }
}

/** 统一的时间线中间模型。 */
export interface NleTimeline {
  readonly id: string
  readonly name: string
  readonly fps: number
  readonly width: number
  readonly height: number
  readonly tracks: readonly NleTrack[]
}

/** 支持的导出格式。 */
export type NleFormat = 'premiere_xml' | 'fcpxml' | 'edl'

/** 各格式的文件扩展名。 */
export const NLE_EXTENSIONS: Readonly<Record<NleFormat, string>> = { premiere_xml: '.xml', fcpxml: '.xml', edl: '.edl' }

const usToSec = (us: number): number => (Number.isFinite(us) && us > 0 ? us / 1_000_000 : 0)

/** 片段/文字项 → 中间片段。 */
function toNleClip(item: ProjectItem): NleClip {
  const start = usToSec(item.startUs)
  const end = start + usToSec(item.durationUs)
  if (isClipItem(item)) {
    const clip = item
    return { start, end, source: clip.path }
  }
  if (isTextItem(item)) {
    const text = item
    return { start, end, text: text.text, style: { fontSize: text.fontSize, color: text.color } }
  }
  throw new Error(`不支持的素材类型「${item.kind}」：只能导出视频/图片/音频/文字片段`)
}

/**
 * AIPDDCut 项目 → 中间模型。
 * 视频/图片进 video 轨，音频进 audio 轨，文字进 text 轨；轨道按 kind 聚合。
 * @param project - AIPDDCut 项目。
 * @returns 统一中间模型。
 */
export function fromAipddCutProject(project: Project): NleTimeline {
  if (!Number.isFinite(project.fps) || project.fps <= 0) throw new Error('项目帧率无效，无法导出')
  const tracks: Record<NleTrack['kind'], NleClip[]> = { video: [], audio: [], text: [] }
  for (const item of project.items) {
    const clip = toNleClip(item)
    if (isTextItem(item)) tracks.text.push(clip)
    else if (item.kind === 'audio') tracks.audio.push(clip)
    else tracks.video.push(clip)
  }
  const ordered = (clips: NleClip[]): NleClip[] => [...clips].sort((a, b) => a.start - b.start)
  return {
    id: project.id,
    name: project.name,
    fps: project.fps,
    width: project.width,
    height: project.height,
    tracks: (['video', 'audio', 'text'] as const)
      .filter(kind => tracks[kind].length > 0)
      .map(kind => ({ kind, clips: ordered(tracks[kind]) })),
  }
}

/** 秒 → 帧号（四舍五入）。 */
export function secondsToFrames(seconds: number, fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('帧率无效')
  return Math.max(0, Math.round(seconds * fps))
}

/** 帧号 → 剪辑时间码 HH:MM:SS:FF（非丢帧）。 */
export function framesToTimecode(frames: number, fps: number): string {
  const rate = Math.max(1, Math.round(fps))
  const total = Math.max(0, Math.round(frames))
  const ff = total % rate
  const totalSeconds = Math.floor(total / rate)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor((totalSeconds % 3600) / 60))}:${pad(totalSeconds % 60)}:${pad(ff)}`
}

/** 秒 → 剪辑时间码。 */
export function secondsToTimecode(seconds: number, fps: number): string {
  return framesToTimecode(secondsToFrames(seconds, fps), fps)
}

/** XML 文本转义：& 必须最先处理，否则会二次转义。 */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** EDL 的 title/注释字段：换行会把一行拆成两行，必须清掉。 */
export function sanitizeEdlText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim().slice(0, 70)
}

/** 生成 xmeml 的一个 <clipitem>（视频或音频）。 */
function xmemlClipItem(clip: NleClip, index: number, fps: number, kind: 'video' | 'audio', fileId: number): string {
  const start = secondsToFrames(clip.start, fps)
  const end = secondsToFrames(clip.end, fps)
  const duration = Math.max(1, end - start)
  const name = escapeXml(clip.source?.split(/[\\/]/).pop() ?? `clip-${index + 1}`)
  const file = clip.source === undefined
    ? ''
    : `\n            <file id="file-${fileId}">\n              <name>${name}</name>\n              <pathurl>file://localhost/${escapeXml(clip.source.replace(/\\/g, '/'))}</pathurl>\n              <duration>${duration}</duration>\n            </file>`
  const text = kind === 'video' && clip.text !== undefined
    ? `\n            <filter><effect><name>Text</name><parameter><parameterid>str</parameterid><value>${escapeXml(clip.text)}</value></parameter></effect></filter>`
    : ''
  return `          <clipitem id="clipitem-${kind}-${index + 1}">
            <name>${name}</name>
            <duration>${duration}</duration>
            <rate><timebase>${Math.round(fps)}</timebase><ntsc>FALSE</ntsc></rate>
            <start>${start}</start>
            <end>${end}</end>
            <in>0</in>
            <out>${duration}</out>${file}${text}
          </clipitem>`
}

/**
 * 渲染为 Premiere 用的 XMEML v4 工程。
 * @param timeline - 中间模型。
 * @returns XML 文本。
 */
export function toPremiereXml(timeline: NleTimeline): string {
  const rate = Math.round(timeline.fps)
  let fileId = 0
  const tracks = timeline.tracks.map((track) => {
    const kind = track.kind === 'audio' ? 'audio' : 'video'
    const clips = track.clips.map(clip => xmemlClipItem(clip, fileId, timeline.fps, kind, ++fileId)).join('\n')
    return `        <track>\n${clips}\n        </track>`
  }).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4">
  <sequence id="${escapeXml(timeline.id)}">
    <name>${escapeXml(timeline.name)}</name>
    <duration>${secondsToFrames(Math.max(0, ...timeline.tracks.flatMap(track => track.clips.map(clip => clip.end))), timeline.fps)}</duration>
    <rate><timebase>${rate}</timebase><ntsc>FALSE</ntsc></rate>
    <media>
      <video>
        <format><samplecharacteristics><width>${timeline.width}</width><height>${timeline.height}</height><rate><timebase>${rate}</timebase><ntsc>FALSE</ntsc></rate></samplecharacteristics></format>
${tracks}
      </video>
    </media>
  </sequence>
</xmeml>
`
}

/**
 * 渲染为 FCP 7 风格的 xmeml 工程（同一 XMEML 结构，序列类型声明不同）。
 * @param timeline - 中间模型。
 * @returns XML 文本。
 */
export function toFcpXml(timeline: NleTimeline): string {
  const xml = toPremiereXml(timeline)
  return xml.replace('<xmeml version="4">', '<xmeml version="5">')
}

/**
 * 渲染为 CMX3600 EDL。
 * 视频轨事件编号从 1 开始；文字片段作为注释行写出。
 * @param timeline - 中间模型。
 * @returns EDL 文本。
 */
export function toEdl(timeline: NleTimeline): string {
  const fps = timeline.fps
  const lines = [`TITLE: ${sanitizeEdlText(timeline.name || timeline.id)}`, 'FCM: NON-DROP FRAME', '']
  let event = 0
  timeline.tracks.forEach((track, trackIndex) => {
    const reel = track.kind === 'audio' ? 'AX' : track.kind === 'text' ? 'TXT'
      : (track.clips[0]?.source?.match(/([A-Za-z0-9])[^\\/]*\.[A-Za-z0-9]+$/)?.[1] ?? 'BL').toUpperCase()
    for (const clip of track.clips) {
      event += 1
      const inCode = secondsToTimecode(0, fps)
      const outCode = secondsToTimecode(Math.max(0, clip.end - clip.start), fps)
      const recIn = secondsToTimecode(clip.start, fps)
      const recOut = secondsToTimecode(clip.end, fps)
      const edit = track.kind === 'audio' ? 'A    2' : 'V    C'
      lines.push(`${String(event).padStart(3, '0')}  ${reel.padEnd(6)} ${edit} ${inCode} ${outCode} ${recIn} ${recOut}`)
      const label = clip.text ?? clip.source?.split(/[\\/]/).pop() ?? ''
      if (label) lines.push(`* FROM CLIP NAME: ${sanitizeEdlText(label)}`)
      if (trackIndex === 0 && clip.text) lines.push(`* COMMENT: ${sanitizeEdlText(clip.text)}`)
    }
  })
  return lines.join('\n') + '\n'
}

/**
 * 按格式导出。
 * @param timeline - 中间模型。
 * @param format - 目标格式。
 * @returns 文件内容。
 */
export function exportNle(timeline: NleTimeline, format: NleFormat): string {
  switch (format) {
    case 'premiere_xml': return toPremiereXml(timeline)
    case 'fcpxml': return toFcpXml(timeline)
    case 'edl': return toEdl(timeline)
    default: throw new Error(`不支持的导出格式「${String(format)}」：可用 ${Object.keys(NLE_EXTENSIONS).join(' / ')}`)
  }
}
