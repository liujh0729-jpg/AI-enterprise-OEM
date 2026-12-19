/**
 * 字幕格式互通（纯函数）：SRT / WebVTT / SBV / TTML / EBU STL / SCC 的解析与序列化。
 *
 * 参考 OpenReel `captions/caption-formats.ts` 等模块的格式覆盖，重写为我们的
 * `CaptionCue` 模型。所有解析都容错：坏行跳过，不抛异常；时间码统一换算为秒。
 */

import type { CaptionCue } from './qc.ts'

export type CaptionFormat = 'srt' | 'vtt' | 'sbv' | 'ttml' | 'stl' | 'scc'

const pad = (value: number, size = 2): string => String(Math.floor(value)).padStart(size, '0')

/** 秒 → `HH:MM:SS,mmm`（SRT）或 `HH:MM:SS.mmm`（VTT）。 */
export function stamp(seconds: number, separator: ',' | '.' = ','): string {
  const total = Math.max(0, seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = Math.floor(total % 60)
  const millis = Math.round((total - Math.floor(total)) * 1000)
  return `${pad(hours)}:${pad(minutes)}:${pad(secs)}${separator}${pad(millis, 3)}`
}

/** `HH:MM:SS,mmm` / `HH:MM:SS.mmm` / `MM:SS.mmm` → 秒；非法返回 null。 */
export function parseStamp(value: string): number | null {
  const match = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/u.exec(value.trim())
  if (!match) return null
  const hours = Number(match[1] ?? 0)
  const minutes = Number(match[2])
  const seconds = Number(match[3])
  const millis = Number((match[4] ?? '0').padEnd(3, '0'))
  return hours * 3600 + minutes * 60 + seconds + millis / 1000
}

let autoId = 0
const nextId = (prefix: string): string => `${prefix}-${++autoId}`

/** 解析 SRT 或 WebVTT（两者共用 `-->` 块结构，VTT 多一个头部与点号毫秒）。 */
export function parseCueBlocks(input: string, prefix = 'cue'): CaptionCue[] {
  const cues: CaptionCue[] = []
  const blocks = input.replace(/\r/g, '').replace(/^WEBVTT.*$/m, '').split(/\n{2,}/)
  for (const block of blocks) {
    const lines = block.split('\n').map(line => line.trimEnd())
    const timeIndex = lines.findIndex(line => line.includes('-->'))
    if (timeIndex < 0) continue
    const timeLine = lines[timeIndex] ?? ''
    const [fromRaw, toRaw] = timeLine.split('-->')
    const start = parseStamp(fromRaw ?? '')
    const end = parseStamp((toRaw ?? '').trim().split(/\s+/)[0] ?? '')
    if (start === null || end === null || end <= start) continue
    const text = lines.slice(timeIndex + 1).join('\n').trim()
    if (!text) continue
    cues.push({ id: nextId(prefix), startSec: start, endSec: end, text })
  }
  return cues
}

/** 解析 YouTube SBV（`0:00:01.000,0:00:03.000` 起始/结束写在两行）。 */
export function parseSbv(input: string): CaptionCue[] {
  const cues: CaptionCue[] = []
  const lines = input.replace(/\r/g, '').split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(\d+:\d{2}:\d{2}\.\d{3}),(\d+:\d{2}:\d{2}\.\d{3})$/u.exec((lines[index] ?? '').trim())
    if (!match) continue
    const start = parseStamp(match[1] ?? '')
    const end = parseStamp(match[2] ?? '')
    const body: string[] = []
    let cursor = index + 1
    while (cursor < lines.length && (lines[cursor] ?? '').trim() !== '') {
      body.push((lines[cursor] ?? '').trim())
      cursor += 1
    }
    if (start !== null && end !== null && end > start && body.length) {
      cues.push({ id: nextId('sbv'), startSec: start, endSec: end, text: body.join('\n') })
    }
    index = cursor
  }
  return cues
}

