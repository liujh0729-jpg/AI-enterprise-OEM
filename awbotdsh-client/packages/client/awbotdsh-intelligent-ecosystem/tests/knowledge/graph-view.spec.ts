import { describe, expect, it } from 'vitest'
import { graphLegend, newGraphState } from '../../src/knowledge/panel/graph/view.ts'
import { graphColors } from '../../src/knowledge/panel/graph/canvas.ts'

/**
 * 默认筛选必须覆盖所有可绘制类型：遗漏的类型会恒为非激活（alpha 0.15、永不显示标签），
 * 且图例里没有可切换项。graphColors 是节点类型的唯一登记处。
 */
describe('知识图谱默认筛选与图例', () => {
  it('默认 kinds 包含 tool 并覆盖 graphColors 的全部键', () => {
    const kinds = newGraphState().kinds
    expect(kinds.has('tool')).toBe(true)
    expect([...kinds].sort()).toEqual(Object.keys(graphColors).sort())
  })

  it('图例为每个类型（含 tool）提供可切换项', () => {
    const html = graphLegend(newGraphState().kinds, () => 0)
    for (const kind of Object.keys(graphColors)) expect(html).toContain(`data-graph-kind="${kind}"`)
    expect(html).toContain('工具')
    expect(html).not.toContain('aria-pressed="false"')
  })
})
