import { describe, expect, it, vi } from 'vitest'
import {
  browserRasterEncoder, encodeRaster, normalizeQuality, rasterExtension, rasterMime,
  supportsRasterFormat,
  type RasterEncoder, type RasterFormat,
} from '../src/client/editor/raster-export.ts'

const FORMATS: RasterFormat[] = ['png', 'jpeg', 'webp', 'avif']

function fakeCanvas(): HTMLCanvasElement {
  return { width: 64, height: 32 } as unknown as HTMLCanvasElement
}

function canvasWithToBlob(
  toBlob: (callback: (blob: Blob | null) => void, type?: string, quality?: number) => void,
): HTMLCanvasElement {
  return { width: 1, height: 1, toBlob } as unknown as HTMLCanvasElement
}

interface EncodeCall {
  canvas: HTMLCanvasElement
  mime: string
  quality: number | undefined
}

/** Records every attempt and accepts the MIME types in `accept`. */
function recordingEncoder(accept: (mime: string) => boolean): { encoder: RasterEncoder; calls: EncodeCall[] } {
  const calls: EncodeCall[] = []
  return {
    calls,
    encoder: {
      async encode(canvas, mime, quality) {
        calls.push({ canvas, mime, quality })
        return accept(mime) ? new Blob([mime], { type: mime }) : null
      },
    },
  }
}

function acceptOnly(...formats: RasterFormat[]): (mime: string) => boolean {
  const mimes = new Set(formats.map(rasterMime))
  return mime => mimes.has(mime)
}

describe('rasterMime', () => {
  it('maps every format to its MIME type', () => {
    expect(FORMATS.map(rasterMime)).toEqual([
      'image/png', 'image/jpeg', 'image/webp', 'image/avif',
    ])
  })
})

describe('rasterExtension', () => {
  it('maps every format to its file extension, spelling JPEG as jpg', () => {
    expect(FORMATS.map(rasterExtension)).toEqual(['png', 'jpg', 'webp', 'avif'])
  })
})

describe('normalizeQuality', () => {
  it('ignores quality for PNG', () => {
    expect(normalizeQuality('png')).toBeUndefined()
    expect(normalizeQuality('png', 0.4)).toBeUndefined()
  })

  it('defaults JPEG and WebP to 0.92', () => {
    expect(normalizeQuality('jpeg')).toBe(0.92)
    expect(normalizeQuality('webp')).toBe(0.92)
  })

  it('keeps explicit JPEG and WebP quality inside 0..1', () => {
    expect(normalizeQuality('jpeg', 0.6)).toBe(0.6)
    expect(normalizeQuality('webp', 0)).toBe(0)
    expect(normalizeQuality('webp', 1)).toBe(1)
  })

  it('clamps JPEG and WebP quality to 0..1', () => {
    expect(normalizeQuality('jpeg', -0.5)).toBe(0)
    expect(normalizeQuality('jpeg', 3)).toBe(1)
  })

  it('falls back to the default for non-finite JPEG and WebP quality', () => {
    expect(normalizeQuality('jpeg', Number.NaN)).toBe(0.92)
    expect(normalizeQuality('webp', Number.POSITIVE_INFINITY)).toBe(0.92)
  })

  it('passes clamped AVIF quality when the platform accepts it', () => {
    expect(normalizeQuality('avif', 0.7, () => true)).toBe(0.7)
    expect(normalizeQuality('avif', 2, () => true)).toBe(1)
    expect(normalizeQuality('avif', -1, () => true)).toBe(0)
  })

  it('reports no AVIF quality when the platform rejects it or none is given', () => {
    expect(normalizeQuality('avif', 0.7, () => false)).toBeUndefined()
    expect(normalizeQuality('avif', undefined, () => true)).toBeUndefined()
    expect(normalizeQuality('avif', Number.NaN, () => true)).toBeUndefined()
  })

  it('treats AVIF quality as unsupported without a DOM', () => {
    expect(normalizeQuality('avif', 0.7)).toBeUndefined()
  })
})

