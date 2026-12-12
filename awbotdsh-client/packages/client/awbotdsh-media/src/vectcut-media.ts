import { open, readFile, stat, type FileHandle } from 'node:fs/promises'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import type { ClipKind, MediaProbe } from './vectcut-types.js'

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'])
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus'])
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.avi', '.mkv', '.webm'])

export interface MediaProbeOverrides {
  readonly kind?: ClipKind | undefined
  readonly durationMs?: number | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
}

class FileReader {
  constructor(private readonly handle: FileHandle, readonly size: number) {}

  async bytes(position: number, length: number): Promise<Buffer> {
    const safePosition = Math.max(0, Math.min(position, this.size))
    const safeLength = Math.max(0, Math.min(length, this.size - safePosition))
    const buffer = Buffer.alloc(safeLength)
    if (safeLength === 0) return buffer
    const { bytesRead } = await this.handle.read(buffer, 0, safeLength, safePosition)
    return buffer.subarray(0, bytesRead)
  }
}

function uriLike(path: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(path)
}

export async function resolveLocalFile(raw: string): Promise<{ path: string; name: string; size: number }> {
  const text = (raw || '').trim()
  if (!text) throw new Error('请提供本地文件路径')
  if (uriLike(text)) throw new Error('只支持本机文件路径，不接受网址或网络地址')
  if (!isAbsolute(text)) throw new Error('请使用绝对路径；相对路径会随会话工作目录变化')
  const path = resolve(text)
  const info = await stat(path).catch(() => undefined)
  if (info === undefined || !info.isFile()) throw new Error(`本机文件不存在或不是文件：${path}`)
  return { path, name: basename(path), size: info.size }
}

export function inferClipKind(path: string, hint?: ClipKind): ClipKind {
  if (hint !== undefined) return hint
  const extension = extname(path).toLowerCase()
  if (IMAGE_EXTENSIONS.has(extension)) return 'image'
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio'
  if (VIDEO_EXTENSIONS.has(extension)) return 'video'
  throw new Error(`无法按扩展名判断 ${extension || '(无扩展名)'} 的素材类型，请显式指定 kind`)
}

interface Mp4Facts {
  durationUs: number
  width: number
  height: number
  hasVideo: boolean
  hasAudio: boolean
}

async function mp4Facts(reader: FileReader): Promise<Mp4Facts> {
  const facts: Mp4Facts = { durationUs: 0, width: 0, height: 0, hasVideo: false, hasAudio: false }
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl'])

  const walk = async (start: number, end: number, depth: number): Promise<void> => {
    if (depth > 6) return
    let position = start
    while (position + 8 <= end) {
      const header = await reader.bytes(position, 16)
      if (header.length < 8) return
      let size = header.readUInt32BE(0)
      const type = header.toString('ascii', 4, 8)
      let headerSize = 8
      if (size === 1) {
        if (header.length < 16) return
        const large = header.readBigUInt64BE(8)
        if (large > BigInt(Number.MAX_SAFE_INTEGER)) return
        size = Number(large)
        headerSize = 16
      } else if (size === 0) {
        size = end - position
      }
      if (!/^[\x20-\x7e]{4}$/.test(type) || size < headerSize) return
      const payloadStart = position + headerSize
      const payloadEnd = position + size
      if (payloadEnd > end || payloadEnd < payloadStart) return

      if (type === 'mvhd' || type === 'mdhd') {
        const payload = await reader.bytes(payloadStart, Math.min(40, payloadEnd - payloadStart))
        if (payload.length >= 20) {
          const version = payload[0]
          const timescale = version === 1 ? payload.readUInt32BE(20) : payload.readUInt32BE(12)
          const duration = version === 1 ? Number(payload.readBigUInt64BE(24)) : payload.readUInt32BE(16)
          if (timescale > 0 && duration > 0) facts.durationUs = Math.max(facts.durationUs, Math.round((duration / timescale) * 1_000_000))
        }
      } else if (type === 'tkhd' && payloadEnd - payloadStart >= 8) {
        const dimensions = await reader.bytes(payloadEnd - 8, 8)
        if (dimensions.length === 8) {
          facts.width = Math.max(facts.width, Math.round(dimensions.readUInt32BE(0) / 65_536))
          facts.height = Math.max(facts.height, Math.round(dimensions.readUInt32BE(4) / 65_536))
        }
      } else if (type === 'hdlr' && payloadEnd - payloadStart >= 12) {
        const handler = (await reader.bytes(payloadStart + 8, 4)).toString('ascii')
        if (handler === 'vide') facts.hasVideo = true
        if (handler === 'soun') facts.hasAudio = true
      }

      if (containers.has(type)) await walk(payloadStart, payloadEnd, depth + 1)
      position = payloadEnd
    }
  }

  await walk(0, reader.size, 0)
  return facts
}

