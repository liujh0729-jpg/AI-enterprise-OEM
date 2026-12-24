/**
 * 内置布料模拟：基于位置的动力学（PBD）纯函数实现。
 *
 * 熔炼自 Style3D 的布料模拟能力：距离约束保持布面形状、碰撞约束让人体贴合、
 * 重力与风力驱动下垂、摩擦与阻尼决定收敛。浏览器端逐帧调用做实时试衣预览，
 * 宿主端跑完整帧序列做快照/视频/GLB 导出。
 *
 * 全部是纯函数 + 可序列化状态，不依赖 three.js 或任何外部软件。
 */
import type { GarmentDocument, GarmentSimulateOptions } from '../../../contract/garment.js'
import type { AvatarMeasure, PieceMesh } from './geometry.js'
import { avatarMeasure, buildGarmentMeshes, torsoRadiusAt } from './geometry.js'

/** 读取数值数组中的元素：仅在异常越界时回落 0，正常下标与直接访问一致。 */
function num(arr: Float32Array, index: number): number {
  return arr[index] ?? 0
}


/** 一个可模拟片区的状态。 */
export interface PieceState {
  readonly pieceId: string
  /** 当前顶点位置（米，展平 x,y,z），可原地修改。 */
  positions: Float32Array
  /** 上一帧位置（用于速度推导，Verlet 积分）。 */
  previous: Float32Array
  /** 初始（未模拟）位置，重置用。 */
  readonly rest: Float32Array
  /** 物理约束（i, j, restLength 三元组展平）。 */
  readonly constraints: Float32Array
  /** 顶点是否被钉住（例如领口/腰口固定在人身上）。 */
  readonly pinned: Uint8Array
  readonly columns: number
  readonly rows: number
}

/** 完整模拟状态：所有片区的顶点。 */
export interface GarmentSimState {
  readonly measure: AvatarMeasure
  readonly pieces: readonly PieceState[]
  /** 已模拟的帧数。 */
  frame: number
  readonly options: GarmentSimulateOptions
}

/** 编辑器网格的默认网格密度（列 × 行）。 */
export const MESH_COLUMNS = 24
export const MESH_ROWS = 16

/** 由文档创建一份初始模拟状态（以当前版型网格为初始位置）。 */
export function createSimState(document: GarmentDocument): GarmentSimState {
  const measure = avatarMeasure(document.avatarPreset)
  const meshes = buildGarmentMeshes(document)
  const pieces: PieceState[] = meshes.map((mesh) => {
    const rest = new Float32Array(mesh.positions)
    const pinned = new Uint8Array((mesh.columns + 1) * (mesh.rows + 1))
    // 衣身顶行（肩部）和裙片上沿钉在人身上，模拟时保持挂住。
    if (mesh.pieceId.startsWith('piece_bodice') || mesh.pieceId === 'piece_body' || mesh.pieceId === 'piece_waist') {
      for (let col = 0; col <= mesh.columns; col += 1) pinned[mesh.rows * (mesh.columns + 1) + col] = 1
    }
    if (mesh.pieceId === 'piece_skirt' || mesh.pieceId === 'piece_leg_l' || mesh.pieceId === 'piece_leg_r') {
      for (let col = 0; col <= mesh.columns; col += 1) pinned[mesh.rows * (mesh.columns + 1) + col] = 1
    }
    return {
      pieceId: mesh.pieceId,
      positions: new Float32Array(mesh.positions),
      previous: new Float32Array(mesh.positions),
      rest,
      constraints: mesh.constraints,
      pinned,
      columns: mesh.columns,
      rows: mesh.rows,
    }
  })
  return {
    measure,
    pieces,
    frame: 0,
    options: { ...document.simulate },
  }
}

/** 碰撞：把顶点推到人体躯干椭圆之外（保留松量 1cm），并限制在地面以上。 */
function collide(position: Float32Array, index: number, measure: AvatarMeasure, groundHeight: number): void {
  const offset = index * 3
  let x = num(position, offset)
  let y = num(position, offset + 1)
  let z = num(position, offset + 2)
  if (y < groundHeight + 0.005) y = groundHeight + 0.005
  const radius = torsoRadiusAt(measure, y)
  if (radius) {
    const margin = 0.012
    const rx = radius.rx + margin
    const rz = radius.rz + margin
    // 椭圆归一化半径：< 1 说明在人体内部，沿径向推到表面。
    const norm = Math.hypot(x / rx, z / rz)
    if (norm < 1 && norm > 1e-6) {
      const scale = 1 / norm
      x *= scale
      z *= scale
    }
  }
  position[offset] = x
  position[offset + 1] = y
  position[offset + 2] = z
}

