/**
 * 内置服装版型模板与默认款式文档。
 *
 * 熔炼自 Style3D 的版型（Pattern）/ 缝合（Sewing）/ 面料（Fabric）/ 人体（Avatar）模型：
 * 模板给出可直接试衣的版型片区（T 恤、连衣裙、衬衫、西裤、半身裙），
 * 默认值保证新建款式打开即可在 3D 人体上看到成衣。
 */
import type {
  GarmentArrangement,
  GarmentDocument,
  GarmentFabric,
  GarmentPatternPiece,
  GarmentPatternRegion,
  GarmentPoint,
  GarmentSewing,
} from '../contract/garment.js'
import { GARMENT_SCHEMA_VERSION, GARMENT_SIMULATE_DEFAULTS } from '../contract/garment.js'

/** 矩形轮廓（归一化 0–1）。 */
function rectOutline(): GarmentPoint[] {
  return [
    { x: 0.05, y: 0.05 },
    { x: 0.95, y: 0.05 },
    { x: 0.95, y: 0.95 },
    { x: 0.05, y: 0.95 },
  ]
}

/** 梯形轮廓（上窄下宽，像袖片/裙片）。 */
function taperOutline(): GarmentPoint[] {
  return [
    { x: 0.25, y: 0.02 },
    { x: 0.75, y: 0.02 },
    { x: 0.97, y: 0.98 },
    { x: 0.03, y: 0.98 },
  ]
}

/** 默认面料库。 */
export const DEFAULT_FABRICS: readonly GarmentFabric[] = [
  { id: 'fabric_cotton', name: '纯棉', color: '#d8d3c8', stiffness: 0.45, sheen: 0.08, opacity: 1 },
  { id: 'fabric_denim', name: '牛仔', color: '#3f5f8a', stiffness: 0.75, sheen: 0.12, opacity: 1 },
  { id: 'fabric_silk', name: '真丝', color: '#c9a7b8', stiffness: 0.18, sheen: 0.62, opacity: 0.92 },
  { id: 'fabric_knit', name: '针织', color: '#8fa3c7', stiffness: 0.3, sheen: 0.05, opacity: 1 },
  { id: 'fabric_leather', name: '皮革', color: '#4a3b33', stiffness: 0.9, sheen: 0.28, opacity: 1 },
]

/** 默认试衣摆位。 */
export const DEFAULT_ARRANGEMENT: GarmentArrangement = {
  offsetY: 0,
  scale: 1,
  rotationDeg: 0,
  showAvatar: true,
}

/** 构造一个版型片区；缺省字段取合理默认。 */
export function makePiece(input: {
  id: string
  name: string
  region: GarmentPatternRegion
  spanDeg?: number
  startRatio?: number
  endRatio?: number
  ease?: number
  outline?: GarmentPoint[]
}): GarmentPatternPiece {
  return {
    id: input.id,
    name: input.name,
    region: input.region,
    spanDeg: input.spanDeg ?? 360,
    startRatio: input.startRatio ?? 0,
    endRatio: input.endRatio ?? 1,
    ease: input.ease ?? 0.02,
    outline: input.outline ?? rectOutline(),
    visible: true,
  }
}

export interface GarmentTemplate {
  readonly id: string
  readonly name: string
  readonly nameEn: string
  readonly pieces: readonly GarmentPatternPiece[]
  readonly sewings: readonly GarmentSewing[]
}

