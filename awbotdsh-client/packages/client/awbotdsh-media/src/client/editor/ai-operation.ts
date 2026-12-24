/**
 * Pure operation model behind the 「AI图像工具」 panel.
 *
 * The panel is one draft (`AiOperationDraft`) built from three target axes and
 * one action, no matter whether the user picks the tool first or the selection
 * first:
 *
 * - target source: the active layer or the visible composite;
 * - target region: the whole image, the current selection, or a box region;
 * - target output: a new layer, the active layer, or a new document;
 * - action: one of the five tools plus its settings and prompt.
 *
 * This module owns every rule that can be decided without the DOM: region
 * resolution, tool-specific source/mask/box requirements, readiness (what
 * blocks a run and why), result geometry (contain-fit into the region, never
 * pinned to 0,0), result metadata and the structural half of applying a
 * candidate. The editor component keeps the canvas work (rasterizing, blending)
 * and the history commit.
 */
import type { AiImageToolKind } from './ai.js'
import { aiToolNeedsPrompt, type AiToolSettings } from './ai-tools.js'
import { featherMask, rasterizeSelection, type MaskImage } from './selection-mask.js'
import {
  DEFAULT_ADJUSTMENTS, selectionBounds, uid,
  type CropRect, type EditorDoc, type ImageLayer, type Layer, type PaintLayer, type Selection,
} from './types.js'

/** Which pixels the tool reads as its source image. */
export type AiTargetSource = 'active-layer' | 'visible-composite'

/** Which part of the canvas the operation is limited to. */
export type AiTargetRegion = 'whole' | 'selection' | 'box'

/** Where a candidate result lands once the user accepts it. */
export type AiTargetPlacement = 'new-layer' | 'replace-active' | 'new-document'

/** What one tool needs from the target, independent of the current state. */
export interface AiToolRule {
  /** A canvas must be open (text-to-image works without one). */
  readonly needsSource: boolean
  /** Regions the tool understands, in preference order. */
  readonly regions: readonly AiTargetRegion[]
  /** Region used when neither a pick nor a selection decides it. */
  readonly defaultRegion: AiTargetRegion
  /** The selection becomes the edit mask. */
  readonly maskFromSelection: boolean
  /** The selection bounds become the normalized region box. */
  readonly boxFromSelection: boolean
}

/**
 * Per-tool target rules.
 *
 * Text-to-image needs no source image and may size its output from a
 * selection; image-to-image and smart erase consume the selection as a mask;
 * watermark removal takes a region box; restore defaults to the whole image
 * and accepts a selection.
 */
