/**
 * F-Curve 求值（纯函数）：Blender 风格的动画曲线在任意帧取值。
 *
 * 语义：
 * - 关键帧按帧号排序；同帧重复时后者覆盖（与 v1 轨道一致）。
 * - 插值属于区间的**左关键帧**：`constant` 保持、`linear` 线性、`bezier` 走手柄。
 * - 缺省手柄取 smoothstep 等价切线（控制点落在 1/3、2/3 处且纵向贴端点值），
 *   与 v1 `smooth` 的 smoothstep 缓动逐帧一致。
 * - 角度分量（`rotation*` 等数据路径）沿最短弧插值，避免 359° → 1° 绕一整圈。
 * - 首尾之外按 `extrapolation`：`constant` 钳制端点、`linear` 沿端段斜率延伸、
 *   `cyclic` 循环回绕（`cycles` 修改器同义）。
 *
 * 不依赖 three/React，宿主与浏览器共用同一实现。
 */

import type {
  StageFCurve,
  StageFCurveExtrapolation,
  StageFCurveInterpolation,
  StageFCurveKeypoint,
  StageHandle,
  StageInterpolation,
} from '../../../contract/stage.ts'

const TAU = Math.PI * 2

/** 最短弧增量：把 b-a 归一化到 (-π, π]。 */
export const shortestDelta = (a: number, b: number): number => Math.atan2(Math.sin(b - a), Math.cos(b - a))

/** 数据路径是否表示角度（旋转类通道按最短弧插值）。 */
export function isAngleDataPath(dataPath: string): boolean {
  return /rotation|angle|euler|bend|twist/iu.test(dataPath)
}

/** v2 插值 → v1 轨道插值（迁移与派生轨道共用）。 */
export function toStageInterpolation(interpolation: StageFCurveInterpolation): StageInterpolation {
  if (interpolation === 'constant') return 'hold'
  if (interpolation === 'linear') return 'linear'
  return 'smooth'
}

/** v1 轨道插值 → v2 插值。 */
export function fromStageInterpolation(interpolation: StageInterpolation | undefined): StageFCurveInterpolation {
  if (interpolation === 'hold') return 'constant'
  if (interpolation === 'linear') return 'linear'
  return 'bezier'
}

/** 去重排序后的关键帧（不改动入参）。 */
export function sortedKeypoints(curve: StageFCurve): StageFCurveKeypoint[] {
  const byFrame = new Map<number, StageFCurveKeypoint>()
  for (const key of curve.keypoints ?? []) {
    const frame = Number(key?.frame)
    if (!Number.isFinite(frame)) continue
    const value = Number(key.value)
    byFrame.set(frame, { ...key, frame, value: Number.isFinite(value) ? value : 0 })
  }
  return [...byFrame.values()].sort((a, b) => a.frame - b.frame)
}

/** 曲线有意义的帧范围；空曲线为 undefined。 */
export function fcurveFrameRange(curve: StageFCurve): { readonly start: number; readonly end: number } | undefined {
  const keys = sortedKeypoints(curve)
  const first = keys[0]
  const last = keys[keys.length - 1]
  return first && last ? { start: first.frame, end: last.frame } : undefined
}

/** 三次贝塞尔单分量。 */
const cubic = (p0: number, p1: number, p2: number, p3: number, t: number): number => {
  const u = 1 - t
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3
}

/**
 * 解 x(t) = target 的参数 t（x 由四个控制点决定）。
 *
 * 手柄可能被拖成非单调曲线，因此牛顿法失败时退回二分法，始终返回 [0,1] 内的值。
 */
export function solveBezierParameter(x0: number, x1: number, x2: number, x3: number, target: number): number {
  const x = (t: number): number => cubic(x0, x1, x2, x3, t)
  let t = 0.5
  for (let index = 0; index < 8; index += 1) {
    const error = x(t) - target
    if (Math.abs(error) < 1e-6) return t
    const u = 1 - t
    const derivative = 3 * u * u * (x1 - x0) + 6 * u * t * (x2 - x1) + 3 * t * t * (x3 - x2)
    if (!Number.isFinite(derivative) || Math.abs(derivative) < 1e-9) break
    const next = t - error / derivative
    if (!(next >= 0 && next <= 1)) break
    t = next
  }
  let low = 0
  let high = 1
  for (let index = 0; index < 40; index += 1) {
    const mid = (low + high) / 2
    if (x(mid) < target) low = mid
    else high = mid
  }
  return (low + high) / 2
}

/** 缺省手柄：smoothstep 等价切线。 */
export function defaultHandles(left: StageFCurveKeypoint, right: StageFCurveKeypoint): { readonly handleRight: StageHandle; readonly handleLeft: StageHandle } {
  const span = right.frame - left.frame
  return {
    handleRight: { frame: left.frame + span / 3, value: left.value },
    handleLeft: { frame: right.frame - span / 3, value: right.value },
  }
}

/**
 * 区间内取一个值。
 *
 * 角度通道先展开到最短弧（b 换成 a + 最短弧增量，手柄同样相对 a 展开），
 * 再按普通数值走曲线；这样贝塞尔不会绕远路，线性也与 v1 `lerpAngle` 一致。
 */
