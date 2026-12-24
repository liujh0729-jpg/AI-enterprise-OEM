/**
 * 把外部输入规范化成 GarmentDocument（浏览器与宿主通用的纯函数）。
 *
 * 旧版文档（只有 title/artifacts 的服装文档）也会被补齐默认模板、面料与摆位，
 * 保证升级后仍能打开并直接 3D 试衣；缺 id/projectId 时返回 null。
 */
import type {
  GarmentArrangement,
  GarmentArtifact,
  GarmentAvatarKind,
  GarmentDocument,
  GarmentFabric,
  GarmentPatternPiece,
  GarmentPatternRegion,
  GarmentPoint,
  GarmentPropModel,
  GarmentSewing,
  GarmentSimulateOptions,
  GarmentStageProp,
  GarmentStagePropKind,
} from '../contract/garment.js'
import {
  GARMENT_AVATAR_KINDS,
  GARMENT_AVATAR_PRESETS,
  GARMENT_SCHEMA_VERSION,
  GARMENT_SIMULATE_DEFAULTS,
} from '../contract/garment.js'
import { DEFAULT_ARRANGEMENT, DEFAULT_FABRICS, DEFAULT_TEMPLATE_ID, buildDefaultGarmentDocument } from './patterns.js'

/** 款式 id 只允许安全字符，避免路径片段。 */
const GARMENT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/

const REGIONS: readonly GarmentPatternRegion[] = ['torso', 'leftSleeve', 'rightSleeve', 'skirt', 'free']
const AVATAR_KINDS: readonly GarmentAvatarKind[] = GARMENT_AVATAR_KINDS.map(option => option.id)
const EDGES = ['start', 'end', 'left', 'right'] as const
const EXPORT_FORMATS = ['glb', 'gltf', 'obj', 'stl', 'snapshot', 'dxf', 'patternJson', 'previewVideo'] as const

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function normalizePoint(input: unknown): GarmentPoint | null {
  if (typeof input !== 'object' || input === null) return null
  const raw = input as Record<string, unknown>
  return {
    x: clamp(finite(raw.x, 0), 0, 1),
    y: clamp(finite(raw.y, 0), 0, 1),
  }
}

function normalizePiece(input: unknown, index: number): GarmentPatternPiece | null {
  if (typeof input !== 'object' || input === null) return null
  const raw = input as Record<string, unknown>
  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim().slice(0, 60) : `piece_${index + 1}`
  const outline = Array.isArray(raw.outline)
    ? raw.outline.map(normalizePoint).filter((point): point is GarmentPoint => point !== null)
    : []
  const region = REGIONS.find(candidate => candidate === raw.region) ?? 'free'
  return {
    id,
    name: typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim().slice(0, 60) : id,
    region,
    spanDeg: clamp(finite(raw.spanDeg, 360), 10, 360),
    startRatio: clamp(finite(raw.startRatio, 0), 0, 1),
    endRatio: clamp(finite(raw.endRatio, 1), 0, 1),
    ease: clamp(finite(raw.ease, 0.02), 0, 0.5),
    outline: outline.length >= 3 ? outline : [{ x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }],
    visible: raw.visible !== false,
  }
}

function normalizeSewing(input: unknown): GarmentSewing | null {
  if (typeof input !== 'object' || input === null) return null
  const raw = input as Record<string, unknown>
  const fromPieceId = typeof raw.fromPieceId === 'string' ? raw.fromPieceId : ''
  const toPieceId = typeof raw.toPieceId === 'string' ? raw.toPieceId : ''
  if (!fromPieceId || !toPieceId) return null
  const edge = (value: unknown): GarmentSewing['fromEdge'] => EDGES.find(candidate => candidate === value) ?? 'start'
  return {
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : `${fromPieceId}-${toPieceId}`,
    fromPieceId,
    toPieceId,
    fromEdge: edge(raw.fromEdge),
    toEdge: edge(raw.toEdge),
    strength: clamp(finite(raw.strength, 1), 0, 1),
  }
}

