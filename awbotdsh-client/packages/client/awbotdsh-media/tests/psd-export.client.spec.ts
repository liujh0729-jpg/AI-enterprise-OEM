import { describe, expect, it, vi } from 'vitest'
import type { Layer as PsdLayer } from 'ag-psd'
import type { GroupNode } from '../src/client/editor/layer-groups.ts'
import { mapPsdBlendMode } from '../src/client/editor/psd-import.ts'
import {
  buildPsdLayers, exportPsd, toPsdBlendMode,
} from '../src/client/editor/psd-export.ts'
import {
  BLEND_MODES, DEFAULT_ADJUSTMENTS,
  type BlendMode, type EditorDoc, type Layer,
} from '../src/client/editor/types.ts'

function fakeCanvas(label: string): HTMLCanvasElement {
  return { width: 640, height: 480, label } as unknown as HTMLCanvasElement
}

interface LayerOverrides {
  name?: string
  visible?: boolean
  opacity?: number
  blendMode?: BlendMode
  groupId?: string | null
  mask?: HTMLCanvasElement
  rotation?: number
  kind?: 'image' | 'paint'
}

function layer(id: string, overrides: LayerOverrides = {}): Layer {
  const kind = overrides.kind ?? 'paint'
  const base = {
    id,
    name: overrides.name ?? id,
    visible: overrides.visible ?? true,
    opacity: overrides.opacity ?? 100,
    blendMode: overrides.blendMode ?? 'source-over',
    x: 0,
    y: 0,
    groupId: overrides.groupId ?? null,
    rotation: overrides.rotation ?? 0,
    adjustments: DEFAULT_ADJUSTMENTS,
    ...(overrides.mask ? { mask: overrides.mask } : {}),
  }
  if (kind === 'image') {
    return {
      ...base,
      kind: 'image',
      image: { src: 'image.png', width: 640, height: 480 } as HTMLImageElement,
      src: 'image.png',
      width: 640,
      height: 480,
    }
  }
  return { ...base, kind: 'paint', canvas: fakeCanvas(id), width: 640, height: 480 }
}

function group(id: string, parentId: string | null, overrides: Partial<GroupNode> = {}): GroupNode {
  return {
    id,
    name: id,
    parentId,
    visible: true,
    opacity: 100,
    expanded: true,
    ...overrides,
  }
}

function doc(layers: Layer[], groups: GroupNode[] = []): EditorDoc {
  return { name: 'doc', width: 640, height: 480, layers, groups, activeLayerId: null }
}

function rasterizeAll(): (input: Layer) => HTMLCanvasElement {
  return input => fakeCanvas(`raster-${input.id}`)
}

function childNames(children: PsdLayer[] | undefined): string[] {
  return (children ?? []).map(child => child.name ?? '')
}

describe('toPsdBlendMode', () => {
  it('maps every editor blend mode to its PSD name', () => {
    expect(BLEND_MODES.map(item => item.id).map(toPsdBlendMode)).toEqual([
      'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
      'color dodge', 'color burn', 'hard light', 'soft light',
      'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
    ])
  })

  it('round-trips through the importer without approximation', () => {
    for (const { id } of BLEND_MODES) {
      expect(mapPsdBlendMode(toPsdBlendMode(id))).toEqual({ mode: id, approximated: false })
    }
  })

  it('falls back to normal for non-editor canvas operations', () => {
    expect(toPsdBlendMode('destination-out')).toBe('normal')
    expect(toPsdBlendMode('pass through')).toBe('normal')
  })
})

