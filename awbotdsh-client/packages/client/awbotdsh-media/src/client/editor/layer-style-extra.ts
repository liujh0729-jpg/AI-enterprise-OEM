/**
 * Rendering helpers for the layer effects the editor does not apply yet:
 * pattern overlay, bevel/emboss, and satin. Each helper paints onto the
 * caller's target context and uses `content` only as the alpha source, so no
 * helper allocates an offscreen canvas and every helper is testable without a
 * DOM.
 */

/** Slider bounds mirrored from the layer-style panel; out-of-range input is clamped. */
const PATTERN_SCALE_MIN = 0.05
const PATTERN_SCALE_MAX = 8
const BEVEL_SIZE_MAX = 60
const BEVEL_DEPTH_MAX = 10
const SATIN_SIZE_MAX = 60
const SATIN_DISTANCE_MAX = 60

/** Pattern overlay: fills the content alpha with a repeated pattern canvas. */
export interface PatternOverlayStyle {
  enabled: boolean
  pattern: HTMLCanvasElement | null
  scale: number
  opacity: number
  blendMode: GlobalCompositeOperation
}

/** Bevel/emboss: offset highlight and shadow silhouettes around the content edge. */
export interface BevelStyle {
  enabled: boolean
  size: number
  depth: number
  angle: number
  highlightColor: string
  shadowColor: string
  opacity: number
}

/** Satin: an inset sheen band crossing the content at an angle. */
export interface SatinStyle {
  enabled: boolean
  color: string
  opacity: number
  distance: number
  angle: number
  size: number
}

/** The additive effects grouped so a single call can render all of them. */
export interface ExtraLayerStyle {
  patternOverlay: PatternOverlayStyle
  bevel: BevelStyle
  satin: SatinStyle
}

