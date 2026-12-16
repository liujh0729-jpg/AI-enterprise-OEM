/**
 * Editor-owned catalogue and request builder for the 「AI图像工具」 panel.
 *
 * The host toolbox owns what a tool *runs* (the tool kinds the client SDK submits
 * and their input keys). This module only mirrors that surface for the editor:
 * which capabilities the panel offers, which settings each one exposes, how the
 * current document, selection and model become a submit payload, and how an AI
 * result enters the editor's history as a new layer or a new document.
 *
 * Copy is never stored here: entries carry editor dictionary keys, so all eight
 * locales come from `editor-translations.ts`.
 */
import type { AiImageToolKind } from './ai.js'
import type { EditorSourceKey } from './editor-translations.js'
import {
  DEFAULT_ADJUSTMENTS, selectionBounds, uid,
  type EditorDoc, type ImageLayer, type Selection,
} from './types.js'

/** Image capabilities the editor panel absorbs from the toolbox. */
export type AiImageToolId = AiImageToolKind

/** What `image-watermark` removes; `custom` uses the prompt alone. */
export type AiWatermarkTarget = 'watermark' | 'text' | 'icons' | 'all' | 'custom'

/** Which material `image-restore` focuses on. */
export type AiRestoreStrength = 'standard' | 'detail' | 'face'

/** Which overlay layer `image-smart-erase` cleans. */
export type AiEraseScope = 'subtitle' | 'overlay' | 'all'

/** Tool-specific fields the panel keeps between runs. */
export interface AiToolSettings {
  /** Output size for generate/edit; empty means the model default. */
  readonly size: string
  readonly target: AiWatermarkTarget
  readonly strength: AiRestoreStrength
  /** Output size for restore; empty means the model default. */
  readonly scale: string
  readonly scope: AiEraseScope
}

/** Settings the panel starts from; every value is also a host default. */
export const AI_TOOL_DEFAULT_SETTINGS: AiToolSettings = {
  size: '1024x1024',
  target: 'watermark',
  strength: 'standard',
  scale: '',
  scope: 'all',
}

/** One labelled option; the label is an editor dictionary key. */
export interface AiToolOption<T extends string = string> {
  readonly value: T
  readonly labelKey: EditorSourceKey
}

/** Sizes `image-generate` accepts. */
export const AI_GENERATE_SIZES: readonly string[] = [
  '1024x1024', '1024x1536', '1536x1024', '1280x720', '720x1280', 'auto',
]

/** Sizes `image-edit` accepts. */
export const AI_EDIT_SIZES: readonly string[] = ['1024x1024', '1024x1536', '1536x1024', 'auto']

/** Sizes `image-restore` accepts. */
export const AI_RESTORE_SCALES: readonly string[] = [
  '1024x1024', '1536x1024', '1024x1536', '2048x2048', 'auto',
]

export const AI_WATERMARK_TARGETS: ReadonlyArray<AiToolOption<AiWatermarkTarget>> = [
  { value: 'watermark', labelKey: 'Watermark' },
  { value: 'text', labelKey: 'Text' },
  { value: 'icons', labelKey: 'Icons' },
  { value: 'all', labelKey: 'All' },
  { value: 'custom', labelKey: 'Custom' },
]

export const AI_RESTORE_STRENGTHS: ReadonlyArray<AiToolOption<AiRestoreStrength>> = [
  { value: 'standard', labelKey: 'General' },
  { value: 'detail', labelKey: 'Detail' },
  { value: 'face', labelKey: 'Portrait' },
]

export const AI_ERASE_SCOPES: ReadonlyArray<AiToolOption<AiEraseScope>> = [
  { value: 'subtitle', labelKey: 'Subtitles' },
  { value: 'overlay', labelKey: 'Badges' },
  { value: 'all', labelKey: 'All' },
]

/** One capability as the panel lists it. */
export interface AiImageToolDef {
  readonly id: AiImageToolId
  /** English dictionary key; `translateEditorString` owns every locale. */
  readonly titleKey: EditorSourceKey
  readonly descKey: EditorSourceKey
  /** `false` only for text-to-image, which works without an open document. */
  readonly needsCanvas: boolean
  /** The prompt is required for the whole tool (watermark only when custom). */
  readonly requiresPrompt: boolean
  /** The current selection becomes the edit mask. */
  readonly selectionMask: boolean
  /** The current selection bounds become the normalized region box. */
  readonly selectionBox: boolean
}

/** Default capability: the panel also falls back here for an unknown id. */
const IMAGE_EDIT_TOOL: AiImageToolDef = {
  id: 'image-edit',
  titleKey: 'Image to image',
  descKey: 'Edit the current canvas with a prompt; the selection becomes the mask.',
  needsCanvas: true,
  requiresPrompt: true,
  selectionMask: true,
  selectionBox: false,
}

/** Panel order: create, then the four canvas operations. */
export const AI_IMAGE_TOOLS: readonly AiImageToolDef[] = [
  {
    id: 'image-generate',
    titleKey: 'Text to image',
    descKey: 'Generate an image from a prompt; the result becomes a new document or layer.',
    needsCanvas: false,
    requiresPrompt: true,
    selectionMask: false,
    selectionBox: false,
  },
  IMAGE_EDIT_TOOL,
  {
    id: 'image-watermark',
    titleKey: 'Remove watermark',
    descKey: 'Remove watermarks, text or icons; the selection limits the region.',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: true,
  },
  {
    id: 'image-restore',
    titleKey: 'Restore & upscale',
    descKey: 'Repair noise and upscale the canvas while keeping the composition.',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-smart-erase',
    titleKey: 'Smart erase',
    descKey: 'Erase subtitles, badges or overlays; the selection becomes the mask.',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: true,
    selectionBox: false,
  },
]

