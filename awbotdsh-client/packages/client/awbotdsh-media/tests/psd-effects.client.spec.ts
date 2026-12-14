import { describe, expect, it } from 'vitest'
import type { LayerEffectsInfo, LayerEffectShadow, UnitsValue } from 'ag-psd'
import {
  mergePsdEffectsIntoStyle,
  psdColorToHex,
  psdEffectsToLayerStyle,
} from '../src/client/editor/psd-effects.ts'
import { DEFAULT_LAYER_STYLE, type LayerStyle } from '../src/client/editor/types.ts'

const px = (value: number): UnitsValue => ({ units: 'Pixels', value })

function shadow(overrides: Partial<LayerEffectShadow> = {}): LayerEffectShadow {
  return { color: { r: 0, g: 0, b: 0 }, opacity: 0.6, ...overrides }
}

function styleOf(effects: LayerEffectsInfo): Partial<LayerStyle> {
  const style = psdEffectsToLayerStyle(effects)
  expect(style).toBeDefined()
  return style as Partial<LayerStyle>
}

describe('psdColorToHex', () => {
  it('returns hex strings unchanged', () => {
    expect(psdColorToHex('#a1B2c3', '#000000')).toBe('#a1B2c3')
    expect(psdColorToHex('#abc', '#000000')).toBe('#abc')
  })

  it('converts RGB and FRGB colors', () => {
    expect(psdColorToHex({ r: 255, g: 0, b: 0 }, '#000000')).toBe('#ff0000')
    expect(psdColorToHex({ r: 10, g: 20, b: 30, a: 0 }, '#000000')).toBe('#0a141e')
    expect(psdColorToHex({ fr: 1, fg: 1, fb: 1 }, '#000000')).toBe('#ffffff')
    expect(psdColorToHex({ fr: 0, fg: 0.5, fb: 0 }, '#000000')).toBe('#008000')
  })

  it('converts HSB colors in the 0..1 range used by ag-psd', () => {
    expect(psdColorToHex({ h: 0, s: 1, b: 1 }, '#000000')).toBe('#ff0000')
    expect(psdColorToHex({ h: 0.5, s: 1, b: 1 }, '#000000')).toBe('#00ffff')
  })

  it('accepts degree and percent HSB values', () => {
    expect(psdColorToHex({ h: 120, s: 100, b: 100 }, '#000000')).toBe('#00ff00')
  })

  it('converts CMYK colors in the 0..255 range used by ag-psd', () => {
    expect(psdColorToHex({ c: 0, m: 0, y: 0, k: 0 }, '#000000')).toBe('#ffffff')
    expect(psdColorToHex({ c: 255, m: 255, y: 255, k: 255 }, '#ffffff')).toBe('#000000')
    expect(psdColorToHex({ c: 255, m: 0, y: 0, k: 0 }, '#000000')).toBe('#00ffff')
  })

  it('converts Grayscale colors as gray levels', () => {
    expect(psdColorToHex({ k: 0 }, '#ffffff')).toBe('#000000')
    expect(psdColorToHex({ k: 255 }, '#000000')).toBe('#ffffff')
    expect(psdColorToHex({ k: 0.5 }, '#000000')).toBe('#808080')
  })

  it('converts Lab colors', () => {
    expect(psdColorToHex({ l: 1, a: 0, b: 0 }, '#000000')).toBe('#ffffff')
    expect(psdColorToHex({ l: 0, a: 0, b: 0 }, '#ffffff')).toBe('#000000')
    expect(psdColorToHex({ l: 0.5, a: 0, b: 0 }, '#000000')).toBe('#777777')
  })

  it('falls back for unsupported or malformed colors', () => {
    expect(psdColorToHex(undefined, '#123456')).toBe('#123456')
    expect(psdColorToHex(null, '#123456')).toBe('#123456')
    expect(psdColorToHex(42, '#123456')).toBe('#123456')
    expect(psdColorToHex('notacolor', '#123456')).toBe('#123456')
    expect(psdColorToHex({ x: 1 }, '#123456')).toBe('#123456')
    expect(psdColorToHex({ r: Number.NaN, g: 0, b: 0 }, '#123456')).toBe('#123456')
  })
})

