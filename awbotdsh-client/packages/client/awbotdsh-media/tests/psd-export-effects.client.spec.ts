import { describe, expect, it } from 'vitest'
import type { LayerEffectsInfo } from 'ag-psd'
import {
  hexToPsdColor,
  layerStyleToPsdEffects,
  mergePsdExportEffects,
} from '../src/client/editor/psd-export-effects.ts'
import type { LayerStyle } from '../src/client/editor/types.ts'

/** A style with every effect switched off; each test enables only what it asserts. */
function disabledStyle(): LayerStyle {
  return {
    stroke: { enabled: false, color: '#ffffff', size: 3, opacity: 100 },
    dropShadow: { enabled: false, color: '#000000', opacity: 60, blur: 12, distance: 8, angle: 135 },
    colorOverlay: { enabled: false, color: '#5ba0ff', opacity: 100 },
    gradientOverlay: { enabled: false, from: '#5ba0ff', to: '#ff6ec7', angle: 90, opacity: 80 },
    outerGlow: { enabled: false, color: '#5ba0ff', opacity: 70, blur: 16 },
    innerShadow: { enabled: false, color: '#000000', opacity: 60, blur: 8, distance: 5, angle: 135 },
    innerGlow: { enabled: false, color: '#ffffff', opacity: 60, blur: 12 },
    extra: {
      patternOverlay: { enabled: false, pattern: null, scale: 1, opacity: 100, blendMode: 'source-over' },
      bevel: {
        enabled: false, size: 8, depth: 2, angle: 120,
        highlightColor: '#ffffff', shadowColor: '#000000', opacity: 60,
      },
      satin: { enabled: false, color: '#000000', opacity: 50, distance: 10, angle: 19, size: 12 },
    },
  }
}

describe('hexToPsdColor', () => {
  it('reads a six-digit hex color as PSD channels', () => {
    expect(hexToPsdColor('#5ba0ff')).toEqual({ r: 91, g: 160, b: 255 })
  })

  it('expands three- and four-digit shorthand', () => {
    expect(hexToPsdColor('#f80')).toEqual({ r: 255, g: 136, b: 0 })
    expect(hexToPsdColor('#0f08')).toEqual({ r: 0, g: 255, b: 0 })
  })

  it('drops the alpha byte of an eight-digit hex color', () => {
    expect(hexToPsdColor('#10203040')).toEqual({ r: 16, g: 32, b: 48 })
  })

  it('falls back to black for malformed input', () => {
    expect(hexToPsdColor('5ba0ff')).toEqual({ r: 0, g: 0, b: 0 })
    expect(hexToPsdColor('#12')).toEqual({ r: 0, g: 0, b: 0 })
    expect(hexToPsdColor('#gggggg')).toEqual({ r: 0, g: 0, b: 0 })
    expect(hexToPsdColor(null as unknown as string)).toEqual({ r: 0, g: 0, b: 0 })
  })
})

