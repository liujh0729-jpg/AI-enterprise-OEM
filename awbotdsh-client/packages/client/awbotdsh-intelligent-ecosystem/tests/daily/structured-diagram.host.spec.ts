import { describe, expect, it } from 'vitest'
import { compileStructured } from '../../src/daily/flowchart/structured.ts'
import { newFlowDoc } from '../../src/daily/flowchart/validate.ts'

describe('structured architecture diagrams', () => {
  it('lays a swimlane out as one lane container per role with linked items', () => {
    const base = newFlowDoc('test')
    const result = compileStructured({
      kind: 'swimlane', title: '审批',
      lanes: [
        { name: '申请人', items: [{ id: 'submit', label: '提交' }] },
        { name: '审批人', items: [{ id: 'review', label: '审核' }] },
      ],
      links: [{ from: 'submit', to: 'review', label: '流转' }],
    }, base)
    expect(result.title).toBe('审批')
    // 两个泳道容器 + 两个节点。
    expect(result.nodes.filter(node => node.shape === 'lane')).toHaveLength(2)
    expect(result.nodes.filter(node => node.shape === 'process')).toHaveLength(2)
    expect(result.edges).toHaveLength(1)
    expect(result.edges[0]).toMatchObject({ from: 'submit', to: 'review', label: '流转' })
    expect(result.width).toBeGreaterThan(0)
    expect(result.height).toBeGreaterThan(0)
  })

  it('stacks layers vertically and keeps every item', () => {
    const result = compileStructured({
      kind: 'layered', title: '架构',
      layers: [
        { name: '接入层', items: [{ label: 'Web' }, { label: 'API' }] },
        { name: '数据层', items: [{ label: 'DB' }] },
      ],
    }, newFlowDoc('test'))
    const lanes = result.nodes.filter(node => node.shape === 'lane')
    expect(lanes).toHaveLength(2)
    // 第二层在第一层下方。
    expect((lanes[1]?.y ?? 0)).toBeGreaterThan(lanes[0]?.y ?? 0)
    expect(result.nodes.some(node => node.text === 'DB')).toBe(true)
  })

  it('aligns matrix cells under their column headers', () => {
    const result = compileStructured({
      kind: 'matrix', title: '能力',
      columns: ['桌面', '移动'],
      rows: [{ name: '编辑', cells: ['完整', '查看'] }, { name: '协作', cells: ['是', '否'] }],
    }, newFlowDoc('test'))
    const headers = result.nodes.filter(node => node.id.startsWith('head-'))
    const firstCell = result.nodes.find(node => node.id === 'cell-0-0')
    const secondCell = result.nodes.find(node => node.id === 'cell-0-1')
    expect(headers).toHaveLength(2)
    expect(firstCell?.x).toBe(headers[0]?.x)
    expect(secondCell?.x).toBe(headers[1]?.x)
  })

  it('keeps ids stable across recompiles when the input carries ids', () => {
    const input = { kind: 'swimlane' as const, title: 't', lanes: [{ name: 'L', items: [{ id: 'keep-me', label: '节点' }] }] }
    const first = compileStructured(input, newFlowDoc('t'))
    const second = compileStructured(input, newFlowDoc('t'))
    const ids = (nodes: Array<{ id: string }>): string[] => nodes.map(node => node.id).sort()
    expect(ids(first.nodes)).toContain('keep-me')
    expect(ids(first.nodes)).toEqual(ids(second.nodes))
  })

  it('dedupes generated node ids when labels repeat across lanes', () => {
    const result = compileStructured({
      kind: 'swimlane', title: 't',
      lanes: [
        { name: '甲', items: [{ label: '提交' }, { label: '审核' }] },
        { name: '乙', items: [{ label: '提交' }, { label: '审核' }] },
      ],
    }, newFlowDoc('t'))
    const processIds = result.nodes.filter(node => node.shape === 'process').map(node => node.id)
    expect(processIds).toHaveLength(4)
    expect(new Set(processIds).size).toBe(processIds.length)
  })
})
