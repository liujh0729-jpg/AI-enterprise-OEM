/**
 * 点云 → 代理网格（1~4 档）。
 *
 * 1 档是包围盒代理（最粗），2~4 档用体素化 + 暴露面提取生成封闭外壳，
 * 体素粒度由目标三角形预算决定：档位越高预算越大、体素越小，因此越细。
 * 全部为纯函数，同一输入永远得到同一输出。
 */

import type { TierMesh } from './types.ts'

/** 三档细分档位（2~4）的三角形预算。 */
const TIER_BUDGETS = { 2: 1500, 3: 6000, 4: 24000 } as const
const TIER_NAMES = { 1: '基础代理', 2: '粗模', 3: '中模', 4: '细模' } as const

type Point3 = readonly [number, number, number]

interface Bounds {
  readonly min: Point3
  readonly max: Point3
}

function boundsOf(points: readonly Point3[]): Bounds | undefined {
  const first = points[0]
  if (!first) return undefined
  let minX = first[0], minY = first[1], minZ = first[2]
  let maxX = minX, maxY = minY, maxZ = minZ
  for (const point of points) {
    if (point[0] < minX) minX = point[0]
    if (point[1] < minY) minY = point[1]
    if (point[2] < minZ) minZ = point[2]
    if (point[0] > maxX) maxX = point[0]
    if (point[1] > maxY) maxY = point[1]
    if (point[2] > maxZ) maxZ = point[2]
  }
  // 退化为平面时给一个最小厚度，避免零体积网格。
  const pad = (a: number, b: number): [number, number] => (b - a < 1e-6 ? [a - 0.5, b + 0.5] : [a, b])
  const [x0, x1] = pad(minX, maxX)
  const [y0, y1] = pad(minY, maxY)
  const [z0, z1] = pad(minZ, maxZ)
  return { min: [x0, y0, z0], max: [x1, y1, z1] }
}

/** 包围盒代理网格：8 个顶点、12 个三角形。 */
export function boundingBoxMesh(points: readonly Point3[]): { positions: Float32Array; indices: Uint32Array } | undefined {
  const bounds = boundsOf(points)
  if (!bounds) return undefined
  const { min, max } = bounds
  const positions = new Float32Array([
    min[0], min[1], min[2], max[0], min[1], min[2], max[0], max[1], min[2], min[0], max[1], min[2],
    min[0], min[1], max[2], max[0], min[1], max[2], max[0], max[1], max[2], min[0], max[1], max[2],
  ])
  const indices = new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
    1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
  ])
  return { positions, indices }
}

/** 体素键：把坐标量化到整数格。 */
function voxelKey(ix: number, iy: number, iz: number): string {
  return `${ix},${iy},${iz}`
}

/**
 * 体素外壳：把点量化进体素，只保留碰到空邻格的面。
 *
 * @param points 点云
 * @param voxelSize 体素边长
 * @returns 顶点与索引；没有点时返回 undefined
 */
