/**
 * Forward mapping of the editor's {@link LayerStyle} onto ag-psd's
 * `LayerEffectsInfo`, the inverse of `psd-effects.ts` (which reads PSD effects
 * back into a layer style). Both sides share the same slider bounds so one
 * export/import round trip leaves a style unchanged.
 *
 * Units follow ag-psd: opacities are 0..1, angles are degrees, and every
 * size/blur/distance is a pixel `UnitsValue`.
 */

import type {
  LayerEffectBevel,
  LayerEffectGradientOverlay,
  LayerEffectInnerGlow,
  LayerEffectSatin,
  LayerEffectShadow,
  LayerEffectSolidFill,
  LayerEffectStroke,
  LayerEffectsInfo,
  LayerEffectsOuterGlow,
  UnitsValue,
} from 'ag-psd'
import type { LayerStyle } from './types.js'

/** Slider bounds mirrored from the layer-style panel and from `psd-effects.ts`. */
const BLUR_MAX = 60
const STROKE_SIZE_MIN = 1
const STROKE_SIZE_MAX = 24
const DROP_SHADOW_DISTANCE_MAX = 60
const INNER_SHADOW_DISTANCE_MAX = 40
const BEVEL_SIZE_MAX = 60
const BEVEL_DEPTH_MAX = 10
const SATIN_SIZE_MAX = 60
const SATIN_DISTANCE_MAX = 60

/** Photoshop stores a bevel depth as a percentage; the panel stores a 0..10 offset. */
const BEVEL_DEPTH_TO_PERCENT = 10

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Parse a CSS hex color into PSD RGB channels.
 *
 * Three- and four-digit shorthand expands per channel; an alpha byte is read
 * but dropped, because the mapped effect fields carry opacity separately.
 *
 * @param hex - `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`.
 * @returns RGB channels in 0..255; malformed input yields black.
 */
export function hexToPsdColor(hex: string): { r: number; g: number; b: number } {
  if (typeof hex !== 'string' || !HEX_COLOR.test(hex.trim())) return { r: 0, g: 0, b: 0 }
  const digits = hex.trim().slice(1)
  const expanded = digits.length <= 4
    ? digits.slice(0, 3).split('').map(digit => digit + digit).join('')
    : digits.slice(0, 6)
  const channel = (offset: number): number => Number.parseInt(expanded.slice(offset, offset + 2), 16)
  return { r: channel(0), g: channel(2), b: channel(4) }
}

/** Percent opacity as the 0..1 factor PSD stores. */
function fraction(opacity: number): number {
  return clamp(isNumber(opacity) ? opacity : 100, 0, 100) / 100
}

/** A bounded extent as a pixel `UnitsValue`; non-finite input takes the minimum. */
function pixels(value: number, min: number, max: number): UnitsValue {
  const amount = isNumber(value) ? clamp(Math.round(value), min, max) : min
  return { units: 'Pixels', value: amount }
}

/** Wrap an angle into 0..359 so the read side returns the same degrees. */
function degrees(angle: number): number {
  const value = isNumber(angle) ? angle : 0
  return Math.round(((value % 360) + 360) % 360)
}

function shadowEffect(
  effect: LayerStyle['dropShadow'] | LayerStyle['innerShadow'],
  distanceMax: number,
): LayerEffectShadow {
  return {
    present: true,
    enabled: true,
    blendMode: 'multiply',
    color: hexToPsdColor(effect.color),
    opacity: fraction(effect.opacity),
    size: pixels(effect.blur, 0, BLUR_MAX),
    distance: pixels(effect.distance, 0, distanceMax),
    angle: degrees(effect.angle),
    // The style owns its own angle instead of following a document light.
    useGlobalLight: false,
    antialiased: true,
  }
}

function glowEffect(effect: LayerStyle['outerGlow'] | LayerStyle['innerGlow']): LayerEffectsOuterGlow {
  return {
    present: true,
    enabled: true,
    blendMode: 'screen',
    color: hexToPsdColor(effect.color),
    opacity: fraction(effect.opacity),
    size: pixels(effect.blur, 0, BLUR_MAX),
    technique: 'softer',
    source: 'edge',
    antialiased: true,
  }
}

function solidFillEffect(effect: LayerStyle['colorOverlay']): LayerEffectSolidFill {
  return {
    present: true,
    enabled: true,
    blendMode: 'normal',
    color: hexToPsdColor(effect.color),
    opacity: fraction(effect.opacity),
  }
}

function strokeEffect(effect: LayerStyle['stroke']): LayerEffectStroke {
  return {
    present: true,
    enabled: true,
    // The panel dilates the silhouette around the content, so the stroke sits outside.
    position: 'outside',
    fillType: 'color',
    blendMode: 'normal',
    size: pixels(effect.size, STROKE_SIZE_MIN, STROKE_SIZE_MAX),
    color: hexToPsdColor(effect.color),
    opacity: fraction(effect.opacity),
  }
}

