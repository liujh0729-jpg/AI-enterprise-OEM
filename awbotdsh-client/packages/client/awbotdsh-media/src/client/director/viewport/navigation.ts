/**
 * 视口导航数学（纯函数）：环绕 / 平移 / 缩放 / 聚焦 / 正视图 / 顶视图 / 局部视图。
 *
 * 这里只做向量与相机参数的换算，不碰 three 对象：调用方把结果写回相机。
 * 约定：坐标均为 Y 轴向上的右手坐标（与 three 默认一致），距离单位为米。
 */

export type Vec3 = readonly [number, number, number]

export interface SphericalOrientation {
  /** 水平方位角（弧度），0 时相机在目标 +Z 方向。 */
  readonly azimuth: number
  /** 俯仰角（弧度），+π/2 为正上方。 */
  readonly elevation: number
  /** 相机到目标的距离。 */
  readonly distance: number
}

export interface OrbitState {
  readonly target: Vec3
  readonly azimuth: number
  readonly elevation: number
  readonly distance: number
}

/** 环绕 / 平移 / 缩放的输入量：像素位移与滚轮增量。 */
export interface NavigationInput {
  readonly dx?: number
  readonly dy?: number
  /** 滚轮增量；正值拉远。 */
  readonly wheel?: number
  readonly shift?: boolean
}

export const NAVIGATION_DEFAULTS = {
  orbitSpeed: 0.008,
  panSpeed: 0.0025,
  zoomSpeed: 0.12,
  minDistance: 0.1,
  maxDistance: 500,
  /** 俯仰角限制，避免相机翻到目标正上/正下方的奇异点。 */
  elevationLimit: Math.PI / 2 - 0.02,
} as const

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k]
const length = (a: Vec3): number => Math.hypot(a[0], a[1], a[2])
const normalize = (a: Vec3): Vec3 => {
  const len = length(a)
  return len > 1e-9 ? scale(a, 1 / len) : [0, 0, -1]
}
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

export const vecAdd = add
export const vecSub = sub
export const vecScale = scale
export const vecLength = length
export const vecNormalize = normalize
export const vecCross = cross

/** 球坐标 → 相对目标的相机位置。 */
export function orbitOffset(azimuth: number, elevation: number, distance: number): Vec3 {
  const horizontal = Math.cos(elevation) * distance
  return [horizontal * Math.sin(azimuth), Math.sin(elevation) * distance, horizontal * Math.cos(azimuth)]
}

/** 相机位置 = 目标 + 球坐标偏移。 */
export function orbitPosition(state: OrbitState): Vec3 {
  return add(state.target, orbitOffset(state.azimuth, state.elevation, state.distance))
}

/** 相机的前方单位向量（看向目标）。 */
export function forwardOf(state: OrbitState): Vec3 {
  return normalize(sub(state.target, orbitPosition(state)))
}

/** 相机右方单位向量（与世界上方叉乘）。 */
export function rightOf(state: OrbitState): Vec3 {
  return normalize(cross(forwardOf(state), [0, 1, 0]))
}

/** 相机上方单位向量。 */
export function upOf(state: OrbitState): Vec3 {
  return normalize(cross(rightOf(state), forwardOf(state)))
}

/**
 * 三键导航（Blender 语义）：
 * - 中键拖动 = 环绕（Shift 时改为平移）；
 * - 右键拖动 = 平移；滚轮 = 缩放。
 * 这里只暴露环绕、平移、缩放三个原子操作，按钮到操作的映射在组件里。
 */
export function orbit(state: OrbitState, dx: number, dy: number, speed = NAVIGATION_DEFAULTS.orbitSpeed): OrbitState {
  const limit = NAVIGATION_DEFAULTS.elevationLimit
  return {
    ...state,
    azimuth: state.azimuth - dx * speed,
    elevation: clamp(state.elevation + dy * speed, -limit, limit),
  }
}

/** 平移：沿相机右方与上方移动目标（相机随之移动，朝向不变）。 */
export function pan(state: OrbitState, dx: number, dy: number, speed = NAVIGATION_DEFAULTS.panSpeed): OrbitState {
  const right = rightOf(state)
  const up = upOf(state)
  const amount = state.distance * speed
  const delta = add(scale(right, -dx * amount), scale(up, dy * amount))
  return { ...state, target: add(state.target, delta) }
}

