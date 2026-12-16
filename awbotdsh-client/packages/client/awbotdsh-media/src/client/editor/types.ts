import {
  applyRgbLuts, buildCurveLut, buildLevelsLut,
  type CurvePoint, type LevelsSettings,
} from './adjustments-lut.js'
import { addNoise, addScanlines, applyVignette } from './pixel-filters.js'
import { applyColorBalance, type ColorBalanceSettings } from './color-balance.js'
import { applyDenoise, applyExposure, applyShadowsHighlights, applyUnsharpMask, applyVibrance } from './tone-adjust.js'
import { applyCubeLut, type CubeLut } from './cube-lut.js'
import { wrapText } from './text-layout.js'
import { clampCornerRadius, ellipseGeometry, lineGeometry } from './shape-geometry.js'
import { effectiveGroupVisibility, type GroupNode } from './layer-groups.js'
import { composeTransform, matrixToCanvasTransform } from './layer-transform.js'
import { pathBounds, type BezierNode } from './pen-geometry.js'
import { applyExtraLayerStyles, DEFAULT_EXTRA_LAYER_STYLE, type ExtraLayerStyle } from './layer-style-extra.js'

export type ToolId =
  | 'move'
  | 'marquee'
  | 'lasso'
  | 'wand'
  | 'crop'
  | 'brush'
  | 'eraser'
  | 'clone'
  | 'blur'
  | 'heal'
  | 'gradient'
  | 'shape'
  | 'pen'
  | 'text'
  | 'eyedropper'
  | 'hand'
  | 'zoom'

export type BlendMode =
  | 'source-over'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity'

export interface CurveChannels {
  rgb: CurvePoint[]
  r: CurvePoint[]
  g: CurvePoint[]
  b: CurvePoint[]
}

export interface LutSettings {
  size: number
  domainMin: [number, number, number]
  domainMax: [number, number, number]
  data: number[]
  strength: number
}

export interface Adjustments {
  brightness: number
  contrast: number
  saturation: number
  hue: number
  blur: number
  grayscale: number
  sepia: number
  invert: number
  levels: LevelsSettings
  curves: CurveChannels
  noise: number
  vignette: number
  vignetteRadius: number
  scanlines: { spacing: number; opacity: number }
  colorBalance: ColorBalanceSettings
  exposure: number
  shadows: number
  highlights: number
  vibrance: number
  sharpen: number
  denoise: number
  lut?: LutSettings
}

export function hasColorBalance(settings: ColorBalanceSettings | undefined): boolean {
  if (!settings) return false
  return [settings.shadows, settings.midtones, settings.highlights]
    .some(shift => shift.r !== 0 || shift.g !== 0 || shift.b !== 0)
}

export function hasEffects(adjustments: Adjustments): boolean {
  return adjustments.noise > 0
    || adjustments.vignette > 0
    || adjustments.scanlines.opacity > 0
}

export function hasTone(adjustments: Adjustments): boolean {
  return adjustments.exposure !== 0
    || adjustments.shadows !== 0
    || adjustments.highlights !== 0
    || adjustments.vibrance !== 0
}

export function hasDetail(adjustments: Adjustments): boolean {
  return adjustments.sharpen > 0 || adjustments.denoise > 0
}

export function hasLut(adjustments: Adjustments): boolean {
  return (adjustments.lut?.size ?? 0) > 1 && (adjustments.lut?.strength ?? 0) > 0
}

export function hasLevels(levels: LevelsSettings | undefined): boolean {
  if (!levels) return false
  return levels.inBlack !== 0
    || levels.inWhite !== 255
    || levels.gamma !== 1
    || levels.outBlack !== 0
    || levels.outWhite !== 255
}

export function hasCurves(curves: CurveChannels | undefined): boolean {
  if (!curves) return false
  return [curves.rgb, curves.r, curves.g, curves.b]
    .some(points => points.some(point => Math.abs(point.x - point.y) > 0.5))
}

export interface StrokeStyle {
  enabled: boolean
  color: string
  size: number
  opacity: number
}

export interface DropShadowStyle {
  enabled: boolean
  color: string
  opacity: number
  blur: number
  distance: number
  angle: number
}

export interface ColorOverlayStyle {
  enabled: boolean
  color: string
  opacity: number
}

export interface GradientOverlayStyle {
  enabled: boolean
  from: string
  to: string
  angle: number
  opacity: number
}

export interface OuterGlowStyle {
  enabled: boolean
  color: string
  opacity: number
  blur: number
}

export interface InnerShadowStyle {
  enabled: boolean
  color: string
  opacity: number
  blur: number
  distance: number
  angle: number
}

export interface InnerGlowStyle {
  enabled: boolean
  color: string
  opacity: number
  blur: number
}

export interface LayerStyle {
  stroke: StrokeStyle
  dropShadow: DropShadowStyle
  colorOverlay: ColorOverlayStyle
  gradientOverlay: GradientOverlayStyle
  outerGlow: OuterGlowStyle
  innerShadow: InnerShadowStyle
  innerGlow: InnerGlowStyle
  extra: ExtraLayerStyle
}

