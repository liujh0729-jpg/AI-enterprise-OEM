import { describe, expect, it } from 'vitest'
import {
  applyCubeLut,
  parseCubeLut,
  type CubeLut,
  writeCubeIdentity,
} from '../src/client/editor/cube-lut.ts'

type Rgb = [number, number, number]

/** Order lattice corners red-fastest, as a `.cube` file does. */
function cubeFromFunction(
  size: number,
  sample: (red: number, green: number, blue: number) => Rgb,
  domain: { min?: Rgb; max?: Rgb } = {},
): CubeLut {
  const scale = size > 1 ? 1 / (size - 1) : 0
  const values: number[] = []
  for (let blue = 0; blue < size; blue += 1) {
    for (let green = 0; green < size; green += 1) {
      for (let red = 0; red < size; red += 1) {
        values.push(...sample(red * scale, green * scale, blue * scale))
      }
    }
  }
  return {
    size,
    domainMin: domain.min ?? [0, 0, 0],
    domainMax: domain.max ?? [1, 1, 1],
    data: Float32Array.from(values),
  }
}

const INVERT_CUBE = cubeFromFunction(2, (red, green, blue) => [1 - red, 1 - green, 1 - blue])

const AVERAGE_CUBE = cubeFromFunction(2, (red, green, blue) => {
  const mean = (red + green + blue) / 3
  return [mean, mean, mean]
})

function bytes(buffer: Uint8ClampedArray): number[] {
  return Array.from(buffer)
}

describe('parseCubeLut', () => {
  it('parses title, size, domain, comments, and entries', () => {
    const text = [
      '# a comment',
      'TITLE "Sample Look"',
      '',
      'LUT_3D_SIZE 2',
      'DOMAIN_MIN 0 0 0',
      'DOMAIN_MAX 1 1 1',
      '0.0 0.0 0.0',
      '1.0 0.0 0.0',
      '0.0 1.0 0.0',
      '1.0 1.0 0.0',
      '0.0 0.0 1.0',
      '1.0 0.0 1.0',
      '0.0 1.0 1.0',
      '1.0 1.0 1.0',
    ].join('\n')
    const lut = parseCubeLut(text)
    expect(lut.size).toBe(2)
    expect(lut.domainMin).toEqual([0, 0, 0])
    expect(lut.domainMax).toEqual([1, 1, 1])
    expect(lut.data).toHaveLength(24)
  })

  it('keeps file order with red varying fastest', () => {
    const lut = parseCubeLut(writeCubeIdentity(2))
    // Entry 1 is (1, 0, 0), so red moved before green.
    expect([lut.data[3] ?? 0, lut.data[4] ?? 0, lut.data[5] ?? 0]).toEqual([1, 0, 0])
    // Entry 2 is (0, 1, 0).
    expect([lut.data[6] ?? 0, lut.data[7] ?? 0, lut.data[8] ?? 0]).toEqual([0, 1, 0])
  })

  it('accepts DOMAIN_MIN and DOMAIN_MAX in any order and defaults them', () => {
    const text = ['DOMAIN_MAX 0.5 0.5 0.5', 'DOMAIN_MIN -0.5 -0.5 -0.5', 'LUT_3D_SIZE 1', '0 0 0'].join('\n')
    const lut = parseCubeLut(text)
    expect(lut.domainMin).toEqual([-0.5, -0.5, -0.5])
    expect(lut.domainMax).toEqual([0.5, 0.5, 0.5])
    expect(parseCubeLut('LUT_3D_SIZE 1\n0.25 0.25 0.25').domainMax).toEqual([1, 1, 1])
  })

  it('parses CRLF text and accepts a trailing newline', () => {
    const text = ['TITLE "x"', 'LUT_3D_SIZE 2', ...writeCubeIdentity(2).split('\n').slice(4)].join('\r\n')
    const lut = parseCubeLut(text)
    expect(lut.size).toBe(2)
    expect(lut.data).toHaveLength(24)
    expect(lut.data[0]).toBe(0)
    expect(lut.data[23]).toBe(1)
  })

  it('rejects 1D LUTs and a missing or invalid size', () => {
    expect(() => parseCubeLut('LUT_1D_SIZE 2\n0 0 0\n1 1 1')).toThrow(/3D LUTs/)
    expect(() => parseCubeLut('0 0 0')).toThrow(/missing LUT_3D_SIZE/)
    for (const token of ['0', '-2', '1.5', '129', 'x']) {
      expect(() => parseCubeLut(`LUT_3D_SIZE ${token}\n0 0 0`)).toThrow(/LUT_3D_SIZE must be an integer/)
    }
  })

  it('caps the lattice at 128', () => {
    // 128 is inside the cap: it is rejected only for the missing entries.
    expect(() => parseCubeLut('LUT_3D_SIZE 128\n0 0 0')).toThrow(/needs 2097152 entries/)
    expect(() => parseCubeLut('LUT_3D_SIZE 129\n0 0 0')).toThrow(/1 to 128/)
    expect(() => writeCubeIdentity(129)).toThrow(/1 to 128/)
    expect(() => writeCubeIdentity(0)).toThrow(/1 to 128/)
    expect(() => writeCubeIdentity(2.5)).toThrow(/integer/)
  })

  it('rejects a wrong entry count', () => {
    expect(() => parseCubeLut('LUT_3D_SIZE 2\n0 0 0\n1 1 1')).toThrow(/needs 8 entries, found 2/)
    expect(() => parseCubeLut('LUT_3D_SIZE 3\n0 0 0')).toThrow(/needs 27 entries, found 1/)
  })

  it('rejects non-finite numbers, wrong arity, and unknown directives', () => {
    expect(() => parseCubeLut('LUT_3D_SIZE 1\nnan 0 0')).toThrow(/unrecognized directive/)
    expect(() => parseCubeLut('LUT_3D_SIZE 1\nInfinity 0 0')).toThrow(/non-finite number/)
    expect(() => parseCubeLut('LUT_3D_SIZE 1\n0 0 NaN')).toThrow(/non-finite number/)
    expect(() => parseCubeLut('LUT_3D_SIZE 1\n0 0')).toThrow(/needs three numbers/)
    expect(() => parseCubeLut('LUT_3D_SIZE 1\n0 0 0 0')).toThrow(/needs three numbers/)
    expect(() => parseCubeLut('LUT_3D_SIZE 2\n0.1 0 0')).toThrow(/needs 8 entries/)
    expect(() => parseCubeLut('DOMAIN_MIN 0 0\nLUT_3D_SIZE 1')).toThrow(/needs three numbers/)
    expect(() => parseCubeLut('LUT_3D_SIZE 1\nDOMAIN_MAX 0 0 x')).toThrow(/non-finite number/)
    expect(() => parseCubeLut('garbage 1 2 3')).toThrow(/unrecognized directive/)
  })
})

