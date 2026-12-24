/**
 * 内置 3D 服装几何与布料建模：把版型片区映射到人体表面网格，并生成缝线与物理约束。
 *
 * 本文件与 `src/client/garment/engine/geometry.ts` 内容一致（客户端不能 import 宿主实现，
 * 见 ARCHITECTURE §2/§7）；修改时需要同步两份。
 *
 * 坐标约定：米，y 向上，人体脚底 y=0，正面朝 +z，左右按人体自身（+x 为人体左侧）。
 */
import type {
  GarmentArrangement,
  GarmentDocument,
  GarmentFabric,
  GarmentPatternPiece,
  GarmentSimulateOptions,
} from '../../../contract/garment.js'
import { GARMENT_AVATAR_PRESETS } from '../../../contract/garment.js'

/** 读取数值数组中的元素：仅在异常越界时回落 0，正常下标与直接访问一致。 */
function num(arr: Float32Array, index: number): number {
  return arr[index] ?? 0
}


/** 一个片区生成的三角网格 + 物理顶点。 */
export interface PieceMesh {
  readonly pieceId: string
  readonly fabric: GarmentFabric
  readonly visible: boolean
  /** 顶点坐标（米，展平为 x,y,z）。 */
  readonly positions: Float32Array
  /** 三角面索引（每 3 个为一个三角形）。 */
  readonly indices: Uint32Array
  /** 每行/列顶点数。 */
  readonly columns: number
  readonly rows: number
  /** 物理约束（距离约束的顶点对与初始长度）。 */
  readonly constraints: Float32Array
}

/** 试衣人体的关键尺寸（由体型预设推导，单位米）。 */
export interface AvatarMeasure {
  readonly height: number
  readonly bust: number
  readonly waist: number
  readonly hip: number
  readonly shoulderY: number
  readonly hipY: number
  readonly headY: number
}

/** 从体型预设推导人体尺寸。 */
export function avatarMeasure(presetId: string): AvatarMeasure {
  const preset = GARMENT_AVATAR_PRESETS.find(item => item.id === presetId) ?? GARMENT_AVATAR_PRESETS[0]
  if (preset === undefined) throw new Error('缺少内置人体体型预设')
  const height = preset.heightCm / 100
  return {
    height,
    bust: preset.bustCm / 100,
    waist: preset.waistCm / 100,
    hip: preset.hipCm / 100,
    shoulderY: height * 0.82,
    hipY: height * 0.5,
    headY: height * 0.93,
  }
}

/** 人体在高度 y 处的椭圆半径（rx 半宽、rz 半厚）；不在躯干范围时返回 null。 */
export function torsoRadiusAt(measure: AvatarMeasure, y: number): { rx: number; rz: number } | null {
  const top = measure.shoulderY
  const bottom = measure.hipY * 0.78
  if (y > top + 0.02 || y < bottom - 0.02) return null
  const hipY = measure.hipY
  const waistY = measure.hipY + (measure.shoulderY - measure.hipY) * 0.35
  const bustY = measure.hipY + (measure.shoulderY - measure.hipY) * 0.72
  const lerp = (a: number, b: number, k: number): number => a + (b - a) * k
  let width: number
  if (y <= hipY) width = measure.hip
  else if (y <= waistY) width = lerp(measure.hip, measure.waist, (y - hipY) / Math.max(0.01, waistY - hipY))
  else if (y <= bustY) width = lerp(measure.waist, measure.bust, (y - waistY) / Math.max(0.01, bustY - waistY))
  else width = lerp(measure.bust, measure.bust * 0.92, (y - bustY) / Math.max(0.01, top - bustY))
  const rx = width / (2 * Math.PI)
  const rz = rx * 0.68
  return { rx, rz }
}

