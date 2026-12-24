/**
 * 接触印样与概览图：把镜头或时间点抽成可看的图片网格，供「看图确认」使用。
 *
 * 只用 ffmpeg：每张印样是一次 select + scale + tile 的调用，长视频拆成多张，
 * 顺序编号；总图数与每张的格子数都有上限，超出时如实报告截断。
 *
 * @module reverse/pictures
 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Shot } from './contract.js'
import { ffmpeg } from './process.js'

/** 一张印样的列数（每格 320px 宽）。 */
export const SHEET_COLUMNS = 4
/** 每张印样最多的格子数。 */
export const MAX_TILES_PER_SHEET = 24
/** 最多生成的印样张数。 */
export const MAX_SHEETS = 10
/** 概览图最多采样数。 */
export const MAX_OVERVIEW_SAMPLES = 300

/** 印样结果。 */
export interface SheetResult {
  readonly files: readonly string[]
  readonly tileCount: number
  readonly shotCount: number
  /** 因上限被截断的镜头数。 */
  readonly skipped: number
}

/** 一次抽样的时间点。 */
export interface Sample {
  readonly time: number
  readonly label: string
}

/**
 * 规划镜头印样的取样：每镜取中点；长镜头（超过 3 秒）多取几格，让变化可见。
 * @param shots - 镜头表。
 * @param maxTiles - 总格子上限。
 * @returns 取样与是否截断。
 */
export function planShotSamples (shots: readonly Shot[], maxTiles = MAX_TILES_PER_SHEET * MAX_SHEETS): { samples: Sample[]; skipped: number } {
  const samples: Sample[] = []
  let skipped = 0
  for (const shot of shots) {
    const length = Math.max(0, shot.end - shot.start)
    const count = Math.max(1, Math.min(3, Math.ceil(length / 3)))
    for (let index = 0; index < count; index += 1) {
      if (samples.length >= maxTiles) { skipped += 1; continue }
      const time = shot.start + (length * (index + 0.5)) / count
      samples.push({ time, label: `#${String(shot.index)} ${time.toFixed(2)}s` })
    }
  }
  return { samples, skipped }
}

/**
 * 规划概览图取样：默认每秒一个，长视频变稀疏以保持总数有界。
 * @param duration - 时长（秒）。
 * @param samplesPerSecond - 每秒采样数。
 * @returns 取样时间、实际间隔与是否稀疏化。
 */
export function planOverviewSamples (duration: number, samplesPerSecond = 1): { times: number[]; step: number; sparsified: boolean } {
  const rate = Math.max(0.01, samplesPerSecond)
  const wanted = Math.max(1, Math.floor(duration * rate))
  const sparsified = wanted > MAX_OVERVIEW_SAMPLES
  const count = Math.min(wanted, MAX_OVERVIEW_SAMPLES)
  const step = duration / count
  return { times: Array.from({ length: count }, (_, index) => (index + 0.5) * step), step, sparsified }
}

/** 把时间点列表转成 ffmpeg 的 select 表达式（按时间窗口选帧）。 */
function selectExpression (times: readonly number[], window: number): string {
  const half = window / 2
  return times.map(time => `between(t,${Math.max(0, time - half).toFixed(3)},${(time + half).toFixed(3)})`).join('+')
}

/**
 * 按时间点生成图片网格。
 * @param media - 媒体文件。
 * @param times - 取样时间。
 * @param outDir - 输出目录（必须已存在或会被创建）。
 * @param options - 前缀、窗口宽度与列数。
 * @returns 生成的文件。
 */
