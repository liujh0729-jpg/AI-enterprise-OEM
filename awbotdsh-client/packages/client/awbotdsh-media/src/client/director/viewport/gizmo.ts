/**
 * Gizmo 纯函数：屏幕射线到轴、拖拽换算（移动 / 旋转 / 缩放）、吸附。
 *
 * 不依赖 three：向量是元组，矩阵是 4x4 的列主序数组（与 three.Matrix4.elements
 * 同序），调用方可以把结果直接写回 Object3D。
 */

export type Vec3 = readonly [number, number, number]
export type Mat4 = readonly number[]

export type GizmoMode = 'translate' | 'rotate' | 'scale'
export type GizmoSpace = 'world' | 'local'
export type GizmoAxis = 'x' | 'y' | 'z' | 'xy' | 'yz' | 'xz' | 'screen'

export interface Ray {
  readonly origin: Vec3
  readonly direction: Vec3
}

export interface Plane {
  /** 平面上一点。 */
  readonly point: Vec3
  /** 单位法线。 */
  readonly normal: Vec3
}

const AXIS_INDEX: Readonly<Record<'x' | 'y' | 'z', number>> = { x: 0, y: 1, z: 2 }

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k]
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2])
const norm = (a: Vec3): Vec3 => {
  const l = len(a)
  return l > 1e-9 ? mul(a, 1 / l) : [0, 0, 0]
}

export const vecDot = dot
export const vecCross = cross
export const vecLength = len
export const vecNormalize = norm

/** 射线与平面求交；平行或交点在射线背后时返回 null。 */
export function rayPlane(ray: Ray, plane: Plane): Vec3 | null {
  const denominator = dot(ray.direction, plane.normal)
  if (Math.abs(denominator) < 1e-8) return null
  const t = dot(sub(plane.point, ray.origin), plane.normal) / denominator
  if (t < 0) return null
  return add(ray.origin, mul(ray.direction, t))
}

/**
 * 射线与某条轴的最接近点参数（轴上的标量距离，从 origin 起算）。
 * 用两条异面直线的最近点公式；退化（平行）时返回 origin 在射线上的投影。
 */
export function rayAxisParameter(ray: Ray, axisOrigin: Vec3, axisDirection: Vec3): number {
  const u = norm(axisDirection)
  const v = norm(ray.direction)
  const w0 = sub(axisOrigin, ray.origin)
  const a = dot(u, u)
  const b = dot(u, v)
  const c = dot(v, v)
  const d = dot(u, w0)
  const e = dot(v, w0)
  const denominator = a * c - b * b
  if (Math.abs(denominator) < 1e-8) return dot(sub(ray.origin, axisOrigin), u)
  return (b * e - c * d) / denominator
}

/** 拖拽起点快照：轴原点、方向、初始标量参数与初始变换。 */
export interface AxisDragStart {
  readonly axisOrigin: Vec3
  readonly axisDirection: Vec3
  readonly parameter: number
}

export interface TransformStart {
  readonly position: Vec3
  readonly rotation: Vec3
  readonly scale: Vec3
}

/** 射线在轴上建立拖拽起点；点在轴上时返回 null。 */
export function beginAxisDrag(ray: Ray, axisOrigin: Vec3, axisDirection: Vec3): AxisDragStart | null {
  if (len(axisDirection) < 1e-9) return null
  return { axisOrigin, axisDirection: norm(axisDirection), parameter: rayAxisParameter(ray, axisOrigin, axisDirection) }
}

/** 吸附：把值四舍五入到增量倍数；增量为 0 时原样返回。 */
export function snapValue(value: number, increment: number): number {
  if (!(increment > 0)) return value
  return Math.round(value / increment) * increment
}

/** 角度吸附（弧度）：按角度增量取整，增量 0 时原样返回。 */
export function snapAngle(value: number, incrementDegrees: number): number {
  if (!(incrementDegrees > 0)) return value
  const step = (incrementDegrees * Math.PI) / 180
  return Math.round(value / step) * step
}

export interface GizmoDragOptions {
  readonly mode: GizmoMode
  readonly axis: GizmoAxis
  readonly start: TransformStart
  readonly drag: AxisDragStart
  /** 网格吸附增量（移动/缩放）；0 关闭。 */
  readonly snap?: number
  /** 角度吸附（度）；0 关闭。 */
  readonly angleSnap?: number
  /** 缩放时的屏幕像素比例基准，避免远处拖拽过于灵敏。 */
  readonly scaleReference?: number
}

/**
 * 拖拽换算：由当前射线算出新的变换。
 *
 * - 移动：沿轴位移 = 参数差；
 * - 旋转：绕轴的角度 = 参数差 / 力臂（力臂取轴原点到拖拽平面的距离近似）；
 * - 缩放：沿轴的比例 = 1 + 参数差 / 基准长度。
 * `xy`/`yz`/`xz`/`screen` 面拖拽按平面交点换算，返回两个分量的位移。
 */
