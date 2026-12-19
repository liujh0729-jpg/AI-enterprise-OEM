/**
 * 像素风抖动与调色板量化：有序抖动（Bayer 4×4 / 8×8）、交错梯度噪声与最近色映射。
 *
 * 移植自 pixelcore（MIT，© 2026 Shikhar）的 paint/dither.js 与 gfx/palette.js 的纯数据部分；
 * Oklab 公式来自 Björn Ottosson（公有领域/MIT）。只保留可在 Node 与浏览器共用的纯函数。

/** 4×4 Bayer 矩阵（0-15）。 */
const BAYER4 = Object.freeze([0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5])

/** 带边界检查的取值：越界是编程错误。 */
function at(values: ArrayLike<number>, index: number): number {
  const value = values[index]
  if (value === undefined) throw new Error(`索引越界：${String(index)}`)
  return value
}

/** 8×8 Bayer 阈值（0-1），按标准递归从 4×4 生成。 */
const BAYER8 = (() => {
  const m2 = [0, 2, 3, 1]
  const out = new Float32Array(64)
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      out[y * 8 + x] = (4 * at(BAYER4, (y & 3) * 4 + (x & 3)) + at(m2, (y >> 2) * 2 + (x >> 2)) + 0.5) / 64
    }
  }
  return out
})()

/** 抖动种类：两种有序抖动与 IG 噪声。 */
export type DitherKind = 'bayer4' | 'bayer8' | 'ign'

/**
 * 像素 (x, y) 处的抖动阈值（0-1）。
 * 结果确定且锚定在像素坐标上，同一位置永远得到同一阈值，画面不会「爬行」。
 */
export function ditherThreshold(x: number, y: number, kind: DitherKind = 'bayer4'): number {
  if (kind === 'ign') {
    // Jimenez 2014 的交错梯度噪声：类蓝噪声、无可见网格，适合自然渐变。
    const v = 52.9829189 * ((0.06711056 * x + 0.00583715 * y) % 1)
    return ((((v - Math.floor(v)) * 255) | 0) + 0.5) / 256
  }
  if (kind === 'bayer8') return at(BAYER8, (y & 7) * 8 + (x & 7))
  return (at(BAYER4, (y & 3) * 4 + (x & 3)) + 0.5) / 16
}

/**
 * 在两种颜色间做抖动选择：t 在过渡带外取纯色，带内按阈值二选一。
 * @param x - 像素 x。
 * @param y - 像素 y。
 * @param t - 渐变位置（0-1）。
 * @param a - 低端颜色值。
 * @param b - 高端颜色值。
 * @param options - `at` 过渡中心（默认 0.5）、`width` 带宽（默认 0.2，0 为硬边）、`kind` 抖动种类。
 * @returns a 或 b。
 */
export function ditherPick<T>(
  x: number,
  y: number,
  t: number,
  a: T,
  b: T,
  options: { at?: number; width?: number; kind?: DitherKind } = {},
): T {
  const at = options.at ?? 0.5
  const width = options.width ?? 0.2
  if (width <= 0) return t < at ? a : b
  const u = (t - at) / width + 0.5
  if (u <= 0) return a
  if (u >= 1) return b
  return u > ditherThreshold(x, y, options.kind) ? b : a
}

/**
 * 按连续值 v（以「档位」为单位）取整数档：只在两档中点的 ±width 内抖动，平面区域保持平整。
 * @param x - 像素 x。
 * @param y - 像素 y。
 * @param v - 连续档位值，如 2.4 表示在 2 与 3 之间。
 * @param options - `width` 抖动带宽度（默认 0.3）、`kind` 抖动种类。
 */
export function ditherStep(x: number, y: number, v: number, options: { width?: number; kind?: DitherKind } = {}): number {
  const i = Math.floor(v)
  const f = v - i
  const width = options.width ?? 0.3
  if (width <= 0) return f < 0.5 ? i : i + 1
  const u = (f - 0.5) / width + 0.5
  if (u <= 0) return i
  if (u >= 1) return i + 1
  return u > ditherThreshold(x, y, options.kind) ? i + 1 : i
}

/** sRGB 字节 → 线性光 0-1。 */
export function srgbToLinear(byte: number): number {
  const v = byte / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}

/** 0xRRGGBB → 线性光 [r,g,b]。 */
export function hexToLinear(hex: number): [number, number, number] {
  return [srgbToLinear((hex >> 16) & 255), srgbToLinear((hex >> 8) & 255), srgbToLinear(hex & 255)]
}

/**
 * 线性 RGB → Oklab（感知均匀，用来找「看起来最近」的颜色）。
 * @returns [L, a, b]。
 */
export function linearToOklab(r: number, g: number, b: number): [number, number, number] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

/** Oklab 两色距离平方（仅亮度与色度）。 */
export function oklabDistanceSq(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const dl = a[0] - b[0]
  const da = a[1] - b[1]
  const db = a[2] - b[2]
  return dl * dl + da * da + db * db
}

/**
 * 在调色板里找最接近的颜色。
 * @param hex - 目标颜色 0xRRGGBB。
 * @param palette - 调色板（0xRRGGBB 数组）。
 * @returns 调色板下标；空调色板返回 -1。
 */
export function nearestPaletteIndex(hex: number, palette: readonly number[]): number {
  if (palette.length === 0) return -1
  const target = linearToOklab(...hexToLinear(hex))
  let best = 0
  let bestDist = Number.POSITIVE_INFINITY
  palette.forEach((color, index) => {
    const dist = oklabDistanceSq(target, linearToOklab(...hexToLinear(color)))
    if (dist < bestDist) {
      bestDist = dist
      best = index
    }
  })
  return best
}

/**
 * 从一组色阶生成调色板。
 * @param ramps - 每个色阶（0xRRGGBB 数组）。
 * @param grey - 额外补充的灰阶数量（0 不加）。
 * @returns 去重后的调色板。
 */
export function buildPalette(ramps: readonly (readonly number[])[], grey = 0): number[] {
  const colors = new Set<number>()
  for (const ramp of ramps) for (const color of ramp) colors.add(color & 0xffffff)
  for (let step = 0; step < grey; step += 1) {
    const value = grey === 1 ? 0 : Math.round((step / (grey - 1)) * 255)
    colors.add((value << 16) | (value << 8) | value)
  }
  return [...colors].slice(0, 256)
}
