/**
 * Translates an ag-psd text layer into the fields of the editor's editable
 * `TextLayer`, so PSD import can keep text editable instead of rasterizing it.
 *
 * Photoshop stores text twice: a pixel-space rectangle on the layer, and the
 * text engine's style data (`LayerTextData`). Every value here is a pure
 * mapping of those numbers — nothing touches a canvas, a document or the DOM —
 * so the mapping is testable with hand-built fixtures. Unsupported text (empty,
 * vertical, on a path) is reported instead of approximated.
 */
import type { Justification, Layer, LayerTextData, TextStyle } from 'ag-psd'
import { psdColorToHex } from './psd-effects.js'
import type { TextAlign, TextLayer } from './types.js'

/** Editable text fields derived from one PSD text layer. */
export interface PsdTextMapping {
  text: string
  fontSize: number
  fontFamily: string
  color: string
  align: TextAlign
  maxWidth: number
  lineHeight: number
  letterSpacing: number
  x: number
  y: number
}

/** Font size used when neither the engine data nor the layer bounds say one. */
const DEFAULT_FONT_SIZE = 16
/** Photoshop sizes text boxes relative to the bounds height; this is the divisor. */
const BOUNDS_TO_FONT_SIZE = 20
/** Line height as a multiple of the font size when the engine data has no leading. */
const FALLBACK_LINE_HEIGHT = 1.3
/** Photoshop tracking is stored in thousandths of an em. */
const TRACKING_PER_EM = 1000
const DEFAULT_COLOR = '#ffffff'
const DEFAULT_FONT = 'sans-serif'
const DEFAULT_LAYER_NAME = 'Text'
/** Digits kept on a tracking-derived letter spacing; float noise is not meaningful. */
const LETTER_SPACING_PRECISION = 4

/**
 * PostScript style tokens Photoshop appends to a family name (`HelveticaNeue-Bold`,
 * `Arial-BoldMT`). They select a face, so a family name has to drop them.
 */
const FONT_STYLE_TOKENS = new Set([
  'regular', 'normal', 'roman', 'book',
  'bold', 'italic', 'oblique', 'bolditalic', 'boldoblique', 'italicbold',
  'light', 'extralight', 'ultralight', 'semibold', 'demibold', 'medium',
  'black', 'heavy', 'thin', 'condensed', 'narrow',
  // Photoshop's two-letter abbreviations for bold and italic faces.
  'bd', 'it',
])

const FONT_UNIT = /(?:ps)?mt$/i
const CAMEL_WORD = /([a-z0-9])([A-Z])/g