async function wavDuration(reader: FileReader): Promise<number> {
  const header = await reader.bytes(0, 12)
  if (header.length < 12 || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') return 0
  let position = 12
  let byteRate = 0
  let dataSize = 0
  while (position + 8 <= reader.size) {
    const chunk = await reader.bytes(position, 8)
    if (chunk.length < 8) break
    const id = chunk.toString('ascii', 0, 4)
    const size = chunk.readUInt32LE(4)
    const payload = position + 8
    if (id === 'fmt ' && size >= 12) {
      const format = await reader.bytes(payload, Math.min(size, 16))
      if (format.length >= 12) byteRate = format.readUInt32LE(8)
    } else if (id === 'data') {
      dataSize = Math.min(size, reader.size - payload)
    }
    if (byteRate > 0 && dataSize > 0) break
    position = payload + size + (size % 2)
  }
  return byteRate > 0 && dataSize > 0 ? Math.round((dataSize / byteRate) * 1_000_000) : 0
}

const MP3_BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const MP3_BITRATES_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
const MP3_RATES: Readonly<Record<number, readonly number[]>> = {
  0: [44_100, 48_000, 32_000],
  2: [22_050, 24_000, 16_000],
  3: [11_025, 12_000, 8_000],
}

async function mp3Duration(reader: FileReader): Promise<number> {
  const prefix = await reader.bytes(0, Math.min(reader.size, 1024 * 1024))
  let start = 0
  if (prefix.length >= 10 && prefix.toString('ascii', 0, 3) === 'ID3') {
    const size = ((prefix.readUInt8(6) & 0x7f) << 21) | ((prefix.readUInt8(7) & 0x7f) << 14)
      | ((prefix.readUInt8(8) & 0x7f) << 7) | (prefix.readUInt8(9) & 0x7f)
    start = 10 + size
  }
  for (let position = Math.max(0, start); position + 4 <= prefix.length; position += 1) {
    const first = prefix.readUInt8(position)
    const second = prefix.readUInt8(position + 1)
    if (first !== 0xff || (second & 0xe0) !== 0xe0) continue
    const versionBits = (second >> 3) & 0x03
    const layerBits = (second >> 1) & 0x03
    if (versionBits === 1 || layerBits === 0) continue
    const third = prefix.readUInt8(position + 2)
    const bitrateIndex = (third >> 4) & 0x0f
    const rateIndex = (third >> 2) & 0x03
    const bitrates = versionBits === 3 ? MP3_BITRATES_V1_L3 : MP3_BITRATES_V2_L3
    const bitrate = bitrates[bitrateIndex] ?? 0
    const rate = MP3_RATES[versionBits]?.[rateIndex] ?? 0
    if (bitrate > 0 && rate > 0) return Math.round((((reader.size - position) * 8) / (bitrate * 1000)) * 1_000_000)
  }
  return 0
}

async function flacDuration(reader: FileReader): Promise<number> {
  const header = await reader.bytes(0, 42)
  if (header.length < 42 || header.toString('ascii', 0, 4) !== 'fLaC') return 0
  if ((header.readUInt8(4) & 0x7f) !== 0) return 0
  const packed = header.readBigUInt64BE(18)
  const sampleRate = Number(packed >> 44n)
  const totalSamples = Number(packed & ((1n << 36n) - 1n))
  return sampleRate > 0 && totalSamples > 0 ? Math.round((totalSamples / sampleRate) * 1_000_000) : 0
}

async function imageDimensions(reader: FileReader, extension: string): Promise<{ width: number; height: number }> {
  const header = await reader.bytes(0, Math.min(reader.size, 512 * 1024))
  if (header.length >= 24 && header.readUInt32BE(0) === 0x89504e47) {
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) }
  }
  if (header.length >= 10 && ['GIF87a', 'GIF89a'].includes(header.toString('ascii', 0, 6))) {
    return { width: header.readUInt16LE(6), height: header.readUInt16LE(8) }
  }
  if (header.length >= 30 && header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = header.toString('ascii', 12, 16)
    if (chunk === 'VP8X') {
      return { width: header.readUIntLE(24, 3) + 1, height: header.readUIntLE(27, 3) + 1 }
    }
    if (chunk === 'VP8L' && header[20] === 0x2f) {
      const bits = header.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    if (chunk === 'VP8 ') {
      return { width: header.readUInt16LE(26) & 0x3fff, height: header.readUInt16LE(28) & 0x3fff }
    }
  }
  if (header.length >= 26 && header.toString('ascii', 0, 2) === 'BM') {
    return { width: Math.abs(header.readInt32LE(18)), height: Math.abs(header.readInt32LE(22)) }
  }
  if (extension === '.jpg' || extension === '.jpeg' || header[0] === 0xff) {
    let position = 2
    while (position + 9 < header.length) {
      if (header[position] !== 0xff) { position += 1; continue }
      const marker = header[position + 1]
      if (marker === undefined || marker === 0xd8 || marker === 0xd9) { position += 2; continue }
      const size = header.readUInt16BE(position + 2)
      if (size < 2) break
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { width: header.readUInt16BE(position + 7), height: header.readUInt16BE(position + 5) }
      }
      position += 2 + size
    }
  }
  return { width: 0, height: 0 }
}

