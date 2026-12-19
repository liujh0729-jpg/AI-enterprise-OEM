/**
 * 调色（纯函数）：三维 LUT 采样、曲线求值、HSL 调整与色轮分级。
 *
 * 参考 OpenReel `color/` 的模块覆盖（lift/gamma/gain 色轮、HSL、曲线、LUT 导入），
 * 实现为可测试的纯数学：
 * - LUT：解析 Adobe `.cube` 文本，三线性插值采样；
 * - 曲线：单调三次插值（点集 → 像素值映射）；
 * - HSL：色相/饱和度/明度调整；
 * - 色轮：lift / gamma / gain 三组偏移。
 */

/** 归一化颜色 0..1。 */
export type Rgb = readonly [number, number, number]

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value))

// ── LUT ──────────────────────────────────────────────────────

export interface CubeLut {
  readonly title: string
  /** 每边格数（立方 LUT 为 n×n×n）。 */
  readonly size: number
  /** 展平后的 RGB 三元组，顺序为 r 最快、g 次之、b 最慢（.cube 的规定）。 */
  readonly data: Float32Array
}

/**
 * 解析 `.cube` 文本（1D LUT 不支持，返回错误）。
 * @throws 没有 TITLE/SIZE 或数据条数不符时。
 */
export function parseCube(input: string): CubeLut {
  let title = ''
  let size = 0
  const values: number[] = []
  for (const line of input.split(/\r?\n/u)) {
    const clean = line.trim()
    if (!clean || clean.startsWith('#')) continue
    const head = clean.split(/\s+/u)[0]?.toUpperCase()
    if (head === 'TITLE') {
      title = clean.slice(5).trim().replace(/^"|"$/gu, '')
      continue
    }
    if (head === 'LUT_1D_SIZE') throw new Error('不支持 1D LUT，请使用 3D LUT')
    if (head === 'LUT_3D_SIZE') {
      size = Number(clean.split(/\s+/u)[1])
      continue
    }
    if (head === 'DOMAIN_MIN' || head === 'DOMAIN_MAX') continue
    const parts = clean.split(/\s+/u).map(Number)
    if (parts.length === 3 && parts.every(Number.isFinite)) values.push(parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0)
  }
  if (!Number.isInteger(size) || size < 2) throw new Error('LUT 缺少合法的 LUT_3D_SIZE')
  if (values.length !== size ** 3 * 3) throw new Error(`LUT 数据条数不符：期望 ${size ** 3} 条，实际 ${values.length / 3} 条`)
  return { title, size, data: Float32Array.from(values) }
}

const at = (lut: CubeLut, r: number, g: number, b: number, channel: number): number =>
  lut.data[((b * lut.size + g) * lut.size + r) * 3 + channel] ?? 0

/** 三线性插值采样 LUT；输入会被钳到 0..1。 */
export function sampleLut(lut: CubeLut, color: Rgb): Rgb {
  const max = lut.size - 1
  const coordinate = (value: number): [number, number, number] => {
    const scaled = clamp01(value) * max
    const low = Math.min(max - 0 || 0, Math.floor(scaled))
    return [low, Math.min(max, low + 1), scaled - low]
  }
  const [r0, r1, fr] = coordinate(color[0])
  const [g0, g1, fg] = coordinate(color[1])
  const [b0, b1, fb] = coordinate(color[2])
  const mix = (channel: number): number => {
    const c000 = at(lut, r0, g0, b0, channel)
    const c100 = at(lut, r1, g0, b0, channel)
    const c010 = at(lut, r0, g1, b0, channel)
    const c110 = at(lut, r1, g1, b0, channel)
    const c001 = at(lut, r0, g0, b1, channel)
    const c101 = at(lut, r1, g0, b1, channel)
    const c011 = at(lut, r0, g1, b1, channel)
    const c111 = at(lut, r1, g1, b1, channel)
    const x00 = c000 + (c100 - c000) * fr
    const x10 = c010 + (c110 - c010) * fr
    const x01 = c001 + (c101 - c001) * fr
    const x11 = c011 + (c111 - c011) * fr
    const y0 = x00 + (x10 - x00) * fg
    const y1 = x01 + (x11 - x01) * fg
    return y0 + (y1 - y0) * fb
  }
  return [clamp01(mix(0)), clamp01(mix(1)), clamp01(mix(2))]
}

// ── 曲线 ────────────────────────────────────────────────────

export interface CurvePoint {
  readonly x: number
  readonly y: number
}

/** 曲线点规范化：x 钳到 0..1、去重排序、强制含端点。 */
export function normalizeCurve(points: readonly CurvePoint[]): CurvePoint[] {
  const byX = new Map<number, number>()
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue
    byX.set(Math.min(1, Math.max(0, point.x)), Math.min(1, Math.max(0, point.y)))
  }
  byX.set(0, byX.get(0) ?? 0)
  byX.set(1, byX.get(1) ?? 1)
  return [...byX.entries()].map(([x, y]) => ({ x, y })).sort((left, right) => left.x - right.x)
}