describe('psdEffectsToLayerStyle', () => {
  it('returns undefined without effects or supported entries', () => {
    expect(psdEffectsToLayerStyle(undefined)).toBeUndefined()
    expect(psdEffectsToLayerStyle({})).toBeUndefined()
    expect(psdEffectsToLayerStyle({ dropShadow: [], stroke: [] })).toBeUndefined()
    expect(psdEffectsToLayerStyle({ bevel: { size: px(4) } })).toBeUndefined()
  })

  it('maps the first drop shadow', () => {
    const effects: LayerEffectsInfo = {
      dropShadow: [
        shadow({ opacity: 0.25, size: px(30), distance: px(20), angle: 45 }),
        shadow({ opacity: 0.9 }),
      ],
    }
    expect(styleOf(effects)).toEqual({
      dropShadow: { enabled: true, color: '#000000', opacity: 25, blur: 30, distance: 20, angle: 45 },
    })
  })

  it('maps inner shadow, outer glow and inner glow', () => {
    const style = styleOf({
      innerShadow: [{ color: { r: 255, g: 0, b: 0 }, opacity: 0.4, size: px(6), distance: px(4), angle: 90 }],
      outerGlow: { color: { r: 0, g: 0, b: 255 }, opacity: 0.7, size: px(18) },
      innerGlow: { color: { fr: 1, fg: 1, fb: 0 }, opacity: 0.3, size: px(9) },
    })
    expect(style.innerShadow).toEqual({ enabled: true, color: '#ff0000', opacity: 40, blur: 6, distance: 4, angle: 90 })
    expect(style.outerGlow).toEqual({ enabled: true, color: '#0000ff', opacity: 70, blur: 18 })
    expect(style.innerGlow).toEqual({ enabled: true, color: '#ffff00', opacity: 30, blur: 9 })
  })

  it('maps the first color fill to the color overlay', () => {
    const style = styleOf({
      solidFill: [
        { opacity: 0.5, color: { r: 18, g: 52, b: 86 } },
        { opacity: 1, color: { r: 255, g: 255, b: 255 } },
      ],
    })
    expect(style.colorOverlay).toEqual({ enabled: true, color: '#123456', opacity: 50 })
  })

  it('skips fills without a color when a later fill has one', () => {
    const style = styleOf({
      solidFill: [{ opacity: 1 }, { opacity: 1, color: { r: 255, g: 255, b: 0 } }],
    })
    expect(style.colorOverlay?.color).toBe('#ffff00')
  })

  it('maps the first stroke', () => {
    const style = styleOf({
      stroke: [
        { size: px(5), opacity: 1, color: { r: 255, g: 255, b: 255 } },
        { size: px(9), opacity: 0.2, color: { r: 0, g: 0, b: 0 } },
      ],
    })
    expect(style.stroke).toEqual({ enabled: true, color: '#ffffff', size: 5, opacity: 100 })
  })

  it('maps a linear solid gradient overlay in stop order', () => {
    const style = styleOf({
      gradientOverlay: [{
        type: 'linear',
        angle: 180,
        opacity: 0.8,
        gradient: {
          name: 'overlay',
          type: 'solid',
          colorStops: [
            { color: { r: 0, g: 0, b: 255 }, location: 1, midpoint: 0.5 },
            { color: { r: 255, g: 0, b: 0 }, location: 0, midpoint: 0.5 },
          ],
          opacityStops: [],
        },
      }],
    })
    expect(style.gradientOverlay).toEqual({ enabled: true, from: '#ff0000', to: '#0000ff', angle: 180, opacity: 80 })
  })

  it('reverses the gradient stops when the PSD reverses them', () => {
    const style = styleOf({
      gradientOverlay: [{
        reverse: true,
        gradient: {
          name: 'overlay',
          type: 'solid',
          colorStops: [
            { color: { r: 255, g: 0, b: 0 }, location: 0, midpoint: 0.5 },
            { color: { r: 0, g: 0, b: 255 }, location: 1, midpoint: 0.5 },
          ],
          opacityStops: [],
        },
      }],
    })
    expect(style.gradientOverlay?.from).toBe('#0000ff')
    expect(style.gradientOverlay?.to).toBe('#ff0000')
  })

  it('skips gradients the editor cannot render', () => {
    const noise: LayerEffectsInfo = {
      gradientOverlay: [{
        gradient: { name: 'noise', type: 'noise', min: [0, 0, 0], max: [255, 255, 255] },
      }],
    }
    expect(psdEffectsToLayerStyle(noise)).toBeUndefined()
    const radial: LayerEffectsInfo = {
      gradientOverlay: [{
        type: 'radial',
        gradient: {
          name: 'radial',
          type: 'solid',
          colorStops: [
            { color: { r: 0, g: 0, b: 0 }, location: 0, midpoint: 0.5 },
            { color: { r: 255, g: 255, b: 255 }, location: 1, midpoint: 0.5 },
          ],
          opacityStops: [],
        },
      }],
    }
    expect(psdEffectsToLayerStyle(radial)).toBeUndefined()
    const singleStop: LayerEffectsInfo = {
      gradientOverlay: [{
        gradient: {
          name: 'single',
          type: 'solid',
          colorStops: [{ color: { r: 0, g: 0, b: 0 }, location: 0, midpoint: 0.5 }],
          opacityStops: [],
        },
      }],
    }
    expect(psdEffectsToLayerStyle(singleStop)).toBeUndefined()
  })

  it('keeps disabled effects but marks them disabled', () => {
    const style = styleOf({
      dropShadow: [shadow({ enabled: false })],
      outerGlow: { present: false, size: px(4) },
    })
    expect(style.dropShadow?.enabled).toBe(false)
    expect(style.outerGlow?.enabled).toBe(false)
  })

  it('clamps values to the editor slider ranges', () => {
    const style = styleOf({
      dropShadow: [shadow({ opacity: 250, size: px(500), distance: px(500), angle: 450 })],
      innerShadow: [shadow({ size: px(200), distance: px(999), angle: -90 })],
      outerGlow: { size: px(300) },
      innerGlow: { size: px(-20) },
      stroke: [{ size: px(0), opacity: 100 }],
      gradientOverlay: [{
        angle: 720,
        opacity: 0.05,
        gradient: {
          name: 'gradient',
          type: 'solid',
          colorStops: [
            { color: { r: 0, g: 0, b: 0 }, location: 0, midpoint: 0.5 },
            { color: { r: 255, g: 255, b: 255 }, location: 1, midpoint: 0.5 },
          ],
          opacityStops: [],
        },
      }],
    })
    expect(style.dropShadow).toEqual({ enabled: true, color: '#000000', opacity: 100, blur: 60, distance: 60, angle: 90 })
    expect(style.innerShadow).toMatchObject({ blur: 60, distance: 40, angle: 270 })
    expect(style.outerGlow?.blur).toBe(60)
    expect(style.innerGlow?.blur).toBe(0)
    expect(style.stroke?.size).toBe(1)
    expect(style.gradientOverlay).toMatchObject({ angle: 0, opacity: 5 })
  })

  it('falls back to editor defaults for fields the PSD omits', () => {
    const style = styleOf({ dropShadow: [{}] })
    expect(style.dropShadow).toEqual({ ...DEFAULT_LAYER_STYLE.dropShadow, enabled: true })
  })
})

