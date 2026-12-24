import { describe, expect, it } from 'vitest'
import {
  CHART_THEMES,
  chartTypes,
  JOURNAL_PRESETS,
  renderAcademicFigure,
} from '../../src/daily/office/academic-figure.ts'

const base = { categories: ['A', 'B', 'C'], series: [{ name: '组一', values: [1, 4, 2] }] }

describe('academic figures', () => {
  it('renders each chart type as svg with axes and data marks', () => {
    expect(chartTypes().map(item => item.id)).toEqual(['bar', 'line', 'scatter', 'box', 'heatmap', 'km', 'roc', 'forest'])
    const bar = renderAcademicFigure({ ...base, type: 'bar', title: '图 1', xlabel: '分组', ylabel: '数值' })
    expect(bar.svg).toContain('<svg')
    expect(bar.svg).toContain('<rect')
    expect(bar.svg).toContain('图 1')
    expect(bar.svg).toContain('分组')
    expect(bar.svg).toContain('数值')
    const line = renderAcademicFigure({ ...base, type: 'line' })
    expect(line.svg).toContain('<polyline')
    const scatter = renderAcademicFigure({ ...base, type: 'scatter' })
    expect(scatter.svg).toContain('<circle')
  })

  it('uses journal presets for width, font size and dpi', () => {
    const nature = renderAcademicFigure({ ...base, type: 'bar', journal: 'nature', column: 'double' })
    expect(nature.spec).toEqual({ journal: 'nature', column: 'double', widthMm: JOURNAL_PRESETS.nature.double, fontSize: 7, dpi: 300 })
    expect(nature.width).toBe(Math.round(JOURNAL_PRESETS.nature.double * 3.78))
    const ieee = renderAcademicFigure({ ...base, type: 'bar', journal: 'ieee' })
    expect(ieee.spec.widthMm).toBe(JOURNAL_PRESETS.ieee.single)
  })

  it('draws heatmaps, KM curves and ROC curves', () => {
    const heatmap = renderAcademicFigure({ type: 'heatmap', categories: ['x', 'y'], series: [], matrix: [[1, 2], [3, 4]], journal: 'generic' })
    expect(heatmap.svg.match(/<rect/g)?.length).toBeGreaterThan(4)
    const km = renderAcademicFigure({
      type: 'km', categories: [], series: [],
      survival: [{ name: '治疗组', points: [[0, 1], [2, 0.8], [5, 0.6]] }, { name: '对照组', points: [[0, 1], [3, 0.7]] }],
    })
    expect(km.svg).toContain('治疗组')
    expect(km.svg.match(/<polyline/g)).toHaveLength(2)
    const roc = renderAcademicFigure({
      type: 'roc', categories: [], series: [],
      roc: [{ name: '模型', points: [[0, 0], [0.2, 0.6], [1, 1]], auc: 0.812 }],
    })
    expect(roc.svg).toContain('AUC=0.812')
  })

  it('renders error bars, box plots and forest plots', () => {
    const bar = renderAcademicFigure({ ...base, type: 'bar', series: [{ name: '组一', values: [1, 4, 2], errors: [0.2, 0.3, 0.1] }] })
    expect(bar.svg.match(/<line/g)?.length).toBeGreaterThan(6)
    const box = renderAcademicFigure({ categories: [], series: [{ name: '样本', values: [1, 2, 3, 4, 10] }], type: 'box' })
    expect(box.svg).toContain('样本')
    const forest = renderAcademicFigure({
      type: 'forest', categories: ['年龄', '性别'],
      series: [{ name: 'HR', values: [1.4, 0.8], errors: [0.3, 0.2] }],
    })
    expect(forest.svg).toContain('HR · 年龄')
    expect(forest.svg).toContain('HR · 性别')
  })

  it('warns about missing data and CJK fonts instead of failing', () => {
    const empty = renderAcademicFigure({ type: 'bar', categories: [], series: [] })
    expect(empty.warnings).toContain('没有数据：至少提供一组 series、matrix、survival 或 roc')
    const heatmap = renderAcademicFigure({ type: 'heatmap', categories: [], series: [] })
    expect(heatmap.warnings.join()).toContain('matrix')
    const cjk = renderAcademicFigure({ ...base, type: 'bar', cjk: true })
    expect(cjk.warnings.join()).toContain('中文字体')
    expect(cjk.svg).toContain('Microsoft YaHei')
  })

  it('skips non-finite heatmap cells instead of emitting NaN colours', () => {
    const heatmap = renderAcademicFigure({
      type: 'heatmap', categories: ['x', 'y'], series: [],
      matrix: [[1, Number.NaN], [Number.POSITIVE_INFINITY, 4]],
    })
    expect(heatmap.svg).not.toContain('NaN')
    expect(heatmap.svg).not.toContain('Infinity')
  })

  it('renders long KM series without spreading the point array', () => {
    const points = Array.from({ length: 150_000 }, (_, index): [number, number] => [index, 1])
    const km = renderAcademicFigure({ type: 'km', categories: [], series: [], survival: [{ name: '长序列', points }] })
    expect(km.svg.match(/<polyline/g)).toHaveLength(1)
  })

  it('exposes colour themes including a colourblind-safe default', () => {
    expect(CHART_THEMES['okabe-ito'][0]).toBe('#0072B2')
    const warm = renderAcademicFigure({ ...base, type: 'bar', theme: 'warm' })
    expect(warm.svg).toContain('#B85042')
  })
})
