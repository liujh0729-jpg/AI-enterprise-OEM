import { describe, expect, it } from 'vitest'
import {
  DEFAULT_EXTRA_LAYER_STYLE,
  applyBevel,
  applyExtraLayerStyles,
  applyPatternOverlay,
  applySatin,
  type BevelStyle,
  type ExtraLayerStyle,
  type PatternOverlayStyle,
  type SatinStyle,
} from '../src/client/editor/layer-style-extra.ts'

const WIDTH = 200
const HEIGHT = 100

interface FakeState {
  globalCompositeOperation: GlobalCompositeOperation
  globalAlpha: number
  fillStyle: unknown
  filter: string
  shadowColor: string
  shadowBlur: number
  shadowOffsetX: number
  shadowOffsetY: number
}

interface FakePattern {
  source: unknown
  repetition: string
  transform: Record<string, number> | null
  setTransform(matrix: Record<string, number>): void
}

interface FakeGradient {
  x0: number
  y0: number
  x1: number
  y1: number
  stops: Array<[number, string]>
  addColorStop(offset: number, color: string): void
}

/** Narrow view of the recording context, exposed only by this spec's fake. */
interface FakeContext {
  state: FakeState
  calls: string[]
  patterns: FakePattern[]
  gradients: FakeGradient[]
  rects: Array<[number, number, number, number]>
  draws: unknown[]
  depth: number
}

/** A plain object standing in for a canvas; dimensions are all the helpers read. */
interface FakeCanvas {
  width: number
  height: number
}

function fakeCanvas(width = 64, height = 32): FakeCanvas & HTMLCanvasElement {
  return { width, height } as unknown as FakeCanvas & HTMLCanvasElement
}

function fakeContext(): FakeContext & CanvasRenderingContext2D {
  const state: FakeState = {
    globalCompositeOperation: 'source-over',
    globalAlpha: 1,
    fillStyle: null,
    filter: 'none',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
  }
  const calls: string[] = []
  const patterns: FakePattern[] = []
  const gradients: FakeGradient[] = []
  const rects: Array<[number, number, number, number]> = []
  const draws: unknown[] = []
  let depth = 0
  const context = {
    save() {
      depth += 1
      calls.push('save')
    },
    restore() {
      depth -= 1
      calls.push('restore')
    },
    createPattern(source: unknown, repetition: string) {
      const pattern: FakePattern = {
        source,
        repetition,
        transform: null,
        setTransform(matrix: Record<string, number>) {
          pattern.transform = matrix
          calls.push('setTransform')
        },
      }
      patterns.push(pattern)
      calls.push('createPattern')
      return pattern
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      const gradient: FakeGradient = {
        x0,
        y0,
        x1,
        y1,
        stops: [],
        addColorStop(offset: number, color: string) {
          gradient.stops.push([offset, color])
        },
      }
      gradients.push(gradient)
      calls.push(`linearGradient:${x0},${y0},${x1},${y1}`)
      return gradient
    },
    fillRect(x: number, y: number, width: number, height: number) {
      rects.push([x, y, width, height])
      calls.push('fillRect')
    },
    drawImage(image: unknown) {
      draws.push(image)
      calls.push('drawImage')
    },
  }
  const facade = context as unknown as FakeContext & CanvasRenderingContext2D
  const getter = (property: keyof FakeState) => () => state[property]
  const setter = (property: keyof FakeState) => (value: never) => {
    state[property] = value
    const label = property === 'globalCompositeOperation' ? 'composite' : property
    calls.push(`${label}:${String(value)}`)
  }
  Object.defineProperties(facade, {
    state: { value: state },
    calls: { value: calls },
    patterns: { value: patterns },
    gradients: { value: gradients },
    rects: { value: rects },
    draws: { value: draws },
    depth: { get: () => depth },
    globalCompositeOperation: {
      get: getter('globalCompositeOperation'),
      set: setter('globalCompositeOperation'),
    },
    globalAlpha: { get: getter('globalAlpha'), set: setter('globalAlpha') },
    fillStyle: { get: getter('fillStyle'), set: setter('fillStyle') },
    filter: { get: getter('filter'), set: setter('filter') },
    shadowColor: { get: getter('shadowColor'), set: setter('shadowColor') },
    shadowBlur: { get: getter('shadowBlur'), set: setter('shadowBlur') },
    shadowOffsetX: { get: getter('shadowOffsetX'), set: setter('shadowOffsetX') },
    shadowOffsetY: { get: getter('shadowOffsetY'), set: setter('shadowOffsetY') },
  })
  return facade
}

