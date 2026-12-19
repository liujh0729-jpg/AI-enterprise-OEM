/**
 * 硬切检测：灰度直方图差 + 可选相位相关。
 *
 * 直方图差不依赖运动，适合整幅画面突变；相位相关（FFT 前用归一化互相关
 * 近似）衡量平移后是否仍能对齐，能排除镜头摇移造成的假切。
 * 这里用手写的迭代 FFT，尺寸补齐到 2 的幂。
 */

import type { GrayImage } from './types.ts'

/** 硬切检测参数。 */
export interface ShotCutOptions {
  /** 直方图差的判定阈值（0..1），默认 0.35。 */
  readonly histogramThreshold?: number
  /** 启用相位相关，默认 false。 */
  readonly usePhaseCorrelation?: boolean
  /** 相位相关峰值低于此值时判为切，默认 0.2。 */
  readonly correlationThreshold?: number
  /** 直方图分箱数，默认 32。 */
  readonly bins?: number
}

/** 一帧的对比结果。 */
export interface ShotCutResult {
  /** 是否判定为硬切。 */
  readonly cut: boolean
  /** 归一化直方图差（0..1）。 */
  readonly histogramDiff: number
  /** 相位相关峰值（未启用时为 1）。 */
  readonly correlation: number
}

/** 灰度直方图（归一化）。 */
export function grayHistogram(image: GrayImage, bins = 32): Float32Array {
  const hist = new Float32Array(bins)
  const data = image.data
  for (let i = 0; i < data.length; i += 1) {
    const bin = Math.min(bins - 1, Math.max(0, Math.floor(((data[i] ?? 0) / 256) * bins)))
    hist[bin] = (hist[bin] ?? 0) + 1
  }
  if (data.length > 0) for (let i = 0; i < bins; i += 1) hist[i] = (hist[i] ?? 0) / data.length
  return hist
}

/** 两个归一化直方图的 L1 距离的一半（0=相同，1=完全不重叠）。 */
export function histogramDistance(a: Float32Array, b: Float32Array): number {
  let sum = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i += 1) sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0))
  return Math.min(1, sum / 2)
}

/** 原地迭代 FFT（基 2）；`inverse` 为 true 时做逆变换并已归一化。 */
function fft(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = re[i] ?? 0
      re[i] = re[j] ?? 0
      re[j] = tr
      const ti = im[i] ?? 0
      im[i] = im[j] ?? 0
      im[j] = ti
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = ((inverse ? 2 : -2) * Math.PI) / len
    const wr = Math.cos(angle)
    const wi = Math.sin(angle)
    for (let i = 0; i < n; i += len) {
      let cr = 1
      let ci = 0
      for (let k = 0; k < len / 2; k += 1) {
        const ur = re[i + k] ?? 0
        const ui = im[i + k] ?? 0
        const vr = (re[i + k + len / 2] ?? 0) * cr - (im[i + k + len / 2] ?? 0) * ci
        const vi = (re[i + k + len / 2] ?? 0) * ci + (im[i + k + len / 2] ?? 0) * cr
        re[i + k] = ur + vr
        im[i + k] = ui + vi
        re[i + k + len / 2] = ur - vr
        im[i + k + len / 2] = ui - vi
        const nextR = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = nextR
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i += 1) {
      re[i] = (re[i] ?? 0) / n
      im[i] = (im[i] ?? 0) / n
    }
  }
}

/** 2 的幂上界。 */
function nextPow2(value: number): number {
  let n = 1
  while (n < value) n <<= 1
  return n
}

/**
 * 相位相关峰值：把两帧各自补零到同一 2 的幂尺寸后做互功率谱逆变换，
 * 返回归一化峰值（0..1，越大越像同一画面平移后的结果）。
 */
