import { describe, expect, it } from 'vitest'
import { markdownToOutline, outlineToSlideInputs, pptToMarkdown } from '../../src/daily/office/ppt-outline.ts'
import type { PptDeck } from '../../src/daily/ppt-service.ts'

function text (id: string, value: string): PptDeck['slides'][number]['elements'][number] {
  return {
    id, type: 'text', x: 0, y: 0, w: 100, h: 40, rotation: 0, z: 1, text: value,
    style: { fontSize: 18, bold: false, italic: false, underline: false, align: 'left', color: '#000000' },
  }
}

const deck: PptDeck = {
  id: 1, title: '季度汇报', styleId: 'clean', audience: '', width: 960, height: 540,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
  slides: [{
    id: 's1', kind: 'cover', background: '#FFFFFF', speakerNotes: '开场提示',
    elements: [text('t1', '季度汇报'), text('t2', '第一行\n第二行')],
  }, {
    id: 's2', kind: 'content', background: '#FFFFFF', speakerNotes: '',
    elements: [
      text('t3', '销售情况'),
      { id: 'tb', type: 'table', x: 0, y: 0, w: 100, h: 40, rotation: 0, z: 1, rows: [['区域', '金额'], ['华东', '120']] },
      {
        id: 'ch', type: 'chart', x: 0, y: 0, w: 100, h: 40, rotation: 0, z: 1, chartType: 'column', title: '趋势',
        categories: ['Q1', 'Q2'], series: [{ name: '收入', values: [1, 2] }],
      },
    ],
  }],
}

describe('ppt outline', () => {
  it('converts a deck to markdown with titles, tables, charts and notes', () => {
    const markdown = pptToMarkdown(deck)
    expect(markdown).toContain('# 季度汇报')
    expect(markdown).toContain('## 第 1 页：季度汇报')
    expect(markdown).toContain('> 备注：开场提示')
    expect(markdown).toContain('| 区域 | 金额 |')
    expect(markdown).toContain('- Q1：收入: 1')
  })

  it('parses markdown back to an outline', () => {
    const outline = markdownToOutline([
      '# 标题', '## 第 1 页：概览', '- 要点一', '1. 要点二', '| 列 | 值 |', '| --- | --- |', '| a | 1 |', '> 备注：备注一',
      '## 第 2 页：详情', '正文行',
    ].join('\n'))
    expect(outline).toHaveLength(2)
    expect(outline[0]).toMatchObject({ title: '概览', bullets: ['要点一', '要点二'], notes: '备注一' })
    expect(outline[0]?.table).toEqual([['列', '值'], ['a', '1']])
    expect(outline[1]).toMatchObject({ title: '详情', bullets: ['正文行'] })
  })

  it('round-trips deck titles and bullets through markdown', () => {
    const outline = markdownToOutline(pptToMarkdown(deck))
    expect(outline.map(slide => slide.title)).toEqual(['季度汇报', '销售情况'])
    expect(outline[1]?.table).toEqual([['区域', '金额'], ['华东', '120']])
  })

  it('degrades malformed tables to bullets', () => {
    const outline = markdownToOutline('## 页\n| a | b |\n| 不是分隔行 |\n| c | d |')
    expect(outline[0]?.table).toBeUndefined()
    expect(outline[0]?.bullets).toHaveLength(3)
  })

  it('handles empty input and bounded outputs', () => {
    expect(pptToMarkdown({ ...deck, slides: [] })).toBe('# 季度汇报\n')
    expect(markdownToOutline('')).toEqual([])
    const input = outlineToSlideInputs([{ title: 'x'.repeat(200), bullets: ['y'.repeat(30_000)], notes: 'n', table: [['a']] }])
    expect(input[0]?.title.length).toBeLessThanOrEqual(121)
    expect(input[0]?.text.length).toBeLessThanOrEqual(20_001)
    expect(input[0]?.table).toEqual([['a']])
  })
})