/**
 * 单调三次（Fritsch–Carlson）求值：保证不越界振荡。
 */
export function evaluateCurve(points: readonly CurvePoint[], x: number): number {
  const list = normalizeCurve(points)
  const value = Math.min(1, Math.max(0, x))
  if (list.length < 2) return value
  let index = 0
  while (index < list.length - 2 && (list[index + 1]?.x ?? 1) < value) index += 1
  const p0 = list[Math.max(0, index - 1)]
  const p1 = list[index]
  const p2 = list[index + 1]
  const p3 = list[Math.min(list.length - 1, index + 2)]
  if (!p0 || !p1 || !p2 || !p3) return value
  const slope = (a: CurvePoint, b: CurvePoint): number => (b.x - a.x === 0 ? 0 : (b.y - a.y) / (b.x - a.x))
  const m1 = slope(p0, p2)
  const m2 = slope(p1, p3)
  const h = p2.x - p1.x
  const t = h > 0 ? (value - p1.x) / h : 0
  const t2 = t * t
  const t3 = t2 * t
  const y = (2 * t3 - 3 * t2 + 1) * p1.y + (t3 - 2 * t2 + t) * h * m1 + (-2 * t3 + 3 * t2) * p2.y + (t3 - t2) * h * m2
  return Math.min(1, Math.max(0, y))
}

/** 对 RGB 三个通道应用同一条曲线。 */
export function applyCurve(color: Rgb, points: readonly CurvePoint[]): Rgb {
  return [evaluateCurve(points, color[0]), evaluateCurve(points, color[1]), evaluateCurve(points, color[2])]
}

// ── HSL 与色轮 ─────────────────────────────────────────────

/** RGB → HSL（h 为 0..1）。 */
export function rgbToHsl(color: Rgb): Rgb {
  const [r, g, b] = color
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const lightness = (max + min) / 2
  if (max === min) return [0, 0, lightness]
  const delta = max - min
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min)
  const hue = max === r ? ((g - b) / delta + (g < b ? 6 : 0)) : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4
  return [hue / 6, saturation, lightness]
}

/** HSL → RGB。 */
export function hslToRgb(hsl: Rgb): Rgb {
  const [h, s, l] = hsl
  if (s === 0) return [l, l, l]
  const hue = (p: number, q: number, t: number): number => {
    let value = t
    if (value < 0) value += 1
    if (value > 1) value -= 1
    if (value < 1 / 6) return p + (q - p) * 6 * value
    if (value < 1 / 2) return q
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return [hue(p, q, h + 1 / 3), hue(p, q, h), hue(p, q, h - 1 / 3)]
}

/** HSL 调整：色相按圈数平移，饱和度乘性，明度加性。 */
export function adjustHsl(color: Rgb, hueShift: number, saturationScale: number, lightnessDelta: number): Rgb {
  const [h, s, l] = rgbToHsl(color)
  const hue = ((h + hueShift) % 1 + 1) % 1
  const saturation = Math.min(1, Math.max(0, s * saturationScale))
  const lightness = Math.min(1, Math.max(0, l + lightnessDelta))
  return hslToRgb([hue, saturation, lightness])
}

/** 色轮一组：偏移（-1..1）与强度。 */
export interface WheelLevel {
  readonly offset: number
  /** 影响的最大范围（0..1），默认 0.5。 */
  readonly range?: number
}

export interface ColorWheels {
  readonly lift: WheelLevel
  readonly gamma: WheelLevel
  readonly gain: WheelLevel
}

/**
 * 色轮分级：gain 乘性提亮、lift 加性抬暗部、gamma 中间调幂变换。
 * 单值色轮作用于三通道，保留灰度方向的整体效果。
 */
export function applyWheels(color: Rgb, wheels: ColorWheels): Rgb {
  const channel = (value: number): number => {
    const gain = 1 + wheels.gain.offset * (wheels.gain.range ?? 0.5)
    const lift = wheels.lift.offset * (wheels.lift.range ?? 0.5)
    const gamma = Math.max(0.1, 1 + wheels.gamma.offset * (wheels.gamma.range ?? 0.5))
    const base = Math.max(0, value * gain + lift)
    return clamp01(base ** (1 / gamma))
  }
  return [channel(color[0]), channel(color[1]), channel(color[2])]
}

/** 串起一条调色链：LUT → 曲线 → HSL → 色轮。 */
export function gradePipeline(color: Rgb, grade: {
  lut?: CubeLut
  curve?: readonly CurvePoint[]
  hsl?: { hueShift: number; saturationScale: number; lightnessDelta: number }
  wheels?: ColorWheels
}): Rgb {
  let next = color
  if (grade.lut) next = sampleLut(grade.lut, next)
  if (grade.curve) next = applyCurve(next, grade.curve)
  if (grade.hsl) next = adjustHsl(next, grade.hsl.hueShift, grade.hsl.saturationScale, grade.hsl.lightnessDelta)
  if (grade.wheels) next = applyWheels(next, grade.wheels)
  return next
}