function normalizeFabric(input: unknown, index: number): GarmentFabric | null {
  if (typeof input !== 'object' || input === null) return null
  const raw = input as Record<string, unknown>
  const fallback = DEFAULT_FABRICS[index % DEFAULT_FABRICS.length] ?? {
    id: 'fabric_default', name: '纯棉', color: '#d8d3c8', stiffness: 0.45, sheen: 0.08, opacity: 1,
  }
  const color = typeof raw.color === 'string' && /^#[0-9a-f]{6}$/iu.test(raw.color) ? raw.color.toLowerCase() : fallback.color
  return {
    id: typeof raw.id === 'string' && raw.id !== '' ? raw.id : `fabric_${index + 1}`,
    name: typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim().slice(0, 40) : fallback.name,
    color,
    stiffness: clamp(finite(raw.stiffness, fallback.stiffness), 0, 1),
    sheen: clamp(finite(raw.sheen, fallback.sheen), 0, 1),
    opacity: clamp(finite(raw.opacity, fallback.opacity), 0.1, 1),
  }
}

function normalizeArrangement(input: unknown): GarmentArrangement {
  if (typeof input !== 'object' || input === null) return { ...DEFAULT_ARRANGEMENT }
  const raw = input as Record<string, unknown>
  return {
    offsetY: clamp(finite(raw.offsetY, 0), -1, 2),
    scale: clamp(finite(raw.scale, 1), 0.5, 1.6),
    rotationDeg: finite(raw.rotationDeg, 0),
    showAvatar: raw.showAvatar !== false,
  }
}

function normalizeSimulate(input: unknown): GarmentSimulateOptions {
  if (typeof input !== 'object' || input === null) return { ...GARMENT_SIMULATE_DEFAULTS }
  const raw = input as Record<string, unknown>
  const defaults = GARMENT_SIMULATE_DEFAULTS
  return {
    iterations: Math.round(clamp(finite(raw.iterations, defaults.iterations), 1, 1000)),
    gravity: clamp(finite(raw.gravity, defaults.gravity), 0, 30),
    airDamping: clamp(finite(raw.airDamping, defaults.airDamping), 0, 1),
    wind: clamp(finite(raw.wind, defaults.wind), 0, 20),
    groundHeight: clamp(finite(raw.groundHeight, defaults.groundHeight), -5, 5),
    friction: clamp(finite(raw.friction, defaults.friction), 0, 1),
  }
}

function normalizeArtifact(input: unknown): GarmentArtifact | null {
  if (typeof input !== 'object' || input === null) return null
  const raw = input as Record<string, unknown>
  const file = typeof raw.file === 'string' ? raw.file : ''
  const url = typeof raw.url === 'string' ? raw.url : ''
  if (!file || !url) return null
  const format = EXPORT_FORMATS.find(candidate => candidate === raw.format) ?? 'snapshot'
  return {
    file,
    url,
    format,
    source: typeof raw.source === 'string' ? raw.source : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    ...(typeof raw.bytes === 'number' && Number.isFinite(raw.bytes) ? { bytes: raw.bytes } : {}),
  }
}

const PROP_KINDS: readonly GarmentStagePropKind[] = ['box', 'sphere', 'cylinder', 'cone', 'plane', 'podest', 'model']
const PROP_MODEL_FORMATS: readonly GarmentPropModel['format'][] = ['glb', 'gltf', 'fbx']

/** 读取三元组（位置/旋转/缩放），非法时回落默认值。 */
function normalizeTriple(input: unknown, fallback: readonly [number, number, number], min: number, max: number): [number, number, number] {
  if (!Array.isArray(input) || input.length < 3) return [fallback[0], fallback[1], fallback[2]]
  return [
    clamp(finite(input[0], fallback[0]), min, max),
    clamp(finite(input[1], fallback[1]), min, max),
    clamp(finite(input[2], fallback[2]), min, max),
  ]
}

function normalizePropModel(input: unknown): GarmentPropModel | null {
  if (typeof input !== 'object' || input === null) return null
  const raw = input as Record<string, unknown>
  const file = typeof raw.file === 'string' ? raw.file : ''
  const url = typeof raw.url === 'string' ? raw.url : ''
  const format = PROP_MODEL_FORMATS.find(candidate => candidate === raw.format)
  if (!file || !url || format === undefined) return null
  return { file, url, format }
}

