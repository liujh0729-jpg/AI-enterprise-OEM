/**
 * 用带标注的平行线段拟合相机朝向（世界 → 相机旋转）。
 *
 * 移植自 Unrender `camera/orientation.py`（MIT，见 README）。
 * 内参 K 把相机射线（+X 右、+Y 下、+Z 前）映射到左上原点的像素坐标；
 * 世界 X/Y/Z 轴对应 R 的各列。线段为 xyxy 像素坐标。
 * 平移与世界尺度不可观测，只求旋转。
 */

import { solveLinear } from '../tracking/homography.ts'

/** 一条线段（像素，左上原点），xyxy。 */
export type Segment = readonly [number, number, number, number]

/** 一个世界轴上的线段组。 */
export interface AxisSegments {
  /** 线段列表。 */
  readonly segments: readonly Segment[]
  /** 组权重，默认 1。 */
  readonly weight?: number
  /** 按线长加权的参考长度（像素）；给出时 weight *= sqrt(长度/该值)。 */
  readonly lengthWeightPx?: number
  /** 残差度量：端点距离（默认）或消失点距离。 */
  readonly metric?: 'endpoint' | 'vp_distance'
}

/** 三个世界轴的线段组；至少两个轴有数据。 */
export interface SegmentsByAxis {
  readonly x?: AxisSegments
  readonly y?: AxisSegments
  readonly z?: AxisSegments
}

/** 行主序 3×3 矩阵。 */
export type Mat3 = readonly [number, number, number, number, number, number, number, number, number]

/** 拟合结果：世界 → 相机旋转、各轴残差（像素）与 RMS。 */
export interface OrientationFit {
  readonly worldToCamera: Mat3
  readonly residualsPx: Readonly<Record<'x' | 'y' | 'z', readonly number[]>>
  readonly rmsPx: Readonly<Record<'x' | 'y' | 'z', number>>
  /** 消失点齐次坐标（K·R 的列）。 */
  readonly vanishingPoints: Readonly<Record<'x' | 'y' | 'z', readonly [number, number, number]>>
}

const AXES = ['x', 'y', 'z'] as const

/** 取数组元素，越界时回退。 */
function at(values: readonly number[], index: number, fallback = 0): number {
  const value = values[index]
  return value === undefined ? fallback : value
}

/** 行主序 3×3 乘法。 */
function multiply(a: Mat3, b: Mat3): Mat3 {
  const out: number[] = []
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      out.push(
        (a[row * 3] ?? 0) * (b[column] ?? 0)
        + (a[row * 3 + 1] ?? 0) * (b[3 + column] ?? 0)
        + (a[row * 3 + 2] ?? 0) * (b[6 + column] ?? 0),
      )
    }
  }
  return out as unknown as Mat3
}

/** Rodrigues：旋转向量（弧度）→ 旋转矩阵。 */
export function rotationVector(p: readonly [number, number, number]): Mat3 {
  const angle = Math.hypot(p[0], p[1], p[2])
  if (angle < 1e-12) return [1, 0, 0, 0, 1, 0, 0, 0, 1]
  const [x, y, z] = [p[0] / angle, p[1] / angle, p[2] / angle]
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const t = 1 - c
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ]
}

/** 正交化一个近似旋转矩阵（Gram–Schmidt）。 */
export function orthonormalize(m: Mat3): Mat3 {
  const normalize = (v: readonly [number, number, number]): [number, number, number] => {
    const length = Math.hypot(...v) || 1
    return [v[0] / length, v[1] / length, v[2] / length]
  }
  const c0 = normalize([m[0], m[3], m[6]])
  const c1raw: [number, number, number] = [m[1], m[4], m[7]]
  const dot = c0[0] * c1raw[0] + c0[1] * c1raw[1] + c0[2] * c1raw[2]
  const c1 = normalize([c1raw[0] - dot * c0[0], c1raw[1] - dot * c0[1], c1raw[2] - dot * c0[2]])
  const c2: [number, number, number] = [
    c0[1] * c1[2] - c0[2] * c1[1],
    c0[2] * c1[0] - c0[0] * c1[2],
    c0[0] * c1[1] - c0[1] * c1[0],
  ]
  return [c0[0], c1[0], c2[0], c0[1], c1[1], c2[1], c0[2], c1[2], c2[2]]
}