export const DEFAULT_LAYER_STYLE: LayerStyle = {
  stroke: { enabled: false, color: '#ffffff', size: 3, opacity: 100 },
  dropShadow: { enabled: false, color: '#000000', opacity: 60, blur: 12, distance: 8, angle: 135 },
  colorOverlay: { enabled: false, color: '#5ba0ff', opacity: 100 },
  gradientOverlay: { enabled: false, from: '#5ba0ff', to: '#ff6ec7', angle: 90, opacity: 80 },
  outerGlow: { enabled: false, color: '#5ba0ff', opacity: 70, blur: 16 },
  innerShadow: { enabled: false, color: '#000000', opacity: 60, blur: 8, distance: 5, angle: 135 },
  innerGlow: { enabled: false, color: '#ffffff', opacity: 60, blur: 12 },
  extra: {
    patternOverlay: { ...DEFAULT_EXTRA_LAYER_STYLE.patternOverlay },
    bevel: { ...DEFAULT_EXTRA_LAYER_STYLE.bevel },
    satin: { ...DEFAULT_EXTRA_LAYER_STYLE.satin },
  },
}

export function hasEnabledStyle(style?: LayerStyle): boolean {
  if (!style) return false
  return style.stroke.enabled
    || style.dropShadow.enabled
    || style.colorOverlay.enabled
    || style.gradientOverlay.enabled
    || style.outerGlow.enabled
    || style.innerShadow.enabled
    || style.innerGlow.enabled
    || style.extra.bevel.enabled
    || style.extra.satin.enabled
    || style.extra.patternOverlay.enabled
}

interface LayerBase {
  id: string
  name: string
  visible: boolean
  opacity: number
  blendMode: BlendMode
  x: number
  y: number
  adjustments: Adjustments
  mask?: HTMLCanvasElement
  style?: LayerStyle
  groupId?: string | null
  clipping?: boolean
  rotation?: number
  scaleX?: number
  scaleY?: number
  flipX?: boolean
  flipY?: boolean
  /** Provenance of an AI-generated layer (tool, prompt, model, source, region). */
  ai?: AiLayerMetadata | undefined
}

/** What produced an AI layer; mirrors `AiOperationMetadata` in `ai-operation.ts`. */
export interface AiLayerMetadata {
  readonly tool: string
  readonly prompt: string
  readonly model: string
  readonly modelName: string
  readonly provider: string
  readonly source: string
  readonly sourceLayerId: string | null
  /** Extra layers sent as references; ids only. */
  readonly referenceLayerIds?: readonly string[]
  readonly region: string
  readonly regionRect: CropRect | null
  readonly createdAt: string
}

export interface ImageLayer extends LayerBase {
  kind: 'image'
  image: HTMLImageElement
  src: string
  width: number
  height: number
}

export interface PaintLayer extends LayerBase {
  kind: 'paint'
  canvas: HTMLCanvasElement
  width: number
  height: number
}

export type TextAlign = 'left' | 'center' | 'right'

export interface TextLayer extends LayerBase {
  kind: 'text'
  text: string
  fontSize: number
  fontFamily: string
  color: string
  align: TextAlign
  maxWidth: number
  lineHeight: number
  letterSpacing?: number
}

export type ShapeKind = 'rect' | 'ellipse' | 'line'
export type LineDirection = 'down-right' | 'down-left' | 'up-right' | 'up-left'

export interface ShapeLayer extends LayerBase {
  kind: 'shape'
  shape: ShapeKind
  width: number
  height: number
  fill: string
  stroke: string
  strokeWidth: number
  cornerRadius: number
  lineDirection: LineDirection
}

/** A non-destructive adjustment applied to the pixels already composited below it. */
export interface AdjustmentLayer extends LayerBase {
  kind: 'adjustment'
}

/** An editable vector path with cubic segments, stored in layer-local coordinates. */
export interface PathLayer extends LayerBase {
  kind: 'path'
  nodes: BezierNode[]
  closed: boolean
  fill: string
  stroke: string
  strokeWidth: number
}

export type Layer = ImageLayer | PaintLayer | TextLayer | ShapeLayer | AdjustmentLayer | PathLayer

export interface EditorDoc {
  name: string
  width: number
  height: number
  layers: Layer[]
  groups: GroupNode[]
  activeLayerId: string | null
}

export interface ViewState {
  zoom: number
  panX: number
  panY: number
}

export interface CropRect {
  x: number
  y: number
  width: number
  height: number
}

export interface SelectionRect extends CropRect {
  shape: 'rect' | 'ellipse'
}

export interface SelectionPath {
  shape: 'path'
  points: Array<{ x: number; y: number }>
  closed: boolean
}

export type Selection = SelectionRect | SelectionPath

export function selectionBounds(selection: Selection): CropRect {
  if ('points' in selection) {
    if (selection.points.length === 0) return { x: 0, y: 0, width: 0, height: 0 }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const point of selection.points) {
      minX = Math.min(minX, point.x)
      minY = Math.min(minY, point.y)
      maxX = Math.max(maxX, point.x)
      maxY = Math.max(maxY, point.y)
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
  }
  return { x: selection.x, y: selection.y, width: selection.width, height: selection.height }
}

