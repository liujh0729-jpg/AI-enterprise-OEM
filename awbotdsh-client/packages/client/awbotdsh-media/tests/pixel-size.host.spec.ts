/**
 * 像素回读只依赖产物自身：图片读文件头（PNG/JPEG/WebP），视频用 ffprobe；
 * 探测失败必须降级为 null，绝不让生成流程失败。
 */
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  imagePixelSize,
  imageSizeOfBytes,
  mediaPixelSize,
  recordProjectPixelSizes,
  videoPixelSize,
} from '../src/media/pixel-size.js'
import { defaultEpisodeStages, defaultProjectStages, type ProjectState } from '../src/types.js'

/** Minimal PNG header: signature + IHDR length/type + width/height. */
function pngHeader(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33)
  bytes.writeUInt32BE(0x89504e47, 0)
  bytes.writeUInt32BE(0x0d0a1a0a, 4)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'latin1')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  bytes[24] = 8
  bytes[25] = 6
  return bytes
}

/** JPEG: SOI, an APP0 segment to skip, then an SOF0 carrying the size. */
function jpegHeader(width: number, height: number): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]),
    Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff]),
    Buffer.alloc(17),
  ])
}

/** WebP VP8X (extended) header with a 24-bit canvas size. */
function webpVp8x(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(30)
  bytes.write('RIFF', 0, 'latin1')
  bytes.writeUInt32LE(22, 4)
  bytes.write('WEBP', 8, 'latin1')
  bytes.write('VP8X', 12, 'latin1')
  bytes.writeUInt32LE(10, 16)
  bytes.writeUIntLE(width - 1, 24, 3)
  bytes.writeUIntLE(height - 1, 27, 3)
  return bytes
}

/** WebP lossy (VP8 ) key frame header. */
function webpVp8(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(30)
  bytes.write('RIFF', 0, 'latin1')
  bytes.writeUInt32LE(22, 4)
  bytes.write('WEBP', 8, 'latin1')
  bytes.write('VP8 ', 12, 'latin1')
  bytes.writeUInt32LE(10, 16)
  bytes.writeUInt8(0x9d, 23)
  bytes.writeUInt8(0x01, 24)
  bytes.writeUInt8(0x2a, 25)
  bytes.writeUInt16LE(width, 26)
  bytes.writeUInt16LE(height, 28)
  return bytes
}

/** WebP lossless (VP8L) header with 14-bit width/height minus one. */
function webpVp8l(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(30)
  bytes.write('RIFF', 0, 'latin1')
  bytes.writeUInt32LE(22, 4)
  bytes.write('WEBP', 8, 'latin1')
  bytes.write('VP8L', 12, 'latin1')
  bytes.writeUInt32LE(10, 16)
  bytes.writeUInt8(0x2f, 20)
  bytes.writeUInt32LE((width - 1) | ((height - 1) << 14), 21)
  return bytes
}

function project(): ProjectState {
  return {
    version: 2,
    schemaVersion: 1,
    id: 'proj',
    title: '示例',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sourceFile: 'source.md',
    sourceChars: 10,
    style: { aspectRatio: '9:16', targetEpisodes: 1, targetBeats: 1, genre: '悬疑', tone: '冷' },
    stages: defaultProjectStages(),
    bible: null,
    chapters: [],
    characters: [{ name: '甲', aliases: [], role: '主角', age: '20', appearance: '', personality: '', facePrompt: '', portraitPrompt: '', voiceHint: '', portraitFile: 'characters/jia.png' }],
    scenes: [{ name: '街', description: '', imagePrompt: '', reversePrompt: '', imageFile: 'scenes/street.png' }],
    props: [],
    episodes: [{
      index: 1,
      title: '第一集',
      summary: '',
      hook: '',
      keyEvents: [],
      story: '',
      beats: [{
        index: 1, title: '开场', scene: '街', characters: ['甲'], action: '', dialogue: [], narration: '',
        imagePrompt: '', videoPrompt: '', durationSec: 5, frameFile: 'ep001/frames/beat_001.png', videoFile: 'ep001/videos/beat_001.mp4',
      }],
      stages: defaultEpisodeStages(),
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }],
  }
}