function patternStyle(patch: Partial<PatternOverlayStyle> = {}): PatternOverlayStyle {
  return {
    ...DEFAULT_EXTRA_LAYER_STYLE.patternOverlay,
    enabled: true,
    pattern: fakeCanvas(8, 8),
    ...patch,
  }
}

function bevelStyle(patch: Partial<BevelStyle> = {}): BevelStyle {
  return { ...DEFAULT_EXTRA_LAYER_STYLE.bevel, enabled: true, ...patch }
}

function satinStyle(patch: Partial<SatinStyle> = {}): SatinStyle {
  return { ...DEFAULT_EXTRA_LAYER_STYLE.satin, enabled: true, ...patch }
}

function extraStyle(patch: Partial<ExtraLayerStyle> = {}): ExtraLayerStyle {
  return {
    patternOverlay: patternStyle(),
    bevel: bevelStyle(),
    satin: satinStyle(),
    ...patch,
  }
}

describe('applyPatternOverlay', () => {
  it('does nothing when disabled', () => {
    const ctx = fakeContext()
    applyPatternOverlay(ctx, fakeCanvas(), patternStyle({ enabled: false }), WIDTH, HEIGHT)
    expect(ctx.calls).toEqual([])
  })

  it('does nothing without a pattern canvas', () => {
    const ctx = fakeContext()
    applyPatternOverlay(ctx, fakeCanvas(), patternStyle({ pattern: null }), WIDTH, HEIGHT)
    expect(ctx.calls).toEqual([])
  })

  it('fills the content alpha with a repeated, scaled pattern', () => {
    const ctx = fakeContext()
    const tile = fakeCanvas(8, 8)
    applyPatternOverlay(ctx, fakeCanvas(), patternStyle({ pattern: tile, scale: 2, opacity: 50 }), WIDTH, HEIGHT)
    expect(ctx.patterns).toHaveLength(1)
    expect(ctx.patterns[0]?.source).toBe(tile)
    expect(ctx.patterns[0]?.repetition).toBe('repeat')
    expect(ctx.patterns[0]?.transform).toEqual({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 })
    expect(ctx.rects).toEqual([[0, 0, WIDTH, HEIGHT]])
    expect(ctx.calls).toContain('composite:source-atop')
    expect(ctx.state.globalAlpha).toBe(0.5)
    expect(ctx.depth).toBe(0)
  })

  it('clamps scale and opacity into their slider bounds', () => {
    const huge = fakeContext()
    applyPatternOverlay(huge, fakeCanvas(), patternStyle({ scale: 100, opacity: 500 }), WIDTH, HEIGHT)
    expect(huge.patterns[0]?.transform).toEqual({ a: 8, b: 0, c: 0, d: 8, e: 0, f: 0 })
    expect(huge.state.globalAlpha).toBe(1)
    const tiny = fakeContext()
    applyPatternOverlay(tiny, fakeCanvas(), patternStyle({ scale: 0, opacity: -5 }), WIDTH, HEIGHT)
    expect(tiny.calls).toEqual([])
    applyPatternOverlay(tiny, fakeCanvas(), patternStyle({ scale: 0, opacity: 25 }), WIDTH, HEIGHT)
    expect(tiny.patterns[0]?.transform).toEqual({ a: 0.05, b: 0, c: 0, d: 0.05, e: 0, f: 0 })
    expect(tiny.state.globalAlpha).toBe(0.25)
  })

  it('falls back to the content size when the target size is unusable', () => {
    const ctx = fakeContext()
    applyPatternOverlay(ctx, fakeCanvas(30, 20), patternStyle(), 0, Number.NaN)
    expect(ctx.rects).toEqual([[0, 0, 30, 20]])
  })
})