/** Adds the selection outline to the current path; call `ctx.beginPath()` first. */
export function addSelectionPath(ctx: CanvasRenderingContext2D, selection: Selection): void {
  if ('points' in selection) {
    const first = selection.points[0]
    if (!first) return
    ctx.moveTo(first.x, first.y)
    for (const point of selection.points.slice(1)) ctx.lineTo(point.x, point.y)
    ctx.closePath()
    return
  }
  if (selection.shape === 'ellipse') {
    ctx.ellipse(
      selection.x + selection.width / 2,
      selection.y + selection.height / 2,
      selection.width / 2,
      selection.height / 2,
      0, 0, Math.PI * 2,
    )
    return
  }
  ctx.rect(selection.x, selection.y, selection.width, selection.height)
}

export interface BrushState {
  size: number
  opacity: number
  color: string
  hardness: number
  smoothing: number
}

export const DEFAULT_ADJUSTMENTS: Adjustments = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
  hue: 0,
  blur: 0,
  grayscale: 0,
  sepia: 0,
  invert: 0,
  levels: { inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 },
  curves: { rgb: [], r: [], g: [], b: [] },
  noise: 0,
  vignette: 0,
  vignetteRadius: 0.75,
  scanlines: { spacing: 4, opacity: 0 },
  colorBalance: {
    shadows: { r: 0, g: 0, b: 0 },
    midtones: { r: 0, g: 0, b: 0 },
    highlights: { r: 0, g: 0, b: 0 },
    preserveLuminosity: true,
  },
  exposure: 0,
  shadows: 0,
  highlights: 0,
  vibrance: 0,
  sharpen: 0,
  denoise: 0,
}

export const TOOL_IDS: ToolId[] = [
  'move', 'marquee', 'lasso', 'wand', 'crop', 'brush', 'eraser', 'clone', 'blur', 'heal',
  'gradient', 'shape', 'pen', 'text', 'eyedropper', 'hand', 'zoom',
]

export const BLEND_MODES: Array<{ id: BlendMode; zh: string; en: string }> = [
  { id: 'source-over', zh: '正常', en: 'Normal' },
  { id: 'multiply', zh: '正片叠底', en: 'Multiply' },
  { id: 'screen', zh: '滤色', en: 'Screen' },
  { id: 'overlay', zh: '叠加', en: 'Overlay' },
  { id: 'darken', zh: '变暗', en: 'Darken' },
  { id: 'lighten', zh: '变亮', en: 'Lighten' },
  { id: 'color-dodge', zh: '颜色减淡', en: 'Color dodge' },
  { id: 'color-burn', zh: '颜色加深', en: 'Color burn' },
  { id: 'hard-light', zh: '强光', en: 'Hard light' },
  { id: 'soft-light', zh: '柔光', en: 'Soft light' },
  { id: 'difference', zh: '差值', en: 'Difference' },
  { id: 'exclusion', zh: '排除', en: 'Exclusion' },
  { id: 'hue', zh: '色相', en: 'Hue' },
  { id: 'saturation', zh: '饱和度', en: 'Saturation' },
  { id: 'color', zh: '颜色', en: 'Color' },
  { id: 'luminosity', zh: '明度', en: 'Luminosity' },
]

export function uid(): string {
  return Math.random().toString(36).slice(2, 10)
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function filterOf(a: Adjustments): string {
  return [
    `brightness(${a.brightness}%)`,
    `contrast(${a.contrast}%)`,
    `saturate(${a.saturation}%)`,
    `hue-rotate(${a.hue}deg)`,
    a.blur > 0 ? `blur(${a.blur}px)` : '',
    a.grayscale > 0 ? `grayscale(${a.grayscale}%)` : '',
    a.sepia > 0 ? `sepia(${a.sepia}%)` : '',
    a.invert > 0 ? `invert(${a.invert}%)` : '',
  ].filter(Boolean).join(' ')
}

const IDENTITY_LUT = Uint8Array.from({ length: 256 }, (_, index) => index)

function cloneCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = source.width
  canvas.height = source.height
  canvas.getContext('2d')?.drawImage(source, 0, 0)
  return canvas
}

function cloneCurveChannels(curves: CurveChannels): CurveChannels {
  return {
    rgb: curves.rgb.map(point => ({ ...point })),
    r: curves.r.map(point => ({ ...point })),
    g: curves.g.map(point => ({ ...point })),
    b: curves.b.map(point => ({ ...point })),
  }
}

function cloneStyle(style: LayerStyle): LayerStyle {
  return {
    stroke: { ...style.stroke },
    dropShadow: { ...style.dropShadow },
    colorOverlay: { ...style.colorOverlay },
    gradientOverlay: { ...style.gradientOverlay },
    outerGlow: { ...style.outerGlow },
    innerShadow: { ...style.innerShadow },
    innerGlow: { ...style.innerGlow },
    extra: {
      patternOverlay: { ...style.extra.patternOverlay },
      bevel: { ...style.extra.bevel },
      satin: { ...style.extra.satin },
    },
  }
}

