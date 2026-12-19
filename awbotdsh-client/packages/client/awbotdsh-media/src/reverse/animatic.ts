/**
 * 动画分镜（animatic）：把配方渲染成一版扁平色块的“预演片”，用于在花钱生成前
 * 检验节奏、卡拍与镜头时长。
 *
 * 先规划（纯函数，可测试）：每个镜头一块纯色，节拍处一声短促点击叠在低音上，
 * 文本卡在支持 drawtext 时才画，被规划的静音段是真的静音，整体响度对齐目标。
 * 规划阶段就拒绝两类必然失败的分镜：文本卡每秒超过 3 个词，以及相邻两镜亮度
 * 太接近（检测器根本看不见那个切点）。
 *
 * @module reverse/animatic
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Recipe } from './contract.js'
import { quoteFilterPath } from '../media/filter-escape.js'
import { ffmpeg, runProcess } from './process.js'

/** 一张文本卡。 */
export interface AnimaticCard {
  readonly start: number
  readonly end: number
  readonly text: string
}

/** 规划参数。 */
export interface AnimaticPlanInput {
  readonly recipe: Recipe
  /** 节拍时间（秒），来自参考片或配方。 */
  readonly beats?: readonly number[]
  /** 文本卡。 */
  readonly cards?: readonly AnimaticCard[]
  /** 必须保持真实的静音段。 */
  readonly silences?: ReadonlyArray<{ readonly start: number; readonly end: number }>
  /** 目标响度（LUFS），默认 -14。 */
  readonly loudnessLufs?: number
  /** 逐镜颜色（十六进制）；省略时用内置调色板循环。 */
  readonly colors?: readonly string[]
}

/** 一个镜头的规划结果。 */
export interface AnimaticShot {
  readonly index: number
  readonly start: number
  readonly end: number
  /** 纯色的十六进制颜色。 */
  readonly color: string
  /** 该镜头的亮度（0–1）。 */
  readonly brightness: number
}

/** 协议：规划成功时的全部分支。 */
export interface AnimaticPlanReady {
  readonly ok: true
  readonly duration: number
  readonly shots: readonly AnimaticShot[]
  readonly cards: readonly AnimaticCard[]
  readonly beats: readonly number[]
  readonly silences: ReadonlyArray<{ readonly start: number; readonly end: number }>
  readonly loudnessLufs: number
  readonly needsDrawtext: boolean
}

/** 规划结果：可渲染的镜头表，或拒绝原因。 */
export type AnimaticPlan = AnimaticPlanReady | { readonly ok: false; readonly refusals: readonly string[] }

/** 一组有辨识度、亮度分布均匀的颜色（暗到亮交替，保证相邻镜必有亮度差）。 */
const PALETTE = ['#1e293b', '#e2e8f0', '#7c3aed', '#d97706', '#0f766e', '#f472b6', '#365314', '#fde68a']

/** 相邻两镜最小亮度差：低于它切点对检测器不可见。 */
const MIN_BRIGHTNESS_GAP = 0.08

/** 文本卡最大语速（词/秒）。 */
const MAX_CARD_WORDS_PER_SECOND = 3

/** 颜色的相对亮度（WCAG 公式，0–1）。 */
export function brightnessOf (hex: string): number {
  const value = hex.replace('#', '')
  const channel = (offset: number): number => {
    const part = parseInt(value.slice(offset, offset + 2), 16) / 255
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4)
}

/** 文本卡的语速（词/秒）：中文按字计，拉丁文本按空格分词。 */
export function cardWordsPerSecond (card: AnimaticCard): number {
  const seconds = Math.max(0.01, card.end - card.start)
  const compact = card.text.trim()
  const words = /[\u4e00-\u9fff]/.test(compact)
    ? compact.replace(/\s+/g, '').length
    : compact.split(/\s+/).filter(Boolean).length
  return words / seconds
}

/**
 * 规划一版动画分镜。
 * @param input - 配方、节拍、文本卡、静音段与目标响度。
 * @returns 可渲染的镜头表，或拒绝原因。
 */
export function planAnimatic (input: AnimaticPlanInput): AnimaticPlan {
  const refusals: string[] = []
  const { recipe } = input
  const cards = [...(input.cards ?? [])].sort((left, right) => left.start - right.start)
  for (const card of cards) {
    const rate = cardWordsPerSecond(card)
    if (rate > MAX_CARD_WORDS_PER_SECOND) {
      refusals.push(`文本卡「${card.text.slice(0, 20)}」每秒 ${rate.toFixed(1)} 个词，超过 ${String(MAX_CARD_WORDS_PER_SECOND)} 个词/秒，观众读不完`)
    }
  }
  const shots: AnimaticShot[] = recipe.shots.map((shot, index) => {
    const color = input.colors?.[index] ?? PALETTE[index % PALETTE.length] as string
    return { index, start: shot.start, end: shot.end, color, brightness: brightnessOf(color) }
  })
  for (let index = 1; index < shots.length; index += 1) {
    const previous = shots[index - 1] as AnimaticShot
    const current = shots[index] as AnimaticShot
    if (Math.abs(previous.brightness - current.brightness) < MIN_BRIGHTNESS_GAP) {
      refusals.push(`镜头 ${String(previous.index + 1)} 与 ${String(current.index + 1)} 的亮度太接近（${previous.brightness.toFixed(2)} vs ${current.brightness.toFixed(2)}），切点对检测器不可见：请给其中一镜换色`)
    }
  }
  if (refusals.length > 0) return { ok: false, refusals }
  const beats = [...(input.beats ?? [])].filter(beat => beat >= 0 && beat <= recipe.duration).sort((left, right) => left - right)
  return {
    ok: true,
    duration: recipe.duration,
    shots,
    cards,
    beats,
    silences: input.silences ?? [],
    loudnessLufs: input.loudnessLufs ?? -14,
    needsDrawtext: cards.length > 0,
  }
}

