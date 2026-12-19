import { describe, expect, it } from 'vitest'
import { applyAffine, canvas, composeAffine, contain, coverCrop, safeArea, zoomAround } from '../src/pipeline/spatial.ts'

const vertical = canvas(1080, 1920)

describe('画布', () => {
  it('拒绝非正尺寸', () => {
    expect(() => canvas(0, 100)).toThrow(/正数/u)
    expect(() => canvas(Number.NaN, 100)).toThrow(/正数/u)
  })
})

describe('装填与裁切', () => {
  it('contain 居中留黑边', () => {
    const rect = contain(canvas(1920, 1080), vertical)
    expect(rect).toEqual({ x: 0, y: (1920 - 607.5) / 2, width: 1080, height: 607.5 })
  })

  it('cover 返回居中的源可见区域', () => {
    const rect = coverCrop(canvas(1920, 1080), vertical)
    expect(rect.height).toBe(1080)
    expect(rect.width).toBeCloseTo(607.5, 3)
    expect(rect.x).toBeCloseTo((1920 - 607.5) / 2, 3)
    expect(rect.y).toBe(0)
  })
})

describe('仿射变换', () => {
  it('以焦点为中心缩放时焦点不动', () => {
    const affine = zoomAround({ x: 540, y: 960 }, 2)
    expect(applyAffine(affine, { x: 540, y: 960 })).toEqual({ x: 540, y: 960 })
  })

  it('平移叠加在缩放之后', () => {
    const affine = zoomAround({ x: 0, y: 0 }, 2, { dx: 10, dy: -5 })
    expect(applyAffine(affine, { x: 1, y: 1 })).toEqual({ x: 12, y: -3 })
  })

  it('合成等价于依次应用', () => {
    const a = zoomAround({ x: 100, y: 100 }, 1.5)
    const b = { scale: 2, dx: 5, dy: 0 }
    const point = { x: 30, y: 40 }
    const composed = applyAffine(composeAffine(b, a), point)
    const stepwise = applyAffine(b, applyAffine(a, point))
    expect(composed.x).toBeCloseTo(stepwise.x, 6)
    expect(composed.y).toBeCloseTo(stepwise.y, 6)
  })
})

describe('字幕安全区', () => {
  it('默认上下留出 UI 遮挡区', () => {
    const area = safeArea(vertical)
    expect(area.top).toBe(154)
    expect(area.bottom).toBe(346)
    expect(area.rect).toEqual({ x: 65, y: 154, width: 950, height: 1420 })
  })

  it('比例被夹到 0-1，非数值夹成 0', () => {
    const area = safeArea(vertical, { top: 0.5, side: Number.NaN })
    expect(area.top).toBe(960)
    expect(area.side).toBe(0)
    expect(safeArea(vertical, { top: -1 }).top).toBe(0)
  })

  it('遮挡比例过大导致空区域时报错', () => {
    expect(() => safeArea(vertical, { top: 0.6, bottom: 0.6 })).toThrow(/安全区为空/u)
  })
})