function gradientOverlayEffect(effect: LayerStyle['gradientOverlay']): LayerEffectGradientOverlay {
  return {
    present: true,
    enabled: true,
    type: 'linear',
    blendMode: 'normal',
    opacity: fraction(effect.opacity),
    angle: degrees(effect.angle),
    reverse: false,
    align: true,
    scale: 1,
    dither: false,
    gradient: {
      name: 'Layer Style Gradient',
      type: 'solid',
      colorStops: [
        { color: hexToPsdColor(effect.from), location: 0, midpoint: 0.5 },
        { color: hexToPsdColor(effect.to), location: 1, midpoint: 0.5 },
      ],
      opacityStops: [
        { opacity: 1, location: 0, midpoint: 0.5 },
        { opacity: 1, location: 1, midpoint: 0.5 },
      ],
    },
  }
}

function bevelEffect(effect: LayerStyle['extra']['bevel']): LayerEffectBevel {
  const opacity = fraction(effect.opacity)
  return {
    present: true,
    enabled: true,
    style: 'inner bevel',
    technique: 'smooth',
    direction: 'up',
    size: pixels(effect.size, 0, BEVEL_SIZE_MAX),
    angle: degrees(effect.angle),
    strength: clamp(isNumber(effect.depth) ? effect.depth : 0, 0, BEVEL_DEPTH_MAX) * BEVEL_DEPTH_TO_PERCENT,
    highlightColor: hexToPsdColor(effect.highlightColor),
    shadowColor: hexToPsdColor(effect.shadowColor),
    highlightOpacity: opacity,
    shadowOpacity: opacity,
    highlightBlendMode: 'normal',
    shadowBlendMode: 'normal',
    useGlobalLight: false,
    antialiased: true,
  }
}

function satinEffect(effect: LayerStyle['extra']['satin']): LayerEffectSatin {
  return {
    present: true,
    enabled: true,
    blendMode: 'multiply',
    color: hexToPsdColor(effect.color),
    opacity: fraction(effect.opacity),
    size: pixels(effect.size, 0, SATIN_SIZE_MAX),
    distance: pixels(effect.distance, 0, SATIN_DISTANCE_MAX),
    angle: degrees(effect.angle),
    // The panel paints a symmetric transparent/color/transparent band.
    invert: false,
    antialiased: true,
  }
}

/**
 * Map an editor layer style onto PSD layer effects.
 *
 * Disabled effects are skipped and a style with nothing enabled yields
 * `undefined`, so the caller writes no effect block at all.
 *
 * The pattern overlay is intentionally not mapped: ag-psd serializes a pattern
 * by id into the document's pattern table, while the editor holds a canvas with
 * no such identity. An export would have to register the canvas as a document
 * pattern first, so an enabled pattern overlay is dropped instead of being
 * written as an empty reference. Every other effect maps one-to-one.
 *
 * @param style - Layer style, or `undefined` for a layer without one.
 * @returns PSD effects, or `undefined` when no supported effect is enabled.
 */
export function layerStyleToPsdEffects(style: LayerStyle | undefined): LayerEffectsInfo | undefined {
  if (!style) return undefined
  const effects: LayerEffectsInfo = {}
  if (style.stroke.enabled) {
    effects.stroke = [strokeEffect(style.stroke)]
  }
  if (style.dropShadow.enabled) {
    effects.dropShadow = [shadowEffect(style.dropShadow, DROP_SHADOW_DISTANCE_MAX)]
  }
  if (style.innerShadow.enabled) {
    effects.innerShadow = [shadowEffect(style.innerShadow, INNER_SHADOW_DISTANCE_MAX)]
  }
  if (style.outerGlow.enabled) {
    effects.outerGlow = glowEffect(style.outerGlow)
  }
  if (style.innerGlow.enabled) {
    const glow: LayerEffectInnerGlow = glowEffect(style.innerGlow)
    effects.innerGlow = glow
  }
  if (style.colorOverlay.enabled) {
    effects.solidFill = [solidFillEffect(style.colorOverlay)]
  }
  if (style.gradientOverlay.enabled) {
    effects.gradientOverlay = [gradientOverlayEffect(style.gradientOverlay)]
  }
  if (style.extra.bevel.enabled) {
    effects.bevel = bevelEffect(style.extra.bevel)
  }
  if (style.extra.satin.enabled) {
    effects.satin = satinEffect(style.extra.satin)
  }
  return Object.keys(effects).length > 0 ? effects : undefined
}

/**
 * Merge mapped style effects onto effects that already exist (for example ones
 * imported with the document), the way the read side overrides layer style
 * fields: keys the style does not produce keep their `base` value.
 *
 * Pure: neither argument is mutated and returned arrays are fresh objects. When
 * the style maps no effect, `base` is returned as-is.
 *
 * @param base - Effects to start from, or `undefined`.
 * @param style - Layer style to overlay, or `undefined`.
 * @returns A new effects object, or `undefined` when both inputs are empty.
 */
export function mergePsdExportEffects(
  base: LayerEffectsInfo | undefined,
  style: LayerStyle | undefined,
): LayerEffectsInfo | undefined {
  const mapped = layerStyleToPsdEffects(style)
  if (!mapped) return base
  return { ...base, ...mapped }
}
