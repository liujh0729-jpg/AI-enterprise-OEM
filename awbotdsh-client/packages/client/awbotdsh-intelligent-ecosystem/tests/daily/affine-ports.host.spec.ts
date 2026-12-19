import { describe, expect, it } from 'vitest'
import { pdfOutline, pdfPageNumbers, pdfSectionText } from '../../src/daily/pdf/outline.ts'
import { mermaidBlocks, mermaidKind, mermaidToFlow, mermaidToOutline } from '../../src/daily/mermaid.ts'
import { entryMarkdown, journalDate, mergeDaily, parseEntries, streakOf } from '../../src/daily/journal.ts'
import { groupHits, searchItems, type QuickItem } from '../../src/daily/quick-search.ts'
import { clipHtml, clipSourceRef } from '../../src/knowledge/clip.ts'
import { describeRuleSet, parseRuleSet, ruleSetsOf } from '../../src/daily/collection-rules.ts'
import type { DailyField } from '../../src/daily/types.ts'

const fields: DailyField[] = [
  { id: 1, tableId: 1, name: '客户', fieldKey: 'name', fieldType: 'text', sortOrder: 0, options: {}, required: false, createdAt: '' },
  { id: 2, tableId: 1, name: '城市', fieldKey: 'city', fieldType: 'text', sortOrder: 1, options: {}, required: false, createdAt: '' },
  { id: 3, tableId: 1, name: '金额', fieldKey: 'amount', fieldType: 'number', sortOrder: 2, options: {}, required: false, createdAt: '' },
  { id: 4, tableId: 1, name: '签约', fieldKey: 'signed', fieldType: 'date', sortOrder: 3, options: {}, required: false, createdAt: '' },
]

describe('PDF 分节读取', () => {
  const pages = [
    ['第一章 总则', '本文件说明服务条款。', '第二句。'],
    ['续页正文。'],
    ['1.2 费用', '按月计费。'],
    ['附录 A', '表格数据。'],
  ]

  it('识别章节标题并统计字数', () => {
    const outline = pdfOutline(pages)
    expect(outline.map(item => item.title)).toEqual(['第一章 总则', '1.2 费用', '附录 A'])
    expect(outline[0]?.page).toBe(1)
    expect(outline[0]?.characters).toBeGreaterThan(0)
  })

  it('maxSections 截断', () => {
    expect(pdfOutline(pages, 2)).toHaveLength(2)
  })

  it('无标题时退化为每页一节', () => {
    const plain = [['一段文字。'], ['另一段。']]
    expect(pdfOutline(plain).map(item => item.title)).toEqual(['第 1 页', '第 2 页'])
  })

  it('按节取正文与越界拒绝', () => {
    const text = pdfSectionText(pages, 1)
    expect(text).toContain('第一章 总则')
    expect(text).toContain('续页正文。')
    expect(text).not.toContain('按月计费。')
    expect(() => pdfSectionText(pages, 0)).toThrow('页码超出范围')
    expect(() => pdfSectionText(pages, 9)).toThrow('页码超出范围')
  })

  it('总页数', () => {
    expect(pdfPageNumbers(pages)).toBe(4)
  })
})

describe('Mermaid 转换', () => {
  it('识别种类', () => {
    expect(mermaidKind('flowchart TD\nA --> B')).toBe('flowchart')
    expect(mermaidKind('mindmap\n  root')).toBe('mindmap')
    expect(mermaidKind('sequenceDiagram\nA->>B: hi')).toBe('sequence')
    expect(mermaidKind('pie title x')).toBe('other')
  })

  it('流程图转节点与连线', () => {
    const flow = mermaidToFlow('flowchart LR\nA[开始] -->|通过| B{判断}\nB -.-> C\nA[开始] -->|通过| B{判断}')
    expect(flow.nodes).toEqual(expect.arrayContaining([{ id: 'A', label: '开始' }, { id: 'B', label: '判断' }, { id: 'C', label: 'C' }]))
    expect(flow.edges).toEqual(expect.arrayContaining([
      { from: 'A', to: 'B', label: '通过' },
      { from: 'B', to: 'C', label: '' },
    ]))
    // 完全相同的边只保留一条。
    expect(flow.edges.filter(edge => edge.from === 'A' && edge.to === 'B')).toHaveLength(1)
  })

  it('中缀标签与节点形状不会被误认为节点', () => {
    // 一个 id 只定义一次：同一 id 后定义覆盖前定义，这里不混用。
    const flow = mermaidToFlow('flowchart TD\nA[开始] -- 说明 --> D\nE((圆)) ==> F[[子程序]]\nG[(数据库)] --> H([体育场])')
    expect(flow.nodes.map(node => node.id)).toEqual(['A', 'D', 'E', 'F', 'G', 'H'])
    expect(flow.nodes.find(node => node.id === 'F')?.label).toBe('子程序')
    expect(flow.nodes.find(node => node.id === 'G')?.label).toBe('数据库')
    expect(flow.edges).toEqual(expect.arrayContaining([{ from: 'A', to: 'D', label: '说明' }, { from: 'E', to: 'F', label: '' }]))
  })

  it('非流程图报错', () => {
    expect(() => mermaidToFlow('mindmap\n  a')).toThrow('不是流程图文本')
  })

  it('思维导图转嵌套列表', () => {
    const outline = mermaidToOutline('mindmap\n  root\n    子项一\n      孙项\n    子项二')
    expect(outline).toBe('# root\n- 子项一\n  - 孙项\n- 子项二')
    expect(() => mermaidToOutline('flowchart TD')).toThrow('不是思维导图文本')
  })

  it('只取 mermaid 围栏并记录起始行', () => {
    const md = '# 图\n\n```mermaid\nflowchart TD\nA --> B\n```\n\n```ts\nconst a = 1\n```\n'
    const blocks = mermaidBlocks(md)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.startLine).toBe(3)
    expect(blocks[0]?.source).toBe('flowchart TD\nA --> B')
  })
})

