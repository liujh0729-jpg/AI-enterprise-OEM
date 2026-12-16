import {
  DEFAULT_ADJUSTMENTS, DEFAULT_LAYER_STYLE, loadImageElement,
  type Adjustments, type AiLayerMetadata, type EditorDoc, type ImageLayer, type Layer, type LayerStyle,
  type PaintLayer, type ShapeLayer, type TextLayer,
} from './types.js'
import type { GroupNode } from './layer-groups.js'
import type { BezierNode } from './pen-geometry.js'

export const PROJECT_FORMAT = 'aiworkin-photo-editor'
export const PROJECT_VERSION = 1

interface SerializedAsset {
  src: string
  width: number
  height: number
}

interface SerializedLayerBase {
  id: string
  name: string
  visible: boolean
  opacity: number
  /** 早期存档可能没有该字段，读入时回落到 `source-over`。 */
  blendMode?: Layer['blendMode']
  x: number
  y: number
  groupId?: string | null
  clipping?: boolean
  rotation?: number
  scaleX?: number
  scaleY?: number
  flipX?: boolean
  flipY?: boolean
  adjustments: Adjustments
  style?: LayerStyle
  mask?: SerializedAsset
  /** AI provenance; absent in older project files. */
  ai?: SerializedAiMetadata
}

/** Persisted provenance of an AI-generated layer. */
interface SerializedAiMetadata {
  tool: string
  prompt: string
  model: string
  modelName: string
  provider: string
  source: string
  sourceLayerId: string | null
  region: string
  regionRect: { x: number; y: number; width: number; height: number } | null
  createdAt: string
}

interface SerializedImageLayer extends SerializedLayerBase {
  kind: 'image'
  image: SerializedAsset
}

interface SerializedPaintLayer extends SerializedLayerBase {
  kind: 'paint'
  canvas: SerializedAsset
}

interface SerializedTextLayer extends SerializedLayerBase {
  kind: 'text'
  text: string
  fontSize: number
  fontFamily: string
  color: string
  align: TextLayer['align']
  maxWidth: number
  lineHeight: number
  letterSpacing?: number
}

interface SerializedShapeLayer extends SerializedLayerBase {
  kind: 'shape'
  shape: ShapeLayer['shape']
  width: number
  height: number
  fill: string
  stroke: string
  strokeWidth: number
  cornerRadius: number
  /** 早期存档可能没有该字段，读入时回落到 `down-right`。 */
  lineDirection?: ShapeLayer['lineDirection']
}

interface SerializedAdjustmentLayer extends SerializedLayerBase {
  kind: 'adjustment'
}

interface SerializedPathLayer extends SerializedLayerBase {
  kind: 'path'
  nodes: BezierNode[]
  closed: boolean
  fill: string
  stroke: string
  strokeWidth: number
}

export type SerializedLayer =
  | SerializedImageLayer
  | SerializedPaintLayer
  | SerializedTextLayer
  | SerializedShapeLayer
  | SerializedAdjustmentLayer
  | SerializedPathLayer

