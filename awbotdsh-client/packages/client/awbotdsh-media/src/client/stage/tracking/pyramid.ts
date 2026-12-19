/**
 * 金字塔上的坐标换算与残差统计工具。
 *
 * 光流在低分辨率层估计、逐层上采样，需要在层坐标与原始像素坐标之间来回换算。
 */

import type { GrayImage, Pyramid } from './types.ts'
import { sampleGray } from './gray.ts'

/** 原始像素坐标 → 指定层坐标（层缩放为 scale^level）。 */
export function toLevel(point: readonly [number, number], level: number, scale: number): [number, number] {
  const factor = Math.pow(scale, level)
  return [point[0] * factor, point[1] * factor]
}

/** 指定层坐标 → 原始像素坐标。 */
export function fromLevel(point: readonly [number, number], level: number, scale: number): [number, number] {
  const factor = Math.pow(scale, level)
  return [point[0] / factor, point[1] / factor]
}

/** 取指定层图像；越界时回退到最高层。 */
export function levelImage(pyramid: Pyramid, level: number): GrayImage {
  const levels = pyramid.levels
  const clamped = Math.max(0, Math.min(levels.length - 1, level))
  return levels[clamped] ?? (levels[0] as GrayImage)
}

/** 有效层数（至少 1）。 */
export function levelCount(pyramid: Pyramid): number {
  return pyramid.levels.length
}

/** 一个窗口内的均方根灰度差，用于判断跟踪是否收敛到有效区域。 */
export function windowRmsDiff(a: GrayImage, b: GrayImage, x: number, y: number, halfWindow: number): number {
  let sum = 0
  let count = 0
  const y0 = Math.max(0, Math.round(y) - halfWindow)
  const y1 = Math.min(a.height - 1, Math.round(y) + halfWindow)
  const x0 = Math.max(0, Math.round(x) - halfWindow)
  const x1 = Math.min(a.width - 1, Math.round(x) + halfWindow)
  for (let py = y0; py <= y1; py += 1) {
    for (let px = x0; px <= x1; px += 1) {
      const da = a.data[py * a.width + px] ?? 0
      const db = sampleGray(b, px, py)
      const d = da - db
      sum += d * d
      count += 1
    }
  }
  return count === 0 ? 0 : Math.sqrt(sum / count)
}