describe('按日日志', () => {
  it('按时区得到日期键', () => {
    expect(journalDate('2026-12-19T10:00:00Z', 'Asia/Shanghai')).toBe('2026-12-19')
    expect(() => journalDate('不是日期')).toThrow('日期无效')
  })

  it('同一天只留最新一条并倒序', () => {
    const entries = parseEntries([
      { date: '2026-12-18', title: '旧', updatedAt: '2026-12-18T01:00:00Z' },
      { date: '2026-12-18', title: '新', updatedAt: '2026-12-18T09:00:00Z' },
      { date: 'bad-date' },
      { date: '2026-12-19', tags: ['a', 'a', 'b'] },
    ])
    expect(entries.map(entry => entry.date)).toEqual(['2026-12-19', '2026-12-18'])
    expect(entries[1]?.title).toBe('新')
    expect(entries[0]?.title).toBe('2026-12-19 的日志')
    expect(entries[0]?.tags).toEqual(['a', 'b'])
  })

  it('按月聚合', () => {
    const months = mergeDaily([
      { date: '2026-12-01', label: '一', count: 2 },
      { date: '2026-12-19', label: '二', count: 3 },
      { date: '2026-11-30', label: '三', count: 1 },
    ])
    expect(months.map(month => month.month)).toEqual(['2026-12', '2026-11'])
    expect(months[0]?.total).toBe(5)
    expect(months[0]?.days.map(day => day.date)).toEqual(['2026-12-01', '2026-12-19'])
  })

  it('Markdown 导出', () => {
    const md = entryMarkdown({ date: '2026-12-19', title: '今天的进展', body: '完成了熔炼。', tags: ['affine'], updatedAt: '' })
    expect(md).toBe('# 今天的进展\n\n日期：2026-12-19 · 标签：affine\n\n完成了熔炼。\n')
  })

  it('连续记录天数', () => {
    expect(streakOf(['2026-12-17', '2026-12-18', '2026-12-19'], '2026-12-19')).toBe(3)
    expect(streakOf(['2026-12-17', '2026-12-18'], '2026-12-19')).toBe(0)
    expect(streakOf(['2026-12-17', '2026-12-19'], '2026-12-19')).toBe(1)
  })
})

describe('本地速查', () => {
  const items: QuickItem[] = [
    { id: 'a', kind: 'knowledge', title: '客户合同', text: '北京 甲公司', updatedAt: '2026-12-18T00:00:00Z' },
    { id: 'b', kind: 'table', title: '客户表', text: '合同金额', updatedAt: '2026-12-01T00:00:00Z', favorites: 2 },
    { id: 'c', kind: 'ppt', title: '季度', text: '客户合同要点', updatedAt: '2026-06-01T00:00:00Z' },
    { id: 'd', kind: 'file', title: '合同模板.md', updatedAt: '2026-12-19T00:00:00Z' },
  ]

  it('标题完全匹配优先于包含', () => {
    const hits = searchItems(items, '客户合同')
    expect(hits[0]?.id).toBe('a')
    expect(hits[0]?.reason).toBe('标题完全匹配')
    expect(hits.map(hit => hit.id)).toContain('c')
  })

  it('种类过滤与收藏过滤', () => {
    expect(searchItems(items, '客户', { kinds: ['table'] }).map(hit => hit.id)).toEqual(['b'])
    expect(searchItems(items, '', { favoritesOnly: true }).map(hit => hit.id)).toEqual(['b'])
  })

  it('空查询按更新时间倒序', () => {
    expect(searchItems(items, '  ').map(hit => hit.id)).toEqual(['d', 'a', 'b', 'c'])
  })

  it('多词必须全部命中', () => {
    expect(searchItems(items, '客户 北京').map(hit => hit.id)).toEqual(['a'])
  })

  it('分组保持首次出现顺序', () => {
    const groups = groupHits(searchItems(items, '客户'))
    expect(groups.map(group => group.kind)).toEqual([...new Set(groups.map(group => group.kind))])
  })
})