export const DEFAULT_EXTRA_LAYER_STYLE: ExtraLayerStyle = {
  patternOverlay: { enabled: false, pattern: null, scale: 1, opacity: 100, blendMode: 'source-over' },
  bevel: {
    enabled: false,
    size: 8,
    depth: 2,
    angle: 120,
    highlightColor: '#ffffff',
    shadowColor: '#000000',
    opacity: 60,
  },
  satin: { enabled: false, color: '#000000', opacity: 50, distance: 10, angle: 19, size: 12 },
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Read a numeric slider position as a bounded extent; non-finite input disables the pass. */
function extent(value: number, max: number): number {
  return Number.isFinite(value) ? clamp(value, 0, max) : 0
}

/** Canvas opacity is 0..1 while the style stores 0..100. */
function alphaOf(opacity: number): number {
  return Number.isFinite(opacity) ? clamp(opacity, 0, 100) / 100 : 0
}

/** Canvas angles wrap at 360 degrees; non-finite input falls back to 0. */
function radiansOf(angle: number): number {
  const degrees = Number.isFinite(angle) ? ((angle % 360) + 360) % 360 : 0
  return (degrees * Math.PI) / 180
}

/** Fill dimensions: a non-positive argument falls back to the content canvas size. */
function boxSize(width: number, height: number, content: HTMLCanvasElement): [number, number] {
  const fallbackWidth = content.width
  const fallbackHeight = content.height
  const w = Number.isFinite(width) && width > 0 ? width : fallbackWidth
  const h = Number.isFinite(height) && height > 0 ? height : fallbackHeight
  return [Math.max(0, Math.round(w)), Math.max(0, Math.round(h))]
}

/**
 * Fill the content alpha with `style.pattern` repeated at `style.scale`.
 * `blendMode` stays with the caller: the fill must composite `source-atop` to
 * stay inside the content, and Canvas allows one composite operation per pass.
 */
export function applyPatternOverlay(
  ctx: CanvasRenderingContext2D,
  content: HTMLCanvasElement,
  style: PatternOverlayStyle,
  width: number,
  height: number,
): void {
  if (!style.enabled || !style.pattern) return
  const opacity = alphaOf(style.opacity)
  if (opacity <= 0) return
  const scale = Number.isFinite(style.scale)
    ? clamp(style.scale, PATTERN_SCALE_MIN, PATTERN_SCALE_MAX)
    : 1
  const pattern = ctx.createPattern(style.pattern, 'repeat')
  if (!pattern) return
  if (typeof pattern.setTransform === 'function') {
    pattern.setTransform({ a: scale, b: 0, c: 0, d: scale, e: 0, f: 0 })
  }
  const [w, h] = boxSize(width, height, content)
  if (w <= 0 || h <= 0) return
  ctx.save()
  ctx.globalCompositeOperation = 'source-atop'
  ctx.globalAlpha = opacity
  ctx.fillStyle = pattern
  ctx.fillRect(0, 0, w, h)
  ctx.restore()
}

/**
 * Approximate a bevel/emboss: a blurred, color-tinted silhouette offset toward
 * the light plus a darker one offset away from it, both clipped by the content
 * alpha the caller already drew (`source-atop`).
 */
export function applyBevel(
  ctx: CanvasRenderingContext2D,
  content: HTMLCanvasElement,
  style: BevelStyle,
  width: number,
  height: number,
): void {
  if (!style.enabled) return
  const size = extent(style.size, BEVEL_SIZE_MAX)
  const depth = extent(style.depth, BEVEL_DEPTH_MAX)
  const opacity = alphaOf(style.opacity)
  if (opacity <= 0) return
  const [w, h] = boxSize(width, height, content)
  if (w <= 0 || h <= 0) return
  const radians = radiansOf(style.angle)
  const dx = Math.cos(radians) * depth
  const dy = Math.sin(radians) * depth
  const pass = (color: string, offsetX: number, offsetY: number): void => {
    ctx.save()
    ctx.globalCompositeOperation = 'source-atop'
    ctx.globalAlpha = opacity
    ctx.filter = size > 0 ? `blur(${size / 2}px)` : 'none'
    ctx.shadowColor = color
    ctx.shadowBlur = size
    ctx.shadowOffsetX = offsetX
    ctx.shadowOffsetY = offsetY
    ctx.drawImage(content, 0, 0, w, h)
    ctx.restore()
  }
  pass(style.highlightColor, -dx, -dy)
  pass(style.shadowColor, dx, dy)
}

/**
 * Approximate satin: a blurred color band crossing the content at `style.angle`,
 * shifted by `distance` and clipped by the content alpha.
 */
export function applySatin(
  ctx: CanvasRenderingContext2D,
  content: HTMLCanvasElement,
  style: SatinStyle,
  width: number,
  height: number,
): void {
  if (!style.enabled) return
  const opacity = alphaOf(style.opacity)
  const size = extent(style.size, SATIN_SIZE_MAX)
  const distance = extent(style.distance, SATIN_DISTANCE_MAX)
  const [w, h] = boxSize(width, height, content)
  if (opacity <= 0 || size <= 0 || w <= 0 || h <= 0) return
  const radians = radiansOf(style.angle)
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const centerX = w / 2 + cos * distance
  const centerY = h / 2 + sin * distance
  const reach = Math.max(1, (Math.abs(w * cos) + Math.abs(h * sin)) / 2)
  const gradient = ctx.createLinearGradient(
    centerX - cos * reach,
    centerY - sin * reach,
    centerX + cos * reach,
    centerY + sin * reach,
  )
  gradient.addColorStop(0, 'transparent')
  gradient.addColorStop(0.5, style.color)
  gradient.addColorStop(1, 'transparent')
  ctx.save()
  ctx.globalCompositeOperation = 'source-atop'
  ctx.globalAlpha = opacity
  ctx.filter = `blur(${Math.max(1, size / 2)}px)`
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, w, h)
  ctx.restore()
}

/**
 * Render every extra effect in a stable order — satin, then bevel, then pattern
 * overlay — so a later caller can rely on one predictable stacking. Each helper
 * clamps its own values and no-ops when disabled.
 */
export function applyExtraLayerStyles(
  ctx: CanvasRenderingContext2D,
  content: HTMLCanvasElement,
  style: ExtraLayerStyle,
  width: number,
  height: number,
): void {
  applySatin(ctx, content, style.satin, width, height)
  applyBevel(ctx, content, style.bevel, width, height)
  applyPatternOverlay(ctx, content, style.patternOverlay, width, height)
}
