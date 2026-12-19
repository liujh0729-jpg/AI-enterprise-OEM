/**
 * Lucas-Kanade 稀疏光流（金字塔 + 迭代 + 可配置窗口）。
 *
 * 在每层用最小二乘解窗口内的平移增量，按 scale 上采样到下一层作为初值；
 * 结构张量矩阵的行列式过小或解发散时判为失败。前向-后向误差由 tracks.ts 组合。
 */

import type { GrayImage, PointTrackResult, Pyramid, Vec2 } from './types.ts'
import { levelCount, levelImage } from './pyramid.ts'
import { sampleGray } from './gray.ts'

/** 光流参数。 */
export interface KlttOptions {
  /** 窗口半宽（像素），默认 7。 */
  readonly halfWindow?: number
  /** 每层最大迭代次数，默认 20。 */
  readonly maxIterations?: number
  /** 位移收敛阈值（层坐标），默认 0.01。 */
  readonly epsilon?: number
  /** 使用的最小最大层数，默认全部层。 */
  readonly maxLevels?: number
}

const DEFAULT_HALF_WINDOW = 7
const DEFAULT_ITERATIONS = 20
const DEFAULT_EPSILON = 0.01

/** 单点、单层 LK：从给定的层坐标初值出发，返回该层的绝对位移与是否有效。 */
function trackLevel(
  previous: GrayImage,
  current: GrayImage,
  startX: number,
  startY: number,
  initialDx: number,
  initialDy: number,
  halfWindow: number,
  maxIterations: number,
  epsilon: number,
): { dx: number; dy: number; ok: boolean } {
  let dx = initialDx
  let dy = initialDy
  const size = (halfWindow * 2 + 1) ** 2
  // 一次性分配窗口缓冲，迭代中复用。
  const gxBuf = new Float32Array(size)
  const gyBuf = new Float32Array(size)
  const prevBuf = new Float32Array(size)
  const wxBuf = new Int32Array(size)
  const wyBuf = new Int32Array(size)
  let count = 0
  // 前一帧也做双线性采样：整数取整会让窗口与当前帧亚像素错位，产生系统性漂移。
  for (let wy = -halfWindow; wy <= halfWindow; wy += 1) {
    for (let wx = -halfWindow; wx <= halfWindow; wx += 1) {
      const px = startX + wx
      const py = startY + wy
      if (px < 1 || py < 1 || px >= previous.width - 1 || py >= previous.height - 1) continue
      prevBuf[count] = sampleGray(previous, px, py)
      gxBuf[count] = (sampleGray(previous, px + 1, py) - sampleGray(previous, px - 1, py)) * 0.5
      gyBuf[count] = (sampleGray(previous, px, py + 1) - sampleGray(previous, px, py - 1)) * 0.5
      wxBuf[count] = wx
      wyBuf[count] = wy
      count += 1
    }
  }
  if (count < 6) return { dx: 0, dy: 0, ok: false }

  let a = 0
  let b = 0
  let c = 0
  for (let i = 0; i < count; i += 1) {
    const gx = gxBuf[i] ?? 0
    const gy = gyBuf[i] ?? 0
    a += gx * gx
    b += gx * gy
    c += gy * gy
  }
  const det = a * c - b * b
  // 条件数保护：两个特征值都要足够大，避免孔径问题上解出巨大位移。
  if (det < 1e-6 * Math.max(1, a * c) || a + c < 1e-4) return { dx: 0, dy: 0, ok: false }

  let ok = true
  for (let iteration = 0; iteration < maxIterations; iteration += 1) {
    let ex = 0
    let ey = 0
    const cx = startX + dx
    const cy = startY + dy
    for (let i = 0; i < count; i += 1) {
      // 前一帧窗口内像素，在当前帧同一位置附近采样，差值即时间梯度。
      const diff = (prevBuf[i] ?? 0) - sampleGray(current, cx + (wxBuf[i] ?? 0), cy + (wyBuf[i] ?? 0))
      ex += (gxBuf[i] ?? 0) * diff
      ey += (gyBuf[i] ?? 0) * diff
    }
    const ux = (c * ex - b * ey) / det
    const uy = (a * ey - b * ex) / det
    dx += ux
    dy += uy
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
      ok = false
      break
    }
    if (ux * ux + uy * uy < epsilon * epsilon) break
  }
  return { dx, dy, ok }
}

/**
 * 金字塔 LK 跟踪单个点。
 *
 * @param previous 前一帧金字塔
 * @param current 后一帧金字塔
 * @param point 前一帧上的点（原始像素坐标）
 * @param options 窗口、迭代与层数
 * @returns 跟踪结果；`ok` 为 false 时 `point` 保持初值
 */
export function trackPoint(previous: Pyramid, current: Pyramid, point: Vec2, options: KlttOptions = {}): PointTrackResult {
  const halfWindow = Math.max(1, Math.floor(options.halfWindow ?? DEFAULT_HALF_WINDOW))
  const maxIterations = Math.max(1, options.maxIterations ?? DEFAULT_ITERATIONS)
  const epsilon = options.epsilon ?? DEFAULT_EPSILON
  const usable = Math.max(1, Math.min(levelCount(previous), levelCount(current), options.maxLevels ?? Number.POSITIVE_INFINITY))
  const scale = previous.scale

  // 位移始终在原始像素坐标中累加；每层只把当前估计乘以层缩放因子作为该层初值。
  let dx = 0
  let dy = 0
  for (let level = usable - 1; level >= 0; level -= 1) {
    const factor = Math.pow(scale, level)
    const prev = levelImage(previous, level)
    const next = levelImage(current, level)
    const step = trackLevel(prev, next, point[0] * factor, point[1] * factor, dx * factor, dy * factor, halfWindow, maxIterations, epsilon)
    if (!step.ok) return { point, ok: false, fbError: Number.POSITIVE_INFINITY }
    dx = step.dx / factor
    dy = step.dy / factor
  }
  const x = point[0] + dx
  const y = point[1] + dy
  if (x < 0 || y < 0 || x >= (previous.levels[0] as GrayImage).width || y >= (previous.levels[0] as GrayImage).height) {
    return { point, ok: false, fbError: Number.POSITIVE_INFINITY }
  }
  return { point: [x, y], ok: true, fbError: 0 }
}

/**
 * 前向-后向一致性检查：正向跟踪再反向跟踪，往返误差小于阈值才算稳定。
 *
 * @param previous 前一帧金字塔
 * @param current 后一帧金字塔
 * @param point 前一帧上的点
 * @param options 光流参数
 * @param threshold 往返误差上限（像素），默认 1
 * @returns 正向结果，`fbError` 为往返距离，超阈时 `ok` 为 false
 */
export function trackPointForwardBackward(
  previous: Pyramid,
  current: Pyramid,
  point: Vec2,
  options: KlttOptions = {},
  threshold = 1,
): PointTrackResult {
  const forward = trackPoint(previous, current, point, options)
  if (!forward.ok) return forward
  const backward = trackPoint(current, previous, forward.point, options)
  if (!backward.ok) return { point: forward.point, ok: false, fbError: Number.POSITIVE_INFINITY }
  const dx = backward.point[0] - point[0]
  const dy = backward.point[1] - point[1]
  const fbError = Math.sqrt(dx * dx + dy * dy)
  return { point: forward.point, ok: fbError <= threshold, fbError }
}
