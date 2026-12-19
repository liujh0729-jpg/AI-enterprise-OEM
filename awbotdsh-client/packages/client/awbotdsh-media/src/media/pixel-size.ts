/**
 * 生成结果的像素回读：图片只解析文件头，视频用本机 ffprobe。
 *
 * 只读取产物自身携带的事实（PNG/JPEG/WebP 头、ffprobe 输出），不从模型
 * 元数据推断尺寸；探测失败返回 `null`，调用方只记日志，不影响生成。
 *
 * @module pixel-size
 */

import { spawn } from 'node:child_process'
import { open } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { projectDir } from '../store.js'
import type { ProjectState } from '../types.js'

/** 产物的像素尺寸；宽高都为正整数。 */
export interface PixelSize {
  readonly width: number
  readonly height: number
}

/** 图片头最多需要读取的字节数：JPEG 在 SOF 之前可能带较大的 APP 段。 */
const IMAGE_HEAD_BYTES = 256 * 1024

/** ffprobe 单次探测的默认超时；超时按探测失败处理。 */
const FFPROBE_TIMEOUT_MS = 10_000

const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.flv', '.wmv'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp'])

function positive(width: number, height: number): PixelSize | null {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? { width, height }
    : null
}

/**
 * 从 PNG 头读尺寸（IHDR 固定位于签名之后）。
 * @param bytes - 文件开头的字节。
 * @returns 尺寸；不是 PNG 或头被截断时为 null。
 */
function pngSize(bytes: Buffer): PixelSize | null {
  if (bytes.length < 24) return null
  if (bytes.readUInt32BE(0) !== 0x89504e47 || bytes.readUInt32BE(4) !== 0x0d0a1a0a) return null
  if (bytes.toString('latin1', 12, 16) !== 'IHDR') return null
  return positive(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
}

/**
 * 从 JPEG 段序列里找第一个 SOF 段读尺寸；APP/DQT 等段按长度跳过。
 * @param bytes - 文件开头的字节。
 * @returns 尺寸；不是 JPEG、在 SOF 之前截断或先遇到 SOS 时为 null。
 */
function jpegSize(bytes: Buffer): PixelSize | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset = 2
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1
      continue
    }
    const marker = bytes[offset + 1]
    if (marker === undefined) return null
    // 填充字节与无长度的独立标记直接跳过。
    if (marker === 0xff) {
      offset += 1
      continue
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    if (marker === 0xd9 || marker === 0xda) return null
    const length = bytes.readUInt16BE(offset + 2)
    if (length < 2) return null
    const isSof = marker >= 0xc0 && marker <= 0xcf
      && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof) {
      if (offset + 9 > bytes.length) return null
      // 段内偏移：精度 1 字节、高度 2 字节、宽度 2 字节。
      return positive(bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5))
    }
    offset += 2 + length
  }
  return null
}

/**
 * 从 WebP 的 VP8 / VP8L / VP8X 块读画布尺寸。
 * @param bytes - 文件开头的字节。
 * @returns 尺寸；不是 WebP 或块被截断时为 null。
 */