export function cloneLayer(layer: Layer): Layer {
  const mask = layer.mask ? cloneCanvas(layer.mask) : undefined
  const style = layer.style ? cloneStyle(layer.style) : undefined
  const adjustments: Adjustments = {
    ...layer.adjustments,
    levels: { ...layer.adjustments.levels },
    curves: cloneCurveChannels(layer.adjustments.curves),
    scanlines: { ...layer.adjustments.scanlines },
    colorBalance: {
      shadows: { ...layer.adjustments.colorBalance.shadows },
      midtones: { ...layer.adjustments.colorBalance.midtones },
      highlights: { ...layer.adjustments.colorBalance.highlights },
      preserveLuminosity: layer.adjustments.colorBalance.preserveLuminosity,
    },
    ...(layer.adjustments.lut ? {
      lut: {
        ...layer.adjustments.lut,
        domainMin: [...layer.adjustments.lut.domainMin] as [number, number, number],
        domainMax: [...layer.adjustments.lut.domainMax] as [number, number, number],
        data: [...layer.adjustments.lut.data],
      },
    } : {}),
  }
  if (layer.kind === 'image') {
    return { ...layer, adjustments, ...(mask ? { mask } : {}), ...(style ? { style } : {}) }
  }
  if (layer.kind === 'adjustment') {
    return { ...layer, adjustments, ...(mask ? { mask } : {}), ...(style ? { style } : {}) }
  }
  if (layer.kind === 'path') {
    return {
      ...layer,
      nodes: layer.nodes.map(node => ({ ...node })),
      adjustments,
      ...(mask ? { mask } : {}),
      ...(style ? { style } : {}),
    }
  }
  if (layer.kind === 'text' || layer.kind === 'shape') {
    return { ...layer, adjustments, ...(mask ? { mask } : {}), ...(style ? { style } : {}) }
  }
  return {
    ...layer,
    canvas: cloneCanvas(layer.canvas),
    adjustments,
    ...(mask ? { mask } : {}),
    ...(style ? { style } : {}),
  }
}

export function drawTextLayer(ctx: CanvasRenderingContext2D, layer: TextLayer): void {
  ctx.fillStyle = layer.color
  ctx.font = `${layer.fontSize}px ${layer.fontFamily}`
  ctx.textBaseline = 'top'
  const lines = layer.maxWidth > 0
    ? wrapText(layer.text, layer.maxWidth, text => ctx.measureText(text).width)
    : layer.text.split('\n')
  const lineHeight = Math.max(1, layer.lineHeight)
  const spacing = layer.letterSpacing ?? 0
  const measure = (line: string) => ctx.measureText(line).width + Math.max(0, line.length - 1) * spacing
  const draw = (line: string, x: number, y: number) => {
    if (spacing === 0) {
      ctx.fillText(line, x, y)
      return
    }
    let cursor = x
    for (const character of line) {
      ctx.fillText(character, cursor, y)
      cursor += ctx.measureText(character).width + spacing
    }
  }
  lines.forEach((line, index) => {
    const width = measure(line)
    const x = layer.align === 'center' ? layer.x - width / 2 : layer.align === 'right' ? layer.x - width : layer.x
    draw(line, x, layer.y + index * lineHeight)
  })
}

export function drawShapeLayer(ctx: CanvasRenderingContext2D, layer: ShapeLayer): void {
  const rect = { x: layer.x, y: layer.y, width: layer.width, height: layer.height }
  ctx.save()
  ctx.beginPath()
  if (layer.shape === 'line') {
    const line = lineGeometry(rect, layer.lineDirection)
    ctx.moveTo(line.x1, line.y1)
    ctx.lineTo(line.x2, line.y2)
  } else if (layer.shape === 'ellipse') {
    const ellipse = ellipseGeometry(rect)
    ctx.ellipse(ellipse.cx, ellipse.cy, ellipse.rx, ellipse.ry, 0, 0, Math.PI * 2)
    ctx.closePath()
  } else {
    const radius = clampCornerRadius(rect, layer.cornerRadius)
    if (radius > 0 && typeof ctx.roundRect === 'function') {
      ctx.roundRect(rect.x, rect.y, rect.width, rect.height, radius)
    } else {
      ctx.rect(rect.x, rect.y, rect.width, rect.height)
    }
  }
  if (layer.shape !== 'line' && layer.fill !== 'none') {
    ctx.fillStyle = layer.fill
    ctx.fill()
  }
  if (layer.strokeWidth > 0 && layer.stroke !== 'none') {
    ctx.strokeStyle = layer.stroke
    ctx.lineWidth = layer.strokeWidth
    ctx.stroke()
  }
  ctx.restore()
}

function layerSize(layer: Layer): { width: number; height: number } {
  if (layer.kind === 'image' || layer.kind === 'shape') return { width: layer.width, height: layer.height }
  if (layer.kind === 'paint') return { width: layer.canvas.width, height: layer.canvas.height }
  if (layer.kind === 'path') {
    const bounds = pathBounds(layer.nodes, layer.closed)
    return { width: bounds.width, height: bounds.height }
  }
  return { width: 0, height: 0 }
}

