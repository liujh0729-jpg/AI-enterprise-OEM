/**
 * 画面与声音的「完成度」统计：不看内容，只看做得多成熟。
 *
 * 与上游 reav 的 finish 同一思路：留白/平坦占比、用色数、静止占比、频谱分布、
 * 声场宽度与峰值因数。所有数值都来自解码后的帧与样本，不放任何判断性结论。
 *
 * @module reverse/finish
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EvidenceDir } from './evidence-dir.js'
import { GREY_HEIGHT, GREY_WIDTH, round, splitGreyFrames } from './measure.js'
import { decodeF32, energyEnvelope } from './audio.js'
import { ffmpeg as runFfmpeg, type ProcessOptions } from './process.js'

/** 画面完成度。 */
export interface PictureFinish {
  /** 近黑或近白像素占比（留白）。 */
  readonly shadedShare: number
  /** 平坦色块占比：与相邻像素差小于阈值的像素。 */
  readonly flatShare: number
  /** 不同颜色数（量化到 5 位）。 */
  readonly colorCount: number
  /** 帧间变化小于阈值的帧占比（静止）。 */
  readonly stillShare: number
}

/** 声音完成度。 */
export interface SoundFinish {
  /** 低频/中频/高频三段能量占比（0–1，和为 1）。 */
  readonly bands: readonly [number, number, number]
  /** 立体声宽度：side/mid 能量比（dB）；单声道为 null。 */
  readonly sideToMidDb: number | null
  /** 峰值因数（dB）：峰值与 RMS 之比。 */
  readonly crestDb: number | null
}

/** 一帧的解码结果（RGB24）。 */
export interface RgbFrame {
  readonly width: number
  readonly height: number
  /** 每像素三个字节。 */
  readonly data: Uint8Array
}

/**
 * 统计一帧画面的留白、平坦与用色。
 * @param frame - RGB 帧。
 * @returns 该帧的统计。
 */
export function pictureStats (frame: RgbFrame): { shaded: number; flat: number; colors: number } {
  const { width, height, data } = frame
  const total = width * height
  let shaded = 0
  let flat = 0
  const colors = new Set<number>()
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 3
      const r = data[at] ?? 0
      const g = data[at + 1] ?? 0
      const b = data[at + 2] ?? 0
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
      if (luma < 24 || luma > 231) shaded += 1
      // 量化到 5 位（每通道 8 档）再用色数。
      colors.add(((r >> 5) << 10) | ((g >> 5) << 5) | (b >> 5))
      if (x + 1 < width) {
        const next = at + 3
        if (Math.abs(r - (data[next] ?? 0)) + Math.abs(g - (data[next + 1] ?? 0)) + Math.abs(b - (data[next + 2] ?? 0)) < 6) flat += 1
      }
    }
  }
  return { shaded: shaded / (total || 1), flat: flat / (total || 1), colors: colors.size }
}

/** 一帧平均绝对差（0–255）。 */
function frameDelta (previous: Uint8Array, current: Uint8Array): number {
  if (previous.length !== current.length || current.length === 0) return 0
  let sum = 0
  for (let i = 0; i < current.length; i += 1) sum += Math.abs((current[i] ?? 0) - (previous[i] ?? 0))
  return sum / current.length
}

/**
 * 汇总多帧的完成度：留白与平坦取平均，用色取最大，静止按帧间差统计。
 * @param frames - 解码出的若干帧。
 * @returns 画面完成度。
 */
export function aggregatePictureFinish (frames: readonly RgbFrame[]): PictureFinish {
  if (frames.length === 0) return { shadedShare: 0, flatShare: 0, colorCount: 0, stillShare: 0 }
  let shaded = 0
  let flat = 0
  let colors = 0
  let still = 0
  for (let index = 0; index < frames.length; index += 1) {
    const stats = pictureStats(frames[index] as RgbFrame)
    shaded += stats.shaded
    flat += stats.flat
    colors = Math.max(colors, stats.colors)
    if (index > 0 && frameDelta((frames[index - 1] as RgbFrame).data, (frames[index] as RgbFrame).data) < 2) still += 1
  }
  return {
    shadedShare: round(shaded / frames.length, 4),
    flatShare: round(flat / frames.length, 4),
    colorCount: colors,
    stillShare: frames.length > 1 ? round(still / (frames.length - 1), 4) : 0,
  }
}

/** 简单的离散傅里叶变换能量（不需要依赖库；输入已下采样到短窗）。 */
function bandEnergies (samples: Float32Array, rate: number): [number, number, number] {
  const size = Math.min(samples.length, 2_048)
  if (size < 32 || rate <= 0) return [0, 0, 0]
  const window = samples.subarray(0, size)
  const low = Math.floor((300 / rate) * size)
  const mid = Math.floor((3_000 / rate) * size)
  const bands: [number, number, number] = [0, 0, 0]
  // 按段求零交叉与均方能量的近似：低频看节拍/长波，中频看语音，高频看齿音。
  for (let bin = 1; bin < size / 2; bin += 1) {
    let re = 0
    let im = 0
    for (let index = 0; index < size; index += 1) {
      const angle = (2 * Math.PI * bin * index) / size
      const value = window[index] ?? 0
      re += value * Math.cos(angle)
      im -= value * Math.sin(angle)
    }
    const power = (re * re + im * im) / size
    const binHz = (bin * rate) / size
    if (binHz < 300) bands[0] += power
    else if (binHz < 3_000) bands[1] += power
    else bands[2] += power
  }
  void low
  void mid
  const total = bands[0] + bands[1] + bands[2]
  return total > 0 ? [round(bands[0] / total, 4), round(bands[1] / total, 4), round(bands[2] / total, 4)] : [0, 0, 0]
}