describe('image header size readback', () => {
  it('reads PNG, JPEG and every WebP layout from the header', () => {
    expect(imageSizeOfBytes(pngHeader(1024, 1536))).toEqual({ width: 1024, height: 1536 })
    expect(imageSizeOfBytes(jpegHeader(720, 1280))).toEqual({ width: 720, height: 1280 })
    expect(imageSizeOfBytes(webpVp8x(2048, 1152))).toEqual({ width: 2048, height: 1152 })
    expect(imageSizeOfBytes(webpVp8(640, 480))).toEqual({ width: 640, height: 480 })
    expect(imageSizeOfBytes(webpVp8l(333, 222))).toEqual({ width: 333, height: 222 })
  })

  it('returns null for unknown or truncated data instead of guessing', () => {
    expect(imageSizeOfBytes(Buffer.from('not an image at all'))).toBeNull()
    expect(imageSizeOfBytes(pngHeader(0, 0))).toBeNull()
    expect(imageSizeOfBytes(pngHeader(512, 512).subarray(0, 10))).toBeNull()
    // SOF 之前遇到 SOS：头部信息不再可信。
    expect(imageSizeOfBytes(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]))).toBeNull()
  })

  it('reads a real file and treats unknown extensions as unprobed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-pixel-'))
    const file = join(root, 'a.png')
    await writeFile(file, pngHeader(1080, 1920))
    expect(await imagePixelSize(file)).toEqual({ width: 1080, height: 1920 })
    expect(await mediaPixelSize(join(root, 'a.txt'))).toBeNull()
  })
})

describe('video size readback', () => {
  it('degrades to null when ffprobe is unavailable or the file is not a video', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-pixel-video-'))
    const missing = join(root, 'missing.mp4')
    // ffprobe 不在 PATH 或文件损坏都只回 null，不抛错。
    expect(await videoPixelSize(missing, { timeoutMs: 5_000 })).toBeNull()
    await writeFile(missing, Buffer.from('definitely not a video'))
    expect(await videoPixelSize(missing, { timeoutMs: 5_000 })).toBeNull()
    expect(await mediaPixelSize(missing)).toBeNull()
  })
})

describe('project size backfill', () => {
  it('writes image sizes back into beat, character and scene fields', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-workspace-'))
    await mkdir(join(workspace, 'proj', 'characters'), { recursive: true })
    await mkdir(join(workspace, 'proj', 'scenes'), { recursive: true })
    await mkdir(join(workspace, 'proj', 'ep001', 'frames'), { recursive: true })
    await writeFile(join(workspace, 'proj', 'characters', 'jia.png'), pngHeader(1024, 1536))
    await writeFile(join(workspace, 'proj', 'scenes', 'street.png'), jpegHeader(1280, 720))
    await writeFile(join(workspace, 'proj', 'ep001', 'frames', 'beat_001.png'), webpVp8x(1080, 1920))

    const state = project()
    // 视频文件不存在：该条只跳过，图片仍然写入。
    const updated = await recordProjectPixelSizes(workspace, state)

    expect(updated).toBe(3)
    expect(state.characters[0]).toMatchObject({ width: 1024, height: 1536 })
    expect(state.scenes[0]).toMatchObject({ width: 1280, height: 720 })
    expect(state.episodes[0]?.beats[0]).toMatchObject({ frameWidth: 1080, frameHeight: 1920 })
    expect(state.episodes[0]?.beats[0]?.videoWidth).toBeUndefined()

    // 已记录尺寸默认跳过；force 时重新回读。
    expect(await recordProjectPixelSizes(workspace, state)).toBe(0)
    expect(await recordProjectPixelSizes(workspace, state, { force: true })).toBe(3)
  })
})