/** 片区对应的垂直区间（米）。 */
function verticalRange(piece: GarmentPatternPiece, measure: AvatarMeasure): { y0: number; y1: number } {
  if (piece.region === 'skirt') {
    const top = measure.hipY * 1.02
    const bottom = measure.hipY * 0.38
    return { y0: bottom + (top - bottom) * piece.startRatio, y1: bottom + (top - bottom) * piece.endRatio }
  }
  if (piece.region === 'leftSleeve' || piece.region === 'rightSleeve') {
    const shoulder = measure.shoulderY
    const wrist = measure.shoulderY - measure.height * 0.36
    return { y0: wrist + (shoulder - wrist) * piece.startRatio, y1: wrist + (shoulder - wrist) * piece.endRatio }
  }
  const top = measure.shoulderY + 0.01
  const bottom = measure.hipY * 0.78
  return { y0: bottom + (top - bottom) * piece.startRatio, y1: bottom + (top - bottom) * piece.endRatio }
}

/** 试衣摆位：把局部坐标变换到项目坐标。 */
function arrange(x: number, y: number, z: number, arrangement: GarmentArrangement): [number, number, number] {
  const angle = (arrangement.rotationDeg * Math.PI) / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const s = arrangement.scale
  return [(x * cos - z * sin) * s, y * s + arrangement.offsetY, (x * sin + z * cos) * s]
}

/** 沿一条曲线生成（rows × columns）顶点网格。 */
function surfaceMesh(params: {
  piece: GarmentPatternPiece
  fabric: GarmentFabric
  arrangement: GarmentArrangement
  columns: number
  rows: number
  pointAt: (u: number, v: number) => [number, number, number]
}): PieceMesh {
  const { piece, fabric, arrangement, columns, rows, pointAt } = params
  const positions = new Float32Array((columns + 1) * (rows + 1) * 3)
  for (let row = 0; row <= rows; row += 1) {
    const v = row / rows
    for (let col = 0; col <= columns; col += 1) {
      const u = col / columns
      const local = pointAt(u, v)
      const [x, y, z] = arrange(local[0], local[1], local[2], arrangement)
      const index = (row * (columns + 1) + col) * 3
      positions[index] = x
      positions[index + 1] = y
      positions[index + 2] = z
    }
  }
  const indices: number[] = []
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < columns; col += 1) {
      const a = row * (columns + 1) + col
      const b = a + 1
      const c = a + columns + 1
      const d = c + 1
      indices.push(a, c, b, b, c, d)
    }
  }
  const constraintList: number[] = []
  const pushEdge = (i: number, j: number): void => {
    const ai = i * 3
    const aj = j * 3
    const dx = num(positions, aj) - num(positions, ai)
    const dy = num(positions, aj + 1) - num(positions, ai + 1)
    const dz = num(positions, aj + 2) - num(positions, ai + 2)
    constraintList.push(i, j, Math.hypot(dx, dy, dz))
  }
  for (let row = 0; row <= rows; row += 1) {
    for (let col = 0; col <= columns; col += 1) {
      const current = row * (columns + 1) + col
      if (col < columns) pushEdge(current, current + 1)
      if (row < rows) pushEdge(current, current + columns + 1)
    }
  }
  return {
    pieceId: piece.id,
    fabric,
    visible: piece.visible,
    positions,
    indices: new Uint32Array(indices),
    columns,
    rows,
    constraints: new Float32Array(constraintList),
  }
}