/** Look one capability up; unknown ids read as the editing tool. */
export function aiImageTool(id: string): AiImageToolDef {
  return AI_IMAGE_TOOLS.find(tool => tool.id === id) ?? IMAGE_EDIT_TOOL
}

/** Whether the prompt must be filled before this tool can run. */
export function aiToolNeedsPrompt(tool: AiImageToolId, settings: AiToolSettings): boolean {
  if (tool === 'image-generate' || tool === 'image-edit') return true
  return tool === 'image-watermark' && settings.target === 'custom'
}

/** A selection reduced to the normalized region box the watermark tool takes. */
export function selectionRegion(
  selection: Selection | null,
  width: number,
  height: number,
): { x: number; y: number; width: number; height: number } | null {
  if (!selection || width <= 0 || height <= 0) return null
  const bounds = selectionBounds(selection)
  if (bounds.width <= 0.5 || bounds.height <= 0.5) return null
  const x = Math.min(1, Math.max(0, bounds.x / width))
  const y = Math.min(1, Math.max(0, bounds.y / height))
  return {
    x,
    y,
    width: Math.min(1 - x, bounds.width / width),
    height: Math.min(1 - y, bounds.height / height),
  }
}

/** One uploaded canvas (and optional mask) plus the resolved model. */
export interface AiToolSource {
  readonly image?: { relative: string; url: string; name: string; bytes: number } | null
  /** Extra reference images, sent after the source in the same `images` list. */
  readonly references?: readonly { relative: string; url: string; name: string; bytes: number }[]
  readonly mask?: { relative: string; url: string; name: string; bytes: number } | null
  readonly box?: { x: number; y: number; width: number; height: number } | null
  /** Resolved image model; empty means the panel must block the run. */
  readonly model: string
}

/**
 * Build the `/api/drama/tools/submit` input for one capability.
 *
 * Keys mirror the host executors: `prompt`/`size` for generate, `images`/
 * `mask`/`prompt`/`size` for edit, `target`/`box` for watermark, `strength`/
 * `scale` for restore and `scope`/`mask` for smart erase.
 * @param tool - capability being run.
 * @param settings - panel values for this tool.
 * @param prompt - trimmed prompt; empty omits the key for optional prompts.
 * @param source - uploaded canvas, selection-derived mask/box and resolved model.
 * @returns the submit payload; throws when a canvas tool has no uploaded image.
 */
export function buildAiToolInput(
  tool: AiImageToolId,
  settings: AiToolSettings,
  prompt: string,
  source: AiToolSource,
): Record<string, unknown> {
  const input: Record<string, unknown> = {}
  if (source.model) input.model = source.model
  const text = prompt.trim()
  if (tool === 'image-generate') {
    input.prompt = text
    if (settings.size) input.size = settings.size
    return input
  }
  if (!source.image) throw new Error('AI tool needs a canvas image')
  input.images = [source.image, ...(source.references ?? [])].slice(0, 4)
  if (tool === 'image-edit') {
    if (source.mask) input.mask = source.mask
    input.prompt = text
    if (settings.size) input.size = settings.size
    return input
  }
  if (tool === 'image-watermark') {
    input.target = settings.target
    if (source.box) input.box = source.box
    if (text) input.prompt = text
    return input
  }
  if (tool === 'image-restore') {
    input.strength = settings.strength
    if (settings.scale) input.scale = settings.scale
    if (text) input.prompt = text
    return input
  }
  if (source.mask) input.mask = source.mask
  input.scope = settings.scope
  if (text) input.prompt = text
  return input
}

/** Where an AI result lands: a new layer on the open document, or a new one. */
export interface AiResultPlacement {
  readonly doc: EditorDoc
  readonly kind: 'layer' | 'document'
  readonly layerId: string
}

/**
 * Turn one AI result image into editor history input.
 *
 * With a document open the result is appended as a top image layer (undoable
 * through `pushHistory`); without one it becomes a new document sized to the
 * result, so text-to-image can start a canvas from nothing.
 * @param doc - document the editor currently shows, or null.
 * @param label - layer/document name, usually the localized tool title.
 * @param image - decoded result bitmap.
 * @param src - media URL the layer keeps for later re-use.
 * @param width - result pixel width.
 * @param height - result pixel height.
 */
export function aiResultPlacement(
  doc: EditorDoc | null,
  label: string,
  image: HTMLImageElement,
  src: string,
  width: number,
  height: number,
): AiResultPlacement {
  const layer: ImageLayer = {
    id: uid(), kind: 'image', name: label, image, src, width, height,
    visible: true, opacity: 100, blendMode: 'source-over', x: 0, y: 0,
    adjustments: { ...DEFAULT_ADJUSTMENTS },
  }
  if (doc) {
    return {
      doc: { ...doc, layers: [...doc.layers, layer], activeLayerId: layer.id },
      kind: 'layer',
      layerId: layer.id,
    }
  }
  return {
    doc: { name: label, width, height, layers: [layer], groups: [], activeLayerId: layer.id },
    kind: 'document',
    layerId: layer.id,
  }
}