export function drawPathLayer(ctx: CanvasRenderingContext2D, layer: PathLayer): void {
  const nodes = layer.nodes
  if (nodes.length < 2) return
  ctx.beginPath()
  ctx.moveTo(nodes[0]?.x ?? 0, nodes[0]?.y ?? 0)
  for (let index = 0; index < nodes.length - 1; index += 1) {
    const from = nodes[index]
    const to = nodes[index + 1]
    if (!from || !to) continue
    ctx.bezierCurveTo(from.outX, from.outY, to.inX, to.inY, to.x, to.y)
  }
  if (layer.closed) {
    const last = nodes[nodes.length - 1]
    const first = nodes[0]
    if (last && first) ctx.bezierCurveTo(last.outX, last.outY, first.inX, first.inY, first.x, first.y)
    ctx.closePath()
  }
  if (layer.fill !== 'none') {
    ctx.fillStyle = layer.fill
    ctx.fill()
  }
  if (layer.strokeWidth > 0 && layer.stroke !== 'none') {
    ctx.strokeStyle = layer.stroke
    ctx.lineWidth = layer.strokeWidth
    ctx.stroke()
  }
}

export function applyLayerTransform(
  ctx: CanvasRenderingContext2D,
  layer: Layer,
  draw: () => void,
): void {
  const rotation = layer.rotation ?? 0
  const scaleX = layer.scaleX ?? 1
  const scaleY = layer.scaleY ?? 1
  const flipX = layer.flipX === true
  const flipY = layer.flipY === true
  if (rotation === 0 && scaleX === 1 && scaleY === 1 && !flipX && !flipY) {
    draw()
    return
  }
  const size = layerSize(layer)
  const matrix = composeTransform({
    centerX: layer.x + size.width / 2,
    centerY: layer.y + size.height / 2,
    rotationDeg: rotation,
    scaleX,
    scaleY,
    flipX,
    flipY,
  })
  ctx.save()
  ctx.transform(...matrixToCanvasTransform(matrix))
  draw()
  ctx.restore()
}

/** Draws the layer's raw content in document coordinates; the caller owns filter/mask/style. */
export function drawLayerContent(ctx: CanvasRenderingContext2D, layer: Layer): void {
  if (layer.kind === 'adjustment') return
  if (layer.kind === 'text') {
    drawTextLayer(ctx, layer)
    return
  }
  if (layer.kind === 'path') {
    applyLayerTransform(ctx, layer, () => {
      ctx.translate(layer.x, layer.y)
      drawPathLayer(ctx, layer)
    })
    return
  }
  applyLayerTransform(ctx, layer, () => {
    if (layer.kind === 'shape') {
      drawShapeLayer(ctx, layer)
      return
    }
    ctx.translate(layer.x, layer.y)
    if (layer.kind === 'image') ctx.drawImage(layer.image, 0, 0)
    else ctx.drawImage(layer.canvas, 0, 0)
  })
}

function applyLayerStyle(
  content: HTMLCanvasElement,
  style: LayerStyle,
  width: number,
  height: number,
): HTMLCanvasElement {
  const result = document.createElement('canvas')
  result.width = width
  result.height = height
  const ctx = result.getContext('2d')
  if (!ctx) return content
  const soft = (source: HTMLCanvasElement, blur: number): HTMLCanvasElement => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const canvasCtx = canvas.getContext('2d')
    if (!canvasCtx) return source
    canvasCtx.filter = blur > 0 ? `blur(${blur}px)` : 'none'
    canvasCtx.drawImage(source, 0, 0)
    canvasCtx.filter = 'none'
    canvasCtx.globalCompositeOperation = 'destination-in'
    canvasCtx.drawImage(content, 0, 0)
    return canvas
  }
  if (style.dropShadow.enabled) {
    const radians = style.dropShadow.angle * Math.PI / 180
    ctx.save()
    ctx.globalAlpha = style.dropShadow.opacity / 100
    ctx.shadowColor = style.dropShadow.color
    ctx.shadowBlur = style.dropShadow.blur
    ctx.shadowOffsetX = Math.cos(radians) * style.dropShadow.distance
    ctx.shadowOffsetY = Math.sin(radians) * style.dropShadow.distance
    ctx.drawImage(content, 0, 0)
    ctx.restore()
  }
  if (style.outerGlow.enabled) {
    ctx.save()
    ctx.globalAlpha = style.outerGlow.opacity / 100
    ctx.shadowColor = style.outerGlow.color
    ctx.shadowBlur = style.outerGlow.blur
    ctx.drawImage(content, 0, 0)
    ctx.restore()
  }
  if (style.stroke.enabled && style.stroke.size > 0) {
    const silhouette = document.createElement('canvas')
    silhouette.width = width
    silhouette.height = height
    const outline = silhouette.getContext('2d')
    if (outline) {
      outline.drawImage(content, 0, 0)
      outline.globalCompositeOperation = 'source-in'
      outline.fillStyle = style.stroke.color
      outline.fillRect(0, 0, width, height)
      const steps = 16
      const radius = style.stroke.size
      const radii = radius > 2 ? [radius, radius / 2] : [radius]
      for (const distance of radii) {
        for (let step = 0; step < steps; step += 1) {
          const angle = (Math.PI * 2 * step) / steps
          ctx.save()
          ctx.globalAlpha = style.stroke.opacity / 100
          ctx.drawImage(silhouette, Math.cos(angle) * distance, Math.sin(angle) * distance)
          ctx.restore()
        }
      }
    }
  }
  ctx.drawImage(content, 0, 0)
  if (style.innerShadow.enabled) {
    const inner = document.createElement('canvas')
    inner.width = width
    inner.height = height
    const innerCtx = inner.getContext('2d')
    if (innerCtx) {
      innerCtx.drawImage(content, 0, 0)
      innerCtx.globalCompositeOperation = 'source-in'
      innerCtx.fillStyle = style.innerShadow.color
      innerCtx.fillRect(0, 0, width, height)
      const radians = style.innerShadow.angle * Math.PI / 180
      innerCtx.globalCompositeOperation = 'destination-out'
      innerCtx.drawImage(
        content,
        Math.cos(radians) * style.innerShadow.distance,
        Math.sin(radians) * style.innerShadow.distance,
      )
      innerCtx.globalCompositeOperation = 'destination-in'
      innerCtx.drawImage(content, 0, 0)
      ctx.save()
      ctx.globalAlpha = style.innerShadow.opacity / 100
      ctx.drawImage(soft(inner, style.innerShadow.blur), 0, 0)
      ctx.restore()
    }
  }
  if (style.innerGlow.enabled) {
    const glow = document.createElement('canvas')
    glow.width = width
    glow.height = height
    const glowCtx = glow.getContext('2d')
    if (glowCtx) {
      glowCtx.fillStyle = style.innerGlow.color
      glowCtx.fillRect(0, 0, width, height)
      glowCtx.globalCompositeOperation = 'destination-out'
      glowCtx.drawImage(content, 0, 0)
      ctx.save()
      ctx.globalAlpha = style.innerGlow.opacity / 100
      ctx.drawImage(soft(glow, style.innerGlow.blur), 0, 0)
      ctx.restore()
    }
  }
  if (style.colorOverlay.enabled) {
    ctx.save()
    ctx.globalCompositeOperation = 'source-atop'
    ctx.globalAlpha = style.colorOverlay.opacity / 100
    ctx.fillStyle = style.colorOverlay.color
    ctx.fillRect(0, 0, width, height)
    ctx.restore()
  }
  if (style.gradientOverlay.enabled) {
    const radians = style.gradientOverlay.angle * Math.PI / 180
    const cx = width / 2
    const cy = height / 2
    const reach = (Math.abs(width * Math.cos(radians)) + Math.abs(height * Math.sin(radians))) / 2
    const gradient = ctx.createLinearGradient(
      cx - Math.cos(radians) * reach,
      cy - Math.sin(radians) * reach,
      cx + Math.cos(radians) * reach,
      cy + Math.sin(radians) * reach,
    )
    gradient.addColorStop(0, style.gradientOverlay.from)
    gradient.addColorStop(1, style.gradientOverlay.to)
    ctx.save()
    ctx.globalCompositeOperation = 'source-atop'
    ctx.globalAlpha = style.gradientOverlay.opacity / 100
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, width, height)
    ctx.restore()
  }
  applyExtraLayerStyles(ctx, content, style.extra, width, height)
  return result
}