describe('writeCubeIdentity', () => {
  it('writes a deterministic identity table that round-trips', () => {
    const first = writeCubeIdentity(3)
    expect(writeCubeIdentity(3)).toBe(first)
    expect(first.startsWith('TITLE "Identity"\nLUT_3D_SIZE 3\n')).toBe(true)
    const lut = parseCubeLut(first)
    expect(lut.size).toBe(3)
    expect(lut.data).toHaveLength(81)
    const pixels = Uint8ClampedArray.from([0, 64, 128, 255, 200, 17, 99, 3])
    expect(bytes(applyCubeLut(pixels, 2, 1, lut))).toEqual(bytes(pixels))
  })

  it('writes a single-entry cube and a 6-decimal lattice', () => {
    expect(parseCubeLut(writeCubeIdentity(1)).data).toEqual(Float32Array.from([0, 0, 0]))
    expect(writeCubeIdentity(3)).toContain('0.500000 0.500000 0.500000')
  })
})

describe('applyCubeLut', () => {
  it('preserves colours through an identity LUT', () => {
    const lut = parseCubeLut(writeCubeIdentity(2))
    const pixels = Uint8ClampedArray.from([0, 10, 255, 128, 128, 77, 200, 0, 255, 255, 255, 7])
    expect(bytes(applyCubeLut(pixels, 3, 1, lut))).toEqual(bytes(pixels))
  })

  it('applies an inverting LUT and leaves alpha alone', () => {
    const pixels = Uint8ClampedArray.from([0, 64, 255, 33, 200, 0, 17, 128])
    const out = applyCubeLut(pixels, 2, 1, INVERT_CUBE)
    expect(bytes(out)).toEqual([255, 191, 0, 33, 55, 255, 238, 128])
  })

  it('collapses to a monochrome LUT using the channel average', () => {
    const out = applyCubeLut(Uint8ClampedArray.from([0, 255, 0, 40]), 1, 1, AVERAGE_CUBE)
    expect(bytes(out)).toEqual([85, 85, 85, 40])
  })

  it('interpolates trilinearly between lattice points', () => {
    // The cube holds the mean of its axes, so a mid-edge sample must land on the
    // average the lattice cannot represent directly.
    const out = applyCubeLut(Uint8ClampedArray.from([255, 255, 0, 255]), 1, 1, AVERAGE_CUBE)
    expect(bytes(out)).toEqual([170, 170, 170, 255])

    const nearCorner = applyCubeLut(Uint8ClampedArray.from([128, 255, 0, 255]), 1, 1, AVERAGE_CUBE)
    expect(bytes(nearCorner)).toEqual([128, 128, 128, 255])
  })

  it('maps the LUT domain onto the 0..1 input range', () => {
    const lut = cubeFromFunction(2, red => [red, red, red], { min: [0, 0, 0], max: [0.5, 0.5, 0.5] })
    const out = applyCubeLut(Uint8ClampedArray.from([0, 0, 0, 255, 64, 64, 64, 255, 128, 128, 128, 255, 255, 255, 255, 255]), 4, 1, lut)
    // 64 ≈ 0.251 is halfway through the domain; 128 (0.502) clamps at the top.
    expect(bytes(out)).toEqual([0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255, 255, 255, 255, 255])
  })

  it('clamps samples below DOMAIN_MIN and above DOMAIN_MAX', () => {
    const lut = cubeFromFunction(2, red => [red, 1 - red, red], { min: [0.25, 0.25, 0.25], max: [0.75, 0.75, 0.75] })
    const out = applyCubeLut(Uint8ClampedArray.from([0, 0, 0, 255, 255, 255, 255, 128]), 2, 1, lut)
    expect(bytes(out)).toEqual([0, 255, 0, 255, 255, 0, 255, 128])
  })

  it('blends the LUT with the source by strength', () => {
    const pixels = Uint8ClampedArray.from([0, 64, 255, 90, 200, 0, 17, 90])
    expect(bytes(applyCubeLut(pixels, 2, 1, INVERT_CUBE, 0))).toEqual(bytes(pixels))
    const full = applyCubeLut(pixels, 2, 1, INVERT_CUBE, 1)
    const half = applyCubeLut(pixels, 2, 1, INVERT_CUBE, 0.5)
    expect(bytes(full)).toEqual([255, 191, 0, 90, 55, 255, 238, 90])
    expect(bytes(half)).toEqual([128, 128, 128, 90, 128, 128, 128, 90])
    // Out-of-range strengths clamp; NaN behaves as a full LUT.
    expect(bytes(applyCubeLut(pixels, 2, 1, INVERT_CUBE, 4))).toEqual(bytes(full))
    expect(bytes(applyCubeLut(pixels, 2, 1, INVERT_CUBE, -1))).toEqual(bytes(pixels))
    expect(bytes(applyCubeLut(pixels, 2, 1, INVERT_CUBE, Number.NaN))).toEqual(bytes(full))
  })

  it('never mutates the source buffer', () => {
    const pixels = Uint8ClampedArray.from([1, 2, 3, 4, 5, 6, 7, 8])
    const out = applyCubeLut(pixels, 2, 1, INVERT_CUBE)
    expect(bytes(pixels)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(out).not.toBe(pixels)
    expect(out).toHaveLength(pixels.length)
  })

  it('keeps trailing bytes of an incomplete pixel', () => {
    const pixels = Uint8ClampedArray.from([0, 0, 0, 255, 9, 8])
    const out = applyCubeLut(pixels, 2, 1, INVERT_CUBE)
    expect(bytes(out)).toEqual([255, 255, 255, 255, 9, 8])
  })

  it('returns an unchanged copy for a malformed cube or empty dimensions', () => {
    const pixels = Uint8ClampedArray.from([1, 2, 3, 4])
    const broken: CubeLut = { size: 2, domainMin: [0, 0, 0], domainMax: [1, 1, 1], data: Float32Array.from([0, 0, 0]) }
    for (const [width, height] of [[1, 1], [0, 1], [-1, 1], [1, 0.5]] as [number, number][]) {
      const out = applyCubeLut(pixels, width, height, broken)
      expect(bytes(out)).toEqual([1, 2, 3, 4])
      expect(out).not.toBe(pixels)
    }
    expect(bytes(applyCubeLut(new Uint8ClampedArray(0), 1, 1, INVERT_CUBE))).toEqual([])
  })
})
