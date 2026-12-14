import { initializeCanvas } from 'ag-psd'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { importPsdDocument, isPsdFile, mapPsdBlendMode } from '../src/client/editor/psd-import.ts'

describe('isPsdFile', () => {
  it('accepts PSD and PSB by extension regardless of MIME type', () => {
    expect(isPsdFile({ name: 'poster.PSD', type: '' })).toBe(true)
    expect(isPsdFile({ name: 'large.psb', type: 'application/octet-stream' })).toBe(true)
  })

  it('accepts the Photoshop MIME type and rejects other files', () => {
    expect(isPsdFile({ name: 'download', type: 'image/vnd.adobe.photoshop' })).toBe(true)
    expect(isPsdFile({ name: 'photo.png', type: 'image/png' })).toBe(false)
    expect(isPsdFile({ name: 'notes.txt', type: 'text/plain' })).toBe(false)
  })
})

describe('mapPsdBlendMode', () => {
  it('maps exact Canvas blend modes without approximation', () => {
    expect(mapPsdBlendMode('normal')).toEqual({ mode: 'source-over', approximated: false })
    expect(mapPsdBlendMode('multiply')).toEqual({ mode: 'multiply', approximated: false })
    expect(mapPsdBlendMode(undefined)).toEqual({ mode: 'source-over', approximated: false })
    expect(mapPsdBlendMode('color burn')).toEqual({ mode: 'color-burn', approximated: false })
    expect(mapPsdBlendMode('soft light')).toEqual({ mode: 'soft-light', approximated: false })
  })

  it('marks PSD-only blend modes as approximations', () => {
    expect(mapPsdBlendMode('linear burn')).toEqual({ mode: 'multiply', approximated: true })
    expect(mapPsdBlendMode('linear dodge')).toEqual({ mode: 'screen', approximated: true })
    expect(mapPsdBlendMode('vivid light')).toEqual({ mode: 'hard-light', approximated: true })
    expect(mapPsdBlendMode('pass through')).toEqual({ mode: 'source-over', approximated: true })
  })

  it('falls back to normal for unknown modes', () => {
    expect(mapPsdBlendMode('future mode')).toEqual({ mode: 'source-over', approximated: true })
  })
})

/** Zeroed pixel buffer shaped like the browser's `ImageData`. */
function blankImageData(width: number, height: number): ImageData {
  const pixels: { width: number; height: number; data: Uint8ClampedArray } = {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4),
  }
  return pixels as ImageData
}

/** Canvas stand-in: only the members ag-psd and the importer touch. */
function stubCanvas(width: number, height: number): HTMLCanvasElement {
  const context = {
    createImageData: (w: number, h: number) => blankImageData(w, h),
    getImageData: (_x: number, _y: number, w: number, h: number) => blankImageData(w, h),
    putImageData: () => undefined,
  }
  const members: Record<string, unknown> = {
    width,
    height,
    getContext: () => context,
    toDataURL: () => 'data:image/png;base64,AA==',
  }
  return new Proxy({} as HTMLCanvasElement, {
    get: (_target, property) => members[String(property)],
  })
}

/** 1×1 RGB PSD with no layer records: header, three empty sections, raw pixels. */
function minimalPsd(): ArrayBuffer {
  const bytes = new Uint8Array(26 + 4 + 4 + 4 + 2 + 3)
  const view = new DataView(bytes.buffer)
  bytes.set([0x38, 0x42, 0x50, 0x53], 0)
  view.setUint16(4, 1)
  view.setUint16(12, 3)
  view.setUint32(14, 1)
  view.setUint32(18, 1)
  view.setUint16(22, 8)
  view.setUint16(24, 3)
  return bytes.buffer
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('importPsdDocument smoke', () => {
  it('rebuilds a document from a merged-image PSD', async () => {
    initializeCanvas(stubCanvas, blankImageData)
    vi.stubGlobal('Image', class {
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    })

    const result = await importPsdDocument(minimalPsd(), 'poster.psd')

    expect(result.layerCount).toBe(1)
    expect(result.doc.width).toBe(1)
    expect(result.doc.height).toBe(1)
    expect(result.doc.name).toBe('poster.psd')
    expect(result.doc.layers).toHaveLength(1)
    expect(result.doc.layers[0]?.kind).toBe('image')
    expect(result.doc.activeLayerId).toBe(result.doc.layers[0]?.id)
    expect(result.skippedLayers).toBe(0)
  })

  it('rejects a buffer that is not a PSD file', async () => {
    await expect(importPsdDocument(new Uint8Array([1, 2, 3]).buffer)).rejects.toThrow()
  })
})
