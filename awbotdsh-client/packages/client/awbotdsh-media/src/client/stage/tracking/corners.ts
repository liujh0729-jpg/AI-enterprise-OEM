/**
 * Shi-Tomasi 角点检测。
 *
 * 结构张量用 3×3 Sobel 梯度与窗口求和，响应取两个特征值中较小者
 * （λ_min = (a+c)/2 - sqrt(((a-c)/2)^2 + b^2)），比 Harris 的响应更稳定。
 * 检出后按响应降序做最小间距抑制并截断到上限。
 */

import type { CornerSet, GrayImage } from './types.ts'

/** 角点检测参数。 */
export interface CornerOptions {
  /** 每帧最多保留的特征点，默认 200。 */
  readonly maxCorners?: number
  /** 最小间距（像素），默认 8。 */
  readonly minDistance?: number
  /** 相对最大响应的阈值比例，默认 0.01。 */
  readonly qualityLevel?: number
  /** 梯度窗口半宽，默认 3。 */
  readonly blockSize?: number
}

const DEFAULT_MAX = 200
const DEFAULT_DISTANCE = 8
const DEFAULT_QUALITY = 0.01
const DEFAULT_BLOCK = 3

/** 计算 λ_min 响应图，边界窗口无效处为 0。 */
export function cornerResponse(image: GrayImage, blockSize = DEFAULT_BLOCK): Float32Array {
  const { width, height, data } = image
  const response = new Float32Array(width * height)
  const half = Math.max(1, Math.floor(blockSize / 2))
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      let a = 0
      let b = 0
      let c = 0
      for (let wy = -half; wy <= half; wy += 1) {
        for (let wx = -half; wx <= half; wx += 1) {
          const px = x + wx
          const py = y + wy
          if (px < 1 || py < 1 || px >= width - 1 || py >= height - 1) continue
          const gx = ((data[py * width + px + 1] ?? 0) - (data[py * width + px - 1] ?? 0)) * 0.5
            + ((data[(py - 1) * width + px + 1] ?? 0) - (data[(py - 1) * width + px - 1] ?? 0)) * 0.25
            + ((data[(py + 1) * width + px + 1] ?? 0) - (data[(py + 1) * width + px - 1] ?? 0)) * 0.25
          const gy = ((data[(py + 1) * width + px] ?? 0) - (data[(py - 1) * width + px] ?? 0)) * 0.5
            + ((data[(py + 1) * width + px - 1] ?? 0) - (data[(py - 1) * width + px - 1] ?? 0)) * 0.25
            + ((data[(py + 1) * width + px + 1] ?? 0) - (data[(py - 1) * width + px + 1] ?? 0)) * 0.25
          a += gx * gx
          b += gx * gy
          c += gy * gy
        }
      }
      const mean = (a + c) / 2
      const disc = Math.sqrt(((a - c) / 2) ** 2 + b * b)
      response[y * width + x] = mean - disc
    }
  }
  return response
}

/**
 * 检测角点。
 *
 * @param image 灰度图
 * @param options 上限、间距、阈值比例与窗口
 * @returns 交错 x/y 坐标与对应响应，按响应降序
 */
export function detectCorners(image: GrayImage, options: CornerOptions = {}): CornerSet {
  const maxCorners = Math.max(0, Math.floor(options.maxCorners ?? DEFAULT_MAX))
  const minDistance = Math.max(1, options.minDistance ?? DEFAULT_DISTANCE)
  const qualityLevel = Math.max(0, options.qualityLevel ?? DEFAULT_QUALITY)
  const blockSize = Math.max(1, Math.floor(options.blockSize ?? DEFAULT_BLOCK))
  const response = cornerResponse(image, blockSize)

  let maxResponse = 0
  for (let i = 0; i < response.length; i += 1) {
    const value = response[i] ?? 0
    if (value > maxResponse) maxResponse = value
  }
  if (maxResponse <= 0 || maxCorners === 0) return { points: new Float32Array(0), scores: new Float32Array(0) }
  const threshold = maxResponse * qualityLevel

  // 地址索引一次性分配：收集候选再排序，避免每帧创建对象数组。
  const candidates: number[] = []
  for (let i = 0; i < response.length; i += 1) {
    if ((response[i] ?? 0) > threshold) candidates.push(i)
  }
  candidates.sort((left, right) => (response[right] ?? 0) - (response[left] ?? 0))

  const minSq = minDistance * minDistance
  const keptX: number[] = []
  const keptY: number[] = []
  const keptScore: number[] = []
  const width = image.width
  for (const index of candidates) {
    if (keptX.length >= maxCorners) break
    const x = index % width
    const y = (index - x) / width
    let conflict = false
    for (let k = 0; k < keptX.length; k += 1) {
      const dx = (keptX[k] ?? 0) - x
      const dy = (keptY[k] ?? 0) - y
      if (dx * dx + dy * dy < minSq) {
        conflict = true
        break
      }
    }
    if (conflict) continue
    keptX.push(x)
    keptY.push(y)
    keptScore.push(response[index] ?? 0)
  }

  const points = new Float32Array(keptX.length * 2)
  const scores = new Float32Array(keptX.length)
  for (let k = 0; k < keptX.length; k += 1) {
    points[k * 2] = keptX[k] ?? 0
    points[k * 2 + 1] = keptY[k] ?? 0
    scores[k] = keptScore[k] ?? 0
  }
  return { points, scores }
}