export function phaseCorrelationPeak(a: GrayImage, b: GrayImage): number {
  const size = nextPow2(Math.max(a.width, a.height, b.width, b.height))
  const count = size * size
  const ar = new Float64Array(count)
  const ai = new Float64Array(count)
  const br = new Float64Array(count)
  const bi = new Float64Array(count)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const index = y * size + x
      if (y < a.height && x < a.width) ar[index] = a.data[y * a.width + x] ?? 0
      if (y < b.height && x < b.width) br[index] = b.data[y * b.width + x] ?? 0
    }
  }
  // 2D FFT 按行再按列做 1D 变换。
  for (const [re, im] of [[ar, ai], [br, bi]] as const) {
    for (let y = 0; y < size; y += 1) fft(re.subarray(y * size, (y + 1) * size), im.subarray(y * size, (y + 1) * size), false)
    const colRe = new Float64Array(size)
    const colIm = new Float64Array(size)
    for (let x = 0; x < size; x += 1) {
      for (let y = 0; y < size; y += 1) {
        colRe[y] = re[y * size + x] ?? 0
        colIm[y] = im[y * size + x] ?? 0
      }
      fft(colRe, colIm, false)
      for (let y = 0; y < size; y += 1) {
        re[y * size + x] = colRe[y] ?? 0
        im[y * size + x] = colIm[y] ?? 0
      }
    }
  }
  // 互功率谱 R = B * conj(A) / |B * conj(A)|。
  const rr = new Float64Array(count)
  const ri = new Float64Array(count)
  for (let i = 0; i < count; i += 1) {
    const xr = (br[i] ?? 0) * (ar[i] ?? 0) + (bi[i] ?? 0) * (ai[i] ?? 0)
    const xi = (bi[i] ?? 0) * (ar[i] ?? 0) - (br[i] ?? 0) * (ai[i] ?? 0)
    const mag = Math.hypot(xr, xi) || 1
    rr[i] = xr / mag
    ri[i] = xi / mag
  }
  const corrRe = new Float64Array(count)
  const corrIm = new Float64Array(count)
  corrRe.set(rr)
  corrIm.set(ri)
  for (let y = 0; y < size; y += 1) fft(corrRe.subarray(y * size, (y + 1) * size), corrIm.subarray(y * size, (y + 1) * size), true)
  const colRe = new Float64Array(size)
  const colIm = new Float64Array(size)
  for (let x = 0; x < size; x += 1) {
    for (let y = 0; y < size; y += 1) {
      colRe[y] = corrRe[y * size + x] ?? 0
      colIm[y] = corrIm[y * size + x] ?? 0
    }
    fft(colRe, colIm, true)
    for (let y = 0; y < size; y += 1) {
      corrRe[y * size + x] = colRe[y] ?? 0
      corrIm[y * size + x] = colIm[y] ?? 0
    }
  }
  let peak = 0
  for (let i = 0; i < count; i += 1) peak = Math.max(peak, Math.hypot(corrRe[i] ?? 0, corrIm[i] ?? 0))
  return Math.min(1, peak)
}

/**
 * 判断相邻两帧之间是否存在硬切。
 *
 * @param previous 前一帧灰度图
 * @param current 后一帧灰度图
 * @param options 阈值与可选相位相关
 * @returns 判定结果与两项分数
 */
export function detectShotCut(previous: GrayImage, current: GrayImage, options: ShotCutOptions = {}): ShotCutResult {
  const histogramThreshold = options.histogramThreshold ?? 0.35
  const bins = Math.max(2, Math.floor(options.bins ?? 32))
  const histogramDiff = histogramDistance(grayHistogram(previous, bins), grayHistogram(current, bins))
  const correlation = options.usePhaseCorrelation
    ? phaseCorrelationPeak(previous, current)
    : 1
  const correlationThreshold = options.correlationThreshold ?? 0.2
  const cut = histogramDiff >= histogramThreshold && (!options.usePhaseCorrelation || correlation < correlationThreshold)
  return { cut, histogramDiff, correlation }
}

/** 对整段帧序列做切分，返回镜头区间（闭开区间，帧号）。 */
export function segmentShots(frames: readonly GrayImage[], options: ShotCutOptions = {}): { start: number; end: number }[] {
  const segments: { start: number; end: number }[] = []
  if (frames.length === 0) return segments
  let start = 0
  for (let i = 1; i < frames.length; i += 1) {
    const previous = frames[i - 1]
    const current = frames[i]
    if (!previous || !current) continue
    if (detectShotCut(previous, current, options).cut) {
      segments.push({ start, end: i })
      start = i
    }
  }
  segments.push({ start, end: frames.length })
  return segments
}
