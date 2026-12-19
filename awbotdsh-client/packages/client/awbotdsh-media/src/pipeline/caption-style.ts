/**
 * 字幕外观：弹簧入场缩放、颜色解析与可读性校验、圆角底板尺寸。
 *
 * 移植自 MoneyPrinterTurbo（MIT）app/services/video.py 的
 * _get_subtitle_spring_scale / validate_subtitle_colors /
 * subtitle_colors_are_indistinguishable 与圆角背景尺寸计算。
 */

/** 弹簧缩放的最小/最大值，避免字幕被缩到不可见或撑出画布。 */
export const SPRING_MIN_SCALE = 0.6
export const SPRING_MAX_SCALE = 1.25
/** 弹簧动画默认持续时长（秒）。 */
export const SPRING_DURATION_SECONDS = 0.35

/**
 * 阻尼弹簧的缩放曲线：1 - e^(-6p)·cos(2.5πp)，p 为进度 0-1。
 * 在 p=0 时略大于 0 并快速回弹到 1，产生「弹出」感。
 * @param timeSeconds - 相对字幕开始的秒数。
 * @param durationSeconds - 动画时长。
 * @returns 夹在 [SPRING_MIN_SCALE, SPRING_MAX_SCALE] 内的缩放比例；动画结束后为 1。
 */
export function springScale(timeSeconds: number, durationSeconds: number): number {
  if (durationSeconds <= 0 || timeSeconds >= durationSeconds) return 1
  const progress = Math.max(0, Math.min(timeSeconds / durationSeconds, 1))
  const scale = 1 - Math.exp(-6 * progress) * Math.cos(2.5 * Math.PI * progress)
  return Math.max(SPRING_MIN_SCALE, Math.min(scale, SPRING_MAX_SCALE))
}

/**
 * 逐帧采样弹簧曲线，用于生成关键帧。
 * @param durationSeconds - 动画时长。
 * @param fps - 采样帧率。
 */
export function springSamples(durationSeconds: number, fps = 30): { t: number; scale: number }[] {
  const frameCount = Math.max(1, Math.round(durationSeconds * (fps > 0 ? fps : 30)))
  return Array.from({ length: frameCount + 1 }, (_, index) => {
    const t = (index / frameCount) * durationSeconds
    return { t, scale: springScale(t, durationSeconds) }
  })
}

/** RGBA 颜色。 */
export interface Rgba {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

const NAMED: Readonly<Record<string, string>> = {
  white: '#FFFFFF', black: '#000000', red: '#FF0000', green: '#008000', blue: '#0000FF',
  yellow: '#FFFF00', orange: '#FFA500', gray: '#808080', grey: '#808080', pink: '#FFC0CB', cyan: '#00FFFF',
}

/**
 * 解析字幕颜色：支持 `#RGB`、`#RRGGBB`、`#RRGGBBAA`、`rgb(r,g,b)`、常用颜色名。
 * @param value - 颜色字符串。
 * @returns RGBA；无法解析时抛出明确错误（在生成前就失败）。
 */
export function parseColor(value: string): Rgba {
  const raw = value.trim().toLowerCase()
  if (!raw) throw new Error('字幕颜色不能为空')
  const named = NAMED[raw]
  // 颜色名映射是大写十六进制，正则只认小写，统一小写后再匹配。
  const text = (named === undefined ? raw : named).toLowerCase()
  const hex = /^#([0-9a-f]{3,8})$/u.exec(text)
  const digits = hex?.[1] ?? ''
  if (digits.length === 3 || digits.length === 4) {
    const [r = 0, g = 0, b = 0, a = 255] = Array.from(digits, char => Number.parseInt(char + char, 16))
    return clamp({ r, g, b, a: digits.length === 4 ? a : 255 })
  }
  if (digits.length === 6 || digits.length === 8) {
    const r = Number.parseInt(digits.slice(0, 2), 16)
    const g = Number.parseInt(digits.slice(2, 4), 16)
    const b = Number.parseInt(digits.slice(4, 6), 16)
    const a = digits.length === 8 ? Number.parseInt(digits.slice(6, 8), 16) : 255
    return clamp({ r, g, b, a })
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([\d.]+))?\s*\)$/u.exec(text)
  if (rgb) {
    const alpha = rgb[4] === undefined ? 255 : Math.round(Number(rgb[4]) <= 1 ? Number(rgb[4]) * 255 : Number(rgb[4]))
    return clamp({ r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: alpha })
  }
  throw new Error(`无效的字幕颜色：${value}`)
}

function clamp(color: Rgba): Rgba {
  const bound = (n: number): number => Math.max(0, Math.min(255, Math.round(n)))
  return { r: bound(color.r), g: bound(color.g), b: bound(color.b), a: bound(color.a) }
}

/** WCAG 相对亮度（忽略透明度）。 */
export function relativeLuminance(color: Rgba): number {
  const channel = (value: number): number => {
    const s = value / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}

/** 两色的对比度（1-21）。 */
export function contrastRatio(a: Rgba, b: Rgba): number {
  const la = relativeLuminance(a)
  const lb = relativeLuminance(b)
  const [light, dark] = la >= lb ? [la, lb] : [lb, la]
  return (light + 0.05) / (dark + 0.05)
}

/** 可读性判定结果。 */
export interface LegibilityCheck {
  readonly ratio: number
  readonly readable: boolean
  readonly advice: string
}

/**
 * 判断字幕文字与背景是否可读。
 * @param fore - 文字色。
 * @param back - 背景色（带透明度时先与黑底混合估算）。
 * @param minimum - 最低对比度，默认 4.5（WCAG AA 正文标准）。
 */
export function checkLegibility(fore: Rgba, back: Rgba, minimum = 4.5): LegibilityCheck {
  const blended = blendOver(back, { r: 0, g: 0, b: 0, a: 255 })
  const ratio = Math.round(contrastRatio(fore, blended) * 100) / 100
  if (ratio >= minimum) return { ratio, readable: true, advice: '对比度充足' }
  return {
    ratio,
    readable: false,
    advice: ratio < 3
      ? '文字与背景几乎同色，观众看不清：请换高对比配色或给文字加描边'
      : '对比度偏低：建议加深背景、加粗描边或改用更亮的文字色',
  }
}

/** 把带透明度的颜色叠在不透明底色上。 */
export function blendOver(top: Rgba, bottom: Rgba): Rgba {
  const alpha = top.a / 255
  return clamp({
    r: top.r * alpha + bottom.r * (1 - alpha),
    g: top.g * alpha + bottom.g * (1 - alpha),
    b: top.b * alpha + bottom.b * (1 - alpha),
    a: 255,
  })
}

/**
 * 圆角字幕底板的几何：按文字尺寸加内边距，并保证圆角不超过短边一半。
 * @param text - 文字块尺寸。
 * @param padding - 内边距。
 * @param radius - 期望圆角。
 */
export function captionBackgroundBox(
  text: { width: number; height: number },
  padding = 16,
  radius = 16,
): { width: number; height: number; radius: number } {
  const width = Math.max(1, Math.round(text.width + padding * 2))
  const height = Math.max(1, Math.round(text.height + padding * 2))
  return { width, height, radius: Math.max(0, Math.min(Math.round(radius), Math.floor(Math.min(width, height) / 2))) }
}