function normalizeStageProp(input: unknown, index: number): GarmentStageProp | null {
  if (typeof input !== 'object' || input === null) return null
  const raw = input as Record<string, unknown>
  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim().slice(0, 60) : `prop_${index + 1}`
  const kind = PROP_KINDS.find(candidate => candidate === raw.kind)
  if (kind === undefined) return null
  const model = kind === 'model' ? normalizePropModel(raw.model) : null
  if (kind === 'model' && model === null) return null
  const color = typeof raw.color === 'string' && /^#[0-9a-f]{6}$/iu.test(raw.color) ? raw.color.toLowerCase() : '#8fa3c7'
  const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim().slice(0, 60) : id
  return {
    id,
    name,
    kind,
    color,
    position: normalizeTriple(raw.position, [0, 0, 0], -10, 10),
    rotation: normalizeTriple(raw.rotation, [0, 0, 0], -360, 360),
    scale: normalizeTriple(raw.scale, [1, 1, 1], 0.05, 20),
    visible: raw.visible !== false,
    ...(raw.locked === true ? { locked: true } : {}),
    ...(model === null ? {} : { model }),
  }
}

/**
 * 把外部输入规范化成 GarmentDocument；缺 id/projectId 时返回 null。
 *
 * 旧版文档（只有 title/artifacts 的服装文档）也会被补齐默认模板、面料与摆位，
 * 保证升级后仍能打开并直接 3D 试衣。
 */
export function normalizeGarmentDocument(input: unknown, projectId = '', now = new Date().toISOString()): GarmentDocument | null {
  if (typeof input !== 'object' || input === null) return null
  const raw = input as Record<string, unknown>
  const id = typeof raw.id === 'string' && GARMENT_ID.test(raw.id.trim().toLowerCase()) ? raw.id.trim().toLowerCase() : ''
  const owner = typeof raw.projectId === 'string' && raw.projectId.trim() !== '' ? raw.projectId.trim() : projectId
  if (!id || !owner) return null
  const title = typeof raw.title === 'string' && raw.title.trim() !== '' ? raw.title.trim().slice(0, 80) : '未命名服装'
  const fallback = buildDefaultGarmentDocument({ id, projectId: owner, title, now, templateId: DEFAULT_TEMPLATE_ID })
  const pieces = Array.isArray(raw.pieces)
    ? raw.pieces.map(normalizePiece).filter((item): item is GarmentPatternPiece => item !== null)
    : []
  const fabrics = Array.isArray(raw.fabrics)
    ? raw.fabrics.map(normalizeFabric).filter((item): item is GarmentFabric => item !== null)
    : []
  const sewings = Array.isArray(raw.sewings)
    ? raw.sewings.map(normalizeSewing).filter((item): item is GarmentSewing => item !== null)
    : []
  const artifacts = Array.isArray(raw.artifacts)
    ? raw.artifacts.map(normalizeArtifact).filter((item): item is GarmentArtifact => item !== null)
    : []
  const referenceModel = normalizeArtifact(raw.referenceModel)
  const stageProps = Array.isArray(raw.stageProps)
    ? raw.stageProps.map(normalizeStageProp).filter((item): item is GarmentStageProp => item !== null).slice(0, 200)
    : []
  const effectiveFabrics = fabrics.length > 0 ? fabrics : fallback.fabrics
  const avatarPreset = GARMENT_AVATAR_PRESETS.find(preset => preset.id === raw.avatarPreset)?.id ?? fallback.avatarPreset
  // 旧文档没有 avatarKind 时回落为抽象人结构模型，保持原外观。
  const avatarKind = AVATAR_KINDS.find(candidate => candidate === raw.avatarKind) ?? 'abstract'
  const firstFabric = effectiveFabrics[0]
  const activeFabricId = effectiveFabrics.find(fabric => fabric.id === raw.activeFabricId)?.id ?? firstFabric?.id ?? 'fabric_cotton'
  return {
    schemaVersion: GARMENT_SCHEMA_VERSION,
    id,
    projectId: owner,
    title,
    createdAt: typeof raw.createdAt === 'string' && raw.createdAt !== '' ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt !== '' ? raw.updatedAt : now,
    ...(typeof raw.note === 'string' && raw.note !== '' ? { note: raw.note.slice(0, 2000) } : {}),
    avatarPreset,
    avatarKind,
    pieces: pieces.length > 0 ? pieces : fallback.pieces,
    sewings: pieces.length > 0 ? sewings : fallback.sewings,
    fabrics: effectiveFabrics,
    activeFabricId,
    arrangement: normalizeArrangement(raw.arrangement),
    simulate: normalizeSimulate(raw.simulate),
    artifacts,
    ...(referenceModel === null ? {} : { referenceModel }),
    stageProps,
  }
}
