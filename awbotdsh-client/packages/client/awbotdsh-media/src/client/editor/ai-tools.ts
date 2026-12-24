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

/** What `image-layer-split` separates: one subject, text, or named objects. */
export type AiSplitMode = 'subject' | 'text' | 'objects'

/** What `image-cutout` keeps: the subject, a person, a product, or text. */
export type AiCutoutMode = 'subject' | 'person' | 'product' | 'text'

/** Target frame for `image-expand`; `original` keeps the canvas as is. */
export type AiExpandAspect = 'original' | '1:1' | '4:3' | '3:2' | '16:9' | '9:16' | '3:4' | '2:3'

/** Backdrop for `image-product-shot`. */
export type AiProductScene = 'studio' | 'lifestyle' | 'flat' | 'gradient'

/** Document specs `image-id-photo` crops to. */
export type AiIdPhotoSpec = '1inch' | '2inch' | 'small2' | 'big1' | 'passport' | 'visa' | 'custom'

/** Background color `image-id-photo` paints behind the portrait. */
export type AiIdPhotoBackdrop = 'white' | 'blue' | 'red' | 'gray' | 'keep'

/** Finished look `image-sketch-to-image` renders. */
export type AiSketchFinish = 'realistic' | 'illustration' | '3d' | 'ui' | 'floorplan'

/** Art style for `image-style`; `custom` uses the prompt. */
export type AiStyleName = 'anime' | 'oil' | 'watercolor' | 'cyberpunk' | 'render3d' | 'pixel' | 'sketch' | 'comic' | 'custom'

/** How much of the original composition `image-style` keeps. */
export type AiStyleStrength = 'light' | 'medium' | 'strong'

/** Backdrop color for `image-id-photo`. */
export type AiIdPhotoColor = 'white' | 'blue' | 'red'

/** Expression `image-expression` paints onto the portrait. */
export type AiExpression = 'smile' | 'laugh' | 'surprised' | 'serious' | 'wink' | 'sad' | 'custom'

/** Optional age shift `image-expression` applies. */
export type AiAgeShift = 'keep' | 'younger' | 'older'

/** Target language for `image-text-translate`. */
export type AiTranslateTarget = 'zh' | 'en' | 'ja' | 'ko' | 'fr' | 'es' | 'ru' | 'ar'

/** Tool-specific fields the panel keeps between runs. */
export interface AiToolSettings {
  /** Output size for generate/edit; empty means the model default. */
  readonly size: string
  readonly target: AiWatermarkTarget
  readonly strength: AiRestoreStrength
  /** Output size for restore; empty means the model default. */
  readonly scale: string
  readonly scope: AiEraseScope
  readonly splitMode: AiSplitMode
  /** Comma-separated objects for `splitMode: 'objects'`; empty splits the subject only. */
  readonly splitElements: string
  readonly cutoutMode: AiCutoutMode
  readonly expandAspect: AiExpandAspect
  readonly productScene: AiProductScene
  readonly idPhotoSpec: AiIdPhotoSpec
  readonly idPhotoBackdrop: AiIdPhotoBackdrop
  readonly sketchFinish: AiSketchFinish
  readonly styleName: AiStyleName
  readonly styleStrength: AiStyleStrength
  readonly backgroundBlend: 'keep' | 'match'
  readonly idPhotoColor: AiIdPhotoColor
  readonly expression: AiExpression
  readonly ageShift: AiAgeShift
  readonly translateTarget: AiTranslateTarget
}