describe('buildPsdLayers', () => {
  it('orders layers top-to-bottom, the reverse of the editor list', () => {
    const document = doc([layer('bottom'), layer('middle'), layer('top')])
    const layers = buildPsdLayers(document, rasterizeAll())
    expect(childNames(layers)).toEqual(['top', 'middle', 'bottom'])
  })

  it('nests groups by parentId and orders each level top-to-bottom', () => {
    const groups = [
      group('outer', null, { name: 'Outer', opacity: 50, blendMode: 'multiply' }),
      group('inner', 'outer', { name: 'Inner', visible: false, expanded: false }),
    ]
    const document = doc([
      layer('root-bottom'),
      layer('inner-layer', { groupId: 'inner' }),
      layer('outer-layer', { groupId: 'outer', name: 'Outer layer' }),
      layer('top'),
    ], groups)
    const layers = buildPsdLayers(document, rasterizeAll())

    expect(childNames(layers)).toEqual(['top', 'Outer', 'root-bottom'])
    const outer = layers[1] as PsdLayer
    expect(outer.hidden).toBe(false)
    expect(outer.opacity).toBe(0.5)
    expect(outer.blendMode).toBe('multiply')
    expect(outer.opened).toBe(true)
    expect(childNames(outer.children)).toEqual(['Outer layer', 'Inner'])

    const inner = outer.children?.[1] as PsdLayer
    expect(inner.hidden).toBe(true)
    expect(inner.opened).toBe(false)
    expect(childNames(inner.children)).toEqual(['inner-layer'])
  })

  it('keeps visibility and opacity as metadata instead of dropping layers', () => {
    const document = doc([layer('hidden', { visible: false, opacity: 40 })])
    const [exported] = buildPsdLayers(document, rasterizeAll())
    expect(exported?.hidden).toBe(true)
    expect(exported?.opacity).toBeCloseTo(0.4)
    expect(exported?.blendMode).toBe('normal')
  })

  it('attaches layer masks at the document origin', () => {
    const mask = fakeCanvas('mask')
    const document = doc([layer('plain'), layer('masked', { mask })])
    const [masked, plain] = buildPsdLayers(document, rasterizeAll())
    expect(masked?.mask).toEqual({ canvas: mask, left: 0, top: 0 })
    expect(plain && 'mask' in plain).toBe(false)
  })

  it('skips layers the rasterizer declines', () => {
    const document = doc([layer('keep'), layer('drop')])
    const layers = buildPsdLayers(document, input => (input.id === 'drop' ? undefined : fakeCanvas(input.id)))
    expect(childNames(layers)).toEqual(['keep'])
  })

  it('exports layers of broken group chains as roots', () => {
    const document = doc([layer('orphan', { groupId: 'missing' })])
    const layers = buildPsdLayers(document, rasterizeAll())
    expect(childNames(layers)).toEqual(['orphan'])
    expect(layers[0]?.children).toBeUndefined()
  })

  it('does not mutate the document', () => {
    const groups = [group('outer', null), group('inner', 'outer')]
    const document = doc([layer('a', { groupId: 'inner' }), layer('b', { groupId: 'outer' }), layer('c')], groups)
    const before = JSON.stringify(document)
    const layerRefs = [...document.layers]
    const groupRefs = [...document.groups]

    buildPsdLayers(document, rasterizeAll())

    expect(JSON.stringify(document)).toBe(before)
    expect(document.layers).toEqual(layerRefs)
    expect(document.groups).toEqual(groupRefs)
    expect(document.layers.map(item => item.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('exportPsd', () => {
  function stubCanvasDocument(): void {
    const backing: Record<string, unknown> = {}
    const ctx = new Proxy(backing, {
      get(target, property) {
        if (property === 'getImageData') {
          return (_x: number, _y: number, width: number, height: number) => ({
            width,
            height,
            data: new Uint8ClampedArray(width * height * 4),
          })
        }
        if (property === 'measureText') return () => ({ width: 0 })
        if (property in target) return target[property as string]
        return () => undefined
      },
      set(target, property, value) {
        target[property as string] = value as unknown
        return true
      },
    })
    const createElement = (): HTMLCanvasElement => ({
      width: 0,
      height: 0,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement)
    vi.stubGlobal('document', { createElement })
  }

  it('writes PSD bytes for the document layers', () => {
    stubCanvasDocument()
    try {
      const bytes = exportPsd(doc([layer('bottom'), layer('top')]))
      expect(bytes.length).toBeGreaterThan(26)
      expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('8BPS')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('writes the PSD version marker by default and PSB when requested', () => {
    stubCanvasDocument()
    const version = (bytes: Uint8Array): number => ((bytes[4] ?? 0) << 8) | (bytes[5] ?? 0)
    try {
      expect(version(exportPsd(doc([layer('only')])))).toBe(1)
      const bytes = exportPsd(doc([layer('only')]), { psb: true })
      expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe('8BPS')
      expect(version(bytes)).toBe(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