/** 缩放：滚轮按指数变化距离，夹在最小/最大距离之间。 */
export function zoom(state: OrbitState, wheel: number, speed = NAVIGATION_DEFAULTS.zoomSpeed): OrbitState {
  const next = state.distance * Math.exp(wheel * speed)
  return { ...state, distance: clamp(next, NAVIGATION_DEFAULTS.minDistance, NAVIGATION_DEFAULTS.maxDistance) }
}

/** 聚焦：保持朝向，把目标移到新的点，距离取包围球半径的合适倍数。 */
export function focus(state: OrbitState, point: Vec3, radius = 0): OrbitState {
  return {
    ...state,
    target: point,
    distance: clamp(
      Math.max(radius * 3, NAVIGATION_DEFAULTS.minDistance),
      NAVIGATION_DEFAULTS.minDistance,
      NAVIGATION_DEFAULTS.maxDistance,
    ),
  }
}

/** 六个标准视图；front/back 沿 Z 轴，top/bottom 沿 Y 轴，right/left 沿 X 轴。 */
export type StandardView = 'front' | 'back' | 'top' | 'bottom' | 'right' | 'left'

const VIEW_ANGLES: Readonly<Record<StandardView, { azimuth: number; elevation: number }>> = {
  front: { azimuth: 0, elevation: 0 },
  back: { azimuth: Math.PI, elevation: 0 },
  right: { azimuth: Math.PI / 2, elevation: 0 },
  left: { azimuth: -Math.PI / 2, elevation: 0 },
  top: { azimuth: 0, elevation: NAVIGATION_DEFAULTS.elevationLimit },
  bottom: { azimuth: 0, elevation: -NAVIGATION_DEFAULTS.elevationLimit },
}

/** 切到标准视图：只改朝向，保留目标与距离。 */
export function viewDirection(state: OrbitState, view: StandardView): OrbitState {
  const angles = VIEW_ANGLES[view]
  return { ...state, azimuth: angles.azimuth, elevation: angles.elevation }
}

/** 正视图（小键盘 1）与顶视图（小键盘 7）的常用入口。 */
export const frontView = (state: OrbitState): OrbitState => viewDirection(state, 'front')
export const topView = (state: OrbitState): OrbitState => viewDirection(state, 'top')

/** 视口工具条上的标准视角预设（顺序即按钮顺序）。 */
export const VIEW_PRESETS: readonly { readonly id: StandardView; readonly labelZh: string; readonly labelEn: string }[] = [
  { id: 'front', labelZh: '正视图', labelEn: 'Front' },
  { id: 'back', labelZh: '后视图', labelEn: 'Back' },
  { id: 'left', labelZh: '左视图', labelEn: 'Left' },
  { id: 'right', labelZh: '右视图', labelEn: 'Right' },
  { id: 'top', labelZh: '顶视图', labelEn: 'Top' },
  { id: 'bottom', labelZh: '底视图', labelEn: 'Bottom' },
]

/** 默认观察状态：目标在人体中部，斜前方 3/4 视角。 */
export const DEFAULT_ORBIT_VIEW: OrbitState = { target: [0, 1, 0], azimuth: 0.7, elevation: 0.45, distance: 8 }

/** 多视图布局：单视图、双视图（正视图 + 右视图）、四视图（正/右/顶/3D 透视）。 */
export type ViewportLayoutId = 'single' | 'dual' | 'quad'

/** 多视图布局定义：每个格子对应一个标准视角或自由透视视角。 */
export const VIEWPORT_LAYOUTS: readonly {
  readonly id: ViewportLayoutId
  readonly labelZh: string
  readonly labelEn: string
  readonly views: readonly (StandardView | 'perspective')[]
}[] = [
  { id: 'single', labelZh: '单视图', labelEn: 'Single view', views: ['perspective'] },
  { id: 'dual', labelZh: '双视图', labelEn: 'Dual view', views: ['front', 'right'] },
  { id: 'quad', labelZh: '四视图', labelEn: 'Quad view', views: ['front', 'right', 'top', 'perspective'] },
]