/**
 * 汇总声音完成度：频段分布、立体声宽度与峰值因数。
 * @param left - 左声道样本。
 * @param right - 右声道样本（单声道时省略）。
 * @param rate - 采样率。
 */
export function soundFinish (left: Float32Array, right?: Float32Array, rate = 48_000): SoundFinish {
  const bands = bandEnergies(left, rate)
  let sideToMidDb: number | null = null
  if (right !== undefined && right.length === left.length && left.length > 0) {
    let mid = 0
    let side = 0
    for (let i = 0; i < left.length; i += 1) {
      const m = ((left[i] ?? 0) + (right[i] ?? 0)) / 2
      const s = ((left[i] ?? 0) - (right[i] ?? 0)) / 2
      mid += m * m
      side += s * s
    }
    // 完全反相时 mid 恰好为 0：这是最宽的声场，记上限而不是当作“没有”。
    sideToMidDb = side > 0 ? round(10 * Math.log10(side / Math.max(mid, 1e-12)), 2) : -60
  }
  let peak = 0
  let energy = 0
  for (let i = 0; i < left.length; i += 1) {
    const value = left[i] ?? 0
    peak = Math.max(peak, Math.abs(value))
    energy += value * value
  }
  const rms = left.length > 0 ? Math.sqrt(energy / left.length) : 0
  const crestDb = peak > 0 && rms > 0 ? round(20 * Math.log10(peak / rms), 2) : null
  return { bands, sideToMidDb, crestDb }
}

/** 完成度测量的依赖（测试注入）。 */
export interface FinishDeps {
  readonly ffmpeg: typeof runFfmpeg
}

/** 完成度结果。 */
export interface FinishMeasure {
  readonly picture: PictureFinish
  readonly sound?: SoundFinish
}

/**
 * 测量一个媒体的完成度并写入 E/finish.json。
 * @param evidence - 已打开的 E。
 * @param mediaFile - 媒体文件。
 * @param frameCount - 抽样帧数（默认 12；越多越慢）。
 * @param options - 取消、超时与依赖。
 * @returns 画面（与声音）完成度。
 */
export async function measureFinish (
  evidence: EvidenceDir,
  mediaFile: string,
  frameCount = 12,
  options: { readonly signal?: AbortSignal; readonly timeoutMs?: number; readonly deps?: Partial<FinishDeps> } = {},
): Promise<FinishMeasure> {
  const ffmpeg = options.deps?.ffmpeg ?? runFfmpeg
  const processOptions: ProcessOptions = {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  }
  const temp = await mkdtemp(join(tmpdir(), 'awbotdsh-reverse-finish-'))
  try {
    // 抽样：每帧缩到 64×36 RGB，按时长均匀取样。
    const framePath = join(temp, 'frames.rgb')
    const count = Math.max(2, Math.min(60, Math.round(frameCount)))
    await ffmpeg(['-v', 'error', '-i', mediaFile, '-vf', `fps=1,scale=${GREY_WIDTH}:${GREY_HEIGHT},format=rgb24`, '-frames:v', String(count), '-f', 'rawvideo', '-y', framePath], processOptions)
    const raw = new Uint8Array(await readFile(framePath))
    const frameSize = GREY_WIDTH * GREY_HEIGHT * 3
    const frames: RgbFrame[] = []
    for (let offset = 0; offset + frameSize <= raw.length; offset += frameSize) {
      frames.push({ width: GREY_WIDTH, height: GREY_HEIGHT, data: raw.subarray(offset, offset + frameSize) })
    }
    const picture = aggregatePictureFinish(frames)

    let sound: SoundFinish | undefined
    const audioPath = join(temp, 'audio.f32')
    const decoded = await ffmpeg(['-v', 'error', '-i', mediaFile, '-map', '0:a:0?', '-ac', '2', '-ar', '48000', '-t', '30', '-f', 'f32le', '-y', audioPath], processOptions).then(() => true, () => false)
    if (decoded) {
      const bytes = new Uint8Array(await readFile(audioPath).catch(() => new Uint8Array()))
      if (bytes.length > 0) {
        const interleaved = decodeF32(bytes, 2)
        // decodeF32 已把声道平均；这里为了统计声场重新拆开。
        const left = new Float32Array(Math.floor(bytes.length / 8))
        const right = new Float32Array(left.length)
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        for (let i = 0; i < left.length; i += 1) {
          left[i] = view.getFloat32(i * 8, true)
          right[i] = view.getFloat32(i * 8 + 4, true)
        }
        void interleaved
        sound = soundFinish(left, right)
      }
    }
    const finish: FinishMeasure = { picture, ...sound === undefined ? {} : { sound } }
    await evidence.writeJson('finish', finish)
    return finish
  } finally {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** 供测试与摘要复用：把灰帧字节切成帧（与 measure 同一约定）。 */
export function greyFrames (raw: Uint8Array): Uint8Array[] {
  return splitGreyFrames(raw)
}

/** 供测试：一段样本的能量包络（复用 audio 的实现，保证口径一致）。 */
export function envelopeOf (samples: Float32Array): number[] {
  return energyEnvelope(samples)
}