/** 跑一帧 PBD：Verlet 积分 → 碰撞 → 距离约束迭代。 */
export function stepSimulation(state: GarmentSimState): GarmentSimState {
  const { measure, options } = state
  const dt = 1 / 60
  const gravity = options.gravity
  const damping = 1 - Math.min(0.99, Math.max(0, options.airDamping))
  const friction = Math.min(1, Math.max(0, options.friction))
  const wind = options.wind
  const time = state.frame * dt

  for (const piece of state.pieces) {
    const count = piece.positions.length / 3
    const pos = piece.positions
    const prev = piece.previous
    // 1) Verlet 积分 + 外力。
    for (let i = 0; i < count; i += 1) {
      const o = i * 3
      if (piece.pinned[i]) {
        prev[o] = num(pos, o)
        prev[o + 1] = num(pos, o + 1)
        prev[o + 2] = num(pos, o + 2)
        continue
      }
      const vx = (num(pos, o) - num(prev, o)) * damping
      const vy = (num(pos, o + 1) - num(prev, o + 1)) * damping
      const vz = (num(pos, o + 2) - num(prev, o + 2)) * damping
      const windX = wind * 0.008 * Math.sin(time * 2.1 + num(pos, o + 1) * 8)
      const windZ = wind * 0.012 * Math.cos(time * 1.7 + num(pos, o) * 6)
      prev[o] = num(pos, o)
      prev[o + 1] = num(pos, o + 1)
      prev[o + 2] = num(pos, o + 2)
      pos[o] = num(pos, o) + vx * (1 - friction * 0.2) + windX * dt * dt * 60
      pos[o + 1] = num(pos, o + 1) + vy - gravity * dt * dt
      pos[o + 2] = num(pos, o + 2) + vz * (1 - friction * 0.2) + windZ * dt * dt * 60
    }
    // 2) 碰撞。
    for (let i = 0; i < count; i += 1) {
      if (piece.pinned[i]) continue
      collide(pos, i, measure, options.groundHeight)
    }
    // 3) 距离约束迭代（每帧的 iterations 缩放为较小的迭代次数以保证帧率）。
    const iterations = Math.max(1, Math.min(12, Math.round(options.iterations / 10)))
    const constraints = piece.constraints
    const edgeCount = constraints.length / 3
    for (let iter = 0; iter < iterations; iter += 1) {
      for (let e = 0; e < edgeCount; e += 1) {
        const i = num(constraints, e * 3)
        const j = num(constraints, e * 3 + 1)
        const rest = num(constraints, e * 3 + 2)
        const oi = i * 3
        const oj = j * 3
        const dx = num(pos, oj) - num(pos, oi)
        const dy = num(pos, oj + 1) - num(pos, oi + 1)
        const dz = num(pos, oj + 2) - num(pos, oi + 2)
        const length = Math.hypot(dx, dy, dz)
        if (length < 1e-6) continue
        const diff = (length - rest) / length
        const pi = piece.pinned[i] ? 0 : 0.5
        const pj = piece.pinned[j] ? 0 : 0.5
        pos[oi] = num(pos, oi) + dx * diff * pi
        pos[oi + 1] = num(pos, oi + 1) + dy * diff * pi
        pos[oi + 2] = num(pos, oi + 2) + dz * diff * pi
        pos[oj] = num(pos, oj) - dx * diff * pj
        pos[oj + 1] = num(pos, oj + 1) - dy * diff * pj
        pos[oj + 2] = num(pos, oj + 2) - dz * diff * pj
      }
      for (let i = 0; i < count; i += 1) {
        if (piece.pinned[i]) continue
        collide(pos, i, measure, options.groundHeight)
      }
    }
  }
  return { ...state, frame: state.frame + 1 }
}

/** 把模拟结果回写到 three.js 可读的网格结构里（返回每个片区的 positions）。 */
export function snapshotPositions(state: GarmentSimState): Record<string, Float32Array> {
  const out: Record<string, Float32Array> = {}
  for (const piece of state.pieces) out[piece.pieceId] = piece.positions
  return out
}

/** 计算布料的平均位移（用于判断是否收敛）。 */
export function averageDisplacement(state: GarmentSimState): number {
  let total = 0
  let count = 0
  for (const piece of state.pieces) {
    const pos = piece.positions
    const rest = piece.rest
    for (let i = 0; i < pos.length; i += 3) {
      const dx = num(pos, i) - num(rest, i)
      const dy = num(pos, i + 1) - num(rest, i + 1)
      const dz = num(pos, i + 2) - num(rest, i + 2)
      total += Math.hypot(dx, dy, dz)
      count += 1
    }
  }
  return count === 0 ? 0 : total / count
}

/** 把网格顶点按模拟结果发出去（供导出使用）。 */
export function meshPositions(mesh: PieceMesh, state: GarmentSimState): Float32Array {
  const piece = state.pieces.find(item => item.pieceId === mesh.pieceId)
  return piece ? piece.positions : mesh.positions
}