interface Group {
  readonly mid: readonly number[]
  readonly length: readonly number[]
  readonly normal: readonly number[]
  readonly weight: number
  readonly mode: 'endpoint' | 'vp_distance'
}

function groupOf(segments: AxisSegments, name: string): Group {
  const mid: number[] = []
  const length: number[] = []
  const normal: number[] = []
  for (const segment of segments.segments) {
    const dx = segment[2] - segment[0]
    const dy = segment[3] - segment[1]
    const len = Math.hypot(dx, dy)
    if (!(len > 0)) throw new Error(`${name} 轴存在零长度线段`)
    mid.push((segment[0] + segment[2]) / 2, (segment[1] + segment[3]) / 2)
    length.push(len)
    // 法线是线段方向逆时针旋转 90°。
    normal.push(-dy / len, dx / len)
  }
  let weight = segments.weight ?? 1
  if (segments.lengthWeightPx !== undefined) {
    weight = (segments.weight ?? 1) * Math.sqrt(1 / segments.lengthWeightPx)
  }
  return { mid, length, normal, weight, mode: segments.metric ?? 'endpoint' }
}

/** K·R 的列 = 各轴消失点（齐次）。 */
function vanishingOf(k: Mat3, rotation: Mat3): Record<'x' | 'y' | 'z', [number, number, number]> {
  const kr = multiply(k, rotation)
  return {
    x: [kr[0], kr[3], kr[6]],
    y: [kr[1], kr[4], kr[7]],
    z: [kr[2], kr[5], kr[8]],
  }
}

/** 给定旋转时各轴线段组的有符号残差（像素）。
 *
 * - endpoint：消失点射线到线段中点的垂距，按线长/射线长度换算为端点尺度；
 * - vp_distance：垂距再除以消失点的 w 分量。
 */
function residualsOf(groups: Readonly<Record<string, Group>>, k: Mat3, rotation: Mat3): Record<string, number[]> {
  const vanishing = vanishingOf(k, rotation)
  const out: Record<string, number[]> = {}
  for (const [name, group] of Object.entries(groups)) {
    const v = vanishing[name as 'x' | 'y' | 'z']
    const list: number[] = []
    for (let i = 0; i < group.length.length; i += 1) {
      const dx = v[0] - (group.mid[i * 2] ?? 0) * v[2]
      const dy = v[1] - (group.mid[i * 2 + 1] ?? 0) * v[2]
      const distance = dx * (group.normal[i * 2] ?? 0) + dy * (group.normal[i * 2 + 1] ?? 0)
      let value = distance
      if (group.mode === 'endpoint') {
        value = (distance * (group.length[i] ?? 0)) / Math.max(1e-12, Math.hypot(dx, dy))
      } else {
        if (Math.abs(v[2]) < 1e-12) throw new Error('消失点在无穷远时请使用端点距离')
        value = distance / v[2]
      }
      list.push(value)
    }
    out[name] = list
  }
  return out
}

/** 一次最小二乘步：在旋转向量增量上解 3×3 正规方程（soft-L1 权重）。 */
function solveStep(
  groups: Readonly<Record<string, Group>>,
  k: Mat3,
  rotation: Mat3,
  lossScale: number,
): [number, number, number] | undefined {
  const base = residualsOf(groups, k, rotation)
  const delta = 1e-6
  // 数值雅可比：每个旋转分量一列。
  const columns: Record<string, number[][]> = {}
  for (let axis = 0; axis < 3; axis += 1) {
    const p: [number, number, number] = [0, 0, 0]
    p[axis] = delta
    const shifted = residualsOf(groups, k, multiply(rotation, rotationVector(p)))
    for (const name of Object.keys(groups)) {
      columns[name] ??= []
      columns[name][axis] = (shifted[name] ?? []).map((value, i) => (value - (base[name]?.[i] ?? 0)) / delta)
    }
  }
  // 组装加权正规方程 AᵀWA x = AᵀWr，权重为 Huber 型 soft-L1。
  const normal = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
  const rhs = [0, 0, 0]
  for (const [name, group] of Object.entries(groups)) {
    const list = base[name] ?? []
    for (let i = 0; i < list.length; i += 1) {
      const residual = list[i] ?? 0
      const abs = Math.abs(residual)
      const scale = lossScale / Math.max(lossScale, abs)
      const weight = group.weight * group.weight * scale
      for (let row = 0; row < 3; row += 1) {
        const jRow = columns[name]?.[row]?.[i] ?? 0
        rhs[row] = (rhs[row] ?? 0) + weight * jRow * residual
        for (let column = 0; column < 3; column += 1) {
          const line = normal[row]
          if (!line) continue
          line[column] = at(line, column) + weight * jRow * (columns[name]?.[column]?.[i] ?? 0)
        }
      }
    }
  }
  const step = solveLinear(normal, rhs.map(value => -value))
  if (!step || step.length < 3) return undefined
  return [step[0] ?? 0, step[1] ?? 0, step[2] ?? 0]
}

