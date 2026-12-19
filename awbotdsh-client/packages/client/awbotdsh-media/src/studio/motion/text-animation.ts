/**
 * 文字动画与逐词高亮时间轴（纯函数）。
 *
 * 参考 OpenReel `text/` 与 `timeline/words.ts`：文字入场/出场动效名字 ->
 * 属性关键帧；卡拉 OK 字幕按词的时间戳生成逐词高亮区间与 ASS \k 卡时间。
 */

import { easing, type EasingFunction } from './easing.ts'

export const TEXT_ANIMATIONS = [
  'typewriter',
  'fade',
  'slide-up',
  'slide-down',
  'slide-left',
  'slide-right',
  'pop',
  'bounce',
  'elastic',
  'glitch',
] as const

export type TextAnimation = (typeof TEXT_ANIMATIONS)[number]

/** 一个文字图层的可动属性。 */
export interface TextProps {
  readonly opacity: number
  readonly offsetX: number
  readonly offsetY: number
  readonly scale: number
  readonly blur: number
}

export const TEXT_BASE: TextProps = { opacity: 1, offsetX: 0, offsetY: 0, scale: 1, blur: 0 }

/** 入场片段：从 0 到 1 的进度里属性如何变化。 */
export function textAnimationFrames(animation: TextAnimation, progress: number, durationSec: number, textLength: number): TextProps {
  const t = Math.min(1, Math.max(0, progress))
  const easeOut = easing('cubic-out')
  switch (animation) {
    case 'typewriter': {
      // 打字机：按字符数推进可见长度；这里给出透明度阶梯，渲染端按长度截断。
      const visible = Math.ceil(textLength * t)
      return { ...TEXT_BASE, opacity: visible > 0 ? 1 : 0 }
    }
    case 'fade':
      return { ...TEXT_BASE, opacity: easeOut(t) }
    case 'slide-up':
      return { ...TEXT_BASE, opacity: easeOut(t), offsetY: (1 - easeOut(t)) * 40 }
    case 'slide-down':
      return { ...TEXT_BASE, opacity: easeOut(t), offsetY: -(1 - easeOut(t)) * 40 }
    case 'slide-left':
      return { ...TEXT_BASE, opacity: easeOut(t), offsetX: (1 - easeOut(t)) * 60 }
    case 'slide-right':
      return { ...TEXT_BASE, opacity: easeOut(t), offsetX: -(1 - easeOut(t)) * 60 }
    case 'pop':
      return { ...TEXT_BASE, opacity: Math.min(1, t * 4), scale: 0.6 + 0.4 * easing('back-out')(t) }
    case 'bounce':
      return { ...TEXT_BASE, opacity: easeOut(t), offsetY: (1 - easing('bounce-out')(t)) * 50 }
    case 'elastic':
      return { ...TEXT_BASE, opacity: easeOut(t), scale: easing('elastic-out')(t) }
    case 'glitch': {
      // 故障风：前 70% 内随机抖动，收敛到稳定。
      const amplitude = Math.max(0, 1 - t / 0.7) * 6
      const jitter = Math.sin(t * durationSec * 60) * amplitude
      return { ...TEXT_BASE, opacity: t < 0.15 ? t / 0.15 : 1, offsetX: jitter, blur: amplitude * 0.4 }
    }
    default:
      return TEXT_BASE
  }
}

/** 一个词的时间区间。 */
export interface WordSpan {
  readonly text: string
  readonly startSec: number
  readonly endSec: number
}

/**
 * 把带时间戳的词切成跨度：缺失/重叠时间被修正（前后相接、至少一帧）。
 * @param words - 词与时间；空词跳过。
 * @param frameSec - 最短时长。
 */
export function wordSpans(words: ReadonlyArray<{ text: string; startSec: number; endSec: number }>, frameSec = 1 / 30): WordSpan[] {
  const out: WordSpan[] = []
  let cursor = 0
  for (const word of words) {
    const text = word.text.trim()
    if (!text) continue
    const start = Math.max(cursor, word.startSec)
    const end = Math.max(start + frameSec, word.endSec)
    out.push({ text, startSec: start, endSec: end })
    cursor = end
  }
  return out
}

/** 卡拉 OK：给定目标时刻，返回已高亮词数（0..n）。 */
export function highlightedWords(spans: readonly WordSpan[], timeSec: number): number {
  let count = 0
  for (const span of spans) {
    if (timeSec >= span.startSec) count += 1
    else break
  }
  return count
}

/** ASS 卡拉 OK 标签：把词跨度换算成 \k 的厘秒。 */
export function assKaraoke(spans: readonly WordSpan[]): string {
  return spans.map((span) => {
    const centiseconds = Math.max(1, Math.round((span.endSec - span.startSec) * 100))
    return `{\\k${centiseconds}}${span.text}`
  }).join('')
}

/** 在缓动曲线上取样：`samples` 个点，供图表或预计算。 */
export function sampleCurve(curve: EasingFunction, samples = 32): number[] {
  const count = Number.isFinite(samples) ? Math.max(1, Math.floor(samples)) : 32
  return Array.from({ length: count + 1 }, (_value, index) => curve(index / count))
}