/** 取某个布局的默认视角列表。 */
export function layoutViews(layout: ViewportLayoutId): readonly (StandardView | 'perspective')[] {
  const found = VIEWPORT_LAYOUTS.find(item => item.id === layout)
  return found === undefined ? ['perspective'] : found.views
}

/** 每个格子的初始 OrbitState：perspective 用默认斜前方视角，标准视图按方向摆位。 */
export function initialViewFor(view: StandardView | 'perspective'): OrbitState {
  if (view === 'perspective') return DEFAULT_ORBIT_VIEW
  return viewDirection(DEFAULT_ORBIT_VIEW, view)
}

/** 按固定倍率缩放视口（工具条 +/− 按钮）：zoomIn 为 true 时拉近。 */
export function zoomStep(
  state: OrbitState,
  zoomIn: boolean,
  factor = 0.8,
): OrbitState {
  const next = state.distance * (zoomIn ? factor : 1 / factor)
  return {
    ...state,
    distance: clamp(next, NAVIGATION_DEFAULTS.minDistance, NAVIGATION_DEFAULTS.maxDistance),
  }
}

/** 重置观察状态到某预设视角的默认距离与目标。 */
export function resetViewState(state: OrbitState, view: StandardView): OrbitState {
  const angles = viewDirection(DEFAULT_ORBIT_VIEW, view)
  return { ...angles, target: state.target }
}

/**
 * 局部视图：以选中集合的包围盒中心为目标、包围球半径为距离。
 * 空盒返回 null，调用方保持原状态。
 */
export function localView(state: OrbitState, points: readonly Vec3[]): OrbitState | null {
  if (points.length === 0) return null
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const point of points) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis] ?? Infinity, point[axis] ?? 0)
      max[axis] = Math.max(max[axis] ?? -Infinity, point[axis] ?? 0)
    }
  }
  const center: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
  const radius = length(sub([max[0], max[1], max[2]], [min[0], min[1], min[2]])) / 2
  return focus(state, center, Math.max(radius, 0.5))
}

/** 世界包围盒（轴对齐）。 */
export interface Aabb {
  readonly min: Vec3
  readonly max: Vec3
}

export function aabbOf(points: readonly Vec3[]): Aabb | null {
  if (points.length === 0) return null
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (const point of points) {
    for (let axis = 0; axis < 3; axis += 1) {
      min[axis] = Math.min(min[axis] ?? Infinity, point[axis] ?? 0)
      max[axis] = Math.max(max[axis] ?? -Infinity, point[axis] ?? 0)
    }
  }
  return { min, max }
}

export function aabbCenter(box: Aabb): Vec3 {
  return [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]
}

export function aabbRadius(box: Aabb): number {
  return length(sub(box.max, box.min)) / 2
}

/** 由目标与相机位置反推环绕状态；距离过小时取最小距离。 */
export function orbitFromPosition(target: Vec3, position: Vec3): OrbitState {
  const offset = sub(position, target)
  const distance = clamp(length(offset), NAVIGATION_DEFAULTS.minDistance, NAVIGATION_DEFAULTS.maxDistance)
  const elevation = Math.asin(clamp(distance > 1e-9 ? offset[1] / distance : 0, -1, 1))
  const azimuth = Math.atan2(offset[0], offset[2])
  return { target, azimuth, elevation, distance }
}

/** 透视相机垂直视角（度）：35mm 等效焦距，传感器高 24mm。 */
export function perspectiveFov(focalLength: number): number {
  return (2 * Math.atan(12 / Math.max(1, focalLength)) * 180) / Math.PI
}

/** 正交相机高度：保持物体在世界中的大小不变，高度 = 距离 × 透视视角对应的半高。 */
export function orthoHeightFor(distance: number, fovDegrees: number): number {
  return 2 * distance * Math.tan((fovDegrees * Math.PI) / 360)
}

/** 正交相机可视半高：使正交画面与透视图在目标平面上大小一致。 */
export function orthoHalfHeightFor(distance: number, fovDegrees: number): number {
  return Math.max(0.01, distance * Math.tan((fovDegrees * Math.PI) / 360))
}