describe('applyBevel', () => {
  it('does nothing when disabled', () => {
    const ctx = fakeContext()
    applyBevel(ctx, fakeCanvas(), bevelStyle({ enabled: false }), WIDTH, HEIGHT)
    expect(ctx.calls).toEqual([])
  })

  it('draws a blurred highlight and shadow silhouette around the content', () => {
    const ctx = fakeContext()
    const content = fakeCanvas()
    applyBevel(ctx, content, bevelStyle({ size: 20, depth: 3, angle: 0, opacity: 50 }), WIDTH, HEIGHT)
    expect(ctx.draws).toEqual([content, content])
    expect(ctx.calls.filter(call => call === 'composite:source-atop')).toHaveLength(2)
    expect(ctx.state.filter).toBe('blur(10px)')
    expect(ctx.state.shadowBlur).toBe(20)
    expect(ctx.state.shadowColor).toBe(DEFAULT_EXTRA_LAYER_STYLE.bevel.shadowColor)
    expect(ctx.state.shadowOffsetX).toBeCloseTo(3, 10)
    expect(ctx.state.shadowOffsetY).toBeCloseTo(0, 10)
    expect(ctx.state.globalAlpha).toBe(0.5)
    expect(ctx.depth).toBe(0)
  })

  it('clamps size, depth and opacity and wraps the angle', () => {
    const ctx = fakeContext()
    applyBevel(ctx, fakeCanvas(), bevelStyle({ size: 1000, depth: 100, angle: 450, opacity: 500 }), WIDTH, HEIGHT)
    expect(ctx.state.filter).toBe('blur(30px)')
    expect(ctx.state.shadowBlur).toBe(60)
    expect(ctx.state.globalAlpha).toBe(1)
    expect(ctx.state.shadowOffsetX).toBeCloseTo(0, 10)
    expect(ctx.state.shadowOffsetY).toBeCloseTo(10, 10)
    expect(ctx.draws).toHaveLength(2)
  })

  it('skips the blur filter when the bevel has no size', () => {
    const ctx = fakeContext()
    applyBevel(ctx, fakeCanvas(), bevelStyle({ size: 0, depth: 2, angle: 0 }), WIDTH, HEIGHT)
    expect(ctx.state.filter).toBe('none')
    expect(ctx.state.shadowBlur).toBe(0)
    expect(ctx.draws).toHaveLength(2)
  })

  it('does nothing at zero opacity', () => {
    const ctx = fakeContext()
    applyBevel(ctx, fakeCanvas(), bevelStyle({ opacity: -1 }), WIDTH, HEIGHT)
    expect(ctx.calls).toEqual([])
  })
})