export function voxelSurface(points: readonly Point3[], voxelSize: number): { positions: Float32Array; indices: Uint32Array } | undefined {
  if (points.length === 0 || voxelSize <= 0) return undefined
  const bounds = boundsOf(points)
  if (!bounds) return undefined
  const origin = bounds.min
  const occupied = new Set<string>()
  for (const point of points) {
    const ix = Math.floor((point[0] - origin[0]) / voxelSize)
    const iy = Math.floor((point[1] - origin[1]) / voxelSize)
    const iz = Math.floor((point[2] - origin[2]) / voxelSize)
    occupied.add(voxelKey(ix, iy, iz))
  }

  // 六个方向的邻格偏移与对应的四边形（逆时针，外法线朝外）。
  const faces: readonly { readonly dir: Point3; readonly corners: readonly Point3[] }[] = [
    { dir: [-1, 0, 0], corners: [[0, 0, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1]] },
    { dir: [1, 0, 0], corners: [[1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]] },
    { dir: [0, -1, 0], corners: [[0, 0, 0], [0, 0, 1], [1, 0, 1], [1, 0, 0]] },
    { dir: [0, 1, 0], corners: [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]] },
    { dir: [0, 0, -1], corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] },
    { dir: [0, 0, 1], corners: [[0, 0, 1], [0, 1, 1], [1, 1, 1], [1, 0, 1]] },
  ]

  const vertexIndex = new Map<string, number>()
  const positions: number[] = []
  const indices: number[] = []
  const vertexOf = (x: number, y: number, z: number): number => {
    const key = `${x},${y},${z}`
    const existing = vertexIndex.get(key)
    if (existing !== undefined) return existing
    const index = positions.length / 3
    positions.push(x, y, z)
    vertexIndex.set(key, index)
    return index
  }

  for (const cell of occupied) {
    const [ix, iy, iz] = cell.split(',').map(Number) as [number, number, number]
    for (const face of faces) {
      const neighbor = voxelKey(ix + face.dir[0], iy + face.dir[1], iz + face.dir[2])
      if (occupied.has(neighbor)) continue
      const quad = face.corners.map(corner => vertexOf(ix + corner[0], iy + corner[1], iz + corner[2]))
      const [a, b, c, d] = quad as [number, number, number, number]
      indices.push(a, b, c, a, c, d)
    }
  }
  if (indices.length === 0) return undefined
  // 单位体素坐标 → 世界坐标。
  const world = new Float32Array(positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    world[i] = origin[0] + (positions[i] ?? 0) * voxelSize
    world[i + 1] = origin[1] + (positions[i + 1] ?? 0) * voxelSize
    world[i + 2] = origin[2] + (positions[i + 2] ?? 0) * voxelSize
  }
  return { positions: world, indices: Uint32Array.from(indices) }
}

/**
 * 在候选体素粒度里挑选满足三角形预算的最细一档。
 *
 * @param points 点云
 * @param maxTriangles 三角形上限
 * @param diagonal 包围盒对角线长度
 */
function bestVoxelSurface(points: readonly Point3[], maxTriangles: number, diagonal: number): { positions: Float32Array; indices: Uint32Array } | undefined {
  // 三角形数随 divisions 大致单调递增，二分找不超预算的最大 divisions。
  const at = (divisions: number): { positions: Float32Array; indices: Uint32Array } | undefined =>
    voxelSurface(points, diagonal / divisions)
  let low = 4
  let high = 96
  let best: { positions: Float32Array; indices: Uint32Array } | undefined = at(low)
  if (best && best.indices.length / 3 > maxTriangles) return best
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const surface = at(mid)
    if (surface && surface.indices.length / 3 <= maxTriangles) {
      best = surface
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return best
}

/**
 * 生成 1~4 档代理网格。
 *
 * @param points 点云（相机坐标系）
 * @returns 四档网格；没有点时返回空数组
 */
export function buildTiers(points: readonly Point3[]): TierMesh[] {
  if (points.length === 0) return []
  const bounds = boundsOf(points)
  if (!bounds) return []
  const diagonal = Math.hypot(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  )
  const tiers: TierMesh[] = []
  const box = boundingBoxMesh(points)
  if (box) {
    tiers.push({
      tier: 1,
      name: TIER_NAMES[1],
      positions: box.positions,
      indices: box.indices,
      triangleCount: box.indices.length / 3,
      pointCount: points.length,
    })
  }
  for (const tier of [2, 3, 4] as const) {
    const surface = bestVoxelSurface(points, TIER_BUDGETS[tier], diagonal)
    if (!surface) continue
    tiers.push({
      tier,
      name: TIER_NAMES[tier],
      positions: surface.positions,
      indices: surface.indices,
      triangleCount: surface.indices.length / 3,
      pointCount: points.length,
    })
  }
  return tiers
}