describe('网页剪藏', () => {
  const html = `<!doctype html><html><head><title>插件说明 - 示例站点</title><style>p{color:red}</style></head>
<body><nav>菜单</nav><article>
<h1>插件说明</h1>
<p>第一段 <a href="https://example.com/doc">文档</a> &amp; 实体 &nbsp;与 <a href="javascript:alert(1)">坏链接</a>。</p>
<script>alert(1)</script>
<ul><li>条目一</li><li>条目二</li></ul>
<pre>const a = 1</pre>
<table><tr><th>列一</th><th>列二</th></tr><tr><td>1</td><td>2</td></tr></table>
</article></body></html>`

  it('剥离脚本样式并转 Markdown', () => {
    const page = clipHtml(html, 'https://example.com/plugin')
    expect(page.title).toBe('插件说明')
    expect(page.markdown).not.toContain('alert(1)')
    expect(page.markdown).not.toContain('color:red')
    expect(page.markdown).toContain('文档 (https://example.com/doc)')
    expect(page.markdown).toContain('&')
    expect(page.markdown).toContain('- 条目一')
    expect(page.markdown).toContain('```')
    expect(page.markdown).toContain('| 列一 | 列二 |')
    expect(page.characters).toBe(page.markdown.length)
  })

  it('坏链接只留文字', () => {
    const page = clipHtml('<p><a href="javascript:alert(1)">坏链接</a></p>', 'https://example.com')
    expect(page.markdown).toBe('坏链接')
  })

  it('来源标识去跟踪参数与 hash', () => {
    expect(clipSourceRef('https://example.com/a?utm_source=x&b=2#top')).toBe('clip:https://example.com/a?b=2')
    expect(() => clipSourceRef('不是链接')).toThrow('链接格式不正确')
  })
})

describe('集合规则集', () => {
  it('解析合法规则集并归一化别名', () => {
    const set = parseRuleSet({
      id: 'r1', name: '北京大单', description: '金额大于 100',
      view: {
        filters: [{ key: 'city', op: '等于', value: '北京' }, { key: 'amount', op: '大于', value: 100 }],
        sorts: [{ key: 'amount', direction: 'desc' }],
        groupBy: 'city', aggregates: { amount: 'sum' }, ignored: true,
      },
    }, fields)
    expect(set.view.filters).toEqual([{ key: 'city', op: 'is', value: '北京' }, { key: 'amount', op: 'gt', value: 100 }])
    expect(set.view.sorts).toEqual([{ key: 'amount', direction: 'desc' }])
    expect(set.view.groupBy).toBe('city')
  })

  it('未知列与不支持的条件报中文错误', () => {
    expect(() => parseRuleSet({ view: { filters: [{ key: 'nope', op: 'is' }] } }, fields)).toThrow('筛选列「nope」不存在')
    expect(() => parseRuleSet({ view: { filters: [{ key: 'city', op: 'gt' }] } }, fields)).toThrow('列「city」不支持条件「gt」')
  })

  it('批量解析跳过非法条目', () => {
    const result = ruleSetsOf([
      { id: 'ok', view: { filters: [{ key: 'city', op: 'is', value: '上海' }] } },
      { id: 'bad', view: { filters: [{ key: 'nope', op: 'is' }] } },
    ], fields)
    expect(result.sets.map(set => set.id)).toEqual(['ok'])
    expect(result.skipped).toHaveLength(1)
    expect(result.skipped[0]?.index).toBe(1)
  })

  it('生成一行摘要', () => {
    const set = parseRuleSet({
      name: '客户表',
      view: { filters: [{ key: 'city', op: 'is', value: '北京' }], sorts: [{ key: 'amount', direction: 'desc' }], groupBy: 'city', aggregates: { amount: 'sum' } },
    }, fields)
    const line = describeRuleSet(set)
    expect(line).toContain('客户表')
    expect(line).toContain('北京')
    expect(line).toContain('sum')
  })
})