describe('layerStyleToPsdEffects', () => {
  it('returns undefined without a style', () => {
    expect(layerStyleToPsdEffects(undefined)).toBeUndefined()
  })

  it('returns undefined when every effect is disabled', () => {
    expect(layerStyleToPsdEffects(disabledStyle())).toBeUndefined()
  })

  it('returns undefined for an enabled pattern overlay, which is not mapped', () => {
    const style = disabledStyle()
    style.extra.patternOverlay = { ...style.extra.patternOverlay, enabled: true }
    expect(layerStyleToPsdEffects(style)).toBeUndefined()
  })

  it('maps a stroke with pixel size and fraction opacity', () => {
    const style = disabledStyle()
    style.stroke = { enabled: true, color: '#112233', size: 4, opacity: 75 }
    expect(layerStyleToPsdEffects(style)).toEqual({
      stroke: [{
        present: true,
        enabled: true,
        position: 'outside',
        fillType: 'color',
        blendMode: 'normal',
        size: { units: 'Pixels', value: 4 },
        color: { r: 17, g: 34, b: 51 },
        opacity: 0.75,
      }],
    })
  })

  it('maps a drop shadow keeping its angle and distance', () => {
    const style = disabledStyle()
    style.dropShadow = { enabled: true, color: '#000000', opacity: 60, blur: 12, distance: 8, angle: 135 }
    const effects = layerStyleToPsdEffects(style)
    expect(effects?.dropShadow).toHaveLength(1)
    expect(effects?.dropShadow?.[0]).toMatchObject({
      enabled: true,
      blendMode: 'multiply',
      angle: 135,
      opacity: 0.6,
      size: { units: 'Pixels', value: 12 },
      distance: { units: 'Pixels', value: 8 },
      color: { r: 0, g: 0, b: 0 },
      useGlobalLight: false,
    })
    expect(effects?.innerShadow).toBeUndefined()
  })

  it('maps an inner shadow and clamps its distance to the panel bound', () => {
    const style = disabledStyle()
    style.innerShadow = { enabled: true, color: '#ff0000', opacity: 60, blur: 8, distance: 80, angle: 315 }
    const effects = layerStyleToPsdEffects(style)
    expect(effects?.innerShadow?.[0]).toMatchObject({
      angle: 315,
      distance: { units: 'Pixels', value: 40 },
      color: { r: 255, g: 0, b: 0 },
    })
    expect(effects?.dropShadow).toBeUndefined()
  })

  it('maps outer and inner glows as edge glows', () => {
    const style = disabledStyle()
    style.outerGlow = { enabled: true, color: '#5ba0ff', opacity: 70, blur: 16 }
    style.innerGlow = { enabled: true, color: '#ffffff', opacity: 40, blur: 6 }
    const effects = layerStyleToPsdEffects(style)
    expect(effects?.outerGlow).toMatchObject({
      opacity: 0.7,
      size: { units: 'Pixels', value: 16 },
      technique: 'softer',
      source: 'edge',
      blendMode: 'screen',
    })
    expect(effects?.innerGlow).toMatchObject({
      opacity: 0.4,
      size: { units: 'Pixels', value: 6 },
      color: { r: 255, g: 255, b: 255 },
    })
  })

  it('maps a color overlay as a solid fill', () => {
    const style = disabledStyle()
    style.colorOverlay = { enabled: true, color: '#00ff00', opacity: 50 }
    expect(layerStyleToPsdEffects(style)?.solidFill).toEqual([{
      present: true,
      enabled: true,
      blendMode: 'normal',
      color: { r: 0, g: 255, b: 0 },
      opacity: 0.5,
    }])
  })

  it('maps a gradient overlay as a linear two-stop gradient', () => {
    const style = disabledStyle()
    style.gradientOverlay = { enabled: true, from: '#000000', to: '#ffffff', angle: 90, opacity: 80 }
    const overlay = layerStyleToPsdEffects(style)?.gradientOverlay?.[0]
    expect(overlay).toMatchObject({
      type: 'linear',
      angle: 90,
      opacity: 0.8,
      reverse: false,
      scale: 1,
    })
    expect(overlay?.gradient?.type).toBe('solid')
    if (!overlay?.gradient || overlay.gradient.type !== 'solid') throw new Error('expected a solid gradient')
    expect(overlay.gradient.colorStops).toEqual([
      { color: { r: 0, g: 0, b: 0 }, location: 0, midpoint: 0.5 },
      { color: { r: 255, g: 255, b: 255 }, location: 1, midpoint: 0.5 },
    ])
    expect(overlay.gradient.opacityStops).toHaveLength(2)
  })

  it('maps a bevel with depth as strength and both tint colors', () => {
    const style = disabledStyle()
    style.extra.bevel = {
      enabled: true, size: 8, depth: 4, angle: 120,
      highlightColor: '#ffffff', shadowColor: '#101010', opacity: 60,
    }
    expect(layerStyleToPsdEffects(style)?.bevel).toMatchObject({
      enabled: true,
      style: 'inner bevel',
      technique: 'smooth',
      direction: 'up',
      size: { units: 'Pixels', value: 8 },
      angle: 120,
      strength: 40,
      highlightOpacity: 0.6,
      shadowOpacity: 0.6,
      highlightColor: { r: 255, g: 255, b: 255 },
      shadowColor: { r: 16, g: 16, b: 16 },
      useGlobalLight: false,
    })
  })

  it('maps satin with its distance, angle and color', () => {
    const style = disabledStyle()
    style.extra.satin = { enabled: true, color: '#336699', opacity: 25, distance: 10, angle: 19, size: 12 }
    expect(layerStyleToPsdEffects(style)?.satin).toMatchObject({
      enabled: true,
      blendMode: 'multiply',
      color: { r: 51, g: 102, b: 153 },
      opacity: 0.25,
      size: { units: 'Pixels', value: 12 },
      distance: { units: 'Pixels', value: 10 },
      angle: 19,
      invert: false,
    })
  })

  it('maps every enabled effect at once and leaves disabled ones out', () => {
    const style = disabledStyle()
    style.stroke = { ...style.stroke, enabled: true }
    style.dropShadow = { ...style.dropShadow, enabled: true }
    style.colorOverlay = { ...style.colorOverlay, enabled: true }
    style.extra.bevel = { ...style.extra.bevel, enabled: true }
    const effects = layerStyleToPsdEffects(style)
    expect(Object.keys(effects ?? {}).sort()).toEqual(['bevel', 'dropShadow', 'solidFill', 'stroke'])
  })

  it('scales opacity from percent to 0..1 and clamps out-of-range values', () => {
    const style = disabledStyle()
    style.colorOverlay = { enabled: true, color: '#ffffff', opacity: 150 }
    expect(layerStyleToPsdEffects(style)?.solidFill?.[0]?.opacity).toBe(1)
    style.colorOverlay = { enabled: true, color: '#ffffff', opacity: -20 }
    expect(layerStyleToPsdEffects(style)?.solidFill?.[0]?.opacity).toBe(0)
    style.colorOverlay = { enabled: true, color: '#ffffff', opacity: 50 }
    expect(layerStyleToPsdEffects(style)?.solidFill?.[0]?.opacity).toBe(0.5)
  })

  it('wraps angles into 0..359 degrees and rounds pixel sizes', () => {
    const style = disabledStyle()
    style.dropShadow = { enabled: true, color: '#000000', opacity: 60, blur: 12.4, distance: 8.6, angle: 360 }
    expect(layerStyleToPsdEffects(style)?.dropShadow?.[0]).toMatchObject({
      angle: 0,
      size: { units: 'Pixels', value: 12 },
      distance: { units: 'Pixels', value: 9 },
    })
    style.dropShadow = { ...style.dropShadow, angle: -45 }
    expect(layerStyleToPsdEffects(style)?.dropShadow?.[0]?.angle).toBe(315)
    style.dropShadow = { ...style.dropShadow, angle: 450 }
    expect(layerStyleToPsdEffects(style)?.dropShadow?.[0]?.angle).toBe(90)
  })

  it('treats non-finite numbers as the zero/minimum of their field', () => {
    const style = disabledStyle()
    style.dropShadow = { enabled: true, color: '#000000', opacity: Number.NaN, blur: Number.NaN, distance: Number.NaN, angle: Number.NaN }
    style.extra.bevel = { ...style.extra.bevel, enabled: true, depth: Number.NaN }
    const effects = layerStyleToPsdEffects(style)
    expect(effects?.dropShadow?.[0]).toMatchObject({
      opacity: 1,
      angle: 0,
      size: { units: 'Pixels', value: 0 },
      distance: { units: 'Pixels', value: 0 },
    })
    expect(effects?.bevel?.strength).toBe(0)
  })

  it('does not mutate the style it maps', () => {
    const style = disabledStyle()
    style.stroke = { enabled: true, color: '#ffffff', size: 3, opacity: 100 }
    style.dropShadow = { ...style.dropShadow, enabled: true }
    const snapshot = JSON.parse(JSON.stringify(style)) as LayerStyle
    layerStyleToPsdEffects(style)
    expect(style).toEqual(snapshot)
  })
})