/** Left/center/right per PSD justification; `justify-*` variants keep their side. */
const ALIGN_BY_JUSTIFICATION: Record<Justification, TextAlign> = {
  left: 'left',
  right: 'right',
  center: 'center',
  'justify-left': 'left',
  'justify-right': 'right',
  'justify-center': 'center',
  'justify-all': 'left',
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** Reads a PSD length, which ag-psd reports either as a number or as `{ units, value }`. */
function unitNumber(value: unknown): number | undefined {
  if (isFiniteNumber(value)) return value
  if (typeof value !== 'object' || value === null) return undefined
  const numeric = (value as { value?: unknown }).value
  return isFiniteNumber(numeric) ? numeric : undefined
}

/** Photoshop separates lines with CR; the editor's canvas layout uses LF. */
function normalizeText(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n') : ''
}

/** Drops Photoshop's face suffix from a PostScript font name. */
function stripFontStyle(name: string): string {
  const parts = name.split('-')
  while (parts.length > 1) {
    const tail = (parts[parts.length - 1] ?? '').toLowerCase().replace(/[\s_]+/g, '').replace(FONT_UNIT, '')
    if (!FONT_STYLE_TOKENS.has(tail)) break
    parts.pop()
  }
  return parts.join('-').replace(FONT_UNIT, '').trim()
}

/** Removes the markers Photoshop puts in front of substituted or invisible fonts. */
function cleanFontName(raw: string | undefined): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim().replace(/^[._$#\s]+/, '').replace(/^PS[-_]/i, '').trim()
  if (!trimmed || /^adobeinvisfont$/i.test(trimmed)) return ''
  return stripFontStyle(trimmed)
}

/** `HelveticaNeue` / `PingFangSC` read as the CSS families `Helvetica Neue` / `PingFang SC`. */
function spaceFontName(name: string): string {
  return name.replace(CAMEL_WORD, '$1 $2').replace(/\s+/g, ' ').trim()
}

/**
 * Builds a CSS font-family list: the layer's family (spaced first, then its
 * PostScript spelling), then `fallbackFont`, then a generic family. Duplicates
 * are dropped case-insensitively, and an unusable name alone yields
 * `fallbackFont` or `sans-serif`.
 */
function buildFontFamily(raw: string | undefined, fallbackFont: string | undefined): string {
  const names: string[] = []
  const push = (value: string): void => {
    // A stray quote would break the single-quoted CSS list; a name left empty is unusable.
    const name = value.trim().replace(/'/g, '')
    if (!name) return
    if (names.some(existing => existing.toLowerCase() === name.toLowerCase())) return
    names.push(name)
  }
  const family = cleanFontName(raw)
  if (family) {
    push(spaceFontName(family))
    push(family)
  }
  const fallback = cleanFontName(fallbackFont)
  if (fallback) push(spaceFontName(fallback))
  if (names.length === 0) return DEFAULT_FONT
  return [...names.map(name => `'${name}'`), DEFAULT_FONT].join(', ')
}

/** Layer bounds height in pixels, or `undefined` when the layer carries none. */
function layerBoundsHeight(layer: Layer): number | undefined {
  if (!isFiniteNumber(layer.top) || !isFiniteNumber(layer.bottom)) return undefined
  const height = Math.abs(layer.bottom - layer.top)
  return height > 0 ? height : undefined
}

function fontSizeOf(layer: Layer, style: TextStyle | undefined): number {
  if (isFiniteNumber(style?.fontSize) && style.fontSize > 0) return style.fontSize
  const height = layerBoundsHeight(layer)
  if (height !== undefined) return height / BOUNDS_TO_FONT_SIZE
  return DEFAULT_FONT_SIZE
}

/** Paragraph justification; a run-level style wins only when the layer has none. */
function justificationOf(text: LayerTextData): Justification | undefined {
  return text.paragraphStyle?.justification ?? text.paragraphStyleRuns?.[0]?.style.justification
}

function alignOf(text: LayerTextData): TextAlign {
  const justification = justificationOf(text)
  const align = justification === undefined ? undefined : ALIGN_BY_JUSTIFICATION[justification]
  return align ?? 'left'
}

/**
 * Width of a box text frame in pixels, or 0 for point text. The engine-data
 * box bounds (`[left, top, right, bottom]`) win over the descriptor bounds,
 * which win over the text block rectangle on the layer.
 */
function maxWidthOf(text: LayerTextData): number {
  if (text.shapeType !== 'box') return 0
  const box = text.boxBounds
  if (Array.isArray(box) && box.length >= 3) {
    const width = Math.abs((unitNumber(box[2]) ?? 0) - (unitNumber(box[0]) ?? 0))
    if (width > 0) return width
  }
  const bounds = text.bounds
  if (bounds) {
    const left = unitNumber(bounds.left)
    const right = unitNumber(bounds.right)
    if (left !== undefined && right !== undefined) {
      const width = Math.abs(right - left)
      if (width > 0) return width
    }
  }
  const left = unitNumber(text.left)
  const right = unitNumber(text.right)
  if (left !== undefined && right !== undefined) {
    const width = Math.abs(right - left)
    if (width > 0) return width
  }
  return 0
}

/**
 * Text origin in layer/document pixels: the click point Photoshop recorded,
 * else the layer's top-left, else the text block origin. Non-finite values
 * fall through, and a fully unknown origin is 0.
 */
function positionOf(layer: Layer, text: LayerTextData): { x: number; y: number } {
  const clickX = unitNumber(text.clickPoint?.x)
  const clickY = unitNumber(text.clickPoint?.y)
  if (clickX !== undefined && clickY !== undefined) return { x: clickX, y: clickY }
  const layerX = unitNumber(layer.left)
  const layerY = unitNumber(layer.top)
  if (layerX !== undefined && layerY !== undefined) return { x: layerX, y: layerY }
  return { x: unitNumber(text.left) ?? 0, y: unitNumber(text.top) ?? 0 }
}

function lineHeightOf(style: TextStyle | undefined, fontSize: number): number {
  const leading = style?.leading
  if (isFiniteNumber(leading) && leading > 0) return leading
  return fontSize * FALLBACK_LINE_HEIGHT
}

function letterSpacingOf(style: TextStyle | undefined, fontSize: number): number {
  const tracking = style?.tracking
  if (!isFiniteNumber(tracking)) return 0
  const spacing = (tracking / TRACKING_PER_EM) * fontSize
  const factor = 10 ** LETTER_SPACING_PRECISION
  return Math.round(spacing * factor) / factor
}

/**
 * Whether this layer can become an editable text layer. Requires non-blank
 * text, a point or box shape (the ag-psd default when unset) and horizontal
 * orientation; vertical text and text on a path have no editor equivalent.
 *
 * @param layer - the PSD layer; its own `text` is used when `textData` is omitted.
 * @param textData - the layer's text engine data.
 */
export function isEditablePsdText(layer: Layer, textData?: LayerTextData | null): boolean {
  const text = textData ?? layer.text
  if (!text) return false
  if (normalizeText(text.text).trim() === '') return false
  if (text.orientation === 'vertical') return false
  if (text.textOnPath) return false
  // 解析出的 PSD 可能带本机枚举之外的值，按原始字符串判断，缺失时视为可编辑。
  const shapeType: string | undefined = text.shapeType
  return shapeType === undefined || shapeType === 'point' || shapeType === 'box'
}

/**
 * Maps a PSD text layer onto editable text values.
 *
 * @param layer - the PSD layer supplying the name and, when the engine data has
 *   no click point, the document-space origin.
 * @param textData - the layer's text engine data.
 * @param fallbackFont - CSS family inserted before the generic fallback when
 *   the PSD names no usable font.
 * @returns the mapped values, or `null` for text the editor cannot represent
 *   (empty, vertical, or on a path).
 */
export function psdTextToEditorText(
  layer: Layer,
  textData: LayerTextData | null | undefined,
  fallbackFont?: string,
): PsdTextMapping | null {
  if (!textData || !isEditablePsdText(layer, textData)) return null
  const style = textData.style
  const fontSize = fontSizeOf(layer, style)
  const { x, y } = positionOf(layer, textData)
  return {
    text: normalizeText(textData.text),
    fontSize,
    fontFamily: buildFontFamily(style?.font?.name, fallbackFont),
    color: psdColorToHex(style?.fillColor, DEFAULT_COLOR),
    align: alignOf(textData),
    maxWidth: maxWidthOf(textData),
    lineHeight: lineHeightOf(style, fontSize),
    letterSpacing: letterSpacingOf(style, fontSize),
    x,
    y,
  }
}

/**
 * Convenience wrapper over {@link psdTextToEditorText} producing everything a
 * `TextLayer` needs except the document-owned fields (`id`, `visible`,
 * `opacity`, `blendMode`, `adjustments`), which the importer fills in.
 *
 * @returns the layer draft, or `null` when the text is not editable.
 */
export function psdTextToTextLayer(
  layer: Layer,
  textData: LayerTextData | null | undefined,
  fallbackFont?: string,
): Omit<TextLayer, 'id' | 'visible' | 'opacity' | 'blendMode' | 'adjustments'> | null {
  const mapping = psdTextToEditorText(layer, textData, fallbackFont)
  if (!mapping) return null
  return {
    kind: 'text',
    name: layer.name?.trim() || DEFAULT_LAYER_NAME,
    x: mapping.x,
    y: mapping.y,
    text: mapping.text,
    fontSize: mapping.fontSize,
    fontFamily: mapping.fontFamily,
    color: mapping.color,
    align: mapping.align,
    maxWidth: mapping.maxWidth,
    lineHeight: mapping.lineHeight,
    letterSpacing: mapping.letterSpacing,
  }
}