/** 版型模板：每个模板都是可直接在 3D 人体上试衣的整套版型。 */
export const GARMENT_TEMPLATES: readonly GarmentTemplate[] = [
  {
    id: 'tee',
    name: 'T 恤',
    nameEn: 'T-shirt',
    pieces: [
      makePiece({ id: 'piece_body', name: '前身', region: 'torso', spanDeg: 360, startRatio: 0.05, endRatio: 0.95, ease: 0.025, outline: rectOutline() }),
      makePiece({ id: 'piece_sleeve_l', name: '左袖', region: 'leftSleeve', spanDeg: 360, startRatio: 0.45, endRatio: 0.85, ease: 0.02, outline: taperOutline() }),
      makePiece({ id: 'piece_sleeve_r', name: '右袖', region: 'rightSleeve', spanDeg: 360, startRatio: 0.45, endRatio: 0.85, ease: 0.02, outline: taperOutline() }),
    ],
    sewings: [
      { id: 'sew_l', fromPieceId: 'piece_body', toPieceId: 'piece_sleeve_l', fromEdge: 'start', toEdge: 'start', strength: 1 },
      { id: 'sew_r', fromPieceId: 'piece_body', toPieceId: 'piece_sleeve_r', fromEdge: 'end', toEdge: 'start', strength: 1 },
    ],
  },
  {
    id: 'dress',
    name: '连衣裙',
    nameEn: 'Dress',
    pieces: [
      makePiece({ id: 'piece_bodice', name: '上身', region: 'torso', spanDeg: 360, startRatio: 0.35, endRatio: 0.98, ease: 0.02, outline: rectOutline() }),
      makePiece({ id: 'piece_skirt', name: '裙摆', region: 'skirt', spanDeg: 360, startRatio: 0.0, endRatio: 0.75, ease: 0.075, outline: taperOutline() }),
      makePiece({ id: 'piece_sleeve_l', name: '左袖', region: 'leftSleeve', spanDeg: 360, startRatio: 0.5, endRatio: 0.82, ease: 0.02, outline: taperOutline() }),
      makePiece({ id: 'piece_sleeve_r', name: '右袖', region: 'rightSleeve', spanDeg: 360, startRatio: 0.5, endRatio: 0.82, ease: 0.02, outline: taperOutline() }),
    ],
    sewings: [
      { id: 'sew_waist', fromPieceId: 'piece_bodice', toPieceId: 'piece_skirt', fromEdge: 'start', toEdge: 'end', strength: 1 },
      { id: 'sew_l', fromPieceId: 'piece_bodice', toPieceId: 'piece_sleeve_l', fromEdge: 'start', toEdge: 'start', strength: 0.8 },
      { id: 'sew_r', fromPieceId: 'piece_bodice', toPieceId: 'piece_sleeve_r', fromEdge: 'end', toEdge: 'start', strength: 0.8 },
    ],
  },
  {
    id: 'shirt',
    name: '衬衫',
    nameEn: 'Shirt',
    pieces: [
      makePiece({ id: 'piece_body', name: '衣身', region: 'torso', spanDeg: 360, startRatio: 0.08, endRatio: 0.96, ease: 0.03, outline: rectOutline() }),
      makePiece({ id: 'piece_sleeve_l', name: '左长袖', region: 'leftSleeve', spanDeg: 360, startRatio: 0.42, endRatio: 0.95, ease: 0.022, outline: taperOutline() }),
      makePiece({ id: 'piece_sleeve_r', name: '右长袖', region: 'rightSleeve', spanDeg: 360, startRatio: 0.42, endRatio: 0.95, ease: 0.022, outline: taperOutline() }),
    ],
    sewings: [
      { id: 'sew_l', fromPieceId: 'piece_body', toPieceId: 'piece_sleeve_l', fromEdge: 'start', toEdge: 'start', strength: 1 },
      { id: 'sew_r', fromPieceId: 'piece_body', toPieceId: 'piece_sleeve_r', fromEdge: 'end', toEdge: 'start', strength: 1 },
    ],
  },
  {
    id: 'trousers',
    name: '长裤',
    nameEn: 'Trousers',
    pieces: [
      makePiece({ id: 'piece_waist', name: '腰头', region: 'torso', spanDeg: 360, startRatio: 0.0, endRatio: 0.18, ease: 0.015, outline: rectOutline() }),
      makePiece({ id: 'piece_leg_l', name: '左裤腿', region: 'skirt', spanDeg: 180, startRatio: 0.0, endRatio: 0.85, ease: 0.03, outline: taperOutline() }),
      makePiece({ id: 'piece_leg_r', name: '右裤腿', region: 'skirt', spanDeg: 180, startRatio: 0.0, endRatio: 0.85, ease: 0.03, outline: taperOutline() }),
    ],
    sewings: [
      { id: 'sew_l', fromPieceId: 'piece_waist', toPieceId: 'piece_leg_l', fromEdge: 'start', toEdge: 'end', strength: 1 },
      { id: 'sew_r', fromPieceId: 'piece_waist', toPieceId: 'piece_leg_r', fromEdge: 'end', toEdge: 'end', strength: 1 },
    ],
  },
  {
    id: 'skirt',
    name: '半身裙',
    nameEn: 'Skirt',
    pieces: [
      makePiece({ id: 'piece_skirt', name: '裙身', region: 'skirt', spanDeg: 360, startRatio: 0.0, endRatio: 0.9, ease: 0.06, outline: taperOutline() }),
    ],
    sewings: [],
  },
]

/** 按 id 找模板；找不到返回 undefined。 */
export function findTemplate(id: string): GarmentTemplate | undefined {
  return GARMENT_TEMPLATES.find(template => template.id === id)
}

/** 默认款式文档里放「连衣裙」模板，打开即可看到成衣。 */
export const DEFAULT_TEMPLATE_ID = 'dress'

/** 构造一份带默认模板、默认面料与默认配色的新款式文档。 */
export function buildDefaultGarmentDocument(input: {
  id: string
  projectId: string
  title: string
  now: string
  templateId?: string
}): GarmentDocument {
  const template = findTemplate(input.templateId ?? DEFAULT_TEMPLATE_ID) ?? GARMENT_TEMPLATES[0]
  if (template === undefined) throw new Error('缺少内置版型模板')
  return {
    schemaVersion: GARMENT_SCHEMA_VERSION,
    id: input.id,
    projectId: input.projectId,
    title: input.title,
    createdAt: input.now,
    updatedAt: input.now,
    avatarPreset: 'female-m',
    avatarKind: 'abstract',
    pieces: template.pieces.map(piece => ({ ...piece })),
    sewings: template.sewings.map(sewing => ({ ...sewing })),
    fabrics: DEFAULT_FABRICS.map(fabric => ({ ...fabric })),
    activeFabricId: DEFAULT_FABRICS[0]?.id ?? 'fabric_cotton',
    arrangement: { ...DEFAULT_ARRANGEMENT },
    simulate: { ...GARMENT_SIMULATE_DEFAULTS },
    artifacts: [],
    stageProps: [],
  }
}
