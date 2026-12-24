import { describe, expect, it } from 'vitest'
import {
  checkCentroid, checkCover, checkLineWidth, checkSafeArea, contentWidthOf, estimateLineWidth,
  fontSetCheck, ICON_RECIPE, orphanTail, safeAreaOf,
} from '../src/pipeline/layout-rules.ts'

describe('安全区', () => {
  it('竖屏与横屏使用硬性四边规范', () => {
    expect(safeAreaOf('vertical')).toEqual({ width: 1080, height: 1920, left: 160, right: 920, top: 180, bottom: 1560 })
    expect(safeAreaOf('landscape')).toEqual({ width: 1920, height: 1080, left: 160, right: 1760, top: 120, bottom: 960 })
  })

  it('逐边报告越界', () => {
    expect(checkSafeArea({ x0: 120, x1: 940, y0: 160, y1: 1580 }, safeAreaOf('vertical'))).toHaveLength(4)
    expect(checkSafeArea({ x0: 160, x1: 920, y0: 180, y1: 1560 }, safeAreaOf('vertical'))).toEqual([])
  })
})

describe('信息区重心', () => {
  it('收工带内判定 ok，均等留白为 pass', () => {
    expect(checkCentroid({ contentTop: 480, contentBottom: 1420 }).verdict).toBe('ok')
    expect(checkCentroid({ contentTop: 460, contentBottom: 1380 }).verdict).toBe('pass')
  })

  it('偏沉与严重偏离分开报告', () => {
    expect(checkCentroid({ contentTop: 700, contentBottom: 1300 }).verdict).toBe('heavy')
    expect(checkCentroid({ contentTop: 700, contentBottom: 1300 }).advice).toContain('整体上移')
    expect(checkCentroid({ contentTop: 700, contentBottom: 1700 }).verdict).toBe('off')
  })

  it('全屏居中帧豁免，横屏按 540 定标', () => {
    expect(checkCentroid({ contentTop: 300, contentBottom: 1000, exempt: true }).verdict).toBe('exempt')
    expect(checkCentroid({ contentTop: 180, contentBottom: 880, orientation: 'landscape' }).verdict).toBe('ok')
  })
})

describe('封面信息预算', () => {
  it('只允许一个钩子、一个数字背书与可选辅助行', () => {
    expect(checkCover({ hook: '装修报价单', numbers: [30] }).ok).toBe(true)
    expect(checkCover({ hook: '装修报价单', numbers: [30, 30] }).issues.join('')).toContain('出现了两次')
    expect(checkCover({ hook: '装修报价单', numbers: [30, 50] }).issues.join('')).toContain('只留一个')
    expect(checkCover({ hook: '装修报价单', groups: 3 }).issues.join('')).toContain('信息组过多')
    expect(checkCover({ hook: '' }).ok).toBe(false)
  })
})

describe('行宽与孤字', () => {
  it('按文字种类估算宽度', () => {
    expect(estimateLineWidth('装修报价', 100)).toBe(400)
    expect(estimateLineWidth('ABCDEF', 100)).toBeLessThan(400)
    expect(estimateLineWidth('a b', 100)).toBe(130)
    expect(estimateLineWidth('ABC', 100, 10)).toBe(216)
  })

  it('内容区宽度与超宽提示', () => {
    expect(contentWidthOf('landscape')).toBe(1600)
    expect(checkLineWidth('装修报价', 100).ok).toBe(true)
    expect(checkLineWidth('装'.repeat(9), 100).ok).toBe(false)
    expect(checkLineWidth('装'.repeat(9), 100).advice).toContain('超过内容区')
  })

  it('次行只剩 1-2 字判孤字', () => {
    expect(orphanTail(['完整的第一行', '两'])).toContain('次行只剩 1 字')
    expect(orphanTail(['完整的第一行', '第二行完整'])).toBeNull()
    expect(orphanTail(['单行'])).toBeNull()
  })
})

describe('字号集合与图标', () => {
  it('最多 6 种字号', () => {
    expect(fontSetCheck([72, 48, 72, 24]).unique).toEqual([72, 48, 24])
    expect(fontSetCheck([72, 64, 56, 48, 40, 32]).ok).toBe(true)
    expect(fontSetCheck([72, 64, 56, 48, 40, 32, 24]).ok).toBe(false)
  })

  it('图标配方要求 stroke 风格', () => {
    expect(ICON_RECIPE.strokeWidthRange).toEqual([2.6, 3.5])
    expect(ICON_RECIPE.rule).toContain('禁止')
  })
})