/** Settings the panel starts from; every value is also a host default. */
export const AI_TOOL_DEFAULT_SETTINGS: AiToolSettings = {
  size: '1024x1024',
  target: 'watermark',
  strength: 'standard',
  scale: '',
  scope: 'all',
  splitMode: 'subject',
  splitElements: '',
  cutoutMode: 'subject',
  expandAspect: '16:9',
  productScene: 'studio',
  idPhotoSpec: '1inch',
  idPhotoBackdrop: 'white',
  sketchFinish: 'realistic',
  styleName: 'anime',
  styleStrength: 'medium',
  backgroundBlend: 'match',
  idPhotoColor: 'white',
  expression: 'smile',
  ageShift: 'keep',
  translateTarget: 'zh',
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

export const AI_SPLIT_MODES: ReadonlyArray<AiToolOption<AiSplitMode>> = [
  { value: 'subject', labelKey: 'Subject' },
  { value: 'text', labelKey: 'Text' },
  { value: 'objects', labelKey: 'Objects' },
]

export const AI_CUTOUT_MODES: ReadonlyArray<AiToolOption<AiCutoutMode>> = [
  { value: 'subject', labelKey: 'Subject' },
  { value: 'person', labelKey: 'Portrait' },
  { value: 'product', labelKey: 'Objects' },
  { value: 'text', labelKey: 'Text' },
]

/** Aspect choices; numeric ratios are rendered as-is, only `original` is translated. */
export const AI_EXPAND_ASPECT_VALUES: readonly AiExpandAspect[] = ['original', '1:1', '4:3', '3:2', '16:9', '9:16', '3:4', '2:3']

export const AI_PRODUCT_SCENES: ReadonlyArray<AiToolOption<AiProductScene>> = [
  { value: 'studio', labelKey: 'Studio' },
  { value: 'lifestyle', labelKey: 'Lifestyle' },
  { value: 'flat', labelKey: 'Flat lay' },
  { value: 'gradient', labelKey: 'Gradient' },
]

export const AI_ID_PHOTO_SPECS: ReadonlyArray<AiToolOption<AiIdPhotoSpec>> = [
  { value: '1inch', labelKey: 'One inch' },
  { value: '2inch', labelKey: 'Two inch' },
  { value: 'small2', labelKey: 'Small two inch' },
  { value: 'big1', labelKey: 'Large one inch' },
  { value: 'passport', labelKey: 'Passport' },
  { value: 'visa', labelKey: 'Visa' },
  { value: 'custom', labelKey: 'Custom' },
]

export const AI_ID_PHOTO_BACKDROPS: ReadonlyArray<AiToolOption<AiIdPhotoBackdrop>> = [
  { value: 'white', labelKey: 'White' },
  { value: 'blue', labelKey: 'Blue' },
  { value: 'red', labelKey: 'Red' },
  { value: 'gray', labelKey: 'Gray' },
  { value: 'keep', labelKey: 'Keep background' },
]

export const AI_SKETCH_FINISHES: ReadonlyArray<AiToolOption<AiSketchFinish>> = [
  { value: 'realistic', labelKey: 'Realistic' },
  { value: 'illustration', labelKey: 'Illustration' },
  { value: '3d', labelKey: '3D render' },
  { value: 'ui', labelKey: 'UI mockup' },
  { value: 'floorplan', labelKey: 'Floor plan' },
]

export const AI_STYLE_NAMES: ReadonlyArray<AiToolOption<AiStyleName>> = [
  { value: 'anime', labelKey: 'Anime' },
  { value: 'oil', labelKey: 'Oil painting' },
  { value: 'watercolor', labelKey: 'Watercolor' },
  { value: 'cyberpunk', labelKey: 'Cyberpunk' },
  { value: 'render3d', labelKey: '3D render' },
  { value: 'pixel', labelKey: 'Pixel art' },
  { value: 'sketch', labelKey: 'Sketch' },
  { value: 'comic', labelKey: 'Comic' },
  { value: 'custom', labelKey: 'Custom' },
]

export const AI_STYLE_STRENGTHS: ReadonlyArray<AiToolOption<AiStyleStrength>> = [
  { value: 'light', labelKey: 'Light' },
  { value: 'medium', labelKey: 'Medium' },
  { value: 'strong', labelKey: 'Strong' },
]

export const AI_BACKGROUND_BLENDS: ReadonlyArray<AiToolOption<'keep' | 'match'>> = [
  { value: 'keep', labelKey: 'Keep light' },
  { value: 'match', labelKey: 'Match light' },
]

export const AI_ID_PHOTO_COLORS: ReadonlyArray<AiToolOption<AiIdPhotoColor>> = [
  { value: 'white', labelKey: 'White' },
  { value: 'blue', labelKey: 'Blue' },
  { value: 'red', labelKey: 'Red' },
]

export const AI_EXPRESSIONS: ReadonlyArray<AiToolOption<AiExpression>> = [
  { value: 'smile', labelKey: 'Smile' },
  { value: 'laugh', labelKey: 'Laugh' },
  { value: 'surprised', labelKey: 'Surprised' },
  { value: 'serious', labelKey: 'Serious' },
  { value: 'wink', labelKey: 'Wink' },
  { value: 'sad', labelKey: 'Sad' },
  { value: 'custom', labelKey: 'Custom' },
]

/** Target languages; every value is its own label, so no dictionary entry is needed. */
export const AI_TRANSLATE_TARGETS: readonly AiTranslateTarget[] = ['zh', 'en', 'ja', 'ko', 'fr', 'es', 'ru', 'ar']

export const AI_AGE_SHIFTS: ReadonlyArray<AiToolOption<AiAgeShift>> = [
  { value: 'keep', labelKey: 'Keep' },
  { value: 'younger', labelKey: 'Younger' },
  { value: 'older', labelKey: 'Older' },
]

/** Section a capability is listed under in the panel. */
export type AiToolGroup = 'generate' | 'edit' | 'repair' | 'portrait'

/** One capability as the panel lists it. */
export interface AiImageToolDef {
  readonly id: AiImageToolId
  /** English dictionary key; `translateEditorString` owns every locale. */
  readonly titleKey: EditorSourceKey
  readonly descKey: EditorSourceKey
  /** Panel section; the tab grid renders one block per group in this order. */
  readonly group: AiToolGroup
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
  group: 'edit',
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
    group: 'generate',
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
    group: 'edit',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: true,
  },
  {
    id: 'image-restore',
    titleKey: 'Restore & upscale',
    descKey: 'Repair noise and upscale the canvas while keeping the composition.',
    group: 'edit',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-smart-erase',
    titleKey: 'Smart erase',
    descKey: 'Erase subtitles, badges or overlays; the selection becomes the mask.',
    group: 'edit',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: true,
    selectionBox: false,
  },
  {
    id: 'image-layer-split',
    titleKey: 'Layer split',
    descKey: 'Split the canvas into separate transparent layers by subject, text or objects.',
    group: 'edit',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-cutout',
    titleKey: 'Cutout',
    descKey: 'Cut the subject out of the canvas onto a transparent layer.',
    group: 'edit',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-expand',
    titleKey: 'Expand',
    descKey: 'Extend the canvas to another aspect ratio, filling the new area naturally.',
    group: 'edit',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-face-swap',
    titleKey: 'Face swap',
    descKey: 'Swap the face in the canvas with a face from a reference layer.',
    group: 'portrait',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-outfit',
    titleKey: 'Outfit',
    descKey: 'Replace the clothing in the canvas with a reference garment or a description.',
    group: 'portrait',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-inpaint',
    titleKey: 'Inpaint',
    descKey: 'Redraw only the selected area from a description; the rest stays untouched.',
    group: 'edit',
    needsCanvas: true,
    requiresPrompt: true,
    selectionMask: true,
    selectionBox: false,
  },
  {
    id: 'image-style',
    titleKey: 'Style',
    descKey: 'Restyle the canvas as anime, oil, watercolor and more; extra layers are style references.',
    group: 'edit',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-bg-replace',
    titleKey: 'Background',
    descKey: 'Replace the background with a reference layer or a described scene.',
    group: 'edit',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-colorize',
    titleKey: 'Colorize',
    descKey: 'Colorize or restore an old photo, or do both, keeping the original composition.',
    group: 'portrait',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-product-shot',
    titleKey: 'Product shot',
    descKey: 'Place the canvas product in a studio, lifestyle, flat-lay or gradient scene.',
    group: 'portrait',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-id-photo',
    titleKey: 'ID photo',
    descKey: 'Crop the canvas to an ID photo size and swap the background color.',
    group: 'portrait',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-sketch-to-image',
    titleKey: 'Sketch to image',
    descKey: 'Turn the canvas sketch into a finished realistic, illustration, 3D, UI or floor plan image.',
    group: 'repair',
    needsCanvas: true,
    requiresPrompt: true,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-expression',
    titleKey: 'Expression',
    descKey: 'Change the portrait expression, with an optional age shift, keeping identity and scene.',
    group: 'portrait',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
  {
    id: 'image-text-translate',
    titleKey: 'Translate text',
    descKey: 'Read the text in the canvas, translate it and redraw it in place.',
    group: 'edit',
    needsCanvas: true,
    requiresPrompt: false,
    selectionMask: false,
    selectionBox: false,
  },
]

/** Look one capability up; unknown ids read as the editing tool. */
export function aiImageTool(id: string): AiImageToolDef {
  return AI_IMAGE_TOOLS.find(tool => tool.id === id) ?? IMAGE_EDIT_TOOL
}

/** Section order and title keys of the tool grid. */
export const AI_TOOL_GROUPS: ReadonlyArray<{ id: AiToolGroup; titleKey: EditorSourceKey }> = [
  { id: 'generate', titleKey: 'Generate' },
  { id: 'edit', titleKey: 'Edit' },
  { id: 'repair', titleKey: 'Repair' },
  { id: 'portrait', titleKey: 'Portrait & scene' },
]

/**
 * Tools matching a search query, grouped in {@link AI_TOOL_GROUPS} order.
 *
 * Matching runs against the English title and description (the dictionary
 * source strings), case-insensitively; an empty query keeps everything.
 * Groups left empty are dropped, so the grid never renders an empty heading.
 * @param query - user-typed filter; trimmed and compared case-insensitively.
 * @param tools - catalogue to filter; defaults to {@link AI_IMAGE_TOOLS}.
 */
export function groupedAiTools(
  query: string,
  tools: readonly AiImageToolDef[] = AI_IMAGE_TOOLS,
): Array<{ id: AiToolGroup; titleKey: EditorSourceKey; tools: AiImageToolDef[] }> {
  const needle = query.trim().toLowerCase()
  const matches = tools.filter(tool => needle === ''
    || `${tool.titleKey} ${tool.descKey}`.toLowerCase().includes(needle))
  return AI_TOOL_GROUPS
    .map(group => ({ ...group, tools: matches.filter(tool => tool.group === group.id) }))
    .filter(group => group.tools.length > 0)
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
  if (tool === 'image-layer-split') {
    input.mode = settings.splitMode
    const elements = settings.splitElements.trim()
    if (elements) input.elements = elements
    return input
  }
  if (tool === 'image-cutout') {
    input.mode = settings.cutoutMode
    if (text) input.prompt = text
    return input
  }
  if (tool === 'image-expand') {
    input.aspect = settings.expandAspect
    if (text) input.prompt = text
    return input
  }
  if (tool === 'image-face-swap' || tool === 'image-outfit') {
    if (text) input.prompt = text
    return input
  }
  if (tool === 'image-inpaint' || tool === 'image-colorize') {
    if (text) input.prompt = text
    return input
  }
  if (tool === 'image-style') {
    input.style = settings.styleName
    input.strength = settings.styleStrength
    if (text) input.prompt = text
    return input
  }
  if (tool === 'image-bg-replace') {
    input.blend = settings.backgroundBlend
    if (text) input.prompt = text
    return input
  }
  if (tool === 'image-product-shot') {
    input.scene = settings.productScene
    if (text) input.prompt = text
    return input
  }
  if (tool === 'image-id-photo') {
    input.spec = settings.idPhotoSpec
    input.bg = settings.idPhotoColor
    if (text) input.prompt = text
    return input
  }
  if (tool === 'image-sketch-to-image') {
    input.finish = settings.sketchFinish
    if (text) input.prompt = text
    return input
  }
  if (tool === 'image-expression') {
    input.expression = settings.expression
    input.age = settings.ageShift
    if (text) input.prompt = text
    return input
  }
  if (tool === 'image-text-translate') {
    input.target = settings.translateTarget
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
