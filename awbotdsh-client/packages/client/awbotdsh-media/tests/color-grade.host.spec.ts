import { describe, expect, it } from 'vitest'
import {
  adjustHsl, applyCurve, applyWheels, evaluateCurve, gradePipeline, hslToRgb, normalizeCurve,
  parseCube, rgbToHsl, sampleLut, type CubeLut,
} from '../src/studio/color/grade.ts'

/** 恒等 LUT：每个格点等于其坐标。 */
function identityLut(size = 3): CubeLut {
  const data: number[] = []
  for (let b = 0; b < size; b += 1) {
    for (let g = 0; g < size; g += 1) {
      for (let r = 0; r < size; r += 1) data.push(r / (size - 1), g / (size - 1), b / (size - 1))
    }
  }
  return { title: 'identity', size, data: Float32Array.from(data) }
}

function cubeText(lut: CubeLut): string {
  const lines = ['TITLE "identity"', `LUT_3D_SIZE ${lut.size}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1']
  for (let index = 0; index < lut.data.length; index += 3) {
    lines.push(`${(lut.data[index] ?? 0).toFixed(6)} ${(lut.data[index + 1] ?? 0).toFixed(6)} ${(lut.data[index + 2] ?? 0).toFixed(6)}`)
  }
  return lines.join('\n')
}

describe('LUT', () => {
  it('parses a .cube file and samples it with trilinear interpolation', () => {
    const lut = parseCube(cubeText(identityLut(3)))
    expect(lut.size).toBe(3)
    expect(lut.title).toBe('identity')
    expect(sampleLut(lut, [0.5, 0.25, 1])).toEqual([expect.closeTo(0.5, 5), expect.closeTo(0.25, 5), 1])
    // 越界输入被钳制。
    expect(sampleLut(lut, [2, -1, 0.5])).toEqual([1, 0, expect.closeTo(0.5, 5)])
  })

  it('applies an inversion LUT', () => {
    const lut = identityLut(2)
    const inverted: CubeLut = { ...lut, data: Float32Array.from(lut.data, value => 1 - value) }
    expect(sampleLut(inverted, [0.2, 0.6, 0.9])).toEqual([expect.closeTo(0.8, 5), expect.closeTo(0.4, 5), expect.closeTo(0.1, 5)])
  })

  it('rejects 1D and malformed LUTs', () => {
    expect(() => parseCube('LUT_1D_SIZE 2\n0 0 0\n1 1 1')).toThrow(/1D/)
    expect(() => parseCube('LUT_3D_SIZE 2\n0 0 0')).toThrow(/条数/)
  })
})

describe('curves', () => {
  it('forces endpoints and dedupes x', () => {
    expect(normalizeCurve([{ x: 0.5, y: 0.7 }, { x: 0.5, y: 0.9 }, { x: 2, y: 2 }])).toEqual([
      { x: 0, y: 0 },
      { x: 0.5, y: 0.9 },
      { x: 1, y: 1 },
    ])
  })

  it('is monotone and bounded for a monotone control set', () => {
    const points = [{ x: 0, y: 0 }, { x: 0.3, y: 0.1 }, { x: 0.6, y: 0.6 }, { x: 1, y: 1 }]
    let previous = 0
    for (let step = 0; step <= 20; step += 1) {
      const value = evaluateCurve(points, step / 20)
      expect(value).toBeGreaterThanOrEqual(previous - 1e-9)
      expect(value).toBeLessThanOrEqual(1)
      previous = value
    }
    expect(applyCurve([0.5, 0.5, 0.5], points)).toHaveLength(3)
  })
})

describe('HSL and wheels', () => {
  it('round-trips RGB through HSL', () => {
    for (const color of [[0.2, 0.6, 0.9], [1, 0, 0], [0.5, 0.5, 0.5]] as const) {
      const back = hslToRgb(rgbToHsl(color))
      back.forEach((value, index) => { expect(value).toBeCloseTo(color[index] ?? 0, 5) })
    }
  })

  it('adjusts hue, saturation and lightness within bounds', () => {
    const shifted = adjustHsl([1, 0, 0], 1 / 3, 1, 0)
    expect(shifted[1]).toBeGreaterThan(0.9) // 红 → 绿
    const gray = adjustHsl([0.5, 0.5, 0.5], 0, 0, 0.5)
    expect(gray[0]).toBeCloseTo(1)
  })

  it('applies lift, gamma and gain', () => {
    const neutral = applyWheels([0.4, 0.4, 0.4], { lift: { offset: 0 }, gamma: { offset: 0 }, gain: { offset: 0 } })
    expect(neutral[0]).toBeCloseTo(0.4)
    const brighter = applyWheels([0.4, 0.4, 0.4], { lift: { offset: 0 }, gamma: { offset: 0 }, gain: { offset: 0.5 } })
    expect(brighter[0]).toBeGreaterThan(0.4)
  })

  it('chains the grade pipeline', () => {
    const result = gradePipeline([0.3, 0.5, 0.7], {
      lut: identityLut(2),
      curve: [{ x: 0, y: 0 }, { x: 1, y: 1 }],
      hsl: { hueShift: 0, saturationScale: 1, lightnessDelta: 0 },
      wheels: { lift: { offset: 0 }, gamma: { offset: 0 }, gain: { offset: 0 } },
    })
    expect(result[0]).toBeCloseTo(0.3, 4)
    expect(result[2]).toBeCloseTo(0.7, 4)
  })
})
