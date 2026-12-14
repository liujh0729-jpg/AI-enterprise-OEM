import { describe, expect, it } from 'vitest'
import {
  extractPalette,
  nearestPaletteColor,
  paletteCss,
  type PaletteColor,
} from '../src/client/editor/palette.ts'

type Rgba = readonly [number, number, number, number?]

/** RGBA bytes painted by (x, y). */
function buffer(width: number, height: number, paint: (x: number, y: number) => Rgba): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a = 255] = paint(x, y)
      const offset = (y * width + x) * 4
      data[offset] = r
      data[offset + 1] = g
      data[offset + 2] = b
      data[offset + 3] = a
    }
  }
  return data
}

/** The same bytes as an ImageData-shaped object. */
function imageData(width: number, height: number, paint: (x: number, y: number) => Rgba): ImageData {
  return { width, height, data: buffer(width, height, paint) } as unknown as ImageData
}

/** A solid square of one color. */
function solid(width: number, height: number, rgba: Rgba): Uint8ClampedArray {
  return buffer(width, height, () => rgba)
}

function hexes(palette: readonly PaletteColor[]): string[] {
  return palette.map(color => color.hex)
}

function weights(palette: readonly PaletteColor[]): number[] {
  return palette.map(color => color.weight)
}

const RED: Rgba = [255, 0, 0]
const BLUE: Rgba = [0, 0, 255]
const GREEN: Rgba = [0, 255, 0]
const YELLOW: Rgba = [255, 255, 0]
const MAGENTA: Rgba = [255, 0, 255]
const CYAN: Rgba = [0, 255, 255]
const WHITE: Rgba = [255, 255, 255]
const BLACK: Rgba = [0, 0, 0]
const CLEAR: Rgba = [0, 0, 0, 0]

describe('extractPalette', () => {
  it('returns one full-weight color for a solid image', () => {
    expect(extractPalette(solid(4, 3, [10, 20, 30]), 4, 3)).toEqual([
      { hex: '#0a141e', r: 10, g: 20, b: 30, weight: 1 },
    ])
  })

  it('reads an ImageData and orders two colors by coverage', () => {
    const source = imageData(2, 2, (x, y) => (x + y * 2 === 0 ? BLUE : RED))
    const palette = extractPalette(source, 2, 2)
    expect(hexes(palette)).toEqual(['#ff0000', '#0000ff'])
    expect(weights(palette)).toEqual([0.75, 0.25])
  })

  it('ignores fully transparent pixels', () => {
    const source = buffer(2, 2, (x, y) => (x === 0 && y === 0 ? RED : CLEAR))
    expect(extractPalette(source, 2, 2)).toEqual([{ hex: '#ff0000', r: 255, g: 0, b: 0, weight: 1 }])
  })

  it('returns an empty palette when no pixel is opaque', () => {
    expect(extractPalette(solid(3, 3, CLEAR), 3, 3)).toEqual([])
  })

  it('merges near shades into one swatch', () => {
    const source = buffer(2, 1, x => (x === 0 ? [250, 0, 0] : [238, 0, 0]))
    const palette = extractPalette(source, 2, 1)
    expect(palette).toEqual([{ hex: '#f40000', r: 244, g: 0, b: 0, weight: 1 }])
  })

  it('clamps the requested count into 1..16', () => {
    const eight = buffer(8, 1, x => [RED, BLUE, GREEN, YELLOW, MAGENTA, CYAN, WHITE, BLACK][x] ?? RED)
    expect(extractPalette(eight, 8, 1, 0)).toHaveLength(1)
    expect(extractPalette(eight, 8, 1, -4)).toHaveLength(1)
    expect(extractPalette(eight, 8, 1, 2)).toHaveLength(2)
    expect(extractPalette(eight, 8, 1, 99)).toHaveLength(8)
    expect(extractPalette(eight, 8, 1, Number.NaN)).toHaveLength(6)
    expect(extractPalette(eight, 8, 1)).toHaveLength(6)
  })

  it('samples large images on a fixed grid and repeats the result', () => {
    // 40000 pixels exceed the 20000 sample budget, so only even rows and
    // columns are read; the red cells are exactly those positions.
    const source = buffer(200, 200, (x, y) => (x % 2 === 0 && y % 2 === 0 ? RED : BLUE))
    const first = extractPalette(source, 200, 200)
    expect(first).toEqual([{ hex: '#ff0000', r: 255, g: 0, b: 0, weight: 1 }])
    expect(extractPalette(source, 200, 200)).toEqual(first)
  })

  it('never mutates the source buffer', () => {
    const source = buffer(3, 3, (x, y) => (x === y ? BLUE : RED))
    const before = Array.from(source)
    extractPalette(source, 3, 3)
    expect(Array.from(source)).toEqual(before)
  })

  it('returns an empty palette for malformed input', () => {
    const fine = solid(2, 2, RED)
    expect(extractPalette(null as unknown as Uint8ClampedArray, 2, 2)).toEqual([])
    expect(extractPalette(undefined as unknown as Uint8ClampedArray, 2, 2)).toEqual([])
    expect(extractPalette({} as unknown as ImageData, 2, 2)).toEqual([])
    expect(extractPalette([255, 0, 0, 255] as unknown as Uint8ClampedArray, 1, 1)).toEqual([])
    expect(extractPalette(new Uint8ClampedArray(0), 2, 2)).toEqual([])
    expect(extractPalette(fine, 0, 2)).toEqual([])
    expect(extractPalette(fine, 2, Number.NaN)).toEqual([])
    expect(extractPalette(fine, 1.5, 2)).toEqual([])
    expect(extractPalette(fine, 2, -1)).toEqual([])
    expect(extractPalette(solid(1, 1, RED), 2 ** 31, 2 ** 31)).toEqual([])
  })
})

