/**
 * 字幕格式互转：SRT / VTT / ASS 自动识别与三向转换（熔炼自 FormatMaster 的字幕插件）。
 * 纯函数实现；时间统一用毫秒。
 */

export type SubtitleFormat = 'srt' | 'vtt' | 'ass'

export interface SubtitleCue {
  /** 起始毫秒。 */
  start: number
  /** 结束毫秒。 */
  end: number
  text: string
}

export interface SubtitleConvertResult {
  from: SubtitleFormat
  to: SubtitleFormat
  cues: SubtitleCue[]
  text: string
}

const SRT_TIME = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/
const VTT_TIME = /(?:(\d{1,2}):)?(\d{2}):(\d{2})\.(\d{3})\s*-->\s*(?:(\d{1,2}):)?(\d{2}):(\d{2})\.(\d{3})/
const ASS_DIALOGUE = new RegExp(
  String.raw`^Dialogue:\s*([^,]*),(\d+):(\d{2}):(\d{2})\.(\d{2}),(\d+):(\d{2}):(\d{2})\.(\d{2}),` +
  String.raw`([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),(.*)$`,
)

function hmsToMs (hours: number, minutes: number, seconds: number, fraction: string): number {
  return hours * 3_600_000 + minutes * 60_000 + seconds * 1000 + Number(fraction.padEnd(3, '0').slice(0, 3))
}

function pad (value: number, width = 2): string {
  return String(Math.max(0, Math.floor(value))).padStart(width, '0')
}