/**
 * 拟合世界 → 相机旋转。
 *
 * @param segmentsByAxis 三个世界轴的线段组，至少两个轴
 * @param k 行主序 3×3 内参矩阵
 * @param initialRotation 初始世界 → 相机旋转（必须是正交旋转）
 * @param lossScale soft-L1 的尺度（像素），默认 1.3
 * @returns 拟合旋转、逐轴残差与消失点
 */
export function fitOrientation(
  segmentsByAxis: SegmentsByAxis,
  k: Mat3,
  initialRotation: Mat3,
  lossScale = 1.3,
): OrientationFit {
  const groups: Record<string, Group> = {}
  for (const name of AXES) {
    const entry = segmentsByAxis[name]
    if (!entry) continue
    if (entry.segments.length === 0) throw new Error(`${name} 轴没有线段`)
    groups[name] = groupOf(entry, name)
  }
  if (Object.keys(groups).length < 2) throw new Error('朝向拟合至少需要两个不同的世界轴')
  let rotation = orthonormalize(initialRotation)
  // Levenberg–Marquardt 风格的阻尼迭代。
  let damping = 1e-3
  for (let iteration = 0; iteration < 60; iteration += 1) {
    const step = solveStep(groups, k, rotation, lossScale)
    if (!step) break
    const next = orthonormalize(multiply(rotation, rotationVector(step)))
    const before = totalCost(groups, k, rotation, lossScale)
    const after = totalCost(groups, k, next, lossScale)
    if (after < before) {
      rotation = next
      damping = Math.max(1e-9, damping * 0.5)
      if (Math.hypot(...step) < 1e-8) break
    } else {
      damping *= 4
      if (damping > 1e6) break
    }
  }
  const residuals = residualsOf(groups, k, orthonormalize(rotation))
  const residualsPx: Record<'x' | 'y' | 'z', number[]> = { x: [], y: [], z: [] }
  const rmsPx: Record<'x' | 'y' | 'z', number> = { x: 0, y: 0, z: 0 }
  for (const name of AXES) {
    const list = residuals[name] ?? []
    residualsPx[name] = list
    rmsPx[name] = list.length ? Math.sqrt(list.reduce((sum, value) => sum + value * value, 0) / list.length) : 0
  }
  return { worldToCamera: rotation, residualsPx, rmsPx, vanishingPoints: vanishingOf(k, rotation) }
}

/** soft-L1 代价。 */
function totalCost(groups: Readonly<Record<string, Group>>, k: Mat3, rotation: Mat3, lossScale: number): number {
  const residuals = residualsOf(groups, k, rotation)
  let cost = 0
  for (const [name, group] of Object.entries(groups)) {
    for (const residual of residuals[name] ?? []) {
      const abs = Math.abs(residual)
      cost += group.weight * group.weight * (abs <= lossScale ? abs * abs : 2 * lossScale * abs - lossScale * lossScale)
    }
  }
  return cost
}

/** 旋转矩阵转欧拉角（弧度，XYZ 顺序）。 */
export function rotationToEuler(m: Mat3): [number, number, number] {
  const m00 = m[0]
  const m10 = m[3]
  const m11 = m[4]
  const m12 = m[5]
  const m20 = m[6]
  const m21 = m[7]
  const m22 = m[8]
  const y = Math.asin(Math.max(-1, Math.min(1, -m20)))
  if (Math.abs(m20) < 0.9999) return [Math.atan2(m21, m22), y, Math.atan2(m10, m00)]
  return [Math.atan2(-m12, m11), y, 0]
}