export function dragTransform(
  ray: Ray,
  options: GizmoDragOptions,
): { position: Vec3; rotation: Vec3; scale: Vec3 } {
  const { mode, axis, start, drag, snap = 0, angleSnap = 0, scaleReference = 1 } = options
  const axisIndex = axis === 'x' || axis === 'y' || axis === 'z' ? AXIS_INDEX[axis] : null
  if (axisIndex === null) {
    // 面拖拽：取轴平面上的交点差。
    const normal: Vec3 = axis === 'screen'
      ? norm(ray.direction)
      : axis === 'xy' ? [0, 0, 1] : axis === 'yz' ? [1, 0, 0] : [0, 1, 0]
    const hit = rayPlane(ray, { point: drag.axisOrigin, normal })
    const base = add(drag.axisOrigin, mul(drag.axisDirection, drag.parameter))
    if (!hit) return { position: start.position, rotation: start.rotation, scale: start.scale }
    const delta = sub(hit, base)
    const position: Vec3 = mode === 'translate'
      ? add(start.position, snap === 0 ? delta : [snapValue(delta[0], snap), snapValue(delta[1], snap), snapValue(delta[2], snap)])
      : start.position
    return { position, rotation: start.rotation, scale: start.scale }
  }
  const parameter = rayAxisParameter(ray, drag.axisOrigin, drag.axisDirection)
  const delta = parameter - drag.parameter
  const index = axisIndex
  if (mode === 'translate') {
    const amount = snap === 0 ? delta : snapValue(delta, snap)
    const position: [number, number, number] = [start.position[0], start.position[1], start.position[2]]
    position[index] = (position[index] ?? 0) + amount
    return { position, rotation: start.rotation, scale: start.scale }
  }
  if (mode === 'rotate') {
    const lever = Math.max(0.25, len(sub(drag.axisOrigin, ray.origin)))
    const angle = snapAngle(delta / lever, angleSnap)
    const rotation: [number, number, number] = [start.rotation[0], start.rotation[1], start.rotation[2]]
    rotation[index] = (rotation[index] ?? 0) + angle
    return { position: start.position, rotation, scale: start.scale }
  }
  const factor = snap === 0
    ? 1 + delta / Math.max(0.25, scaleReference)
    : 1 + snapValue(delta / Math.max(0.25, scaleReference), snap)
  const scale: [number, number, number] = [start.scale[0], start.scale[1], start.scale[2]]
  scale[index] = Math.max(0.01, (start.scale[index] ?? 1) * Math.max(0.01, factor))
  return { position: start.position, rotation: start.rotation, scale }
}

/** 轴在世界坐标下的方向：局部空间取矩阵对应列，世界空间为单位轴。 */
export function axisDirection(space: GizmoSpace, axis: 'x' | 'y' | 'z', matrix?: Mat4): Vec3 {
  if (space === 'world' || !matrix) return axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1]
  const index = AXIS_INDEX[axis] * 4
  return norm([matrix[index] ?? 0, matrix[index + 1] ?? 0, matrix[index + 2] ?? 0])
}

/** 变换的欧拉角 → 3x3 旋转矩阵（列主序 4x4），用于局部坐标轴。 */
export function eulerMatrix(rotation: Vec3): Mat4 {
  const [x, y, z] = rotation
  const cx = Math.cos(x)
  const sx = Math.sin(x)
  const cy = Math.cos(y)
  const sy = Math.sin(y)
  const cz = Math.cos(z)
  const sz = Math.sin(z)
  // R = Rz * Ry * Rx（three 的 'XYZ' 顺序为内旋，等价于此乘积）。
  const m00 = cz * cy
  const m01 = cz * sy * sx - sz * cx
  const m02 = cz * sy * cx + sz * sx
  const m10 = sz * cy
  const m11 = sz * sy * sx + cz * cx
  const m12 = sz * sy * cx - cz * sx
  const m20 = -sy
  const m21 = cy * sx
  const m22 = cy * cx
  return [m00, m10, m20, 0, m01, m11, m21, 0, m02, m12, m22, 0, 0, 0, 0, 1]
}

/** 屏幕坐标 → 归一化设备坐标（NDC），范围 -1..1，Y 向上。 */
export function screenToNdc(x: number, y: number, width: number, height: number): [number, number] {
  const w = Math.max(1, width)
  const h = Math.max(1, height)
  return [(x / w) * 2 - 1, -(y / h) * 2 + 1]
}

/** 由相机位置与目标构造射线方向（透视相机近似）。 */
export function rayFromCamera(eye: Vec3, ndc: [number, number], fovDegrees: number, aspect: number): Ray {
  const halfHeight = Math.tan((fovDegrees * Math.PI) / 360)
  const halfWidth = halfHeight * Math.max(0.01, aspect)
  const forward = norm(sub([0, 0, 0], eye))
  const right = norm(cross(forward, [0, 1, 0]))
  const up = norm(cross(right, forward))
  const direction = norm(add(forward, add(mul(right, ndc[0] * halfWidth), mul(up, ndc[1] * halfHeight))))
  return { origin: eye, direction }
}

/** 矩形框选：两个屏幕点围成的矩形，命中测试用。 */
export interface ScreenRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export function rectFromPoints(ax: number, ay: number, bx: number, by: number): ScreenRect {
  return {
    x: Math.min(ax, bx),
    y: Math.min(ay, by),
    width: Math.abs(ax - bx),
    height: Math.abs(ay - by),
  }
}

export function rectContains(rect: ScreenRect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height
}

/** 多选切换：加选（Shift）时在集合里切换，普通点选时替换为单元素。 */
export function nextSelection(current: readonly string[], id: string, additive: boolean): string[] {
  if (!additive) return id ? [id] : []
  if (!id) return [...current]
  return current.includes(id) ? current.filter(item => item !== id) : [...current, id]
}
