import type {
  LayerEffectGradientOverlay,
  LayerEffectInnerGlow,
  LayerEffectShadow,
  LayerEffectsInfo,
  LayerEffectsOuterGlow,
  LayerEffectSolidFill,
  LayerEffectStroke,
  UnitsValue,
} from 'ag-psd'
import { DEFAULT_LAYER_STYLE, type LayerStyle } from './types.js'

// Slider bounds of the layer-style panel in ImageEditor.tsx.
const BLUR_MAX = 60
const STROKE_SIZE_MIN = 1
const STROKE_SIZE_MAX = 24
const DROP_SHADOW_DISTANCE_MAX = 60
const INNER_SHADOW_DISTANCE_MAX = 40

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const LAB_EPSILON = 216 / 24389
const LAB_KAPPA = 24389 / 27

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function toHex(red: number, green: number, blue: number): string {
  return `#${[red, green, blue]
    .map(channel => clamp(Math.round(channel), 0, 255).toString(16).padStart(2, '0'))
    .join('')}`
}

function hsbToRgb(hue: number, saturation: number, brightness: number): [number, number, number] {
  // ag-psd stores h, s and b in 0..1; larger values are read as degrees/percent.
  const degrees = hue > 1 ? hue : hue * 360
  const s = clamp(saturation > 1 ? saturation / 100 : saturation, 0, 1)
  const v = clamp(brightness > 1 ? brightness / 100 : brightness, 0, 1)
  const sector = ((((degrees % 360) + 360) % 360) / 60)
  const index = Math.floor(sector)
  const fraction = sector - index
  const p = v * (1 - s)
  const q = v * (1 - s * fraction)
  const t = v * (1 - s * (1 - fraction))
  const table: [number, number, number][] = [
    [v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q],
  ]
  const [r, g, b] = table[index % 6] ?? [0, 0, 0]
  return [r * 255, g * 255, b * 255]
}

function cmykToRgb(c: number, m: number, y: number, k: number): [number, number, number] {
  // ag-psd stores every ink channel in 0..255 (fractions are accepted as well).
  const scale = Math.max(c, m, y, k) > 1 ? 255 : 1
  const ink = (value: number) => clamp(value / scale, 0, 1)
  const black = ink(k)
  return [
    255 * (1 - ink(c)) * (1 - black),
    255 * (1 - ink(m)) * (1 - black),
    255 * (1 - ink(y)) * (1 - black),
  ]
}

function labPivot(value: number): number {
  const cube = value * value * value
  return cube > LAB_EPSILON ? cube : (116 * value - 16) / LAB_KAPPA
}

function linearToChannel(value: number): number {
  const linear = Math.max(0, value)
  const encoded = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055
  return clamp(encoded, 0, 1) * 255
}

function labToRgb(l: number, a: number, b: number): [number, number, number] {
  // ag-psd normalizes L to 0..1 and a/b to -1..1; plain Lab values are accepted too.
  const lightness = l <= 1 ? l * 100 : l
  const greenRed = Math.abs(a) <= 1 ? (a < 0 ? a * 128 : a * 127) : a
  const blueYellow = Math.abs(b) <= 1 ? (b < 0 ? b * 128 : b * 127) : b
  const y = (lightness + 16) / 116
  const x = y + greenRed / 500
  const z = y - blueYellow / 200
  const x50 = 0.96422 * labPivot(x)
  const y50 = labPivot(y)
  const z50 = 0.82521 * labPivot(z)
  // Bradfording from the D50 Lab white point to the D65 sRGB white point.
  const x65 = 0.9554734 * x50 - 0.0230985 * y50 + 0.0632593 * z50
  const y65 = -0.0283697 * x50 + 1.0099955 * y50 + 0.0210414 * z50
  const z65 = 0.012314 * x50 - 0.0205077 * y50 + 1.3303659 * z50
  return [
    linearToChannel(3.2409699 * x65 - 1.5373832 * y65 - 0.4986108 * z65),
    linearToChannel(-0.9692436 * x65 + 1.8759675 * y65 + 0.0415551 * z65),
    linearToChannel(0.0556301 * x65 - 0.203977 * y65 + 1.0569715 * z65),
  ]
}