function applyPixelAdjustments(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  adjustments: Adjustments,
): Uint8ClampedArray {
  const levels = hasLevels(adjustments.levels)
  const curves = hasCurves(adjustments.curves)
  const effects = hasEffects(adjustments)
  const colorBalance = hasColorBalance(adjustments.colorBalance)
  const tone = hasTone(adjustments)
  const detail = hasDetail(adjustments)
  const lut = hasLut(adjustments)
  let result = data
  if (levels || curves) {
    const base = levels ? buildLevelsLut(adjustments.levels) : IDENTITY_LUT
    const applyCurve = (input: Uint8Array, points: CurvePoint[]): Uint8Array => {
      if (points.length === 0) return input
      const curveLut = buildCurveLut(points)
      const combined = new Uint8Array(256)
      for (let index = 0; index < 256; index += 1) {
        combined[index] = curveLut[input[index] ?? index] ?? index
      }
      return combined
    }
    const rgbLut = applyCurve(base, adjustments.curves.rgb)
    result = applyRgbLuts(result, {
      r: applyCurve(rgbLut, adjustments.curves.r),
      g: applyCurve(rgbLut, adjustments.curves.g),
      b: applyCurve(rgbLut, adjustments.curves.b),
    })
  }
  if (colorBalance) {
    result = applyColorBalance(result, width, height, adjustments.colorBalance)
  }
  if (lut && adjustments.lut) {
    const cube: CubeLut = {
      size: adjustments.lut.size,
      domainMin: adjustments.lut.domainMin,
      domainMax: adjustments.lut.domainMax,
      data: Float32Array.from(adjustments.lut.data),
    }
    result = applyCubeLut(result, width, height, cube, adjustments.lut.strength)
  }
  if (tone) {
    applyExposure(result, adjustments.exposure)
    applyShadowsHighlights(result, adjustments.shadows, adjustments.highlights)
    applyVibrance(result, adjustments.vibrance)
  }
  if (detail) {
    if (adjustments.denoise > 0) {
      result = applyDenoise(result, width, height, adjustments.denoise)
    }
    if (adjustments.sharpen > 0) {
      result = applyUnsharpMask(result, width, height, 1.5, adjustments.sharpen, 2)
    }
  }
  if (effects) {
    if (adjustments.noise > 0) result = addNoise(result, adjustments.noise, 1)
    if (adjustments.vignette > 0) {
      result = applyVignette(result, width, height, adjustments.vignette, adjustments.vignetteRadius)
    }
    if (adjustments.scanlines.opacity > 0) {
      result = addScanlines(result, width, height, adjustments.scanlines.spacing, adjustments.scanlines.opacity)
    }
  }
  return result
}