function webpSize(bytes: Buffer): PixelSize | null {
  if (bytes.length < 30) return null
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP') return null
  const chunk = bytes.toString('latin1', 12, 16)
  if (chunk === 'VP8X') {
    const width = 1 + (bytes.readUInt8(24) | (bytes.readUInt8(25) << 8) | (bytes.readUInt8(26) << 16))
    const height = 1 + (bytes.readUInt8(27) | (bytes.readUInt8(28) << 8) | (bytes.readUInt8(29) << 16))
    return positive(width, height)
  }
  if (chunk === 'VP8 ') {
    if (bytes.readUInt8(23) !== 0x9d || bytes.readUInt8(24) !== 0x01 || bytes.readUInt8(25) !== 0x2a) return null
    return positive(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff)
  }
  if (chunk === 'VP8L') {
    if (bytes.readUInt8(20) !== 0x2f) return null
    const bits = bytes.readUInt32LE(21)
    return positive((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
  }
  return null
}

/**
 * 从文件头字节解析 PNG/JPEG/WebP 尺寸。
 * @param bytes - 文件开头的字节。
 * @returns 尺寸；不是这三种格式或头不完整时为 null。
 */
export function imageSizeOfBytes(bytes: Buffer): PixelSize | null {
  return pngSize(bytes) ?? jpegSize(bytes) ?? webpSize(bytes)
}

/**
 * 读图片文件头得到尺寸，不加载整张图片。
 * @param file - 图片绝对路径。
 * @returns PNG/JPEG/WebP 的尺寸；其他格式或读取失败时为 null。
 */
export async function imagePixelSize(file: string): Promise<PixelSize | null> {
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(IMAGE_HEAD_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, IMAGE_HEAD_BYTES, 0)
    return imageSizeOfBytes(buffer.subarray(0, bytesRead))
  } finally {
    await handle.close().catch(() => undefined)
  }
}

/**
 * 用本机 ffprobe 读视频首个视频流的尺寸。
 *
 * ffprobe 不在 PATH、超时、文件损坏或输出无法解析时都返回 null；调用方据此
 * 跳过尺寸回读而不是让生成失败。
 * @param file - 视频绝对路径。
 * @param options - 可选的超时；默认 10 秒。
 * @returns 视频尺寸；任何失败情形为 null。
 */
export function videoPixelSize(file: string, options: { timeoutMs?: number } = {}): Promise<PixelSize | null> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value: PixelSize | null): void => {
      if (settled) return
      settled = true
      resolve(value)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn('ffprobe', [
        '-v', 'error',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height',
        '-of', 'json',
        file,
      ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      finish(null)
      return
    }
    const timer = setTimeout(() => {
      child.kill()
      finish(null)
    }, options.timeoutMs ?? FFPROBE_TIMEOUT_MS)
    let output = ''
    child.stdout?.on('data', (chunk) => { output += String(chunk) })
    child.on('error', () => {
      clearTimeout(timer)
      finish(null)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        finish(null)
        return
      }
      try {
        const parsed = JSON.parse(output) as { streams?: Array<{ width?: unknown; height?: unknown }> }
        const stream = parsed.streams?.[0]
        const width = Number(stream?.width)
        const height = Number(stream?.height)
        finish(positive(width, height))
      } catch {
        finish(null)
      }
    })
  })
}

/**
 * 按扩展名选择图片头解析或 ffprobe；未知扩展名不探测。
 * @param file - 产物绝对路径。
 * @returns 尺寸；格式不认识或探测失败时为 null。
 */
export async function mediaPixelSize(file: string): Promise<PixelSize | null> {
  const ext = extname(file).toLowerCase()
  if (IMAGE_EXTENSIONS.has(ext)) return imagePixelSize(file)
  if (VIDEO_EXTENSIONS.has(ext)) return videoPixelSize(file)
  return null
}

interface SizeTarget {
  readonly file: string
  readonly set: (size: PixelSize) => void
}

/**
 * 把 beat/角色/场景已生成产物的尺寸写回对应的可选宽高字段。
 *
 * 已记录尺寸的条目默认跳过，`force` 时重新回读（重新生成会换产物文件）。
 * 单个产物探测失败只跳过自身，不影响其他条目；本函数不写盘，由调用方保存项目。
 * @param workspaceDir - 创作工作区根目录。
 * @param project - 已加载的项目状态，函数就地更新宽高字段。
 * @param options - `force` 时重新回读已记录尺寸。
 * @returns 回读成功并更新过的条目数量。
 */
export async function recordProjectPixelSizes(
  workspaceDir: string,
  project: ProjectState,
  options: { force?: boolean } = {},
): Promise<number> {
  const root = projectDir(workspaceDir, project.id)
  const targets: SizeTarget[] = []
  const add = (
    file: string | undefined,
    width: number | undefined,
    height: number | undefined,
    set: (size: PixelSize) => void,
  ): void => {
    if (!file) return
    if (options.force !== true && width !== undefined && height !== undefined) return
    targets.push({ file, set })
  }
  for (const character of project.characters) {
    add(character.portraitFile, character.width, character.height, (size) => {
      character.width = size.width
      character.height = size.height
    })
  }
  for (const scene of project.scenes) {
    add(scene.imageFile, scene.width, scene.height, (size) => {
      scene.width = size.width
      scene.height = size.height
    })
  }
  for (const episode of project.episodes) {
    for (const beat of episode.beats) {
      add(beat.frameFile, beat.frameWidth, beat.frameHeight, (size) => {
        beat.frameWidth = size.width
        beat.frameHeight = size.height
      })
      add(beat.videoFile, beat.videoWidth, beat.videoHeight, (size) => {
        beat.videoWidth = size.width
        beat.videoHeight = size.height
      })
    }
  }
  if (targets.length === 0) return 0
  let updated = 0
  let cursor = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor
      cursor += 1
      const target = targets[index]
      if (target === undefined) return
      const file = join(root, target.file)
      const within = relative(resolve(root), resolve(file))
      if (within === '' || within.startsWith('..') || isAbsolute(within)) continue
      const size = await mediaPixelSize(file).catch(() => null)
      if (size === null) continue
      target.set(size)
      updated += 1
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, targets.length) }, worker))
  return updated
}