function readColorChannels(color: Record<string, unknown>): [number, number, number] | undefined {
  if (isNumber(color.r) && isNumber(color.g) && isNumber(color.b)) {
    return [color.r, color.g, color.b]
  }
  if (isNumber(color.fr) && isNumber(color.fg) && isNumber(color.fb)) {
    return [color.fr * 255, color.fg * 255, color.fb * 255]
  }
  if (isNumber(color.h) && isNumber(color.s) && isNumber(color.b)) {
    return hsbToRgb(color.h, color.s, color.b)
  }
  if (isNumber(color.l) && isNumber(color.a) && isNumber(color.b)) {
    return labToRgb(color.l, color.a, color.b)
  }
  if (isNumber(color.c) && isNumber(color.m) && isNumber(color.y) && isNumber(color.k)) {
    return cmykToRgb(color.c, color.m, color.y, color.k)
  }
  if (isNumber(color.k)) {
    // Grayscale k is the gray level itself (0 black, 255 white).
    const level = color.k <= 1 ? color.k * 255 : color.k
    return [level, level, level]
  }
  return undefined
}

/** Convert an ag-psd color object to `#rrggbb`; hex strings pass through unchanged. */
export function psdColorToHex(color: unknown, fallback: string): string {
  if (typeof color === 'string') return HEX_COLOR.test(color) ? color : fallback
  if (typeof color !== 'object' || color === null) return fallback
  const channels = readColorChannels(color as Record<string, unknown>)
  return channels ? toHex(...channels) : fallback
}

function psdPercent(value: number | undefined, fallback: number): number {
  if (!isNumber(value)) return fallback
  return clamp(Math.round(value <= 1 ? value * 100 : value), 0, 100)
}

function psdUnits(
  value: UnitsValue | number | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  const raw = typeof value === 'number' ? value : value?.value
  return isNumber(raw) ? clamp(Math.round(raw), min, max) : fallback
}

function psdAngle(value: number | undefined, fallback: number): number {
  if (!isNumber(value)) return fallback
  return clamp(Math.round(((value % 360) + 360) % 360), 0, 360)
}

function effectEnabled(effect: { present?: boolean; enabled?: boolean }): boolean {
  return effect.present !== false && effect.enabled !== false
}

interface GlowLike {
  enabled: boolean
  color: string
  opacity: number
  blur: number
}

function shadowStyle(
  effect: LayerEffectShadow,
  base: LayerStyle['dropShadow'],
  distanceMax: number,
): LayerStyle['dropShadow'] {
  return {
    enabled: effectEnabled(effect),
    color: psdColorToHex(effect.color, base.color),
    opacity: psdPercent(effect.opacity, base.opacity),
    blur: psdUnits(effect.size, 0, BLUR_MAX, base.blur),
    distance: psdUnits(effect.distance, 0, distanceMax, base.distance),
    angle: psdAngle(effect.angle, base.angle),
  }
}

function glowStyle(effect: LayerEffectsOuterGlow | LayerEffectInnerGlow, base: GlowLike): GlowLike {
  return {
    enabled: effectEnabled(effect),
    color: psdColorToHex(effect.color, base.color),
    opacity: psdPercent(effect.opacity, base.opacity),
    blur: psdUnits(effect.size, 0, BLUR_MAX, base.blur),
  }
}

function colorFillStyle(
  effect: LayerEffectSolidFill,
  base: LayerStyle['colorOverlay'],
): LayerStyle['colorOverlay'] {
  return {
    enabled: effectEnabled(effect),
    color: psdColorToHex(effect.color, base.color),
    opacity: psdPercent(effect.opacity, base.opacity),
  }
}

function strokeStyle(
  effect: LayerEffectStroke,
  base: LayerStyle['stroke'],
): LayerStyle['stroke'] {
  return {
    enabled: effectEnabled(effect),
    color: psdColorToHex(effect.color, base.color),
    size: psdUnits(effect.size, STROKE_SIZE_MIN, STROKE_SIZE_MAX, base.size),
    opacity: psdPercent(effect.opacity, base.opacity),
  }
}