/**
 * Applies a full adjustment stack to pixels already present on `canvas`.
 * Used by non-destructive adjustment layers after lower layers are composited.
 */
export function applyAdjustmentsToCanvas(canvas: HTMLCanvasElement, adjustments: Adjustments): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const filtered = document.createElement('canvas')
  filtered.width = canvas.width
  filtered.height = canvas.height
  const filteredCtx = filtered.getContext('2d')
  if (!filteredCtx) return
  filteredCtx.filter = filterOf(adjustments)
  filteredCtx.drawImage(canvas, 0, 0)
  filteredCtx.filter = 'none'
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(filtered, 0, 0)
  if (
    !hasLevels(adjustments.levels) && !hasCurves(adjustments.curves)
    && !hasEffects(adjustments) && !hasColorBalance(adjustments.colorBalance)
    && !hasTone(adjustments) && !hasDetail(adjustments) && !hasLut(adjustments)
  ) return
  try {
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
    image.data.set(applyPixelAdjustments(image.data, canvas.width, canvas.height, adjustments))
    ctx.putImageData(image, 0, 0)
  } catch {
    // Cross-origin pixels cannot be read back; keep the filtered content.
  }
}

function applyAdjustmentLayer(canvas: HTMLCanvasElement, layer: AdjustmentLayer): void {
  if (!layer.visible || layer.opacity <= 0) return
  const original = cloneCanvas(canvas)
  const adjusted = cloneCanvas(canvas)
  applyAdjustmentsToCanvas(adjusted, layer.adjustments)
  if (layer.mask) {
    const adjustedCtx = adjusted.getContext('2d')
    if (adjustedCtx) {
      adjustedCtx.globalCompositeOperation = 'destination-in'
      adjustedCtx.drawImage(layer.mask, 0, 0)
    }
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.save()
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(original, 0, 0)
  ctx.globalAlpha = layer.opacity / 100
  ctx.drawImage(adjusted, 0, 0)
  ctx.restore()
}

export function renderLayer(
  ctx: CanvasRenderingContext2D,
  layer: Layer,
  docWidth: number,
  docHeight: number,
  groupOpacity = 1,
  groupVisible = true,
): void {
  if (!groupVisible || !layer.visible || layer.opacity <= 0) return
  if (layer.kind === 'adjustment') return
  const styled = hasEnabledStyle(layer.style)
  const levels = hasLevels(layer.adjustments.levels)
  const curves = hasCurves(layer.adjustments.curves)
  const effects = hasEffects(layer.adjustments)
  const colorBalance = hasColorBalance(layer.adjustments.colorBalance)
  const tone = hasTone(layer.adjustments)
  const detail = hasDetail(layer.adjustments)
  const lut = hasLut(layer.adjustments)
  ctx.save()
  ctx.globalAlpha = (layer.opacity / 100) * groupOpacity
  ctx.globalCompositeOperation = layer.blendMode
  if (!layer.mask && !styled && !levels && !curves && !effects && !colorBalance && !tone && !detail && !lut) {
    ctx.filter = filterOf(layer.adjustments)
    drawLayerContent(ctx, layer)
    ctx.restore()
    return
  }
  const content = document.createElement('canvas')
  content.width = Math.max(1, Math.round(docWidth))
  content.height = Math.max(1, Math.round(docHeight))
  const off = content.getContext('2d')
  if (off) {
    off.filter = filterOf(layer.adjustments)
    drawLayerContent(off, layer)
    off.setTransform(1, 0, 0, 1, 0, 0)
    off.filter = 'none'
    if (levels || curves || effects || colorBalance || tone || detail || lut) {
      try {
        const image = off.getImageData(0, 0, content.width, content.height)
        image.data.set(applyPixelAdjustments(image.data, content.width, content.height, layer.adjustments))
        off.putImageData(image, 0, 0)
      } catch {
        // Cross-origin pixels cannot be read back; keep the filtered content.
      }
    }
    const mask = layer.mask
    if (mask) {
      off.globalCompositeOperation = 'destination-in'
      if (layer.kind === 'text') off.drawImage(mask, 0, 0)
      else applyLayerTransform(off, layer, () =>{  off.drawImage(mask, 0, 0) })
    }
    const result = styled && layer.style ? applyLayerStyle(content, layer.style, content.width, content.height) : content
    ctx.drawImage(result, 0, 0)
  }
  ctx.restore()
}

export function cloneDoc(doc: EditorDoc): EditorDoc {
  return {
    ...doc,
    layers: doc.layers.map(cloneLayer),
    groups: doc.groups.map(group => ({ ...group })),
  }
}

function topLevelGroupId(groups: GroupNode[], id: string): string | null {
  const byId = new Map(groups.map(group => [group.id, group] as const))
  const seen = new Set<string>()
  let current = id
  for (;;) {
    if (seen.has(current)) return null
    seen.add(current)
    const group = byId.get(current)
    if (!group) return null
    if (group.parentId === null) return current
    current = group.parentId
  }
}

function directChildGroup(groups: GroupNode[], childId: string, ancestorId: string): string | null {
  const byId = new Map(groups.map(group => [group.id, group] as const))
  const seen = new Set<string>()
  let current = childId
  for (;;) {
    if (seen.has(current)) return null
    seen.add(current)
    const group = byId.get(current)
    if (!group) return null
    if (group.parentId === ancestorId) return current
    if (group.parentId === null) return null
    current = group.parentId
  }
}

function groupOperation(group: GroupNode): GlobalCompositeOperation {
  const mode = group.blendMode ?? 'source-over'
  return (BLEND_MODES.some(item => item.id === mode) ? mode : 'source-over') as GlobalCompositeOperation
}

function renderClippedLayer(
  target: CanvasRenderingContext2D,
  doc: EditorDoc,
  layer: Layer,
  base: Layer,
): void {
  const clipped = document.createElement('canvas')
  clipped.width = Math.max(1, Math.round(doc.width))
  clipped.height = Math.max(1, Math.round(doc.height))
  const clippedCtx = clipped.getContext('2d')
  if (!clippedCtx) return
  renderLayer(clippedCtx, layer, doc.width, doc.height, 1, true)
  const baseCanvas = document.createElement('canvas')
  baseCanvas.width = clipped.width
  baseCanvas.height = clipped.height
  const baseCtx = baseCanvas.getContext('2d')
  if (!baseCtx) return
  renderLayer(baseCtx, base, doc.width, doc.height, 1, true)
  clippedCtx.globalCompositeOperation = 'destination-in'
  clippedCtx.drawImage(baseCanvas, 0, 0)
  target.save()
  target.globalCompositeOperation = layer.blendMode
  target.drawImage(clipped, 0, 0)
  target.restore()
}

function renderGroup(ctx: CanvasRenderingContext2D, doc: EditorDoc, groupId: string): void {
  const group = doc.groups.find(item => item.id === groupId)
  if (!group || !effectiveGroupVisibility(doc.groups, groupId)) return
  const off = document.createElement('canvas')
  off.width = Math.max(1, Math.round(doc.width))
  off.height = Math.max(1, Math.round(doc.height))
  const offCtx = off.getContext('2d')
  if (!offCtx) return
  const drawnChildren = new Set<string>()
  let clipBase: Layer | null = null
  for (const layer of doc.layers) {
    if (!layer.groupId) continue
    if (layer.groupId === groupId) {
      if (layer.kind === 'adjustment') applyAdjustmentLayer(off, layer)
      else if (layer.clipping && clipBase) renderClippedLayer(offCtx, doc, layer, clipBase)
      else renderLayer(offCtx, layer, doc.width, doc.height, 1, true)
      if (layer.kind !== 'adjustment' && layer.clipping !== true) clipBase = layer
      continue
    }
    const direct = directChildGroup(doc.groups, layer.groupId, groupId)
    if (!direct || drawnChildren.has(direct)) continue
    drawnChildren.add(direct)
    renderGroup(offCtx, doc, direct)
    clipBase = null
  }
  ctx.save()
  ctx.globalAlpha = Math.min(1, Math.max(0, group.opacity / 100))
  ctx.globalCompositeOperation = groupOperation(group)
  ctx.drawImage(off, 0, 0)
  ctx.restore()
}

/**
 * Draws the document's layers in bottom-to-top order. Each top-level group is
 * rendered to an isolated canvas so group opacity and blend mode apply to the
 * group as a whole; nested groups recurse the same way.
 */
export function drawDocumentLayers(ctx: CanvasRenderingContext2D, doc: EditorDoc): void {
  const result = document.createElement('canvas')
  result.width = Math.max(1, Math.round(doc.width))
  result.height = Math.max(1, Math.round(doc.height))
  const target = result.getContext('2d')
  if (!target) return
  const drawnRoots = new Set<string>()
  let clipBase: Layer | null = null
  for (const layer of doc.layers) {
    if (layer.kind === 'adjustment' && !layer.groupId) {
      applyAdjustmentLayer(result, layer)
      continue
    }
    if (!layer.groupId) {
      if (layer.clipping && clipBase) renderClippedLayer(target, doc, layer, clipBase)
      else renderLayer(target, layer, doc.width, doc.height, 1, true)
      if (layer.clipping !== true) clipBase = layer
      continue
    }
    const root = topLevelGroupId(doc.groups, layer.groupId)
    if (!root) {
      if (layer.clipping && clipBase) renderClippedLayer(target, doc, layer, clipBase)
      else renderLayer(target, layer, doc.width, doc.height, 1, true)
      if (layer.kind !== 'adjustment' && layer.clipping !== true) clipBase = layer
      continue
    }
    if (drawnRoots.has(root)) continue
    drawnRoots.add(root)
    renderGroup(target, doc, root)
    clipBase = null
  }
  ctx.drawImage(result, 0, 0)
}

export function compositeDoc(doc: EditorDoc, background?: string): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(doc.width))
  canvas.height = Math.max(1, Math.round(doc.height))
  const ctx = canvas.getContext('2d')
  if (!ctx) return canvas
  if (background) {
    ctx.fillStyle = background
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  drawDocumentLayers(ctx, doc)
  return canvas
}

export function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () =>{  resolve(image) }
    image.onerror = () =>{  reject(new Error('image decode failed')) }
    image.src = url
  })
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() =>{  URL.revokeObjectURL(url) }, 2000)
}