/** 毫秒 → SRT（HH:MM:SS,mmm）或 VTT（HH:MM:SS.mmm）时间。 */
function formatClock (ms: number, separator: ',' | '.'): string {
  const total = Math.max(0, Math.round(ms))
  const hours = Math.floor(total / 3_600_000)
  const minutes = Math.floor((total % 3_600_000) / 60_000)
  const seconds = Math.floor((total % 60_000) / 1000)
  const millis = total % 1000
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}${separator}${pad(millis, 3)}`
}

/** 毫秒 → ASS 时间（H:MM:SS.cc）。 */
function formatAss (ms: number): string {
  const total = Math.max(0, Math.round(ms / 10) * 10)
  const hours = Math.floor(total / 3_600_000)
  const minutes = Math.floor((total % 3_600_000) / 60_000)
  const seconds = Math.floor((total % 60_000) / 1000)
  const centis = Math.floor((total % 1000) / 10)
  return `${hours}:${pad(minutes)}:${pad(seconds)}.${pad(centis)}`
}

function parseSrt (text: string): SubtitleCue[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const cues: SubtitleCue[] = []
  let index = 0
  while (index < lines.length) {
    const match = SRT_TIME.exec(lines[index] ?? '')
    if (!match) { index += 1; continue }
    const groups = match.slice(1).map(Number)
    const start = hmsToMs(groups[0] ?? 0, groups[1] ?? 0, groups[2] ?? 0, String(groups[3] ?? 0))
    const end = hmsToMs(groups[4] ?? 0, groups[5] ?? 0, groups[6] ?? 0, String(groups[7] ?? 0))
    index += 1
    const body: string[] = []
    while (index < lines.length && (lines[index] ?? '').trim() !== '') {
      body.push((lines[index] ?? '').trim())
      index += 1
    }
    cues.push({ start, end, text: body.join('\n') })
  }
  return cues
}

function parseVtt (text: string): SubtitleCue[] {
  const cues: SubtitleCue[] = []
  let current: SubtitleCue | null = null
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd()
    if (/^WEBVTT/.test(line) || /^NOTE\b/.test(line)) continue
    const match = VTT_TIME.exec(line)
    if (match) {
      const groups = match.slice(1)
      const first = groups.slice(0, 4).map(item => Number(item || 0))
      const second = groups.slice(4, 8).map(item => Number(item || 0))
      current = {
        start: hmsToMs(first[0] ?? 0, first[1] ?? 0, first[2] ?? 0, String(first[3] ?? 0)),
        end: hmsToMs(second[0] ?? 0, second[1] ?? 0, second[2] ?? 0, String(second[3] ?? 0)),
        text: '',
      }
      cues.push(current)
    } else if (current && line.trim()) {
      current.text = current.text ? `${current.text}\n${line.trim()}` : line.trim()
    } else if (!line.trim()) {
      current = null
    }
  }
  return cues
}

function parseAss (text: string): SubtitleCue[] {
  const cues: SubtitleCue[] = []
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const match = ASS_DIALOGUE.exec(raw.trim())
    if (!match) continue
    const groups = match.slice(1)
    const start = hmsToMs(Number(groups[1]), Number(groups[2]), Number(groups[3]), `${groups[4] ?? 0}0`)
    const end = hmsToMs(Number(groups[5]), Number(groups[6]), Number(groups[7]), `${groups[8] ?? 0}0`)
    cues.push({ start, end, text: (groups[15] ?? '').replace(/\\N/gi, '\n').replace(/\{[^}]*\}/g, '').trim() })
  }
  return cues
}

/** 自动识别字幕格式：WEBVTT 开头 → vtt；含 [Events] 与 Dialogue: → ass；否则 srt。 */
export function detectSubtitleFormat (text: string): SubtitleFormat {
  const trimmed = text.replace(/^\uFEFF/, '').trimStart()
  if (/^WEBVTT/.test(trimmed)) return 'vtt'
  if (/\[Events\]/.test(text) && /^Dialogue:/m.test(text)) return 'ass'
  return 'srt'
}

/** 解析字幕文本为时间轴。 */
export function parseSubtitles (text: string, format?: SubtitleFormat): { from: SubtitleFormat; cues: SubtitleCue[] } {
  const from = format ?? detectSubtitleFormat(text)
  const cues = from === 'vtt' ? parseVtt(text) : from === 'ass' ? parseAss(text) : parseSrt(text)
  return { from, cues }
}

/** 时间轴 → SRT。 */
export function toSrt (cues: SubtitleCue[]): string {
  return cues.map((cue, index) => `${index + 1}\n${formatClock(cue.start, ',')} --> ${formatClock(cue.end, ',')}\n${cue.text.trim()}\n`).join('\n')
}

/** 时间轴 → VTT。 */
export function toVtt (cues: SubtitleCue[]): string {
  return `WEBVTT\n\n${cues.map(cue => `${formatClock(cue.start, '.')} --> ${formatClock(cue.end, '.')}\n${cue.text.trim()}\n`).join('\n')}`
}

/** 时间轴 → ASS（带最小样式头）。 */
export function toAss (cues: SubtitleCue[]): string {
  const header = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1920', 'PlayResY: 1080', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1', '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ]
  const events = cues.map(cue => `Dialogue: 0,${formatAss(cue.start)},${formatAss(cue.end)},Default,,0,0,0,,${cue.text.replace(/\n/g, '\\N').trim()}`)
  return [...header, ...events].join('\n')
}

/**
 * 字幕格式互转。
 * @param text - 源字幕文本。
 * @param to - 目标格式。
 * @param from - 源格式；省略时自动识别。
 * @returns 源/目标格式、解析后的时间轴与输出文本。
 */
export function convertSubtitles (text: string, to: SubtitleFormat, from?: SubtitleFormat): SubtitleConvertResult {
  const parsed = parseSubtitles(text, from)
  if (!parsed.cues.length) throw new Error('没有解析出任何字幕条目')
  const cues = parsed.cues
    .map(cue => ({ ...cue, end: Math.max(cue.start, cue.end) }))
    .sort((a, b) => a.start - b.start)
  return {
    from: parsed.from,
    to,
    cues,
    text: to === 'vtt' ? toVtt(cues) : to === 'ass' ? toAss(cues) : toSrt(cues),
  }
}