describe('mergePsdExportEffects', () => {
  it('returns undefined when neither input contributes effects', () => {
    expect(mergePsdExportEffects(undefined, undefined)).toBeUndefined()
    expect(mergePsdExportEffects(undefined, disabledStyle())).toBeUndefined()
  })

  it('returns effects from the style alone when no base exists', () => {
    const style = disabledStyle()
    style.colorOverlay = { enabled: true, color: '#ff0000', opacity: 100 }
    expect(mergePsdExportEffects(undefined, style)).toEqual(layerStyleToPsdEffects(style))
  })

  it('returns the base unchanged when the style maps nothing', () => {
    const base: LayerEffectsInfo = { dropShadow: [{ enabled: true, angle: 90 }] }
    expect(mergePsdExportEffects(base, disabledStyle())).toBe(base)
  })

  it('overlays mapped keys and keeps unrelated base effects', () => {
    const base: LayerEffectsInfo = {
      dropShadow: [{ enabled: true, angle: 90 }],
      innerGlow: { enabled: true, opacity: 0.5 },
    }
    const style = disabledStyle()
    style.stroke = { enabled: true, color: '#ffffff', size: 2, opacity: 100 }
    const merged = mergePsdExportEffects(base, style)
    expect(merged?.innerGlow).toEqual({ enabled: true, opacity: 0.5 })
    expect(merged?.stroke?.[0]?.size).toEqual({ units: 'Pixels', value: 2 })
    expect(merged?.dropShadow).toBe(base.dropShadow)
  })

  it('replaces a base key the style maps again', () => {
    const base: LayerEffectsInfo = { dropShadow: [{ enabled: true, angle: 90, opacity: 0.2 }] }
    const style = disabledStyle()
    style.dropShadow = { enabled: true, color: '#000000', opacity: 60, blur: 12, distance: 8, angle: 135 }
    const merged = mergePsdExportEffects(base, style)
    expect(merged?.dropShadow?.[0]?.angle).toBe(135)
    expect(base.dropShadow?.[0]?.angle).toBe(90)
  })

  it('does not mutate either argument', () => {
    const base: LayerEffectsInfo = { dropShadow: [{ enabled: true, angle: 90 }] }
    const style = disabledStyle()
    style.outerGlow = { ...style.outerGlow, enabled: true }
    const baseSnapshot = JSON.parse(JSON.stringify(base)) as LayerEffectsInfo
    const styleSnapshot = JSON.parse(JSON.stringify(style)) as LayerStyle
    const first = mergePsdExportEffects(base, style)
    const second = mergePsdExportEffects(base, style)
    expect(base).toEqual(baseSnapshot)
    expect(style).toEqual(styleSnapshot)
    expect(first).not.toBe(second)
    expect(first?.outerGlow).not.toBe(second?.outerGlow)
  })
})
