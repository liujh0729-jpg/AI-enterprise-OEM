import { describe, expect, it } from 'vitest'
import { knowledgeExcerpt } from '../../src/knowledge/kb-lookup.ts'

const rows = [
  { title: '合同报价', body: '标准版 12 万，含一年运维。', archived: false },
  { title: '物流', body: '华东仓次日达。' },
  { title: '归档说明', body: '报价已作废', archived: true },
  { title: undefined, body: undefined },
]

describe('knowledgeExcerpt', () => {
  it('joins the hits with their titles and bounded bodies', () => {
    const excerpt = knowledgeExcerpt(rows, '报价 多少')
    expect(excerpt).toContain('合同报价\n标准版 12 万，含一年运维。')
    expect(excerpt).not.toContain('已作废')
  })

  it('returns nothing for an empty query', () => {
    expect(knowledgeExcerpt(rows, '   ')).toBe('')
    expect(knowledgeExcerpt(rows, '不存在的词')).toBe('')
  })

  it('stops at the limit and always takes at least one row', () => {
    const many = [{ title: 'a', body: 'x' }, { title: 'b', body: 'x' }, { title: 'c', body: 'x' }]
    expect(knowledgeExcerpt(many, 'x', 2).split('\n\n')).toHaveLength(2)
    expect(knowledgeExcerpt(many, 'x', 0)).toBe('a\nx')
  })

  it('handles an entry with neither title nor body', () => {
    expect(knowledgeExcerpt([{ title: undefined, body: undefined }], 'anything')).toBe('')
    expect(knowledgeExcerpt([{ title: undefined, body: '只有正文' }], '只有')).toBe('\n只有正文')
    expect(knowledgeExcerpt([{ title: '只有标题', body: undefined }], '标题')).toBe('只有标题\n')
  })
})