export interface ProjectFile {
  format: typeof PROJECT_FORMAT
  version: typeof PROJECT_VERSION
  doc: {
    name: string
    width: number
    height: number
    activeLayerId: string | null
    groups: GroupNode[]
    layers: SerializedLayer[]
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function maskAsset(mask: HTMLCanvasElement): SerializedAsset {
  return {
    src: mask.toDataURL('image/png'),
    width: mask.width,
    height: mask.height,
  }
}

function imageAsset(image: HTMLImageElement): SerializedAsset {
  const width = image.naturalWidth || image.width
  const height = image.naturalHeight || image.height
  try {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d')?.drawImage(image, 0, 0)
    return { src: canvas.toDataURL('image/png'), width, height }
  } catch {
    return { src: image.src, width, height }
  }
}

function paintAsset(canvas: HTMLCanvasElement): SerializedAsset {
  return { src: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height }
}

function serializeBase(layer: Layer): SerializedLayerBase {
  return {
    id: layer.id,
    name: layer.name,
    visible: layer.visible,
    opacity: layer.opacity,
    blendMode: layer.blendMode,
    x: layer.x,
    y: layer.y,
    groupId: layer.groupId ?? null,
    clipping: layer.clipping === true,
    rotation: layer.rotation ?? 0,
    scaleX: layer.scaleX ?? 1,
    scaleY: layer.scaleY ?? 1,
    flipX: layer.flipX === true,
    flipY: layer.flipY === true,
    adjustments: cloneJson(layer.adjustments),
    ...(layer.style ? { style: cloneJson(layer.style) } : {}),
    ...(layer.mask ? { mask: maskAsset(layer.mask) } : {}),
    ...(layer.ai ? { ai: cloneJson(layer.ai) } : {}),
  }
}

function serializeLayer(layer: Layer): SerializedLayer {
  const base = serializeBase(layer)
  if (layer.kind === 'image') {
    return { ...base, kind: 'image', image: imageAsset(layer.image) }
  }
  if (layer.kind === 'paint') {
    return { ...base, kind: 'paint', canvas: paintAsset(layer.canvas) }
  }
  if (layer.kind === 'text') {
    return {
      ...base,
      kind: 'text',
      text: layer.text,
      fontSize: layer.fontSize,
      fontFamily: layer.fontFamily,
      color: layer.color,
      align: layer.align,
      maxWidth: layer.maxWidth,
      lineHeight: layer.lineHeight,
      letterSpacing: layer.letterSpacing ?? 0,
    }
  }
  if (layer.kind === 'adjustment') {
    return { ...base, kind: 'adjustment' }
  }
  if (layer.kind === 'path') {
    return {
      ...base,
      kind: 'path',
      nodes: layer.nodes.map(node => ({ ...node })),
      closed: layer.closed,
      fill: layer.fill,
      stroke: layer.stroke,
      strokeWidth: layer.strokeWidth,
    }
  }
  return {
    ...base,
    kind: 'shape',
    shape: layer.shape,
    width: layer.width,
    height: layer.height,
    fill: layer.fill,
    stroke: layer.stroke,
    strokeWidth: layer.strokeWidth,
    cornerRadius: layer.cornerRadius,
    lineDirection: layer.lineDirection,
  }
}

export function serializeProject(doc: EditorDoc): ProjectFile {
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    doc: {
      name: doc.name,
      width: doc.width,
      height: doc.height,
      activeLayerId: doc.activeLayerId,
      groups: doc.groups.map(group => ({ ...group })),
      layers: doc.layers.map(serializeLayer),
    },
  }
}

function mergeAdjustments(raw: Partial<Adjustments> | undefined): Adjustments {
  const defaults = DEFAULT_ADJUSTMENTS
  return {
    ...defaults,
    ...raw,
    levels: { ...defaults.levels, ...raw?.levels },
    curves: { ...defaults.curves, ...raw?.curves },
    scanlines: { ...defaults.scanlines, ...raw?.scanlines },
    colorBalance: {
      ...defaults.colorBalance,
      ...raw?.colorBalance,
      shadows: { ...defaults.colorBalance.shadows, ...raw?.colorBalance?.shadows },
      midtones: { ...defaults.colorBalance.midtones, ...raw?.colorBalance?.midtones },
      highlights: { ...defaults.colorBalance.highlights, ...raw?.colorBalance?.highlights },
    },
  }
}

function mergeStyle(raw: Partial<LayerStyle>): LayerStyle {
  const defaults = DEFAULT_LAYER_STYLE
  return {
    stroke: { ...defaults.stroke, ...raw.stroke },
    dropShadow: { ...defaults.dropShadow, ...raw.dropShadow },
    colorOverlay: { ...defaults.colorOverlay, ...raw.colorOverlay },
    gradientOverlay: { ...defaults.gradientOverlay, ...raw.gradientOverlay },
    outerGlow: { ...defaults.outerGlow, ...raw.outerGlow },
    innerShadow: { ...defaults.innerShadow, ...raw.innerShadow },
    innerGlow: { ...defaults.innerGlow, ...raw.innerGlow },
    extra: {
      patternOverlay: {
        ...defaults.extra.patternOverlay,
        ...raw.extra?.patternOverlay,
        pattern: null,
      },
      bevel: { ...defaults.extra.bevel, ...raw.extra?.bevel },
      satin: { ...defaults.extra.satin, ...raw.extra?.satin },
    },
  }
}

/** Read persisted AI provenance; unknown or malformed rows are dropped. */
function mergeAiMetadata(raw: SerializedAiMetadata | undefined): AiLayerMetadata | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const text = (value: unknown): string => (typeof value === 'string' ? value : '')
  const rect = raw.regionRect
  return {
    tool: text(raw.tool),
    prompt: text(raw.prompt),
    model: text(raw.model),
    modelName: text(raw.modelName),
    provider: text(raw.provider),
    source: text(raw.source),
    sourceLayerId: typeof raw.sourceLayerId === 'string' ? raw.sourceLayerId : null,
    region: text(raw.region),
    regionRect: rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
      ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      : null,
    createdAt: text(raw.createdAt),
  }
}

async function loadAssetCanvas(asset: SerializedAsset | undefined): Promise<HTMLCanvasElement | null> {
  if (!asset || typeof asset.src !== 'string' || !asset.src) return null
  const image = await loadImageElement(asset.src)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(asset.width || image.naturalWidth || image.width))
  canvas.height = Math.max(1, Math.round(asset.height || image.naturalHeight || image.height))
  canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas
}