describe('applySatin', () => {
  it('does nothing when disabled', () => {
    const ctx = fakeContext()
    applySatin(ctx, fakeCanvas(), satinStyle({ enabled: false }), WIDTH, HEIGHT)
    expect(ctx.calls).toEqual([])
  })

  it('fills a clipped sheen band with the style color', () => {
    const ctx = fakeContext()
    applySatin(ctx, fakeCanvas(), satinStyle({ color: '#ff0000', opacity: 50, size: 10, distance: 0, angle: 0 }), WIDTH, HEIGHT)
    expect(ctx.gradients).toHaveLength(1)
    expect(ctx.gradients[0]?.stops).toEqual([
      [0, 'transparent'],
      [0.5, '#ff0000'],
      [1, 'transparent'],
    ])
    expect(ctx.rects).toEqual([[0, 0, WIDTH, HEIGHT]])
    expect(ctx.calls).toContain('composite:source-atop')
    expect(ctx.state.filter).toBe('blur(5px)')
    expect(ctx.state.globalAlpha).toBe(0.5)
    expect(ctx.depth).toBe(0)
  })

  it('clamps size, distance and opacity and wraps the angle', () => {
    const ctx = fakeContext()
    applySatin(ctx, fakeCanvas(), satinStyle({ size: 1000, distance: 1000, angle: 720, opacity: 500 }), WIDTH, HEIGHT)
    expect(ctx.state.filter).toBe('blur(30px)')
    expect(ctx.state.globalAlpha).toBe(1)
    const gradient = ctx.gradients[0]
    expect(gradient?.stops[1]?.[1]).toBe(DEFAULT_EXTRA_LAYER_STYLE.satin.color)
    // Angle 720 wraps to 0 degrees and distance clamps to 60: the band crosses
    // the canvas shifted right by 60, spanning one full reach on each side.
    expect(gradient?.x0).toBeCloseTo(60, 10)
    expect(gradient?.x1).toBeCloseTo(260, 10)
    expect(gradient?.y0).toBeCloseTo(50, 10)
    expect(gradient?.y1).toBeCloseTo(50, 10)
  })

  it('moves the band with distance and angle', () => {
    const ctx = fakeContext()
    applySatin(ctx, fakeCanvas(), satinStyle({ size: 10, distance: 20, angle: 90 }), WIDTH, HEIGHT)
    const gradient = ctx.gradients[0]
    expect(gradient?.x0).toBeCloseTo(WIDTH / 2, 10)
    expect(gradient?.x1).toBeCloseTo(WIDTH / 2, 10)
    expect(gradient?.y0).toBeCloseTo(20, 10)
    expect(gradient?.y1).toBeCloseTo(120, 10)
  })

  it('does nothing without a usable size or opacity', () => {
    const ctx = fakeContext()
    applySatin(ctx, fakeCanvas(), satinStyle({ size: 0 }), WIDTH, HEIGHT)
    applySatin(ctx, fakeCanvas(), satinStyle({ opacity: 0 }), WIDTH, HEIGHT)
    expect(ctx.calls).toEqual([])
  })
})

describe('applyExtraLayerStyles', () => {
  it('does nothing for the default style', () => {
    const ctx = fakeContext()
    applyExtraLayerStyles(ctx, fakeCanvas(), DEFAULT_EXTRA_LAYER_STYLE, WIDTH, HEIGHT)
    expect(ctx.calls).toEqual([])
  })

  it('renders satin, then bevel, then pattern overlay', () => {
    const ctx = fakeContext()
    applyExtraLayerStyles(ctx, fakeCanvas(), extraStyle(), WIDTH, HEIGHT)
    const gradientIndex = ctx.calls.findIndex(call => call.startsWith('linearGradient:'))
    const drawIndex = ctx.calls.indexOf('drawImage')
    const patternIndex = ctx.calls.indexOf('createPattern')
    expect(gradientIndex).toBeGreaterThanOrEqual(0)
    expect(gradientIndex).toBeLessThan(drawIndex)
    expect(drawIndex).toBeLessThan(patternIndex)
    expect(ctx.draws).toHaveLength(2)
    expect(ctx.rects).toHaveLength(2)
    expect(ctx.patterns).toHaveLength(1)
  })

  it('neither mutates the style nor the content canvas', () => {
    const style = extraStyle({ bevel: bevelStyle({ size: 999 }), satin: satinStyle({ distance: -20 }) })
    const snapshot = JSON.parse(JSON.stringify(style)) as typeof style
    const content = fakeCanvas(64, 32)
    applyExtraLayerStyles(fakeContext(), content, style, WIDTH, HEIGHT)
    expect(JSON.parse(JSON.stringify(style))).toEqual(snapshot)
    expect(content).toEqual({ width: 64, height: 32 })
    expect(Object.keys(content)).toEqual(['width', 'height'])
  })
})