function gradientStyle(
  effect: LayerEffectGradientOverlay,
  base: LayerStyle['gradientOverlay'],
): LayerStyle['gradientOverlay'] | undefined {
  // Only linear solid gradients can be rendered by the editor's overlay.
  if (effect.type !== undefined && effect.type !== 'linear') return undefined
  const gradient = effect.gradient
  if (!gradient || gradient.type !== 'solid') return undefined
  const stops = [...gradient.colorStops].sort((a, b) => a.location - b.location)
  if (stops.length < 2) return undefined
  const first = stops[0]
  const last = stops[stops.length - 1]
  if (!first || !last) return undefined
  const from = psdColorToHex(first.color, base.from)
  const to = psdColorToHex(last.color, base.to)
  return {
    enabled: effectEnabled(effect),
    from: effect.reverse ? to : from,
    to: effect.reverse ? from : to,
    angle: psdAngle(effect.angle, base.angle),
    opacity: psdPercent(effect.opacity, base.opacity),
  }
}

function buildStyle(base: LayerStyle, effects: LayerEffectsInfo): Partial<LayerStyle> {
  const style: Partial<LayerStyle> = {}
  const dropShadow = effects.dropShadow?.[0]
  if (dropShadow) {
    style.dropShadow = shadowStyle(dropShadow, base.dropShadow, DROP_SHADOW_DISTANCE_MAX)
  }
  const innerShadow = effects.innerShadow?.[0]
  if (innerShadow) {
    style.innerShadow = shadowStyle(innerShadow, base.innerShadow, INNER_SHADOW_DISTANCE_MAX)
  }
  if (effects.outerGlow) {
    style.outerGlow = glowStyle(effects.outerGlow, base.outerGlow)
  }
  if (effects.innerGlow) {
    style.innerGlow = glowStyle(effects.innerGlow, base.innerGlow)
  }
  const fill = effects.solidFill?.find(entry => entry.color !== undefined) ?? effects.solidFill?.[0]
  if (fill) {
    style.colorOverlay = colorFillStyle(fill, base.colorOverlay)
  }
  const stroke = effects.stroke?.[0]
  if (stroke) {
    style.stroke = strokeStyle(stroke, base.stroke)
  }
  const gradientOverlay = effects.gradientOverlay?.[0]
  const gradient = gradientOverlay ? gradientStyle(gradientOverlay, base.gradientOverlay) : undefined
  if (gradient) style.gradientOverlay = gradient
  return style
}

/** Map PSD layer effects onto layer-style entries, or `undefined` when nothing is supported. */
export function psdEffectsToLayerStyle(effects: LayerEffectsInfo | undefined): Partial<LayerStyle> | undefined {
  if (!effects) return undefined
  const style = buildStyle(DEFAULT_LAYER_STYLE, effects)
  return Object.keys(style).length > 0 ? style : undefined
}

/** Overlay mapped PSD effects onto `base` without mutating it; fields PSD omits keep `base` values. */
export function mergePsdEffectsIntoStyle(base: LayerStyle, effects: LayerEffectsInfo | undefined): LayerStyle {
  const merged: LayerStyle = {
    stroke: { ...base.stroke },
    dropShadow: { ...base.dropShadow },
    colorOverlay: { ...base.colorOverlay },
    gradientOverlay: { ...base.gradientOverlay },
    outerGlow: { ...base.outerGlow },
    innerShadow: { ...base.innerShadow },
    innerGlow: { ...base.innerGlow },
    extra: {
      patternOverlay: { ...base.extra.patternOverlay },
      bevel: { ...base.extra.bevel },
      satin: { ...base.extra.satin },
    },
  }
  if (!effects) return merged
  const patch = buildStyle(base, effects)
  merged.dropShadow = patch.dropShadow ?? merged.dropShadow
  merged.innerShadow = patch.innerShadow ?? merged.innerShadow
  merged.outerGlow = patch.outerGlow ?? merged.outerGlow
  merged.innerGlow = patch.innerGlow ?? merged.innerGlow
  merged.colorOverlay = patch.colorOverlay ?? merged.colorOverlay
  merged.stroke = patch.stroke ?? merged.stroke
  merged.gradientOverlay = patch.gradientOverlay ?? merged.gradientOverlay
  return merged
}