async function deserializeLayer(raw: SerializedLayer): Promise<Layer | null> {
  const ai = mergeAiMetadata(raw.ai)
  const base = {
    id: raw.id,
    name: (raw.name || 'Layer'),
    visible:  raw.visible,
    opacity: Number.isFinite(raw.opacity) ? raw.opacity : 100,
    blendMode: raw.blendMode || 'source-over',
    x: Number.isFinite(raw.x) ? raw.x : 0,
    y: Number.isFinite(raw.y) ? raw.y : 0,
    groupId: raw.groupId ?? null,
    clipping: raw.clipping === true,
    rotation: typeof raw.rotation === 'number' && Number.isFinite(raw.rotation) ? raw.rotation : 0,
    scaleX: typeof raw.scaleX === 'number' && Number.isFinite(raw.scaleX) ? raw.scaleX : 1,
    scaleY: typeof raw.scaleY === 'number' && Number.isFinite(raw.scaleY) ? raw.scaleY : 1,
    flipX: raw.flipX === true,
    flipY: raw.flipY === true,
    adjustments: mergeAdjustments(raw.adjustments),
    ...(raw.style ? { style: mergeStyle(raw.style) } : {}),
    ...(ai ? { ai } : {}),
  }
  const mask = await loadAssetCanvas(raw.mask)
  let layer: Layer
  if (raw.kind === 'image') {
    const image = await loadImageElement(raw.image.src)
    const width = raw.image.width || image.naturalWidth || image.width
    const height = raw.image.height || image.naturalHeight || image.height
    const imageLayer: ImageLayer = {
      ...base,
      kind: 'image',
      image,
      src: raw.image.src,
      width,
      height,
    }
    layer = imageLayer
  } else if (raw.kind === 'paint') {
    const canvas = await loadAssetCanvas(raw.canvas)
    if (!canvas) return null
    const paintLayer: PaintLayer = {
      ...base,
      kind: 'paint',
      canvas,
      width: canvas.width,
      height: canvas.height,
    }
    layer = paintLayer
  } else if (raw.kind === 'text') {
    const textLayer: TextLayer = {
      ...base,
      kind: 'text',
      text: raw.text,
      fontSize: raw.fontSize,
      fontFamily: raw.fontFamily,
      color: raw.color,
      align: raw.align,
      maxWidth: raw.maxWidth,
      lineHeight: raw.lineHeight,
      letterSpacing: typeof raw.letterSpacing === 'number' && Number.isFinite(raw.letterSpacing) ? raw.letterSpacing : 0,
    }
    layer = textLayer
  } else if (raw.kind === 'adjustment') {
    layer = { ...base, kind: 'adjustment' }
  } else if (raw.kind === 'path') {
    layer = {
      ...base,
      kind: 'path',
      nodes: raw.nodes.map(node => ({ ...node })),
      closed:  raw.closed,
      fill: raw.fill,
      stroke: raw.stroke,
      strokeWidth: raw.strokeWidth,
    }
  } else {
    const shapeLayer: ShapeLayer = {
      ...base,
      kind: 'shape',
      shape: raw.shape,
      width: raw.width,
      height: raw.height,
      fill: raw.fill,
      stroke: raw.stroke,
      strokeWidth: raw.strokeWidth,
      cornerRadius: raw.cornerRadius,
      lineDirection: raw.lineDirection ?? 'down-right',
    }
    layer = shapeLayer
  }
  if (mask) layer.mask = mask
  return layer
}

export function isProjectFile(value: unknown): value is ProjectFile {
  if (!isRecord(value) || value.format !== PROJECT_FORMAT || value.version !== PROJECT_VERSION) return false
  const doc = value.doc
  if (!isRecord(doc)) return false
  return typeof doc.name === 'string'
    && typeof doc.width === 'number' && Number.isFinite(doc.width) && doc.width > 0
    && typeof doc.height === 'number' && Number.isFinite(doc.height) && doc.height > 0
    && Array.isArray(doc.groups)
    && Array.isArray(doc.layers)
}

export async function deserializeProject(file: ProjectFile): Promise<EditorDoc> {
  if (!isProjectFile(file)) throw new Error('Invalid project file')
  const groups: GroupNode[] = file.doc.groups.map(group => ({
    id: group.id,
    name: (group.name || 'Group'),
    parentId: group.parentId ?? null,
    visible:  group.visible,
    opacity: Number.isFinite(group.opacity) ? group.opacity : 100,
    expanded:  group.expanded,
    blendMode: typeof group.blendMode === 'string' ? group.blendMode : 'source-over',
  }))
  const layers: Layer[] = []
  for (const raw of file.doc.layers) {
    const layer = await deserializeLayer(raw)
    if (layer) layers.push(layer)
  }
  const activeLayerId = layers.some(layer => layer.id === file.doc.activeLayerId)
    ? file.doc.activeLayerId
    : layers[0]?.id ?? null
  return {
    name: file.doc.name,
    width: Math.max(1, Math.round(file.doc.width)),
    height: Math.max(1, Math.round(file.doc.height)),
    layers,
    groups,
    activeLayerId,
  }
}
