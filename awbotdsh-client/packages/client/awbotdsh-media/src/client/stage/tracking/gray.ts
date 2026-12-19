/**
 * 灰度化与图像金字塔。
 *
 * 输入 RGBA 像素（如 canvas 的 `ImageData.data`），输出 0..255 的 Float32 灰度。
 * 金字塔逐层先高斯平滑再 2 倍降采样，避免直接抽样产生锯齿。
 */

import type { GrayImage, Pyramid } from './types.ts'

/** 递归 ITU-R BT.601 亮度权重，与常见图像库一致。 */
const LUMA_R = 0.299
const LUMA_G = 0.587
const LUMA_B = 0.114

/** 把 RGBA（或 RGB）字节缓冲转成灰度浮点图；alpha 参与预乘时先除回。 */
export function toGray(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number): GrayImage {
  const data = new Float32Array(width * height)
  const pixels = width * height
  for (let i = 0; i < pixels; i += 1) {
    const o = i * 4
    const a = rgba[o + 3] ?? 255
    const r = rgba[o] ?? 0
    const g = rgba[o + 1] ?? 0
    const b = rgba[o + 2] ?? 0
    let value = LUMA_R * r + LUMA_G * g + LUMA_B * b
    if (a > 0 && a < 255) value = (value * 255) / a
    data[i] = value
  }
  return { data, width, height }
}

/** 3×3 可分离高斯核 [1,2,1]/4 平滑，边界按夹取复制。 */
export function blur3x3(image: GrayImage): GrayImage {
  const { width, height, data } = image
  const tmp = new Float32Array(data.length)
  const out = new Float32Array(data.length)
  for (let y = 0; y < height; y += 1) {
    const row = y * width
    for (let x = 0; x < width; x += 1) {
      const left = data[row + Math.max(0, x - 1)] ?? 0
      const center = data[row + x] ?? 0
      const right = data[row + Math.min(width - 1, x + 1)] ?? 0
      tmp[row + x] = (left + 2 * center + right) / 4
    }
  }
  for (let y = 0; y < height; y += 1) {
    const up = Math.max(0, y - 1) * width
    const row = y * width
    const down = Math.min(height - 1, y + 1) * width
    for (let x = 0; x < width; x += 1) {
      out[row + x] = ((tmp[up + x] ?? 0) + 2 * (tmp[row + x] ?? 0) + (tmp[down + x] ?? 0)) / 4
    }
  }
  return { data: out, width, height }
}

/** 2 倍降采样（先平滑）；宽高取 ceil 以覆盖奇数尺寸。 */
export function downsample(image: GrayImage): GrayImage {
  const smoothed = blur3x3(image)
  const width = Math.max(1, Math.ceil(image.width / 2))
  const height = Math.max(1, Math.ceil(image.height / 2))
  const data = new Float32Array(width * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      data[y * width + x] = smoothed.data[Math.min(image.height - 1, y * 2) * image.width + Math.min(image.width - 1, x * 2)] ?? 0
    }
  }
  return { data, width, height }
}

/**
 * 构建图像金字塔。
 *
 * @param image 底层原图
 * @param levels 总层数（含原图），默认 4
 * @param scale 相邻层缩放比，默认 0.5
 * @returns 金字塔；层数受图像尺寸限制（最短边不小于 8 像素）
 */
export function buildPyramid(image: GrayImage, levels = 4, scale = 0.5): Pyramid {
  const out: GrayImage[] = [image]
  const base = blur3x3(image)
  out[0] = base
  let current = base
  const count = Math.max(1, Math.floor(levels))
  for (let level = 1; level < count; level += 1) {
    if (Math.min(current.width, current.height) < 8) break
    if (Math.abs(scale - 0.5) < 1e-6) {
      current = downsample(current)
    } else {
      current = resizeBilinear(current, Math.max(1, Math.round(current.width * scale)), Math.max(1, Math.round(current.height * scale)))
    }
    out.push(current)
  }
  return { levels: out, scale }
}

/** 双线性重采样（任意缩放比），坐标按像素中心对齐。 */
export function resizeBilinear(image: GrayImage, width: number, height: number): GrayImage {
  const data = new Float32Array(width * height)
  const sx = image.width / width
  const sy = image.height / height
  for (let y = 0; y < height; y += 1) {
    const fy = Math.min(image.height - 1, Math.max(0, (y + 0.5) * sy - 0.5))
    const y0 = Math.floor(fy)
    const y1 = Math.min(image.height - 1, y0 + 1)
    const wy = fy - y0
    for (let x = 0; x < width; x += 1) {
      const fx = Math.min(image.width - 1, Math.max(0, (x + 0.5) * sx - 0.5))
      const x0 = Math.floor(fx)
      const x1 = Math.min(image.width - 1, x0 + 1)
      const wx = fx - x0
      const top = (image.data[y0 * image.width + x0] ?? 0) * (1 - wx) + (image.data[y0 * image.width + x1] ?? 0) * wx
      const bottom = (image.data[y1 * image.width + x0] ?? 0) * (1 - wx) + (image.data[y1 * image.width + x1] ?? 0) * wx
      data[y * width + x] = top * (1 - wy) + bottom * wy
    }
  }
  return { data, width, height }
}

/** 双线性采样单点；越界夹取到边缘。 */
export function sampleGray(image: GrayImage, x: number, y: number): number {
  const { data, width, height } = image
  const fx = Math.min(width - 1, Math.max(0, x))
  const fy = Math.min(height - 1, Math.max(0, y))
  const x0 = Math.floor(fx)
  const y0 = Math.floor(fy)
  const x1 = Math.min(width - 1, x0 + 1)
  const y1 = Math.min(height - 1, y0 + 1)
  const wx = fx - x0
  const wy = fy - y0
  const top = (data[y0 * width + x0] ?? 0) * (1 - wx) + (data[y0 * width + x1] ?? 0) * wx
  const bottom = (data[y1 * width + x0] ?? 0) * (1 - wx) + (data[y1 * width + x1] ?? 0) * wx
  return top * (1 - wy) + bottom * wy
}