/** 渲染参数。 */
export interface AnimaticRenderOptions {
  readonly width?: number
  readonly height?: number
  readonly fps?: number
  readonly signal?: AbortSignal
}

/** ffmpeg 是否带 drawtext 滤镜。 */
export async function hasDrawtext (signal?: AbortSignal): Promise<boolean> {
  try {
    const result = await runProcess('ffmpeg', ['-hide_banner', '-filters'], { ...signal === undefined ? {} : { signal }, timeoutMs: 20_000 })
    return /\bdrawtext\b/.test(result.stdout)
  } catch {
    return false
  }
}

/** 颜色选择器（ffmpeg 的 color 源）表达式：逐镜按时间选中自己的颜色。 */
function colorExpression (plan: AnimaticPlanReady): string {
  const last = plan.shots.at(-1)?.color ?? '#000000'
  const nested = plan.shots
    .map(shot => `if(between(t\\,${shot.start.toFixed(3)}\\,${shot.end.toFixed(3)})\\,0x${shot.color.slice(1)}\\,`)
    .join('')
  return `${nested}0x${last.slice(1)}${')'.repeat(plan.shots.length)}`
}

/**
 * 音轨表达式：低音铺底 + 每个节拍一声极短的高频点击，静音段期间为 0。
 * @param plan - 规划结果。
 * @returns ffmpeg 的 aevalsrc 表达式。
 */
export function toneExpression (plan: AnimaticPlanReady): string {
  const click = plan.beats
    .map(beat => `if(between(t\\,${beat.toFixed(3)}\\,${(beat + 0.05).toFixed(3)})\\,0.6*sin(2*PI*1800*t)\\,0)`)
    .join('+') || '0'
  const silence = plan.silences
    .map(span => `not(between(t\\,${span.start.toFixed(3)}\\,${span.end.toFixed(3)}))`)
    .join('*') || '1'
  return `(${silence})*(0.08*sin(2*PI*220*t)+${click})`
}

/**
 * 导出剪辑决策表（EDL）：一行一镜，start/end/颜色。
 * @param plan - 规划结果。
 * @returns CSV 文本（无表头，与上游一致）。
 */
export function animaticEdl (plan: AnimaticPlanReady): string {
  return plan.shots.map(shot => `${shot.start.toFixed(3)},${shot.end.toFixed(3)},Shot ${String(shot.index + 1)},${shot.color}`).join('\n') + '\n'
}

/**
 * 渲染动画分镜到 mp4，并在旁边写 animatic.edl.csv。
 * @param plan - 已通过规划的结果。
 * @param outPath - 输出视频路径。
 * @param options - 尺寸、帧率与取消。
 * @returns 写出的文件（视频与剪辑表）。
 */
export async function renderAnimatic (plan: AnimaticPlanReady, outPath: string, options: AnimaticRenderOptions = {}): Promise<string[]> {
  const width = options.width ?? 1280
  const height = options.height ?? 720
  const fps = String(options.fps ?? 30)
  const process = options.signal === undefined ? {} : { signal: options.signal }
  await mkdir(dirname(outPath), { recursive: true })
  const filters: string[] = []
  // 文本卡文字来自用户：写进临时文件用 textfile=，不内联进滤镜表达式。
  let textDir: string | null = null
  try {
    if (plan.needsDrawtext) {
      if (!await hasDrawtext(options.signal)) {
        throw new Error('这台机器的 ffmpeg 不支持 drawtext，无法绘制文本卡：请安装带 drawtext 的 ffmpeg，或去掉文本卡')
      }
      textDir = await mkdtemp(join(tmpdir(), 'awbotdsh-animatic-text-'))
      for (const [index, card] of plan.cards.entries()) {
        const textFile = join(textDir, `card-${String(index)}.txt`)
        await writeFile(textFile, card.text, 'utf8')
        filters.push(`drawtext=textfile=${quoteFilterPath(textFile)}:fontcolor=white:fontsize=${String(Math.round(height / 12))}:x=(w-text_w)/2:y=(h-text_h)/2:enable='between(t\\,${card.start.toFixed(3)}\\,${card.end.toFixed(3)})'`)
      }
    }
    await ffmpeg([
      '-y',
      '-f', 'lavfi', '-i', `color=c=${colorExpression(plan)}:s=${String(width)}x${String(height)}:r=${fps}:d=${plan.duration.toFixed(3)}`,
      '-f', 'lavfi', '-i', `aevalsrc=exprs=${toneExpression(plan)}:s=48000:d=${plan.duration.toFixed(3)}`,
      '-vf', filters.length === 0 ? 'null' : filters.join(','),
      // 响度对齐目标：单遍 loudnorm 足够给分镜用。
      '-af', `loudnorm=I=${plan.loudnessLufs.toFixed(1)}:TP=-1.5:LRA=11`,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
      '-c:a', 'aac', '-b:a', '128k',
      '-t', plan.duration.toFixed(3),
      '-shortest',
      outPath,
    ], { ...process, timeoutMs: 10 * 60_000 })
  } finally {
    if (textDir !== null) await rm(textDir, { recursive: true, force: true }).catch(() => undefined)
  }
  const edlPath = outPath.replace(/\.mp4$/i, '') + '.edl.csv'
  await writeFile(edlPath, animaticEdl(plan), 'utf8')
  return [outPath, edlPath]
}