export async function probeMedia(
  rawPath: string,
  overrides: MediaProbeOverrides = {},
  signal?: AbortSignal,
): Promise<MediaProbe> {
  signal?.throwIfAborted()
  const file = await resolveLocalFile(rawPath)
  const kind = inferClipKind(file.path, overrides.kind)
  const extension = extname(file.path).toLowerCase()
  const handle = await open(file.path, 'r')
  try {
    const reader = new FileReader(handle, file.size)
    let durationUs = 0
    let durationSource: MediaProbe['durationSource'] = 'container'
    let width = 0
    let height = 0

    if (kind === 'image') {
      const dimensions = await imageDimensions(reader, extension)
      width = dimensions.width
      height = dimensions.height > 0 ? dimensions.height : 1080
      width = width > 0 ? width : 1920
      durationSource = 'still'
    } else {
      if (extension === '.wav') durationUs = await wavDuration(reader)
      else if (extension === '.mp3') durationUs = await mp3Duration(reader)
      else if (extension === '.flac') durationUs = await flacDuration(reader)
      else {
        const facts = await mp4Facts(reader)
        durationUs = facts.durationUs
        if (kind === 'video') {
          width = facts.width
          height = facts.height
          if (!facts.hasVideo) throw new Error('该文件没有视频轨道；需要图片或音频时请显式指定 kind')
        } else if (facts.hasVideo) {
          throw new Error('音频素材不能是带视频轨道的文件')
        }
      }
      if (durationUs <= 0) durationSource = 'estimated'
    }

    const providedDuration = Number(overrides.durationMs)
    if (Number.isFinite(providedDuration) && providedDuration > 0) {
      durationUs = Math.round(providedDuration * 1000)
      durationSource = kind === 'image' ? 'still' : 'provided'
    }
    if (Number.isFinite(Number(overrides.width)) && Number(overrides.width) > 0) width = Math.round(Number(overrides.width))
    if (Number.isFinite(Number(overrides.height)) && Number(overrides.height) > 0) height = Math.round(Number(overrides.height))

    if (kind !== 'image' && durationUs <= 0) {
      throw new Error('无法从文件容器读取时长；请通过 durationMs 提供素材时长')
    }
    return {
      path: file.path,
      name: file.name,
      kind,
      durationUs: kind === 'image' ? 0 : durationUs,
      width: Math.max(0, width),
      height: Math.max(0, height),
      size: file.size,
      durationSource,
    }
  } finally {
    await handle.close()
  }
}

export interface SubtitleCue {
  readonly startUs: number
  readonly durationUs: number
  readonly text: string
}

function subtitleTimestamp(value: string): number {
  const match = /^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(value.trim())
  if (match === null) throw new Error(`字幕时间戳无效：${value}`)
  const [, hours, minutes, seconds, fraction] = match
  const milliseconds = Number((fraction ?? '').padEnd(3, '0').slice(0, 3))
  return ((Number(hours) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1_000_000 + milliseconds * 1000
}

export function parseSubtitleText(raw: string): SubtitleCue[] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()
  if (!text) return []
  const cues: SubtitleCue[] = []
  for (const block of text.split(/\n{2,}/)) {
    const lines = block.split('\n').filter(line => line.trim() !== '')
    const timingIndex = lines.findIndex(line => line.includes('-->'))
    if (timingIndex < 0) continue
    const [startText, endText] = (lines[timingIndex] ?? '').split('-->').map(part => part.trim().split(/\s+/)[0] ?? '')
    if (!startText || !endText) continue
    const startUs = subtitleTimestamp(startText)
    const endUs = subtitleTimestamp(endText)
    const content = lines.slice(timingIndex + 1).join('\n').trim()
    if (endUs <= startUs || !content) continue
    cues.push({ startUs, durationUs: endUs - startUs, text: content })
  }
  if (cues.length === 0) throw new Error('字幕文件中没有可用条目；支持 SRT/VTT 时间轴')
  return cues
}

export async function readSubtitleFile(path: string): Promise<SubtitleCue[]> {
  const file = await resolveLocalFile(path)
  return parseSubtitleText(await readFile(file.path, 'utf8'))
}