describe('nearestPaletteColor', () => {
  // Explicit weights and order keep the nearest-color expectations independent
  // of how `extractPalette` breaks ties.
  const palette: PaletteColor[] = [
    { hex: '#ff0000', r: 255, g: 0, b: 0, weight: 0.75 },
    { hex: '#0000ff', r: 0, g: 0, b: 255, weight: 0.25 },
  ]

  it('returns the exact match', () => {
    expect(nearestPaletteColor('#0000ff', palette)?.hex).toBe('#0000ff')
  })

  it('returns the closest color in RGB space', () => {
    expect(nearestPaletteColor('#fefefe', palette)?.hex).toBe('#ff0000')
    expect(nearestPaletteColor('#000011', palette)?.hex).toBe('#0000ff')
  })

  it('accepts shorthand, a missing hash, and surrounding space', () => {
    expect(nearestPaletteColor('#f00', palette)?.hex).toBe('#ff0000')
    expect(nearestPaletteColor('ff0000', palette)?.hex).toBe('#ff0000')
    expect(nearestPaletteColor('  #00f ', palette)?.hex).toBe('#0000ff')
  })

  it('keeps the earlier entry on a tie', () => {
    // #808080 is equidistant from pure red and pure blue.
    expect(nearestPaletteColor('#808080', palette)?.hex).toBe('#ff0000')
  })

  it('returns null for an unusable hex or palette', () => {
    expect(nearestPaletteColor('', palette)).toBeNull()
    expect(nearestPaletteColor(null as unknown as string, palette)).toBeNull()
    expect(nearestPaletteColor('#12', palette)).toBeNull()
    expect(nearestPaletteColor('#zzzzzz', palette)).toBeNull()
    expect(nearestPaletteColor('#ff0000', [])).toBeNull()
    expect(nearestPaletteColor('#ff0000', null as unknown as PaletteColor[])).toBeNull()
    expect(nearestPaletteColor('#ff0000', [null as unknown as PaletteColor])).toBeNull()
  })

  it('does not modify the palette', () => {
    const before = palette.map(color => ({ ...color }))
    nearestPaletteColor('#0000ff', palette)
    expect(palette).toEqual(before)
  })
})

describe('paletteCss', () => {
  it('joins the hex codes for CSS', () => {
    const palette = extractPalette(buffer(4, 1, x => (x < 3 ? RED : BLUE)), 4, 1, 2)
    expect(paletteCss(palette)).toBe('#ff0000, #0000ff')
  })

  it('returns an empty string for an empty or unusable palette', () => {
    expect(paletteCss([])).toBe('')
    expect(paletteCss(null as unknown as PaletteColor[])).toBe('')
  })
})