/** 为一个片区生成网格：躯干/裙片按椭圆环面包裹，袖片按沿手臂的管状面。 */
export function buildPieceMesh(
  piece: GarmentPatternPiece,
  fabric: GarmentFabric,
  measure: AvatarMeasure,
  arrangement: GarmentArrangement,
  options: { columns?: number; rows?: number; simulate?: GarmentSimulateOptions } = {},
): PieceMesh {
  const columns = options.columns ?? 24
  const rows = options.rows ?? 16
  const { y0, y1 } = verticalRange(piece, measure)
  const simulate = options.simulate

  if (piece.region === 'leftSleeve' || piece.region === 'rightSleeve') {
    const sign = piece.region === 'leftSleeve' ? 1 : -1
    const shoulderX = sign * (measure.bust / (2 * Math.PI) + 0.05)
    return surfaceMesh({
      piece,
      fabric,
      arrangement,
      columns,
      rows,
      pointAt: (u, v) => {
        const angle = (u - 0.5) * 2 * Math.PI
        const y = y0 + (y1 - y0) * v
        const armRadius = 0.045 + piece.ease * 0.5
        const x = shoulderX + sign * (0.04 + (1 - v) * 0.42)
        return [x + Math.cos(angle) * armRadius, y, Math.sin(angle) * armRadius]
      },
    })
  }

  const startAngle = piece.spanDeg >= 360 ? 0 : ((360 - piece.spanDeg) / 2) * (Math.PI / 180)
  const sweep = (piece.spanDeg * Math.PI) / 180
  return surfaceMesh({
    piece,
    fabric,
    arrangement,
    columns,
    rows,
    pointAt: (u, v) => {
      const y = y0 + (y1 - y0) * v
      const angle = startAngle + sweep * u
      if (piece.region === 'skirt') {
        const topRx = measure.hip / (2 * Math.PI) + piece.ease
        const flare = (1 - v) * piece.ease * 2.2
        const rx = topRx + flare
        const rz = rx * 0.72
        return [Math.sin(angle) * rx, y, Math.cos(angle) * rz]
      }
      const radii = torsoRadiusAt(measure, y) ?? { rx: measure.hip / (2 * Math.PI), rz: (measure.hip / (2 * Math.PI)) * 0.68 }
      const wind = simulate && simulate.wind > 0 ? Math.sin(v * Math.PI) * simulate.wind * 0.01 * v : 0
      const rx = radii.rx + piece.ease + wind
      const rz = radii.rz + piece.ease + wind
      return [Math.sin(angle) * rx, y, Math.cos(angle) * rz]
    },
  })
}

/** 文档的全部片区网格（隐藏片区也生成，供物理约束使用）。 */
export function buildGarmentMeshes(document: GarmentDocument): PieceMesh[] {
  const measure = avatarMeasure(document.avatarPreset)
  const fabricById = new Map(document.fabrics.map(fabric => [fabric.id, fabric]))
  const activeFabric = fabricById.get(document.activeFabricId) ?? document.fabrics[0] ?? {
    id: 'fabric_default', name: '纯棉', color: '#d8d3c8', stiffness: 0.45, sheen: 0.08, opacity: 1,
  }
  return document.pieces.map(piece => buildPieceMesh(piece, activeFabric, measure, document.arrangement, { simulate: document.simulate }))
}

/** 缝合点对：两个片区各自边缘上的对应顶点（用于显示缝线与缝合约束）。 */
export interface SewingPair {
  readonly id: string
  readonly fromPieceId: string
  readonly toPieceId: string
  readonly from: [number, number, number]
  readonly to: [number, number, number]
}

export function buildSewingPairs(document: GarmentDocument): SewingPair[] {
  const meshes = new Map(buildGarmentMeshes(document).map(mesh => [mesh.pieceId, mesh]))
  const pairs: SewingPair[] = []
  for (const sewing of document.sewings) {
    const from = meshes.get(sewing.fromPieceId)
    const to = meshes.get(sewing.toPieceId)
    if (!from || !to) continue
    pairs.push({
      id: sewing.id,
      fromPieceId: from.pieceId,
      toPieceId: to.pieceId,
      from: edgeMidpoint(from, sewing.fromEdge),
      to: edgeMidpoint(to, sewing.toEdge),
    })
  }
  return pairs
}

function edgeMidpoint(
  mesh: PieceMesh,
  edge: 'start' | 'end' | 'left' | 'right',
): [number, number, number] {
  const cols = mesh.columns
  const rows = mesh.rows
  const col = edge === 'start' || edge === 'left' ? 0 : cols
  const row = edge === 'left' ? 0 : edge === 'right' ? rows : Math.floor(rows / 2)
  const index = (row * (cols + 1) + col) * 3
  return [num(mesh.positions, index), num(mesh.positions, index + 1), num(mesh.positions, index + 2)]
}

/** 文档的部件统计（界面与工具摘要展示）。 */
export function summarizeGarment(document: GarmentDocument): {
  readonly pieceCount: number
  readonly sewingCount: number
  readonly fabricCount: number
  readonly avatarPreset: string
} {
  return {
    pieceCount: document.pieces.length,
    sewingCount: document.sewings.length,
    fabricCount: document.fabrics.length,
    avatarPreset: document.avatarPreset,
  }
}
