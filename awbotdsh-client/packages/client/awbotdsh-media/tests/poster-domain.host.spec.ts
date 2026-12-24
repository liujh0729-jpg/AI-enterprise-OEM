import { describe, expect, it } from 'vitest'
import { composePhilosophy, DEFAULT_POSTER_PARAMS, normalizePosterParams, posterGrid } from '../src/pipeline/poster-philosophy.js'
import { escapeXml, posterHtml, renderPosterSvg, wrapTitle } from '../src/pipeline/poster-svg.js'

describe('海报哲学', () => {
  it('参数收敛到可渲染范围', () => {
    const extreme = normalizePosterParams({ width: 10, height: 99999, titleScale: 9, margin: -1, offset: 99 })
    expect(extreme.width).toBe(320)
    expect(extreme.height).toBe(4096)
    expect(extreme.titleScale).toBe(0.3)
    expect(extreme.margin).toBe(0.05)
    expect(extreme.offset).toBe(2)
  })

  it('非数字输入回落到最小值而不是 NaN', () => {
    const params = normalizePosterParams({ titleScale: Number.NaN })
    expect(Number.isFinite(params.titleScale)).toBe(true)
    expect(params.titleScale).toBe(0.04)
  })

  it('默认参数是 3:4 竖版', () => {
    expect(DEFAULT_POSTER_PARAMS.width / DEFAULT_POSTER_PARAMS.height).toBeCloseTo(0.75)
  })

  it('网格按画布推导：标题 10 : 副标题 3 : meta 1', () => {
    const grid = posterGrid(normalizePosterParams({ width: 600, height: 800, titleScale: 0.1, margin: 0.2 }))
    expect(grid.titleSize).toBe(80)
    expect(grid.subtitleSize).toBe(24)
    expect(grid.metaSize).toBe(9) // max(9, 8)
    expect(grid.margin).toBe(120)
    expect(grid.columnWidth).toBe(360)
  })

  it('哲学五段都有内容且引用主题', () => {
    const philosophy = composePhilosophy('沉默')
    expect(philosophy.concept).toContain('沉默')
    for (const section of [philosophy.visualLogic, philosophy.systemBehavior, philosophy.parametric, philosophy.emergence]) {
      expect(section.length).toBeGreaterThan(10)
    }
  })
})

describe('海报 SVG', () => {
  const philosophy = composePhilosophy('边界', { paper: 'light', width: 600, height: 800 })

  it('输出自包含 SVG，不含外网资源引用', () => {
    const svg = renderPosterSvg(philosophy, { title: '边界', subtitle: 'BOUNDARY', meta: 'AIPDD' })
    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg).toContain('viewBox="0 0 600 800"')
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/u)
    expect(svg).not.toContain('@import')
  })

  it('标题与 meta 会被 XML 转义', () => {
    const svg = renderPosterSvg(philosophy, { title: '<script>&"', meta: 'a&b' })
    expect(svg).not.toContain('<script>')
    expect(svg).toContain('&lt;script&gt;')
  })

  it('不显示 meta 时没有规则线', () => {
    const withMeta = renderPosterSvg(philosophy, { title: 'T', meta: 'M' })
    const without = renderPosterSvg(composePhilosophy('T', { showMeta: false }), { title: 'T' })
    expect(withMeta).toContain('<line')
    expect(without).not.toContain('<line')
  })

  it('长标题按宽度折行', () => {
    expect(wrapTitle('一二三四五六', 3)).toEqual(['一二三', '四五六'])
    expect(wrapTitle('', 5)).toEqual([''])
  })

  it('极端窄画布大字号下标题每行不缩到 1 字且不出画布上沿', () => {
    const extreme = composePhilosophy('标题', { width: 320, height: 320, titleScale: 0.3, margin: 0.3, offset: 2, showMeta: false })
    const svg = renderPosterSvg(extreme, { title: '字'.repeat(60) })
    // 60 字按每行下限 4 字折成 15 行，而不是每行 1 字撑成 60 行。
    expect((svg.match(/<text /gu) ?? []).length).toBe(15)
    const ys = [...svg.matchAll(/<text[^>]*\by="([-\d.]+)"/gu)].map(match => Number(match[1]))
    expect(ys.length).toBe(15)
    expect(ys.every(y => y >= 0)).toBe(true)
  })

  it('转义与 HTML 包装', () => {
    expect(escapeXml('a<b')).toBe('a&lt;b')
    const html = posterHtml('<svg width="10" height="20"></svg>', 10, 20)
    expect(html).toContain('<!doctype html>')
    expect(html).toContain('<svg width="10" height="20">')
  })
})
