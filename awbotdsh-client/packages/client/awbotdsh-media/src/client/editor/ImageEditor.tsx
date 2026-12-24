import {
  useCallback, useEffect, useMemo, useRef, useState,
  type ChangeEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent,
} from 'react'
import { ToolIcon } from './icons.js'
import type { AiAgentToggleInjected } from '../ai-agent-button.js'
import agentStyles from '../ai-agent.module.css'
import {
  addCurvePoint, moveCurvePoint, normalizeCurvePoints, removeCurvePoint, withCurveEndpoints,
} from './curve-points.js'
import type { CurvePoint } from './adjustments-lut.js'
import { suggestAutoLevels, suggestAutoWhiteBalance } from './auto-tone.js'
import { largestContour, magicWandMask, traceMaskContours } from './magic-wand.js'
import { simplifyPath } from './selection-path.js'
import {
  aiModelValueProblem, describeAiModel, fetchHostModelCatalog, fetchImageModelDefaults, fetchImageModels, mediaUrlOf,
  NO_MODEL_DEFAULTS, resolveImageModel, resultImages, submitAiTask, uploadCanvas, waitAiTask,
  type HostModelCatalog, type ImageModelCatalog, type ImageModelDefaults, type UploadedFile,
} from './ai.js'
import {
  AI_AGE_SHIFTS, AI_BACKGROUND_BLENDS, AI_CUTOUT_MODES, AI_EDIT_SIZES, AI_ERASE_SCOPES, AI_EXPAND_ASPECT_VALUES,
  AI_EXPRESSIONS, AI_GENERATE_SIZES, AI_ID_PHOTO_COLORS, AI_ID_PHOTO_SPECS, AI_IMAGE_TOOLS, AI_PRODUCT_SCENES,
  AI_RESTORE_SCALES, AI_RESTORE_STRENGTHS, AI_SKETCH_FINISHES, AI_SPLIT_MODES, AI_STYLE_NAMES, AI_STYLE_STRENGTHS,
  AI_TOOL_DEFAULT_SETTINGS, AI_TRANSLATE_TARGETS, AI_WATERMARK_TARGETS, aiImageTool, aiToolNeedsPrompt, buildAiToolInput,
  groupedAiTools,
  type AiAgeShift, type AiCutoutMode, type AiEraseScope, type AiExpandAspect, type AiExpression, type AiIdPhotoColor,
  type AiIdPhotoSpec, type AiImageToolId, type AiProductScene, type AiRestoreStrength, type AiSketchFinish,
  type AiSplitMode, type AiStyleName, type AiStyleStrength, type AiToolSettings, type AiTranslateTarget,
  type AiWatermarkTarget,
} from './ai-tools.js'
import { cloudAssetAvailability, publishAiResult, type CloudAssetAvailability } from './ai-cloud.js'
import { assistToolPrompt } from '../api/tools.js'
import {
  aiOperationReadiness, aiRegionBox, aiRegionRect, aiRequestSize, aiSelectionMask, aiToolRule,
  draftAiOperation, fitInto, planAiApply, preferredAiChoice, replaceLayer, selectionRect,
  type AiBlockerCode, type AiCandidate, type AiCandidateChoice, type AiOperationDraft,
  type AiTargetPlacement, type AiTargetRegion, type AiTargetSource,
} from './ai-operation.js'
import {
  FIT_PADDING, ZOOM_MAX, ZOOM_MIN, ZOOM_PRESETS, fitZoom, formatPixels, formatZoom, parseZoomInput,
  selectionSummary, zoomPresetFor,
} from './canvas-info.js'
import {
  EXPORT_PRESETS, formatExportTarget, resolveExportTarget, type ExportSizeChoice,
  type ExportTarget,
} from './export-presets.js'
import { SHORTCUT_SECTIONS, TOOL_SHORTCUTS, toolShortcutItems } from './shortcuts.js'
import { recentAssetImages, recentAssetsState, recentProjectStore } from './recent-assets.js'
import {
  assetMediaUrl, ASSET_EXPORT_FORMATS, fetchProjectAssetImages, fetchProjectOptions, saveProjectAsset,
  type AssetExportFormat, type ProjectAssetImage, type ProjectOption,
} from './project-assets.js'
import {
  consumeImageEditorEntry, entryImportRelative, watchImageEditorEntry, type ImageEditorEntry,
} from './entry-context.js'
import { maskBounds, rasterizeSelection, type MaskImage } from './selection-mask.js'
import { refineMask } from './selection-edge.js'
import { healPatch } from './spot-heal.js'
import { inpaintMask } from './inpaint.js'
import { applyChannelVisibility, type ChannelVisibility } from './channel-view.js'
import { parseCubeLut } from './cube-lut.js'
import { encodeRaster, rasterExtension, type RasterFormat } from './raster-export.js'
import { extractPalette, type PaletteColor } from './palette.js'
import { applyOrientationToCanvasSize, readExif } from './exif.js'
import { encodeTiff } from './tiff-export.js'
import { translateEditorString, type EditorLocale, type EditorSourceKey } from './editor-translations.js'
import { combineSelection, type SelectionOp } from './selection-combine.js'
import { createEditorStore } from './editor-store.js'
import { useEditorSnapshot } from './editor-store-hooks.js'
import {
  canMoveGroup, groupDepth,
  moveGroup, visibleGroupRows, type GroupNode,
} from './layer-groups.js'
import { deserializeProject, isProjectFile, serializeProject } from './project-file.js'
import { lineGeometry } from './shape-geometry.js'
import { linearGradientGeometry, radialGradientGeometry } from './gradient-geometry.js'
import { buildPdfFromJpeg } from './pdf-export.js'
import { exportPsd as serializePsd } from './psd-export.js'
import { importPsdDocument, isPsdFile } from './psd-import.js'
import { alignOffsets, distributeOffsets, type AlignMode } from './layer-align.js'
import { lineHeightFor } from './text-typography.js'
import { pathBounds, moveNode, type BezierNode } from './pen-geometry.js'
import {
  handlePoints, hitTestHandle, resizeRect, rotatePoint,
  type Rect, type TransformHandle,
} from './transform-handles.js'
import {
  BLEND_MODES, DEFAULT_ADJUSTMENTS, DEFAULT_LAYER_STYLE, TOOL_IDS, addSelectionPath, clamp,
  cloneLayer, compositeDoc, downloadBlob, drawDocumentLayers, drawLayerContent, hasEnabledStyle, loadImageElement,
  selectionBounds, uid,
  type Adjustments, type BlendMode, type BrushState, type CropRect, type EditorDoc, type ImageLayer,
  type Layer, type LayerStyle, type LineDirection, type PaintLayer, type Selection,
  type ShapeKind, type ShapeLayer, type TextLayer, type ToolId, type ViewState,
} from './types.js'
import styles from './editor.module.css'

interface Props {
  locale: string
  onBack: () => void
  /** 「AI Agent」按钮注入：放在页头动作组之后。 */
  aiAgent?: AiAgentToggleInjected
}

/** Where the AI call failed, so the error card can name the failing step. */
type AiErrorStage = 'compose' | 'upload' | 'model' | 'submit' | 'wait' | 'load' | 'unknown'

/** Everything the panel shows about one failed AI run. */
interface AiErrorInfo {
  readonly stage: AiErrorStage
  readonly tool: AiImageToolId
  readonly label: string
  readonly model: string
  readonly taskId: string
  readonly message: string
}

/** One queued or last-run AI image tool action. */
interface AiRequest {
  readonly tool: AiImageToolId
  readonly prompt: string
  /** Localized tool title; names the result layer or document. */
  readonly label: string
  /** Target snapshot taken when the request was proposed. */
  readonly draft?: AiOperationDraft
}

type PanelKind = 'hue' | 'exposure' | 'levels' | 'curves' | 'effects' | 'balance'
type DragState =
  | { mode: 'pan'; startX: number; startY: number; basePanX: number; basePanY: number }
  | { mode: 'move'; layerId: string; startX: number; startY: number; layerX: number; layerY: number }
  | { mode: 'brush'; target: BrushTarget; lastX: number; lastY: number }
  | { mode: 'crop'; startX: number; startY: number }
  | { mode: 'selection'; startX: number; startY: number }
  | { mode: 'shape'; startX: number; startY: number }
  | { mode: 'gradient'; startX: number; startY: number }
  | { mode: 'clone'; startX: number; startY: number }
  | { mode: 'blur'; layerId: string; snapshot: HTMLCanvasElement; lastX: number; lastY: number }
  | { mode: 'heal'; layerId: string; snapshot: HTMLCanvasElement; lastX: number; lastY: number }
  | { mode: 'lasso' }
  | { mode: 'guide'; axis: 'x' | 'y' }
  | {
    mode: 'transform'
    layerId: string
    handle: TransformHandle
    startRect: Rect
    baseWidth: number
    baseHeight: number
    pivot: { x: number; y: number }
    startRotation: number
    startAngle: number
  }
  | { mode: 'path-node'; layerId: string; index: number }

interface CloneStroke {
  layerId: string
  snapshot: HTMLCanvasElement
  offsetX: number
  offsetY: number
  lastX: number
  lastY: number
}

interface BrushTarget {
  canvas: HTMLCanvasElement
  offsetX: number
  offsetY: number
  mask: boolean
}

interface ShapeDraft extends CropRect {
  kind: ShapeKind
  direction: LineDirection
}

interface Guide {
  axis: 'x' | 'y'
  position: number
}

interface EditorTab {
  id: string
  doc: EditorDoc
}

type CropAspect = 'free' | '1:1' | '4:3' | '3:4' | '16:9' | '9:16'
type CanvasAnchor =
  | 'top-left' | 'top' | 'top-right'
  | 'left' | 'center' | 'right'
  | 'bottom-left' | 'bottom' | 'bottom-right'

const CANVAS_ANCHORS: Array<{ id: CanvasAnchor; label: string }> = [
  { id: 'top-left', label: '↖' },
  { id: 'top', label: '↑' },
  { id: 'top-right', label: '↗' },
  { id: 'left', label: '←' },
  { id: 'center', label: '•' },
  { id: 'right', label: '→' },
  { id: 'bottom-left', label: '↙' },
  { id: 'bottom', label: '↓' },
  { id: 'bottom-right', label: '↘' },
]

function resizeMask(
  mask: HTMLCanvasElement,
  width: number,
  height: number,
  offsetX = 0,
  offsetY = 0,
  scaleX = 1,
  scaleY = 1,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const ctx = canvas.getContext('2d')
  if (ctx) {
    if (scaleX === 1 && scaleY === 1) {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      const source = mask.getContext('2d')
      if (source) ctx.putImageData(source.getImageData(0, 0, mask.width, mask.height), offsetX, offsetY)
    } else {
      ctx.drawImage(mask, offsetX, offsetY, mask.width * scaleX, mask.height * scaleY)
    }
  }
  return canvas
}

/**
 * Decide whether an applied AI result is also published to the asset library.
 *
 * Publishing happens only when the user kept the opt-in checked and the
 * channel probe said the platform is bound; every other case is explained in
 * the panel instead of being silently dropped.
 * @param checked - the 「同时保存到资产库」 checkbox state.
 * @param availability - last probe result; null means the probe has not answered.
 * @returns whether to publish, and the reason shown when it does not.
 */
export function cloudSaveDecision(
  checked: boolean,
  availability: { readonly available: boolean; readonly detail?: string } | null,
): { readonly publish: boolean; readonly reason: string } {
  if (!checked) return { publish: false, reason: 'unchecked' }
  if (availability?.available !== true) return { publish: false, reason: availability?.detail || 'unavailable' }
  return { publish: true, reason: '' }
}

/** localStorage key holding the last AI panel settings and model pick. */
const AI_PREFS_KEY = 'awbotdsh.image-editor.ai-prefs'

/** Persisted AI panel state; every field optional so an old value still loads. */
interface AiPrefs {
  readonly settings?: Partial<AiToolSettings>
  readonly model?: string
  /** Whether the AI panel was expanded; the panel remembers its open state. */
  readonly open?: boolean
  /** Last AI tool used, so the panel reopens on the same action. */
  readonly tool?: string
}

/**
 * Read the saved AI panel preferences.
 * Storage may be unavailable (private mode) or hold junk from an older
 * build, so every failure reads as "nothing saved" and unknown fields are
 * dropped by merging onto the current defaults.
 */
function loadAiPrefs(): { settings: AiToolSettings; model: string; open: boolean; tool: AiImageToolId } {
  const fallback = { settings: AI_TOOL_DEFAULT_SETTINGS, model: '', open: true, tool: 'image-edit' as AiImageToolId }
  if (typeof localStorage === 'undefined') return fallback
  try {
    const raw = localStorage.getItem(AI_PREFS_KEY)
    if (raw === null) return fallback
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback
    const prefs = parsed as AiPrefs
    // 存储里的内容不可信：settings 可能是旧版本留下的任何 JSON。
    const saved: unknown = prefs.settings
    const savedSettings = saved !== null && typeof saved === 'object' && !Array.isArray(saved)
      ? saved as Record<string, unknown>
      : {}
    const settings: AiToolSettings = { ...AI_TOOL_DEFAULT_SETTINGS }
    for (const key of Object.keys(AI_TOOL_DEFAULT_SETTINGS) as Array<keyof AiToolSettings>) {
      const value = savedSettings[key]
      if (typeof value === typeof AI_TOOL_DEFAULT_SETTINGS[key]) (settings as unknown as Record<string, unknown>)[key] = value
    }
    return {
      settings,
      // 旧值若像 API Key 就直接丢弃：它不是合法模型 id，留着只会让每次调用卡到超时。
      model: typeof prefs.model === 'string' && aiModelValueProblem(prefs.model) === null ? prefs.model : '',
      open: typeof prefs.open === 'boolean' ? prefs.open : true,
      // 只认目录里仍存在的工具：旧版本保存的 id 可能已被移除。
      tool: AI_IMAGE_TOOLS.some(item => item.id === prefs.tool) ? prefs.tool as AiImageToolId : 'image-edit',
    }
  } catch {
    return fallback
  }
}

/**
 * Save the AI panel preferences; failures (quota, private mode) are ignored
 * because losing the memory of a picker value must never break editing.
 */
function saveAiPrefs(settings: AiToolSettings, model: string, open: boolean, tool: string): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(AI_PREFS_KEY, JSON.stringify({ settings, model, open, tool }))
  } catch {
    // 存储不可用时只是不记忆，不影响本次操作。
  }
}

export function canvasOffset(  anchor: CanvasAnchor,
  oldWidth: number,
  oldHeight: number,
  newWidth: number,
  newHeight: number,
): { x: number; y: number } {
  const ax = anchor.endsWith('left') ? 0 : anchor.endsWith('right') ? 1 : 0.5
  const ay = anchor.startsWith('top') ? 0 : anchor.startsWith('bottom') ? 1 : 0.5
  return { x: ax * (newWidth - oldWidth), y: ay * (newHeight - oldHeight) }
}

type TextAlignment = 'left' | 'center' | 'right'

const TEXT_FONTS: Array<{ id: string; zh: string; en: string; css: string }> = [
  { id: 'system', zh: '系统', en: 'System', css: '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif' },
  { id: 'sans', zh: '无衬线', en: 'Sans', css: 'Arial, Helvetica, "PingFang SC", "Microsoft YaHei", sans-serif' },
  { id: 'serif', zh: '衬线', en: 'Serif', css: 'Georgia, "Songti SC", "SimSun", serif' },
  { id: 'mono', zh: '等宽', en: 'Mono', css: '"SFMono-Regular", Consolas, "PingFang SC", monospace' },
  { id: 'kai', zh: '楷体', en: 'Kai', css: '"Kaiti SC", "KaiTi", serif' },
]

const CROP_ASPECTS: Array<{ id: CropAspect; zh: string; en: string; ratio: number | null }> = [
  { id: 'free', zh: '自由', en: 'Free', ratio: null },
  { id: '1:1', zh: '1:1', en: '1:1', ratio: 1 },
  { id: '4:3', zh: '4:3', en: '4:3', ratio: 4 / 3 },
  { id: '3:4', zh: '3:4', en: '3:4', ratio: 3 / 4 },
  { id: '16:9', zh: '16:9', en: '16:9', ratio: 16 / 9 },
  { id: '9:16', zh: '9:16', en: '9:16', ratio: 9 / 16 },
]

export function cropFromDrag(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  ratio: number | null,
  docWidth: number,
  docHeight: number,
): CropRect {
  let width = Math.abs(currentX - startX)
  let height = Math.abs(currentY - startY)
  if (ratio !== null) {
    if (width / Math.max(1, height) > ratio) height = width / ratio
    else width = height * ratio
  }
  let x = currentX >= startX ? startX : startX - width
  let y = currentY >= startY ? startY : startY - height
  x = clamp(x, 0, docWidth)
  y = clamp(y, 0, docHeight)
  width = clamp(width, 0, docWidth - x)
  height = clamp(height, 0, docHeight - y)
  if (ratio !== null) {
    if (width / Math.max(1, height) > ratio) width = height * ratio
    else height = width / ratio
    width = Math.min(width, docWidth - x)
    height = Math.min(height, docHeight - y)
  }
  return { x, y, width, height }
}

const TOOL_LABEL: Record<ToolId, { zh: string; en: string }> = {
  move: { zh: '移动', en: 'Move' },
  marquee: { zh: '选框', en: 'Marquee' },
  lasso: { zh: '套索', en: 'Lasso' },
  wand: { zh: '魔棒', en: 'Magic wand' },
  crop: { zh: '裁剪', en: 'Crop' },
  brush: { zh: '画笔', en: 'Brush' },
  eraser: { zh: '橡皮', en: 'Eraser' },
  clone: { zh: '图章', en: 'Clone stamp' },
  blur: { zh: '模糊', en: 'Blur' },
  heal: { zh: '污点修复', en: 'Spot heal' },
  gradient: { zh: '渐变', en: 'Gradient' },
  shape: { zh: '形状', en: 'Shape' },
  pen: { zh: '钢笔', en: 'Pen' },
  text: { zh: '文字', en: 'Text' },
  eyedropper: { zh: '吸管', en: 'Eyedropper' },
  hand: { zh: '抓手', en: 'Hand' },
  zoom: { zh: '缩放', en: 'Zoom' },
}

const TOOL_HINT: Record<ToolId, { zh: string; en: string }> = {
  move: { zh: '拖动当前图层调整位置', en: 'Drag the active layer' },
  marquee: { zh: '拖拽建立矩形或椭圆选区，画笔会受选区约束', en: 'Drag a rect or ellipse selection; the brush respects it' },
  lasso: { zh: '在画布上拖拽绘制自由套索选区', en: 'Drag on the canvas to draw a freeform lasso selection' },
  wand: { zh: '点击画布按颜色建立选区；可调容差与连续模式', en: 'Click the canvas to select by color; tolerance and contiguous modes' },
  crop: { zh: '拖拽选择裁剪区域，按比例约束后应用', en: 'Drag a crop, constrain the aspect, then apply' },
  brush: { zh: '在绘画图层上拖动绘制', en: 'Drag on a paint layer to draw' },
  eraser: { zh: '在绘画图层上拖动擦除', en: 'Drag on a paint layer to erase' },
  clone: { zh: 'Alt+点击设置仿制源，然后拖拽仿制，受选区约束', en: 'Alt-click to set a source, then drag to clone; the selection clips it' },
  blur: { zh: '在绘画图层上拖动模糊，大小/强度控制范围与效果', en: 'Drag on a paint layer to blur; size and strength control range and effect' },
  heal: { zh: '在污点上拖动取样周围颜色修补，大小/强度可调', en: 'Drag over a blemish to heal from surrounding color; size and strength apply' },
  gradient: { zh: '拖拽绘制渐变，受选区约束', en: 'Drag a gradient; the selection clips it' },
  shape: { zh: '拖拽绘制矩形或椭圆，填充当前颜色', en: 'Drag a rectangle or ellipse filled with the current color' },
  pen: { zh: '逐点点击创建路径，点击起点闭合；完成后生成可编辑路径图层', en: 'Click to add path points; click the first point to close; commit to a path layer' },
  text: { zh: '点击画布放置文字，确认后栅格化到绘画图层', en: 'Click the canvas to place text; it rasterizes onto a paint layer' },
  eyedropper: { zh: '点击画布拾取颜色', en: 'Click the canvas to sample a color' },
  hand: { zh: '拖动平移画布，空格键临时切换', en: 'Drag to pan; hold Space as a shortcut' },
  zoom: { zh: '点击放大，按住 Alt 点击缩小', en: 'Click to zoom in; Alt-click to zoom out' },
}

function layerAlignSize(layer: Layer): { width: number; height: number } {
  if (layer.kind === 'adjustment') return { width: 0, height: 0 }
  if (layer.kind === 'path') {
    const bounds = pathBounds(layer.nodes, layer.closed)
    return { width: bounds.width, height: bounds.height }
  }
  if (layer.kind === 'image' || layer.kind === 'shape') {
    return { width: layer.width, height: layer.height }
  }
  if (layer.kind === 'paint') {
    return { width: layer.canvas.width, height: layer.canvas.height }
  }
  const lines = layer.text.split('\n')
  const longest = lines.reduce((max, line) => Math.max(max, line.length), 0)
  return {
    width: layer.maxWidth > 0 ? layer.maxWidth : Math.max(24, longest * layer.fontSize * 0.6),
    height: Math.max(1, lines.length) * layer.lineHeight,
  }
}

function maskCanvasFromRaster(raster: MaskImage): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = raster.width
  canvas.height = raster.height
  const ctx = canvas.getContext('2d')
  if (ctx) {
    const image = ctx.createImageData(raster.width, raster.height)
    for (let index = 0; index < raster.alpha.length; index += 1) {
      const offset = index * 4
      image.data[offset] = 255
      image.data[offset + 1] = 255
      image.data[offset + 2] = 255
      image.data[offset + 3] = raster.alpha[index] ?? 0
    }
    ctx.putImageData(image, 0, 0)
  }
  return canvas
}

function layerVisualRect(layer: Layer): Rect {
  const size = layerAlignSize(layer)
  const scaleX = layer.scaleX ?? 1
  const scaleY = layer.scaleY ?? 1
  const centerX = layer.x + size.width / 2
  const centerY = layer.y + size.height / 2
  return {
    x: centerX - (size.width * scaleX) / 2,
    y: centerY - (size.height * scaleY) / 2,
    width: Math.max(1, size.width * scaleX),
    height: Math.max(1, size.height * scaleY),
  }
}

async function loadOrientedImage(file: File): Promise<{
  image: HTMLImageElement
  src: string
  width: number
  height: number
  url: string
}> {
  const url = URL.createObjectURL(file)
  try {
    const source = await loadImageElement(url)
    const sourceWidth = source.naturalWidth || source.width
    const sourceHeight = source.naturalHeight || source.height
    const bytes = new Uint8Array(await file.arrayBuffer())
    const orientation = readExif(bytes)?.orientation ?? 1
    if (orientation === 1 || !sourceWidth || !sourceHeight) {
      return { image: source, src: url, width: sourceWidth, height: sourceHeight, url }
    }
    const size = applyOrientationToCanvasSize(sourceWidth, sourceHeight, orientation)
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return { image: source, src: url, width: sourceWidth, height: sourceHeight, url }
    switch (orientation) {
      case 2: ctx.transform(-1, 0, 0, 1, size.width, 0); break
      case 3: ctx.transform(-1, 0, 0, -1, size.width, size.height); break
      case 4: ctx.transform(1, 0, 0, -1, 0, size.height); break
      case 5: ctx.transform(0, 1, 1, 0, 0, 0); break
      case 6: ctx.transform(0, 1, -1, 0, size.width, 0); break
      case 7: ctx.transform(0, -1, -1, 0, size.width, size.height); break
      case 8: ctx.transform(0, -1, 1, 0, 0, size.height); break
      default: break
    }
    ctx.drawImage(source, 0, 0)
    const src = canvas.toDataURL('image/png')
    const image = await loadImageElement(src)
    return { image, src, width: size.width, height: size.height, url }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

/**
 * Draw a composite into the preset pixel box; the encoders only see the result.
 * Falls back to the source when the browser cannot allocate a 2D context.
 */
function scaledCanvas(source: HTMLCanvasElement, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return source
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, width, height)
  return canvas
}

function checkerCanvas(): HTMLCanvasElement {  const canvas = document.createElement('canvas')
  canvas.width = 20
  canvas.height = 20
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.fillStyle = '#23252b'
    ctx.fillRect(0, 0, 20, 20)
    ctx.fillStyle = '#2c2f36'
    ctx.fillRect(0, 0, 10, 10)
    ctx.fillRect(10, 10, 10, 10)
  }
  return canvas
}

function LayerThumb({ layer, revision }: { layer: Layer; revision: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (layer.kind !== 'paint' || !canvasRef.current) return
    const ctx = canvasRef.current.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, 44, 44)
    ctx.fillStyle = '#1b1d23'
    ctx.fillRect(0, 0, 44, 44)
    const scale = Math.min(44 / Math.max(1, layer.width), 44 / Math.max(1, layer.height))
    const w = layer.width * scale
    const h = layer.height * scale
    ctx.drawImage(layer.canvas, (44 - w) / 2, (44 - h) / 2, w, h)
  }, [layer, revision])
  if (layer.kind === 'text') {
    return <div className={styles.textThumb} style={{ color: layer.color }}>T</div>
  }
  if (layer.kind === 'adjustment') {
    return <div className={styles.textThumb}>ƒ</div>
  }
  if (layer.kind === 'path') {
    return <div className={styles.shapeThumb}>◇</div>
  }
  if (layer.kind === 'shape') {
    return <div className={styles.shapeThumb} style={layer.fill !== 'none' ? { color: layer.fill } : undefined}>◆</div>
  }
  if (layer.kind === 'image') return <img className={styles.thumb} src={layer.src} alt="" />
  return <canvas ref={canvasRef} className={styles.thumb} width={44} height={44} />
}

const CURVE_SIZE = 220
const CURVE_PAD = 10
const CURVE_PLOT = CURVE_SIZE - CURVE_PAD * 2

const CURVE_PRESETS: Array<{ id: string; zh: string; en: string; points: CurvePoint[] }> = [
  { id: 'linear', zh: '线性', en: 'Linear', points: [{ x: 0, y: 0 }, { x: 255, y: 255 }] },
  { id: 'bright', zh: '提亮', en: 'Brighten', points: [{ x: 0, y: 0 }, { x: 128, y: 164 }, { x: 255, y: 255 }] },
  { id: 'dark', zh: '压暗', en: 'Tone down', points: [{ x: 0, y: 0 }, { x: 128, y: 96 }, { x: 255, y: 255 }] },
  { id: 's-curve', zh: 'S 曲线', en: 'S-curve', points: [{ x: 0, y: 0 }, { x: 64, y: 42 }, { x: 192, y: 214 }, { x: 255, y: 255 }] },
]

function curveToScreen(point: CurvePoint): { x: number; y: number } {
  return {
    x: CURVE_PAD + (point.x / 255) * CURVE_PLOT,
    y: CURVE_PAD + (1 - point.y / 255) * CURVE_PLOT,
  }
}

function screenToTone(x: number, y: number): CurvePoint {
  return {
    x: clamp(Math.round(((x - CURVE_PAD) / CURVE_PLOT) * 255), 0, 255),
    y: clamp(Math.round((1 - (y - CURVE_PAD) / CURVE_PLOT) * 255), 0, 255),
  }
}

function CurveEditor({ points, onChange }: {
  points: CurvePoint[]
  onChange: (points: CurvePoint[]) => void
}) {
  const [draft, setDraft] = useState<CurvePoint[]>(points)
  const [drag, setDrag] = useState<number | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)

  useEffect(() => {
    if (drag === null) setDraft(points)
  }, [drag, points])

  const display = withCurveEndpoints(draft)
  const path = display.map((point, index) => {
    const screen = curveToScreen(point)
    return `${index === 0 ? 'M' : 'L'}${screen.x},${screen.y}`
  }).join(' ')

  const toneOf = (event: ReactPointerEvent<SVGSVGElement>): CurvePoint | null => {
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0 || rect.height === 0) return null
    return screenToTone(
      ((event.clientX - rect.left) / rect.width) * CURVE_SIZE,
      ((event.clientY - rect.top) / rect.height) * CURVE_SIZE,
    )
  }

  const startDrag = (event: ReactPointerEvent<SVGElement>, index: number) => {
    event.preventDefault()
    event.stopPropagation()
    setDrag(index)
    svgRef.current?.setPointerCapture(event.pointerId)
  }

  return (
    <svg
      ref={svgRef}
      className={styles.curveEditor}
      viewBox={`0 0 ${CURVE_SIZE} ${CURVE_SIZE}`}
      onPointerDown={(event) => {
        const target = event.target as Element
        if (target.closest('[data-curve-point]')) return
        const tone = toneOf(event)
        if (!tone) return
        const next = addCurvePoint(draft, tone.x, tone.y)
        setDraft(next)
        const index = next.findIndex(point => point.x === tone.x)
        setDrag(index >= 0 ? index : null)
        onChange(next)
        svgRef.current?.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (drag === null) return
        const tone = toneOf(event)
        if (!tone) return
        const next = moveCurvePoint(draft, drag, tone.x, tone.y)
        setDraft(next)
        onChange(next)
      }}
      onPointerUp={(event) => {
        if (drag === null) return
        const next = normalizeCurvePoints(draft)
        setDraft(next)
        onChange(next)
        setDrag(null)
        if (svgRef.current?.hasPointerCapture(event.pointerId)) svgRef.current.releasePointerCapture(event.pointerId)
      }}
      onPointerCancel={() => {
        setDrag(null)
        onChange(normalizeCurvePoints(draft))
      }}
    >
      {[0, 64, 128, 192, 255].map((value) => {
        const x = CURVE_PAD + (value / 255) * CURVE_PLOT
        const y = CURVE_PAD + (1 - value / 255) * CURVE_PLOT
        return (
          <g key={value}>
            <line className={styles.curveGrid} x1={x} y1={CURVE_PAD} x2={x} y2={CURVE_SIZE - CURVE_PAD} />
            <line className={styles.curveGrid} x1={CURVE_PAD} y1={y} x2={CURVE_SIZE - CURVE_PAD} y2={y} />
          </g>
        )
      })}
      <line
        className={styles.curveDiagonal}
        x1={CURVE_PAD}
        y1={CURVE_SIZE - CURVE_PAD}
        x2={CURVE_SIZE - CURVE_PAD}
        y2={CURVE_PAD}
      />
      <path className={styles.curveLine} d={path} />
      {draft.map((point, index) => {
        const screen = curveToScreen(point)
        return (
          <circle
            key={index}
            data-curve-point
            className={joinClasses(styles.curvePoint, drag === index && styles.curvePointActive)}
            cx={screen.x}
            cy={screen.y}
            r={5}
            onPointerDown={(event) =>{  startDrag(event, index) }}
            onDoubleClick={(event) => {
              event.stopPropagation()
              const next = removeCurvePoint(draft, index)
              setDraft(next)
              onChange(next)
              setDrag(null)
            }}
          />
        )
      })}
    </svg>
  )
}

const NAV_WIDTH = 176
const NAV_HEIGHT = 112
const NAV_MARGIN = 12
const RULER_SIZE = 20

/** 在画布上拖动图层的工具；声明为 `ToolId` 常量，新增工具时提示分支仍然可达。 */
const CANVAS_MOVE_TOOL: ToolId = 'move'

function navigatorPanelRect(cssW: number, cssH: number) {
  return {
    x: cssW - NAV_WIDTH - NAV_MARGIN,
    y: cssH - NAV_HEIGHT - NAV_MARGIN,
    width: NAV_WIDTH,
    height: NAV_HEIGHT,
  }
}

function fitInside(
  container: { x: number; y: number; width: number; height: number },
  width: number,
  height: number,
) {
  const scale = Math.min(container.width / Math.max(1, width), container.height / Math.max(1, height))
  const w = width * scale
  const h = height * scale
  return { x: container.x + (container.width - w) / 2, y: container.y + (container.height - h) / 2, width: w, height: h }
}

function drawNavigator(
  ctx: CanvasRenderingContext2D,
  thumb: HTMLCanvasElement,
  doc: EditorDoc,
  view: ViewState,
  cssW: number,
  cssH: number,
): void {
  const panel = navigatorPanelRect(cssW, cssH)
  ctx.save()
  ctx.fillStyle = 'rgba(18,20,26,.94)'
  ctx.fillRect(panel.x, panel.y, panel.width, panel.height)
  ctx.strokeStyle = 'rgba(255,255,255,.18)'
  ctx.strokeRect(panel.x + 0.5, panel.y + 0.5, panel.width - 1, panel.height - 1)
  const image = fitInside(panel, thumb.width, thumb.height)
  ctx.drawImage(thumb, image.x, image.y, image.width, image.height)
  const x0 = clamp(-view.panX / view.zoom, 0, doc.width)
  const y0 = clamp(-view.panY / view.zoom, 0, doc.height)
  const x1 = clamp((cssW - view.panX) / view.zoom, 0, doc.width)
  const y1 = clamp((cssH - view.panY) / view.zoom, 0, doc.height)
  ctx.strokeStyle = '#5ba0ff'
  ctx.lineWidth = 1.5
  ctx.strokeRect(
    image.x + (x0 / doc.width) * image.width,
    image.y + (y0 / doc.height) * image.height,
    Math.max(1, ((x1 - x0) / doc.width) * image.width),
    Math.max(1, ((y1 - y0) / doc.height) * image.height),
  )
  ctx.restore()
}

function drawRulers(
  ctx: CanvasRenderingContext2D,
  doc: EditorDoc,
  view: ViewState,
  cssW: number,
  cssH: number,
): void {
  ctx.save()
  ctx.fillStyle = 'rgba(20,22,28,.94)'
  ctx.fillRect(0, 0, cssW, RULER_SIZE)
  ctx.fillRect(0, 0, RULER_SIZE, cssH)
  ctx.strokeStyle = 'rgba(255,255,255,.16)'
  ctx.beginPath()
  ctx.moveTo(0, RULER_SIZE + 0.5)
  ctx.lineTo(cssW, RULER_SIZE + 0.5)
  ctx.moveTo(RULER_SIZE + 0.5, 0)
  ctx.lineTo(RULER_SIZE + 0.5, cssH)
  ctx.stroke()
  const rawStep = 90 / Math.max(0.02, view.zoom)
  const step = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find(value => value >= rawStep) ?? 10000
  ctx.strokeStyle = 'rgba(255,255,255,.35)'
  ctx.fillStyle = '#8d95a1'
  ctx.font = '9px sans-serif'
  ctx.textBaseline = 'top'
  ctx.beginPath()
  for (let x = 0; x <= doc.width; x += step) {
    const screenX = view.panX + x * view.zoom
    if (screenX < RULER_SIZE || screenX > cssW) continue
    const major = Math.round(x / step) % 5 === 0
    ctx.moveTo(screenX + 0.5, RULER_SIZE - (major ? 10 : 5))
    ctx.lineTo(screenX + 0.5, RULER_SIZE)
    if (major) ctx.fillText(String(Math.round(x)), screenX + 2, 2)
  }
  for (let y = 0; y <= doc.height; y += step) {
    const screenY = view.panY + y * view.zoom
    if (screenY < RULER_SIZE || screenY > cssH) continue
    const major = Math.round(y / step) % 5 === 0
    ctx.moveTo(RULER_SIZE - (major ? 10 : 5), screenY + 0.5)
    ctx.lineTo(RULER_SIZE, screenY + 0.5)
    if (major) ctx.fillText(String(Math.round(y)), 2, screenY + 2)
  }
  ctx.stroke()
  ctx.restore()
}

function MaskThumb({ layer, revision }: { layer: Layer; revision: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (!layer.mask || !canvasRef.current) return
    const ctx = canvasRef.current.getContext('2d')
    if (!ctx) return
    ctx.fillStyle = '#1b1d23'
    ctx.fillRect(0, 0, 26, 32)
    const scale = Math.min(26 / Math.max(1, layer.mask.width), 32 / Math.max(1, layer.mask.height))
    const width = layer.mask.width * scale
    const height = layer.mask.height * scale
    ctx.drawImage(layer.mask, (26 - width) / 2, (32 - height) / 2, width, height)
  }, [layer, revision])
  return <canvas ref={canvasRef} width={26} height={32} className={styles.maskThumbCanvas} />
}

/**
 * 旧项目文件可能缺省 `levels` / `curves` / `colorBalance`：读一次并按默认值补齐。
 * @param adjustments - the layer adjustments.
 * @param key - which tone section to read.
 * @returns the stored section, or its default when an older file omitted it.
 */
function toneSection<K extends 'levels' | 'curves' | 'colorBalance'>(
  adjustments: Adjustments,
  key: K,
): Adjustments[K] {
  return (adjustments as Partial<Adjustments>)[key] ?? DEFAULT_ADJUSTMENTS[key]
}

/** 滑杆读数保留一位小数；模块级常量让 `display` 保持稳定引用。 */
const formatFixed1 = (value: number): string => value.toFixed(1)

/** 滑杆读数保留两位小数；模块级常量让 `display` 保持稳定引用。 */
const formatFixed2 = (value: number): string => value.toFixed(2)

/**
 * 拼接 CSS module 类名。`noUncheckedIndexedAccess` 下索引结果是 `string | undefined`，
 * 直接 `+` 会拼出 "undefined"；这里跳过空值，保留原有类名顺序。
 * @param values - 类名片段，假值表示该分支未命中。
 * @returns 以空格分隔的类名。
 */
function joinClasses(...values: Array<string | false | null | undefined>): string {
  return values.filter((value): value is string => typeof value === 'string' && value !== '').join(' ')
}

export function ImageEditor({ locale, onBack, aiAgent }: Props) {
  const editorLocale = useMemo<EditorLocale>(() => {
    const base = locale.split('-')[0]?.toLowerCase()
    return base === 'zh' || base === 'ja' || base === 'fr' || base === 'es'
      || base === 'ru' || base === 'ar' || base === 'vi'
      ? base
      : 'en'
  }, [locale])
  const L = useCallback((cn: string, en: string) => {
    const translated = translateEditorString(en, editorLocale)
    if (translated !== en) return translated
    return editorLocale === 'zh' ? cn : en
  }, [editorLocale])
  // 字典键直达：文案只存在 editor-translations 的 8 语言表里。
  const T = useCallback((key: EditorSourceKey) => (
    translateEditorString(key, editorLocale)
  ), [editorLocale])

  // 文档/选区/视图/撤销历史归 editor-store 所有；组件只订阅快照，写通过 store API。
  const [editorStore] = useState(() => createEditorStore())
  const editorSnapshot = useEditorSnapshot(editorStore)
  const doc = editorSnapshot.document
  const view = editorSnapshot.view
  const [tool, setTool] = useState<ToolId>('move')
  const [brush, setBrush] = useState<BrushState>({
    size: 32, opacity: 100, color: '#ffffff', hardness: 100, smoothing: 0,
  })
  const [panel, setPanel] = useState<PanelKind | null>(null)
  const [menu, setMenu] = useState<string | null>(null)
  const [commandOpen, setCommandOpen] = useState(false)
  // 命令面板的高亮项：方向键移动，Enter 执行。
  const [commandIndex, setCommandIndex] = useState(0)
  const [commandQuery, setCommandQuery] = useState('')
  const [chromeHidden, setChromeHidden] = useState(false)
  const [showRulers, setShowRulers] = useState(false)
  const [showGrid, setShowGrid] = useState(false)
  const [gridSize, setGridSize] = useState(50)
  const [showNavigator, setShowNavigator] = useState(true)
  const [guides, setGuides] = useState<Guide[]>([])
  const [guideDraft, setGuideDraft] = useState<Guide | null>(null)
  const [tabs, setTabs] = useState<EditorTab[]>([])
  const [activeTabId, setActiveTabId] = useState('')
  const [draggingGroupId, setDraggingGroupId] = useState('')
  const [draggingLayerId, setDraggingLayerId] = useState('')
  const [groupDropTarget, setGroupDropTarget] = useState('')
  const [psdImporting, setPsdImporting] = useState(false)
  const [channelVisibility, setChannelVisibility] = useState<ChannelVisibility>({ r: true, g: true, b: true })
  const [palette, setPalette] = useState<PaletteColor[]>([])
  const [menuAnchor, setMenuAnchor] = useState<{ left: number; top: number } | null>(null)
  const [toast, setToast] = useState('')
  const [mobileLayers, setMobileLayers] = useState(false)
  const [renamingId, setRenamingId] = useState('')
  const [selectedLayerIds, setSelectedLayerIds] = useState<string[]>([])
  const [renameValue, setRenameValue] = useState('')
  const [paintRevision, setPaintRevision] = useState(0)
  const [aiModels, setAiModels] = useState<ImageModelCatalog | null>(null)
  const [aiModelDefaults, setAiModelDefaults] = useState<ImageModelDefaults>(NO_MODEL_DEFAULTS)
  // 上次用过的设置与模型：打开编辑器时直接沿用，不必每次重选。
  const [aiPrefs] = useState(loadAiPrefs)
  const [aiModel, setAiModel] = useState(aiPrefs.model)
  const [aiPrompt, setAiPrompt] = useState('')
  const [promptAssistBusy, setPromptAssistBusy] = useState('')
  const [promptPlatform, setPromptPlatform] = useState('通用')
  const [promptNegative, setPromptNegative] = useState('')
  const [aiTool, setAiTool] = useState<AiImageToolId>(aiPrefs.tool)
  const [aiToolsOpen, setAiToolsOpen] = useState(aiPrefs.open)
  // 工具网格的搜索词：只过滤显示，不改变当前选中的工具。
  const [aiToolQuery, setAiToolQuery] = useState('')
  const [aiSettings, setAiSettings] = useState<AiToolSettings>(aiPrefs.settings)
  // 设置或模型一变就写入存储；失败只意味着下次不记忆，不影响本次。
  useEffect(() => { saveAiPrefs(aiSettings, aiModel, aiToolsOpen, aiTool) }, [aiSettings, aiModel, aiToolsOpen, aiTool])
  const [aiBusy, setAiBusy] = useState(false)
  const [aiStatus, setAiStatus] = useState('')
  // 本次运行已提交的任务 id 与开始时间：忙碌提示里显示「等了多久、哪个任务」。
  const [aiActiveTaskId, setAiActiveTaskId] = useState('')
  const [aiStartedAt, setAiStartedAt] = useState<number | null>(null)
  const [aiNow, setAiNow] = useState(() => Date.now())
  const [aiCancelled, setAiCancelled] = useState(false)
  // 运行期间每秒刷新一次已等待时长；不在忙碌时不起定时器。
  useEffect(() => {
    if (!aiBusy) return
    const timer = setInterval(() => { setAiNow(Date.now()) }, 1000)
    return () => { clearInterval(timer) }
  }, [aiBusy])
  const [projectOptions, setProjectOptions] = useState<ProjectOption[]>([])
  const [projectListError, setProjectListError] = useState('')
  const [assetProjectId, setAssetProjectId] = useState('')
  const [assetFormat, setAssetFormat] = useState<AssetExportFormat>('png')
  const [assetBusy, setAssetBusy] = useState(false)
  const [assetStatus, setAssetStatus] = useState('')
  const [assetImages, setAssetImages] = useState<ProjectAssetImage[]>([])
  const [assetImagesLoading, setAssetImagesLoading] = useState(false)
  const [assetImagePick, setAssetImagePick] = useState('')
  const [assetReloadTick, setAssetReloadTick] = useState(0)
  const [maskFeather, setMaskFeather] = useState(0)
  const [selectionShift, setSelectionShift] = useState(0)
  const [selectionContrast, setSelectionContrast] = useState(0)
  const [selectionDensity, setSelectionDensity] = useState(100)
  const [aiConfirm, setAiConfirm] = useState<AiRequest | null>(null)
  // 目标轴：源 / 区域 / 输出。区域为 null 时跟随当前选区。
  const [aiSource, setAiSource] = useState<AiTargetSource>('visible-composite')
  const [aiPlacement, setAiPlacement] = useState<AiTargetPlacement>('new-layer')
  const [aiRegionPick, setAiRegionPick] = useState<AiTargetRegion | null>(null)
  // 参考图层：只传图层 id，文件仍留在项目里；按顺序排在源图之后。
  const [aiReferenceIds, setAiReferenceIds] = useState<string[]>([])
  // 候选结果：先预览，再由用户决定应用去向或丢弃，不直接提交。
  const [aiCandidate, setAiCandidate] = useState<AiCandidate | null>(null)
  // 图层拆分一次返回多层：第一层进 aiCandidate 做预览，其余层在这里按序保存。
  const [aiExtraCandidates, setAiExtraCandidates] = useState<readonly AiCandidate[]>([])
  const [aiCompare, setAiCompare] = useState(false)
  // 滑动对比：滑块决定结果图露出的百分比；拖动期间显示对比，松手保留位置。
  const [aiCompareSlide, setAiCompareSlide] = useState(50)
  const [aiCompareHeld, setAiCompareHeld] = useState(false)
  // 对比锁定：点一下滑块保持显示，再点一下恢复。
  const [aiComparePinned, setAiComparePinned] = useState(false)
  // 换一张候选（新结果、应用或丢弃）时，对比位置与锁定都归零，不残留上一张的状态。
  useEffect(() => {
    setAiComparePinned(false)
    setAiCompareSlide(50)
  }, [aiCandidate])
  // 云端资产保存：可用性探测（失败不阻塞编辑器）、用户勾选与面板内的保存状态行。
  const [cloudAsset, setCloudAsset] = useState<CloudAssetAvailability | null>(null)
  const [cloudAssetProbing, setCloudAssetProbing] = useState(false)
  const [saveToCloudAsset, setSaveToCloudAsset] = useState(true)
  const [cloudSaveState, setCloudSaveState] = useState<
    | { phase: 'saving' }
    | { phase: 'saved'; url: string }
    | { phase: 'failed'; reason: string }
    | { phase: 'skipped'; reason: string }
  | null>(null)
  const [crop, setCrop] = useState<CropRect | null>(null)
  const [cropAspect, setCropAspect] = useState<CropAspect>('free')
  const [curveChannel, setCurveChannel] = useState<'rgb' | 'r' | 'g' | 'b'>('rgb')
  const [colorBalanceRange, setColorBalanceRange] = useState<'shadows' | 'midtones' | 'highlights'>('midtones')
  const selection = editorSnapshot.selection
  const [marqueeShape, setMarqueeShape] = useState<'rect' | 'ellipse'>('rect')
  const [wandTolerance, setWandTolerance] = useState(32)
  const [wandContiguous, setWandContiguous] = useState(true)
  const [shapeKind, setShapeKind] = useState<ShapeKind>('rect')
  const [shapeColor, setShapeColor] = useState('#5ba0ff')
  const [shapeDraft, setShapeDraft] = useState<ShapeDraft | null>(null)
  const [penDraft, setPenDraft] = useState<BezierNode[]>([])
  const [textDraft, setTextDraft] = useState<{
    x: number
    y: number
    value: string
    size: number
    color: string
    font: string
    align: TextAlignment
    maxWidth: number
    leading: number
    tracking: number
    layerId?: string
  } | null>(null)
  const [canvasDialog, setCanvasDialog] = useState<{
    width: number
    height: number
    anchor: CanvasAnchor
  } | null>(null)
  const [imageDialog, setImageDialog] = useState<{
    width: number
    height: number
    keepRatio: boolean
  } | null>(null)
  const [gradientColors, setGradientColors] = useState({ from: '#ffffff', to: '#000000' })
  const [gradientType, setGradientType] = useState<'linear' | 'radial'>('linear')
  const [gradientDraft, setGradientDraft] = useState<{
    x0: number
    y0: number
    x1: number
    y1: number
  } | null>(null)
  const [cloneSource, setCloneSource] = useState<{ x: number; y: number } | null>(null)
  const [cloneAligned, setCloneAligned] = useState(true)
  const [editMaskId, setEditMaskId] = useState<string | null>(null)
  const [stylePanelOpen, setStylePanelOpen] = useState(false)
  // 状态栏缩放输入：null 表示跟随当前缩放显示，输入过程中才暂存草稿。
  const [zoomDraft, setZoomDraft] = useState<string | null>(null)
  const [helpOpen, setHelpOpen] = useState(false)
  const [exportPreset, setExportPreset] = useState<ExportSizeChoice>('original')
  const [assetImagesError, setAssetImagesError] = useState('')
  const [hostCatalog, setHostCatalog] = useState<HostModelCatalog | null>(null)
  const [aiError, setAiError] = useState('')
  // 错误现场：出错阶段、工具、模型、任务 id 与原始错误文本，用于卡片里定位「哪里出错」。
  const [aiErrorInfo, setAiErrorInfo] = useState<AiErrorInfo | null>(null)
  const [aiLast, setAiLast] = useState<AiRequest | null>(null)

  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const projectFileRef = useRef<HTMLInputElement>(null)
  const lutFileRef = useRef<HTMLInputElement>(null)
  const newTabFileRef = useRef<HTMLInputElement>(null)
  const activeTabIdRef = useRef('')
  const draggingGroupRef = useRef('')
  const draggingLayerRef = useRef('')
  const toolRef = useRef<ToolId>(tool)
  const cropRef = useRef<CropRect | null>(null)
  const selectionBeforeDragRef = useRef<Selection | null>(null)
  const showRulersRef = useRef(false)
  const showGridRef = useRef(false)
  const channelVisibilityRef = useRef<ChannelVisibility>({ r: true, g: true, b: true })
  const gridSizeRef = useRef(50)
  const showNavigatorRef = useRef(true)
  const guidesRef = useRef<Guide[]>([])
  const guideDraftRef = useRef<Guide | null>(null)
  const navigatorThumbRef = useRef<HTMLCanvasElement | null>(null)
  const shapeDraftRef = useRef<ShapeDraft | null>(null)
  const penDraftRef = useRef<BezierNode[]>([])
  const gradientDraftRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const cloneSourceRef = useRef<{ x: number; y: number } | null>(null)
  const cloneStrokeRef = useRef<CloneStroke | null>(null)
  const cloneAlignedOffsetRef = useRef<{ x: number; y: number } | null>(null)
  const clipboardLayerRef = useRef<Layer | null>(null)
  const selectionOpRef = useRef<SelectionOp>('replace')
  const dragRef = useRef<DragState | null>(null)
  const spaceRef = useRef(false)
  const autoFitRef = useRef(true)
  const urlsRef = useRef<string[]>([])
  const checkerRef = useRef<HTMLCanvasElement | null>(null)
  const panelSnapshotRef = useRef<Adjustments | null>(null)
  // 正在运行的 AI 任务：用户取消时中止轮询，waitAiTask 会顺带请求宿主取消。
  const aiAbortRef = useRef<AbortController | null>(null)
  // 画布入口上下文：只消费一次，导入成功后清空，避免重复导入。
  const editorEntryRef = useRef<ImageEditorEntry | null>(null)

  const showToast = useCallback((text: string) =>{  setToast(text) }, [])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() =>{  setToast('') }, 2600)
    return () =>{  clearTimeout(timer) }
  }, [toast])

  useEffect(() => {
    let live = true
    fetchImageModels()
      .then((catalog) => { if (live) setAiModels(catalog) })
      .catch(() => { if (live) setAiModels({}) })
    fetchImageModelDefaults()
      .then((defaults) => { if (live) setAiModelDefaults(defaults) })
      .catch(() => { if (live) setAiModelDefaults(NO_MODEL_DEFAULTS) })
    // 模型目录只用于在 AI 面板标注渠道；不可用时面板退回设置默认。
    fetchHostModelCatalog()
      .then((catalog) => { if (live) setHostCatalog(catalog) })
      .catch(() => { if (live) setHostCatalog(null) })
    fetchProjectOptions()
      .then((options) => { if (live) setProjectOptions(options) })
      .catch((error: unknown) => {
        if (!live) return
        setProjectOptions([])
        setProjectListError(error instanceof Error ? error.message : String(error))
      })
    return () => { live = false }
  }, [])

  /** 探测云端资产通道；失败只落到面板状态，不阻塞编辑器。 */
  const probeCloudAsset = useCallback(async () => {
    setCloudAssetProbing(true)
    try {
      setCloudAsset(await cloudAssetAvailability())
    } finally {
      setCloudAssetProbing(false)
    }
  }, [])

  // 打开编辑器时探测一次；状态变化后可在面板内点「重新探测」。
  useEffect(() => {
    void probeCloudAsset()
  }, [probeCloudAsset])

  // 画布入口：读取目标项目与可选图片；没有上下文时保持空编辑器。
  // 编辑器首次打开后会常驻，因此同时订阅 storage 事件，处理再次从画布打开。
  useEffect(() => {
    const applyEntry = (entry: ImageEditorEntry): void => {
      editorEntryRef.current = entry
      setAssetProjectId(entry.projectId)
      setAssetImagePick(entry.relative)
      setAssetReloadTick(tick => tick + 1)
    }
    const first = consumeImageEditorEntry()
    if (first) applyEntry(first)
    // 没有画布入口时沿用上次打开的项目，最近图片入口可直接点选。
    else {
      const remembered = recentProjectStore().read()
      if (remembered) setAssetProjectId(remembered)
    }
    return watchImageEditorEntry(applyEntry)
  }, [])

  // 选中项目后列出它的图片资产；切换项目或保存成功后重新读取。
  useEffect(() => {
    // 手动切到别的项目时丢弃未消费的入口，避免切回来时误导入旧图。
    if (editorEntryRef.current && editorEntryRef.current.projectId !== assetProjectId) {
      editorEntryRef.current = null
    }
    if (!assetProjectId) {
      setAssetImages([])
      setAssetImagePick('')
      return
    }
    let live = true
    setAssetImagesLoading(true)
    setAssetImagesError('')
    fetchProjectAssetImages(assetProjectId)
      .then((rows) => {
        if (!live) return
        setAssetImages(rows)
        setAssetImagePick(previous => (rows.some(row => row.relative === previous) ? previous : rows[0]?.relative ?? ''))
      })
      .catch((error: unknown) => {
        if (!live) return
        setAssetImages([])
        setAssetImagePick('')
        // 网络失败原因要留在面板里，而不是只提示一次。
        setAssetImagesError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => { if (live) setAssetImagesLoading(false) })
    return () => { live = false }
  }, [assetProjectId, assetReloadTick])

  // 记住最近使用的项目，下次打开编辑器时直接列出它的图片。
  useEffect(() => {
    if (assetProjectId) recentProjectStore().write(assetProjectId)
  }, [assetProjectId])

  // 活动标签的文档副本跟随当前文档；store 只负责文档本身。
  const syncActiveTabDoc = useCallback((next: EditorDoc | null) => {
    const id = activeTabIdRef.current
    if (!next || !id) return
    setTabs(previous => previous.map(tab => tab.id === id ? { ...tab, doc: next } : tab))
  }, [])

  const setDocument = useCallback((next: EditorDoc | null) => {
    editorStore.setDocument(next)
    syncActiveTabDoc(next)
  }, [editorStore, syncActiveTabDoc])

  const setViewState = useCallback((next: ViewState) => {
    editorStore.setView(next)
  }, [editorStore])

  const setCropState = useCallback((next: CropRect | null) => {
    cropRef.current = next
    setCrop(next)
  }, [])

  const setSelectionState = useCallback((next: Selection | null) => {
    editorStore.setSelection(next)
  }, [editorStore])

  const applySelectionClip = useCallback((ctx: CanvasRenderingContext2D) => {
    const selected = editorStore.getSelection()
    if (!selected) return
    if ('points' in selected) {
      if (selected.points.length < 2) return
    } else if (selected.width <= 0.5 || selected.height <= 0.5) {
      return
    }
    ctx.beginPath()
    addSelectionPath(ctx, selected)
    ctx.clip()
  }, [])

  const commitDragSelection = useCallback((next: Selection | null) => {
    const current = editorStore.getDocument()
    if (!current) return
    if (!next) {
      setSelectionState(selectionOpRef.current === 'replace' ? null : selectionBeforeDragRef.current)
      selectionBeforeDragRef.current = null
      return
    }
    const base = selectionOpRef.current === 'replace' ? null : selectionBeforeDragRef.current
    const combined = combineSelection(base, next, selectionOpRef.current, current.width, current.height)
    setSelectionState(combined)
    selectionBeforeDragRef.current = null
  }, [setSelectionState])

  const combineWandSelection = useCallback((next: Selection | null) => {
    const current = editorStore.getDocument()
    if (!current) return
    if (!next) {
      if (selectionOpRef.current === 'replace') setSelectionState(null)
      return
    }
    const combined = combineSelection(editorStore.getSelection(), next, selectionOpRef.current, current.width, current.height)
    setSelectionState(combined)
  }, [setSelectionState])

  const setShapeDraftState = useCallback((next: ShapeDraft | null) => {
    shapeDraftRef.current = next
    setShapeDraft(next)
  }, [])

  const setGuideDraftState = useCallback((next: Guide | null) => {
    guideDraftRef.current = next
    setGuideDraft(next)
  }, [])

  const setGradientDraftState = useCallback((next: { x0: number; y0: number; x1: number; y1: number } | null) => {
    gradientDraftRef.current = next
    setGradientDraft(next)
  }, [])

  const setCloneSourceState = useCallback((next: { x: number; y: number } | null) => {
    cloneSourceRef.current = next
    setCloneSource(next)
  }, [])

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    const stage = stageRef.current
    if (!canvas || !stage) return
    const dpr = window.devicePixelRatio || 1
    const cssW = Math.max(1, stage.clientWidth)
    const cssH = Math.max(1, stage.clientHeight)
    canvas.width = Math.round(cssW * dpr)
    canvas.height = Math.round(cssH * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#0c0e13'
    ctx.fillRect(0, 0, cssW, cssH)
    const current = editorStore.getDocument()
    if (!current) return
    const v = editorStore.getView()
    const checker = checkerRef.current ?? (checkerRef.current = checkerCanvas())
    ctx.save()
    ctx.translate(v.panX, v.panY)
    ctx.scale(v.zoom, v.zoom)
    const pattern = ctx.createPattern(checker, 'repeat')
    if (pattern) {
      ctx.fillStyle = pattern
      ctx.fillRect(0, 0, current.width, current.height)
    }
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, current.width, current.height)
    ctx.clip()
    const channels = channelVisibilityRef.current
    if (channels.r && channels.g && channels.b) {
      drawDocumentLayers(ctx, current)
    } else {
      const isolated = document.createElement('canvas')
      isolated.width = current.width
      isolated.height = current.height
      const isolatedCtx = isolated.getContext('2d')
      if (isolatedCtx) {
        drawDocumentLayers(isolatedCtx, current)
        try {
          const image = isolatedCtx.getImageData(0, 0, isolated.width, isolated.height)
          image.data.set(applyChannelVisibility(image.data, channels))
          isolatedCtx.putImageData(image, 0, 0)
        } catch {
          // Cross-origin pixels cannot be isolated; keep the full composite.
        }
        ctx.drawImage(isolated, 0, 0)
      }
    }
    const active = current.layers.find(layer => layer.id === current.activeLayerId)
    if (toolRef.current === 'move' && active && active.kind !== 'text' && active.kind !== 'adjustment') {
      const rect = layerVisualRect(active)
      const pivot = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      const rotation = active.rotation ?? 0
      const corners = [
        { x: rect.x, y: rect.y },
        { x: rect.x + rect.width, y: rect.y },
        { x: rect.x + rect.width, y: rect.y + rect.height },
        { x: rect.x, y: rect.y + rect.height },
      ].map(point => rotatePoint(point, pivot, rotation))
      ctx.save()
      ctx.strokeStyle = 'rgba(91,160,255,.95)'
      ctx.lineWidth = 1 / v.zoom
      ctx.setLineDash([4 / v.zoom, 3 / v.zoom])
      ctx.beginPath()
      corners.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y)
        else ctx.lineTo(point.x, point.y)
      })
      ctx.closePath()
      ctx.stroke()
      ctx.setLineDash([])
      const size = 6 / v.zoom
      for (const handle of handlePoints(rect, rotation, pivot)) {
        ctx.fillStyle = handle.handle === 'rotate' ? '#ffd166' : '#ffffff'
        ctx.strokeStyle = 'rgba(91,160,255,.95)'
        ctx.lineWidth = 1 / v.zoom
        ctx.beginPath()
        ctx.arc(handle.point.x, handle.point.y, size / 2, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
      ctx.restore()
    }
    const draftPath = penDraftRef.current
    if (toolRef.current === 'pen' && draftPath.length > 0) {
      ctx.save()
      ctx.strokeStyle = '#5ba0ff'
      ctx.lineWidth = 1.5 / v.zoom
      ctx.beginPath()
      ctx.moveTo(draftPath[0]?.x ?? 0, draftPath[0]?.y ?? 0)
      for (let index = 0; index < draftPath.length - 1; index += 1) {
        const from = draftPath[index]
        const to = draftPath[index + 1]
        if (from && to) ctx.bezierCurveTo(from.outX, from.outY, to.inX, to.inY, to.x, to.y)
      }
      ctx.stroke()
      ctx.fillStyle = '#ffffff'
      ctx.strokeStyle = '#5ba0ff'
      ctx.lineWidth = 1 / v.zoom
      for (const node of draftPath) {
        ctx.beginPath()
        ctx.arc(node.x, node.y, 3.5 / v.zoom, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
      ctx.restore()
    }
    const editPath = current.layers.find(layer => layer.id === current.activeLayerId)
    if (toolRef.current === 'pen' && draftPath.length === 0 && editPath?.kind === 'path') {
      ctx.save()
      ctx.strokeStyle = '#5ba0ff'
      ctx.lineWidth = 1.5 / v.zoom
      ctx.setLineDash([4 / v.zoom, 3 / v.zoom])
      ctx.beginPath()
      const nodes = editPath.nodes
      if (nodes[0]) ctx.moveTo(editPath.x + nodes[0].x, editPath.y + nodes[0].y)
      for (let index = 0; index < nodes.length - 1; index += 1) {
        const from = nodes[index]
        const to = nodes[index + 1]
        if (from && to) {
          ctx.bezierCurveTo(
            editPath.x + from.outX, editPath.y + from.outY,
            editPath.x + to.inX, editPath.y + to.inY,
            editPath.x + to.x, editPath.y + to.y,
          )
        }
      }
      if (editPath.closed && nodes.length > 1) {
        const last = nodes[nodes.length - 1]
        const first = nodes[0]
        if (last && first) {
          ctx.bezierCurveTo(
            editPath.x + last.outX, editPath.y + last.outY,
            editPath.x + first.inX, editPath.y + first.inY,
            editPath.x + first.x, editPath.y + first.y,
          )
        }
      }
      ctx.stroke()
      ctx.setLineDash([])
      ctx.fillStyle = '#ffffff'
      ctx.strokeStyle = '#5ba0ff'
      ctx.lineWidth = 1 / v.zoom
      for (const node of nodes) {
        ctx.beginPath()
        ctx.arc(editPath.x + node.x, editPath.y + node.y, 3.5 / v.zoom, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()
      }
      ctx.restore()
    }
    ctx.restore()
    if (showGridRef.current) {
      const step = gridSizeRef.current
      ctx.strokeStyle = 'rgba(255,255,255,.10)'
      ctx.lineWidth = 1 / v.zoom
      ctx.beginPath()
      for (let x = step; x < current.width; x += step) {
        ctx.moveTo(x, 0)
        ctx.lineTo(x, current.height)
      }
      for (let y = step; y < current.height; y += step) {
        ctx.moveTo(0, y)
        ctx.lineTo(current.width, y)
      }
      ctx.stroke()
    }
    const activeGuides = guidesRef.current
    if (activeGuides.length > 0) {
      ctx.strokeStyle = 'rgba(91,160,255,.9)'
      ctx.lineWidth = 1 / v.zoom
      ctx.beginPath()
      for (const guide of activeGuides) {
        if (guide.axis === 'x') {
          ctx.moveTo(guide.position, 0)
          ctx.lineTo(guide.position, current.height)
        } else {
          ctx.moveTo(0, guide.position)
          ctx.lineTo(current.width, guide.position)
        }
      }
      ctx.stroke()
    }
    const draftGuide = guideDraftRef.current
    if (draftGuide) {
      ctx.save()
      ctx.strokeStyle = '#5ba0ff'
      ctx.lineWidth = 1 / v.zoom
      ctx.setLineDash([5 / v.zoom, 4 / v.zoom])
      ctx.beginPath()
      if (draftGuide.axis === 'x') {
        ctx.moveTo(draftGuide.position, 0)
        ctx.lineTo(draftGuide.position, current.height)
      } else {
        ctx.moveTo(0, draftGuide.position)
        ctx.lineTo(current.width, draftGuide.position)
      }
      ctx.stroke()
      ctx.restore()
    }
    ctx.strokeStyle = 'rgba(255,255,255,.18)'
    ctx.lineWidth = 1 / v.zoom
    ctx.strokeRect(0, 0, current.width, current.height)
    const selected = editorStore.getSelection()
    if (selected) {
      ctx.save()
      ctx.strokeStyle = '#ffffff'
      ctx.shadowColor = 'rgba(0,0,0,.8)'
      ctx.shadowBlur = 1 / v.zoom
      ctx.lineWidth = 1 / v.zoom
      ctx.setLineDash([5 / v.zoom, 4 / v.zoom])
      ctx.beginPath()
      if ('points' in selected) {
        const first = selected.points[0]
        if (first) {
          ctx.moveTo(first.x, first.y)
          for (const point of selected.points.slice(1)) ctx.lineTo(point.x, point.y)
          if (selected.closed) ctx.closePath()
          ctx.stroke()
        }
      } else if (selected.width > 0.5 && selected.height > 0.5) {
        if (selected.shape === 'ellipse') {
          ctx.ellipse(
            selected.x + selected.width / 2,
            selected.y + selected.height / 2,
            selected.width / 2,
            selected.height / 2,
            0, 0, Math.PI * 2,
          )
        } else {
          ctx.rect(selected.x, selected.y, selected.width, selected.height)
        }
        ctx.stroke()
      }
      ctx.restore()
    }
    const draft = shapeDraftRef.current
    const draftVisible = draft && (draft.kind === 'line'
      ? Math.max(draft.width, draft.height) > 0.5
      : draft.width > 0.5 && draft.height > 0.5)
    if (toolRef.current === 'shape' && draft && draftVisible) {
      ctx.save()
      ctx.strokeStyle = '#ffffff'
      ctx.shadowColor = 'rgba(0,0,0,.8)'
      ctx.shadowBlur = 1 / v.zoom
      ctx.lineWidth = 1 / v.zoom
      ctx.setLineDash([5 / v.zoom, 4 / v.zoom])
      ctx.beginPath()
      if (draft.kind === 'line') {
        const line = lineGeometry(draft, draft.direction)
        ctx.moveTo(line.x1, line.y1)
        ctx.lineTo(line.x2, line.y2)
      } else if (draft.kind === 'ellipse') {
        ctx.ellipse(
          draft.x + draft.width / 2,
          draft.y + draft.height / 2,
          draft.width / 2,
          draft.height / 2,
          0, 0, Math.PI * 2,
        )
      } else {
        ctx.rect(draft.x, draft.y, draft.width, draft.height)
      }
      ctx.stroke()
      ctx.restore()
    }
    const gradient = gradientDraftRef.current
    if (toolRef.current === 'gradient' && gradient) {
      ctx.save()
      ctx.strokeStyle = '#ffffff'
      ctx.shadowColor = 'rgba(0,0,0,.8)'
      ctx.shadowBlur = 1 / v.zoom
      ctx.lineWidth = 1 / v.zoom
      ctx.setLineDash([5 / v.zoom, 4 / v.zoom])
      ctx.beginPath()
      ctx.moveTo(gradient.x0, gradient.y0)
      ctx.lineTo(gradient.x1, gradient.y1)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(gradient.x0, gradient.y0, 3.5 / v.zoom, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(gradient.x1, gradient.y1, 3.5 / v.zoom, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }
    const source = cloneSourceRef.current
    if (toolRef.current === 'clone' && source) {
      ctx.save()
      ctx.strokeStyle = '#5ba0ff'
      ctx.lineWidth = 1 / v.zoom
      ctx.beginPath()
      ctx.arc(source.x, source.y, 7 / v.zoom, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(source.x - 11 / v.zoom, source.y)
      ctx.lineTo(source.x - 3 / v.zoom, source.y)
      ctx.moveTo(source.x + 3 / v.zoom, source.y)
      ctx.lineTo(source.x + 11 / v.zoom, source.y)
      ctx.moveTo(source.x, source.y - 11 / v.zoom)
      ctx.lineTo(source.x, source.y - 3 / v.zoom)
      ctx.moveTo(source.x, source.y + 3 / v.zoom)
      ctx.lineTo(source.x, source.y + 11 / v.zoom)
      ctx.stroke()
      ctx.restore()
    }
    const cropRect = cropRef.current
    if (toolRef.current === 'crop' && cropRect && cropRect.width > 0.5 && cropRect.height > 0.5) {
      ctx.save()
      ctx.fillStyle = 'rgba(0,0,0,.55)'
      ctx.beginPath()
      ctx.rect(0, 0, current.width, current.height)
      ctx.rect(cropRect.x, cropRect.y, cropRect.width, cropRect.height)
      ctx.fill('evenodd')
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 1 / v.zoom
      ctx.strokeRect(cropRect.x, cropRect.y, cropRect.width, cropRect.height)
      ctx.strokeStyle = 'rgba(255,255,255,.28)'
      ctx.beginPath()
      for (let step = 1; step < 3; step += 1) {
        const x = cropRect.x + (cropRect.width * step) / 3
        const y = cropRect.y + (cropRect.height * step) / 3
        ctx.moveTo(x, cropRect.y)
        ctx.lineTo(x, cropRect.y + cropRect.height)
        ctx.moveTo(cropRect.x, y)
        ctx.lineTo(cropRect.x + cropRect.width, y)
      }
      ctx.stroke()
      const size = 7 / v.zoom
      ctx.fillStyle = '#ffffff'
      const handles: Array<[number, number]> = [
        [cropRect.x, cropRect.y],
        [cropRect.x + cropRect.width / 2, cropRect.y],
        [cropRect.x + cropRect.width, cropRect.y],
        [cropRect.x, cropRect.y + cropRect.height / 2],
        [cropRect.x + cropRect.width, cropRect.y + cropRect.height / 2],
        [cropRect.x, cropRect.y + cropRect.height],
        [cropRect.x + cropRect.width / 2, cropRect.y + cropRect.height],
        [cropRect.x + cropRect.width, cropRect.y + cropRect.height],
      ]
      for (const [x, y] of handles) ctx.fillRect(x - size / 2, y - size / 2, size, size)
      ctx.restore()
    }
    ctx.restore()
    if (showRulersRef.current) drawRulers(ctx, current, v, cssW, cssH)
    const thumb = navigatorThumbRef.current
    if (showNavigatorRef.current && thumb) drawNavigator(ctx, thumb, current, v, cssW, cssH)
  }, [])

  const fitView = useCallback((target: EditorDoc | null) => {
    const stage = stageRef.current
    if (!stage || !target) return
    const cssW = Math.max(1, stage.clientWidth)
    const cssH = Math.max(1, stage.clientHeight)
    const next = clamp(fitZoom(target.width, target.height, cssW, cssH, FIT_PADDING), ZOOM_MIN, ZOOM_MAX)
    autoFitRef.current = true
    setViewState({
      zoom: next,
      panX: (cssW - target.width * next) / 2,
      panY: (cssH - target.height * next) / 2,
    })
  }, [setViewState])

  useEffect(() => {
    draw()
  }, [draw, doc, view])

  useEffect(() => {
    toolRef.current = tool
    draw()
  }, [draw, tool])

  useEffect(() => {
    cropRef.current = crop
    draw()
  }, [crop, draw])

  useEffect(() => {
    // 选区已由 store 同步持有，这里只重绘。
    draw()
  }, [selection, draw])

  useEffect(() => {
    shapeDraftRef.current = shapeDraft
    draw()
  }, [shapeDraft, draw])

  useEffect(() => {
    penDraftRef.current = penDraft
    draw()
  }, [penDraft, draw])

  useEffect(() => {
    if (tool !== 'shape') setShapeDraftState(null)
  }, [setShapeDraftState, tool])

  useEffect(() => {
    if (tool !== 'text') setTextDraft(null)
  }, [tool])

  useEffect(() => {
    gradientDraftRef.current = gradientDraft
    draw()
  }, [gradientDraft, draw])

  useEffect(() => {
    if (tool !== 'gradient') setGradientDraftState(null)
  }, [setGradientDraftState, tool])

  useEffect(() => {
    cloneSourceRef.current = cloneSource
    draw()
  }, [cloneSource, draw])

  useEffect(() => {
    showRulersRef.current = showRulers
    draw()
  }, [draw, showRulers])

  useEffect(() => {
    showGridRef.current = showGrid
    draw()
  }, [draw, showGrid])

  useEffect(() => {
    channelVisibilityRef.current = channelVisibility
    draw()
  }, [channelVisibility, draw])

  useEffect(() => {
    gridSizeRef.current = Math.max(4, gridSize)
    draw()
  }, [draw, gridSize])

  useEffect(() => {
    showNavigatorRef.current = showNavigator
    draw()
  }, [draw, showNavigator])

  useEffect(() => {
    guidesRef.current = guides
    draw()
  }, [draw, guides])

  useEffect(() => {
    guideDraftRef.current = guideDraft
    draw()
  }, [draw, guideDraft])

  useEffect(() => {
    if (!doc) {
      navigatorThumbRef.current = null
      draw()
      return
    }
    const handle = setTimeout(() => {
      try {
        const full = compositeDoc(doc)
        const scale = Math.min(256 / Math.max(1, full.width), 256 / Math.max(1, full.height), 1)
        const thumb = document.createElement('canvas')
        thumb.width = Math.max(1, Math.round(full.width * scale))
        thumb.height = Math.max(1, Math.round(full.height * scale))
        thumb.getContext('2d')?.drawImage(full, 0, 0, thumb.width, thumb.height)
        navigatorThumbRef.current = thumb
      } catch {
        navigatorThumbRef.current = null
      }
      draw()
    }, 120)
    return () =>{  clearTimeout(handle) }
  }, [doc, draw, paintRevision])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const observer = new ResizeObserver(() => {
      if (autoFitRef.current && editorStore.getDocument()) fitView(editorStore.getDocument())
      else draw()
    })
    observer.observe(stage)
    return () =>{  observer.disconnect() }
  }, [draw, fitView])

  useEffect(() => () => {
    for (const url of urlsRef.current) URL.revokeObjectURL(url)
  }, [])

  const pushHistory = useCallback((snapshot: EditorDoc) => {
    editorStore.commit(snapshot)
  }, [editorStore])

  const resetHistory = useCallback((snapshot: EditorDoc | null) => {
    editorStore.resetHistory(snapshot)
  }, [editorStore])

  const openDocumentInTab = useCallback((next: EditorDoc) => {
    const id = uid()
    activeTabIdRef.current = id
    setActiveTabId(id)
    setTabs(previous => [...previous, { id, doc: next }])
    setDocument(next)
    resetHistory(next)
    setSelectionState(null)
    setCropState(null)
    setEditMaskId(null)
    setTextDraft(null)
    setGuideDraftState(null)
    setPanel(null)
    setStylePanelOpen(false)
    autoFitRef.current = true
    requestAnimationFrame(() =>{  fitView(next) })
  }, [fitView, resetHistory, setCropState, setDocument, setSelectionState])

  const switchTab = useCallback((id: string) => {
    if (id === activeTabIdRef.current) return
    const target = tabs.find(tab => tab.id === id)
    if (!target) return
    activeTabIdRef.current = id
    setActiveTabId(id)
    setDocument(target.doc)
    resetHistory(target.doc)
    setSelectionState(null)
    setCropState(null)
    setEditMaskId(null)
    setTextDraft(null)
    setGuideDraftState(null)
    setPanel(null)
    setStylePanelOpen(false)
    autoFitRef.current = true
    requestAnimationFrame(() =>{  fitView(target.doc) })
  }, [fitView, resetHistory, setCropState, setDocument, setSelectionState, tabs])

  const closeTab = useCallback((id: string) => {
    const index = tabs.findIndex(tab => tab.id === id)
    if (index < 0) return
    const remaining = tabs.filter(tab => tab.id !== id)
    setTabs(remaining)
    if (id !== activeTabIdRef.current) return
    if (remaining.length === 0) {
      activeTabIdRef.current = ''
      setActiveTabId('')
      setDocument(null)
      resetHistory(null)
      setSelectionState(null)
      setCropState(null)
      setEditMaskId(null)
      setTextDraft(null)
      setGuideDraftState(null)
      setPanel(null)
      setStylePanelOpen(false)
      return
    }
    const target = remaining[Math.min(index, remaining.length - 1)] ?? remaining[0]
    if (!target) return
    activeTabIdRef.current = target.id
    setActiveTabId(target.id)
    setDocument(target.doc)
    resetHistory(target.doc)
    setSelectionState(null)
    setCropState(null)
    setEditMaskId(null)
    setTextDraft(null)
    setGuideDraftState(null)
    setPanel(null)
    setStylePanelOpen(false)
    autoFitRef.current = true
    requestAnimationFrame(() =>{  fitView(target.doc) })
  }, [fitView, resetHistory, setCropState, setDocument, setSelectionState, tabs])

  const undo = useCallback(() => {
    if (!editorStore.undo()) return
    syncActiveTabDoc(editorStore.getDocument())
  }, [editorStore, syncActiveTabDoc])

  const redo = useCallback(() => {
    if (!editorStore.redo()) return
    syncActiveTabDoc(editorStore.getDocument())
  }, [editorStore, syncActiveTabDoc])

  const patchDoc = useCallback((updater: (current: EditorDoc) => EditorDoc) => {
    const current = editorStore.getDocument()
    if (!current) return
    setDocument(updater(current))
  }, [setDocument])

  const patchLayer = useCallback((id: string, updater: (layer: Layer) => Layer) => {
    patchDoc(current => ({
      ...current,
      layers: current.layers.map(layer => (layer.id === id ? updater(layer) : layer)),
    }))
  }, [patchDoc])

  const alignSelectedLayers = useCallback((mode: AlignMode) => {
    const current = editorStore.getDocument()
    if (!current) return
    const ids = new Set(selectedLayerIds.length > 0 ? selectedLayerIds : [current.activeLayerId ?? ''])
    const selected = current.layers.filter(layer => ids.has(layer.id) && layer.kind !== 'adjustment')
    if (selected.length === 0) return
    const bounds = selected.map((layer) => {
      const size = layerAlignSize(layer)
      return { x: layer.x, y: layer.y, width: size.width, height: size.height }
    })
    const offsets = alignOffsets(bounds, current.width, current.height, mode)
    const layers = current.layers.map((layer) => {
      const index = selected.findIndex(item => item.id === layer.id)
      const offset = index >= 0 ? offsets[index] : undefined
      if (!offset || (offset.dx === 0 && offset.dy === 0)) return layer
      return { ...layer, x: layer.x + offset.dx, y: layer.y + offset.dy }
    })
    const next: EditorDoc = { ...current, layers }
    setDocument(next)
    pushHistory(next)
  }, [pushHistory, selectedLayerIds, setDocument])

  const distributeSelectedLayers = useCallback((axis: 'x' | 'y') => {
    const current = editorStore.getDocument()
    if (!current) return
    const ids = new Set(selectedLayerIds)
    const selected = current.layers.filter(layer => ids.has(layer.id) && layer.kind !== 'adjustment')
    if (selected.length < 3) {
      showToast(L('至少选择三个图层才能分布', 'Select at least three layers to distribute'))
      return
    }
    const bounds = selected.map((layer) => {
      const size = layerAlignSize(layer)
      return { x: layer.x, y: layer.y, width: size.width, height: size.height }
    })
    const offsets = distributeOffsets(bounds, axis)
    const layers = current.layers.map((layer) => {
      const index = selected.findIndex(item => item.id === layer.id)
      const offset = index >= 0 ? offsets[index] : undefined
      if (!offset || (offset.dx === 0 && offset.dy === 0)) return layer
      return { ...layer, x: layer.x + offset.dx, y: layer.y + offset.dy }
    })
    const next: EditorDoc = { ...current, layers }
    setDocument(next)
    pushHistory(next)
  }, [L, pushHistory, selectedLayerIds, setDocument, showToast])

  const selectAll = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current) return
    setSelectionState({ x: 0, y: 0, width: current.width, height: current.height, shape: 'rect' })
  }, [setSelectionState])

  const patchShape = useCallback((partial: Partial<ShapeLayer>) => {
    const current = editorStore.getDocument()
    const id = current?.activeLayerId
    if (!current || !id) return
    patchLayer(id, item => item.kind === 'shape' ? { ...item, ...partial } : item)
  }, [patchLayer])

  const addGroup = useCallback((parentId: string | null = null) => {
    const current = editorStore.getDocument()
    if (!current) return
    const group: GroupNode = {
      id: uid(),
      name: `${L('组', 'Group')} ${current.groups.length + 1}`,
      parentId,
      visible: true,
      opacity: 100,
      expanded: true,
    }
    const groups = current.groups.map(item => (
      item.id === parentId ? { ...item, expanded: true } : item
    ))
    const next: EditorDoc = { ...current, groups: [...groups, group] }
    setDocument(next)
    pushHistory(next)
  }, [L, pushHistory, setDocument])

  const toggleGroupExpanded = useCallback((id: string) => {
    const current = editorStore.getDocument()
    if (!current) return
    setDocument({
      ...current,
      groups: current.groups.map(group => group.id === id ? { ...group, expanded: !group.expanded } : group),
    })
  }, [setDocument])

  const toggleGroupVisibility = useCallback((id: string) => {
    const current = editorStore.getDocument()
    if (!current) return
    const next: EditorDoc = {
      ...current,
      groups: current.groups.map(group => group.id === id ? { ...group, visible: !group.visible } : group),
    }
    setDocument(next)
    pushHistory(next)
  }, [pushHistory, setDocument])

  const setGroupOpacity = useCallback((id: string, opacity: number) => {
    const current = editorStore.getDocument()
    if (!current) return
    setDocument({
      ...current,
      groups: current.groups.map(group => group.id === id ? { ...group, opacity } : group),
    })
  }, [setDocument])

  const setGroupBlendMode = useCallback((id: string, blendMode: BlendMode) => {
    const current = editorStore.getDocument()
    if (!current) return
    setDocument({
      ...current,
      groups: current.groups.map(group => group.id === id ? { ...group, blendMode } : group),
    })
  }, [setDocument])

  const assignLayerGroup = useCallback((layerId: string, groupId: string | null) => {
    const current = editorStore.getDocument()
    if (!current) return
    const layer = current.layers.find(item => item.id === layerId)
    if (!layer || (layer.groupId ?? null) === groupId) return
    const next: EditorDoc = {
      ...current,
      layers: current.layers.map(item => item.id === layerId ? { ...item, groupId } : item),
    }
    setDocument(next)
    pushHistory(next)
  }, [pushHistory, setDocument])

  const assignActiveLayerGroup = useCallback((groupId: string | null) => {
    const current = editorStore.getDocument()
    const id = current?.activeLayerId
    if (!current || !id) return
    assignLayerGroup(id, groupId)
  }, [assignLayerGroup])

  const removeGroup = useCallback((id: string) => {
    const current = editorStore.getDocument()
    if (!current) return
    const target = current.groups.find(group => group.id === id)
    const parentId = target?.parentId ?? null
    const next: EditorDoc = {
      ...current,
      groups: current.groups
        .filter(group => group.id !== id)
        .map(group => group.parentId === id ? { ...group, parentId } : group),
      layers: current.layers.map(layer => layer.groupId === id ? { ...layer, groupId: parentId } : layer),
    }
    setDocument(next)
    pushHistory(next)
  }, [pushHistory, setDocument])

  const finishGroupDrag = useCallback(() => {
    draggingGroupRef.current = ''
    draggingLayerRef.current = ''
    setDraggingGroupId('')
    setDraggingLayerId('')
    setGroupDropTarget('')
  }, [])

  const dropOnGroup = useCallback((event: { preventDefault: () => void; stopPropagation: () => void }, targetId: string | null) => {
    event.preventDefault()
    event.stopPropagation()
    const current = editorStore.getDocument()
    if (!current) return
    const groupId = draggingGroupRef.current
    const layerId = draggingLayerRef.current
    if (groupId) {
      if (!canMoveGroup(current.groups, groupId, targetId)) {
        showToast(L('不能把组移动到它自己或子组里', 'A group cannot move into itself or its descendants'))
        finishGroupDrag()
        return
      }
      const next: EditorDoc = { ...current, groups: moveGroup(current.groups, groupId, targetId) }
      setDocument(next)
      pushHistory(next)
    } else if (layerId) {
      assignLayerGroup(layerId, targetId)
    }
    finishGroupDrag()
  }, [L, assignLayerGroup, finishGroupDrag, pushHistory, setDocument, showToast])

  const activeLayer = doc ? doc.layers.find(layer => layer.id === doc.activeLayerId) ?? null : null

  useEffect(() => {
    const ids = new Set((doc?.layers ?? []).map(layer => layer.id))
    setSelectedLayerIds((previous) => {
      const kept = previous.filter(id => ids.has(id))
      if (kept.length > 0) return kept
      return doc?.activeLayerId ? [doc.activeLayerId] : []
    })
  }, [doc?.activeLayerId, doc?.layers])
  const editingMask = !!doc && editMaskId === doc.activeLayerId && !!activeLayer?.mask

  useEffect(() => {
    if (editMaskId && doc?.activeLayerId !== editMaskId) setEditMaskId(null)
  }, [doc?.activeLayerId, editMaskId])

  useEffect(() => {
    if (!activeLayer) setStylePanelOpen(false)
  }, [activeLayer])

  const importPsdFile = useCallback(async (file: File) => {
    setPsdImporting(true)
    try {
      const buffer = await file.arrayBuffer()
      const name = file.name.replace(/\.(psd|psb)$/i, '') || L('未命名', 'Untitled')
      const result = await importPsdDocument(buffer, name)
      openDocumentInTab(result.doc)
      const notes: string[] = []
      if (result.rasterizedTextLayers > 0) {
        notes.push(`${result.rasterizedTextLayers} ${L('个文字层栅格化', 'text layers rasterized')}`)
      }
      if (result.approximatedBlendModes > 0) {
        notes.push(`${result.approximatedBlendModes} ${L('个混合模式近似', 'blend modes approximated')}`)
      }
      if (result.skippedLayers > 0) {
        notes.push(`${result.skippedLayers} ${L('个图层跳过', 'layers skipped')}`)
      }
      showToast(notes.length > 0
        ? `${L('PSD 已导入', 'PSD imported')} · ${notes.join(' · ')}`
        : L('PSD 已导入', 'PSD imported'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    } finally {
      setPsdImporting(false)
    }
  }, [L, openDocumentInTab, showToast])

  const loadFiles = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files)
    const psdFiles = list.filter(isPsdFile)
    const images = list.filter(file => file.type.startsWith('image/') && !isPsdFile(file))
    if (psdFiles.length === 0 && images.length === 0) {
      showToast(L('请选择图片或 PSD 文件', 'Choose image or PSD files'))
      return
    }
    for (const file of psdFiles) await importPsdFile(file)
    for (const file of images) {
      try {
        const loaded = await loadOrientedImage(file)
        urlsRef.current.push(loaded.url)
        const { image, src, width, height } = loaded
        if (!width || !height) throw new Error('empty image')
        const layer: ImageLayer = {
          id: uid(), kind: 'image', name: file.name, image, src, width, height,
          visible: true, opacity: 100, blendMode: 'source-over', x: 0, y: 0,
          adjustments: { ...DEFAULT_ADJUSTMENTS },
        }
        const current = editorStore.getDocument()
        if (!current) {
          const next: EditorDoc = {
            name: file.name.replace(/\.[^.]+$/, '') || L('未命名', 'Untitled'),
            width, height, layers: [layer], groups: [], activeLayerId: layer.id,
          }
          openDocumentInTab(next)
        } else {
          const next: EditorDoc = {
            ...current,
            layers: [...current.layers, layer],
            activeLayerId: layer.id,
          }
          setDocument(next)
          pushHistory(next)
        }
      } catch {
        showToast(L('这张图片无法解码', 'This image could not be decoded'))
      }
    }
  }, [L, importPsdFile, openDocumentInTab, pushHistory, setDocument, showToast])

  const openTabFile = useCallback(async (file: File) => {
    if (isPsdFile(file)) {
      await importPsdFile(file)
      return
    }
    if (!file.type.startsWith('image/')) {
      showToast(L('请选择图片或 PSD 文件', 'Choose an image or PSD file'))
      return
    }
    const loaded = await loadOrientedImage(file)
    urlsRef.current.push(loaded.url)
    try {
      const { image, src, width, height } = loaded
      if (!width || !height) throw new Error('empty image')
      const layer: ImageLayer = {
        id: uid(), kind: 'image', name: file.name, image, src, width, height,
        visible: true, opacity: 100, blendMode: 'source-over', x: 0, y: 0,
        adjustments: { ...DEFAULT_ADJUSTMENTS },
      }
      const next: EditorDoc = {
        name: file.name.replace(/\.[^.]+$/, '') || L('未命名', 'Untitled'),
        width, height, layers: [layer], groups: [], activeLayerId: layer.id,
      }
      openDocumentInTab(next)
    } catch {
      showToast(L('这张图片无法解码', 'This image could not be decoded'))
    }
  }, [L, importPsdFile, openDocumentInTab, showToast])

  const ensurePaintLayer = useCallback((): PaintLayer | null => {
    const current = editorStore.getDocument()
    if (!current) return null
    const active = current.layers.find(layer => layer.id === current.activeLayerId)
    if (active?.kind === 'paint') return active
    const canvas = document.createElement('canvas')
    canvas.width = current.width
    canvas.height = current.height
    const layer: PaintLayer = {
      id: uid(), kind: 'paint', name: L('绘画图层', 'Paint layer'), canvas,
      width: current.width, height: current.height,
      visible: true, opacity: 100, blendMode: 'source-over', x: 0, y: 0,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
    }
    const next: EditorDoc = { ...current, layers: [...current.layers, layer], activeLayerId: layer.id }
    setDocument(next)
    pushHistory(next)
    return layer
  }, [L, pushHistory, setDocument])

  const drawGradient = useCallback((layer: PaintLayer, draft: { x0: number; y0: number; x1: number; y1: number }) => {
    const current = editorStore.getDocument()
    const ctx = layer.canvas.getContext('2d')
    if (!current || !ctx) return
    ctx.save()
    ctx.translate(-layer.x, -layer.y)
    applySelectionClip(ctx)
    let gradient: CanvasGradient
    if (gradientType === 'radial') {
      const geometry = radialGradientGeometry(
        { x: draft.x0, y: draft.y0 },
        { x: draft.x1, y: draft.y1 },
      )
      gradient = ctx.createRadialGradient(geometry.cx, geometry.cy, geometry.r0, geometry.cx, geometry.cy, geometry.r1)
    } else {
      const geometry = linearGradientGeometry(
        { x: draft.x0, y: draft.y0 },
        { x: draft.x1, y: draft.y1 },
      )
      gradient = ctx.createLinearGradient(geometry.x0, geometry.y0, geometry.x1, geometry.y1)
    }
    gradient.addColorStop(0, gradientColors.from)
    gradient.addColorStop(1, gradientColors.to)
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, current.width, current.height)
    ctx.restore()
  }, [gradientColors.from, gradientColors.to, gradientType])

  const cloneDab = useCallback((
    layer: PaintLayer,
    snapshot: HTMLCanvasElement,
    x: number,
    y: number,
    offsetX: number,
    offsetY: number,
  ) => {
    const ctx = layer.canvas.getContext('2d')
    if (!ctx) return
    ctx.save()
    ctx.globalAlpha = brush.opacity / 100
    ctx.translate(-layer.x, -layer.y)
    applySelectionClip(ctx)
    ctx.beginPath()
    ctx.arc(x, y, Math.max(0.5, brush.size / 2), 0, Math.PI * 2)
    ctx.clip()
    ctx.drawImage(snapshot, -offsetX, -offsetY)
    ctx.restore()
  }, [brush.opacity, brush.size])

  const cloneSegment = useCallback((
    layer: PaintLayer,
    stroke: CloneStroke,
    x: number,
    y: number,
  ) => {
    const distance = Math.hypot(x - stroke.lastX, y - stroke.lastY)
    const steps = Math.max(1, Math.ceil(distance / Math.max(1, brush.size / 4)))
    for (let step = 1; step <= steps; step += 1) {
      const ratio = step / steps
      cloneDab(
        layer,
        stroke.snapshot,
        stroke.lastX + (x - stroke.lastX) * ratio,
        stroke.lastY + (y - stroke.lastY) * ratio,
        stroke.offsetX,
        stroke.offsetY,
      )
    }
    stroke.lastX = x
    stroke.lastY = y
  }, [brush.size, cloneDab])

  const blurDab = useCallback((layer: PaintLayer, snapshot: HTMLCanvasElement, x: number, y: number) => {
    const ctx = layer.canvas.getContext('2d')
    if (!ctx) return
    ctx.save()
    ctx.globalAlpha = brush.opacity / 100
    ctx.translate(-layer.x, -layer.y)
    applySelectionClip(ctx)
    ctx.beginPath()
    ctx.arc(x, y, Math.max(1, brush.size / 2), 0, Math.PI * 2)
    ctx.clip()
    ctx.filter = `blur(${Math.max(1, brush.size / 8)}px)`
    ctx.drawImage(snapshot, 0, 0)
    ctx.restore()
  }, [brush.opacity, brush.size])

  const blurSegment = useCallback((
    layer: PaintLayer,
    snapshot: HTMLCanvasElement,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ) => {
    const distance = Math.hypot(x1 - x0, y1 - y0)
    const steps = Math.max(1, Math.ceil(distance / Math.max(1, brush.size / 4)))
    for (let step = 1; step <= steps; step += 1) {
      const ratio = step / steps
      blurDab(layer, snapshot, x0 + (x1 - x0) * ratio, y0 + (y1 - y0) * ratio)
    }
  }, [brush.size, blurDab])

  const healDab = useCallback((layer: PaintLayer, snapshot: HTMLCanvasElement, x: number, y: number) => {
    const ctx = layer.canvas.getContext('2d')
    const snapshotCtx = snapshot.getContext('2d')
    if (!ctx || !snapshotCtx) return
    const radius = Math.max(1, brush.size / 2)
    const pad = Math.ceil(radius * 2.5)
    const left = Math.floor(x) - pad
    const top = Math.floor(y) - pad
    const size = pad * 2 + 1
    let image: ImageData
    try {
      image = snapshotCtx.getImageData(left, top, size, size)
    } catch {
      return
    }
    const healed = healPatch(
      image.data,
      size,
      size,
      x - left,
      y - top,
      radius,
      brush.opacity / 100,
    )
    const patch = document.createElement('canvas')
    patch.width = size
    patch.height = size
    const patchCtx = patch.getContext('2d')
    if (!patchCtx) return
    const output = patchCtx.createImageData(size, size)
    output.data.set(healed)
    patchCtx.putImageData(output, 0, 0)
    ctx.save()
    ctx.translate(-layer.x, -layer.y)
    applySelectionClip(ctx)
    ctx.beginPath()
    ctx.arc(x, y, radius, 0, Math.PI * 2)
    ctx.clip()
    ctx.drawImage(patch, left, top)
    ctx.restore()
  }, [applySelectionClip, brush.opacity, brush.size])

  const healSegment = useCallback((
    layer: PaintLayer,
    snapshot: HTMLCanvasElement,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ) => {
    const distance = Math.hypot(x1 - x0, y1 - y0)
    const steps = Math.max(1, Math.ceil(distance / Math.max(1, brush.size / 4)))
    for (let step = 1; step <= steps; step += 1) {
      const ratio = step / steps
      healDab(layer, snapshot, x0 + (x1 - x0) * ratio, y0 + (y1 - y0) * ratio)
    }
  }, [brush.size, healDab])

  const applyText = useCallback(() => {
    const current = editorStore.getDocument()
    const draft = textDraft
    if (!current || !draft) return
    if (!draft.value.trim()) {
      showToast(L('请输入文字', 'Enter text'))
      return
    }
    const lineHeight = lineHeightFor(draft.size, draft.leading)
    if (draft.layerId) {
      const target = current.layers.find(layer => layer.id === draft.layerId)
      if (!target || target.kind !== 'text') {
        showToast(L('文字图层不存在', 'The text layer no longer exists'))
        setTextDraft(null)
        return
      }
      patchLayer(target.id, item => item.kind === 'text' ? {
        ...item,
        text: draft.value,
        fontSize: draft.size,
        fontFamily: draft.font,
        color: draft.color,
        align: draft.align,
        maxWidth: draft.maxWidth,
        lineHeight,
        letterSpacing: draft.tracking,
      } : item)
      const updated = editorStore.getDocument()
      if (updated) pushHistory(updated)
      setTextDraft(null)
      showToast(L('文字已更新', 'Text updated'))
      return
    }
    const layer: TextLayer = {
      id: uid(),
      kind: 'text',
      name: draft.value.split('\n')[0]?.trim().slice(0, 24) || L('文字', 'Text'),
      text: draft.value,
      fontSize: draft.size,
      fontFamily: draft.font,
      color: draft.color,
      align: draft.align,
      maxWidth: draft.maxWidth,
      lineHeight,
      letterSpacing: draft.tracking,
      visible: true,
      opacity: 100,
      blendMode: 'source-over',
      x: draft.x,
      y: draft.y,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
    }
    const activeIndex = current.layers.findIndex(item => item.id === current.activeLayerId)
    const layers = [...current.layers]
    layers.splice(activeIndex >= 0 ? activeIndex + 1 : layers.length, 0, layer)
    const next: EditorDoc = { ...current, layers, activeLayerId: layer.id }
    setDocument(next)
    pushHistory(next)
    setTextDraft(null)
    showToast(L('文字图层已添加', 'Text layer added'))
  }, [L, patchLayer, pushHistory, setDocument, showToast, textDraft])

  const screenToDoc = useCallback((sx: number, sy: number) => {
    const v = editorStore.getView()
    return { x: (sx - v.panX) / v.zoom, y: (sy - v.panY) / v.zoom }
  }, [])

  const zoomAt = useCallback((nextZoom: number, sx: number, sy: number) => {
    const v = editorStore.getView()
    const zoom = clamp(nextZoom, ZOOM_MIN, ZOOM_MAX)
    const docX = (sx - v.panX) / v.zoom
    const docY = (sy - v.panY) / v.zoom
    autoFitRef.current = false
    setViewState({ zoom, panX: sx - docX * zoom, panY: sy - docY * zoom })
  }, [setViewState])

  const brushSegment = useCallback((target: BrushTarget, x0: number, y0: number, x1: number, y1: number) => {
    const ctx = target.canvas.getContext('2d')
    if (!ctx) return
    ctx.save()
    ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over'
    ctx.translate(-target.offsetX, -target.offsetY)
    applySelectionClip(ctx)
    const color = target.mask ? '#ffffff' : brush.color
    ctx.strokeStyle = color
    ctx.fillStyle = color
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const layers = brush.hardness >= 99 ? 1 : Math.max(2, Math.ceil(10 * (1 - brush.hardness / 100)))
    for (let index = 0; index < layers; index += 1) {
      const t = layers === 1 ? 1 : index / (layers - 1)
      ctx.globalAlpha = (brush.opacity / 100) * (layers === 1 ? 1 : 0.25 + 0.75 * t)
      ctx.lineWidth = Math.max(1, brush.size * (layers === 1 ? 1 : 1 - 0.8 * t))
      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.lineTo(x1, y1)
      ctx.stroke()
    }
    ctx.restore()
  }, [brush.color, brush.hardness, brush.opacity, brush.size, tool])

  const brushDot = useCallback((target: BrushTarget, x: number, y: number) => {
    const ctx = target.canvas.getContext('2d')
    if (!ctx) return
    ctx.save()
    ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over'
    ctx.translate(-target.offsetX, -target.offsetY)
    applySelectionClip(ctx)
    ctx.fillStyle = target.mask ? '#ffffff' : brush.color
    const layers = brush.hardness >= 99 ? 1 : Math.max(2, Math.ceil(10 * (1 - brush.hardness / 100)))
    for (let index = 0; index < layers; index += 1) {
      const t = layers === 1 ? 1 : index / (layers - 1)
      ctx.globalAlpha = (brush.opacity / 100) * (layers === 1 ? 1 : 0.25 + 0.75 * t)
      const radius = Math.max(0.5, (brush.size / 2) * (layers === 1 ? 1 : 1 - 0.8 * t))
      ctx.beginPath()
      ctx.arc(x, y, radius, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }, [brush.color, brush.hardness, brush.opacity, brush.size, tool])

  const sampleColor = useCallback((x: number, y: number) => {
    const current = editorStore.getDocument()
    if (!current) return
    if (x < 0 || y < 0 || x >= current.width || y >= current.height) return
    const canvas = compositeDoc(current, '#ffffff')
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const data = ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data
    const [r = 0, g = 0, b = 0] = data
    const hex = '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')
    setBrush(prev => ({ ...prev, color: hex }))
    showToast(hex.toUpperCase())
  }, [showToast])

  const clearPenDraft = useCallback(() => {
    penDraftRef.current = []
    setPenDraft([])
  }, [])

  const commitPen = useCallback((closed: boolean) => {
    const nodes = penDraftRef.current
    const current = editorStore.getDocument()
    if (!current || nodes.length < 2) {
      showToast(L('至少需要两个路径点', 'Add at least two path points'))
      return
    }
    const bounds = pathBounds(nodes, closed)
    const layer: Layer = {
      id: uid(),
      kind: 'path',
      name: L('路径图层', 'Path layer'),
      nodes: nodes.map(node => ({
        ...node,
        x: node.x - bounds.x,
        y: node.y - bounds.y,
        inX: node.inX - bounds.x,
        inY: node.inY - bounds.y,
        outX: node.outX - bounds.x,
        outY: node.outY - bounds.y,
      })),
      closed,
      fill: shapeColor,
      stroke: 'none',
      strokeWidth: 0,
      visible: true,
      opacity: 100,
      blendMode: 'source-over',
      x: bounds.x,
      y: bounds.y,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      groupId: current.layers.find(item => item.id === current.activeLayerId)?.groupId ?? null,
    }
    const layers = [...current.layers]
    const activeIndex = layers.findIndex(item => item.id === current.activeLayerId)
    layers.splice(activeIndex >= 0 ? activeIndex + 1 : layers.length, 0, layer)
    const next: EditorDoc = { ...current, layers, activeLayerId: layer.id }
    setDocument(next)
    pushHistory(next)
    clearPenDraft()
    showToast(L('已创建路径图层', 'Path layer created'))
  }, [L, clearPenDraft, pushHistory, setDocument, shapeColor, showToast])

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current
    if (!canvas) return
    canvas.setPointerCapture(event.pointerId)
    const rect = canvas.getBoundingClientRect()
    const sx = event.clientX - rect.left
    const sy = event.clientY - rect.top
    selectionOpRef.current = event.shiftKey && event.altKey
      ? 'intersect'
      : event.shiftKey
        ? 'add'
        : event.altKey
          ? 'subtract'
          : 'replace'
    const current = editorStore.getDocument()
    if (!current) return
    if (showNavigatorRef.current) {
      const stage = stageRef.current
      const thumb = navigatorThumbRef.current
      if (stage && thumb) {
        const panel = navigatorPanelRect(stage.clientWidth, stage.clientHeight)
        if (sx >= panel.x && sx <= panel.x + panel.width && sy >= panel.y && sy <= panel.y + panel.height) {
          const image = fitInside(panel, thumb.width, thumb.height)
          if (sx >= image.x && sx <= image.x + image.width && sy >= image.y && sy <= image.y + image.height) {
            const zoom = editorStore.getView().zoom
            const docX = ((sx - image.x) / Math.max(1, image.width)) * current.width
            const docY = ((sy - image.y) / Math.max(1, image.height)) * current.height
            autoFitRef.current = false
            setViewState({
              zoom,
              panX: stage.clientWidth / 2 - docX * zoom,
              panY: stage.clientHeight / 2 - docY * zoom,
            })
            return
          }
        }
      }
    }
    if (showRulersRef.current && (sx <= RULER_SIZE || sy <= RULER_SIZE)) {
      const current = editorStore.getDocument()
      if (!current) return
      const axis: 'x' | 'y' = sx <= RULER_SIZE ? 'x' : 'y'
      const guidePoint = screenToDoc(sx, sy)
      setGuideDraftState({ axis, position: axis === 'x' ? guidePoint.x : guidePoint.y })
      dragRef.current = { mode: 'guide', axis }
      return
    }
    if (spaceRef.current || tool === 'hand') {
      const v = editorStore.getView()
      dragRef.current = { mode: 'pan', startX: sx, startY: sy, basePanX: v.panX, basePanY: v.panY }
      return
    }
    if (tool === 'zoom') {
      zoomAt(editorStore.getView().zoom * (event.altKey ? 0.8 : 1.25), sx, sy)
      return
    }
    const point = screenToDoc(sx, sy)
    if (tool === 'eyedropper') {
      sampleColor(point.x, point.y)
      return
    }
    if (tool === 'brush' || tool === 'eraser') {
      const current = editorStore.getDocument()
      if (!current) return
      const active = current.layers.find(layer => layer.id === current.activeLayerId)
      let target: BrushTarget
      if (editMaskId && active?.mask && editMaskId === active.id) {
        target = { canvas: active.mask, offsetX: 0, offsetY: 0, mask: true }
      } else {
        const layer = ensurePaintLayer()
        if (!layer) return
        target = { canvas: layer.canvas, offsetX: layer.x, offsetY: layer.y, mask: false }
      }
      brushDot(target, point.x, point.y)
      draw()
      dragRef.current = { mode: 'brush', target, lastX: point.x, lastY: point.y }
      return
    }
    if (tool === 'blur') {
      const current = editorStore.getDocument()
      if (!current) return
      const layer = current.layers.find(item => item.id === current.activeLayerId)
      if (!layer || layer.kind !== 'paint') {
        showToast(L('模糊工具需要绘画图层', 'Blur needs a paint layer'))
        return
      }
      const snapshot = document.createElement('canvas')
      snapshot.width = layer.canvas.width
      snapshot.height = layer.canvas.height
      snapshot.getContext('2d')?.drawImage(layer.canvas, 0, 0)
      blurDab(layer, snapshot, point.x, point.y)
      draw()
      dragRef.current = { mode: 'blur', layerId: layer.id, snapshot, lastX: point.x, lastY: point.y }
      return
    }
    if (tool === 'heal') {
      const layer = ensurePaintLayer()
      const current = editorStore.getDocument()
      if (!layer || !current) return
      const snapshot = compositeDoc(current)
      healDab(layer, snapshot, point.x, point.y)
      draw()
      dragRef.current = { mode: 'heal', layerId: layer.id, snapshot, lastX: point.x, lastY: point.y }
      return
    }
    if (tool === 'clone') {
      if (event.altKey) {
        setCloneSourceState({ x: point.x, y: point.y })
        cloneAlignedOffsetRef.current = null
        showToast(L('已设置仿制源', 'Clone source set'))
        return
      }
      const source = cloneSourceRef.current
      if (!source) {
        showToast(L('按住 Alt 点击设置仿制源', 'Alt-click to set a clone source'))
        return
      }
      const layer = ensurePaintLayer()
      const current = editorStore.getDocument()
      if (!layer || !current) return
      const snapshot = compositeDoc(current)
      if (cloneAligned && !cloneAlignedOffsetRef.current) {
        cloneAlignedOffsetRef.current = { x: source.x - point.x, y: source.y - point.y }
      }
      const offset = cloneAligned
        ? (cloneAlignedOffsetRef.current ?? { x: source.x - point.x, y: source.y - point.y })
        : { x: source.x - point.x, y: source.y - point.y }
      const stroke: CloneStroke = {
        layerId: layer.id,
        snapshot,
        offsetX: offset.x,
        offsetY: offset.y,
        lastX: point.x,
        lastY: point.y,
      }
      cloneStrokeRef.current = stroke
      dragRef.current = { mode: 'clone', startX: point.x, startY: point.y }
      cloneDab(layer, snapshot, point.x, point.y, stroke.offsetX, stroke.offsetY)
      draw()
      return
    }
    if (tool === 'gradient') {
      setGradientDraftState({ x0: point.x, y0: point.y, x1: point.x, y1: point.y })
      dragRef.current = { mode: 'gradient', startX: point.x, startY: point.y }
      return
    }
    if (tool === 'text') {
      const current = editorStore.getDocument()
      if (!current) return
      setPanel(null)
      setStylePanelOpen(false)
      const active = current.layers.find(layer => layer.id === current.activeLayerId)
      if (active?.kind === 'text') {
        setTextDraft({
          x: active.x,
          y: active.y,
          value: active.text,
          size: active.fontSize,
          color: active.color,
          font: active.fontFamily,
          align: active.align,
          maxWidth: active.maxWidth,
          leading: Math.max(0, active.lineHeight - active.fontSize),
          tracking: active.letterSpacing ?? 0,
          layerId: active.id,
        })
        return
      }
      setTextDraft({
        x: clamp(point.x, 0, current.width),
        y: clamp(point.y, 0, current.height),
        value: '',
        size: 36,
        color: '#ffffff',
        font: TEXT_FONTS[0]?.css ?? 'sans-serif',
        align: 'left',
        maxWidth: 0,
        leading: 11,
        tracking: 0,
      })
      return
    }
    if (tool === 'wand') {
      const current = editorStore.getDocument()
      if (!current) return
      try {
        const canvas = compositeDoc(current)
        const context = canvas.getContext('2d')
        if (!context) return
        const data = context.getImageData(0, 0, canvas.width, canvas.height)
        const mask = magicWandMask(data, Math.floor(point.x), Math.floor(point.y), wandTolerance, wandContiguous)
        const contour = largestContour(traceMaskContours(mask.alpha, mask.width, mask.height))
        if (!contour || contour.length < 3) {
          combineWandSelection(null)
          showToast(L('没有选中像素', 'Nothing selected'))
          return
        }
        const simplified = simplifyPath(contour, 1, true)
        combineWandSelection({
          shape: 'path',
          points: simplified.length >= 3 ? simplified : contour,
          closed: true,
        })
      } catch {
        showToast(L('画布包含无法取样的像素', 'The canvas cannot be sampled'))
      }
      return
    }
    if (tool === 'lasso') {
      selectionBeforeDragRef.current = editorStore.getSelection()
      setSelectionState({ shape: 'path', points: [{ x: point.x, y: point.y }], closed: false })
      dragRef.current = { mode: 'lasso' }
      return
    }
    if (tool === 'pen') {
      const draft = penDraftRef.current
      const first = draft[0]
      if (draft.length >= 2 && first && Math.hypot(point.x - first.x, point.y - first.y) <= 10 / editorStore.getView().zoom) {
        commitPen(true)
        return
      }
      if (draft.length === 0) {
        const current = editorStore.getDocument()
        const active = current?.layers.find(layer => layer.id === current.activeLayerId)
        if (active?.kind === 'path') {
          const index = active.nodes.findIndex(node => (
            Math.hypot(point.x - (active.x + node.x), point.y - (active.y + node.y)) <= 8 / editorStore.getView().zoom
          ))
          if (index >= 0) {
            dragRef.current = { mode: 'path-node', layerId: active.id, index }
            return
          }
        }
      }
      const node: BezierNode = {
        x: point.x,
        y: point.y,
        inX: point.x,
        inY: point.y,
        outX: point.x,
        outY: point.y,
      }
      penDraftRef.current = [...draft, node]
      setPenDraft(penDraftRef.current)
      draw()
      return
    }
    if (tool === 'shape') {
      setShapeDraftState({ x: point.x, y: point.y, width: 0, height: 0, kind: shapeKind, direction: 'down-right' })
      dragRef.current = { mode: 'shape', startX: point.x, startY: point.y }
      return
    }
    if (tool === 'marquee') {
      selectionBeforeDragRef.current = editorStore.getSelection()
      setSelectionState({ x: point.x, y: point.y, width: 0, height: 0, shape: marqueeShape })
      dragRef.current = { mode: 'selection', startX: point.x, startY: point.y }
      return
    }
    if (tool === 'crop') {
      setCropState({ x: point.x, y: point.y, width: 0, height: 0 })
      dragRef.current = { mode: 'crop', startX: point.x, startY: point.y }
      return
    }
    // 只有 move 在画布上拖动图层；写成 ToolId 常量比较，新增工具时仍能落到下面的提示分支。
    if (tool !== CANVAS_MOVE_TOOL) {
      showToast(L('这个工具将在下一阶段接入', 'This tool arrives in the next phase'))
      return
    }
    const currentLayerDoc = editorStore.getDocument()
    if (!currentLayerDoc) return
    const active = currentLayerDoc.layers.find(layer => layer.id === currentLayerDoc.activeLayerId)
    if (!active) return
    if (active.kind !== 'text' && active.kind !== 'adjustment') {
      const rect = layerVisualRect(active)
      const pivot = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      const rotation = active.rotation ?? 0
      const handle = hitTestHandle(point, rect, rotation, 8 / editorStore.getView().zoom)
      if (handle) {
        const size = layerAlignSize(active)
        dragRef.current = {
          mode: 'transform',
          layerId: active.id,
          handle,
          startRect: rect,
          baseWidth: size.width,
          baseHeight: size.height,
          pivot,
          startRotation: rotation,
          startAngle: Math.atan2(point.y - pivot.y, point.x - pivot.x) * 180 / Math.PI,
        }
        return
      }
    }
    dragRef.current = { mode: 'move', layerId: active.id, startX: point.x, startY: point.y, layerX: active.x, layerY: active.y }
    return
  }, [
    L, blurDab, brushDot, cloneAligned, cloneDab, combineWandSelection, commitPen, draw, editMaskId,
    ensurePaintLayer, healDab, marqueeShape, sampleColor, screenToDoc, setCloneSourceState, setCropState,
    setGradientDraftState, setGuideDraftState, setSelectionState, setShapeDraftState, shapeKind, showToast,
    tool, wandContiguous, wandTolerance, zoomAt,
  ])

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current
    const canvas = canvasRef.current
    if (!drag || !canvas) return
    const rect = canvas.getBoundingClientRect()
    const sx = event.clientX - rect.left
    const sy = event.clientY - rect.top
    if (drag.mode === 'pan') {
      setViewState({
        zoom: editorStore.getView().zoom,
        panX: drag.basePanX + (sx - drag.startX),
        panY: drag.basePanY + (sy - drag.startY),
      })
      return
    }
    const point = screenToDoc(sx, sy)
    if (drag.mode === 'guide') {
      const current = editorStore.getDocument()
      if (!current) return
      const position = clamp(
        drag.axis === 'x' ? point.x : point.y,
        0,
        drag.axis === 'x' ? current.width : current.height,
      )
      setGuideDraftState({ axis: drag.axis, position })
      return
    }
    if (drag.mode === 'selection') {
      const current = editorStore.getDocument()
      if (!current) return
      const rect = cropFromDrag(drag.startX, drag.startY, point.x, point.y, null, current.width, current.height)
      setSelectionState({ ...rect, shape: marqueeShape })
      return
    }
    if (drag.mode === 'lasso') {
      const current = editorStore.getSelection()
      if (!current || !('points' in current)) return
      const last = current.points[current.points.length - 1]
      if (last && Math.hypot(point.x - last.x, point.y - last.y) * editorStore.getView().zoom < 2) return
      setSelectionState({ ...current, points: [...current.points, { x: point.x, y: point.y }] })
      return
    }
    if (drag.mode === 'shape') {
      const current = editorStore.getDocument()
      if (!current) return
      const rect = cropFromDrag(drag.startX, drag.startY, point.x, point.y, null, current.width, current.height)
      const direction: LineDirection = point.x >= drag.startX
        ? (point.y >= drag.startY ? 'down-right' : 'up-right')
        : (point.y >= drag.startY ? 'down-left' : 'up-left')
      setShapeDraftState({ ...rect, kind: shapeKind, direction })
      return
    }
    if (drag.mode === 'clone') {
      const stroke = cloneStrokeRef.current
      const current = editorStore.getDocument()
      const layer = current?.layers.find(item => item.id === stroke?.layerId)
      if (!stroke || !layer || layer.kind !== 'paint') return
      cloneSegment(layer, stroke, point.x, point.y)
      draw()
      return
    }
    if (drag.mode === 'gradient') {
      setGradientDraftState({ x0: drag.startX, y0: drag.startY, x1: point.x, y1: point.y })
      return
    }
    if (drag.mode === 'crop') {
      const current = editorStore.getDocument()
      if (!current) return
      const ratio = CROP_ASPECTS.find(item => item.id === cropAspect)?.ratio ?? null
      setCropState(cropFromDrag(drag.startX, drag.startY, point.x, point.y, ratio, current.width, current.height))
      return
    }
    if (drag.mode === 'path-node') {
      const current = editorStore.getDocument()
      const layer = current?.layers.find(item => item.id === drag.layerId)
      if (!current || !layer || layer.kind !== 'path') return
      const local = { x: point.x - layer.x, y: point.y - layer.y }
      patchLayer(layer.id, item => item.kind === 'path'
        ? { ...item, nodes: moveNode(item.nodes, drag.index, local) }
        : item)
      draw()
      return
    }
    if (drag.mode === 'move') {
      const dx = point.x - drag.startX
      const dy = point.y - drag.startY
      patchLayer(drag.layerId, layer => ({ ...layer, x: drag.layerX + dx, y: drag.layerY + dy }))
      return
    }
    if (drag.mode === 'transform') {
      const current = editorStore.getDocument()
      const layer = current?.layers.find(item => item.id === drag.layerId)
      if (!current || !layer || layer.kind === 'text' || layer.kind === 'adjustment') return
      if (drag.handle === 'rotate') {
        const angle = Math.atan2(point.y - drag.pivot.y, point.x - drag.pivot.x) * 180 / Math.PI
        let delta = angle - drag.startAngle
        while (delta > 180) delta -= 360
        while (delta < -180) delta += 360
        const rotation = ((drag.startRotation + delta + 180) % 360 + 360) % 360 - 180
        patchLayer(drag.layerId, item => ({ ...item, rotation }))
        draw()
        return
      }
      const local = rotatePoint(point, drag.pivot, -(layer.rotation ?? 0))
      const next = resizeRect(drag.startRect, drag.handle, local, {
        keepAspect: event.shiftKey,
        fromCenter: event.altKey,
      })
      const centerX = next.x + next.width / 2
      const centerY = next.y + next.height / 2
      const scaleX = clamp(next.width / Math.max(1, drag.baseWidth), 0.05, 20)
      const scaleY = clamp(next.height / Math.max(1, drag.baseHeight), 0.05, 20)
      patchLayer(drag.layerId, item => ({
        ...item,
        x: centerX - drag.baseWidth / 2,
        y: centerY - drag.baseHeight / 2,
        scaleX,
        scaleY,
      }))
      draw()
      return
    }
    if (drag.mode === 'blur') {
      const current = editorStore.getDocument()
      const layer = current?.layers.find(item => item.id === drag.layerId)
      if (!layer || layer.kind !== 'paint') return
      blurSegment(layer, drag.snapshot, drag.lastX, drag.lastY, point.x, point.y)
      dragRef.current = { ...drag, lastX: point.x, lastY: point.y }
      draw()
      return
    }
    if (drag.mode === 'heal') {
      const current = editorStore.getDocument()
      const layer = current?.layers.find(item => item.id === drag.layerId)
      if (!layer || layer.kind !== 'paint') return
      healSegment(layer, drag.snapshot, drag.lastX, drag.lastY, point.x, point.y)
      dragRef.current = { ...drag, lastX: point.x, lastY: point.y }
      draw()
      return
    }
    const factor = 1 - (brush.smoothing / 100) * 0.9
    const nextX = brush.smoothing > 0 ? drag.lastX + (point.x - drag.lastX) * factor : point.x
    const nextY = brush.smoothing > 0 ? drag.lastY + (point.y - drag.lastY) * factor : point.y
    brushSegment(drag.target, drag.lastX, drag.lastY, nextX, nextY)
    dragRef.current = { ...drag, lastX: nextX, lastY: nextY }
    draw()
  }, [
    blurSegment, brush.smoothing, brushSegment, cloneSegment, cropAspect, draw, healSegment, marqueeShape,
    patchLayer, screenToDoc, setCropState, setGradientDraftState, setGuideDraftState, setSelectionState,
    setShapeDraftState, setViewState, shapeKind,
  ])

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current
    if (canvas?.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
    const drag = dragRef.current
    dragRef.current = null
    if (!drag) return
    if (drag.mode === 'move') {
      autoFitRef.current = false
      const current = editorStore.getDocument()
      if (current) pushHistory(current)
    }
    if (drag.mode === 'transform') {
      autoFitRef.current = false
      const current = editorStore.getDocument()
      if (current) pushHistory(current)
    }
    if (drag.mode === 'path-node') {
      const current = editorStore.getDocument()
      if (current) pushHistory(current)
    }
    if (drag.mode === 'brush' || drag.mode === 'blur' || drag.mode === 'heal') {
      setPaintRevision(value => value + 1)
      const current = editorStore.getDocument()
      if (current) pushHistory(current)
    }
    if (drag.mode === 'crop') {
      const rect = cropRef.current
      if (!rect || rect.width < 2 || rect.height < 2) setCropState(null)
    }
    if (drag.mode === 'guide') {
      const draft = guideDraftRef.current
      if (draft) setGuides(previous => [...previous, draft])
      setGuideDraftState(null)
    }
    if (drag.mode === 'selection') {
      const rect = editorStore.getSelection()
      if (rect && !('points' in rect) && rect.width >= 2 && rect.height >= 2) commitDragSelection(rect)
      else commitDragSelection(null)
    }
    if (drag.mode === 'lasso') {
      const current = editorStore.getSelection()
      if (!current || !('points' in current) || current.points.length < 3) {
        commitDragSelection(null)
      } else {
        const simplified = simplifyPath(current.points, 1.5, true)
        commitDragSelection({
          ...current,
          points: simplified.length >= 3 ? simplified : current.points,
          closed: true,
        })
      }
    }
    if (drag.mode === 'shape') {
      const draft = shapeDraftRef.current
      const current = editorStore.getDocument()
      const valid = draft && (draft.kind === 'line'
        ? Math.max(draft.width, draft.height) >= 2
        : draft.width >= 2 && draft.height >= 2)
      if (current && draft && valid) {
        const shape: ShapeLayer = {
          id: uid(),
          kind: 'shape',
          name: L('形状', 'Shape'),
          shape: draft.kind,
          width: draft.width,
          height: draft.height,
          fill: draft.kind === 'line' ? 'none' : shapeColor,
          stroke: '#ffffff',
          strokeWidth: draft.kind === 'line' ? 2 : 0,
          cornerRadius: 0,
          lineDirection: draft.direction,
          visible: true,
          opacity: 100,
          blendMode: 'source-over',
          x: draft.x,
          y: draft.y,
          adjustments: { ...DEFAULT_ADJUSTMENTS },
        }
        const activeIndex = current.layers.findIndex(item => item.id === current.activeLayerId)
        const layers = [...current.layers]
        layers.splice(activeIndex >= 0 ? activeIndex + 1 : layers.length, 0, shape)
        const next: EditorDoc = { ...current, layers, activeLayerId: shape.id }
        setDocument(next)
        pushHistory(next)
      }
      setShapeDraftState(null)
    }
    if (drag.mode === 'gradient') {
      const draft = gradientDraftRef.current
      if (draft && Math.hypot(draft.x1 - draft.x0, draft.y1 - draft.y0) >= 2) {
        const layer = ensurePaintLayer()
        if (layer) {
          drawGradient(layer, draft)
          setPaintRevision(value => value + 1)
          const current = editorStore.getDocument()
          if (current) pushHistory(current)
          draw()
        }
      }
      setGradientDraftState(null)
    }
    if (drag.mode === 'clone') {
      cloneStrokeRef.current = null
      setPaintRevision(value => value + 1)
      const current = editorStore.getDocument()
      if (current) pushHistory(current)
    }
  }, [
    L, commitDragSelection, draw, drawGradient, ensurePaintLayer, pushHistory, setCropState, setDocument,
    setGradientDraftState, setGuideDraftState, setSelectionState, setShapeDraftState, shapeColor,
  ])

  const onCanvasDoubleClick = useCallback((event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (tool !== 'pen' || penDraftRef.current.length > 0) return
    const canvas = canvasRef.current
    const current = editorStore.getDocument()
    const active = current?.layers.find(layer => layer.id === current.activeLayerId)
    if (!canvas || !current || active?.kind !== 'path') return
    const rect = canvas.getBoundingClientRect()
    const point = screenToDoc(event.clientX - rect.left, event.clientY - rect.top)
    const index = active.nodes.findIndex(node => (
      Math.hypot(point.x - (active.x + node.x), point.y - (active.y + node.y)) <= 8 / editorStore.getView().zoom
    ))
    if (index < 0 || active.nodes.length <= 2) return
    patchLayer(active.id, item => item.kind === 'path'
      ? { ...item, nodes: item.nodes.filter((_, at) => at !== index) }
      : item)
    const updated = editorStore.getDocument()
    if (updated) pushHistory(updated)
    draw()
  }, [draw, patchLayer, pushHistory, screenToDoc, tool])

  const onWheel = useCallback((event: ReactWheelEvent<HTMLCanvasElement>) => {
    if (!editorStore.getDocument()) return
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const sx = event.clientX - rect.left
    const sy = event.clientY - rect.top
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      const factor = Math.exp(-event.deltaY * 0.0015)
      zoomAt(editorStore.getView().zoom * factor, sx, sy)
      return
    }
    autoFitRef.current = false
    setViewState({
      zoom: editorStore.getView().zoom,
      panX: editorStore.getView().panX - event.deltaX,
      panY: editorStore.getView().panY - event.deltaY,
    })
  }, [setViewState, zoomAt])

  const openFile = useCallback(() => fileRef.current?.click(), [])

  const openProjectDialog = useCallback(() => projectFileRef.current?.click(), [])

  const saveProject = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current) {
      showToast(L('先打开一张图片', 'Open an image first'))
      return
    }
    try {
      const file = serializeProject(current)
      const blob = new Blob([JSON.stringify(file)], { type: 'application/json' })
      downloadBlob(blob, `${current.name || 'project'}.pcomp.json`)
      showToast(L('项目已保存', 'Project saved'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }, [L, showToast])

  const openProjectFile = useCallback(async (file: File) => {
    try {
      const text = await file.text()
      const parsed: unknown = JSON.parse(text)
      if (!isProjectFile(parsed)) {
        showToast(L('不是有效的项目文件', 'Not a valid project file'))
        return
      }
      const next = await deserializeProject(parsed)
      openDocumentInTab(next)
      showToast(L('项目已打开', 'Project opened'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }, [L, openDocumentInTab, showToast])

  const exportPdf = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current) {
      showToast(L('先打开一张图片', 'Open an image first'))
      return
    }
    const canvas = compositeDoc(current, '#ffffff')
    /** `toBlob` 的回调必须是同步函数，编码完成后再交给这里写 PDF。 */
    const writePdf = async (blob: Blob): Promise<void> => {
      try {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        const pdf = buildPdfFromJpeg(bytes, current.width, current.height)
        const pdfBuffer = new Uint8Array(pdf).buffer
        downloadBlob(new Blob([pdfBuffer], { type: 'application/pdf' }), `${current.name || L('未命名', 'untitled')}.pdf`)
        showToast(L('PDF 已导出', 'PDF exported'))
      } catch (error) {
        showToast(error instanceof Error ? error.message : String(error))
      }
    }
    canvas.toBlob((blob) => { if (blob) void writePdf(blob) }, 'image/jpeg', 0.92)
  }, [L, showToast])

  const exportPsdFile = useCallback((psb = false) => {
    const current = editorStore.getDocument()
    if (!current) {
      showToast(L('先打开一张图片', 'Open an image first'))
      return
    }
    try {
      const bytes = serializePsd(current, { psb })
      const buffer = new Uint8Array(bytes).buffer
      const base = current.name || L('未命名', 'untitled')
      downloadBlob(
        new Blob([buffer], { type: 'image/vnd.adobe.photoshop' }),
        `${base}.${psb ? 'psb' : 'psd'}`,
      )
      showToast(psb ? L('PSB 已导出', 'PSB exported') : L('PSD 已导出', 'PSD exported'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }, [L, showToast])

  const exportTiff = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current) {
      showToast(L('先打开一张图片', 'Open an image first'))
      return
    }
    const canvas = compositeDoc(current)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    try {
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const bytes = encodeTiff(image, canvas.width, canvas.height, { dpi: 300 })
      const buffer = new Uint8Array(bytes).buffer
      downloadBlob(
        new Blob([buffer], { type: 'image/tiff' }),
        `${current.name || L('未命名', 'untitled')}.tiff`,
      )
      showToast(L('TIFF 已导出', 'TIFF exported'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }, [L, showToast])

  /** Final pixels the current export will produce, honouring the preset. */
  const exportTargetOf = useCallback((current: EditorDoc, format: AssetExportFormat): ExportTarget | null => (
    resolveExportTarget(exportPreset, current, format)
  ), [exportPreset])

  const exportImage = useCallback(async (type: RasterFormat) => {
    const current = editorStore.getDocument()
    if (!current) {
      showToast(L('先打开一张图片', 'Open an image first'))
      return
    }
    const size = exportTargetOf(current, type)
    const composite = compositeDoc(current, type === 'jpeg' ? '#ffffff' : undefined)
    const canvas = size?.scaled ? scaledCanvas(composite, size.width, size.height) : composite
    const base = current.name || L('未命名', 'untitled')
    try {
      const result = await encodeRaster(canvas, type, 0.92)
      if (!result) {
        showToast(L('当前浏览器无法导出该格式', 'This format is not supported by the browser'))
        return
      }
      downloadBlob(result.blob, `${base}.${rasterExtension(result.format)}`)
      showToast(result.fallback
        ? `${L('已导出为', 'Exported as')} ${result.format.toUpperCase()}`
        : L('已导出', 'Exported'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }, [L, exportTargetOf, showToast])

  /**
   * Encode the current document in one export format. Raster formats reuse
   * {@link encodeRaster}'s browser-capability fallback; TIFF, PDF and PSD reuse
   * the same encoders as the File menu so saved assets match a local export.
   */
  const buildAssetBlob = useCallback(async (
    format: AssetExportFormat,
  ): Promise<{ blob: Blob; name: string } | null> => {
    const current = editorStore.getDocument()
    if (!current) {
      showToast(L('先打开一张图片', 'Open an image first'))
      return null
    }
    const base = current.name || L('未命名', 'untitled')
    if (format === 'png' || format === 'jpeg' || format === 'webp' || format === 'avif') {
      const size = exportTargetOf(current, format)
      const composite = compositeDoc(current, format === 'jpeg' ? '#ffffff' : undefined)
      const canvas = size && size.scaled ? scaledCanvas(composite, size.width, size.height) : composite
      const result = await encodeRaster(canvas, format, 0.92)
      if (!result) {
        showToast(L('当前浏览器无法导出该格式', 'This format is not supported by the browser'))
        return null
      }
      return { blob: result.blob, name: `${base}.${rasterExtension(result.format)}` }
    }
    if (format === 'tiff') {
      const canvas = compositeDoc(current)
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error(L('画布合成失败', 'Canvas export failed'))
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const bytes = encodeTiff(image, canvas.width, canvas.height, { dpi: 300 })
      return { blob: new Blob([new Uint8Array(bytes).buffer], { type: 'image/tiff' }), name: `${base}.tiff` }
    }
    if (format === 'pdf') {
      const canvas = compositeDoc(current, '#ffffff')
      const jpeg = await new Promise<Blob | null>(
        (resolve) =>{  canvas.toBlob(resolve, 'image/jpeg', 0.92) },
      )
      if (!jpeg) throw new Error(L('PDF 合成失败', 'PDF export failed'))
      const pdf = buildPdfFromJpeg(new Uint8Array(await jpeg.arrayBuffer()), current.width, current.height)
      return { blob: new Blob([new Uint8Array(pdf).buffer], { type: 'application/pdf' }), name: `${base}.pdf` }
    }
    const bytes = serializePsd(current, { psb: false })
    return {
      blob: new Blob([new Uint8Array(bytes).buffer], { type: 'image/vnd.adobe.photoshop' }),
      name: `${base}.psd`,
    }
  }, [L, exportTargetOf, showToast])

  /** Export the document and store it in the chosen project's asset library. */
  const saveToProjectAssets = useCallback(async () => {
    const current = editorStore.getDocument()
    if (!current) {
      showToast(L('先打开一张图片', 'Open an image first'))
      return
    }
    if (!assetProjectId) {
      showToast(L('请选择目标项目', 'Choose a target project'))
      return
    }
    if (assetBusy) return
    setAssetBusy(true)
    setAssetStatus(L('正在导出…', 'Exporting…'))
    try {
      const built = await buildAssetBlob(assetFormat)
      if (!built) {
        setAssetStatus('')
        return
      }
      setAssetStatus(L('正在保存到项目资产…', 'Saving to project assets…'))
      const saved = await saveProjectAsset(built.blob, built.name, assetProjectId)
      const project = projectOptions.find(option => option.id === assetProjectId)
      setAssetStatus(`${L('已保存', 'Saved')} ${saved.name} → ${project?.title || assetProjectId} · ${saved.relative} · ${L('可在画布资产库使用', 'available in the canvas asset library')}`)
      showToast(L('已保存到项目资产', 'Saved to project assets'))
      setAssetReloadTick(tick => tick + 1)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      setAssetStatus(`${L('保存失败', 'Save failed')}：${reason}`)
      showToast(reason)
    } finally {
      setAssetBusy(false)
    }
  }, [L, assetBusy, assetFormat, assetProjectId, buildAssetBlob, projectOptions, showToast])

  /** Add one stored project image to the canvas as a new layer. */
  const importProjectImage = useCallback(async (requested?: string) => {
    const relative = (requested ?? assetImagePick) || assetImages[0]?.relative || ''
    if (!assetProjectId || !relative) return
    const picked = assetImages.find(row => row.relative === relative)
    try {
      const src = assetMediaUrl(assetProjectId, relative)
      const image = await loadImageElement(src)
      const width = image.naturalWidth || image.width
      const height = image.naturalHeight || image.height
      if (!width || !height) throw new Error(L('这张图片无法解码', 'This image could not be decoded'))
      const layer: ImageLayer = {
        id: uid(), kind: 'image', name: picked?.name || relative, image, src, width, height,
        visible: true, opacity: 100, blendMode: 'source-over', x: 0, y: 0,
        adjustments: { ...DEFAULT_ADJUSTMENTS },
      }
      const current = editorStore.getDocument()
      if (!current) {
        openDocumentInTab({
          name: (picked?.name || relative).replace(/\.[^.]+$/, '') || L('未命名', 'Untitled'),
          width, height, layers: [layer], groups: [], activeLayerId: layer.id,
        })
      } else {
        const next: EditorDoc = { ...current, layers: [...current.layers, layer], activeLayerId: layer.id }
        setDocument(next)
        pushHistory(next)
      }
      showToast(L('已导入项目图片', 'Project image imported'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }, [
    L, assetImagePick, assetImages, assetProjectId, openDocumentInTab, pushHistory, setDocument, showToast,
  ])

  // 画布入口指定的图片出现在项目资产里时自动导入一次；找不到就不导入，避免导入错图。
  useEffect(() => {
    const entry = editorEntryRef.current
    if (!entry || entry.projectId !== assetProjectId) return
    const relative = entryImportRelative(entry, assetImages)
    if (!relative) return
    editorEntryRef.current = null
    setAssetImagePick(relative)
    void importProjectImage(relative)
  }, [assetImages, assetProjectId, importProjectImage])

  const updateAdjustments = useCallback((partial: Partial<Adjustments>) => {
    const current = editorStore.getDocument()
    if (!current?.activeLayerId) return
    patchLayer(current.activeLayerId, layer => ({ ...layer, adjustments: { ...layer.adjustments, ...partial } }))
  }, [patchLayer])

  const clearLut = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current?.activeLayerId) return
    patchLayer(current.activeLayerId, (layer) => {
      const { lut: _lut, ...rest } = layer.adjustments
      return { ...layer, adjustments: rest }
    })
  }, [patchLayer])

  const applyLutFile = useCallback(async (file: File) => {
    const current = editorStore.getDocument()
    if (!current?.activeLayerId) {
      showToast(L('先选择一个图层', 'Select a layer first'))
      return
    }
    try {
      const cube = parseCubeLut(await file.text())
      updateAdjustments({
        lut: {
          size: cube.size,
          domainMin: cube.domainMin,
          domainMax: cube.domainMax,
          data: Array.from(cube.data),
          strength: 1,
        },
      })
      showToast(L('3D LUT 已加载', '3D LUT loaded'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }, [L, showToast, updateAdjustments])

  const readActiveLayerPixels = useCallback((): ImageData | null => {
    const current = editorStore.getDocument()
    const layer = current?.layers.find(item => item.id === current.activeLayerId)
    if (!current || !layer) return null
    const canvas = document.createElement('canvas')
    canvas.width = current.width
    canvas.height = current.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    drawLayerContent(ctx, layer)
    try {
      return ctx.getImageData(0, 0, canvas.width, canvas.height)
    } catch {
      return null
    }
  }, [])

  const extractDocumentPalette = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current) return
    const canvas = compositeDoc(current)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    try {
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
      setPalette(extractPalette(image.data, canvas.width, canvas.height, 8))
    } catch {
      showToast(L('画布包含无法取样的像素', 'The canvas cannot be sampled'))
    }
  }, [L, showToast])

  const contentAwareFill = useCallback(() => {
    const current = editorStore.getDocument()
    const layer = current?.layers.find(item => item.id === current.activeLayerId)
    const selected = editorStore.getSelection()
    if (!current || !layer) {
      showToast(L('先选择一个图层', 'Select a layer first'))
      return
    }
    if (layer.kind === 'adjustment') {
      showToast(L('调整图层不支持内容感知填充', 'Content-aware fill needs a pixel layer'))
      return
    }
    if (!selected) {
      showToast(L('先建立选区', 'Create a selection first'))
      return
    }
    const source = readActiveLayerPixels()
    if (!source) {
      showToast(L('无法读取图层像素', 'The layer pixels cannot be read'))
      return
    }
    const raster = refineMask(rasterizeSelection(selected, current.width, current.height), {
      feather: maskFeather,
      shift: selectionShift,
      contrast: selectionContrast,
      density: selectionDensity,
    })
    const hole = new Uint8Array(raster.alpha.length)
    let count = 0
    for (let index = 0; index < raster.alpha.length; index += 1) {
      if ((raster.alpha[index] ?? 0) >= 128) {
        hole[index] = 1
        count += 1
      }
    }
    if (count === 0) {
      showToast(L('选区没有可填充的像素', 'The selection has no pixels to fill'))
      return
    }
    try {
      const healed = inpaintMask(source.data, current.width, current.height, hole, {
        iterations: Math.min(96, Math.max(24, Math.round(Math.max(current.width, current.height) / 48))),
      })
      const canvas = document.createElement('canvas')
      canvas.width = current.width
      canvas.height = current.height
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      const image = ctx.createImageData(current.width, current.height)
      image.data.set(healed)
      ctx.putImageData(image, 0, 0)
      const fill: PaintLayer = {
        id: uid(),
        kind: 'paint',
        name: `${layer.name} ${L('内容感知填充', 'Content-aware fill')}`,
        canvas,
        width: current.width,
        height: current.height,
        visible: true,
        opacity: 100,
        blendMode: 'source-over',
        x: 0,
        y: 0,
        adjustments: { ...DEFAULT_ADJUSTMENTS },
        groupId: layer.groupId ?? null,
        mask: maskCanvasFromRaster(raster),
      }
      const layers = [...current.layers]
      const index = layers.findIndex(item => item.id === layer.id)
      layers.splice(index >= 0 ? index + 1 : layers.length, 0, fill)
      const next: EditorDoc = { ...current, layers, activeLayerId: fill.id }
      setDocument(next)
      pushHistory(next)
      showToast(L('已应用内容感知填充', 'Content-aware fill applied'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }, [L, maskFeather, pushHistory, readActiveLayerPixels, selectionContrast, selectionDensity, selectionShift, setDocument, showToast])

  const autoLevels = useCallback(() => {
    const data = readActiveLayerPixels()
    if (!data) {
      showToast(L('无法读取图层像素', 'The layer pixels cannot be read'))
      return
    }
    const levels = suggestAutoLevels(data.data, data.width, data.height, 0.5)
    updateAdjustments({ levels })
    showToast(L('已应用自动色阶', 'Auto levels applied'))
  }, [L, readActiveLayerPixels, showToast, updateAdjustments])

  const autoWhiteBalance = useCallback(() => {
    const data = readActiveLayerPixels()
    const current = editorStore.getDocument()
    const layer = current?.layers.find(item => item.id === current.activeLayerId)
    if (!data || !layer) {
      showToast(L('无法读取图层像素', 'The layer pixels cannot be read'))
      return
    }
    const gains = suggestAutoWhiteBalance(data.data, data.width, data.height)
    const curveFor = (gain: number) => {
      const y = clamp(Math.round(255 * gain), 0, 255)
      return Math.abs(y - 255) <= 1 ? [] : [{ x: 0, y: 0 }, { x: 255, y }]
    }
    const curves = toneSection(layer.adjustments, 'curves')
    updateAdjustments({
      curves: {
        ...curves,
        r: curveFor(gains.r),
        g: curveFor(gains.g),
        b: curveFor(gains.b),
      },
    })
    showToast(L('已应用自动白平衡', 'Auto white balance applied'))
  }, [L, readActiveLayerPixels, showToast, updateAdjustments])

  const updateStyle = useCallback((partial: Partial<LayerStyle>) => {
    const current = editorStore.getDocument()
    const id = current?.activeLayerId
    if (!id) return
    const layer = current.layers.find(item => item.id === id)
    if (!layer) return
    const style: LayerStyle = { ...DEFAULT_LAYER_STYLE, ...(layer.style ?? {}), ...partial }
    patchLayer(id, item => ({ ...item, style }))
  }, [patchLayer])

  const openPanel = useCallback((kind: PanelKind) => {
    setTextDraft(null)
    setStylePanelOpen(false)
    const layer = editorStore.getDocument()?.layers.find(item => item.id === editorStore.getDocument()?.activeLayerId)
    if (!layer) {
      showToast(L('先选择一个图层', 'Select a layer first'))
      return
    }
    panelSnapshotRef.current = { ...layer.adjustments }
    setPanel(kind)
  }, [L, showToast])

  const cancelPanel = useCallback(() => {
    const current = editorStore.getDocument()
    if (panelSnapshotRef.current && current?.activeLayerId) {
      const snapshot = panelSnapshotRef.current
      patchLayer(current.activeLayerId, layer => ({ ...layer, adjustments: { ...snapshot } }))
    }
    setPanel(null)
  }, [patchLayer])

  const resetAdjustments = useCallback(() => {
    updateAdjustments({ ...DEFAULT_ADJUSTMENTS })
  }, [updateAdjustments])

  const addPaintLayer = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current) return
    ensurePaintLayer()
  }, [ensurePaintLayer])

  const addImageLayer = useCallback(() => openFile(), [openFile])

  const addAdjustmentLayer = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current) return
    const active = current.layers.find(layer => layer.id === current.activeLayerId)
    const layer: Layer = {
      id: uid(),
      kind: 'adjustment',
      name: L('调整图层', 'Adjustment layer'),
      visible: true,
      opacity: 100,
      blendMode: 'source-over',
      x: 0,
      y: 0,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      groupId: active?.groupId ?? null,
    }
    const layers = [...current.layers]
    const index = layers.findIndex(item => item.id === current.activeLayerId)
    layers.splice(index >= 0 ? index + 1 : layers.length, 0, layer)
    const next: EditorDoc = { ...current, layers, activeLayerId: layer.id }
    setDocument(next)
    pushHistory(next)
    showToast(L('已添加调整图层', 'Adjustment layer added'))
  }, [L, pushHistory, setDocument, showToast])

  const duplicateLayer = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current?.activeLayerId) return
    const index = current.layers.findIndex(layer => layer.id === current.activeLayerId)
    const source = current.layers[index]
    if (!source) return
    const name = `${source.name} ${L('副本', 'copy')}`
    const copy = cloneLayer(source)
    copy.id = uid()
    copy.name = name
    const layers = [...current.layers]
    layers.splice(index + 1, 0, copy)
    const next = { ...current, layers, activeLayerId: copy.id }
    setDocument(next)
    pushHistory(next)
  }, [L, pushHistory, setDocument])

  const copyLayer = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current?.activeLayerId) return
    const layer = current.layers.find(item => item.id === current.activeLayerId)
    if (!layer) return
    clipboardLayerRef.current = cloneLayer(layer)
    showToast(L('已复制图层', 'Layer copied'))
  }, [L, showToast])

  const pasteLayer = useCallback(() => {
    const current = editorStore.getDocument()
    const source = clipboardLayerRef.current
    if (!current || !source) return
    const copy = cloneLayer(source)
    copy.id = uid()
    copy.name = `${source.name} ${L('粘贴', 'pasted')}`
    const activeIndex = current.layers.findIndex(layer => layer.id === current.activeLayerId)
    const layers = [...current.layers]
    layers.splice(activeIndex >= 0 ? activeIndex + 1 : layers.length, 0, copy)
    const next: EditorDoc = { ...current, layers, activeLayerId: copy.id }
    setDocument(next)
    pushHistory(next)
    showToast(L('已粘贴图层', 'Layer pasted'))
  }, [L, pushHistory, setDocument, showToast])

  const addMask = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current?.activeLayerId) return
    const layer = current.layers.find(item => item.id === current.activeLayerId)
    if (!layer) return
    if (layer.mask) {
      setEditMaskId(layer.id)
      return
    }
    const mask = document.createElement('canvas')
    mask.width = current.width
    mask.height = current.height
    const ctx = mask.getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, mask.width, mask.height)
    }
    const layers = current.layers.map(item => (
      item.id === layer.id ? { ...item, mask } : item
    ))
    const next: EditorDoc = { ...current, layers }
    setDocument(next)
    pushHistory(next)
    setEditMaskId(layer.id)
  }, [pushHistory, setDocument])

  const selectionToMask = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current) {
      showToast(L('先打开一张图片', 'Open an image first'))
      return
    }
    const selected = editorStore.getSelection()
    if (!selected) {
      showToast(L('先建立选区', 'Create a selection first'))
      return
    }
    const layer = current.layers.find(item => item.id === current.activeLayerId)
    if (!layer) {
      showToast(L('先选择一个图层', 'Select a layer first'))
      return
    }
    let raster = rasterizeSelection(selected, current.width, current.height)
    if (maskFeather > 0 || selectionShift !== 0 || selectionContrast !== 0 || selectionDensity !== 100) {
      raster = refineMask(raster, {
        feather: maskFeather,
        shift: selectionShift,
        contrast: selectionContrast,
        density: selectionDensity,
      })
    }
    const mask = document.createElement('canvas')
    mask.width = current.width
    mask.height = current.height
    const ctx = mask.getContext('2d')
    if (!ctx) return
    const image = ctx.createImageData(current.width, current.height)
    for (let index = 0; index < raster.alpha.length; index += 1) {
      const offset = index * 4
      image.data[offset] = 255
      image.data[offset + 1] = 255
      image.data[offset + 2] = 255
      image.data[offset + 3] = raster.alpha[index] ?? 0
    }
    ctx.putImageData(image, 0, 0)
    const layers = current.layers.map(item => item.id === layer.id ? { ...item, mask } : item)
    const next: EditorDoc = { ...current, layers }
    setDocument(next)
    pushHistory(next)
    setEditMaskId(layer.id)
    showToast(L('已把选区转为图层蒙版，可直接调色或绘画', 'Selection converted to a layer mask'))
  }, [L, maskFeather, pushHistory, setDocument, showToast])

  const removeMask = useCallback(() => {    const current = editorStore.getDocument()
    if (!current?.activeLayerId) return
    const layers = current.layers.map((layer) => {
      if (layer.id !== current.activeLayerId) return layer
      const rest = { ...layer }
      delete rest.mask
      return rest
    })
    const next: EditorDoc = { ...current, layers }
    setDocument(next)
    pushHistory(next)
    if (editMaskId === current.activeLayerId) setEditMaskId(null)
  }, [editMaskId, pushHistory, setDocument])

  const toggleMaskEdit = useCallback((id: string) => {
    patchDoc(current => ({ ...current, activeLayerId: id }))
    setEditMaskId(current => (current === id ? null : id))
  }, [patchDoc])

  const mergeDown = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current?.activeLayerId) return
    const index = current.layers.findIndex(layer => layer.id === current.activeLayerId)
    if (index <= 0) {
      showToast(L('下方没有可合并的图层', 'No layer below to merge'))
      return
    }
    const canvas = compositeDoc({ ...current, layers: current.layers.slice(index - 1, index + 1) })
    const merged: PaintLayer = {
      id: uid(), kind: 'paint', name: L('合并图层', 'Merged layer'), canvas,
      width: current.width, height: current.height,
      visible: true, opacity: 100, blendMode: 'source-over', x: 0, y: 0,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      groupId: current.layers[index - 1]?.groupId ?? null,
    }
    const layers = [...current.layers]
    layers.splice(index - 1, 2, merged)
    const next: EditorDoc = { ...current, layers, activeLayerId: merged.id }
    setDocument(next)
    pushHistory(next)
  }, [L, pushHistory, setDocument, showToast])

  const mergeVisible = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current) return
    const visible = current.layers.filter(layer => layer.visible)
    if (visible.length < 2) {
      showToast(L('至少需要两个可见图层', 'Need at least two visible layers'))
      return
    }
    const canvas = compositeDoc({ ...current, layers: visible })
    const merged: PaintLayer = {
      id: uid(), kind: 'paint', name: L('合并图层', 'Merged layer'), canvas,
      width: current.width, height: current.height,
      visible: true, opacity: 100, blendMode: 'source-over', x: 0, y: 0,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      groupId: null,
    }
    const next: EditorDoc = { ...current, layers: [merged], activeLayerId: merged.id }
    setDocument(next)
    pushHistory(next)
  }, [L, pushHistory, setDocument, showToast])

  const deleteLayer = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current?.activeLayerId) return
    const ids = new Set(selectedLayerIds.length > 0 ? selectedLayerIds : [current.activeLayerId])
    const index = current.layers.findIndex(layer => layer.id === current.activeLayerId)
    if (index < 0) return
    const layers = current.layers.filter(layer => !ids.has(layer.id))
    const next = { ...current, layers, activeLayerId: layers[Math.min(index, layers.length - 1)]?.id ?? layers[0]?.id ?? null }
    setDocument(next)
    pushHistory(next)
    if (editMaskId && ids.has(editMaskId)) setEditMaskId(null)
  }, [editMaskId, pushHistory, selectedLayerIds, setDocument])

  const moveLayer = useCallback((direction: -1 | 1) => {
    const current = editorStore.getDocument()
    if (!current?.activeLayerId) return
    const index = current.layers.findIndex(layer => layer.id === current.activeLayerId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= current.layers.length) return
    const item = current.layers[index]
    if (!item) return
    const layers = [...current.layers]
    layers.splice(index, 1)
    layers.splice(target, 0, item)
    const next = { ...current, layers }
    setDocument(next)
    pushHistory(next)
  }, [pushHistory, setDocument])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
        return
      }
      if (mod && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setCommandQuery('')
        setCommandOpen(true)
        return
      }
      if (mod && event.key.toLowerCase() === 'r') {
        event.preventDefault()
        setShowRulers(value => !value)
        return
      }
      // AI 面板的常用入口：⌘/Ctrl + I 打开面板，⌘/Ctrl + Shift + I 直接文生图。
      if (mod && event.key.toLowerCase() === 'i') {
        event.preventDefault()
        setAiToolsOpen(true)
        if (event.shiftKey) setAiTool('image-generate')
        return
      }
      if (mod && (event.key === '+' || event.key === '=')) {
        event.preventDefault()
        zoomAt(editorStore.getView().zoom * 1.25, (stageRef.current?.clientWidth ?? 0) / 2, (stageRef.current?.clientHeight ?? 0) / 2)
        return
      }
      if (mod && (event.key === '-' || event.key === '_')) {
        event.preventDefault()
        zoomAt(editorStore.getView().zoom * 0.8, (stageRef.current?.clientWidth ?? 0) / 2, (stageRef.current?.clientHeight ?? 0) / 2)
        return
      }
      if (!mod && event.key === '?') {
        event.preventDefault()
        setHelpOpen(value => !value)
        return
      }
      if (event.key === 'Escape') {
        if (penDraftRef.current.length > 0) clearPenDraft()
        if (helpOpen) setHelpOpen(false)
        if (commandOpen) setCommandOpen(false)
        if (chromeHidden) setChromeHidden(false)
        return
      }
      if (!mod && event.key.toLowerCase() === 'f' && !commandOpen) {
        event.preventDefault()
        setChromeHidden(value => !value)
        return
      }
      if (mod && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault()
        openProjectDialog()
        return
      }
      if (mod && event.shiftKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        saveProject()
        return
      }
      if (mod && event.key.toLowerCase() === 'o') {
        event.preventDefault()
        openFile()
        return
      }
      if (mod && event.key.toLowerCase() === 's') {
        event.preventDefault()
        void exportImage('png')
        return
      }
      if (mod && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        selectAll()
        return
      }
      if (mod && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        setSelectionState(null)
        return
      }
      if (mod && event.key.toLowerCase() === 'e') {
        event.preventDefault()
        if (event.shiftKey) mergeVisible()
        else mergeDown()
        return
      }
      if (mod && event.key.toLowerCase() === 'j') {
        event.preventDefault()
        duplicateLayer()
        return
      }
      if (mod && event.key.toLowerCase() === 'c') {
        if (editorStore.getDocument()?.activeLayerId) {
          event.preventDefault()
          copyLayer()
        }
        return
      }
      if (mod && event.key.toLowerCase() === 'v') {
        if (clipboardLayerRef.current) {
          event.preventDefault()
          pasteLayer()
        }
        return
      }
      if (event.code === 'Space') {
        spaceRef.current = true
        event.preventDefault()
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (editorStore.getDocument()?.activeLayerId) {
          event.preventDefault()
          deleteLayer()
        }
        return
      }
      // 单图表只在这张映射里定义，快捷键面板也从这里读取。
      const next = TOOL_SHORTCUTS[event.key.toLowerCase()]
      if (next) setTool(next)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') spaceRef.current = false
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [
    chromeHidden, clearPenDraft, commandOpen, copyLayer, deleteLayer, duplicateLayer, exportImage, helpOpen,
    mergeDown, mergeVisible, openFile, openProjectDialog, pasteLayer, redo, saveProject, selectAll,
    setSelectionState, undo, zoomAt,
  ])

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData?.files ?? [])
      if (files.some(file => file.type.startsWith('image/'))) {
        event.preventDefault()
        void loadFiles(files)
      }
    }
    window.addEventListener('paste', onPaste)
    return () =>{  window.removeEventListener('paste', onPaste) }
  }, [loadFiles])

  useEffect(() => {
    if (!menu) return
    const close = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('[data-editor-menu]')) setMenu(null)
    }
    document.addEventListener('pointerdown', close)
    return () =>{  document.removeEventListener('pointerdown', close) }
  }, [menu])

  const activeAdjustments = activeLayer?.adjustments ?? DEFAULT_ADJUSTMENTS
  const activeLevels = toneSection(activeAdjustments, 'levels')
  const activeCurves = toneSection(activeAdjustments, 'curves')
  const activeColorBalance = toneSection(activeAdjustments, 'colorBalance')
  const activeStyle = useMemo<LayerStyle>(
    () => ({ ...DEFAULT_LAYER_STYLE, ...(activeLayer?.style ?? {}) }),
    [activeLayer?.style],
  )
  // 滑杆/曲线回调整理成稳定引用：不再每次渲染给 SliderRow / CurveEditor 传新建函数。
  const changeHue = useCallback((value: number) => { updateAdjustments({ hue: value }) }, [updateAdjustments])
  const changeSaturation = useCallback((value: number) => { updateAdjustments({ saturation: value }) }, [updateAdjustments])
  const changeBrightness = useCallback((value: number) => { updateAdjustments({ brightness: value }) }, [updateAdjustments])
  const changeContrast = useCallback((value: number) => { updateAdjustments({ contrast: value }) }, [updateAdjustments])
  const changeExposure = useCallback((value: number) => { updateAdjustments({ exposure: value }) }, [updateAdjustments])
  const changeShadows = useCallback((value: number) => { updateAdjustments({ shadows: value }) }, [updateAdjustments])
  const changeHighlights = useCallback((value: number) => { updateAdjustments({ highlights: value }) }, [updateAdjustments])
  const changeVibrance = useCallback((value: number) => { updateAdjustments({ vibrance: value }) }, [updateAdjustments])
  const changeSharpen = useCallback((value: number) => { updateAdjustments({ sharpen: value }) }, [updateAdjustments])
  const changeDenoise = useCallback((value: number) => { updateAdjustments({ denoise: value }) }, [updateAdjustments])
  const changeNoise = useCallback((value: number) => { updateAdjustments({ noise: value }) }, [updateAdjustments])
  const changeVignette = useCallback((value: number) => { updateAdjustments({ vignette: value }) }, [updateAdjustments])
  const changeVignetteRadius = useCallback(
    (value: number) => { updateAdjustments({ vignetteRadius: value }) },
    [updateAdjustments],
  )
  const changeScanlineSpacing = useCallback((value: number) => {
    updateAdjustments({ scanlines: { ...activeAdjustments.scanlines, spacing: value } })
  }, [activeAdjustments, updateAdjustments])
  const changeScanlineOpacity = useCallback((value: number) => {
    updateAdjustments({ scanlines: { ...activeAdjustments.scanlines, opacity: value } })
  }, [activeAdjustments, updateAdjustments])
  const changeLevelsInBlack = useCallback((value: number) => {
    updateAdjustments({ levels: { ...activeLevels, inBlack: value } })
  }, [activeLevels, updateAdjustments])
  const changeLevelsInWhite = useCallback((value: number) => {
    updateAdjustments({ levels: { ...activeLevels, inWhite: value } })
  }, [activeLevels, updateAdjustments])
  const changeLevelsGamma = useCallback((value: number) => {
    updateAdjustments({ levels: { ...activeLevels, gamma: value } })
  }, [activeLevels, updateAdjustments])
  const changeLevelsOutBlack = useCallback((value: number) => {
    updateAdjustments({ levels: { ...activeLevels, outBlack: value } })
  }, [activeLevels, updateAdjustments])
  const changeLevelsOutWhite = useCallback((value: number) => {
    updateAdjustments({ levels: { ...activeLevels, outWhite: value } })
  }, [activeLevels, updateAdjustments])
  const changeCurvePoints = useCallback((points: CurvePoint[]) => {
    updateAdjustments({ curves: { ...activeCurves, [curveChannel]: points } })
  }, [activeCurves, curveChannel, updateAdjustments])
  const changeLutStrength = useCallback((value: number) => {
    const lut = activeAdjustments.lut
    if (!lut) return
    updateAdjustments({ lut: { ...lut, strength: value / 100 } })
  }, [activeAdjustments, updateAdjustments])
  const colorBalanceHandlers = useMemo(() => {
    const make = (channel: 'r' | 'g' | 'b') => (value: number) => {
      updateAdjustments({
        colorBalance: {
          ...activeColorBalance,
          [colorBalanceRange]: { ...activeColorBalance[colorBalanceRange], [channel]: value },
        },
      })
    }
    return { r: make('r'), g: make('g'), b: make('b') }
  }, [activeColorBalance, colorBalanceRange, updateAdjustments])
  const changeStrokeSize = useCallback((value: number) => {
    updateStyle({ stroke: { ...activeStyle.stroke, size: value } })
  }, [activeStyle, updateStyle])
  const changeStrokeOpacity = useCallback((value: number) => {
    updateStyle({ stroke: { ...activeStyle.stroke, opacity: value } })
  }, [activeStyle, updateStyle])
  const changeDropShadowOpacity = useCallback((value: number) => {
    updateStyle({ dropShadow: { ...activeStyle.dropShadow, opacity: value } })
  }, [activeStyle, updateStyle])
  const changeDropShadowBlur = useCallback((value: number) => {
    updateStyle({ dropShadow: { ...activeStyle.dropShadow, blur: value } })
  }, [activeStyle, updateStyle])
  const changeDropShadowDistance = useCallback((value: number) => {
    updateStyle({ dropShadow: { ...activeStyle.dropShadow, distance: value } })
  }, [activeStyle, updateStyle])
  const changeDropShadowAngle = useCallback((value: number) => {
    updateStyle({ dropShadow: { ...activeStyle.dropShadow, angle: value } })
  }, [activeStyle, updateStyle])
  const changeColorOverlayOpacity = useCallback((value: number) => {
    updateStyle({ colorOverlay: { ...activeStyle.colorOverlay, opacity: value } })
  }, [activeStyle, updateStyle])
  const changeGradientOverlayAngle = useCallback((value: number) => {
    updateStyle({ gradientOverlay: { ...activeStyle.gradientOverlay, angle: value } })
  }, [activeStyle, updateStyle])
  const changeGradientOverlayOpacity = useCallback((value: number) => {
    updateStyle({ gradientOverlay: { ...activeStyle.gradientOverlay, opacity: value } })
  }, [activeStyle, updateStyle])
  const changeBevelSize = useCallback((value: number) => {
    updateStyle({ extra: { ...activeStyle.extra, bevel: { ...activeStyle.extra.bevel, size: value } } })
  }, [activeStyle, updateStyle])
  const changeBevelDepth = useCallback((value: number) => {
    updateStyle({ extra: { ...activeStyle.extra, bevel: { ...activeStyle.extra.bevel, depth: value } } })
  }, [activeStyle, updateStyle])
  const changeBevelAngle = useCallback((value: number) => {
    updateStyle({ extra: { ...activeStyle.extra, bevel: { ...activeStyle.extra.bevel, angle: value } } })
  }, [activeStyle, updateStyle])
  const changeBevelOpacity = useCallback((value: number) => {
    updateStyle({ extra: { ...activeStyle.extra, bevel: { ...activeStyle.extra.bevel, opacity: value } } })
  }, [activeStyle, updateStyle])
  const changeSatinOpacity = useCallback((value: number) => {
    updateStyle({ extra: { ...activeStyle.extra, satin: { ...activeStyle.extra.satin, opacity: value } } })
  }, [activeStyle, updateStyle])
  const changeSatinDistance = useCallback((value: number) => {
    updateStyle({ extra: { ...activeStyle.extra, satin: { ...activeStyle.extra.satin, distance: value } } })
  }, [activeStyle, updateStyle])
  const changeSatinAngle = useCallback((value: number) => {
    updateStyle({ extra: { ...activeStyle.extra, satin: { ...activeStyle.extra.satin, angle: value } } })
  }, [activeStyle, updateStyle])
  const changeSatinSize = useCallback((value: number) => {
    updateStyle({ extra: { ...activeStyle.extra, satin: { ...activeStyle.extra.satin, size: value } } })
  }, [activeStyle, updateStyle])
  const changeOuterGlowOpacity = useCallback((value: number) => {
    updateStyle({ outerGlow: { ...activeStyle.outerGlow, opacity: value } })
  }, [activeStyle, updateStyle])
  const changeOuterGlowBlur = useCallback((value: number) => {
    updateStyle({ outerGlow: { ...activeStyle.outerGlow, blur: value } })
  }, [activeStyle, updateStyle])
  const changeInnerShadowOpacity = useCallback((value: number) => {
    updateStyle({ innerShadow: { ...activeStyle.innerShadow, opacity: value } })
  }, [activeStyle, updateStyle])
  const changeInnerShadowBlur = useCallback((value: number) => {
    updateStyle({ innerShadow: { ...activeStyle.innerShadow, blur: value } })
  }, [activeStyle, updateStyle])
  const changeInnerShadowDistance = useCallback((value: number) => {
    updateStyle({ innerShadow: { ...activeStyle.innerShadow, distance: value } })
  }, [activeStyle, updateStyle])
  const changeInnerShadowAngle = useCallback((value: number) => {
    updateStyle({ innerShadow: { ...activeStyle.innerShadow, angle: value } })
  }, [activeStyle, updateStyle])
  const changeInnerGlowOpacity = useCallback((value: number) => {
    updateStyle({ innerGlow: { ...activeStyle.innerGlow, opacity: value } })
  }, [activeStyle, updateStyle])
  const changeInnerGlowBlur = useCallback((value: number) => {
    updateStyle({ innerGlow: { ...activeStyle.innerGlow, blur: value } })
  }, [activeStyle, updateStyle])
  const changeTextSize = useCallback((value: number) => {
    setTextDraft(draft => (draft ? { ...draft, size: value } : draft))
  }, [])
  const changeTextLeading = useCallback((value: number) => {
    setTextDraft(draft => (draft ? { ...draft, leading: value } : draft))
  }, [])
  const changeTextTracking = useCallback((value: number) => {
    setTextDraft(draft => (draft ? { ...draft, tracking: value } : draft))
  }, [])
  const changeLayerRotation = useCallback((value: number) => {
    if (!activeLayer) return
    patchLayer(activeLayer.id, item => ({ ...item, rotation: value }))
  }, [activeLayer, patchLayer])
  const changeLayerScaleX = useCallback((value: number) => {
    if (!activeLayer) return
    patchLayer(activeLayer.id, item => ({ ...item, scaleX: value / 100 }))
  }, [activeLayer, patchLayer])
  const changeLayerScaleY = useCallback((value: number) => {
    if (!activeLayer) return
    patchLayer(activeLayer.id, item => ({ ...item, scaleY: value / 100 }))
  }, [activeLayer, patchLayer])
  const changeShapeStrokeWidth = useCallback((value: number) => {
    patchShape({ strokeWidth: value })
  }, [patchShape])
  const changeShapeCornerRadius = useCallback((value: number) => {
    patchShape({ cornerRadius: value })
  }, [patchShape])
  const selectionSize = selection ? selectionBounds(selection) : null
  const orderedLayers = useMemo(() => (doc ? [...doc.layers].reverse() : []), [doc])
  const groupNames = new Map((doc?.groups ?? []).map(group => [group.id, group.name]))
  const groupDepths = useMemo(() => new Map((doc?.groups ?? []).map(group => (
    [group.id, groupDepth(doc?.groups ?? [], group.id)] as const
  ))), [doc?.groups])
  const groupRows = useMemo(() => (doc ? visibleGroupRows(doc.groups) : []), [doc?.groups])
  const groupLabels = useMemo(() => new Map((doc?.groups ?? []).map((group) => {
    const depth = Math.max(0, groupDepth(doc?.groups ?? [], group.id))
    return [group.id, `${'  '.repeat(depth)}${group.name}`] as const
  })), [doc?.groups])
  const canvases = doc ? `${doc.width} × ${doc.height} px` : L('未打开图片', 'No image open')
  const zoomPercent = formatZoom(view.zoom)
  const activeZoomPreset = zoomPresetFor(view.zoom)
  const canvasSelection = selectionSummary(selectionSize)
  // 快捷键面板按平台显示 Mod 键，避免把 ⌘ 写给 Windows 用户看。
  const modKeyLabel = (typeof navigator !== 'undefined' ? navigator.userAgent : '').includes('Mac') ? '⌘' : 'Ctrl'
  const recentAssetRows = useMemo(() => recentAssetImages(assetImages), [assetImages])
  const recentState = recentAssetsState({
    projectId: assetProjectId,
    loading: assetImagesLoading,
    error: assetImagesError,
    count: recentAssetRows.length,
  })
  const aiToolDef = aiImageTool(aiTool)
  const aiModelInfo = useMemo(() => describeAiModel({
    explicit: aiModel,
    imageCatalog: aiModels,
    defaults: aiModelDefaults,
    hostCatalog,
  }), [aiModel, aiModels, aiModelDefaults, hostCatalog])
  const aiSourceLabel = aiModelInfo.source === 'picked'
    ? L('手动选择', 'Picked')
    : aiModelInfo.source === 'creation'
      ? L('创作默认', 'Creation default')
      : aiModelInfo.source === 'host'
        ? L('全局默认', 'Host default')
        : aiModelInfo.source === 'catalog'
          ? L('目录默认', 'Catalog default')
          : L('设置默认', 'Settings default')
  // 操作草稿：工具先/选区先都收敛到这里；选区跨工具保持，不因切换工具清空。
  const selectedBox = useMemo(() => selectionRect(selection), [selection])
  /** 提示词助手：优化草稿、生成反向词或按平台语法适配；结果写回输入框。 */
  const runPromptAssist = useCallback(async (action: 'optimize' | 'negative' | 'adapt') => {
    const text = aiPrompt.trim()
    if (!text) { showToast(L('请先填写提示词', 'Enter a prompt first')); return }
    if (promptAssistBusy) return
    setPromptAssistBusy(action)
    try {
      const result = await assistToolPrompt({ action, text, platform: promptPlatform })
      if (result.prompt) setAiPrompt(result.prompt)
      setPromptNegative(result.negative)
      showToast(action === 'negative' ? L('已生成反向词', 'Negative prompt ready') : L('提示词已更新', 'Prompt updated'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    } finally {
      setPromptAssistBusy('')
    }
  }, [aiPrompt, promptAssistBusy, promptPlatform, showToast])

  const aiDraft = useMemo(() => draftAiOperation({
    tool: aiTool,
    prompt: aiPrompt,
    settings: aiSettings,
    source: aiSource,
    placement: aiPlacement,
    region: aiRegionPick,
    selection,
    doc: doc ? { width: doc.width, height: doc.height } : null,
    box: selectedBox,
    referenceLayerIds: aiReferenceIds,
    model: aiModelInfo.model,
    modelName: aiModelInfo.modelName,
    provider: aiModelInfo.provider,
  }), [aiModelInfo, aiPlacement, aiPrompt, aiReferenceIds, aiRegionPick, aiSettings, aiSource, aiTool, doc, selectedBox, selection])
  const aiReadiness = aiOperationReadiness(aiDraft)
  const aiRegion = aiRegionRect(aiDraft)
  const aiRule = aiToolRule(aiTool)
  const aiBlockerText = (code: AiBlockerCode): string => {
    if (code === 'no-canvas') return L('先打开一张图片', 'Open an image first')
    if (code === 'no-region') return L('该工具需要区域：请先建立选区或框选区域', 'This tool needs a region: make a selection or drag a box')
    if (code === 'no-prompt') return L('请填写 AI 提示词', 'Enter an AI prompt')
    return L('请先在 设置 → 模型 选择默认图像模型', 'Choose a default image model in Settings → Models first')
  }
  /** Human label for the step where the AI call failed. */
  const aiErrorStageLabel = (stage: AiErrorStage | undefined): string => {
    if (stage === 'compose') return L('合成画布', 'compose canvas')
    if (stage === 'upload') return L('上传素材', 'upload input')
    if (stage === 'model') return L('解析模型', 'resolve model')
    if (stage === 'submit') return L('提交任务', 'submit task')
    if (stage === 'wait') return L('生成中（等待模型返回）', 'generating (waiting for the model)')
    if (stage === 'load') return L('载入结果', 'load result')
    return L('未知', 'Unknown')
  }
  /** Region line: which region the draft resolves to and its pixel size. */
  const aiScopeLabel = (() => {
    if (!aiRule.needsSource && !doc) return L('文生图：不需要画布', 'Text to image: no canvas needed')
    if (!doc) return L('打开图片后可用', 'Open an image first')
    if (!aiRegion) {
      return aiDraft.region === 'selection' || aiDraft.region === 'box'
        ? L('区域为空：请重新建立选区', 'Empty region: make a new selection')
        : `${L('区域：整图', 'Region: whole image')} · ${formatPixels(doc.width, doc.height)}`
    }
    const size = formatPixels(aiRegion.width, aiRegion.height)
    if (aiDraft.region === 'selection') return `${L('区域：当前选区', 'Region: selection')} · ${size}`
    if (aiDraft.region === 'box') return `${L('区域：框选区域', 'Region: box region')} · ${size}`
    return `${L('区域：整图', 'Region: whole image')} · ${size}`
  })()
  const aiModelReady = aiModelInfo.model !== ''
  // 模型值校验：看起来像 API Key 或不在目录里时，面板直接拦截并说明，
  // 不把它送进网关（否则会一直卡在生成中直到超时）。
  const aiModelProblem = aiModelValueProblem(aiModelInfo.model, aiModels?.image ?? null)
  const aiModelProblemText = aiModelProblem === 'looks-like-api-key'
    ? L(
      '当前模型看起来像 API Key（sk-…），不是模型 id。API Key 在「基础设置 → API 聚合设置」里配置；这里只需选择图像模型（如 host|seedream-4.0）。',
      'The model looks like an API key (sk-…), not a model id. Configure the API key under Basic settings → API aggregation; here pick an image model such as host|seedream-4.0.',
    )
    : aiModelProblem === 'not-in-catalog'
      ? L('当前模型不在可用图像模型目录中：请重新选择模型，或前往 设置 → 模型 配置。',
        'The model is not in the available image model catalog. Pick a model here or configure it under Settings → Models.')
      : ''
  // 提交按钮：忙碌，或草稿仍有缺项（缺区域/缺提示词/缺模型/缺画布/模型值无效）时不可用。
  const aiRunDisabled = aiBusy || !aiReadiness.ready || aiModelProblem !== null
  // 工具需要区域而当前没有时，明确提示；有选区时草稿会自动带入。
  const aiRegionHint = aiRule.needsSource && doc && !selection && !aiRegion
    ? aiBlockerText('no-region')
    : ''
  const exportTarget = doc ? resolveExportTarget(exportPreset, doc, assetFormat) : null
  const exportTargetLabel = exportTarget
    ? formatExportTarget(exportTarget, L('最终', 'Target'), L('原始', 'Original'))
    : L('打开图片后显示最终尺寸', 'Open an image to see the final size')
  const exportPresetIgnored = exportPreset !== 'original'
    && exportTarget !== null && !exportTarget.scaled && assetFormat !== 'png'
    && assetFormat !== 'jpeg' && assetFormat !== 'webp' && assetFormat !== 'avif'
  const helpSections = useMemo(() => [
    { id: 'tools', zh: '工具', en: 'Tools', items: toolShortcutItems(TOOL_LABEL) },
    ...SHORTCUT_SECTIONS.map(section => ({ ...section, items: [...section.items] })),
  ], [])
  const commitZoom = useCallback((raw?: string) => {
    const draft = raw ?? zoomDraft
    if (draft === null) return
    const next = parseZoomInput(draft)
    // 未改动的失焦不应把视口重新居中。
    if (next !== null && Math.abs(next - editorStore.getView().zoom) > 0.0005) {
      zoomAt(next, (stageRef.current?.clientWidth ?? 0) / 2, (stageRef.current?.clientHeight ?? 0) / 2)
    }
    setZoomDraft(null)
  }, [zoomAt, zoomDraft])

  const commitRename = useCallback(() => {
    if (!renamingId) return
    const name = renameValue.trim()
    if (name) patchLayer(renamingId, layer => ({ ...layer, name }))
    setRenamingId('')
    setRenameValue('')
  }, [patchLayer, renameValue, renamingId])

  const applyFilter = useCallback((kind: 'blur' | 'grayscale' | 'invert' | 'sharpen' | 'denoise' | 'reset') => {
    if (kind === 'reset') {  resetAdjustments(); return }
    if (kind === 'blur') {  updateAdjustments({ blur: 8 }); return }
    if (kind === 'sharpen') {  updateAdjustments({ sharpen: 100 }); return }
    if (kind === 'denoise') {  updateAdjustments({ denoise: 35 }); return }
    if (kind === 'grayscale') {  updateAdjustments({ grayscale: 100 }); return }
    updateAdjustments({ invert: 100 })
  }, [resetAdjustments, updateAdjustments])

  const proposeAi = useCallback((tool: AiImageToolId) => {
    const def = aiImageTool(tool)
    if (aiBusy) return
    // 草稿先收敛目标与动作，再判断缺项：缺区域/缺提示词/缺模型都在这里拦住。
    const current = editorStore.getDocument()
    const activeSelection = editorStore.getSelection()
    const draft = draftAiOperation({
      tool,
      prompt: aiPrompt,
      settings: aiSettings,
      source: aiSource,
      placement: aiPlacement,
      region: aiRegionPick,
      selection: activeSelection,
      doc: current ? { width: current.width, height: current.height } : null,
      box: selectionRect(activeSelection),
      referenceLayerIds: aiReferenceIds,
      model: aiModelInfo.model,
      modelName: aiModelInfo.modelName,
      provider: aiModelInfo.provider,
    })
    const readiness = aiOperationReadiness(draft)
    const first = readiness.blockers[0]
    if (first) {
      const reason = first === 'no-canvas'
        ? L('先打开一张图片', 'Open an image first')
        : first === 'no-region'
          ? L('该工具需要区域：请先建立选区或框选区域', 'This tool needs a region: make a selection or drag a box')
          : first === 'no-prompt'
            ? L('请填写 AI 提示词', 'Enter an AI prompt')
            : L('请先在 设置 → 模型 选择默认图像模型', 'Choose a default image model in Settings → Models first')
      showToast(reason)
      return
    }
    if (aiModelProblem !== null) {
      showToast(aiModelProblemText)
      return
    }
    setAiError('')
    const request: AiRequest = { tool, prompt: draft.prompt.trim(), label: T(def.titleKey), draft }
    setAiLast(request)
    setAiConfirm(request)
  }, [aiBusy, aiModelInfo, aiPlacement, aiPrompt, aiReferenceIds, aiRegionPick, aiSettings, aiSource, L, T, showToast])

  const runAi = useCallback(async (request: AiRequest) => {
    const current = editorStore.getDocument()
    const draft = request.draft ?? aiDraft
    const rule = aiToolRule(request.tool)
    if ((rule.needsSource && !current) || aiBusy) return
    setAiConfirm(null)
    setAiCandidate(null)
    setAiExtraCandidates([])
    setAiCompare(false)
    setCloudSaveState(null)
    setAiBusy(true)
    setAiCancelled(false)
    setAiError('')
    setAiErrorInfo(null)
    setAiActiveTaskId('')
    setAiStartedAt(Date.now())
    setAiNow(Date.now())
    setAiLast(request)
    const controller = new AbortController()
    aiAbortRef.current = controller
    // 记录出错时所在的步骤与可定位的标识：哪个工具、哪个模型、哪个任务。
    let stage: AiErrorStage = 'compose'
    let taskId = ''
    let resolvedModel = ''
    try {
      let uploaded: UploadedFile | null = null
      let maskUpload: UploadedFile | null = null
      let box: { x: number; y: number; width: number; height: number } | null = null
      if (current) {
        box = rule.boxFromSelection ? aiRegionBox(draft) : null
        if (rule.needsSource) {
          setAiStatus(L('正在合成画布…', 'Compositing canvas…'))
          // 源：当前图层只取活动图层，可见合成为整张文档。
          const active = current.layers.find(layer => layer.id === current.activeLayerId)
          const sourceCanvas = draft.source === 'active-layer' && active
            ? (() => {
              const canvas = document.createElement('canvas')
              canvas.width = Math.max(1, Math.round(current.width))
              canvas.height = Math.max(1, Math.round(current.height))
              const ctx = canvas.getContext('2d')
              if (ctx) drawDocumentLayers(ctx, { ...current, layers: [active], groups: [] })
              return canvas
            })()
            : compositeDoc(current)
          const blob = await new Promise<Blob | null>((resolve) =>{  sourceCanvas.toBlob(resolve, 'image/png') })
          if (!blob) throw new Error(L('画布合成失败', 'Canvas export failed'))
          stage = 'upload'
          setAiStatus(L('正在上传画布…', 'Uploading canvas…'))
          uploaded = await uploadCanvas(blob, `${current.name || 'canvas'}-${Date.now()}.png`)
          // 蒙版只由当前选区生成：用户不需要再上传同一张图。
          const mask = aiSelectionMask(draft, maskFeather)
          if (mask) {
            const bounds = maskBounds(mask)
            if (bounds.width > 0 && bounds.height > 0) {
              const maskCanvas = document.createElement('canvas')
              maskCanvas.width = current.width
              maskCanvas.height = current.height
              const maskCtx = maskCanvas.getContext('2d')
              if (maskCtx) {
                const image = maskCtx.createImageData(current.width, current.height)
                for (let index = 0; index < mask.alpha.length; index += 1) {
                  const value = mask.alpha[index] ?? 0
                  image.data[index * 4] = value
                  image.data[index * 4 + 1] = value
                  image.data[index * 4 + 2] = value
                  image.data[index * 4 + 3] = 255
                }
                maskCtx.putImageData(image, 0, 0)
                const maskBlob = await new Promise<Blob | null>((resolve) =>{  maskCanvas.toBlob(resolve, 'image/png') })
                if (maskBlob) maskUpload = await uploadCanvas(maskBlob, `mask-${Date.now()}.png`)
              }
            }
          }
        }
      }
      // 显式模型：无解析结果则停止，不静默取目录首项。
      stage = 'model'
      const model = resolveImageModel(aiModel, aiModels, aiModelDefaults)
      resolvedModel = model
      if (!model) throw new Error(L('请先在 设置 → 模型 选择默认图像模型', 'Choose a default image model in Settings → Models first'))
      if (aiModelValueProblem(model, aiModels?.image ?? null) !== null) throw new Error(aiModelProblemText)
      // 参考图层：与源图一样上传成项目文件，按用户选择顺序排在源图之后（最多 3 张）。
      const references: Array<{ relative: string; url: string; name: string; bytes: number }> = []
      for (const layerId of draft.referenceLayerIds) {
        const layer = current?.layers.find(item => item.id === layerId)
        if (!layer || !layer.visible) continue
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(current?.width ?? 1))
        canvas.height = Math.max(1, Math.round(current?.height ?? 1))
        const context = canvas.getContext('2d')
        if (!context || !current) continue
        drawDocumentLayers(context, { ...current, layers: [layer], groups: [] })
        const referenceBlob = await new Promise<Blob | null>((resolve) =>{  canvas.toBlob(resolve, 'image/png') })
        if (!referenceBlob) continue
        const uploadedReference = await uploadCanvas(referenceBlob, `reference-${layer.name || layer.id}-${Date.now()}.png`)
        references.push(uploadedReference)
      }
      // 选区区域让模型按选区尺寸工作：尺寸字符串由草稿派生。
      const settings: AiToolSettings = { ...aiSettings, size: aiRequestSize(draft) }
      const input = buildAiToolInput(request.tool, settings, request.prompt, {
        image: uploaded, ...(references.length === 0 ? {} : { references }), mask: maskUpload, box, model,
      })
      setAiStatus(L('正在生成…', 'Generating…'))
      // 上传期间已取消：不再向宿主提交新任务。
      if (controller.signal.aborted) throw new Error(L('已取消', 'Cancelled'))
      stage = 'submit'
      const task = await submitAiTask(request.tool, input)
      taskId = task.id
      setAiActiveTaskId(task.id)
      stage = 'wait'
      const done = await waitAiTask(task.id, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (progress.progress?.label) setAiStatus(progress.progress.label)
        },
      })
      stage = 'load'
      const files = resultImages(done)
      if (files.length === 0) throw new Error(L('AI 没有返回可用图片', 'AI returned no image'))
      setAiStatus(L('正在载入结果…', 'Loading result…'))
      const region = aiRegionRect(draft)
      // 图层拆分返回多层：每一层都成为独立候选，第一层用于预览。
      const candidates: AiCandidate[] = []
      for (const [index, file] of files.entries()) {
        const src = mediaUrlOf(file)
        const image = await loadImageElement(src)
        const width = image.naturalWidth || image.width
        const height = image.naturalHeight || image.height
        // 局部结果先按选区蒙版融合成烘焙画布：选区外像素保持透明，不覆盖原图。
        const baked = region && current && maskUpload
          ? bakeLocalResult(current, image, region, draft, maskFeather)
          : null
        candidates.push({
          label: files.length > 1 ? `${request.label} ${index + 1}` : request.label,
          src,
          image,
          width,
          height,
          region,
          mask: null,
          canvas: baked,
          metadata: {
            tool: request.tool,
            prompt: request.prompt,
            model,
            modelName: draft.modelName,
            provider: draft.provider,
            source: draft.source,
            sourceLayerId: current?.activeLayerId ?? null,
            referenceLayerIds: draft.referenceLayerIds,
            region: draft.region,
            regionRect: region,
            createdAt: new Date().toISOString(),
          },
        })
      }
      // 候选态：只预览，等用户选择应用去向或丢弃；不直接提交。
      setAiCandidate(candidates[0] ?? null)
      setAiExtraCandidates(candidates.slice(1))
      setAiStatus('')
    } catch (error) {
      // 用户主动取消沿用 waitAiTask 的取消结论：提示“已取消”，不当作失败。
      if (controller.signal.aborted) {
        setAiCancelled(true)
        showToast(L('已取消', 'Cancelled'))
      } else {
        const reason = error instanceof Error ? error.message : String(error)
        setAiError(reason)
        setAiErrorInfo({
          stage,
          tool: request.tool,
          label: request.label,
          model: resolvedModel,
          taskId,
          message: reason,
        })
        showToast(reason)
      }
    } finally {
      if (aiAbortRef.current === controller) aiAbortRef.current = null
      setAiBusy(false)
      setAiStatus('')
      setAiActiveTaskId('')
      setAiStartedAt(null)
    }
  }, [L, aiBusy, aiDraft, aiModel, aiModels, aiModelDefaults, aiSettings, maskFeather, showToast])

  const cancelAi = useCallback(() => {
    const controller = aiAbortRef.current
    if (!controller || controller.signal.aborted) return
    setAiStatus(L('正在取消…', 'Cancelling…'))
    controller.abort()
  }, [L])

  /**
   * Fuse a local result with the selection mask: the result is contain-fitted
   * into the region, clipped to the feathered mask, and returned as a
   * document-sized canvas whose outside pixels stay transparent.
   */
  const bakeLocalResult = useCallback((
    current: EditorDoc,
    result: HTMLImageElement,
    region: CropRect,
    draft: AiOperationDraft,
    feather: number,
  ): HTMLCanvasElement | null => {
    const mask = aiSelectionMask(draft, feather)
    if (!mask) return null
    const canvas = document.createElement('canvas')
    canvas.width = current.width
    canvas.height = current.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    const fitted = fitInto({ width: result.naturalWidth || result.width, height: result.naturalHeight || result.height }, region)
    ctx.drawImage(result, fitted.x, fitted.y, fitted.width, fitted.height)
    // 选区外一律清零：用蒙版做 destination-in。
    const maskCanvas = document.createElement('canvas')
    maskCanvas.width = mask.width
    maskCanvas.height = mask.height
    const maskCtx = maskCanvas.getContext('2d')
    if (!maskCtx) return null
    const image = maskCtx.createImageData(mask.width, mask.height)
    for (let index = 0; index < mask.alpha.length; index += 1) {
      const alpha = mask.alpha[index] ?? 0
      image.data[index * 4] = 255
      image.data[index * 4 + 1] = 255
      image.data[index * 4 + 2] = 255
      image.data[index * 4 + 3] = alpha
    }
    maskCtx.putImageData(image, 0, 0)
    ctx.globalCompositeOperation = 'destination-in'
    ctx.drawImage(maskCanvas, 0, 0)
    ctx.globalCompositeOperation = 'source-over'
    return canvas
  }, [])

  /** Primary accept action of the candidate card, following the panel's 「输出」 pick. */
  const preferredChoice = preferredAiChoice(aiPlacement, activeLayer !== null)

  /** Preview canvas for the candidate card: result, compared against the mask. */
  const aiCandidatePreview = useMemo(() => {
    const candidate = aiCandidate
    if (!candidate) return null
    const fitted = candidate.region
      ? fitInto({ width: candidate.width, height: candidate.height }, candidate.region)
      : { x: 0, y: 0, width: candidate.width, height: candidate.height, scale: 1 }
    return {
      src: candidate.src,
      x: fitted.x,
      y: fitted.y,
      width: fitted.width,
      height: fitted.height,
      scale: fitted.scale,
    }
  }, [aiCandidate])

  /** Thumbnail of the document before the candidate, for the compare toggle. */
  const aiOriginalPreview = useMemo(() => {
    if (!aiCompare || !doc) return ''
    return compositeDoc(doc).toDataURL('image/png')
  }, [aiCompare, doc])

  /** Tool parameters as localized rows for the operation card. */
  const aiParamLines = ((): string[] => {
    if (aiTool === 'image-watermark') {
      const option = AI_WATERMARK_TARGETS.find(item => item.value === aiSettings.target)
      return [`${L('去除内容', 'Remove')}：${option ? T(option.labelKey) : aiSettings.target}`]
    }
    if (aiTool === 'image-restore') {
      const option = AI_RESTORE_STRENGTHS.find(item => item.value === aiSettings.strength)
      return [
        `${L('修复侧重', 'Focus')}：${option ? T(option.labelKey) : aiSettings.strength}`,
        `${L('输出尺寸', 'Output size')}：${aiSettings.scale || L('模型默认', 'Model default')}`,
      ]
    }
    if (aiTool === 'image-smart-erase') {
      const option = AI_ERASE_SCOPES.find(item => item.value === aiSettings.scope)
      return [`${L('清理范围', 'Clean scope')}：${option ? T(option.labelKey) : aiSettings.scope}`]
    }
    if (aiTool === 'image-cutout') {
      const option = AI_CUTOUT_MODES.find(item => item.value === aiSettings.cutoutMode)
      return [`${L('抠图内容', 'Cut out')}：${option ? T(option.labelKey) : aiSettings.cutoutMode}`]
    }
    if (aiTool === 'image-expand') return [`${L('目标画幅', 'Target ratio')}：${aiSettings.expandAspect}`]
    if (aiTool === 'image-layer-split') {
      const option = AI_SPLIT_MODES.find(item => item.value === aiSettings.splitMode)
      const elements = aiSettings.splitElements.trim()
      return [`${L('拆分方式', 'Split')}：${option ? T(option.labelKey) : aiSettings.splitMode}${elements ? ` · ${elements}` : ''}`]
    }
    return [`${L('输出尺寸', 'Output size')}：${aiRequestSize(aiDraft)}`]
  })()

  /**
   * Blend a candidate into an existing layer inside the region only.
   *
   * The masked result is clipped to the region and the layer's own mask, then
   * drawn over a copy of the layer; pixels outside the mask are untouched.
   */
  const blendResultIntoLayer = useCallback((
    current: EditorDoc,
    target: Layer,
    candidate: AiCandidate,
  ): Layer | null => {
    const region = candidate.region ?? { x: 0, y: 0, width: current.width, height: current.height }
    const resultCanvas = document.createElement('canvas')
    resultCanvas.width = current.width
    resultCanvas.height = current.height
    const resultCtx = resultCanvas.getContext('2d')
    if (!resultCtx) return null
    const fitted = fitInto({ width: candidate.width, height: candidate.height }, region)
    resultCtx.drawImage(candidate.image, fitted.x, fitted.y, fitted.width, fitted.height)
    if (candidate.canvas) {
      // 烘焙结果已带蒙版：只取选区内的像素。
      resultCtx.globalCompositeOperation = 'destination-in'
      resultCtx.drawImage(candidate.canvas, 0, 0)
      resultCtx.globalCompositeOperation = 'source-over'
    }
    if (target.kind === 'paint') {
      const ctx = target.canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(resultCanvas, 0, 0)
      return { ...target, ai: candidate.metadata }
    }
    if (target.kind === 'image') {
      const canvas = document.createElement('canvas')
      canvas.width = current.width
      canvas.height = current.height
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      drawLayerContent(ctx, { ...target, x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, flipX: false, flipY: false })
      ctx.drawImage(resultCanvas, 0, 0)
      const paint: PaintLayer = {
        id: target.id,
        kind: 'paint',
        name: target.name,
        canvas,
        width: current.width,
        height: current.height,
        visible: target.visible,
        opacity: target.opacity,
        blendMode: target.blendMode,
        x: 0,
        y: 0,
        adjustments: target.adjustments,
        groupId: target.groupId ?? null,
        ai: candidate.metadata,
      }
      return paint
    }
    return null
  }, [])

  /** 应用后把结果发布到项目/云端资产；失败只提示，不回滚已应用的编辑。 */
  const saveAiResultToCloud = useCallback((candidate: AiCandidate) => {
    setCloudSaveState({ phase: 'saving' })
    const blobPromise: Promise<Blob | null> = candidate.canvas
      ? new Promise((resolve) => { candidate.canvas?.toBlob(resolve, 'image/png') })
      : loadImageElement(candidate.src)
        .then((image) => {
          const canvas = document.createElement('canvas')
          canvas.width = image.naturalWidth || image.width
          canvas.height = image.naturalHeight || image.height
          canvas.getContext('2d')?.drawImage(image, 0, 0)
          return new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/png') })
        })
        .catch(() => null)
    void blobPromise.then(async (blob) => {
      if (!blob) {
        const reason = L('无法读取结果内容', 'the result content could not be read')
        setCloudSaveState({ phase: 'failed', reason })
        showToast(L(`AI 结果已应用；未保存到资产库：${reason}`, `AI result applied; not saved to the asset library: ${reason}`))
        return
      }
      const result = await publishAiResult({
        ...(assetProjectId ? { projectId: assetProjectId } : {}),
        name: `${candidate.label}-${Date.now()}.png`,
        mime: blob.type || 'image/png',
        blob,
        tool: candidate.metadata.tool,
        prompt: candidate.metadata.prompt,
        model: candidate.metadata.model,
      })
      if (result.saved) {
        // 只回显同源项目内地址；签名 URL 既不保存也不展示。
        setCloudSaveState({ phase: 'saved', url: result.url ?? '' })
        showToast(L('AI 结果已保存到资产库', 'AI result saved to the asset library'))
        return
      }
      const reason = result.reason ?? L('通道不可用', 'channel unavailable')
      setCloudSaveState({ phase: 'failed', reason })
      showToast(L(`AI 结果已应用；未保存到资产库：${reason}`, `AI result applied; not saved to the asset library: ${reason}`))
    })
  }, [L, assetProjectId, showToast])

  /** Accept the candidate: one document replacement, one undo step. */
  const applyAiCandidate = useCallback((choice: AiCandidateChoice) => {
    const candidate = aiCandidate
    if (!candidate) return
    const current = editorStore.getDocument()
    const plan = planAiApply(current, candidate, choice)
    setAiCandidate(null)
    setAiExtraCandidates([])
    setAiCompare(false)
    if (plan.kind === 'discard' || !plan.doc) {
      setCloudSaveState(null)
      showToast(L('已丢弃 AI 结果', 'AI result discarded'))
      return
    }
    // 只有勾选「同时保存到资产库」且通道可用时才发布；未勾选给出可见回显。
    const decision = cloudSaveDecision(saveToCloudAsset, cloudAsset)
    const publish = decision.publish
    if (!publish) {
      const noChannel = decision.reason === 'unavailable'
      setCloudSaveState({
        phase: 'skipped',
        reason: noChannel
          ? L('云端资产通道不可用', 'cloud asset channel unavailable')
          : decision.reason === 'unchecked'
            ? L('未勾选「同时保存到资产库」', '“Also save to the asset library” is unchecked')
            : decision.reason,
      })
    }
    if (plan.kind === 'replace' && current && plan.replaceLayerId) {
      const target = current.layers.find(layer => layer.id === plan.replaceLayerId)
      const blended = target ? blendResultIntoLayer(current, target, candidate) : null
      if (!blended) {
        // 应用失败：结果没有进入文档，因此不发布。
        setCloudSaveState(null)
        showToast(L('替换失败：该图层类型不支持就地替换', 'Replace failed: this layer type cannot be replaced in place'))
        return
      }
      const next: EditorDoc = { ...current, layers: replaceLayer(current.layers, target ? target.id : plan.replaceLayerId, blended) }
      setDocument(next)
      pushHistory(next)
      setPaintRevision(value => value + 1)
      if (publish) saveAiResultToCloud(candidate)
      showToast(L('已在当前图层应用 AI 结果', 'AI result applied to the current layer'))
      return
    }
    if (plan.kind === 'document') {
      openDocumentInTab(plan.doc)
      if (publish) saveAiResultToCloud(candidate)
      showToast(L('AI 结果已打开为新文档', 'AI result opened as a new document'))
      return
    }
    setDocument(plan.doc)
    pushHistory(plan.doc)
    setPaintRevision(value => value + 1)
    if (publish) saveAiResultToCloud(candidate)
    showToast(L('AI 结果已作为新图层加入', 'AI result added as a new layer'))
  }, [
    L, aiCandidate, blendResultIntoLayer, cloudAsset, openDocumentInTab, pushHistory,
    saveAiResultToCloud, saveToCloudAsset, setDocument, showToast,
  ])

  /**
   * Chain the candidate into a new workflow: the result opens as its own
   * document, so the next AI tool (cutout, style, background…) starts from it
   * instead of the user re-importing and re-picking everything.
   */
  const continueWithAiCandidate = useCallback(() => {
    const candidate = aiCandidate
    if (!candidate) return
    const layer: ImageLayer = {
      id: uid(),
      kind: 'image',
      name: candidate.label,
      image: candidate.image,
      src: candidate.src,
      width: candidate.width,
      height: candidate.height,
      visible: true,
      opacity: 100,
      blendMode: 'source-over',
      x: 0,
      y: 0,
      adjustments: { ...DEFAULT_ADJUSTMENTS },
      ...(candidate.mask ? { mask: candidate.mask } : {}),
      ai: candidate.metadata,
    }
    setAiCandidate(null)
    setAiExtraCandidates([])
    setAiCompare(false)
    openDocumentInTab({
      name: candidate.label,
      width: candidate.width,
      height: candidate.height,
      layers: [layer],
      groups: [],
      activeLayerId: layer.id,
    })
    setAiToolsOpen(true)
    showToast(L('已打开为新文档，可继续选择 AI 工具处理', 'Opened as a new document; pick the next AI tool'))
  }, [L, aiCandidate, openDocumentInTab, showToast])

  /**
   * Apply the candidate as a new layer on every open document at once.
   * Documents with a different canvas size are skipped by containment: the
   * candidate is fitted into each document's own bounds by `planAiApply`,
   * so a mismatched size never lands at (0,0). One history step per tab.
   */
  const applyAiCandidateToAllTabs = useCallback(() => {
    const candidate = aiCandidate
    if (!candidate) return
    let applied = 0
    for (const tab of tabs) {
      const plan = planAiApply(tab.doc, candidate, 'new-layer')
      if (!plan.doc || plan.kind === 'discard') continue
      const next = plan.doc
      setTabs(previous => previous.map(item => (item.id === tab.id ? { ...item, doc: next } : item)))
      applied += 1
    }
    if (applied === 0) return
    const active = tabs.find(tab => tab.id === activeTabIdRef.current)
    if (active) {
      const plan = planAiApply(active.doc, candidate, 'new-layer')
      if (plan.doc) {
        setDocument(plan.doc)
        pushHistory(plan.doc)
        setPaintRevision(value => value + 1)
      }
    }
    setAiCandidate(null)
    setAiExtraCandidates([])
    setAiCompare(false)
    showToast(L(`已加入 ${applied} 个文档`, `Added to ${applied} documents`))
  }, [L, aiCandidate, pushHistory, setDocument, showToast, tabs])

  /** Accept every split layer at once: layered in order, one undo step. */
  const applyAllAiCandidates = useCallback(() => {
    const current = editorStore.getDocument()
    const batch = [aiCandidate, ...aiExtraCandidates].filter((item): item is AiCandidate => item !== null)
    if (!current || batch.length === 0) return
    let next = current
    for (const candidate of batch) {
      const plan = planAiApply(next, candidate, 'new-layer')
      if (plan.doc) next = plan.doc
    }
    setAiCandidate(null)
    setAiExtraCandidates([])
    setAiCompare(false)
    setDocument(next)
    pushHistory(next)
    setPaintRevision(value => value + 1)
    showToast(L(`已加入 ${batch.length} 个图层`, `Added ${batch.length} layers`))
  }, [L, aiCandidate, aiExtraCandidates, pushHistory, setDocument, showToast])



  const clearSelectionPixels = useCallback(() => {
    const current = editorStore.getDocument()
    const selected = editorStore.getSelection()
    if (!current || !selected) return
    const active = current.layers.find(layer => layer.id === current.activeLayerId)
    if (!active || active.kind !== 'paint') {
      showToast(L('只有绘画图层支持直接清除选区内容', 'Only paint layers support clearing a selection'))
      return
    }
    const ctx = active.canvas.getContext('2d')
    if (!ctx) return
    ctx.save()
    ctx.globalCompositeOperation = 'destination-out'
    ctx.translate(-active.x, -active.y)
    ctx.beginPath()
    addSelectionPath(ctx, selected)
    ctx.clip()
    ctx.fillRect(0, 0, current.width, current.height)
    ctx.restore()
    setPaintRevision(value => value + 1)
    pushHistory(current)
    draw()
  }, [L, draw, pushHistory, showToast])

  const applyCrop = useCallback(() => {
    const current = editorStore.getDocument()
    const rect = cropRef.current
    if (!current || !rect) return
    const x = clamp(Math.round(rect.x), 0, Math.max(0, current.width - 1))
    const y = clamp(Math.round(rect.y), 0, Math.max(0, current.height - 1))
    const width = clamp(Math.round(rect.width), 1, current.width - x)
    const height = clamp(Math.round(rect.height), 1, current.height - y)
    const layers = current.layers.map((layer) => {
      const mask = layer.mask ? resizeMask(layer.mask, width, height, -x, -y) : undefined
      return {
        ...layer,
        x: layer.x - x,
        y: layer.y - y,
        ...(mask ? { mask } : {}),
      }
    }) as Layer[]
    const next: EditorDoc = { ...current, width, height, layers }
    setDocument(next)
    pushHistory(next)
    setCropState(null)
    setSelectionState(null)
    requestAnimationFrame(() =>{  fitView(next) })
  }, [fitView, pushHistory, setCropState, setDocument, setSelectionState])

  const openCanvasDialog = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current) {
      showToast(L('先打开一张图片', 'Open an image first'))
      return
    }
    setCanvasDialog({ width: current.width, height: current.height, anchor: 'center' })
  }, [L, showToast])

  const openImageDialog = useCallback(() => {
    const current = editorStore.getDocument()
    if (!current) {
      showToast(L('先打开一张图片', 'Open an image first'))
      return
    }
    setImageDialog({ width: current.width, height: current.height, keepRatio: true })
  }, [L, showToast])

  const applyImageSize = useCallback(() => {
    const current = editorStore.getDocument()
    const dialog = imageDialog
    if (!current || !dialog) return
    const width = clamp(Math.round(dialog.width), 1, 20000)
    const height = clamp(Math.round(dialog.height), 1, 20000)
    if (width === current.width && height === current.height) {
      setImageDialog(null)
      return
    }
    const scaleX = width / current.width
    const scaleY = height / current.height
    const layers = current.layers.map((layer) => {
      if (layer.kind === 'adjustment') {
        return { ...layer, x: layer.x * scaleX, y: layer.y * scaleY }
      }
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.save()
        ctx.scale(scaleX, scaleY)
        drawLayerContent(ctx, layer)
        ctx.restore()
      }
      const mask = layer.mask ? resizeMask(layer.mask, width, height, 0, 0, scaleX, scaleY) : undefined
      const scaled: PaintLayer = {
        id: layer.id,
        kind: 'paint',
        name: layer.name,
        canvas,
        width,
        height,
        visible: layer.visible,
        opacity: layer.opacity,
        blendMode: layer.blendMode,
        x: 0,
        y: 0,
        adjustments: cloneLayer(layer).adjustments,
        groupId: layer.groupId ?? null,
        ...(mask ? { mask } : {}),
        ...(layer.style ? { style: layer.style } : {}),
      }
      return scaled
    })
    const next: EditorDoc = { ...current, width, height, layers }
    setDocument(next)
    pushHistory(next)
    setImageDialog(null)
    setSelectionState(null)
    setCropState(null)
    requestAnimationFrame(() =>{  fitView(next) })
  }, [fitView, imageDialog, pushHistory, setCropState, setDocument, setSelectionState])

  const applyCanvasSize = useCallback(() => {
    const current = editorStore.getDocument()
    const dialog = canvasDialog
    if (!current || !dialog) return
    const width = clamp(Math.round(dialog.width), 1, 20000)
    const height = clamp(Math.round(dialog.height), 1, 20000)
    const offset = canvasOffset(dialog.anchor, current.width, current.height, width, height)
    const layers = current.layers.map((layer) => {
      const mask = layer.mask ? resizeMask(layer.mask, width, height, offset.x, offset.y) : undefined
      return {
        ...layer,
        x: layer.x + offset.x,
        y: layer.y + offset.y,
        ...(mask ? { mask } : {}),
      }
    }) as Layer[]
    const next: EditorDoc = { ...current, width, height, layers }
    setDocument(next)
    pushHistory(next)
    setCanvasDialog(null)
    setSelectionState(null)
    setCropState(null)
    requestAnimationFrame(() =>{  fitView(next) })
  }, [canvasDialog, fitView, pushHistory, setCropState, setDocument, setSelectionState])

  /**
   * 菜单选中一个 AI 能力：打开右侧工具区；缺提示词时聚焦输入框，
   * 已具备运行条件时走与右侧「生成」按钮相同的 proposeAi 确认。
   */
  const activateAiTool = useCallback((tool: AiImageToolId) => {
    // 只切换动作：选区、区域与源/输出目标轴保持，草稿在渲染时重新收敛。
    setAiTool(tool)
    setAiToolsOpen(true)
  }, [])

  const menus = [
    {
      id: 'file', label: L('文件', 'File'), items: [
        { label: L('打开项目…', 'Open project…'), shortcut: '⇧⌘O', run: openProjectDialog },
        { label: L('保存项目', 'Save project'), shortcut: '⇧⌘S', run: saveProject },
        { label: L('打开图片 / PSD…', 'Open image / PSD…'), shortcut: '⌘O', run: openFile },
        { label: L('导出 PNG', 'Export PNG'), shortcut: '⌘S', run: () => exportImage('png') },
        { label: L('导出 JPEG', 'Export JPEG'), shortcut: '', run: () => exportImage('jpeg') },
        { label: L('导出 WebP', 'Export WebP'), shortcut: '', run: () => exportImage('webp') },
        { label: L('导出 AVIF', 'Export AVIF'), shortcut: '', run: () => exportImage('avif') },
        { label: L('导出 TIFF', 'Export TIFF'), shortcut: '', run: exportTiff },
        { label: L('导出 PDF', 'Export PDF'), shortcut: '', run: exportPdf },
        { label: L('导出 PSD…', 'Export PSD…'), shortcut: '', run: () =>{  exportPsdFile(false) } },
        { label: L('导出 PSB…', 'Export PSB…'), shortcut: '', run: () =>{  exportPsdFile(true) } },
        { label: T('Close AI image creation'), shortcut: '', run: onBack },
      ],
    },
    {
      id: 'edit', label: L('编辑', 'Edit'), items: [
        { label: L('撤销', 'Undo'), shortcut: '⌘Z', run: undo },
        { label: L('重做', 'Redo'), shortcut: '⇧⌘Z', run: redo },
        { label: L('复制图层', 'Duplicate layer'), shortcut: '⌘J', run: duplicateLayer },
        { label: L('拷贝图层', 'Copy layer'), shortcut: '⌘C', run: copyLayer },
        { label: L('粘贴图层', 'Paste layer'), shortcut: '⌘V', run: pasteLayer },
        { label: L('删除图层', 'Delete layer'), shortcut: 'Del', run: deleteLayer },
      ],
    },
    {
      id: 'image', label: L('图像', 'Image'), items: [
        { label: L('裁剪', 'Crop'), shortcut: 'C', run: () =>{  setTool('crop') } },
        { label: L('图像大小…', 'Image size…'), shortcut: '', run: openImageDialog },
        { label: L('画布大小…', 'Canvas size…'), shortcut: '', run: openCanvasDialog },
      ],
    },
    {
      id: 'ai', label: T('AI image creation'), items: [
        // 与右侧「AI图像工具」同源：面板新增能力时菜单自动跟上，不再维护第二份清单。
        ...AI_IMAGE_TOOLS.map(tool => ({
          label: T(tool.titleKey),
          shortcut: '',
          run: () => { activateAiTool(tool.id) },
        })),
      ],
    },
    {
      id: 'layer', label: L('图层', 'Layer'), items: [
        { label: L('新建绘画图层', 'New paint layer'), shortcut: '', run: addPaintLayer },
        { label: L('新建调整图层', 'New adjustment layer'), shortcut: '', run: addAdjustmentLayer },
        { label: L('从图片新建图层…', 'New layer from image…'), shortcut: '', run: addImageLayer },
        { label: L('上移图层', 'Move layer up'), shortcut: '', run: () =>{  moveLayer(1) } },
        { label: L('下移图层', 'Move layer down'), shortcut: '', run: () =>{  moveLayer(-1) } },
        { label: L('向下合并', 'Merge down'), shortcut: '⌘E', run: mergeDown },
        { label: L('合并可见图层', 'Merge visible'), shortcut: '⇧⌘E', run: mergeVisible },
        {
          label: L('创建/取消剪贴蒙版', 'Toggle clipping mask'),
          shortcut: '',
          run: () => {
            const current = editorStore.getDocument()
            const layer = current?.layers.find(item => item.id === current.activeLayerId)
            if (!layer || layer.kind === 'adjustment') return
            patchLayer(layer.id, item => ({ ...item, clipping: item.clipping !== true }))
          },
        },
      ],
    },
    {
      id: 'select', label: L('选择', 'Select'), items: [
        { label: L('全选', 'Select all'), shortcut: '⌘A', run: selectAll },
        { label: L('取消选择', 'Deselect'), shortcut: '⌘D', run: () =>{  setSelectionState(null) } },
        { label: L('清除选区内容', 'Clear selection'), shortcut: '', run: clearSelectionPixels },
      ],
    },
    {
      id: 'filter', label: L('滤镜', 'Filter'), items: [
        { label: L('高斯模糊', 'Gaussian blur'), shortcut: '', run: () =>{  applyFilter('blur') } },
        { label: L('锐化', 'Sharpen'), shortcut: '', run: () =>{  applyFilter('sharpen') } },
        { label: L('降噪', 'Denoise'), shortcut: '', run: () =>{  applyFilter('denoise') } },
        { label: L('内容感知填充', 'Content-aware fill'), shortcut: '', run: contentAwareFill },
        { label: L('加载 3D LUT…', 'Load 3D LUT…'), shortcut: '', run: () => lutFileRef.current?.click() },
        { label: L('黑白', 'Black & white'), shortcut: '', run: () =>{  applyFilter('grayscale') } },
        { label: L('反相', 'Invert'), shortcut: '', run: () =>{  applyFilter('invert') } },
        { label: L('清除滤镜', 'Clear filters'), shortcut: '', run: () =>{  applyFilter('reset') } },
        { label: L('AI 消除…', 'AI erase…'), shortcut: '', run: () =>{  proposeAi('image-smart-erase') } },
      ],
    },
    {
      id: 'view', label: L('视图', 'View'), items: [
        { label: L('标尺', 'Rulers'), shortcut: '⌘R', run: () =>{  setShowRulers(value => !value) } },
        { label: L('网格', 'Grid'), shortcut: '', run: () =>{  setShowGrid(value => !value) } },
        { label: L('网格大小', 'Grid size'), shortcut: '', run: () =>{  setGridSize(value => value === 25 ? 50 : value === 50 ? 100 : 25) } },
        { label: L('导航器', 'Navigator'), shortcut: '', run: () =>{  setShowNavigator(value => !value) } },
        { label: L('清除参考线', 'Clear guides'), shortcut: '', run: () =>{  setGuides([]) } },
        { label: L('放大', 'Zoom in'), shortcut: '⌘+', run: () =>{  zoomAt(editorStore.getView().zoom * 1.25, (stageRef.current?.clientWidth ?? 0) / 2, (stageRef.current?.clientHeight ?? 0) / 2) } },
        { label: L('缩小', 'Zoom out'), shortcut: '⌘-', run: () =>{  zoomAt(editorStore.getView().zoom * 0.8, (stageRef.current?.clientWidth ?? 0) / 2, (stageRef.current?.clientHeight ?? 0) / 2) } },
        { label: L('适合窗口', 'Fit on screen'), shortcut: '', run: () =>{  fitView(editorStore.getDocument()) } },
        { label: L('100%', '100%'), shortcut: '', run: () =>{  zoomAt(1, (stageRef.current?.clientWidth ?? 0) / 2, (stageRef.current?.clientHeight ?? 0) / 2) } },
        { label: L('图层面板', 'Layers panel'), shortcut: '', run: () =>{  setMobileLayers(value => !value) } },
        { label: L('键盘快捷键…', 'Keyboard shortcuts…'), shortcut: '?', run: () =>{  setHelpOpen(true) } },
      ],
    },
  ]

  const commands = [
    ...menus.flatMap(menuItem => menuItem.items.map(entry => ({
      group: menuItem.label,
      label: entry.label,
      shortcut: entry.shortcut,
      run: entry.run,
    }))),
    ...TOOL_IDS.map(id => ({
      group: L('工具', 'Tools'),
      label: L(TOOL_LABEL[id].zh, TOOL_LABEL[id].en),
      shortcut: '',
      run: () =>{  setTool(id) },
    })),
  ]
  const filteredCommands = commandOpen
    ? commands.filter(command => `${command.group} ${command.label}`.toLowerCase().includes(commandQuery.trim().toLowerCase()))
    : []
  // 高亮项：方向键移动，指针悬停同步；列表变化（筛选结果变短）时收敛到有效范围。
  const activeCommand = filteredCommands.length === 0 ? 0 : Math.min(commandIndex, filteredCommands.length - 1)
  // 查询词一变就回到第一条，避免高亮停在旧结果的位置。
  useEffect(() => { setCommandIndex(0) }, [commandQuery])
  // AI 搜索：当前工具被筛掉时切到第一条匹配，面板不会继续显示看不见的工具。
  useEffect(() => {
    const visible = groupedAiTools(aiToolQuery).flatMap(group => group.tools)
    if (visible.length === 0) return
    const first = visible[0]
    if (first !== undefined && !visible.some(item => item.id === aiTool)) setAiTool(first.id)
  }, [aiTool, aiToolQuery])

  const selectionMaskControls = (
    <>
      <label className={styles.option}>{L('羽化', 'Feather')}
        <input
          className={styles.numberInput}
          type="number"
          min={0}
          max={50}
          value={maskFeather}
          onChange={(event) =>{  setMaskFeather(clamp(Number(event.target.value), 0, 50)) }}
        />
      </label>
      <label className={styles.option}>{L('扩展', 'Shift')}
        <input
          className={styles.numberInput}
          type="number"
          min={-30}
          max={30}
          value={selectionShift}
          onChange={(event) =>{  setSelectionShift(clamp(Number(event.target.value), -30, 30)) }}
        />
      </label>
      <label className={styles.option}>{L('对比', 'Contrast')}
        <input
          className={styles.numberInput}
          type="number"
          min={-100}
          max={100}
          value={selectionContrast}
          onChange={(event) =>{  setSelectionContrast(clamp(Number(event.target.value), -100, 100)) }}
        />
      </label>
      <label className={styles.option}>{L('密度', 'Density')}
        <input
          className={styles.numberInput}
          type="number"
          min={0}
          max={100}
          value={selectionDensity}
          onChange={(event) =>{  setSelectionDensity(clamp(Number(event.target.value), 0, 100)) }}
        />
      </label>
      <button type="button" className={styles.ghostButton} disabled={!selection || !activeLayer} onClick={selectionToMask}>
        {L('选区转蒙版', 'Selection to mask')}
      </button>
    </>
  )

  return (
    <div
      className={joinClasses(styles.editor, chromeHidden && styles.chromeHidden)}
      onDragOver={(event) =>{  event.preventDefault() }}
      onDrop={(event) => { event.preventDefault(); void loadFiles(event.dataTransfer.files) }}
    >
      {chromeHidden && (
        <button type="button" className={styles.exitChrome} onClick={() =>{  setChromeHidden(false) }} title="F">F</button>
      )}
      <header className={styles.topbar}>
        <button type="button" className={styles.back} onClick={onBack} title={T('Close AI image creation')} aria-label={T('Close AI image creation')}>←</button>
        <nav className={styles.menubar} data-editor-menu>
          {menus.map(item => (
            <div key={item.id} className={styles.menuWrap}>
              <button
                type="button"
                data-menu-id={item.id}
                className={joinClasses(styles.menuButton, menu === item.id && styles.menuButtonOpen)}
                onClick={(event) => {
                  if (menu === item.id) {
                    setMenu(null)
                    return
                  }
                  const rect = event.currentTarget.getBoundingClientRect()
                  setMenuAnchor({
                    left: Math.max(8, Math.min(rect.left, window.innerWidth - 226)),
                    top: rect.bottom + 6,
                  })
                  setMenu(item.id)
                }}
              >
                {item.label}
              </button>
              {menu === item.id && (
                <div className={styles.menuPopup} style={menuAnchor ? { left: menuAnchor.left, top: menuAnchor.top } : undefined}>
                  {item.items.map(entry => (
                    <button
                      key={entry.label}
                      type="button"
                      className={styles.menuItem}
                      onClick={() => { setMenu(null); entry.run() }}
                    >
                      <span>{entry.label}</span>
                      {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>
        <div className={styles.topActions}>
          <button type="button" className={styles.iconButton} onClick={undo} title={L('撤销', 'Undo')} aria-label={L('撤销', 'Undo')}>↶</button>
          <button type="button" className={styles.iconButton} onClick={redo} title={L('重做', 'Redo')} aria-label={L('重做', 'Redo')}>↷</button>
          <button
            type="button"
            className={styles.iconButton}
            onClick={() =>{  setHelpOpen(true) }}
            title={L('键盘快捷键 (?)', 'Keyboard shortcuts (?)')}
            aria-label={L('键盘快捷键', 'Keyboard shortcuts')}
            aria-haspopup="dialog"
          >
            ?
          </button>
          <button
            type="button"
            className={styles.mobileToggle}
            onClick={() =>{  setMobileLayers(value => !value) }}
            aria-expanded={mobileLayers}
            aria-controls="awbotdsh-editor-sidebar"
          >
            {L('图层', 'Layers')}
          </button>
        </div>
        {aiAgent === undefined ? null : <div className={agentStyles.headerSlot}>{aiAgent.aiAgentButton('media-image-editor')}</div>}
      </header>

      <div className={styles.tabbar}>
        {tabs.map(tab => (
          <div
            key={tab.id}
            role="button"
            tabIndex={0}
            className={joinClasses(styles.tab, tab.id === activeTabId && styles.tabActive)}
            onClick={() =>{  switchTab(tab.id) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                switchTab(tab.id)
              }
            }}
          >
            <span className={styles.tabName}>{tab.doc.name || L('未命名', 'Untitled')}</span>
            <button
              type="button"
              className={styles.tabClose}
              title={L('关闭标签', 'Close tab')}
              aria-label={`${L('关闭标签', 'Close tab')} ${tab.doc.name || L('未命名', 'Untitled')}`}
              onClick={(event) => { event.stopPropagation(); closeTab(tab.id) }}
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className={styles.tabAdd}
          title={L('新建标签', 'New tab')}
          aria-label={L('新建标签', 'New tab')}
          onClick={() => newTabFileRef.current?.click()}
        >
          ＋
        </button>
      </div>

      <div className={styles.optionsbar}>
        <strong>{L(TOOL_LABEL[tool].zh, TOOL_LABEL[tool].en)}</strong>
        {(tool === 'brush' || tool === 'eraser') && (
          <>
            <label className={styles.option}>{L('大小', 'Size')}
              <input type="range" min={1} max={200} value={brush.size} onChange={(event) =>{  setBrush({ ...brush, size: Number(event.target.value) }) }} />
              <span>{brush.size}px</span>
            </label>
            <label className={styles.option}>{L('不透明度', 'Opacity')}
              <input type="range" min={1} max={100} value={brush.opacity} onChange={(event) =>{  setBrush({ ...brush, opacity: Number(event.target.value) }) }} />
              <span>{brush.opacity}%</span>
            </label>
            <label className={styles.option}>{L('硬度', 'Hardness')}
              <input type="range" min={0} max={100} value={brush.hardness} onChange={(event) =>{  setBrush({ ...brush, hardness: Number(event.target.value) }) }} />
              <span>{brush.hardness}%</span>
            </label>
            <label className={styles.option}>{L('平滑', 'Smoothing')}
              <input type="range" min={0} max={100} value={brush.smoothing} onChange={(event) =>{  setBrush({ ...brush, smoothing: Number(event.target.value) }) }} />
              <span>{brush.smoothing}%</span>
            </label>
            <input className={styles.colorInput} type="color" value={brush.color} onChange={(event) =>{  setBrush({ ...brush, color: event.target.value }) }} title={L('颜色', 'Color')} />
            {editingMask && (
              <span className={styles.optionHint}>{L('正在编辑蒙版：画笔显示，橡皮隐藏', 'Editing mask: brush reveals, eraser hides')}</span>
            )}
          </>
        )}
        {tool === 'move' && activeLayer && (
          <>
            <label className={styles.option}>X
              <input className={styles.numberInput} type="number" value={Math.round(activeLayer.x)} onChange={(event) =>{  patchLayer(activeLayer.id, layer => ({ ...layer, x: Number(event.target.value) })) }} />
            </label>
            <label className={styles.option}>Y
              <input className={styles.numberInput} type="number" value={Math.round(activeLayer.y)} onChange={(event) =>{  patchLayer(activeLayer.id, layer => ({ ...layer, y: Number(event.target.value) })) }} />
            </label>
          </>
        )}
        {tool === 'zoom' && (
          <>
            <button type="button" className={styles.smallButton} aria-label={L('缩小', 'Zoom out')} onClick={() =>{  zoomAt(editorStore.getView().zoom * 0.8, (stageRef.current?.clientWidth ?? 0) / 2, (stageRef.current?.clientHeight ?? 0) / 2) }}>−</button>
            <span className={styles.zoomText}>{zoomPercent}</span>
            <button type="button" className={styles.smallButton} aria-label={L('放大', 'Zoom in')} onClick={() =>{  zoomAt(editorStore.getView().zoom * 1.25, (stageRef.current?.clientWidth ?? 0) / 2, (stageRef.current?.clientHeight ?? 0) / 2) }}>+</button>
            <button type="button" className={styles.ghostButton} onClick={() =>{  fitView(editorStore.getDocument()) }}>{L('适合窗口', 'Fit')}</button>
          </>
        )}
        {tool === 'clone' && (
          <>
            <label className={styles.option}>{L('大小', 'Size')}
              <input type="range" min={1} max={200} value={brush.size} onChange={(event) =>{  setBrush({ ...brush, size: Number(event.target.value) }) }} />
              <span>{brush.size}px</span>
            </label>
            <label className={styles.option}>{L('不透明度', 'Opacity')}
              <input type="range" min={1} max={100} value={brush.opacity} onChange={(event) =>{  setBrush({ ...brush, opacity: Number(event.target.value) }) }} />
              <span>{brush.opacity}%</span>
            </label>
            <label className={styles.modalCheck}>
              <input
                type="checkbox"
                checked={cloneAligned}
                onChange={(event) => {
                  setCloneAligned(event.target.checked)
                  cloneAlignedOffsetRef.current = null
                }}
              />
              {L('对齐', 'Aligned')}
            </label>
            <span className={styles.optionHint}>
              {cloneSource
                ? `${L('源点', 'Source')} ${Math.round(cloneSource.x)}, ${Math.round(cloneSource.y)}`
                : L('按住 Alt 点击设置仿制源', 'Alt-click to set a clone source')}
            </span>
            <button
              type="button"
              className={styles.ghostButton}
              disabled={!cloneSource}
              onClick={() => {
                setCloneSourceState(null)
                cloneAlignedOffsetRef.current = null
              }}
            >
              {L('清除源点', 'Clear source')}
            </button>
          </>
        )}
        {tool === 'blur' && (
          <>
            <label className={styles.option}>{L('大小', 'Size')}
              <input type="range" min={1} max={200} value={brush.size} onChange={(event) =>{  setBrush({ ...brush, size: Number(event.target.value) }) }} />
              <span>{brush.size}px</span>
            </label>
            <label className={styles.option}>{L('强度', 'Strength')}
              <input type="range" min={1} max={100} value={brush.opacity} onChange={(event) =>{  setBrush({ ...brush, opacity: Number(event.target.value) }) }} />
              <span>{brush.opacity}%</span>
            </label>
            <span className={styles.optionHint}>{L('在绘画图层上拖动模糊', 'Drag on a paint layer to blur')}</span>
          </>
        )}
        {tool === 'heal' && (
          <>
            <label className={styles.option}>{L('大小', 'Size')}
              <input type="range" min={2} max={200} value={brush.size} onChange={(event) =>{  setBrush({ ...brush, size: Number(event.target.value) }) }} />
              <span>{brush.size}px</span>
            </label>
            <label className={styles.option}>{L('强度', 'Strength')}
              <input type="range" min={1} max={100} value={brush.opacity} onChange={(event) =>{  setBrush({ ...brush, opacity: Number(event.target.value) }) }} />
              <span>{brush.opacity}%</span>
            </label>
            <span className={styles.optionHint}>{L('在污点上拖动，自动取样周围颜色修补', 'Drag over a blemish to heal from surrounding color')}</span>
          </>
        )}
        {tool === 'gradient' && (
          <>
            <span className={styles.option}>{L('类型', 'Type')}
              <button
                type="button"
                className={gradientType === 'linear' ? styles.primaryButton : styles.ghostButton}
                onClick={() =>{  setGradientType('linear') }}
              >
                {L('线性', 'Linear')}
              </button>
              <button
                type="button"
                className={gradientType === 'radial' ? styles.primaryButton : styles.ghostButton}
                onClick={() =>{  setGradientType('radial') }}
              >
                {L('径向', 'Radial')}
              </button>
            </span>
            <label className={styles.option}>{L('起始', 'From')}
              <input className={styles.colorInput} type="color" value={gradientColors.from} onChange={(event) =>{  setGradientColors({ ...gradientColors, from: event.target.value }) }} />
            </label>
            <label className={styles.option}>{L('结束', 'To')}
              <input className={styles.colorInput} type="color" value={gradientColors.to} onChange={(event) =>{  setGradientColors({ ...gradientColors, to: event.target.value }) }} />
            </label>
            <button
              type="button"
              className={styles.ghostButton}
              onClick={() =>{  setGradientColors({ from: gradientColors.to, to: gradientColors.from }) }}
            >
              {L('交换', 'Swap')}
            </button>
            <span className={styles.optionHint}>{L('在画布上拖拽绘制渐变', 'Drag on the canvas to draw a gradient')}</span>
          </>
        )}
        {tool === 'pen' && (
          <>
            <span className={styles.optionHint}>{`${penDraft.length} ${L('个路径点；点击起点闭合', 'path points; click the first point to close')}`}</span>
            {penDraft.length === 0 && activeLayer?.kind === 'path' && (
              <span className={styles.optionHint}>{`${activeLayer.nodes.length} ${L('个锚点；拖动锚点编辑，双击删除', 'anchors; drag to edit, double-click to remove')}`}</span>
            )}
            <button type="button" className={styles.ghostButton} disabled={penDraft.length < 2} onClick={() =>{  commitPen(false) }}>{L('完成路径', 'Finish path')}</button>
            <button type="button" className={styles.ghostButton} disabled={penDraft.length < 3} onClick={() =>{  commitPen(true) }}>{L('闭合路径', 'Close path')}</button>
            <button type="button" className={styles.ghostButton} disabled={penDraft.length === 0} onClick={clearPenDraft}>{L('取消', 'Cancel')}</button>
          </>
        )}
        {tool === 'text' && (
          <span className={styles.optionHint}>{L('点击画布放置文字，确认后栅格化到绘画图层', 'Click the canvas to place text; it rasterizes onto a paint layer')}</span>
        )}
        {tool === 'wand' && (
          <>
            <label className={styles.option}>{L('容差', 'Tolerance')}
              <input type="range" min={0} max={255} value={wandTolerance} onChange={(event) =>{  setWandTolerance(Number(event.target.value)) }} />
              <span>{wandTolerance}</span>
            </label>
            <label className={styles.modalCheck}>
              <input type="checkbox" checked={wandContiguous} onChange={(event) =>{  setWandContiguous(event.target.checked) }} />
              {L('连续', 'Contiguous')}
            </label>
            <span className={styles.optionHint}>
              {selection
                ? L('已建立选区', 'Selection ready')
                : L('点击画布按颜色建立选区', 'Click the canvas to select by color')}
            </span>
            <button type="button" className={styles.ghostButton} onClick={selectAll}>{L('全选', 'Select all')}</button>
            <button type="button" className={styles.ghostButton} disabled={!selection} onClick={() =>{  setSelectionState(null) }}>
              {L('取消选择', 'Deselect')}
            </button>
            {selectionMaskControls}
          </>
        )}
        {tool === 'lasso' && (
          <>
            <span className={styles.optionHint}>
              {selection && 'points' in selection
                ? `${selection.points.length} ${L('个点', 'points')}`
                : L('在画布上拖拽绘制套索', 'Drag on the canvas to draw a lasso')}
            </span>
            <button type="button" className={styles.ghostButton} onClick={selectAll}>{L('全选', 'Select all')}</button>
            <button type="button" className={styles.ghostButton} disabled={!selection} onClick={() =>{  setSelectionState(null) }}>
              {L('取消选择', 'Deselect')}
            </button>
            {selectionMaskControls}
          </>
        )}
        {tool === 'shape' && (
          <>
            <span className={styles.option}>{L('形状', 'Shape')}
              <button
                type="button"
                className={shapeKind === 'rect' ? styles.primaryButton : styles.ghostButton}
                onClick={() =>{  setShapeKind('rect') }}
              >
                {L('矩形', 'Rect')}
              </button>
              <button
                type="button"
                className={shapeKind === 'ellipse' ? styles.primaryButton : styles.ghostButton}
                onClick={() =>{  setShapeKind('ellipse') }}
              >
                {L('椭圆', 'Ellipse')}
              </button>
              <button
                type="button"
                className={shapeKind === 'line' ? styles.primaryButton : styles.ghostButton}
                onClick={() =>{  setShapeKind('line') }}
              >
                {L('直线', 'Line')}
              </button>
            </span>
            {shapeKind !== 'line' && (
              <label className={styles.option}>{L('填充', 'Fill')}
                <input className={styles.colorInput} type="color" value={shapeColor} onChange={(event) =>{  setShapeColor(event.target.value) }} />
              </label>
            )}
            <span className={styles.optionHint}>{L('在画布上拖拽绘制', 'Drag on the canvas to draw')}</span>
          </>
        )}
        {tool === 'marquee' && (
          <>
            <span className={styles.option}>{L('形状', 'Shape')}
              <button
                type="button"
                className={marqueeShape === 'rect' ? styles.primaryButton : styles.ghostButton}
                onClick={() =>{  setMarqueeShape('rect') }}
              >
                {L('矩形', 'Rect')}
              </button>
              <button
                type="button"
                className={marqueeShape === 'ellipse' ? styles.primaryButton : styles.ghostButton}
                onClick={() =>{  setMarqueeShape('ellipse') }}
              >
                {L('椭圆', 'Ellipse')}
              </button>
            </span>
            <span className={styles.optionHint}>
              {selectionSize && selectionSize.width > 0.5 && selectionSize.height > 0.5
                ? `${Math.round(selectionSize.width)} × ${Math.round(selectionSize.height)} px`
                : L('拖拽建立选区', 'Drag to select')}
            </span>
            <button type="button" className={styles.ghostButton} onClick={selectAll}>{L('全选', 'Select all')}</button>
            <button type="button" className={styles.ghostButton} disabled={!selection} onClick={() =>{  setSelectionState(null) }}>
              {L('取消选择', 'Deselect')}
            </button>
            {selectionMaskControls}
          </>
        )}
        {tool === 'crop' && (
          <>
            <span className={styles.optionHint}>
              {crop && crop.width > 0.5 && crop.height > 0.5
                ? `${Math.round(crop.width)} × ${Math.round(crop.height)} px`
                : L('在画布上拖拽选择裁剪区域', 'Drag on the canvas to choose a crop')}
            </span>
            <label className={styles.option}>{L('比例', 'Aspect')}
              <select
                className={styles.optionSelect}
                value={cropAspect}
                onChange={(event) =>{  setCropAspect(event.target.value as CropAspect) }}
              >
                {CROP_ASPECTS.map(item => <option key={item.id} value={item.id}>{L(item.zh, item.en)}</option>)}
              </select>
            </label>
            <button type="button" className={styles.primaryButton} disabled={!crop || crop.width < 1 || crop.height < 1} onClick={applyCrop}>
              {L('应用裁剪', 'Apply crop')}
            </button>
            <button type="button" className={styles.ghostButton} disabled={!crop} onClick={() =>{  setCropState(null) }}>
              {L('取消', 'Cancel')}
            </button>
          </>
        )}
        {['marquee', 'lasso', 'wand'].includes(tool) && (
          <span className={styles.optionHint}>
            {L('Shift 加选 · Alt 减选 · Shift+Alt 交集', 'Shift add · Alt subtract · Shift+Alt intersect')}
          </span>
        )}
        {!['brush', 'eraser', 'move', 'zoom', 'crop', 'marquee', 'lasso', 'wand', 'shape', 'text', 'gradient', 'clone', 'blur'].includes(tool) && (
          <span className={styles.optionHint}>{L(TOOL_HINT[tool].zh, TOOL_HINT[tool].en)}</span>
        )}
        <span className={styles.spacer} />
        <span className={styles.zoomPill} title={L('当前缩放', 'Current zoom')}>{zoomPercent}</span>
      </div>

      <div className={styles.body}>
        <aside className={styles.toolrail}>
          {TOOL_IDS.map(id => (
            <button
              key={id}
              type="button"
              className={joinClasses(styles.toolButton, tool === id && styles.toolActive)}
              onClick={() =>{  setTool(id) }}
              title={L(TOOL_LABEL[id].zh, TOOL_LABEL[id].en)}
              aria-label={L(TOOL_LABEL[id].zh, TOOL_LABEL[id].en)}
            >
              <ToolIcon tool={id} />
            </button>
          ))}
          <div className={styles.railSpacer} />
          <div className={styles.swatches} title={L('前景色', 'Foreground color')}>
            <input type="color" value={brush.color} onChange={(event) =>{  setBrush({ ...brush, color: event.target.value }) }} />
            <span style={{ background: brush.color }} />
          </div>
        </aside>

        <main className={styles.stageWrap} ref={stageRef}>
          <canvas
            ref={canvasRef}
            className={joinClasses(styles.canvas, tool === 'hand' && styles.canvasHand, tool === 'zoom' && styles.canvasZoom)}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onDoubleClick={onCanvasDoubleClick}
            onWheel={onWheel}
          />
          {!doc && (
            <div className={styles.empty}>
              <div className={styles.emptyCard}>
                <div className={styles.emptyIcon}>◧</div>
                <h2>{T('Start AI image creation')}</h2>
                <p>{T('Open an image or drop one onto the canvas. Layers, masks, color, export and AI image tools live here.')}</p>
                <button type="button" className={styles.primaryButton} onClick={openFile}>{L('打开图片 / PSD', 'Open image / PSD')}</button>
                <span className={styles.emptyHint}>{L('支持 PNG / JPEG / WebP / GIF 首帧', 'PNG / JPEG / WebP / GIF first frame')}</span>
              </div>
            </div>
          )}
          {panel && activeLayer && (
            <div className={styles.floatingPanel}>
              <div className={styles.panelHead}>
                <strong>
                  {panel === 'hue'
                    ? L('色相 / 饱和度', 'Hue / Saturation')
                    : panel === 'levels'
                      ? L('色阶', 'Levels')
                      : panel === 'curves'
                        ? L('曲线', 'Curves')
                        : panel === 'effects'
                          ? L('特效', 'Effects')
                          : panel === 'balance'
                            ? L('色彩平衡', 'Color balance')
                            : L('曝光 / 细节', 'Exposure / Detail')}
                </strong>
                <button type="button" className={styles.smallButton} onClick={() =>{  setPanel(null) }} aria-label={L('关闭面板', 'Close panel')}>×</button>
              </div>
              {panel === 'hue' ? (
                <>
                  <SliderRow label={L('色相', 'Hue')} min={-180} max={180} value={activeAdjustments.hue} onChange={changeHue} />
                  <SliderRow label={L('饱和度', 'Saturation')} min={0} max={200} value={activeAdjustments.saturation} onChange={changeSaturation} />
                  <SliderRow label={L('明度', 'Lightness')} min={0} max={200} value={activeAdjustments.brightness} onChange={changeBrightness} />
                </>
              ) : panel === 'levels' ? (
                <>
                  <SliderRow label={L('输入黑', 'Input black')} min={0} max={255} value={activeLevels.inBlack} onChange={changeLevelsInBlack} />
                  <SliderRow label={L('输入白', 'Input white')} min={0} max={255} value={activeLevels.inWhite} onChange={changeLevelsInWhite} />
                  <SliderRow label={L('伽马', 'Gamma')} min={0.1} max={3} step={0.1} value={activeLevels.gamma} display={formatFixed1} onChange={changeLevelsGamma} />
                  <SliderRow label={L('输出黑', 'Output black')} min={0} max={255} value={activeLevels.outBlack} onChange={changeLevelsOutBlack} />
                  <SliderRow label={L('输出白', 'Output white')} min={0} max={255} value={activeLevels.outWhite} onChange={changeLevelsOutWhite} />
                </>
              ) : panel === 'curves' ? (
                <>
                  <div className={styles.channelButtons}>
                    {(['rgb', 'r', 'g', 'b'] as const).map(channel => (
                      <button
                        key={channel}
                        type="button"
                        className={curveChannel === channel ? styles.primaryButton : styles.ghostButton}
                        onClick={() =>{  setCurveChannel(channel) }}
                      >
                        {channel === 'rgb' ? L('RGB', 'RGB') : channel.toUpperCase()}
                      </button>
                    ))}
                  </div>
                  <div className={styles.channelButtons}>
                    {CURVE_PRESETS.map(preset => (
                      <button
                        key={preset.id}
                        type="button"
                        className={styles.ghostButton}
                        onClick={() =>{  updateAdjustments({
                          curves: { ...activeCurves, [curveChannel]: preset.points.map(point => ({ ...point })) },
                        }) }}
                      >
                        {L(preset.zh, preset.en)}
                      </button>
                    ))}
                  </div>
                  <CurveEditor
                    points={withCurveEndpoints(activeCurves[curveChannel])}
                    onChange={changeCurvePoints}
                  />
                  <p className={styles.modalHint}>
                    {L('拖拽控制点；双击删除；点击空白添加。', 'Drag points; double-click to remove; click empty space to add.')}
                  </p>
                </>
              ) : panel === 'effects' ? (
                <>
                  <SliderRow label={L('噪点', 'Noise')} min={0} max={100} value={activeAdjustments.noise} onChange={changeNoise} />
                  <SliderRow label={L('暗角', 'Vignette')} min={0} max={100} value={activeAdjustments.vignette} onChange={changeVignette} />
                  <SliderRow label={L('暗角半径', 'Vignette radius')} min={0.1} max={1} step={0.05} value={activeAdjustments.vignetteRadius} display={formatFixed2} onChange={changeVignetteRadius} />
                  <SliderRow label={L('扫描线间距', 'Scanline gap')} min={1} max={20} value={activeAdjustments.scanlines.spacing} onChange={changeScanlineSpacing} />
                  <SliderRow label={L('扫描线不透明度', 'Scanline opacity')} min={0} max={100} value={activeAdjustments.scanlines.opacity} onChange={changeScanlineOpacity} />
                </>
              ) : panel === 'balance' ? (
                <>
                  <div className={styles.alignButtons}>
                    {(['shadows', 'midtones', 'highlights'] as const).map(range => (
                      <button
                        key={range}
                        type="button"
                        className={colorBalanceRange === range ? styles.primaryButton : styles.ghostButton}
                        onClick={() =>{  setColorBalanceRange(range) }}
                      >
                        {range === 'shadows' ? L('阴影', 'Shadows') : range === 'midtones' ? L('中间调', 'Midtones') : L('高光', 'Highlights')}
                      </button>
                    ))}
                  </div>
                  {(['r', 'g', 'b'] as const).map(channel => (
                    <SliderRow
                      key={channel}
                      label={channel.toUpperCase()}
                      min={-100}
                      max={100}
                      value={activeColorBalance[colorBalanceRange][channel]}
                      onChange={colorBalanceHandlers[channel]}
                    />
                  ))}
                  <label className={styles.modalCheck}>
                    <input
                      type="checkbox"
                      checked={activeColorBalance.preserveLuminosity}
                      onChange={(event) =>{  updateAdjustments({
                        colorBalance: { ...activeColorBalance, preserveLuminosity: event.target.checked },
                      }) }}
                    />
                    {L('保持明度', 'Preserve luminosity')}
                  </label>
                </>
              ) : (
                <>
                  <SliderRow label={L('亮度', 'Brightness')} min={0} max={200} value={activeAdjustments.brightness} onChange={changeBrightness} />
                  <SliderRow label={L('对比度', 'Contrast')} min={0} max={200} value={activeAdjustments.contrast} onChange={changeContrast} />
                  <SliderRow label={L('曝光', 'Exposure')} min={-5} max={5} step={0.1} value={activeAdjustments.exposure} display={formatFixed1} onChange={changeExposure} />
                  <SliderRow label={L('阴影', 'Shadows')} min={-100} max={100} value={activeAdjustments.shadows} onChange={changeShadows} />
                  <SliderRow label={L('高光', 'Highlights')} min={-100} max={100} value={activeAdjustments.highlights} onChange={changeHighlights} />
                  <SliderRow label={L('自然饱和度', 'Vibrance')} min={-100} max={100} value={activeAdjustments.vibrance} onChange={changeVibrance} />
                  <SliderRow label={L('锐化', 'Sharpen')} min={0} max={200} value={activeAdjustments.sharpen} onChange={changeSharpen} />
                  <SliderRow label={L('降噪', 'Denoise')} min={0} max={100} value={activeAdjustments.denoise} onChange={changeDenoise} />
                  {activeAdjustments.lut && (
                    <>
                      <SliderRow
                        label={L('LUT 强度', 'LUT strength')}
                        min={0}
                        max={100}
                        value={Math.round(activeAdjustments.lut.strength * 100)}
                        onChange={changeLutStrength}
                      />
                      <button type="button" className={styles.ghostButton} onClick={clearLut}>{L('清除 LUT', 'Clear LUT')}</button>
                    </>
                  )}
                </>
              )}
              <div className={styles.panelActions}>
                {panel === 'levels' && (
                  <button type="button" className={styles.ghostButton} onClick={autoLevels}>{L('自动', 'Auto')}</button>
                )}
                {panel === 'balance' && (
                  <button type="button" className={styles.ghostButton} onClick={autoWhiteBalance}>{L('自动白平衡', 'Auto WB')}</button>
                )}
                <button type="button" className={styles.ghostButton} onClick={resetAdjustments}>{L('重置', 'Reset')}</button>
                <button type="button" className={styles.ghostButton} onClick={cancelPanel}>{L('取消', 'Cancel')}</button>
                <button type="button" className={styles.primaryButton} onClick={() =>{  setPanel(null) }}>{L('确定', 'OK')}</button>
              </div>
            </div>
          )}
          {stylePanelOpen && activeLayer && (
            <div className={joinClasses(styles.floatingPanel, styles.stylePanel)}>
              <div className={styles.panelHead}>
                <strong>{L('图层样式', 'Layer style')}</strong>
                <button type="button" className={styles.smallButton} onClick={() =>{  setStylePanelOpen(false) }}>×</button>
              </div>
              <div className={styles.styleGroup}>
                <label className={styles.modalCheck}>
                  <input type="checkbox" checked={activeStyle.stroke.enabled} onChange={(event) =>{  updateStyle({ stroke: { ...activeStyle.stroke, enabled: event.target.checked } }) }} />
                  {L('描边', 'Stroke')}
                </label>
                <label className={styles.sliderRow}>
                  <span>{L('颜色', 'Color')}</span>
                  <input type="color" value={activeStyle.stroke.color} onChange={(event) =>{  updateStyle({ stroke: { ...activeStyle.stroke, color: event.target.value } }) }} />
                  <b>{activeStyle.stroke.color.toUpperCase()}</b>
                </label>
                <SliderRow label={L('大小', 'Size')} min={1} max={24} value={activeStyle.stroke.size} onChange={changeStrokeSize} />
                <SliderRow label={L('不透明度', 'Opacity')} min={0} max={100} value={activeStyle.stroke.opacity} onChange={changeStrokeOpacity} />
              </div>
              <div className={styles.styleGroup}>
                <label className={styles.modalCheck}>
                  <input type="checkbox" checked={activeStyle.dropShadow.enabled} onChange={(event) =>{  updateStyle({ dropShadow: { ...activeStyle.dropShadow, enabled: event.target.checked } }) }} />
                  {L('投影', 'Drop shadow')}
                </label>
                <label className={styles.sliderRow}>
                  <span>{L('颜色', 'Color')}</span>
                  <input type="color" value={activeStyle.dropShadow.color} onChange={(event) =>{  updateStyle({ dropShadow: { ...activeStyle.dropShadow, color: event.target.value } }) }} />
                  <b>{activeStyle.dropShadow.color.toUpperCase()}</b>
                </label>
                <SliderRow label={L('不透明度', 'Opacity')} min={0} max={100} value={activeStyle.dropShadow.opacity} onChange={changeDropShadowOpacity} />
                <SliderRow label={L('模糊', 'Blur')} min={0} max={60} value={activeStyle.dropShadow.blur} onChange={changeDropShadowBlur} />
                <SliderRow label={L('距离', 'Distance')} min={0} max={60} value={activeStyle.dropShadow.distance} onChange={changeDropShadowDistance} />
                <SliderRow label={L('角度', 'Angle')} min={0} max={360} value={activeStyle.dropShadow.angle} onChange={changeDropShadowAngle} />
              </div>
              <div className={styles.styleGroup}>
                <label className={styles.modalCheck}>
                  <input type="checkbox" checked={activeStyle.colorOverlay.enabled} onChange={(event) =>{  updateStyle({ colorOverlay: { ...activeStyle.colorOverlay, enabled: event.target.checked } }) }} />
                  {L('颜色叠加', 'Color overlay')}
                </label>
                <label className={styles.sliderRow}>
                  <span>{L('颜色', 'Color')}</span>
                  <input type="color" value={activeStyle.colorOverlay.color} onChange={(event) =>{  updateStyle({ colorOverlay: { ...activeStyle.colorOverlay, color: event.target.value } }) }} />
                  <b>{activeStyle.colorOverlay.color.toUpperCase()}</b>
                </label>
                <SliderRow label={L('不透明度', 'Opacity')} min={0} max={100} value={activeStyle.colorOverlay.opacity} onChange={changeColorOverlayOpacity} />
              </div>
              <div className={styles.styleGroup}>
                <label className={styles.modalCheck}>
                  <input type="checkbox" checked={activeStyle.gradientOverlay.enabled} onChange={(event) =>{  updateStyle({ gradientOverlay: { ...activeStyle.gradientOverlay, enabled: event.target.checked } }) }} />
                  {L('渐变叠加', 'Gradient overlay')}
                </label>
                <label className={styles.sliderRow}>
                  <span>{L('起始', 'From')}</span>
                  <input type="color" value={activeStyle.gradientOverlay.from} onChange={(event) =>{  updateStyle({ gradientOverlay: { ...activeStyle.gradientOverlay, from: event.target.value } }) }} />
                  <b>{activeStyle.gradientOverlay.from.toUpperCase()}</b>
                </label>
                <label className={styles.sliderRow}>
                  <span>{L('结束', 'To')}</span>
                  <input type="color" value={activeStyle.gradientOverlay.to} onChange={(event) =>{  updateStyle({ gradientOverlay: { ...activeStyle.gradientOverlay, to: event.target.value } }) }} />
                  <b>{activeStyle.gradientOverlay.to.toUpperCase()}</b>
                </label>
                <SliderRow label={L('角度', 'Angle')} min={0} max={360} value={activeStyle.gradientOverlay.angle} onChange={changeGradientOverlayAngle} />
                <SliderRow label={L('不透明度', 'Opacity')} min={0} max={100} value={activeStyle.gradientOverlay.opacity} onChange={changeGradientOverlayOpacity} />
              </div>
              <div className={styles.styleGroup}>
                <label className={styles.modalCheck}>
                  <input type="checkbox" checked={activeStyle.extra.bevel.enabled} onChange={(event) =>{  updateStyle({ extra: { ...activeStyle.extra, bevel: { ...activeStyle.extra.bevel, enabled: event.target.checked } } }) }} />
                  {L('斜面和浮雕', 'Bevel & emboss')}
                </label>
                <label className={styles.sliderRow}>
                  <span>{L('高光', 'Highlight')}</span>
                  <input type="color" value={activeStyle.extra.bevel.highlightColor} onChange={(event) =>{  updateStyle({ extra: { ...activeStyle.extra, bevel: { ...activeStyle.extra.bevel, highlightColor: event.target.value } } }) }} />
                  <b>{activeStyle.extra.bevel.highlightColor.toUpperCase()}</b>
                </label>
                <label className={styles.sliderRow}>
                  <span>{L('阴影', 'Shadow')}</span>
                  <input type="color" value={activeStyle.extra.bevel.shadowColor} onChange={(event) =>{  updateStyle({ extra: { ...activeStyle.extra, bevel: { ...activeStyle.extra.bevel, shadowColor: event.target.value } } }) }} />
                  <b>{activeStyle.extra.bevel.shadowColor.toUpperCase()}</b>
                </label>
                <SliderRow label={L('大小', 'Size')} min={0} max={60} value={activeStyle.extra.bevel.size} onChange={changeBevelSize} />
                <SliderRow label={L('深度', 'Depth')} min={0} max={10} value={activeStyle.extra.bevel.depth} onChange={changeBevelDepth} />
                <SliderRow label={L('角度', 'Angle')} min={0} max={360} value={activeStyle.extra.bevel.angle} onChange={changeBevelAngle} />
                <SliderRow label={L('不透明度', 'Opacity')} min={0} max={100} value={activeStyle.extra.bevel.opacity} onChange={changeBevelOpacity} />
              </div>
              <div className={styles.styleGroup}>
                <label className={styles.modalCheck}>
                  <input type="checkbox" checked={activeStyle.extra.satin.enabled} onChange={(event) =>{  updateStyle({ extra: { ...activeStyle.extra, satin: { ...activeStyle.extra.satin, enabled: event.target.checked } } }) }} />
                  {L('光泽', 'Satin')}
                </label>
                <label className={styles.sliderRow}>
                  <span>{L('颜色', 'Color')}</span>
                  <input type="color" value={activeStyle.extra.satin.color} onChange={(event) =>{  updateStyle({ extra: { ...activeStyle.extra, satin: { ...activeStyle.extra.satin, color: event.target.value } } }) }} />
                  <b>{activeStyle.extra.satin.color.toUpperCase()}</b>
                </label>
                <SliderRow label={L('不透明度', 'Opacity')} min={0} max={100} value={activeStyle.extra.satin.opacity} onChange={changeSatinOpacity} />
                <SliderRow label={L('距离', 'Distance')} min={0} max={60} value={activeStyle.extra.satin.distance} onChange={changeSatinDistance} />
                <SliderRow label={L('角度', 'Angle')} min={0} max={360} value={activeStyle.extra.satin.angle} onChange={changeSatinAngle} />
                <SliderRow label={L('大小', 'Size')} min={0} max={60} value={activeStyle.extra.satin.size} onChange={changeSatinSize} />
              </div>
              <div className={styles.styleGroup}>
                <label className={styles.modalCheck}>
                  <input type="checkbox" checked={activeStyle.outerGlow.enabled} onChange={(event) =>{  updateStyle({ outerGlow: { ...activeStyle.outerGlow, enabled: event.target.checked } }) }} />
                  {L('外发光', 'Outer glow')}
                </label>
                <label className={styles.sliderRow}>
                  <span>{L('颜色', 'Color')}</span>
                  <input type="color" value={activeStyle.outerGlow.color} onChange={(event) =>{  updateStyle({ outerGlow: { ...activeStyle.outerGlow, color: event.target.value } }) }} />
                  <b>{activeStyle.outerGlow.color.toUpperCase()}</b>
                </label>
                <SliderRow label={L('不透明度', 'Opacity')} min={0} max={100} value={activeStyle.outerGlow.opacity} onChange={changeOuterGlowOpacity} />
                <SliderRow label={L('模糊', 'Blur')} min={0} max={60} value={activeStyle.outerGlow.blur} onChange={changeOuterGlowBlur} />
              </div>
              <div className={styles.styleGroup}>
                <label className={styles.modalCheck}>
                  <input type="checkbox" checked={activeStyle.innerShadow.enabled} onChange={(event) =>{  updateStyle({ innerShadow: { ...activeStyle.innerShadow, enabled: event.target.checked } }) }} />
                  {L('内阴影', 'Inner shadow')}
                </label>
                <label className={styles.sliderRow}>
                  <span>{L('颜色', 'Color')}</span>
                  <input type="color" value={activeStyle.innerShadow.color} onChange={(event) =>{  updateStyle({ innerShadow: { ...activeStyle.innerShadow, color: event.target.value } }) }} />
                  <b>{activeStyle.innerShadow.color.toUpperCase()}</b>
                </label>
                <SliderRow label={L('不透明度', 'Opacity')} min={0} max={100} value={activeStyle.innerShadow.opacity} onChange={changeInnerShadowOpacity} />
                <SliderRow label={L('模糊', 'Blur')} min={0} max={60} value={activeStyle.innerShadow.blur} onChange={changeInnerShadowBlur} />
                <SliderRow label={L('距离', 'Distance')} min={0} max={40} value={activeStyle.innerShadow.distance} onChange={changeInnerShadowDistance} />
                <SliderRow label={L('角度', 'Angle')} min={0} max={360} value={activeStyle.innerShadow.angle} onChange={changeInnerShadowAngle} />
              </div>
              <div className={styles.styleGroup}>
                <label className={styles.modalCheck}>
                  <input type="checkbox" checked={activeStyle.innerGlow.enabled} onChange={(event) =>{  updateStyle({ innerGlow: { ...activeStyle.innerGlow, enabled: event.target.checked } }) }} />
                  {L('内发光', 'Inner glow')}
                </label>
                <label className={styles.sliderRow}>
                  <span>{L('颜色', 'Color')}</span>
                  <input type="color" value={activeStyle.innerGlow.color} onChange={(event) =>{  updateStyle({ innerGlow: { ...activeStyle.innerGlow, color: event.target.value } }) }} />
                  <b>{activeStyle.innerGlow.color.toUpperCase()}</b>
                </label>
                <SliderRow label={L('不透明度', 'Opacity')} min={0} max={100} value={activeStyle.innerGlow.opacity} onChange={changeInnerGlowOpacity} />
                <SliderRow label={L('模糊', 'Blur')} min={0} max={60} value={activeStyle.innerGlow.blur} onChange={changeInnerGlowBlur} />
              </div>
            </div>
          )}
          {textDraft && (
            <div className={styles.floatingPanel}>
              <div className={styles.panelHead}>
                <strong>{textDraft.layerId ? L('编辑文字', 'Edit text') : L('添加文字', 'Add text')}</strong>
                <button type="button" className={styles.smallButton} onClick={() =>{  setTextDraft(null) }}>×</button>
              </div>
              <textarea
                className={styles.textInput}
                autoFocus
                value={textDraft.value}
                onChange={(event) =>{  setTextDraft({ ...textDraft, value: event.target.value }) }}
                placeholder={L('输入文字，可换行', 'Type text; line breaks allowed')}
              />
              <label className={styles.modalRow}>
                <span>{L('字体', 'Font')}</span>
                <select
                  className={styles.textSelect}
                  value={textDraft.font}
                  onChange={(event) =>{  setTextDraft({ ...textDraft, font: event.target.value }) }}
                >
                  {TEXT_FONTS.map(font => <option key={font.id} value={font.css}>{L(font.zh, font.en)}</option>)}
                </select>
              </label>
              <div className={styles.alignButtons}>
                {(['left', 'center', 'right'] as const).map(align => (
                  <button
                    key={align}
                    type="button"
                    className={textDraft.align === align ? styles.primaryButton : styles.ghostButton}
                    onClick={() =>{  setTextDraft({ ...textDraft, align }) }}
                  >
                    {align === 'left' ? L('左对齐', 'Left') : align === 'center' ? L('居中', 'Center') : L('右对齐', 'Right')}
                  </button>
                ))}
              </div>
              <label className={styles.modalRow}>
                <span>{L('宽度', 'Width')}</span>
                <input
                  type="number"
                  min={0}
                  max={20000}
                  value={textDraft.maxWidth}
                  onChange={(event) =>{  setTextDraft({ ...textDraft, maxWidth: Number(event.target.value) }) }}
                />
              </label>
              <p className={styles.modalHint}>{L('宽度 0 表示不自动换行。', 'Width 0 means no auto wrap.')}</p>
              <SliderRow
                label={L('字号', 'Size')}
                min={8}
                max={160}
                value={textDraft.size}
                onChange={changeTextSize}
              />
              <SliderRow
                label={L('行距', 'Leading')}
                min={0}
                max={120}
                value={textDraft.leading}
                onChange={changeTextLeading}
              />
              <SliderRow
                label={L('字距', 'Tracking')}
                min={-10}
                max={40}
                value={textDraft.tracking}
                onChange={changeTextTracking}
              />
              <label className={styles.sliderRow}>
                <span>{L('颜色', 'Color')}</span>
                <input type="color" value={textDraft.color} onChange={(event) =>{  setTextDraft({ ...textDraft, color: event.target.value }) }} />
                <b>{textDraft.color.toUpperCase()}</b>
              </label>
              <div className={styles.panelActions}>
                {textDraft.layerId && (
                  <button
                    type="button"
                    className={styles.ghostButton}
                    onClick={() =>{  setTextDraft({ ...textDraft, layerId: '', value: '' }) }}
                  >
                    {L('新建', 'New')}
                  </button>
                )}
                <button type="button" className={styles.ghostButton} onClick={() =>{  setTextDraft(null) }}>{L('取消', 'Cancel')}</button>
                <button type="button" className={styles.primaryButton} onClick={applyText}>
                  {textDraft.layerId ? L('更新文字', 'Update text') : L('添加文字', 'Add text')}
                </button>
              </div>
            </div>
          )}
          {imageDialog && (
            <div className={styles.modalMask}>
              <div className={styles.modal}>
                <div className={styles.modalHead}>
                  <strong>{L('图像大小', 'Image size')}</strong>
                  <button type="button" className={styles.smallButton} onClick={() =>{  setImageDialog(null) }}>×</button>
                </div>
                <div className={styles.modalBody}>
                  <label className={styles.modalRow}>
                    <span>{L('宽度', 'Width')}</span>
                    <input
                      type="number"
                      min={1}
                      max={20000}
                      value={imageDialog.width}
                      onChange={(event) => {
                        const width = Number(event.target.value)
                        const next = { ...imageDialog, width }
                        if (imageDialog.keepRatio && doc) next.height = Math.max(1, Math.round(width * doc.height / doc.width))
                        setImageDialog(next)
                      }}
                    />
                  </label>
                  <label className={styles.modalRow}>
                    <span>{L('高度', 'Height')}</span>
                    <input
                      type="number"
                      min={1}
                      max={20000}
                      value={imageDialog.height}
                      onChange={(event) => {
                        const height = Number(event.target.value)
                        const next = { ...imageDialog, height }
                        if (imageDialog.keepRatio && doc) next.width = Math.max(1, Math.round(height * doc.width / doc.height))
                        setImageDialog(next)
                      }}
                    />
                  </label>
                  <label className={styles.modalCheck}>
                    <input
                      type="checkbox"
                      checked={imageDialog.keepRatio}
                      onChange={(event) => {
                        const keepRatio = event.target.checked
                        const height = keepRatio && doc
                          ? Math.max(1, Math.round(imageDialog.width * doc.height / doc.width))
                          : imageDialog.height
                        setImageDialog({ ...imageDialog, keepRatio, height })
                      }}
                    />
                    {L('保持比例', 'Keep aspect ratio')}
                  </label>
                  <p className={styles.modalHint}>{L('会重采样所有图层；完成后仍可撤销。', 'Resamples every layer; the result stays undoable.')}</p>
                </div>
                <div className={styles.modalActions}>
                  <button type="button" className={styles.ghostButton} onClick={() =>{  setImageDialog(null) }}>{L('取消', 'Cancel')}</button>
                  <button type="button" className={styles.primaryButton} onClick={applyImageSize}>{L('应用', 'Apply')}</button>
                </div>
              </div>
            </div>
          )}
          {canvasDialog && (
            <div className={styles.modalMask}>
              <div className={styles.modal}>
                <div className={styles.modalHead}>
                  <strong>{L('画布大小', 'Canvas size')}</strong>
                  <button type="button" className={styles.smallButton} onClick={() =>{  setCanvasDialog(null) }}>×</button>
                </div>
                <div className={styles.modalBody}>
                  <label className={styles.modalRow}>
                    <span>{L('宽度', 'Width')}</span>
                    <input
                      type="number"
                      min={1}
                      max={20000}
                      value={canvasDialog.width}
                      onChange={(event) =>{  setCanvasDialog({ ...canvasDialog, width: Number(event.target.value) }) }}
                    />
                  </label>
                  <label className={styles.modalRow}>
                    <span>{L('高度', 'Height')}</span>
                    <input
                      type="number"
                      min={1}
                      max={20000}
                      value={canvasDialog.height}
                      onChange={(event) =>{  setCanvasDialog({ ...canvasDialog, height: Number(event.target.value) }) }}
                    />
                  </label>
                  <div className={styles.anchorBlock}>
                    <span>{L('锚点', 'Anchor')}</span>
                    <div className={styles.anchorGrid}>
                      {CANVAS_ANCHORS.map(anchor => (
                        <button
                          key={anchor.id}
                          type="button"
                          className={canvasDialog.anchor === anchor.id ? styles.anchorActive : undefined}
                          onClick={() =>{  setCanvasDialog({ ...canvasDialog, anchor: anchor.id }) }}
                          aria-label={anchor.id}
                        >
                          {anchor.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className={styles.modalHint}>
                    {L(
                      `当前 ${doc?.width ?? 0} × ${doc?.height ?? 0} px；画布外的内容会被裁掉。`,
                      `Current ${doc?.width ?? 0} × ${doc?.height ?? 0} px; content outside the canvas is clipped.`,
                    )}
                  </p>
                </div>
                <div className={styles.modalActions}>
                  <button type="button" className={styles.ghostButton} onClick={() =>{  setCanvasDialog(null) }}>{L('取消', 'Cancel')}</button>
                  <button type="button" className={styles.primaryButton} onClick={applyCanvasSize}>{L('应用', 'Apply')}</button>
                </div>
              </div>
            </div>
          )}
          {toast && <div className={styles.toast}>{toast}</div>}
        </main>

        <aside id="awbotdsh-editor-sidebar" className={joinClasses(styles.rightbar, mobileLayers && styles.rightbarOpen)} aria-label={L('图层与工具面板', 'Layers and tools')}>
          <button
            type="button"
            className={styles.rightbarClose}
            aria-label={L('关闭侧栏', 'Close sidebar')}
            onClick={() =>{  setMobileLayers(false) }}
          >
            ×
          </button>
          <section className={styles.panelSection}>
            <div className={styles.sectionHead}>
              <strong>{L('图层', 'Layers')}</strong>
              <span>{doc?.layers.length ?? 0}</span>
            </div>
            <div className={styles.layerTools}>
              <button type="button" className={styles.smallButton} onClick={addPaintLayer} title={L('新建绘画图层', 'New paint layer')} aria-label={L('新建绘画图层', 'New paint layer')}>＋</button>
              <button type="button" className={styles.smallButton} onClick={addAdjustmentLayer} title={L('新建调整图层', 'New adjustment layer')} aria-label={L('新建调整图层', 'New adjustment layer')}>ƒ</button>
              <button type="button" className={styles.smallButton} onClick={addImageLayer} title={L('从图片新建图层', 'Layer from image')} aria-label={L('从图片新建图层', 'Layer from image')}>▣</button>
              <button type="button" className={styles.smallButton} onClick={duplicateLayer} title={L('复制图层', 'Duplicate')} aria-label={L('复制图层', 'Duplicate layer')}>⧉</button>
              <button type="button" className={styles.smallButton} onClick={deleteLayer} title={L('删除图层', 'Delete')} aria-label={L('删除图层', 'Delete layer')}>−</button>
              <button type="button" className={styles.smallButton} onClick={() =>{  moveLayer(1) }} title={L('上移', 'Up')} aria-label={L('上移图层', 'Move layer up')}>↑</button>
              <button type="button" className={styles.smallButton} onClick={() =>{  moveLayer(-1) }} title={L('下移', 'Down')} aria-label={L('下移图层', 'Move layer down')}>↓</button>
              <button type="button" className={styles.smallButton} onClick={addMask} title={L('添加蒙版', 'Add mask')} aria-label={L('添加蒙版', 'Add mask')}>◐</button>
              <button type="button" className={styles.smallButton} onClick={removeMask} disabled={!activeLayer?.mask} title={L('删除蒙版', 'Remove mask')} aria-label={L('删除蒙版', 'Remove mask')}>⊘</button>
            </div>
            {activeLayer && (
              <>
                <label className={styles.field}>
                  <span>{L('混合模式', 'Blend')}</span>
                  <select
                    value={activeLayer.blendMode}
                    onChange={(event) => {
                      patchLayer(activeLayer.id, layer => ({ ...layer, blendMode: event.target.value as BlendMode }))
                    }}
                  >
                    {BLEND_MODES.map(mode => <option key={mode.id} value={mode.id}>{L(mode.zh, mode.en)}</option>)}
                  </select>
                </label>
                <label className={styles.field}>
                  <span>{L('不透明度', 'Opacity')}</span>
                  <input type="range" min={0} max={100} value={activeLayer.opacity} onChange={(event) =>{  patchLayer(activeLayer.id, layer => ({ ...layer, opacity: Number(event.target.value) })) }} />
                  <b>{activeLayer.opacity}%</b>
                </label>
                {activeLayer.kind !== 'adjustment' && (
                  <label className={styles.modalCheck}>
                    <input
                      type="checkbox"
                      checked={activeLayer.clipping === true}
                      onChange={(event) =>{  patchLayer(activeLayer.id, layer => ({ ...layer, clipping: event.target.checked })) }}
                    />
                    {L('剪贴到下层', 'Clip to layer below')}
                  </label>
                )}
              </>
            )}
            <div className={styles.layerList}>
              {orderedLayers.length === 0 && <div className={styles.layerEmpty}>{L('暂无图层', 'No layers')}</div>}
              {orderedLayers.map(layer => (
                <div
                  key={layer.id}
                  className={joinClasses(
                    styles.layerRow,
                    doc?.activeLayerId === layer.id && styles.layerActive,
                    selectedLayerIds.includes(layer.id) && styles.layerSelected,
                    !layer.visible && styles.layerHidden,
                  )}
                  style={{ paddingLeft: 5 + (layer.groupId ? (Math.max(0, groupDepths.get(layer.groupId) ?? 0) + 1) * 12 : 0) }}
                  onClick={(event) => {
                    const additive = event.shiftKey || event.metaKey || event.ctrlKey
                    setSelectedLayerIds(previous => additive
                      ? (previous.includes(layer.id) ? previous : [...previous, layer.id])
                      : [layer.id])
                    patchDoc(current => ({ ...current, activeLayerId: layer.id }))
                  }}
                  onDoubleClick={() => { setRenamingId(layer.id); setRenameValue(layer.name) }}
                >
                  <span
                    className={styles.dragHandle}
                    draggable
                    title={L('拖到组里', 'Drag into a group')}
                    onClick={(event) =>{  event.stopPropagation() }}
                    onDragStart={(event) => {
                      event.stopPropagation()
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('text/plain', layer.id)
                      draggingLayerRef.current = layer.id
                      draggingGroupRef.current = ''
                      setDraggingLayerId(layer.id)
                      setDraggingGroupId('')
                      setGroupDropTarget('')
                    }}
                    onDragEnd={finishGroupDrag}
                  >
                    ⠿
                  </span>
                  <button
                    type="button"
                    className={styles.eye}
                    onClick={(event) => { event.stopPropagation(); patchLayer(layer.id, item => ({ ...item, visible: !item.visible })) }}
                    title={layer.visible ? L('隐藏', 'Hide') : L('显示', 'Show')}
                  >
                    {layer.visible ? '◉' : '○'}
                  </button>
                  <LayerThumb layer={layer} revision={paintRevision} />
                  {layer.mask && (
                    <button
                      type="button"
                      className={joinClasses(styles.maskThumb, editMaskId === layer.id && styles.maskThumbActive)}
                      onClick={(event) => { event.stopPropagation(); toggleMaskEdit(layer.id) }}
                      title={L('编辑蒙版', 'Edit mask')}
                    >
                      <MaskThumb layer={layer} revision={paintRevision} />
                    </button>
                  )}
                  {renamingId === layer.id ? (
                    <input
                      className={styles.renameInput}
                      autoFocus
                      value={renameValue}
                      onClick={(event) =>{  event.stopPropagation() }}
                      onChange={(event) =>{  setRenameValue(event.target.value) }}
                      onBlur={commitRename}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') commitRename()
                        if (event.key === 'Escape') { setRenamingId(''); setRenameValue('') }
                      }}
                    />
                  ) : (
                    <span className={styles.layerName} title={layer.name}>{layer.name}</span>
                  )}
                  {hasEnabledStyle(layer.style) && <span className={styles.fxBadge}>fx</span>}
                  {layer.clipping === true && <span className={styles.groupBadge}>{L('剪贴', 'Clip')}</span>}
                  {layer.groupId && groupNames.get(layer.groupId) && (
                    <span className={styles.groupBadge}>{groupNames.get(layer.groupId)}</span>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section className={styles.panelSection}>
            <div className={styles.sectionHead}>
              <strong>{L('组', 'Groups')}</strong>
              <button type="button" className={styles.smallButton} onClick={() =>{  addGroup(null) }} title={L('新建组', 'New group')}>＋</button>
            </div>
            {(draggingGroupId || draggingLayerId) && (
              <div
                className={joinClasses(styles.groupDropZone, groupDropTarget === '__root__' && styles.groupDropZoneActive)}
                onDragOver={(event) => {
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  setGroupDropTarget('__root__')
                }}
                onDragLeave={() =>{  setGroupDropTarget('') }}
                onDrop={(event) =>{  dropOnGroup(event, null) }}
              >
                {L('拖到这里移出组', 'Drop here to move to the root')}
              </div>
            )}
            {doc && doc.groups.length === 0 && (
              <div className={styles.layerEmpty}>{L('暂无组', 'No groups')}</div>
            )}
            {groupRows.map((group) => {
              const depth = Math.max(0, groupDepths.get(group.id) ?? 0)
              const hasChildren = doc?.groups.some(item => item.parentId === group.id) ?? false
              return (
                <div
                  key={group.id}
                  className={joinClasses(styles.groupRow, groupDropTarget === group.id && styles.groupDropTarget)}
                  style={{ paddingLeft: 2 + depth * 14 }}
                  onDragOver={(event) => {
                    if (!draggingGroupRef.current && !draggingLayerRef.current) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                    setGroupDropTarget(group.id)
                  }}
                  onDragLeave={() =>{  setGroupDropTarget('') }}
                  onDrop={(event) =>{  dropOnGroup(event, group.id) }}
                >
                  <span
                    className={styles.groupHandle}
                    draggable
                    title={L('拖拽调整组层级', 'Drag to reparent the group')}
                    onDragStart={(event) => {
                      event.stopPropagation()
                      event.dataTransfer.effectAllowed = 'move'
                      event.dataTransfer.setData('text/plain', group.id)
                      draggingGroupRef.current = group.id
                      draggingLayerRef.current = ''
                      setDraggingGroupId(group.id)
                      setDraggingLayerId('')
                      setGroupDropTarget('')
                    }}
                    onDragEnd={finishGroupDrag}
                  >
                    ⠿
                  </span>
                  <button
                    type="button"
                    className={styles.groupExpand}
                    disabled={!hasChildren}
                    onClick={() =>{  toggleGroupExpanded(group.id) }}
                    title={group.expanded ? L('收起子组', 'Collapse') : L('展开子组', 'Expand')}
                  >
                    {hasChildren ? (group.expanded ? '▾' : '▸') : '·'}
                  </button>
                  <button
                    type="button"
                    className={styles.eye}
                    onClick={() =>{  toggleGroupVisibility(group.id) }}
                    title={group.visible ? L('隐藏组', 'Hide group') : L('显示组', 'Show group')}
                  >
                    {group.visible ? '◉' : '○'}
                  </button>
                  <span className={styles.groupName} title={group.name}>{group.name}</span>
                  <select
                    className={styles.groupBlend}
                    value={group.blendMode ?? 'source-over'}
                    onChange={(event) =>{  setGroupBlendMode(group.id, event.target.value as BlendMode) }}
                    title={L('组混合模式', 'Group blend mode')}
                  >
                    {BLEND_MODES.map(mode => <option key={mode.id} value={mode.id}>{L(mode.zh, mode.en)}</option>)}
                  </select>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={group.opacity}
                    onChange={(event) =>{  setGroupOpacity(group.id, Number(event.target.value)) }}
                  />
                  <span className={styles.groupOpacity}>{group.opacity}%</span>
                  <button type="button" className={styles.smallButton} onClick={() =>{  addGroup(group.id) }} title={L('新建子组', 'New child group')}>＋</button>
                  <button type="button" className={styles.smallButton} onClick={() =>{  removeGroup(group.id) }} title={L('解散组', 'Ungroup')}>−</button>
                </div>
              )
            })}
            {activeLayer && (
              <label className={styles.field}>
                <span>{L('图层组', 'Group')}</span>
                <select
                  value={activeLayer.groupId ?? ''}
                  onChange={(event) =>{  assignActiveLayerGroup(event.target.value || null) }}
                >
                  <option value="">{L('无', 'None')}</option>
                  {doc?.groups.map(group => <option key={group.id} value={group.id}>{groupLabels.get(group.id) ?? group.name}</option>)}
                </select>
              </label>
            )}
          </section>

          {activeLayer && activeLayer.kind !== 'text' && activeLayer.kind !== 'adjustment' && (
            <section className={styles.panelSection}>
              <div className={styles.sectionHead}><strong>{L('变换', 'Transform')}</strong></div>
              <SliderRow
                label={L('旋转', 'Rotate')}
                min={-180}
                max={180}
                value={activeLayer.rotation ?? 0}
                onChange={changeLayerRotation}
              />
              <SliderRow
                label={L('水平缩放', 'Scale X')}
                min={10}
                max={300}
                value={Math.round((activeLayer.scaleX ?? 1) * 100)}
                onChange={changeLayerScaleX}
              />
              <SliderRow
                label={L('垂直缩放', 'Scale Y')}
                min={10}
                max={300}
                value={Math.round((activeLayer.scaleY ?? 1) * 100)}
                onChange={changeLayerScaleY}
              />
              <div className={styles.alignButtons}>
                <button
                  type="button"
                  className={activeLayer.flipX === true ? styles.primaryButton : styles.ghostButton}
                  onClick={() =>{  patchLayer(activeLayer.id, item => ({ ...item, flipX: activeLayer.flipX !== true })) }}
                >
                  {L('水平翻转', 'Flip X')}
                </button>
                <button
                  type="button"
                  className={activeLayer.flipY === true ? styles.primaryButton : styles.ghostButton}
                  onClick={() =>{  patchLayer(activeLayer.id, item => ({ ...item, flipY: activeLayer.flipY !== true })) }}
                >
                  {L('垂直翻转', 'Flip Y')}
                </button>
                <button
                  type="button"
                  className={styles.ghostButton}
                  onClick={() =>{  patchLayer(activeLayer.id, item => ({
                    ...item, rotation: 0, scaleX: 1, scaleY: 1, flipX: false, flipY: false,
                  })) }}
                >
                  {L('重置', 'Reset')}
                </button>
              </div>
            </section>
          )}

          <section className={styles.panelSection}>
            <div className={styles.sectionHead}>
              <strong>{L('通道', 'Channels')}</strong>
              <button type="button" className={styles.smallButton} onClick={() =>{  setChannelVisibility({ r: true, g: true, b: true }) }}>{L('全部', 'All')}</button>
            </div>
            <div className={styles.channelButtons}>
              {(['r', 'g', 'b'] as const).map(channel => (
                <label key={channel} className={styles.modalCheck}>
                  <input
                    type="checkbox"
                    checked={channelVisibility[channel]}
                    onChange={(event) =>{  setChannelVisibility({ ...channelVisibility, [channel]: event.target.checked }) }}
                  />
                  {channel.toUpperCase()}
                </label>
              ))}
            </div>
          </section>

          <section className={styles.panelSection}>
            <div className={styles.sectionHead}>
              <strong>{L('调色板', 'Palette')}</strong>
              <button type="button" className={styles.smallButton} onClick={extractDocumentPalette} title={L('提取主色', 'Extract palette')}>◫</button>
            </div>
            {palette.length === 0 ? (
              <div className={styles.layerEmpty}>{L('点击右上角提取主色', 'Extract dominant colors')}</div>
            ) : (
              <div className={styles.paletteGrid}>
                {palette.map(color => (
                  <button
                    key={color.hex}
                    type="button"
                    className={styles.paletteSwatch}
                    style={{ background: color.hex }}
                    title={`${color.hex} · ${Math.round(color.weight * 100)}%`}
                    onClick={() => {
                      setBrush(previous => ({ ...previous, color: color.hex }))
                      setShapeColor(color.hex)
                    }}
                  />
                ))}
              </div>
            )}
          </section>

          {activeLayer && activeLayer.kind !== 'adjustment' && (
            <section className={styles.panelSection}>
              <div className={styles.sectionHead}><strong>{L('对齐画布', 'Align to canvas')}</strong></div>
              <div className={styles.alignButtons}>
                <button type="button" className={styles.ghostButton} onClick={() =>{  alignSelectedLayers('left') }}>{L('左', 'Left')}</button>
                <button type="button" className={styles.ghostButton} onClick={() =>{  alignSelectedLayers('center-x') }}>{L('水平居中', 'Center X')}</button>
                <button type="button" className={styles.ghostButton} onClick={() =>{  alignSelectedLayers('right') }}>{L('右', 'Right')}</button>
                <button type="button" className={styles.ghostButton} onClick={() =>{  alignSelectedLayers('top') }}>{L('上', 'Top')}</button>
                <button type="button" className={styles.ghostButton} onClick={() =>{  alignSelectedLayers('center-y') }}>{L('垂直居中', 'Center Y')}</button>
                <button type="button" className={styles.ghostButton} onClick={() =>{  alignSelectedLayers('bottom') }}>{L('下', 'Bottom')}</button>
                <button type="button" className={styles.ghostButton} onClick={() =>{  distributeSelectedLayers('x') }}>{L('水平分布', 'Distribute X')}</button>
                <button type="button" className={styles.ghostButton} onClick={() =>{  distributeSelectedLayers('y') }}>{L('垂直分布', 'Distribute Y')}</button>
              </div>
            </section>
          )}

          {activeLayer?.kind === 'shape' && (
            <section className={styles.panelSection}>
              <div className={styles.sectionHead}><strong>{L('形状', 'Shape')}</strong></div>
              <div className={styles.alignButtons}>
                <button
                  type="button"
                  className={activeLayer.shape === 'rect' ? styles.primaryButton : styles.ghostButton}
                  onClick={() =>{  patchShape({ shape: 'rect' }) }}
                >
                  {L('矩形', 'Rect')}
                </button>
                <button
                  type="button"
                  className={activeLayer.shape === 'ellipse' ? styles.primaryButton : styles.ghostButton}
                  onClick={() =>{  patchShape({ shape: 'ellipse' }) }}
                >
                  {L('椭圆', 'Ellipse')}
                </button>
                <button
                  type="button"
                  className={activeLayer.shape === 'line' ? styles.primaryButton : styles.ghostButton}
                  onClick={() =>{  patchShape({
                    shape: 'line',
                    fill: 'none',
                    strokeWidth: Math.max(1, activeLayer.strokeWidth),
                  }) }}
                >
                  {L('直线', 'Line')}
                </button>
              </div>
              {activeLayer.shape === 'line' && (
                <div className={styles.channelButtons}>
                  {(['down-right', 'down-left', 'up-right', 'up-left'] as const).map(direction => (
                    <button
                      key={direction}
                      type="button"
                      className={activeLayer.lineDirection === direction ? styles.primaryButton : styles.ghostButton}
                      onClick={() =>{  patchShape({ lineDirection: direction }) }}
                    >
                      {direction === 'down-right' ? '↘' : direction === 'down-left' ? '↙' : direction === 'up-right' ? '↗' : '↖'}
                    </button>
                  ))}
                </div>
              )}
              {activeLayer.shape !== 'line' && (
                <>
                  <label className={styles.sliderRow}>
                    <span>{L('填充', 'Fill')}</span>
                    <input
                      type="color"
                      value={activeLayer.fill === 'none' ? '#5ba0ff' : activeLayer.fill}
                      onChange={(event) =>{  patchShape({ fill: event.target.value }) }}
                    />
                    <b>{activeLayer.fill === 'none' ? L('无', 'None') : activeLayer.fill.toUpperCase()}</b>
                  </label>
                  <label className={styles.modalCheck}>
                    <input
                      type="checkbox"
                      checked={activeLayer.fill !== 'none'}
                      onChange={(event) =>{  patchShape({
                        fill: event.target.checked
                          ? (activeLayer.fill === 'none' ? '#5ba0ff' : activeLayer.fill)
                          : 'none',
                      }) }}
                    />
                    {L('启用填充', 'Fill')}
                  </label>
                </>
              )}
              <label className={styles.sliderRow}>
                <span>{L('描边', 'Stroke')}</span>
                <input
                  type="color"
                  value={activeLayer.stroke === 'none' ? '#ffffff' : activeLayer.stroke}
                  onChange={(event) =>{  patchShape({ stroke: event.target.value }) }}
                />
                <b>{activeLayer.stroke === 'none' ? L('无', 'None') : activeLayer.stroke.toUpperCase()}</b>
              </label>
              <SliderRow label={L('描边宽度', 'Stroke width')} min={0} max={20} value={activeLayer.strokeWidth} onChange={changeShapeStrokeWidth} />
              {activeLayer.shape === 'rect' && (
                <SliderRow
                  label={L('圆角', 'Corner radius')}
                  min={0}
                  max={Math.floor(Math.min(activeLayer.width, activeLayer.height) / 2)}
                  value={activeLayer.cornerRadius}
                  onChange={changeShapeCornerRadius}
                />
              )}
              <label className={styles.modalRow}>
                <span>{L('宽度', 'Width')}</span>
                <input
                  type="number"
                  min={1}
                  value={Math.round(activeLayer.width)}
                  onChange={(event) => {
                    const width = Math.max(1, Number(event.target.value))
                    patchShape({
                      width,
                      cornerRadius: Math.min(activeLayer.cornerRadius, Math.floor(Math.min(width, activeLayer.height) / 2)),
                    })
                  }}
                />
              </label>
              <label className={styles.modalRow}>
                <span>{L('高度', 'Height')}</span>
                <input
                  type="number"
                  min={1}
                  value={Math.round(activeLayer.height)}
                  onChange={(event) => {
                    const height = Math.max(1, Number(event.target.value))
                    patchShape({
                      height,
                      cornerRadius: Math.min(activeLayer.cornerRadius, Math.floor(Math.min(activeLayer.width, height) / 2)),
                    })
                  }}
                />
              </label>
            </section>
          )}

          <section className={styles.panelSection}>
            <div className={styles.sectionHead}>
              <strong>{L('图层样式', 'Layer style')}</strong>
              {activeLayer && hasEnabledStyle(activeLayer.style) && <span>fx</span>}
            </div>
            <button
              type="button"
              className={styles.ghostButton}
              disabled={!activeLayer}
              onClick={() => {
                setStylePanelOpen(true)
                setPanel(null)
                setTextDraft(null)
              }}
            >
              {L('编辑样式…', 'Edit style…')}
            </button>
          </section>

          <section className={styles.panelSection}>
            <div className={styles.sectionHead}><strong>{L('调整', 'Adjust')}</strong></div>
            <div className={styles.gridButtons}>
              <button type="button" className={styles.ghostButton} onClick={() =>{  openPanel('hue') }}>{L('色相 / 饱和度', 'Hue / Saturation')}</button>
              <button type="button" className={styles.ghostButton} onClick={() =>{  openPanel('exposure') }}>{L('曝光 / 细节', 'Exposure / Detail')}</button>
              <button type="button" className={styles.ghostButton} onClick={() =>{  openPanel('levels') }}>{L('色阶', 'Levels')}</button>
              <button type="button" className={styles.ghostButton} onClick={() =>{  openPanel('curves') }}>{L('曲线', 'Curves')}</button>
              <button type="button" className={styles.ghostButton} onClick={() =>{  openPanel('effects') }}>{L('特效', 'Effects')}</button>
              <button type="button" className={styles.ghostButton} onClick={() =>{  openPanel('balance') }}>{L('色彩平衡', 'Color balance')}</button>
              <button type="button" className={styles.ghostButton} onClick={() =>{  applyFilter('blur') }}>{L('高斯模糊', 'Gaussian blur')}</button>
              <button type="button" className={styles.ghostButton} onClick={() =>{  applyFilter('grayscale') }}>{L('黑白', 'Black & white')}</button>
              <button type="button" className={styles.ghostButton} onClick={() =>{  applyFilter('invert') }}>{L('反相', 'Invert')}</button>
              <button type="button" className={styles.ghostButton} onClick={resetAdjustments}>{L('清除调整', 'Clear adjust')}</button>
            </div>
          </section>

          <section className={styles.panelSection} aria-label={T('AI image tools')}>
            <div className={styles.sectionHead}>
              <strong>{T('AI image tools')}</strong>
              <button
                type="button"
                className={styles.smallButton}
                aria-expanded={aiToolsOpen}
                aria-controls="awbotdsh-editor-ai-tools"
                onClick={() =>{  setAiToolsOpen(value => !value) }}
              >
                {aiToolsOpen ? T('Collapse panel') : T('Expand panel')}
              </button>
            </div>
            {aiToolsOpen && (
              <div id="awbotdsh-editor-ai-tools">
                <p className={styles.aiMeta} title={L('本次调用使用的模型与渠道', 'Model and channel used by this call')}>
                  {`${L('模型', 'Model')}：${aiModelInfo.modelName || L('未选择', 'Not selected')}`}
                  {' · '}
                  {`${L('渠道', 'Channel')}：${aiModelInfo.provider || L('未选择', 'Not selected')}`}
                  {' · '}
                  {aiSourceLabel}
                </p>
                <select
                  className={styles.aiModel}
                  value={aiModel}
                  onChange={(event) =>{  setAiModel(event.target.value) }}
                  title={L('图像模型', 'Image model')}
                  aria-label={L('图像模型', 'Image model')}
                >
                  <option value="">{L('跟随设置默认', 'Follow settings default')}</option>
                  {(aiModels?.image ?? []).map(model => (
                    <option key={model.id} value={model.id}>{model.name || model.id}</option>
                  ))}
                </select>
                {!aiModelReady && (
                  <div className={styles.aiNotice} role="status">
                    {L('未选择图像模型：请前往 设置 → 模型 选择默认图像模型。', 'No image model selected. Open Settings → Models and pick a default image model.')}
                  </div>
                )}
                {aiModelProblem !== null && (
                  <div className={styles.aiNotice} role="alert" data-ai-model-problem={aiModelProblem}>
                    {aiModelProblemText}
                  </div>
                )}
                <input
                  className={styles.aiSearch}
                  type="search"
                  value={aiToolQuery}
                  placeholder={L('搜索 AI 工具…', 'Search AI tools…')}
                  aria-label={L('搜索 AI 工具', 'Search AI tools')}
                  onChange={(event) =>{  setAiToolQuery(event.target.value) }}
                  onKeyDown={(event) => {
                    // Enter 直接选中第一条匹配；Esc 只清空搜索，不关闭面板。
                    if (event.key === 'Escape' && aiToolQuery !== '') {
                      event.stopPropagation()
                      setAiToolQuery('')
                      return
                    }
                    if (event.key === 'Enter') {
                      const first = groupedAiTools(aiToolQuery)[0]?.tools[0]
                      if (first) {
                        event.preventDefault()
                        setAiTool(first.id)
                      }
                    }
                  }}
                />
                {groupedAiTools(aiToolQuery).length === 0 && (
                  <div className={styles.aiSearchEmpty} role="status">
                    <span>{`${L('没有匹配的工具', 'No matching tools')}：「${aiToolQuery.trim()}」`}</span>
                    <button type="button" className={styles.smallButton} onClick={() =>{  setAiToolQuery('') }}>
                      {L('清空', 'Clear')}
                    </button>
                  </div>
                )}
                {groupedAiTools(aiToolQuery).map(group => (
                  <div key={group.id} data-ai-group={group.id}>
                    <p className={styles.aiGroupTitle}>{T(group.titleKey)}</p>
                    <div className={styles.aiToolTabs} role="tablist" aria-label={T(group.titleKey)}>
                      {group.tools.map((tool, position) => (
                        <button
                          key={tool.id}
                          type="button"
                          role="tab"
                          data-ai-tool={tool.id}
                          aria-selected={tool.id === aiTool}
                          data-ai-position={`${position + 1}/${group.tools.length}`}
                          title={`${T(tool.descKey)} · ${position + 1}/${group.tools.length}`}
                          className={tool.id === aiTool ? styles.primaryButton : styles.ghostButton}
                          onClick={() =>{  setAiTool(tool.id) }}
                        >
                          {T(tool.titleKey)}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
                <p className={styles.aiMeta}>{T(aiToolDef.descKey)}</p>
                {aiTool === 'image-watermark' && (
                  <label className={styles.aiToolField}>
                    <span>{L('去除内容', 'Remove')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiSettings.target}
                      onChange={(event) =>{  setAiSettings({ ...aiSettings, target: event.target.value as AiWatermarkTarget }) }}
                    >
                      {AI_WATERMARK_TARGETS.map(option => (
                        <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                      ))}
                    </select>
                  </label>
                )}
                {aiTool === 'image-restore' && (
                  <>
                    <label className={styles.aiToolField}>
                      <span>{L('修复侧重', 'Focus')}</span>
                      <select
                        className={styles.aiModel}
                        value={aiSettings.strength}
                        onChange={(event) =>{  setAiSettings({ ...aiSettings, strength: event.target.value as AiRestoreStrength }) }}
                      >
                        {AI_RESTORE_STRENGTHS.map(option => (
                          <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                        ))}
                      </select>
                    </label>
                    <label className={styles.aiToolField}>
                      <span>{L('输出尺寸', 'Output size')}</span>
                      <select
                        className={styles.aiModel}
                        value={aiSettings.scale}
                        onChange={(event) =>{  setAiSettings({ ...aiSettings, scale: event.target.value }) }}
                      >
                        <option value="">{L('模型默认', 'Model default')}</option>
                        {AI_RESTORE_SCALES.map(value => <option key={value} value={value}>{value}</option>)}
                      </select>
                    </label>
                  </>
                )}
                {aiTool === 'image-layer-split' && (
                  <>
                    <label className={styles.aiToolField}>
                      <span>{L('拆分方式', 'Split')}</span>
                      <select
                        className={styles.aiModel}
                        value={aiSettings.splitMode}
                        onChange={(event) =>{  setAiSettings({ ...aiSettings, splitMode: event.target.value as AiSplitMode }) }}
                      >
                        {AI_SPLIT_MODES.map(option => (
                          <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                        ))}
                      </select>
                    </label>
                    {aiSettings.splitMode === 'objects' && (
                      <label className={styles.aiToolField}>
                        <span>{L('对象列表', 'Objects')}</span>
                        <input
                          className={styles.aiPrompt}
                          value={aiSettings.splitElements}
                          placeholder={L('逗号分隔，例如：人物, 天空, 建筑', 'Comma separated, e.g. person, sky, building')}
                          onChange={(event) =>{  setAiSettings({ ...aiSettings, splitElements: event.target.value }) }}
                        />
                      </label>
                    )}
                  </>
                )}
                {aiTool === 'image-cutout' && (
                  <label className={styles.aiToolField}>
                    <span>{L('抠图内容', 'Cut out')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiSettings.cutoutMode}
                      onChange={(event) =>{  setAiSettings({ ...aiSettings, cutoutMode: event.target.value as AiCutoutMode }) }}
                    >
                      {AI_CUTOUT_MODES.map(option => (
                        <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                      ))}
                    </select>
                  </label>
                )}
                {aiTool === 'image-expand' && (
                  <label className={styles.aiToolField}>
                    <span>{L('目标画幅', 'Target ratio')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiSettings.expandAspect}
                      onChange={(event) =>{  setAiSettings({ ...aiSettings, expandAspect: event.target.value as AiExpandAspect }) }}
                    >
                      {AI_EXPAND_ASPECT_VALUES.map(value => (
                        <option key={value} value={value}>{value === 'original' ? T('Original') : value}</option>
                      ))}
                    </select>
                  </label>
                )}
                {aiTool === 'image-style' && (
                  <>
                    <label className={styles.aiToolField}>
                      <span>{L('风格', 'Style')}</span>
                      <select
                        className={styles.aiModel}
                        value={aiSettings.styleName}
                        onChange={(event) =>{  setAiSettings({ ...aiSettings, styleName: event.target.value as AiStyleName }) }}
                      >
                        {AI_STYLE_NAMES.map(option => (
                          <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                        ))}
                      </select>
                    </label>
                    <label className={styles.aiToolField}>
                      <span>{L('强度', 'Strength')}</span>
                      <select
                        className={styles.aiModel}
                        value={aiSettings.styleStrength}
                        onChange={(event) =>{  setAiSettings({ ...aiSettings, styleStrength: event.target.value as AiStyleStrength }) }}
                      >
                        {AI_STYLE_STRENGTHS.map(option => (
                          <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                {aiTool === 'image-bg-replace' && (
                  <label className={styles.aiToolField}>
                    <span>{L('人物光线', 'Subject light')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiSettings.backgroundBlend}
                      onChange={(event) =>{  setAiSettings({ ...aiSettings, backgroundBlend: event.target.value === 'keep' ? 'keep' : 'match' }) }}
                    >
                      {AI_BACKGROUND_BLENDS.map(option => (
                        <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                      ))}
                    </select>
                  </label>
                )}
                {aiTool === 'image-product-shot' && (
                  <label className={styles.aiToolField}>
                    <span>{L('布景', 'Scene')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiSettings.productScene}
                      onChange={(event) =>{  setAiSettings({ ...aiSettings, productScene: event.target.value as AiProductScene }) }}
                    >
                      {AI_PRODUCT_SCENES.map(option => (
                        <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                      ))}
                    </select>
                  </label>
                )}
                {aiTool === 'image-id-photo' && (
                  <>
                    <label className={styles.aiToolField}>
                      <span>{L('规格', 'Size')}</span>
                      <select
                        className={styles.aiModel}
                        value={aiSettings.idPhotoSpec}
                        onChange={(event) =>{  setAiSettings({ ...aiSettings, idPhotoSpec: event.target.value as AiIdPhotoSpec }) }}
                      >
                        {AI_ID_PHOTO_SPECS.map(option => (
                          <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                        ))}
                      </select>
                    </label>
                    <label className={styles.aiToolField}>
                      <span>{L('底色', 'Background')}</span>
                      <select
                        className={styles.aiModel}
                        value={aiSettings.idPhotoColor}
                        onChange={(event) =>{  setAiSettings({ ...aiSettings, idPhotoColor: event.target.value as AiIdPhotoColor }) }}
                      >
                        {AI_ID_PHOTO_COLORS.map(option => (
                          <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                {aiTool === 'image-sketch-to-image' && (
                  <label className={styles.aiToolField}>
                    <span>{L('成品类型', 'Finish')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiSettings.sketchFinish}
                      onChange={(event) =>{  setAiSettings({ ...aiSettings, sketchFinish: event.target.value as AiSketchFinish }) }}
                    >
                      {AI_SKETCH_FINISHES.map(option => (
                        <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                      ))}
                    </select>
                  </label>
                )}
                {aiTool === 'image-expression' && (
                  <>
                    <label className={styles.aiToolField}>
                      <span>{L('表情', 'Expression')}</span>
                      <select
                        className={styles.aiModel}
                        value={aiSettings.expression}
                        onChange={(event) =>{  setAiSettings({ ...aiSettings, expression: event.target.value as AiExpression }) }}
                      >
                        {AI_EXPRESSIONS.map(option => (
                          <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                        ))}
                      </select>
                    </label>
                    <label className={styles.aiToolField}>
                      <span>{L('年龄感', 'Age')}</span>
                      <select
                        className={styles.aiModel}
                        value={aiSettings.ageShift}
                        onChange={(event) =>{  setAiSettings({ ...aiSettings, ageShift: event.target.value as AiAgeShift }) }}
                      >
                        {AI_AGE_SHIFTS.map(option => (
                          <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
                {aiTool === 'image-text-translate' && (
                  <label className={styles.aiToolField}>
                    <span>{L('目标语言', 'Target language')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiSettings.translateTarget}
                      onChange={(event) =>{  setAiSettings({ ...aiSettings, translateTarget: event.target.value as AiTranslateTarget }) }}
                    >
                      {AI_TRANSLATE_TARGETS.map(value => <option key={value} value={value}>{value}</option>)}
                    </select>
                  </label>
                )}
                {aiTool === 'image-smart-erase' && (
                  <label className={styles.aiToolField}>
                    <span>{L('清理范围', 'Clean scope')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiSettings.scope}
                      onChange={(event) =>{  setAiSettings({ ...aiSettings, scope: event.target.value as AiEraseScope }) }}
                    >
                      {AI_ERASE_SCOPES.map(option => (
                        <option key={option.value} value={option.value}>{T(option.labelKey)}</option>
                      ))}
                    </select>
                  </label>
                )}
                {(aiTool === 'image-generate' || aiTool === 'image-edit') && (
                  <label className={styles.aiToolField}>
                    <span>{L('输出尺寸', 'Output size')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiSettings.size}
                      onChange={(event) =>{  setAiSettings({ ...aiSettings, size: event.target.value }) }}
                    >
                      {(aiTool === 'image-generate' ? AI_GENERATE_SIZES : AI_EDIT_SIZES)
                        .map(value => <option key={value} value={value}>{value}</option>)}
                    </select>
                  </label>
                )}
                <textarea
                  id="ai-prompt"
                  className={styles.aiPrompt}
                  value={aiPrompt}
                  onChange={(event) =>{  setAiPrompt(event.target.value) }}
                  placeholder={aiToolNeedsPrompt(aiTool, aiSettings)
                    ? L('描述要改什么、要保留什么', 'Describe what to change and keep')
                    : L('补充指令（可选）', 'Extra instruction (optional)')}
                />
                <div className={styles.aiToolRow} aria-label={L('提示词助手', 'Prompt assist')}>
                  <button type="button" className={styles.smallButton} disabled={!!promptAssistBusy}
                    onClick={() => void runPromptAssist('optimize')}>
                    {promptAssistBusy === 'optimize' ? L('优化中…', 'Optimizing…') : L('优化', 'Optimize')}
                  </button>
                  <button type="button" className={styles.smallButton} disabled={!!promptAssistBusy}
                    onClick={() => void runPromptAssist('negative')}>
                    {promptAssistBusy === 'negative' ? L('生成中…', 'Generating…') : L('反向词', 'Negative')}
                  </button>
                  <button type="button" className={styles.smallButton} disabled={!!promptAssistBusy}
                    onClick={() => void runPromptAssist('adapt')}>
                    {promptAssistBusy === 'adapt' ? L('适配中…', 'Adapting…') : L('平台适配', 'Adapt')}
                  </button>
                  <select className={styles.aiModel} value={promptPlatform} aria-label={L('目标平台', 'Target platform')}
                    onChange={(event) =>{  setPromptPlatform(event.target.value) }}>
                    {['通用', 'Midjourney', 'Stable Diffusion', 'Flux', 'DALL-E', '千问', '豆包', '即梦', '可灵', 'Sora'].map(value => <option key={value} value={value}>{value}</option>)}
                  </select>
                </div>
                {promptNegative ? (
                  <div className={styles.aiToolField}>
                    <span>{L('反向词', 'Negative prompt')}</span>
                    <textarea className={styles.aiPrompt} value={promptNegative} readOnly />
                  </div>
                ) : null}
                <div className={styles.aiTargetGrid} aria-label={L('目标', 'Target')}>
                  <label className={styles.aiToolField}>
                    <span>{L('源', 'Source')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiDraft.source}
                      onChange={(event) =>{  setAiSource(event.target.value as AiTargetSource) }}
                    >
                      <option value="visible-composite">{L('可见合成', 'Visible composite')}</option>
                      <option value="active-layer">{L('当前图层', 'Current layer')}</option>
                    </select>
                  </label>
                  <label className={styles.aiToolField}>
                    <span>{L('区域', 'Region')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiDraft.region}
                      onChange={(event) =>{  setAiRegionPick(event.target.value as AiTargetRegion) }}
                    >
                      {aiRule.regions.includes('whole') && <option value="whole">{L('整图', 'Whole image')}</option>}
                      {aiRule.regions.includes('selection') && (
                        <option value="selection" disabled={!selection}>{L('选区', 'Selection')}</option>
                      )}
                      {aiRule.regions.includes('box') && (
                        <option value="box" disabled={!aiDraft.box}>{L('框选区域', 'Box region')}</option>
                      )}
                    </select>
                  </label>
                  <label className={styles.aiToolField}>
                    <span>{L('输出', 'Output')}</span>
                    <select
                      className={styles.aiModel}
                      value={aiDraft.placement}
                      onChange={(event) =>{  setAiPlacement(event.target.value as AiTargetPlacement) }}
                    >
                      <option value="new-layer">{L('新图层', 'New layer')}</option>
                      <option value="replace-active" disabled={!activeLayer}>{L('替换当前', 'Replace current')}</option>
                      <option value="new-document">{L('新文档', 'New document')}</option>
                    </select>
                  </label>
                </div>
                <p
                  className={styles.aiScope}
                  title={L('有选区时用当前选区作为蒙版或区域，没有选区时处理整张画布', 'The current selection becomes the mask or region; otherwise the whole canvas is used')}
                >
                  {aiScopeLabel}
                </p>
                {aiRegionHint && <div className={styles.aiNotice} role="status">{aiRegionHint}</div>}
                {doc && aiRule.needsSource && (
                  <div className={styles.aiToolField} data-ai-references="true">
                    <span>{`${L('参考图层', 'Reference layers')} · ${aiReferenceIds.length}/3`}</span>
                    <div className={styles.aiToolTabs}>
                      {orderedLayers.filter(layer => layer.kind !== 'adjustment').map((layer) => {
                        const checked = aiReferenceIds.includes(layer.id)
                        return (
                          <button
                            key={layer.id}
                            type="button"
                            className={checked ? styles.primaryButton : styles.ghostButton}
                            data-ai-reference={layer.id}
                            aria-pressed={checked}
                            title={L('作为参考图随源图一起发送（最多 3 张）', 'Sent as reference images alongside the source (up to 3)')}
                            onClick={() => {
                              setAiReferenceIds(previous => checked
                                ? previous.filter(id => id !== layer.id)
                                : previous.length >= 3 ? previous : [...previous, layer.id])
                            }}
                          >
                            {layer.name}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
                {aiRule.maskFromSelection && (
                  <SliderRow label={L('选区羽化', 'Selection feather')} min={0} max={50} value={maskFeather} onChange={setMaskFeather} />
                )}
                <button
                  type="button"
                  className={styles.primaryButton}
                  data-ai-run={aiTool}
                  disabled={aiRunDisabled}
                  title={aiReadiness.blockers.map(aiBlockerText).join(' · ')}
                  onClick={() =>{  proposeAi(aiTool) }}
                >
                  {T(aiToolDef.titleKey)}
                </button>
                <div className={styles.aiOperationCard} data-ai-operation-card="true">
                  <p><strong>{L('操作', 'Operation')}</strong>{`：${T(aiToolDef.titleKey)}`}</p>
                  <p>{`${L('源', 'Source')}：${aiDraft.source === 'active-layer' ? L('当前图层', 'Current layer') : L('可见合成', 'Visible composite')}`}</p>
                  <p>{`${L('区域', 'Region')}：${aiScopeLabel}`}</p>
                  {aiDraft.referenceLayerIds.length > 0 && (
                    <p>{`${L('参考图层', 'Reference layers')}：${aiDraft.referenceLayerIds
                      .map(id => doc?.layers.find(layer => layer.id === id)?.name)
                      .filter((name): name is string => Boolean(name)).join('、')}`}</p>
                  )}
                  <p>{`${L('输出', 'Output')}：${aiDraft.placement === 'new-layer' ? L('新图层', 'New layer') : aiDraft.placement === 'replace-active' ? L('替换当前', 'Replace current') : L('新文档', 'New document')}`}</p>
                  <p>{`${L('模型', 'Model')}：${aiDraft.modelName || L('未选择', 'Not selected')}${aiDraft.provider ? ` · ${aiDraft.provider}` : ''}`}</p>
                  <p>{`${L('提示词', 'Prompt')}：${aiDraft.prompt.trim() || L('（无）', '(none)')}`}</p>
                  {aiParamLines.map(line => <p key={line}>{line}</p>)}
                  {!aiReadiness.ready && (
                    <p className={styles.aiBlocker}>
                      {`${L('不可运行', 'Cannot run')}：${aiReadiness.blockers.map(aiBlockerText).join(' · ')}`}
                    </p>
                  )}
                  <div className={styles.aiCloudSave} data-ai-cloud-save="true">
                    <label className={styles.aiCloudSaveCheck}>
                      <input
                        type="checkbox"
                        checked={saveToCloudAsset && cloudAsset?.available === true}
                        disabled={cloudAsset?.available !== true}
                        onChange={(event) => { setSaveToCloudAsset(event.target.checked) }}
                      />
                      {L('同时保存到资产库', 'Also save to the asset library')}
                    </label>
                    <button
                      type="button"
                      className={styles.ghostButton}
                      disabled={cloudAssetProbing}
                      onClick={() => void probeCloudAsset()}
                    >
                      {cloudAssetProbing ? L('探测中…', 'Checking…') : L('重新探测', 'Check again')}
                    </button>
                    {cloudAsset?.available === true
                      ? (
                        <span className={styles.aiCloudSaveOk}>
                          {`${L('云端资产已绑定', 'Cloud assets bound')}${cloudAsset.channel ? ` · ${cloudAsset.channel}` : ''}`}
                        </span>
                      )
                      : (
                        <span className={styles.aiCloudSaveReason} data-ai-cloud-save-reason="true">
                          {cloudAsset === null
                            ? L('正在探测云端资产通道…', 'Checking the cloud asset channel…')
                            : `${L('不可保存', 'Cannot save')}：${cloudAsset.detail || L('云端资产通道不可用', 'cloud asset channel unavailable')}`
                              + ` · ${L('请到「创作 → 设置 → 资产库」配置资产通道', 'Open Create → Settings → Asset library to configure the channel')}`}
                        </span>
                      )}
                    {cloudSaveState && (
                      <span
                        className={joinClasses(
                          styles.aiCloudSaveStatus,
                          cloudSaveState.phase === 'failed' && styles.aiCloudSaveReason,
                        )}
                        data-ai-cloud-save-status={cloudSaveState.phase}
                        role="status"
                      >
                        {cloudSaveState.phase === 'saving'
                          ? L('正在保存到资产库…', 'Saving to the asset library…')
                          : cloudSaveState.phase === 'saved'
                            ? `${L('已保存到资产库', 'Saved to the asset library')}${cloudSaveState.url ? ` · ${cloudSaveState.url}` : ''}`
                            : cloudSaveState.phase === 'skipped'
                              ? `${L('未保存', 'Not saved')}：${cloudSaveState.reason}`
                              : `${L('保存失败', 'Save failed')}：${cloudSaveState.reason}`}
                      </span>
                    )}
                  </div>
                </div>
                {aiConfirm && (
                  <div className={styles.aiConfirm}>
                    <p>
                      {aiToolRule(aiConfirm.tool).needsSource
                        ? L('将把当前画布发送到 AWBotDSH 内置 AIPDD 网关，可能消耗 AIPDD 额度；有选区时只处理选区。', 'Sends the current canvas to the built-in AWBotDSH AIPDD gateway and may consume AIPDD quota; an active selection limits the edit.')
                        : L('将把提示词发送到 AWBotDSH 内置 AIPDD 网关，可能消耗 AIPDD 额度。', 'Sends the prompt to the built-in AWBotDSH AIPDD gateway and may consume AIPDD quota.')}
                    </p>
                    <p className={styles.aiConfirmMeta}>
                      {`${L('模型', 'Model')}：${aiModelInfo.modelName || L('未选择', 'Not selected')}`}
                      {' · '}
                      {aiConfirm.label}
                    </p>
                    <div className={styles.panelActions}>
                      <button type="button" className={styles.ghostButton} onClick={() =>{  setAiConfirm(null) }}>{L('取消', 'Cancel')}</button>
                      <button type="button" className={styles.primaryButton} onClick={() => void runAi(aiConfirm)}>{L('确认生成', 'Generate')}</button>
                    </div>
                  </div>
                )}
                {aiCandidate && (
                  <div className={styles.aiCandidate} data-ai-candidate="true">
                    <p><strong>{L('候选结果', 'Candidate')}</strong>{` · ${aiCandidate.label}`}</p>
                    <div className={styles.aiCandidatePreview}>
                      <img src={aiOriginalPreview || aiCandidatePreview?.src} alt={aiCandidate.label} />
                      {(aiCompareHeld || aiComparePinned) && aiCompareSlide < 100 && aiCandidatePreview && (
                        <img
                          src={aiCandidatePreview.src}
                          alt={aiCandidate.label}
                          style={{ position: 'absolute', inset: 0, clipPath: `inset(0 ${100 - aiCompareSlide}% 0 0)` }}
                        />
                      )}
                      <span>
                        {aiCompare
                          ? `${L('原图', 'Original')} · ${doc ? formatPixels(doc.width, doc.height) : L('无', 'none')}`
                          : aiCandidatePreview
                            ? `${L('位置', 'At')} ${aiCandidatePreview.x},${aiCandidatePreview.y} · ${formatPixels(aiCandidatePreview.width, aiCandidatePreview.height)}`
                            : `${L('结果', 'Result')} · ${formatPixels(aiCandidate.width, aiCandidate.height)}`}
                        {' · '}
                        {aiCandidatePreview && aiCandidatePreview.scale !== 1
                          ? `${L('等比适配', 'Scaled')} ${Math.round(aiCandidatePreview.scale * 100)}%`
                          : L('原始比例', 'Original scale')}
                      </span>
                    </div>
                    <button type="button" className={styles.ghostButton} onClick={() =>{  setAiCompare(value => !value) }}>
                      {aiCompare ? L('隐藏原图对比', 'Hide original') : L('对比原图', 'Compare with original')}
                    </button>
                    {doc && (
                      <label className={styles.aiToolField}>
                        <span>{`${L('滑动对比', 'Slide compare')} · ${aiCompareSlide}%${aiComparePinned ? ` · ${L('已锁定', 'pinned')}` : ''}`}</span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={aiCompareSlide}
                          aria-label={L('滑动对比', 'Slide compare')}
                          onChange={(event) =>{  setAiCompareSlide(Number(event.target.value)) }}
                          onPointerDown={() =>{  setAiCompareHeld(true) }}
                          onPointerUp={() =>{  setAiCompareHeld(false) }}
                          onPointerCancel={() =>{  setAiCompareHeld(false) }}
                          // 点按锁定：松手后对比仍显示，方便慢慢比较；再点一次解锁。
                          onClick={() =>{  setAiComparePinned(value => !value) }}
                          onFocus={() =>{  setAiCompareHeld(true) }}
                          onBlur={() =>{  setAiCompareHeld(false) }}
                        />
                      </label>
                    )}
                    {aiCompare && (
                      <p className={styles.aiCompareHint}>
                        {`${L('原图', 'Original')}：${doc ? formatPixels(doc.width, doc.height) : L('无', 'none')}`}
                        {' · '}
                        {`${L('结果', 'Result')}：${formatPixels(aiCandidate.width, aiCandidate.height)}`}
                      </p>
                    )}
                    <p className={styles.aiConfirmMeta}>
                      {`${L('模型', 'Model')}：${aiCandidate.metadata.modelName || aiCandidate.metadata.model}`}
                      {' · '}
                      {`${L('区域', 'Region')}：${aiCandidate.region ? formatPixels(aiCandidate.region.width, aiCandidate.region.height) : L('整图', 'Whole image')}`}
                    </p>
                    {aiExtraCandidates.length > 0 && (
                      <p className={styles.aiMeta}>{L(`另有 ${aiExtraCandidates.length} 层待应用`, `${aiExtraCandidates.length} more layers pending`)}</p>
                    )}
                    <div className={styles.panelActions}>
                      {/* 主按钮跟随面板「输出」选择：新图层 / 替换当前 / 新文档。 */}
                      <button
                        type="button"
                        className={styles.primaryButton}
                        data-ai-primary={preferredChoice}
                        onClick={() =>{  applyAiCandidate(preferredChoice) }}
                      >
                        {preferredChoice === 'replace-active'
                          ? L('替换当前图层', 'Replace current layer')
                          : preferredChoice === 'new-document'
                            ? L('新建文档', 'New document')
                            : L('应用为新图层', 'Apply as new layer')}
                      </button>
                      {aiExtraCandidates.length > 0 && (
                        <button type="button" className={styles.primaryButton} onClick={applyAllAiCandidates}>{L(`应用全部 ${aiExtraCandidates.length + 1} 层`, `Apply all ${aiExtraCandidates.length + 1} layers`)}</button>
                      )}
                      {tabs.length > 1 && (
                        <button type="button" className={styles.ghostButton} onClick={applyAiCandidateToAllTabs}>{L(`应用到全部 ${tabs.length} 个文档`, `Apply to all ${tabs.length} documents`)}</button>
                      )}
                      {preferredChoice !== 'new-layer' && (
                        <button type="button" className={styles.ghostButton} onClick={() =>{  applyAiCandidate('new-layer') }}>
                          {L('应用为新图层', 'Apply as new layer')}
                        </button>
                      )}
                      {preferredChoice !== 'replace-active' && (
                        <button
                          type="button"
                          className={styles.ghostButton}
                          disabled={!activeLayer}
                          onClick={() =>{  applyAiCandidate('replace-active') }}
                        >
                          {L('替换当前图层', 'Replace current layer')}
                        </button>
                      )}
                      {preferredChoice !== 'new-document' && (
                        <button type="button" className={styles.ghostButton} onClick={() =>{  applyAiCandidate('new-document') }}>
                          {L('新建文档', 'New document')}
                        </button>
                      )}
                      <button type="button" className={styles.ghostButton} onClick={() =>{  applyAiCandidate('discard') }}>{L('丢弃', 'Discard')}</button>
                      <button type="button" className={styles.ghostButton} onClick={continueWithAiCandidate}>{L('继续处理此结果', 'Continue with this result')}</button>
                    </div>
                  </div>
                )}
                {aiBusy && (
                  <div className={styles.aiStatus} role="status" aria-live="polite">
                    <span>
                      {aiStatus || L('处理中…', 'Working…')}
                      {aiStartedAt !== null && ` · ${Math.max(0, Math.floor((aiNow - aiStartedAt) / 1000))}s`}
                      {aiActiveTaskId ? ` · ${L('任务', 'Task')} ${aiActiveTaskId}` : ''}
                    </span>
                    <button type="button" className={styles.ghostButton} onClick={cancelAi}>{L('取消', 'Cancel')}</button>
                  </div>
                )}
                {!aiBusy && aiCancelled && (
                  <div className={styles.aiStatus}>
                    <span>{L('已取消', 'Cancelled')}</span>
                    {aiLast && (
                      <button type="button" className={styles.ghostButton} onClick={() => void runAi(aiLast)}>
                        {L('重试', 'Retry')}
                      </button>
                    )}
                  </div>
                )}
                {!aiBusy && !aiCancelled && aiError && (
                  <div className={styles.aiError} role="alert">
                    <span>
                      {`${L('AI 调用失败', 'AI call failed')} · ${L('出错环节', 'Step')}：${aiErrorStageLabel(aiErrorInfo?.stage)}`}
                    </span>
                    {aiErrorInfo && (
                      <p className={styles.aiErrorMeta}>
                        {`${L('工具', 'Tool')}：${aiErrorInfo.label}`}
                        {aiErrorInfo.model ? ` · ${L('模型', 'Model')}：${aiErrorInfo.model}` : ''}
                        {aiErrorInfo.taskId ? ` · ${L('任务', 'Task')}：${aiErrorInfo.taskId}` : ''}
                      </p>
                    )}
                    <span>{aiError}</span>
                    <div className={styles.aiErrorActions}>
                      <button
                        type="button"
                        className={styles.ghostButton}
                        onClick={() => {
                          const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
                          if (!clipboard) {
                            showToast(L('复制失败，请手动选择文本', 'Copy failed; select the text manually'))
                            return
                          }
                          // 复制的文本带上环节与标识，便于直接贴给支持人员定位。
                          const payload = aiErrorInfo
                            ? [
                              `Step: ${aiErrorInfo.stage}`,
                              `Tool: ${aiErrorInfo.tool} (${aiErrorInfo.label})`,
                              `Model: ${aiErrorInfo.model || '-'}`,
                              `Task: ${aiErrorInfo.taskId || '-'}`,
                              `Error: ${aiErrorInfo.message}`,
                            ].join('\n')
                            : aiError
                          void clipboard.writeText(payload).then(
                            () =>{  showToast(L('错误已复制', 'Error copied')) },
                            () =>{  showToast(L('复制失败，请手动选择文本', 'Copy failed; select the text manually')) },
                          )
                        }}
                      >
                        {L('复制错误', 'Copy error')}
                      </button>
                      {aiLast && (
                        <button type="button" className={styles.ghostButton} onClick={() => void runAi(aiLast)}>
                          {L('重试', 'Retry')}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                <p className={styles.aiNote}>{L('复用 AWBotDSH 内置 AIPDD 网关，不另配 Key；确认后才会发起调用。', 'Reuses the built-in AWBotDSH AIPDD gateway with no separate key; calls start only after confirmation.')}</p>
              </div>
            )}
          </section>

          <section className={styles.panelSection}>
            <div className={styles.sectionHead}>
              <strong>{L('导出', 'Export')}</strong>
              <span>{L('尺寸预设', 'Size preset')}</span>
            </div>
            <select
              className={styles.aiModel}
              value={assetFormat}
              onChange={(event) =>{  setAssetFormat(event.target.value as AssetExportFormat) }}
              title={L('导出格式', 'Export format')}
              aria-label={L('导出格式', 'Export format')}
            >
              {ASSET_EXPORT_FORMATS.map(format => (
                <option key={format} value={format}>{format.toUpperCase()}</option>
              ))}
            </select>
            <select
              className={styles.aiModel}
              value={exportPreset}
              onChange={(event) =>{  setExportPreset(event.target.value as ExportSizeChoice) }}
              title={L('导出尺寸预设', 'Export size preset')}
              aria-label={L('导出尺寸预设', 'Export size preset')}
            >
              <option value="original">{L('原始尺寸', 'Original size')}</option>
              {EXPORT_PRESETS.map(preset => (
                <option key={preset.id} value={preset.id}>{L(preset.zh, preset.en)}</option>
              ))}
            </select>
            <p className={styles.exportHint} title={L('导出前即可确认最终像素与格式', 'Final pixels and format before exporting')}>
              {exportTargetLabel}
              {exportPresetIgnored && (
                <span className={styles.exportHintWarn}>
                  {` · ${L('该格式按原始尺寸输出', 'this format keeps the document size')}`}
                </span>
              )}
            </p>
          </section>

          <section className={styles.panelSection}>
            <div className={styles.sectionHead}>
              <strong>{L('创作项目资产', 'Project assets')}</strong>
              <span>{L('保存 / 导入', 'Save / import')}</span>
            </div>
            {projectOptions.length === 0 ? (
              <p className={styles.aiNote}>
                {projectListError
                  ? `${L('项目列表读取失败', 'Could not read the project list')}：${projectListError}`
                  : L('暂无创作项目；请先在「创作」中新建或导入项目。', 'No creation project yet; create or import one in Create first.')}
              </p>
            ) : (
              <>
                <select
                  className={styles.aiModel}
                  value={assetProjectId}
                  onChange={(event) => { setAssetProjectId(event.target.value); setAssetStatus('') }}
                  title={L('目标项目', 'Target project')}
                >
                  <option value="">{L('选择创作项目', 'Choose a project')}</option>
                  {projectOptions.map(option => (
                    <option key={option.id} value={option.id}>{option.title}</option>
                  ))}
                </select>
                <p className={styles.aiNote}>
                  {L(
                    `保存格式：${assetFormat.toUpperCase()}；尺寸与格式可在「导出」中调整。`,
                    `Save format: ${assetFormat.toUpperCase()}; change it under Export.`,
                  )}
                </p>
                <div className={styles.gridButtons}>
                  <button
                    type="button"
                    className={styles.primaryButton}
                    disabled={!doc || !assetProjectId || assetBusy}
                    onClick={() => void saveToProjectAssets()}
                  >
                    {assetBusy ? L('保存中…', 'Saving…') : L('保存到项目资产', 'Save to project assets')}
                  </button>
                </div>
                {assetStatus && <div className={styles.aiStatus}>{assetStatus}</div>}
                <div className={styles.recentHead}>
                  <strong>{L('最近项目图片', 'Recent project images')}</strong>
                  <span>{recentState.kind === 'ready' ? L(recentState.zh, recentState.en) : ''}</span>
                </div>
                {recentAssetRows.length > 0 && (
                  <div className={styles.recentGrid}>
                    {recentAssetRows.map(row => (
                      <button
                        key={row.relative}
                        type="button"
                        className={styles.recentThumb}
                        title={`${L('导入到画布', 'Import to canvas')}：${row.name}`}
                        aria-label={`${L('导入最近图片', 'Import recent image')} ${row.name}`}
                        onClick={() => void importProjectImage(row.relative)}
                      >
                        <img src={assetMediaUrl(assetProjectId, row.relative)} alt="" loading="lazy" />
                      </button>
                    ))}
                  </div>
                )}
                {recentState.kind !== 'ready' && (
                  <p
                    className={joinClasses(styles.aiNote, recentState.kind === 'error' && styles.recentError)}
                    role={recentState.kind === 'error' ? 'alert' : 'status'}
                  >
                    {L(recentState.zh, recentState.en)}
                  </p>
                )}
                <select
                  className={styles.aiModel}
                  value={assetImagePick}
                  onChange={(event) =>{  setAssetImagePick(event.target.value) }}
                  disabled={assetImagesLoading || assetImages.length === 0}
                  title={L('项目图片', 'Project image')}
                >
                  {assetImages.length === 0 ? (
                    <option value="">{assetImagesLoading ? L('加载中…', 'Loading…') : L('该项目暂无图片资产', 'No image assets yet')}</option>
                  ) : assetImages.map(row => (
                    <option key={row.relative} value={row.relative}>{row.name}</option>
                  ))}
                </select>
                <div className={styles.gridButtons}>
                  <button
                    type="button"
                    className={styles.ghostButton}
                    disabled={assetImagesLoading || !assetImagePick}
                    onClick={() => void importProjectImage()}
                  >
                    {L('导入项目图片到画布', 'Import project image')}
                  </button>
                </div>
                <p className={styles.aiNote}>{L('保存复用项目资产库接口，不会覆盖已有资产；保存后可在画布资产库直接使用。', 'Saving reuses the project asset library and never overwrites existing assets; the canvas asset library can use it right away.')}</p>
              </>
            )}
          </section>
        </aside>
      </div>

      <footer className={styles.statusbar}>
        <span className={styles.statusItem} title={L('文档像素尺寸', 'Document pixel size')}>{canvases}</span>
        <span className={styles.dot}>·</span>
        <span className={styles.statusItem} title={L('当前缩放', 'Current zoom')}>{zoomPercent}</span>
        <span className={styles.dot}>·</span>
        <span className={styles.statusItem} title={L('当前工具', 'Active tool')}>{L(TOOL_LABEL[tool].zh, TOOL_LABEL[tool].en)}</span>
        <span className={styles.dot}>·</span>
        <span>RGB / 8</span>
        <span className={styles.dot}>·</span>
        <span>{doc ? `${doc.layers.length} ${L('图层', 'layers')}` : L('未打开图片', 'No image')}</span>
        {canvasSelection && (
          <>
            <span className={styles.dot}>·</span>
            <span className={styles.statusItem} title={L('当前选区尺寸', 'Selection size')}>
              {`${L('选区', 'Selection')} ${canvasSelection}`}
            </span>
          </>
        )}
        {psdImporting && (
          <>
            <span className={styles.dot}>·</span>
            <span>{L('PSD 解析中…', 'Reading PSD…')}</span>
          </>
        )}
        <span className={styles.dot}>·</span>
        <button
          type="button"
          className={joinClasses(styles.statusButton, showGrid && styles.statusButtonOn)}
          aria-pressed={showGrid}
          title={showGrid ? L('隐藏像素网格', 'Hide pixel grid') : L('显示像素网格', 'Show pixel grid')}
          onClick={() =>{  setShowGrid(value => !value) }}
        >
          {L('像素网格', 'Pixel grid')}
        </button>
        {showGrid && <span className={styles.gridHint}>{`${gridSize}px`}</span>}
        <span className={styles.statusHint}>{L(TOOL_HINT[tool].zh, TOOL_HINT[tool].en)}</span>
        <span className={styles.spacer} />
        <div className={styles.zoomControls} role="group" aria-label={L('缩放控制', 'Zoom controls')}>
          <input
            className={styles.zoomInput}
            value={zoomDraft ?? zoomPercent}
            inputMode="decimal"
            aria-label={L('缩放百分比', 'Zoom percentage')}
            title={L('输入缩放百分比，回车确认', 'Type a zoom percentage and press Enter')}
            onChange={(event) =>{  setZoomDraft(event.target.value) }}
            onBlur={(event) =>{  commitZoom(event.currentTarget.value) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commitZoom(event.currentTarget.value)
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                setZoomDraft(null)
              }
            }}
          />
          <div className={styles.zoomPresets}>
            {ZOOM_PRESETS.map(preset => (
              <button
                key={preset.id}
                type="button"
                className={joinClasses(styles.zoomPreset, activeZoomPreset === preset.id && styles.zoomPresetActive)}
                aria-pressed={activeZoomPreset === preset.id}
                aria-label={L(`缩放到 ${preset.percent}%`, `Zoom to ${preset.percent}%`)}
                onClick={() => {
                  const width = stageRef.current?.clientWidth ?? 0
                  const height = stageRef.current?.clientHeight ?? 0
                  zoomAt(preset.percent / 100, width / 2, height / 2)
                }}
              >
                {preset.percent}%
              </button>
            ))}
          </div>
          <button type="button" className={styles.statusButton} onClick={() =>{  fitView(editorStore.getDocument()) }}>
            {L('适合窗口', 'Fit')}
          </button>
        </div>
      </footer>

      <input
        ref={fileRef}
        type="file"
        accept="image/*,.psd,.psb"
        multiple
        hidden
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          if (event.target.files) void loadFiles(event.target.files)
          event.target.value = ''
        }}
      />
      {helpOpen && (
        <div
          className={styles.commandMask}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setHelpOpen(false)
          }}
        >
          <div
            className={styles.helpPanel}
            role="dialog"
            aria-modal="true"
            aria-label={L('键盘快捷键', 'Keyboard shortcuts')}
          >
            <div className={styles.helpHead}>
              <strong>{L('键盘快捷键', 'Keyboard shortcuts')}</strong>
              <span>{L('按 ? 打开，Esc 关闭', 'Press ? to open, Esc to close')}</span>
              <button
                type="button"
                className={styles.smallButton}
                onClick={() =>{  setHelpOpen(false) }}
                aria-label={L('关闭快捷键面板', 'Close shortcuts')}
                autoFocus
              >
                ×
              </button>
            </div>
            <div className={styles.helpBody}>
              {helpSections.map(section => (
                <section key={section.id} className={styles.helpSection}>
                  <h3>{L(section.zh, section.en)}</h3>
                  <dl>
                    {section.items.map(item => (
                      <div className={styles.helpItem} key={`${section.id}:${item.keys}`}>
                        <dt><kbd>{item.keys.replace(/Mod/g, modKeyLabel)}</kbd></dt>
                        <dd>{L(item.zh, item.en)}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          </div>
        </div>
      )}
      {commandOpen && (
        <div
          className={styles.commandMask}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) setCommandOpen(false)
          }}
        >
          <div className={styles.commandPanel}>
            <input
              className={styles.commandInput}
              autoFocus
              value={commandQuery}
              placeholder={L('搜索命令…', 'Search commands…')}
              role="combobox"
              aria-expanded
              aria-controls="awbotdsh-command-list"
              aria-activedescendant={filteredCommands[activeCommand] ? `awbotdsh-command-${activeCommand}` : undefined}
              onChange={(event) =>{  setCommandQuery(event.target.value) }}
              onKeyDown={(event) => {
                const count = filteredCommands.length
                if (event.key === 'Escape') setCommandOpen(false)
                if (event.key === 'ArrowDown' && count > 0) {
                  event.preventDefault()
                  setCommandIndex(index => (index + 1) % count)
                }
                if (event.key === 'ArrowUp' && count > 0) {
                  event.preventDefault()
                  setCommandIndex(index => (index - 1 + count) % count)
                }
                if (event.key === 'Enter') {
                  const picked = filteredCommands[activeCommand] ?? filteredCommands[0]
                  if (picked) {
                    picked.run()
                    setCommandOpen(false)
                  }
                }
              }}
            />
            <div className={styles.commandList} id="awbotdsh-command-list" role="listbox">
              {filteredCommands.map((command, index) => (
                <button
                  key={`${command.group}:${command.label}`}
                  id={`awbotdsh-command-${index}`}
                  type="button"
                  role="option"
                  aria-selected={index === activeCommand}
                  // 方向键移动高亮时把该项滚进可视区，长列表里也能一直看到当前项。
                  ref={index === activeCommand ? (element) =>{  element?.scrollIntoView({ block: 'nearest' }) } : undefined}
                  className={index === activeCommand ? `${styles.commandItem} ${styles.commandItemActive}` : styles.commandItem}
                  onPointerMove={() =>{  if (index !== activeCommand) setCommandIndex(index) }}
                  onClick={() => {
                    command.run()
                    setCommandOpen(false)
                  }}
                >
                  <span>{command.label}</span>
                  <kbd>{command.shortcut}</kbd>
                </button>
              ))}
              {filteredCommands.length === 0 && (
                <div className={styles.commandEmpty}>{L('没有匹配命令', 'No matching commands')}</div>
              )}
            </div>
          </div>
        </div>
      )}
      <input
        ref={lutFileRef}
        type="file"
        accept=".cube,text/plain"
        hidden
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          const file = event.target.files?.[0]
          if (file) void applyLutFile(file)
          event.target.value = ''
        }}
      />
      <input
        ref={newTabFileRef}
        type="file"
        accept="image/*,.psd,.psb"
        hidden
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          const file = event.target.files?.[0]
          if (file) void openTabFile(file)
          event.target.value = ''
        }}
      />
      <input
        ref={projectFileRef}
        type="file"
        accept=".json,.pcomp,application/json"
        hidden
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          const file = event.target.files?.[0]
          if (file) void openProjectFile(file)
          event.target.value = ''
        }}
      />
    </div>
  )
}

function SliderRow({ label, min, max, value, onChange, step = 1, display }: {
  label: string
  min: number
  max: number
  value: number
  onChange: (value: number) => void
  step?: number
  display?: (value: number) => string
}) {
  return (
    <label className={styles.sliderRow}>
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(event) =>{  onChange(Number(event.target.value)) }} />
      <b>{display ? display(value) : Math.round(value)}</b>
    </label>
  )
}
