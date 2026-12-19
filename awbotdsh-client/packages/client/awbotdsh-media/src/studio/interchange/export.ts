/**
 * 互操作性（纯函数）：把时间轴条目导出为 OTIO、FCPXML、EDL 文本。
 *
 * 参考 OpenReel `interchange/` 的格式覆盖，按我们 `RemakeTimelineItem` 的最小字段
 * 生成业界通用子集：
 * - OTIO：JSON 结构（Timeline → Stack → Track → Clip），带源区间与时长。
 * - FCPXML：1.9 的 `resources` + `library` 骨架，clip 落在 spine 上。
 * - EDL：CMX3600，每条一个事件，带源入出点与记录入出点。
 *
 * 只导出，不导入；不支持的元素（特效、转场）明确省略而不是伪造。
 */

import type { RemakeTimelineItem } from '../../contract/remake.ts'

/** 导出所需的媒体信息：文件名与时长。 */
export interface InterchangeMedia {
  /** 项目内相对路径。 */
  readonly file: string
  /** 源素材时长（秒）；未知时用条目时长。 */
  readonly durationSec?: number
}

/** 互操作导出选项。 */
export interface InterchangeOptions {
  readonly title: string
  readonly fps: number
  /** 项目 id → 媒体 URL 前缀（可选，FCPXML 用）。 */
  readonly baseUrl?: string
}

/** 帧号：统一按 fps 四舍五入。 */
const toFrame = (seconds: number, fps: number): number => Math.max(0, Math.round(seconds * fps))