function segmentValue(left: StageFCurveKeypoint, right: StageFCurveKeypoint, t: number, angle: boolean): number {
  const a = left.value
  const unwrap = (value: number): number => (angle ? a + shortestDelta(a, value) : value)
  const b = unwrap(right.value)
  if (left.interpolation === 'constant') return a
  if (left.interpolation === 'linear') return a + (b - a) * t
  const defaults = defaultHandles(left, right)
  const handleRight = left.handleRight ?? defaults.handleRight
  const handleLeft = right.handleLeft ?? defaults.handleLeft
  const frame = left.frame + (right.frame - left.frame) * t
  const s = solveBezierParameter(left.frame, handleRight.frame, handleLeft.frame, right.frame, frame)
  return cubic(a, unwrap(handleRight.value), unwrap(handleLeft.value), b, s)
}

/** 端点之外的外插。 */
function extrapolated(
  endpoint: StageFCurveKeypoint,
  neighbor: StageFCurveKeypoint | undefined,
  frame: number,
  mode: StageFCurveExtrapolation,
  angle: boolean,
): number {
  if (mode !== 'linear' || !neighbor) return endpoint.value
  const span = neighbor.frame - endpoint.frame
  if (Math.abs(span) < 1e-9) return endpoint.value
  const slope = (angle ? shortestDelta(endpoint.value, neighbor.value) : neighbor.value - endpoint.value) / span
  return endpoint.value + slope * (frame - endpoint.frame)
}

/**
 * 求值一个 F-Curve 在 `frame` 的值。
 *
 * @param curve - 曲线（关键帧可为乱序、重复）。
 * @param frame - 帧号，允许小数。
 * @param options.angle - 显式声明角度通道；缺省按 dataPath 推断。
 * @returns 数值；空曲线返回 0。
 */
export function evaluateFCurve(
  curve: StageFCurve,
  frame: number,
  options: { readonly angle?: boolean } = {},
): number {
  const keys = sortedKeypoints(curve)
  const first = keys[0]
  const last = keys[keys.length - 1]
  if (!first || !last) return 0
  const angle = options.angle ?? isAngleDataPath(curve.dataPath)
  const modifiers = curve.modifiers ?? []
  let at = Number(frame)
  if (!Number.isFinite(at)) at = first.frame
  const stepped = modifiers.find(modifier => modifier.type === 'stepped')
  if (stepped) {
    const step = Math.max(1, Number(stepped.params?.step ?? 1))
    at = Math.floor(at / step) * step
  }
  const cyclic = curve.extrapolation === 'cyclic' || modifiers.some(modifier => modifier.type === 'cycles')
  const span = last.frame - first.frame
  if (cyclic && span > 0 && (at < first.frame || at > last.frame)) {
    at = first.frame + ((at - first.frame) % span + span) % span
  }

  let value: number
  const exact = keys.find(key => key.frame === at)
  if (exact) {
    value = exact.value
  } else if (at < first.frame) {
    value = extrapolated(first, keys[1], at, curve.extrapolation, angle)
  } else if (at > last.frame) {
    value = extrapolated(last, keys[keys.length - 2], at, curve.extrapolation, angle)
  } else {
    const rightIndex = keys.findIndex(key => key.frame > at)
    const left = keys[rightIndex - 1] ?? first
    const right = keys[rightIndex] ?? last
    const t = (at - left.frame) / Math.max(1e-9, right.frame - left.frame)
    value = segmentValue(left, right, t, angle)
  }

  const limits = modifiers.find(modifier => modifier.type === 'limits')
  if (limits) {
    const min = Number(limits.params?.min ?? -Infinity)
    const max = Number(limits.params?.max ?? Infinity)
    value = Math.min(max, Math.max(min, value))
  }
  const noise = modifiers.find(modifier => modifier.type === 'noise')
  if (noise) {
    const strength = Number(noise.params?.strength ?? 0)
    const seed = Number(noise.params?.seed ?? 0)
    const hashed = Math.sin((at + seed) * 12.9898) * 43758.5453
    value += (hashed - Math.floor(hashed) - 0.5) * strength
  }
  return value
}

/** 曲线的全部关键帧帧号（升序去重），派生轨道时取并集。 */
export function keypointFrames(curves: readonly StageFCurve[]): number[] {
  const frames = new Set<number>()
  for (const curve of curves) for (const key of curve.keypoints ?? []) if (Number.isFinite(key.frame)) frames.add(key.frame)
  return [...frames].sort((a, b) => a - b)
}

/** 在 `frame` 处该曲线的区间插值；无区间时回退首帧的插值。 */
export function interpolationAt(curve: StageFCurve, frame: number): StageFCurveInterpolation {
  const keys = sortedKeypoints(curve)
  const first = keys[0]
  if (!first) return 'linear'
  let current: StageFCurveKeypoint = first
  for (const key of keys) {
    if (key.frame > frame) break
    current = key
  }
  return current.interpolation
}

/** 角度通道的最短弧是否生效（导出与测试用）。 */
export const angleOfPath = (dataPath: string): boolean => isAngleDataPath(dataPath)

/** 一圈弧度；角度归一化辅助。 */
export const wrapAngle = (value: number): number => ((value % TAU) + TAU) % TAU