describe('supportsRasterFormat', () => {
  it('uses the injected probe when one is supplied', () => {
    const probed: RasterFormat[] = []
    const probe = (format: RasterFormat): boolean => {
      probed.push(format)
      return format === 'webp'
    }
    expect(supportsRasterFormat(fakeCanvas(), 'webp', probe)).toBe(true)
    expect(supportsRasterFormat(fakeCanvas(), 'avif', probe)).toBe(false)
    expect(probed).toEqual(['webp', 'avif'])
  })

  it('checks the data URL prefix of a scratch 1x1 canvas', () => {
    const requested: string[] = []
    const createElement = (): unknown => ({
      width: 0,
      height: 0,
      toDataURL: (mime: string) => {
        requested.push(mime)
        return mime === 'image/avif' ? 'data:image/avif;base64,AAAA' : 'data:image/png;base64,AAAA'
      },
    })
    vi.stubGlobal('document', { createElement })
    try {
      expect(supportsRasterFormat(fakeCanvas(), 'avif')).toBe(true)
      expect(supportsRasterFormat(fakeCanvas(), 'webp')).toBe(false)
      expect(requested).toEqual(['image/avif', 'image/webp'])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('reports false when there is no document', () => {
    expect(supportsRasterFormat(undefined, 'png')).toBe(false)
  })
})

describe('browserRasterEncoder', () => {
  it('encodes through canvas.toBlob with the MIME type and quality', async () => {
    const seen: Array<{ type: string | undefined; quality: number | undefined }> = []
    const canvas = canvasWithToBlob((callback, type, quality) => {
      seen.push({ type, quality })
      callback(new Blob(['pixels'], { type: type ?? 'application/octet-stream' }))
    })
    const blob = await browserRasterEncoder.encode(canvas, 'image/webp', 0.5)
    expect(blob?.type).toBe('image/webp')
    expect(seen).toEqual([{ type: 'image/webp', quality: 0.5 }])
  })

  it('resolves null when the browser refuses the MIME type', async () => {
    const canvas = canvasWithToBlob((callback) =>{  callback(null) })
    await expect(browserRasterEncoder.encode(canvas, 'image/avif')).resolves.toBeNull()
  })

  it('resolves null when toBlob throws', async () => {
    const canvas = canvasWithToBlob(() => {
      throw new Error('unsupported')
    })
    await expect(browserRasterEncoder.encode(canvas, 'image/avif')).resolves.toBeNull()
  })

  it('resolves null when the canvas has no toBlob', async () => {
    await expect(browserRasterEncoder.encode(fakeCanvas(), 'image/png')).resolves.toBeNull()
  })
})

describe('encodeRaster', () => {
  it('encodes PNG without a quality argument and without fallback', async () => {
    const { encoder, calls } = recordingEncoder(acceptOnly('png'))
    const result = await encodeRaster(fakeCanvas(), 'png', 0.3, encoder)
    expect(result?.format).toBe('png')
    expect(result?.fallback).toBe(false)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.mime).toBe('image/png')
    expect(calls[0]?.quality).toBeUndefined()
  })

  it('encodes JPEG with the normalized quality', async () => {
    const { encoder, calls } = recordingEncoder(acceptOnly('jpeg'))
    const result = await encodeRaster(fakeCanvas(), 'jpeg', 0.6, encoder)
    expect(result?.format).toBe('jpeg')
    expect(result?.fallback).toBe(false)
    expect(calls[0]?.mime).toBe('image/jpeg')
    expect(calls[0]?.quality).toBe(0.6)
  })

  it('defaults JPEG quality to 0.92 before encoding', async () => {
    const { encoder, calls } = recordingEncoder(acceptOnly('jpeg'))
    await encodeRaster(fakeCanvas(), 'jpeg', undefined, encoder)
    expect(calls[0]?.quality).toBe(0.92)
  })

  it('falls back from AVIF to WebP and reports the switch', async () => {
    const { encoder, calls } = recordingEncoder(acceptOnly('webp'))
    const result = await encodeRaster(fakeCanvas(), 'avif', 0.8, encoder)
    expect(result?.format).toBe('webp')
    expect(result?.fallback).toBe(true)
    expect(calls.map(call => call.mime)).toEqual(['image/avif', 'image/webp'])
    expect(calls[1]?.quality).toBe(0.8)
  })

  it('falls back from AVIF through WebP to PNG', async () => {
    const { encoder, calls } = recordingEncoder(acceptOnly('png'))
    const result = await encodeRaster(fakeCanvas(), 'avif', 0.8, encoder)
    expect(result?.format).toBe('png')
    expect(result?.fallback).toBe(true)
    expect(calls.map(call => call.mime)).toEqual(['image/avif', 'image/webp', 'image/png'])
    expect(calls[2]?.quality).toBeUndefined()
  })

  it('falls back from JPEG to PNG', async () => {
    const { encoder, calls } = recordingEncoder(acceptOnly('png'))
    const result = await encodeRaster(fakeCanvas(), 'jpeg', 0.5, encoder)
    expect(result?.format).toBe('png')
    expect(result?.fallback).toBe(true)
    expect(calls.map(call => call.mime)).toEqual(['image/jpeg', 'image/png'])
  })

  it('falls back from WebP to PNG', async () => {
    const { encoder, calls } = recordingEncoder(acceptOnly('png'))
    const result = await encodeRaster(fakeCanvas(), 'webp', 0.5, encoder)
    expect(result?.format).toBe('png')
    expect(calls.map(call => call.mime)).toEqual(['image/webp', 'image/png'])
  })

  it('returns null after trying PNG only once', async () => {
    const { encoder, calls } = recordingEncoder(() => false)
    await expect(encodeRaster(fakeCanvas(), 'png', 0.5, encoder)).resolves.toBeNull()
    expect(calls).toHaveLength(1)
  })

  it('returns null when no format in the chain encodes', async () => {
    const { encoder, calls } = recordingEncoder(() => false)
    await expect(encodeRaster(fakeCanvas(), 'avif', 0.5, encoder)).resolves.toBeNull()
    expect(calls).toHaveLength(3)
  })

  it('treats throwing encoders as unsupported and continues the chain', async () => {
    const calls: string[] = []
    const encoder: RasterEncoder = {
      async encode(_canvas, mime) {
        calls.push(mime)
        if (mime === 'image/avif') throw new Error('avif exploded')
        return mime === 'image/png' ? new Blob(['png'], { type: mime }) : null
      },
    }
    const result = await encodeRaster(fakeCanvas(), 'avif', 0.5, encoder)
    expect(result?.format).toBe('png')
    expect(calls).toEqual(['image/avif', 'image/webp', 'image/png'])
  })

  it('returns the blob produced by the encoder', async () => {
    const { encoder } = recordingEncoder(acceptOnly('webp'))
    const result = await encodeRaster(fakeCanvas(), 'webp', 0.4, encoder)
    expect(result?.blob).toBeInstanceOf(Blob)
    expect(result?.blob.type).toBe('image/webp')
  })

  it('does not mutate the canvas', async () => {
    const canvas = Object.freeze({ width: 8, height: 4 }) as unknown as HTMLCanvasElement
    const { encoder, calls } = recordingEncoder(acceptOnly('png'))
    await encodeRaster(canvas, 'png', 0.9, encoder)
    expect(calls[0]?.canvas).toBe(canvas)
    expect(canvas.width).toBe(8)
    expect(canvas.height).toBe(4)
  })
})
