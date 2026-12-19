import { describe, expect, it } from 'vitest'
import {
  captionBackgroundBox,
  checkLegibility,
  contrastRatio,
  parseColor,
  relativeLuminance,
  SPRING_DURATION_SECONDS,
  SPRING_MAX_SCALE,
  SPRING_MIN_SCALE,
  springSamples,
  springScale,
} from '../src/pipeline/caption-style.ts'

describe('弹簧入场缩放', () => {
  it('动画结束后恒为 1', () => {
    expect(springScale(1, 0.35)).toBe(1)
    expect(springScale(0.2, 0)).toBe(1)
  })

  it('全程落在夹取范围内', () => {
    const samples = springSamples(SPRING_DURATION_SECONDS, 60)
    expect(samples.length).toBeGreaterThan(5)
    for (const { scale } of samples) {
      expect(scale).toBeGreaterThanOrEqual(SPRING_MIN_SCALE)
      expect(scale).toBeLessThanOrEqual(SPRING_MAX_SCALE)
    }
  })

  it('开头先收缩后回弹（出现过小于 1 与大于 1 的值）', () => {
    const scales = springSamples(SPRING_DURATION_SECONDS, 60).map(sample => sample.scale)
    expect(scales.some(scale => scale < 0.99)).toBe(true)
    expect(scales.some(scale => scale > 1.01)).toBe(true)
  })
})

describe('颜色解析', () => {
  it('支持三位、六位、八位十六进制与颜色名', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 255 })
    expect(parseColor('#FF000080')).toEqual({ r: 255, g: 0, b: 0, a: 128 })
    expect(parseColor('white')).toEqual({ r: 255, g: 255, b: 255, a: 255 })
  })

  it('支持 rgb / rgba 并夹取越界值', () => {
    expect(parseColor('rgb(300, 10, 20)')).toEqual({ r: 255, g: 10, b: 20, a: 255 })
    expect(parseColor('rgba(0,0,0,0.5)')).toEqual({ r: 0, g: 0, b: 0, a: 128 })
  })

  it('无效颜色明确报错（在生成前失败）', () => {
    expect(() => parseColor('not-a-color')).toThrow(/无效的字幕颜色/u)
    expect(() => parseColor('')).toThrow(/不能为空/u)
  })
})

describe('可读性', () => {
  it('黑白对比度约 21，灰阶亮度正确', () => {
    const black = parseColor('#000')
    const white = parseColor('#fff')
    expect(contrastRatio(black, white)).toBeCloseTo(21, 0)
    expect(relativeLuminance(white)).toBeCloseTo(1, 5)
    expect(relativeLuminance(black)).toBeCloseTo(0, 5)
  })

  it('白字黑底可读，同色不可读并给出建议', () => {
    expect(checkLegibility(parseColor('#fff'), parseColor('#000')).readable).toBe(true)
    const bad = checkLegibility(parseColor('#333'), parseColor('#222'))
    expect(bad.readable).toBe(false)
    expect(bad.advice).toContain('看不清')
  })

  it('半透明背景先与黑底混合再评估', () => {
    const result = checkLegibility(parseColor('#fff'), parseColor('#FFFFFF40'))
    expect(result.readable).toBe(true)
    expect(result.ratio).toBeLessThan(21)
  })
})

describe('字幕底板几何', () => {
  it('加内边距并限制圆角', () => {
    expect(captionBackgroundBox({ width: 200, height: 60 }, 16, 999)).toEqual({ width: 232, height: 92, radius: 46 })
    expect(captionBackgroundBox({ width: 100, height: 40 }, 10, 8)).toEqual({ width: 120, height: 60, radius: 8 })
  })
})