export const AI_TOOL_RULES: Readonly<Record<AiImageToolKind, AiToolRule>> = {
  'image-generate': {
    needsSource: false,
    regions: ['whole', 'selection'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  'image-edit': {
    needsSource: true,
    regions: ['whole', 'selection'],
    defaultRegion: 'whole',
    maskFromSelection: true,
    boxFromSelection: false,
  },
  'image-watermark': {
    needsSource: true,
    regions: ['selection', 'box'],
    defaultRegion: 'box',
    maskFromSelection: false,
    boxFromSelection: true,
  },
  'image-restore': {
    needsSource: true,
    regions: ['whole', 'selection'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  'image-smart-erase': {
    needsSource: true,
    regions: ['whole', 'selection'],
    defaultRegion: 'whole',
    maskFromSelection: true,
    boxFromSelection: false,
  },
  // 图层拆分总是处理整张画布：每层输出与源图同尺寸，区域没有意义。
  'image-layer-split': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  // 抠图、换脸、换装：整图处理，选区没有语义。
  'image-cutout': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  'image-face-swap': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  'image-outfit': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  // 扩图会改变画布尺寸：只接受整图，结果作为新文档而不是叠加层。
  'image-expand': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  // 局部重绘必须依附选区：选区就是蒙版。
  'image-inpaint': {
    needsSource: true,
    regions: ['selection'],
    defaultRegion: 'selection',
    maskFromSelection: true,
    boxFromSelection: false,
  },
  'image-style': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  'image-bg-replace': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  'image-colorize': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  'image-product-shot': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  'image-id-photo': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  'image-sketch-to-image': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  'image-expression': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
  'image-text-translate': {
    needsSource: true,
    regions: ['whole'],
    defaultRegion: 'whole',
    maskFromSelection: false,
    boxFromSelection: false,
  },
}

/** Rules for one tool; unknown ids fall back to image-to-image. */
export function aiToolRule(tool: AiImageToolKind): AiToolRule {
  return (AI_TOOL_RULES as Partial<Record<string, AiToolRule>>)[tool] ?? AI_TOOL_RULES['image-edit']
}

/** The single operation draft both entry orders converge to. */
export interface AiOperationDraft {
  readonly tool: AiImageToolKind
  readonly prompt: string
  readonly settings: AiToolSettings
  readonly source: AiTargetSource
  readonly placement: AiTargetPlacement
  readonly region: AiTargetRegion
  /** Box region in document pixels; usually the selection bounds. */
  readonly box: CropRect | null
  /** Selection kept across tool switches; never cleared by this module. */
  readonly selection: Selection | null
  readonly doc: { readonly width: number; readonly height: number } | null
  /** Extra layers sent alongside the source as reference images (ids, in order). */
  readonly referenceLayerIds: readonly string[]
  readonly model: string
  readonly modelName: string
  readonly provider: string
}

/** Everything the draft is computed from. */
export interface AiDraftInput {
  readonly tool: AiImageToolKind
  readonly prompt: string
  readonly settings: AiToolSettings
  readonly source: AiTargetSource
  readonly placement: AiTargetPlacement
  /** Last explicit region pick; `null` follows the selection. */
  readonly region: AiTargetRegion | null
  readonly selection: Selection | null
  readonly doc: { readonly width: number; readonly height: number } | null
  readonly box: CropRect | null
  /** Extra layers sent alongside the source as reference images (ids, in order). */
  readonly referenceLayerIds?: readonly string[]
  readonly model: string
  readonly modelName: string
  readonly provider: string
}

function sizeOf(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0
}

/** Intersect a rect with the document; null when nothing visible remains. */
function clampRect(rect: CropRect | null, width: number, height: number): CropRect | null {
  if (!rect) return null
  const x = Math.min(width, Math.max(0, sizeOf(rect.x)))
  const y = Math.min(height, Math.max(0, sizeOf(rect.y)))
  const right = Math.min(width, Math.max(x, sizeOf(rect.x) + sizeOf(rect.width)))
  const bottom = Math.min(height, Math.max(y, sizeOf(rect.y) + sizeOf(rect.height)))
  if (right - x < 1 || bottom - y < 1) return null
  return { x, y, width: right - x, height: bottom - y }
}

/** Non-empty selection bounds, or null. */
export function selectionRect(selection: Selection | null): CropRect | null {
  if (!selection) return null
  const bounds = selectionBounds(selection)
  if (bounds.width < 1 || bounds.height < 1) return null
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
}

/**
 * Build the operation draft from the panel state and the live selection.
 *
 * Tool-first and selection-first both land here: an explicit region survives
 * while the tool still accepts it (so switching tools keeps a selection
 * region), and otherwise a live selection is carried in automatically. The
 * box region is filled from the selection bounds whenever one exists.
 * @param input - tool, settings, prompt, target picks and resolved model.
 * @returns the normalized draft; never clears the selection.
 */
export function draftAiOperation(input: AiDraftInput): AiOperationDraft {
  const rule = aiToolRule(input.tool)
  const width = input.doc ? sizeOf(input.doc.width) : 0
  const height = input.doc ? sizeOf(input.doc.height) : 0
  const selected = width > 0 && height > 0
    ? clampRect(selectionRect(input.selection), width, height)
    : null
  const box = clampRect(input.box, width, height) ?? selected
  const pick = input.region
  const pickAllowed = (region: AiTargetRegion): boolean => rule.regions.includes(region)
    && (region !== 'selection' || selected !== null)
    && (region !== 'box' || box !== null)
  let region: AiTargetRegion = rule.defaultRegion
  if (pick !== null && pickAllowed(pick)) region = pick
  else if (selected !== null && rule.regions.includes('selection')) region = 'selection'
  else if (rule.regions.includes('box') && box !== null) region = 'box'
  return {
    tool: input.tool,
    prompt: input.prompt,
    settings: input.settings,
    source: input.source,
    placement: input.placement,
    region,
    box,
    selection: input.selection,
    doc: input.doc,
    referenceLayerIds: [...new Set(input.referenceLayerIds ?? [])].slice(0, 3),
    model: input.model,
    modelName: input.modelName,
    provider: input.provider,
  }
}

/**
 * Switch the action while keeping the target: the region is re-resolved
 * against the new tool, and the selection is passed through untouched.
 * @param draft - current operation draft.
 * @param tool - tool the user picked.
 */
export function withAiTool(draft: AiOperationDraft, tool: AiImageToolKind): AiOperationDraft {
  return draftAiOperation({ ...draft, tool, region: draft.region })
}

/** Document-space rect the operation is limited to; null when unavailable. */
export function aiRegionRect(draft: AiOperationDraft): CropRect | null {
  if (!draft.doc) return null
  const width = sizeOf(draft.doc.width)
  const height = sizeOf(draft.doc.height)
  if (width < 1 || height < 1) return null
  if (draft.region === 'whole') return { x: 0, y: 0, width, height }
  if (draft.region === 'selection') return clampRect(selectionRect(draft.selection), width, height)
  return clampRect(draft.box, width, height)
}

/** Why a run is blocked, in display order. */
export type AiBlockerCode = 'no-canvas' | 'no-region' | 'no-prompt' | 'no-model'

/** Readiness of the draft plus the blockers that explain a disabled run. */
export interface AiReadiness {
  readonly ready: boolean
  readonly blockers: readonly AiBlockerCode[]
}

/**
 * Decide whether the draft may run and which reasons block it.
 * @param draft - normalized operation draft.
 * @returns ready only when no blocker applies.
 */
export function aiOperationReadiness(draft: AiOperationDraft): AiReadiness {
  const blockers: AiBlockerCode[] = []
  if (aiToolRule(draft.tool).needsSource && !draft.doc) blockers.push('no-canvas')
  if (draft.doc && aiRegionRect(draft) === null) blockers.push('no-region')
  if (aiToolNeedsPrompt(draft.tool, draft.settings) && draft.prompt.trim() === '') blockers.push('no-prompt')
  if (!draft.model) blockers.push('no-model')
  return { ready: blockers.length === 0, blockers }
}

/**
 * Output size string for the submit payload.
 *
 * A selection region lets the model work at the selected pixel size; every
 * other region keeps the panel's size setting.
 * @param draft - normalized operation draft.
 */
export function aiRequestSize(draft: AiOperationDraft): string {
  const rect = draft.region === 'selection' ? aiRegionRect(draft) : null
  if (!rect) return draft.settings.size
  return `${Math.round(rect.width)}x${Math.round(rect.height)}`
}

/** Normalized 0–1 box the watermark tool takes, from the resolved region. */
export function aiRegionBox(
  draft: AiOperationDraft,
): { x: number; y: number; width: number; height: number } | null {
  const rect = aiRegionRect(draft)
  const width = draft.doc ? sizeOf(draft.doc.width) : 0
  const height = draft.doc ? sizeOf(draft.doc.height) : 0
  if (!rect || width < 1 || height < 1) return null
  const x = Math.min(1, rect.x / width)
  const y = Math.min(1, rect.y / height)
  return {
    x,
    y,
    width: Math.min(1 - x, rect.width / width),
    height: Math.min(1 - y, rect.height / height),
  }
}

/**
 * Rasterized selection mask for the tools that consume one, feathered by the
 * panel setting. Returns null for a whole-image region or a tool without a
 * selection mask.
 * @param draft - normalized operation draft.
 * @param feather - feather radius in pixels.
 */
export function aiSelectionMask(draft: AiOperationDraft, feather = 0): MaskImage | null {
  if (!draft.doc || draft.region !== 'selection' || !draft.selection) return null
  if (!aiToolRule(draft.tool).maskFromSelection) return null
  const mask = rasterizeSelection(draft.selection, sizeOf(draft.doc.width), sizeOf(draft.doc.height))
  return feather > 0 ? featherMask(mask, feather) : mask
}

/** Rect a result of `size` occupies when fitted inside `target`. */
export interface FittedRect extends CropRect {
  /** Scale applied to the result; 1 means it already fits. */
  readonly scale: number
}

/**
 * Contain-fit a result into a target rect, centered.
 *
 * The result is scaled proportionally and centered inside the region, so a
 * mismatch between model output and canvas never lands at (0,0).
 * @param size - result pixel size.
 * @param target - document-space region.
 */
export function fitInto(
  size: { readonly width: number; readonly height: number },
  target: CropRect,
): FittedRect {
  const width = sizeOf(size.width)
  const height = sizeOf(size.height)
  if (width < 1 || height < 1 || target.width < 1 || target.height < 1) {
    return { x: target.x, y: target.y, width: target.width, height: target.height, scale: 1 }
  }
  const scale = Math.min(target.width / width, target.height / height)
  const fittedWidth = Math.max(1, Math.round(width * scale))
  const fittedHeight = Math.max(1, Math.round(height * scale))
  return {
    x: Math.round(target.x + (target.width - fittedWidth) / 2),
    y: Math.round(target.y + (target.height - fittedHeight) / 2),
    width: fittedWidth,
    height: fittedHeight,
    scale,
  }
}

/** Provenance recorded on a result layer. */
export interface AiOperationMetadata {
  readonly tool: AiImageToolKind
  readonly prompt: string
  readonly model: string
  readonly modelName: string
  readonly provider: string
  readonly source: AiTargetSource
  readonly sourceLayerId: string | null
  readonly region: AiTargetRegion
  readonly regionRect: CropRect | null
  /** Extra layers sent as references; ids only, files stay in the project. */
  readonly referenceLayerIds: readonly string[]
  readonly createdAt: string
}

/** One generated result waiting for the user to accept or discard it. */
export interface AiCandidate {
  /** Localized tool title; names the layer or document. */
  readonly label: string
  readonly src: string
  readonly image: HTMLImageElement
  readonly width: number
  readonly height: number
  readonly metadata: AiOperationMetadata
  /** Region the result belongs to; null means the whole document. */
  readonly region: CropRect | null
  /** Rasterized selection mask, when the operation is local. */
  readonly mask?: HTMLCanvasElement | null
  /**
   * Masked result baked by the editor into a region-sized canvas: pixels
   * outside the selection are transparent, so they never change the document.
   */
  readonly canvas?: HTMLCanvasElement | null
}

/** What the user does with a candidate. */
export type AiCandidateChoice = 'new-layer' | 'replace-active' | 'new-document' | 'discard'

/**
 * Default choice for the candidate card's primary button: the panel's
 * 「输出」 pick decides whether accepting adds a layer, replaces the active
 * layer, or opens a new document. `replace-active` without an active layer
 * falls back to `new-layer` so the primary button is never a dead end.
 * @param placement - the output axis picked in the panel.
 * @param hasActiveLayer - whether the open document has an active layer.
 */
export function preferredAiChoice(
  placement: AiTargetPlacement,
  hasActiveLayer: boolean,
): Exclude<AiCandidateChoice, 'discard'> {
  if (placement === 'replace-active') return hasActiveLayer ? 'replace-active' : 'new-layer'
  return placement
}

/** Structural outcome of accepting or discarding a candidate. */
export interface AiApplyPlan {
  readonly choice: AiCandidateChoice
  /** Document after the choice; the input document for discard/replace. */
  readonly doc: EditorDoc | null
  readonly kind: 'layer' | 'replace' | 'document' | 'discard'
  /** New layer id for layer/document choices. */
  readonly layerId: string | null
  /** Existing layer a replace choice blends into. */
  readonly replaceLayerId: string | null
  readonly region: CropRect | null
}

function targetRegion(doc: EditorDoc, candidate: AiCandidate): CropRect {
  return candidate.region ?? { x: 0, y: 0, width: doc.width, height: doc.height }
}

function imageLayerOf(doc: EditorDoc, candidate: AiCandidate): ImageLayer {
  const region = targetRegion(doc, candidate)
  const fitted = fitInto({ width: candidate.width, height: candidate.height }, region)
  const active = doc.layers.find(layer => layer.id === doc.activeLayerId)
  return {
    id: uid(),
    kind: 'image',
    name: candidate.label,
    image: candidate.image,
    src: candidate.src,
    width: fitted.width,
    height: fitted.height,
    visible: true,
    // Group, blend mode and opacity follow the active layer; the position is
    // the fitted region, so a local result never lands at (0,0).
    opacity: active?.opacity ?? 100,
    blendMode: active?.blendMode ?? 'source-over',
    x: fitted.x,
    y: fitted.y,
    adjustments: { ...DEFAULT_ADJUSTMENTS },
    groupId: active?.groupId ?? null,
    ...(candidate.mask ? { mask: candidate.mask } : {}),
    ai: candidate.metadata,
  }
}

/** Baked result as a document-sized paint layer, or null without a canvas. */
function paintLayerOf(doc: EditorDoc, candidate: AiCandidate): PaintLayer | null {
  if (!candidate.canvas) return null
  const active = doc.layers.find(layer => layer.id === doc.activeLayerId)
  return {
    id: uid(),
    kind: 'paint',
    name: candidate.label,
    canvas: candidate.canvas,
    width: doc.width,
    height: doc.height,
    visible: true,
    opacity: active?.opacity ?? 100,
    blendMode: active?.blendMode ?? 'source-over',
    x: 0,
    y: 0,
    adjustments: { ...DEFAULT_ADJUSTMENTS },
    groupId: active?.groupId ?? null,
    ai: candidate.metadata,
  }
}

/**
 * Plan what a candidate choice does to the document.
 *
 * This is the structural half only: `replace-active` names the layer the
 * editor must blend into (canvas pixel work stays in the component), and every
 * accepted choice is a single document replacement so it becomes one undo
 * step. Nothing here commits anything.
 * @param doc - current document, or null for a fresh start.
 * @param candidate - generated result.
 * @param choice - accept destination or discard.
 */
export function planAiApply(
  doc: EditorDoc | null,
  candidate: AiCandidate,
  choice: AiCandidateChoice,
): AiApplyPlan {
  const region = candidate.region ?? (doc ? { x: 0, y: 0, width: doc.width, height: doc.height } : null)
  if (choice === 'discard') {
    return { choice, doc, kind: 'discard', layerId: null, replaceLayerId: null, region }
  }
  if (choice === 'new-document' || !doc) {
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
    return {
      choice,
      doc: {
        name: candidate.label,
        width: candidate.width,
        height: candidate.height,
        layers: [layer],
        groups: [],
        activeLayerId: layer.id,
      },
      kind: 'document',
      layerId: layer.id,
      replaceLayerId: null,
      region,
    }
  }
  const active = doc.layers.find(layer => layer.id === doc.activeLayerId)
  if (choice === 'replace-active' && active) {
    return {
      choice, doc, kind: 'replace', layerId: active.id, replaceLayerId: active.id, region,
    }
  }
  // A baked (masked) result enters as a document-sized paint layer so pixels
  // outside the selection stay exactly as they were.
  const baked = paintLayerOf(doc, candidate)
  const layer: Layer = baked ?? imageLayerOf(doc, candidate)
  const index = active ? doc.layers.findIndex(item => item.id === active.id) : -1
  const layers = [...doc.layers]
  layers.splice(index >= 0 ? index + 1 : layers.length, 0, layer)
  return {
    choice,
    doc: { ...doc, layers, activeLayerId: layer.id },
    kind: 'layer',
    layerId: layer.id,
    replaceLayerId: null,
    region,
  }
}

/** Layer list with `replacement` swapped in at the position of `id`. */
export function replaceLayer(layers: readonly Layer[], id: string, replacement: Layer): Layer[] {
  return layers.map(layer => (layer.id === id ? replacement : layer))
}
