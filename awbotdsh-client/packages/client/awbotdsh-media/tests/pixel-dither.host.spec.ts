import { describe, expect, it } from 'vitest'
import {
  buildPalette,
  ditherPick,
  ditherStep,
  ditherThreshold,
  hexToLinear,
  linearToOklab,
  nearestPaletteIndex,
  oklabDistanceSq,
  srgbToLinear,
} from '../src/pipeline/pixel-dither.ts'

describe('抖动阈值', () => {
  it('同一像素永远得到同一阈值（不爬行）', () => {
    for (const kind of ['bayer4', 'bayer8', 'ign'] as const) {
      expect(ditherThreshold(7, 13, kind)).toBe(ditherThreshold(7, 13, kind))
    }
  })

  it('阈值落在 (0, 1)', () => {
    for (let y = 0; y < 9; y += 1) for (let x = 0; x < 9; x += 1) {
      for (const kind of ['bayer4', 'bayer8', 'ign'] as const) {
        const v = ditherThreshold(x, y, kind)
        expect(v).toBeGreaterThan(0)
        expect(v).toBeLessThan(1)
      }
    }
  })

  it('bayer4 在 4×4 周期内取值互不相同', () => {
    const values = new Set<number>()
    for (let y = 0; y < 4; y += 1) for (let x = 0; x < 4; x += 1) values.add(ditherThreshold(x, y, 'bayer4'))
    expect(values.size).toBe(16)
  })
})

describe('两色抖动', () => {
  it('过渡带外取纯色，带内只取两色之一', () => {
    expect(ditherPick(0, 0, 0.1, 'a', 'b', { width: 0.2 })).toBe('a')
    expect(ditherPick(0, 0, 0.9, 'a', 'b', { width: 0.2 })).toBe('b')
    for (let x = 0; x < 20; x += 1) {
      const picked = ditherPick(x, 3, 0.5, 'a', 'b', { width: 0.4 })
      expect(['a', 'b']).toContain(picked)
    }
  })

  it('width 为 0 时是硬边', () => {
    expect(ditherPick(0, 0, 0.49, 0, 1, { width: 0 })).toBe(0)
    expect(ditherPick(0, 0, 0.5, 0, 1, { width: 0 })).toBe(1)
  })
})

describe('档位抖动', () => {
  it('远离中点时就是四舍五入', () => {
    expect(ditherStep(0, 0, 2.05)).toBe(2)
    expect(ditherStep(0, 0, 2.95)).toBe(3)
  })

  it('中点附近只取相邻两档', () => {
    const results = new Set<number>()
    for (let x = 0; x < 16; x += 1) for (let y = 0; y < 16; y += 1) results.add(ditherStep(x, y, 2.5))
    for (const value of results) expect([2, 3]).toContain(value)
    expect(results.size).toBe(2)
  })
})

describe('调色板', () => {
  it('sRGB 转线性：0 与 255 是端点', () => {
    expect(srgbToLinear(0)).toBe(0)
    expect(srgbToLinear(255)).toBeCloseTo(1, 5)
    expect(hexToLinear(0xffffff)).toEqual([1, 1, 1])
  })

  it('Oklab：白色 L≈1、黑色 L≈0，距离自比较为 0', () => {
    const white = linearToOklab(1, 1, 1)
    const black = linearToOklab(0, 0, 0)
    expect(white[0]).toBeCloseTo(1, 3)
    expect(black[0]).toBeCloseTo(0, 5)
    expect(oklabDistanceSq(white, white)).toBe(0)
  })

  it('最近色按感知距离选取', () => {
    const palette = buildPalette([[0x000000, 0x808080, 0xffffff]])
    expect(nearestPaletteIndex(0x101010, palette)).toBe(0)
    expect(nearestPaletteIndex(0xfafafa, palette)).toBe(2)
    expect(nearestPaletteIndex(0x7f7f7f, palette)).toBe(1)
  })

  it('空调色板返回 -1，灰阶补充与去重', () => {
    expect(nearestPaletteIndex(0x123456, [])).toBe(-1)
    const palette = buildPalette([[0x111111, 0x111111]], 3)
    expect(palette).toHaveLength(4)
    expect(new Set(palette).size).toBe(palette.length)
  })
})