export async function renderGrid (
  media: string,
  times: readonly number[],
  outDir: string,
  options: { readonly prefix: string; readonly window?: number; readonly columns?: number; readonly signal?: AbortSignal } = { prefix: 'sheet' },
): Promise<string[]> {
  if (times.length === 0) return []
  await mkdir(outDir, { recursive: true })
  const columns = Math.max(1, Math.min(8, options.columns ?? SHEET_COLUMNS))
  const rows = Math.ceil(times.length / columns)
  const window = Math.max(0.04, options.window ?? 0.2)
  const out = join(outDir, `${options.prefix}.jpg`)
  const filter = [
    `select='${selectExpression(times, window)}'`,
    'scale=320:-2',
    `tile=${String(columns)}x${String(rows)}`,
  ].join(',')
  await ffmpeg([
    '-v', 'error', '-i', media,
    '-vf', filter,
    '-frames:v', '1', '-q:v', '3', '-y', out,
  ], { ...options.signal === undefined ? {} : { signal: options.signal }, timeoutMs: 10 * 60_000 })
  return [out]
}

/**
 * 生成镜头接触印样，必要时拆成多张。
 * @param media - 媒体文件。
 * @param shots - 镜头表。
 * @param outDir - 输出目录。
 * @param options - 取消信号。
 * @returns 生成的文件与统计。
 */
export async function buildShotSheets (media: string, shots: readonly Shot[], outDir: string, options: { readonly signal?: AbortSignal } = {}): Promise<SheetResult> {
  const { samples, skipped } = planShotSamples(shots)
  const files: string[] = []
  for (let start = 0; start < samples.length && files.length < MAX_SHEETS; start += MAX_TILES_PER_SHEET) {
    const batch = samples.slice(start, start + MAX_TILES_PER_SHEET)
    const rendered = await renderGrid(media, batch.map(sample => sample.time), outDir, {
      prefix: files.length === 0 ? 'shots' : `shots-${String(files.length + 1)}`,
      ...options.signal === undefined ? {} : { signal: options.signal },
    })
    files.push(...rendered)
  }
  return { files, tileCount: samples.length, shotCount: shots.length, skipped }
}

/**
 * 生成概览图：每秒一帧（长视频稀疏化）。
 * @param media - 媒体文件。
 * @param duration - 时长（秒）。
 * @param outDir - 输出目录。
 * @param options - 每秒采样数与取消信号。
 * @returns 生成的文件、实际间隔与是否稀疏化。
 */
export async function buildOverviewSheet (media: string, duration: number, outDir: string, options: { readonly samplesPerSecond?: number; readonly signal?: AbortSignal } = {}): Promise<{ files: string[]; step: number; sparsified: boolean }> {
  const { times, step, sparsified } = planOverviewSamples(duration, options.samplesPerSecond ?? 1)
  const files: string[] = []
  for (let start = 0; start < times.length; start += MAX_TILES_PER_SHEET) {
    const batch = times.slice(start, start + MAX_TILES_PER_SHEET)
    const rendered = await renderGrid(media, batch, outDir, {
      prefix: files.length === 0 ? 'overview' : `overview-${String(files.length + 1)}`,
      window: Math.max(0.04, step * 0.5),
      ...options.signal === undefined ? {} : { signal: options.signal },
    })
    files.push(...rendered)
  }
  return { files, step, sparsified }
}

/**
 * 生成全片条形码：一列一帧的平均亮度，时间从左到右。
 * @param media - 媒体文件。
 * @param outDir - 输出目录。
 * @param options - 取消信号。
 * @returns 图片路径。
 */
export async function buildBarcode (media: string, outDir: string, options: { readonly signal?: AbortSignal } = {}): Promise<string> {
  await mkdir(outDir, { recursive: true })
  const out = join(outDir, 'barcode.png')
  // 每秒一帧、缩成 1 像素高，再横向拼成一条：亮度随时间的剖面。
  await ffmpeg([
    '-v', 'error', '-i', media,
    '-vf', 'fps=1,scale=1:1,tile=1x1:padding=0,format=gray',
    '-frames:v', '1', '-y', out,
  ], { ...options.signal === undefined ? {} : { signal: options.signal }, timeoutMs: 5 * 60_000 })
  return out
}