describe('mergePsdEffectsIntoStyle', () => {
  const base: LayerStyle = {
    ...DEFAULT_LAYER_STYLE,
    stroke: { enabled: true, color: '#112233', size: 7, opacity: 40 },
    dropShadow: { ...DEFAULT_LAYER_STYLE.dropShadow, angle: 200, blur: 3 },
  }

  it('returns an equal clone without effects', () => {
    const merged = mergePsdEffectsIntoStyle(base, undefined)
    expect(merged).toEqual(base)
    expect(merged).not.toBe(base)
    expect(merged.stroke).not.toBe(base.stroke)
    expect(merged.dropShadow).not.toBe(base.dropShadow)
  })

  it('overrides only the mapped effects and keeps the rest of the base', () => {
    const merged = mergePsdEffectsIntoStyle(base, {
      dropShadow: [shadow({ opacity: 0.5, size: px(10), distance: px(4), angle: 30 })],
    })
    expect(merged.dropShadow).toEqual({ enabled: true, color: '#000000', opacity: 50, blur: 10, distance: 4, angle: 30 })
    expect(merged.stroke).toEqual(base.stroke)
    expect(merged.gradientOverlay).toEqual(base.gradientOverlay)
    expect(merged.innerGlow).toEqual(base.innerGlow)
  })

  it('keeps base values for fields the PSD effect omits', () => {
    const merged = mergePsdEffectsIntoStyle(base, { dropShadow: [{}] })
    expect(merged.dropShadow.enabled).toBe(true)
    expect(merged.dropShadow.angle).toBe(200)
    expect(merged.dropShadow.blur).toBe(3)
    expect(merged.dropShadow).toEqual({ ...base.dropShadow, enabled: true })
  })

  it('does not mutate the base style or the effects', () => {
    const effects: LayerEffectsInfo = {
      solidFill: [{ opacity: 0.5, color: { r: 1, g: 2, b: 3 } }],
      stroke: [{ size: px(4) }],
    }
    const baseSnapshot = structuredClone(base)
    const effectsSnapshot = structuredClone(effects)
    const merged = mergePsdEffectsIntoStyle(base, effects)
    expect(base).toEqual(baseSnapshot)
    expect(effects).toEqual(effectsSnapshot)
    expect(merged).not.toBe(base)
    expect(merged.stroke).not.toBe(base.stroke)
    expect(merged.colorOverlay).not.toBe(base.colorOverlay)
    expect(merged.stroke.enabled).toBe(true)
    expect(merged.stroke.color).toBe('#112233')
    expect(merged.stroke.size).toBe(4)
  })

  it('leaves the base untouched when no effect is supported', () => {
    const merged = mergePsdEffectsIntoStyle(base, { bevel: { size: px(2) } })
    expect(merged).toEqual(base)
  })
})