/** 时间码 `HH:MM:SS:FF`（非丢帧）。 */
export function timecode(seconds: number, fps: number): string {
  const total = toFrame(seconds, fps)
  const frames = total % Math.round(fps)
  const totalSeconds = Math.floor(total / Math.round(fps))
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor((totalSeconds % 3600) / 60))}:${pad(totalSeconds % 60)}:${pad(frames)}`
}

/** OTIO 的 RationalTime。 */
interface RationalTime { readonly OTIO_SCHEMA: 'RationalTime.1'; readonly value: number; readonly rate: number }

const rational = (frame: number, fps: number): RationalTime => ({ OTIO_SCHEMA: 'RationalTime.1', value: frame, rate: fps })

/**
 * 生成 OTIO JSON 字符串。
 *
 * 每个条目成为一个 Clip；`source_range` 表达裁剪起点与时长。字幕条目没有媒体文件，
 * 作为带 `metadata.remake.kind` 的空 Clip 导出，便于下游识别。
 */
export function toOtio(items: readonly RemakeTimelineItem[], options: InterchangeOptions): string {
  const rate = options.fps
  const track = {
    OTIO_SCHEMA: 'Track.1',
    name: 'Video',
    kind: 'Video',
    metadata: {},
    children: items.map((item) => {
      const start = toFrame(item.startSec, rate)
      const sourceStart = toFrame(item.sourceStartSec ?? 0, rate)
      const duration = Math.max(1, toFrame(item.durationSec, rate))
      return {
        OTIO_SCHEMA: 'Clip.2',
        name: item.text || item.file.split('/').pop() || item.id,
        metadata: { remake: { kind: item.kind, id: item.id, shotIndex: item.shotIndex ?? null } },
        source_range: { OTIO_SCHEMA: 'TimeRange.1', start_time: rational(sourceStart, rate), duration: rational(duration, rate) },
        media_reference: item.file
          ? { OTIO_SCHEMA: 'ExternalReference.1', name: item.file.split('/').pop() ?? item.file, target_url: options.baseUrl ? `${options.baseUrl}/${item.file}` : item.file }
          : { OTIO_SCHEMA: 'MissingReference.1', name: item.text || item.id },
        timeline_start: rational(start, rate),
      }
    }),
  }
  const timeline = {
    OTIO_SCHEMA: 'Timeline.1',
    name: options.title,
    global_start_time: rational(0, rate),
    metadata: {},
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      name: 'tracks',
      children: [track],
      metadata: {},
      source_range: null,
    },
  }
  return JSON.stringify(timeline, null, 2)
}

const xmlEscape = (value: string): string =>
  value.replace(/[<>&"']/gu, character => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[character] ?? character)

/**
 * 生成 FCPXML 1.9 文本。
 *
 * spine 上的 clip 依次排列；`offset` 是记录入点，`start` 是源入点，`duration` 是长度。
 */
export function toFcpxml(items: readonly RemakeTimelineItem[], options: InterchangeOptions): string {
  const rate = Math.round(options.fps)
  const duration = Math.max(1, Math.round(items.reduce((max, item) => Math.max(max, item.startSec + item.durationSec), 0) * rate))
  const assets: string[] = []
  const seen = new Map<string, string>()
  const clips: string[] = []
  for (const item of items) {
    let ref = seen.get(item.file)
    if (item.file && !ref) {
      ref = `r${seen.size + 2}`
      seen.set(item.file, ref)
      const name = item.file.split('/').pop() ?? item.file
      assets.push(`    <asset id="${ref}" name="${xmlEscape(name)}" start="0s" duration="${Math.max(1, toFrame(item.durationSec, rate))}/${rate}s" hasVideo="1" hasAudio="1">\n      <media-rep kind="original-media" src="${xmlEscape(item.file)}" />\n    </asset>`)
    }
    const offset = toFrame(item.startSec, rate)
    const start = toFrame(item.sourceStartSec ?? 0, rate)
    const length = Math.max(1, toFrame(item.durationSec, rate))
    clips.push(ref
      ? `        <clip name="${xmlEscape(item.text || item.kind)}" offset="${offset}/${rate}s" start="${start}/${rate}s" duration="${length}/${rate}s"><video ref="${ref}" /></clip>`
      : `        <title name="${xmlEscape(item.text || item.kind)}" offset="${offset}/${rate}s" duration="${length}/${rate}s"><text><text-style ref="ts1">${xmlEscape(item.text ?? '')}</text-style></text></title>`)
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE fcpxml>',
    '<fcpxml version="1.9">',
    '  <resources>',
    `    <format id="r1" name="FFVideoFormat${rate}1080p1920" frameDuration="1/${rate}s" width="1080" height="1920" />`,
    ...assets,
    '  </resources>',
    '  <library>',
    '    <event name="Remake">',
    `      <project name="${xmlEscape(options.title)}">`,
    `        <sequence format="r1" duration="${duration}/${rate}s" tcStart="0/${rate}s" tcFormat="NDF">`,
    '          <spine>',
    ...clips,
    '          </spine>',
    '        </sequence>',
    '      </project>',
    '    </event>',
    '  </library>',
    '</fcpxml>',
  ].join('\n')
}

/**
 * 生成 CMX3600 EDL 文本。
 *
 * 只导出带媒体文件的条目；事件号从 001 递增，`V` 表示视频轨，`A` 表示音频。
 */
export function toEdl(items: readonly RemakeTimelineItem[], options: InterchangeOptions): string {
  const rate = Math.round(options.fps)
  const lines = [`TITLE: ${options.title.slice(0, 70)}`, 'FCM: NON-DROP FRAME']
  let event = 0
  for (const item of items) {
    if (!item.file) continue
    event += 1
    const sourceIn = toFrame(item.sourceStartSec ?? 0, rate)
    const sourceOut = sourceIn + Math.max(1, toFrame(item.durationSec, rate))
    const recordIn = toFrame(item.startSec, rate)
    const recordOut = recordIn + Math.max(1, toFrame(item.durationSec, rate))
    const reel = (item.file.split('/').pop() ?? 'AX').replace(/[^A-Z0-9]/giu, '').slice(0, 8).toUpperCase() || 'AX'
    lines.push(
      `${String(event).padStart(3, '0')}  ${reel.padEnd(8)} V     C        `
      + `${timecode(sourceIn / rate, rate)} ${timecode(sourceOut / rate, rate)} `
      + `${timecode(recordIn / rate, rate)} ${timecode(recordOut / rate, rate)}`,
      '* FROM CLIP NAME: ' + (item.file.split('/').pop() ?? item.file),
    )
  }
  return lines.join('\n')
}
