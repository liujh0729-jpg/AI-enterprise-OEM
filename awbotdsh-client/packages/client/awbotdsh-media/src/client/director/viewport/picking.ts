/**
 * 视口对象拾取（纯函数）：3D 包围盒投影到屏幕、点选最前对象、框选相交、稳定深度排序。
 *
 * 不依赖 three：矩阵是 4x4 的列主序数组（与 three.Matrix4.elements 同序），
 * 屏幕坐标以视口左上角为原点、Y 向下（与 DOM 一致）。
 */

export type Vec3 = readonly [number, number, number]
export type Mat4 = readonly number[]

export interface ViewportSize {
  readonly width: number
  readonly height: number
}

/** 屏幕包围盒（像素，左上角原点）。 */
export interface ScreenBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 投影后的归一化设备坐标；`w` 是相机空间深度（透视除法前）。 */
export interface ProjectedPoint {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly w: number
}

/** 一个可拾取对象的屏幕包围盒与深度（越小越靠前）。 */
export interface PickCandidate {
  readonly id: string
  readonly box: ScreenBox
  readonly depth: number
}

/** 齐次坐标 w 的下限：更小的点在相机平面之后（或正好在平面上），不可见。 */
const W_EPSILON = 1e-6

/** 轴对齐包围盒的 8 个角点。 */
export function boxCorners(min: Vec3, max: Vec3): Vec3[] {
  const corners: Vec3[] = []
  for (const x of [min[0], max[0]]) {
    for (const y of [min[1], max[1]]) {
      for (const z of [min[2], max[2]]) corners.push([x, y, z])
    }
  }
  return corners
}

/** 把 3D 点乘投影矩阵得到 NDC；点在相机后方（w <= 0）或结果非有限时返回 null。 */
export function projectPoint(point: Vec3, matrix: Mat4): ProjectedPoint | null {
  const [x, y, z] = point
  const m = matrix
  const cx = (m[0] ?? 0) * x + (m[4] ?? 0) * y + (m[8] ?? 0) * z + (m[12] ?? 0)
  const cy = (m[1] ?? 0) * x + (m[5] ?? 0) * y + (m[9] ?? 0) * z + (m[13] ?? 0)
  const cz = (m[2] ?? 0) * x + (m[6] ?? 0) * y + (m[10] ?? 0) * z + (m[14] ?? 0)
  const cw = (m[3] ?? 0) * x + (m[7] ?? 0) * y + (m[11] ?? 0) * z + (m[15] ?? 0)
  if (!(cw > W_EPSILON)) return null
  const nx = cx / cw
  const ny = cy / cw
  const nz = cz / cw
  if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) return null
  return { x: nx, y: ny, z: nz, w: cw }
}

/**
 * 3D 包围盒角点 → 屏幕包围盒。
 *
 * 逐个角点投影，落在相机后方（w <= 0）的角点被剔除；全部角点都在相机后方时
 * 返回 null，调用方据此判定对象不可拾取。
 */
export function projectBox(corners: readonly Vec3[], matrix: Mat4, viewport: ViewportSize): ScreenBox | null {
  const width = Math.max(1, viewport.width)
  const height = Math.max(1, viewport.height)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let visible = 0
  for (const corner of corners) {
    const projected = projectPoint(corner, matrix)
    if (!projected) continue
    const x = (projected.x * 0.5 + 0.5) * width
    const y = (0.5 - projected.y * 0.5) * height
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
    visible += 1
  }
  if (visible === 0) return null
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/** 点是否落在包围盒内（边界算命中）。 */
export function boxContainsPoint(box: ScreenBox, x: number, y: number): boolean {
  return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height
}

/** 两个屏幕矩形是否相交（贴边算相交，因此也覆盖包含关系）。 */
export function boxesIntersect(a: ScreenBox, b: ScreenBox): boolean {
  return a.x <= b.x + b.width && b.x <= a.x + a.width
    && a.y <= b.y + b.height && b.y <= a.y + a.height
}

/** 稳定排序：先按深度（越小越靠前），同深度按 id 字典序。 */
function compareCandidates(a: PickCandidate, b: PickCandidate): number {
  if (a.depth !== b.depth) return a.depth - b.depth
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** 点选：返回包含该点的最靠前对象 id；没有命中返回 undefined。 */
export function pickTopmost(candidates: readonly PickCandidate[], x: number, y: number): string | undefined {
  const hits = candidates.filter(candidate => boxContainsPoint(candidate.box, x, y)).sort(compareCandidates)
  return hits[0]?.id
}

/** 悬停：与点选相同，取最靠前的命中对象。 */
export function hoverTarget(candidates: readonly PickCandidate[], x: number, y: number): string | undefined {
  return pickTopmost(candidates, x, y)
}

/**
 * 框选：屏幕矩形与包围盒相交（或被其包含）的对象 id，按深度稳定排序。
 */
export function boxesInRect(candidates: readonly PickCandidate[], rect: ScreenBox): string[] {
  return candidates
    .filter(candidate => boxesIntersect(candidate.box, rect))
    .sort(compareCandidates)
    .map(candidate => candidate.id)
}