/** 解析 TTML：读取 `<p begin end>` 内的文本（含多个 span 时拼接）。 */
export function parseTtml(input: string): CaptionCue[] {
  const cues: CaptionCue[] = []
  const pattern = /<p\b[^>]*\bbegin="([^"]+)"[^>]*\bend="([^"]+)"[^>]*>([\s\S]*?)<\/p>/gu
  for (const match of input.matchAll(pattern)) {
    const start = parseStamp(match[1] ?? '')
    const end = parseStamp(match[2] ?? '')
    const text = (match[3] ?? '').replace(/<[^>]+>/gu, '').replace(/&amp;/gu, '&').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').trim()
    if (start !== null && end !== null && end > start && text) cues.push({ id: nextId('ttml'), startSec: start, endSec: end, text })
  }
  return cues
}

/**
 * 解析 EBU STL（二进制）的文本时间码组（TTI 块）。
 *
 * 每个 TTI 是 128 字节：第 2 组（字幕组号）起偏移 5 的 3 字节入点、3 字节出点
 * （`HH MM SS FF`，帧率取 GSI 里的帧率，默认 25），第 9 组起 112 字节文本。
 * 文本中 `0x8A` 为换行，`0x8F` 之后是控制填充。
 */
export function parseStl(bytes: Uint8Array): CaptionCue[] {
  const cues: CaptionCue[] = []
  if (bytes.length < 1024 + 128) return cues
  const frameRate = Number(bytes[1023]) || 25 // GSI 块最后一字节：帧率
  const timecode = (offset: number): number => {
    const hh = bytes[offset] ?? 0
    const mm = bytes[offset + 1] ?? 0
    const ss = bytes[offset + 2] ?? 0
    const ff = bytes[offset + 3] ?? 0
    return hh * 3600 + mm * 60 + ss + ff / Math.max(1, frameRate)
  }
  for (let offset = 1024; offset + 128 <= bytes.length; offset += 128) {
    if (bytes[offset + 3] === 0xff) continue // 未使用的 TTI
    const start = timecode(offset + 5)
    const end = timecode(offset + 9)
    let text = ''
    for (let index = 0; index < 112; index += 1) {
      const byte = bytes[offset + 16 + index] ?? 0
      if (byte === 0x8f) break
      text += byte === 0x8a ? '\n' : byte >= 0x20 ? String.fromCharCode(byte) : ''
    }
    const clean = text.trim()
    if (end > start && clean) cues.push({ id: nextId('stl'), startSec: start, endSec: end, text: clean })
  }
  return cues
}

/** SCC 时间码：`HH:MM:SS:FF`（丢帧 29.97 常见），这里按非丢帧近似换算。 */
function sccTime(value: string, frameRate = 29.97): number | null {
  const match = /^(\d{2}):(\d{2}):(\d{2})[:;](\d{2})$/u.exec(value.trim())
  if (!match) return null
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / frameRate
}

/**
 * 解析 SCC（Scenarist Closed Caption）的时间行。
 *
 * CEA-608 的字符是奇偶校验编码的双字节流，需要 608 字符表才能还原，
 * 本模块不做解码：只提取每行入点，文本给出占位说明，供时间轴与 QC 参考。
 */
export function parseScc(input: string): CaptionCue[] {
  const cues: CaptionCue[] = []
  for (const line of input.replace(/\r/g, '').split('\n')) {
    const match = /^(\d{2}:\d{2}:\d{2}[:;]\d{2})\s+(.*)$/u.exec(line.trim())
    if (!match) continue
    const start = sccTime(match[1] ?? '')
    if (start === null) continue
    cues.push({ id: nextId('scc'), startSec: start, endSec: start + 2, text: '（SCC 字幕：需 CEA-608 解码）' })
  }
  return cues
}

/** 序列化为 SRT。 */
export function toSrt(cues: readonly CaptionCue[]): string {
  return cues.map((cue, index) => `${index + 1}\n${stamp(cue.startSec)} --> ${stamp(cue.endSec)}\n${cue.text.trim()}\n`).join('\n')
}

/** 序列化为 WebVTT。 */
export function toVtt(cues: readonly CaptionCue[]): string {
  const body = cues.map(cue => `${stamp(cue.startSec, '.')} --> ${stamp(cue.endSec, '.')}\n${cue.text.trim()}\n`).join('\n')
  return `WEBVTT\n\n${body}`
}

/** 序列化为 SBV。 */
export function toSbv(cues: readonly CaptionCue[]): string {
  const sbv = (seconds: number): string => {
    const total = Math.max(0, seconds)
    return `${Math.floor(total / 3600)}:${pad((total % 3600) / 60)}:${pad(total % 60)}.${pad(Math.round((total % 1) * 1000), 3)}`
  }
  return cues.map(cue => `${sbv(cue.startSec)},${sbv(cue.endSec)}\n${cue.text.trim()}\n`).join('\n')
}

/** 解析任意文本格式；`format` 省略时按内容嗅探。 */
export function parseCaptions(input: string, format?: CaptionFormat): CaptionCue[] {
  const chosen = format ?? sniff(input)
  if (chosen === 'ttml') return parseTtml(input)
  if (chosen === 'sbv') return parseSbv(input)
  if (chosen === 'scc') return parseScc(input)
  return parseCueBlocks(input, chosen)
}

function sniff(input: string): CaptionFormat {
  if (/<tt\b|<\?xml/iu.test(input.slice(0, 400))) return 'ttml'
  if (/^WEBVTT/iu.test(input.trimStart())) return 'vtt'
  if (/^\d+:\d{2}:\d{2}\.\d{3},\d+:\d{2}:\d{2}\.\d{3}$/mu.test(input)) return 'sbv'
  if (/^Scenarist_SCC/iu.test(input)) return 'scc'
  return 'srt'
}
