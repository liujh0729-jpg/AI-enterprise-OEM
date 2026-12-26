import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { LlmRunner } from '../../src/llm.ts'
import { WordService, applyWordOperations, blocksFromMarkdown, parseWordOperations } from '../../src/daily/word-service.ts'
import { extractEntry, readCentralDirectory } from '../../src/daily/xlsx-codec.ts'
import type { WordBlock, WordDoc } from '../../src/daily/word-types.ts'

/** 1×1 透明 PNG，用于验证图片部件与内联绘制。 */
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

let dir = ''
let file = ''
let service: WordService
/** complete 的 mock 句柄：直接引用它，避免在断言里取未绑定的 LlmRunner 方法。 */
let completeMock: Mock<LlmRunner['complete']>

function makeLlm(replies: string[]): LlmRunner {
  let index = 0
  completeMock = vi.fn<LlmRunner['complete']>(async () => {
    const reply = replies[index] ?? replies[replies.length - 1] ?? ''
    index += 1
    return reply
  })
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: completeMock,
    json: vi.fn(async () => ({})),
  }
}

function makeService(replies: string[]): WordService {
  return new WordService({
    llm: makeLlm(replies),
    knowledge: () => '知识：去年的合同总额 1200 万',
    skill: async name => (name === 'word-writer' ? '技能：结论先行，数字具体' : ''),
  }, file)
}

/** 取第一个段落块的文字（测试里最常用的断言）。 */
function paragraphText(doc: WordDoc, index = 0): string {
  const block = doc.blocks[index]
  if (!block || block.type !== 'paragraph') throw new Error(`第 ${index} 块不是段落`)
  return block.runs.map(run => run.text).join('')
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-word-'))
  file = join(dir, 'word-projects.json')
  service = makeService([
    '{"summary":"把标题加粗","operations":[{"op":"setRuns","blockId":"BLOCK","runs":[{"text":"季度总结","bold":true}]}]}',
    '{"title":"季度总结","blocks":[{"type":"paragraph","style":"h1","runs":[{"text":"季度总结"}]},{"type":"paragraph","style":"normal","runs":[{"text":"营收增长。"}]},{"type":"bogus"}]}',
  ])
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('word service', () => {
  it('creates a blank A4 document with one empty paragraph', async () => {
    const doc = await service.create({ title: '新文档' })
    expect(doc.title).toBe('新文档')
    expect(doc.page).toEqual({ size: 'a4', marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72 })
    expect(doc.blocks).toHaveLength(1)
    expect(doc.blocks[0]?.type).toBe('paragraph')
    expect(service.get(doc.id).blocks).toHaveLength(1)
    expect(service.list()[0]).toMatchObject({ id: doc.id, title: '新文档', blockCount: 1, charCount: 0 })
  })

  it('replaces the whole block list atomically and keeps undo history', async () => {
    const doc = await service.create({ title: '连续编辑' })
    const firstId = doc.blocks[0]?.id
    const next = await service.replaceBlocks(doc.id, {
      blocks: [
        { id: firstId, type: 'paragraph', style: 'normal', runs: [{ text: '第一段' }] },
        { type: 'paragraph', style: 'h2', runs: [{ text: '第二段' }] },
        { id: 't1', type: 'table', rows: [['a', 'b']] },
      ],
    })
    expect(next.blocks).toHaveLength(3)
    expect(next.blocks[0]?.id).toBe(firstId)
    expect(next.blocks[1]?.type).toBe('paragraph')
    expect(paragraphText(next, 0)).toBe('第一段')
    const undone = await service.undo(doc.id)
    expect(undone.blocks).toHaveLength(1)
    expect(paragraphText(undone, 0)).toBe('')
    const empty = await service.replaceBlocks(doc.id, { blocks: [] })
    expect(empty.blocks).toHaveLength(1)
    expect(empty.blocks[0]?.type).toBe('paragraph')
  })

  it('lists, renames and removes documents; unknown ids throw', async () => {
    const doc = await service.create({})
    expect(doc.title).toBe(`文档 ${doc.id}`)
    const renamed = await service.update(doc.id, { title: '改名', page: { marginLeft: 36, size: 'letter' } })
    expect(renamed.title).toBe('改名')
    // size 只认 a4；其它字段按给定值更新
    expect(renamed.page.size).toBe('a4')
    expect(renamed.page.marginLeft).toBe(36)
    await service.remove(doc.id)
    expect(service.list()).toHaveLength(0)
    expect(() => service.get(doc.id)).toThrow('不存在')
    await expect(service.remove(doc.id)).rejects.toThrow('不存在')
  })

  it('ignores legacy v1 database files (fresh start)', async () => {
    const legacy = join(dir, 'legacy.json')
    await writeFile(legacy, JSON.stringify({
      version: 1,
      nextId: 3,
      projects: [{ id: 1, title: '旧文档', sections: [{ id: 's1', title: '旧章节', content: '旧正文' }] }],
    }))
    const fresh = new WordService({ llm: makeLlm([]), knowledge: () => '', skill: async () => '' }, legacy)
    await fresh.init()
    expect(fresh.list()).toHaveLength(0)
  })

  it('normalizes unknown block JSON to a valid empty document', async () => {
    const broken = join(dir, 'broken.json')
    await writeFile(broken, JSON.stringify({
      version: 2,
      nextId: 2,
      docs: [{
        id: 1,
        title: '坏文档',
        blocks: [{ type: 'paragraph', runs: '不是数组' }, { type: 'nope' }, { type: 'table', rows: [] }],
        page: { size: 'letter', marginTop: -5 },
      }],
    }))
    const fresh = new WordService({ llm: makeLlm([]), knowledge: () => '', skill: async () => '' }, broken)
    await fresh.init()
    const doc = fresh.get(1)
    expect(doc.page.size).toBe('a4')
    expect(doc.page.marginTop).toBe(0)
    // 三个非法块都被丢弃后补一个空段落
    expect(doc.blocks).toHaveLength(1)
    expect(doc.blocks[0]?.type).toBe('paragraph')
  })

  it('inserts, updates, moves, merges and splits blocks', async () => {
    const doc = await service.create({ title: '块编辑' })
    const withHeading = await service.insertBlock(doc.id, {
      index: 0,
      block: { type: 'paragraph', style: 'h1', runs: [{ text: '第一章' }] },
    })
    expect(withHeading.blocks[0]?.type).toBe('paragraph')
    const headingId = withHeading.blocks[0]?.id ?? ''
    expect(paragraphText(withHeading, 0)).toBe('第一章')

    const withBody = await service.insertBlock(doc.id, {
      index: 1,
      block: { type: 'paragraph', style: 'normal', runs: [{ text: '前半句后半句' }] },
    })
    const bodyId = withBody.blocks[1]?.id ?? ''

    const styled = await service.updateBlock(doc.id, headingId, { style: 'h2', runs: [{ text: '第二章', bold: true }] })
    expect(paragraphText(styled, 0)).toBe('第二章')
    expect(styled.blocks[0]?.type === 'paragraph' ? styled.blocks[0].style : '').toBe('h2')

    const moved = await service.moveBlock(doc.id, bodyId, 'up')
    expect(moved.blocks[0]?.id).toBe(bodyId)
    await service.moveBlock(doc.id, bodyId, 'up')
    expect(service.get(doc.id).blocks[0]?.id).toBe(bodyId)

    // 此时是 [正文, 标题, 空段落]：拆正文段
    const split = await service.splitBlock(doc.id, bodyId, 3)
    expect(split.blocks).toHaveLength(4)
    expect(paragraphText(split, 0)).toBe('前半句')
    expect(paragraphText(split, 1)).toBe('后半句')

    const merged = await service.mergeBlock(doc.id, split.blocks[1]?.id ?? '')
    expect(merged.blocks).toHaveLength(3)
    expect(paragraphText(merged, 0)).toBe('前半句后半句')

    // 合并后是 [正文, 标题, 空段落]；删掉正文后剩两块
    const removed = await service.removeBlock(doc.id, bodyId)
    expect(removed.blocks).toHaveLength(2)
    let last = removed
    for (const block of removed.blocks) last = await service.removeBlock(doc.id, block.id)
    // 文档至少保留一个空段落
    expect(last.blocks).toHaveLength(1)
    expect(paragraphText(last)).toBe('')
  })

  it('imports Markdown into headings, lists, tables, quotes, code and page breaks', async () => {
    const doc = await service.create({ title: '导入' })
    const imported = await service.importText(doc.id, {
      format: 'markdown',
      text: [
        '# 标题一',
        '',
        '正文 **加粗** 与 *斜体*。',
        '',
        '- 项目一',
        '  - 子项',
        '',
        '1. 第一步',
        '',
        '| 名称 | 数量 |',
        '| --- | --- |',
        '| 甲 | 2 |',
        '',
        '> 引用一句',
        '',
        '```',
        'const a = 1',
        '```',
        '',
        '---',
      ].join('\n'),
    })
    const kinds = imported.blocks.map(block => (block.type === 'paragraph' ? block.style : block.type))
    expect(kinds).toEqual(['h1', 'normal', 'bullet', 'bullet', 'number', 'table', 'quote', 'normal', 'page-break'])
    const bold = imported.blocks[1]
    expect(bold?.type === 'paragraph' ? bold.runs : []).toEqual([{ text: '正文 ' }, { text: '加粗', bold: true }, { text: ' 与 ' }, { text: '斜体', italic: true }, { text: '。' }])
    const nested = imported.blocks[3]
    expect(nested?.type === 'paragraph' ? nested.indent : undefined).toBe(18)
    const code = imported.blocks[7]
    expect(code?.type === 'paragraph' ? code.runs[0]?.fontFamily : '').toBe('Consolas')
    const table = imported.blocks[5]
    expect(table?.type === 'table' ? table.rows : []).toEqual([['名称', '数量'], ['甲', '2']])

    const appended = await service.importText(doc.id, { format: 'text', mode: 'append', text: '第一段\n\n第二段' })
    expect(appended.blocks.length).toBe(imported.blocks.length + 2)
    // 入参校验在写库前同步抛出
    expect(() => service.importText(doc.id, {})).toThrow('导入内容为空')
    expect(() => service.importText(doc.id, { text: '   \n  ' })).toThrow('导入内容为空')
    // 块不存在等库内错误走 rejected promise
    await expect(service.insertBlock(999, { block: { type: 'page-break' } })).rejects.toThrow('不存在')
  })

  it('builds an outline from heading blocks', async () => {
    const doc = await service.create({})
    await service.importText(doc.id, { text: '# 一\n\n## 二\n\n正文' })
    expect(service.outline(doc.id)).toEqual([
      { blockId: expect.any(String), level: 1, text: '一' },
      { blockId: expect.any(String), level: 2, text: '二' },
    ])
  })

  it('previews an AI instruction with dryRun and applies it on confirmation', async () => {
    const doc = await service.create({ title: '指令' })
    const blockId = doc.blocks[0]?.id ?? ''
    // 回复里的块 id 在运行前不知道：用真实 id 重建一次带 id 的回复
    service = makeService([`{"summary":"加粗标题","operations":[{"op":"setRuns","blockId":"${blockId}","runs":[{"text":"季度总结","bold":true}]}]}`])
    await service.init()

    const preview = await service.applyInstruction(doc.id, { instruction: '把这段设为加粗标题', dryRun: true })
    expect(preview.dryRun).toBe(true)
    expect(preview.summary).toContain('改写')
    // 预演不写库
    expect(paragraphText(service.get(doc.id))).toBe('')

    const applied = await service.applyInstruction(doc.id, { instruction: '把这段设为加粗标题' })
    expect(applied.dryRun).toBe(false)
    const first = applied.doc.blocks[0]
    expect(first?.type === 'paragraph' ? first.runs : []).toEqual([{ text: '季度总结', bold: true }])
    const call = completeMock.mock.calls.at(-1)?.[0]
    expect(call?.system).toContain('技能：结论先行')
    expect(call?.system).toContain('知识：去年的合同总额 1200 万')
  })

  it('keeps text outside the selection when editing a selection', async () => {
    const doc = await service.create({})
    const imported = await service.importText(doc.id, { text: '甲乙丙丁' })
    const blockId = imported.blocks[0]?.id ?? ''
    service = makeService([`{"operations":[{"op":"setRuns","blockId":"${blockId}","runs":[{"text":"【改】","bold":true}]}]}`])
    await service.init()
    const result = await service.applyInstruction(doc.id, {
      instruction: '把选中的两个字改掉',
      selection: { blockId, start: 1, end: 3 },
    })
    const block = result.doc.blocks[0]
    expect(block?.type === 'paragraph' ? block.runs : []).toEqual([{ text: '甲' }, { text: '【改】', bold: true }, { text: '丁' }])
  })

  it('rejects invalid JSON and out-of-whitelist operations without touching the document', async () => {
    const doc = await service.create({ title: '拒绝' })
    service = makeService(['不是 JSON'])
    await service.init()
    await expect(service.applyInstruction(doc.id, { instruction: '随便改' })).rejects.toThrow('合法 JSON')

    const blockId = doc.blocks[0]?.id ?? ''
    service = makeService([`{"operations":[{"op":"deleteEverything","blockId":"${blockId}"}]}`])
    await service.init()
    await expect(service.applyInstruction(doc.id, { instruction: '删掉一切' })).rejects.toThrow('不支持的操作类型')

    service = makeService(['{"operations":[{"op":"removeBlock","blockId":"不存在的块"}]}'])
    await service.init()
    await expect(service.applyInstruction(doc.id, { instruction: '删掉' })).rejects.toThrow('不存在')
    expect(service.get(doc.id).blocks).toHaveLength(1)
  })

  it('undoes and redoes edits with a bounded history', async () => {
    const doc = await service.create({ title: '历史' })
    const first = await service.insertBlock(doc.id, { index: 1, block: { type: 'paragraph', runs: [{ text: 'A' }] } })
    expect(first.blocks).toHaveLength(2)
    await service.insertBlock(doc.id, { index: 2, block: { type: 'paragraph', runs: [{ text: 'B' }] } })
    expect(service.get(doc.id).blocks).toHaveLength(3)

    const undone = await service.undo(doc.id)
    expect(undone.blocks).toHaveLength(2)
    const undoneTwice = await service.undo(doc.id)
    expect(undoneTwice.blocks).toHaveLength(1)

    const redone = await service.redo(doc.id)
    expect(redone.blocks).toHaveLength(2)
    // 新改动清空重做
    await service.insertBlock(doc.id, { index: 2, block: { type: 'paragraph', runs: [{ text: 'C' }] } })
    expect(await service.redo(doc.id)).toMatchObject({ id: doc.id })
    expect(service.get(doc.id).blocks).toHaveLength(3)

    // 最多 20 步：第 21 次改动后连撤 20 次仍停在最早保留的快照之后
    for (let index = 0; index < 25; index += 1) {
      await service.insertBlock(doc.id, { index: 0, block: { type: 'paragraph', runs: [{ text: `X${index}` }] } })
    }
    for (let index = 0; index < 20; index += 1) await service.undo(doc.id)
    const afterManyUndo = service.get(doc.id)
    expect(afterManyUndo.blocks.length).toBe(3 + 25 - 20)
    // 撤到底后继续撤销是安全的空操作
    expect((await service.undo(doc.id)).blocks.length).toBe(afterManyUndo.blocks.length)
  })

  it('drafts a whole document and reports invalid blocks as failures', async () => {
    const doc = await service.create({ title: '草稿' })
    // 本用例单独一份服务：默认回复已被前面的用例消费，不能依赖顺序
    service = makeService(['{"title":"季度总结","blocks":[{"type":"paragraph","style":"h1","runs":[{"text":"季度总结"}]},{"type":"paragraph","style":"normal","runs":[{"text":"营收增长。"}]},{"type":"bogus"}]}'])
    await service.init()
    const result = await service.generateDoc(doc.id, { topic: '季度总结' })
    expect(result.doc.title).toBe('季度总结')
    expect(result.doc.blocks.map(block => (block.type === 'paragraph' ? block.style : block.type))).toEqual(['h1', 'normal'])
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toContain('bogus')

    service = makeService(['{"blocks":[]}'])
    await service.init()
    await expect(service.generateDoc(doc.id, { topic: '空' })).rejects.toThrow('没有给出文档块')
  })

  it('exports DOCX bytes, Markdown and JSON', async () => {
    const doc = await service.create({ title: '导出/文档' })
    await service.importText(doc.id, { text: '# 标题\n\n正文 **重点**\n\n| a | b |\n| --- | --- |\n| 1 | 2 |' })
    const docx = service.export(doc.id, 'docx')
    expect(docx.filename).toBe('导出_文档.docx')
    expect(docx.type).toContain('wordprocessingml')
    const bytes = docx.body as Uint8Array
    expect(bytes.length).toBeGreaterThan(0)
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4B, 0x03, 0x04])
    expect(Buffer.from(bytes).includes('word/document.xml')).toBe(true)

    const markdown = service.export(doc.id, 'markdown')
    expect(markdown.filename).toBe('导出_文档.md')
    expect(String(markdown.body)).toContain('# 标题')
    expect(String(markdown.body)).toContain('**重点**')
    expect(String(markdown.body)).toContain('| a | b |')

    const json = service.export(doc.id, 'json')
    expect(JSON.parse(String(json.body))).toMatchObject({ version: 2, doc: { id: doc.id, title: '导出/文档' } })
  })

  it('writes run formatting, page margins and inline images into the DOCX package', async () => {
    const doc = await service.create({ title: '富文本' })
    await service.update(doc.id, { page: { marginTop: 36, marginLeft: 54 } })
    const withImage = await service.insertBlock(doc.id, {
      index: 0,
      block: { type: 'image', mime: 'image/png', base64: TINY_PNG, width: 240 },
    })
    await service.updateBlock(doc.id, withImage.blocks[0]?.id ?? '', { width: 320 })
    await service.importText(doc.id, { mode: 'append', text: '**粗体**与红色', })
    const paragraphId = service.get(doc.id).blocks.at(-1)?.id ?? ''
    await service.updateBlock(doc.id, paragraphId, {
      runs: [{ text: '粗体', bold: true, italic: true, underline: true, strike: true, color: 'FF0000', highlight: 'yellow' }],
      align: 'center',
    })
    const bytes = service.export(doc.id, 'docx').body as Uint8Array
    const text = Buffer.from(bytes).toString('latin1')
    expect(text).toContain('word/media/image1.png')
    expect(text).toContain('<w:b/><w:i/><w:strike/><w:u w:val="single"/>')
    expect(text).toContain('<w:color w:val="FF0000"/>')
    expect(text).toContain('<w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>')
    expect(text).toContain('<w:jc w:val="center"/>')
    // 页边距 36 / 54 磅 → 720 / 1080 twips
    expect(text).toContain('w:top="720"')
    expect(text).toContain('w:left="1080"')
  })

  it('rejects an image block with an unsupported media type at export', async () => {
    const doc = await service.create({ title: '坏图片' })
    await service.insertBlock(doc.id, { index: 0, block: { type: 'image', mime: 'image/tiff', base64: TINY_PNG, width: 100 } })
    expect(() => service.export(doc.id, 'docx')).toThrow('不支持的图片类型')
  })

  it('parses markdown helpers and operation whitelist directly', () => {
    const blocks = blocksFromMarkdown('## 标题\n\n文字')
    expect(blocks).toHaveLength(2)
    const doc: WordDoc = {
      id: 1,
      title: 't',
      blocks,
      page: { size: 'a4', marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0 },
      createdAt: '',
      updatedAt: '',
    }
    const blockId = doc.blocks[0]?.id ?? ''
    expect(parseWordOperations({ operations: [{ op: 'setStyle', blockId, style: 'h3' }] }, doc)).toEqual([
      { op: 'setStyle', blockId, style: 'h3' },
    ])
    expect(() => parseWordOperations({ operations: [{ op: 'setStyle', blockId, style: 'giant' }] }, doc)).toThrow('不支持的段落样式')
    expect(() => parseWordOperations({ operations: [] }, doc)).toThrow('没有给出可执行的编辑操作')

    const applied = applyWordOperations(doc.blocks, [
      { op: 'insertBlock', index: 0, block: { id: 'x', type: 'paragraph', style: 'normal', runs: [{ text: '前' }] } as WordBlock },
      { op: 'setStyle', blockId, style: 'quote' },
    ])
    expect(applied.blocks).toHaveLength(3)
    expect(applied.changes).toHaveLength(2)
    expect(() => applyWordOperations(doc.blocks, [{ op: 'insertBlock', index: 99, block: { id: 'y', type: 'page-break' } }])).toThrow('越界')
  })

  it('clamps sequential AI insert indexes instead of failing the whole edit', () => {
    const make = (id: string, text: string): WordBlock => ({ id, type: 'paragraph', style: 'normal', runs: [{ text }] })
    const doc: WordDoc = {
      id: 2,
      title: '下标',
      blocks: [make('b1', '一'), make('b2', '二'), make('b3', '三')],
      page: { size: 'a4', marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0 },
      createdAt: '',
      updatedAt: '',
    }
    const operations = parseWordOperations({
      operations: [
        { op: 'insertBlock', index: 3, block: { type: 'paragraph', runs: [{ text: '尾一' }] } },
        // 按插入后的新序列累计到 4：原校验只看原始长度 3 会误报「index 必须是 0 到 3」。
        { op: 'insertBlock', index: 4, block: { type: 'paragraph', runs: [{ text: '尾二' }] } },
        { op: 'insertBlock', index: 99, block: { type: 'paragraph', runs: [{ text: '越界收敛到末尾' }] } },
      ],
    }, doc)
    const applied = applyWordOperations(doc.blocks, operations)
    expect(applied.blocks.map(block => (block.type === 'paragraph' ? block.runs.map(run => run.text).join('') : ''))).toEqual([
      '一', '二', '三', '尾一', '尾二', '越界收敛到末尾',
    ])
  })

  it('imports a DOCX file back into blocks, keeping headings', async () => {
    const doc = await service.create({ title: '往返' })
    await service.importText(doc.id, { text: '## 一级标题\n\n正文一\n\n### 小节\n\n正文二', format: 'markdown' })
    const exported = service.export(doc.id, 'docx')
    const bytes = exported.body instanceof Uint8Array ? exported.body : new TextEncoder().encode(String(exported.body))

    const target = await service.create({ title: '导入目标' })
    const imported = await service.importDocx(target.id, { bytes })
    const styles = imported.blocks.map(block => (block.type === 'paragraph' ? block.style : block.type))
    expect(styles).toContain('h2')
    expect(styles).toContain('h3')
    const text = imported.blocks.map(block => (block.type === 'paragraph' ? block.runs.map(run => run.text).join('') : '')).join('\n')
    expect(text).toContain('一级标题')
    expect(text).toContain('正文二')

    // 追加模式保留已有内容。
    const appended = await service.importDocx(target.id, { bytes, mode: 'append' })
    expect(appended.blocks.length).toBe(imported.blocks.length * 2)
  })

  it('records AI edits in the revision history and drops them after undo', async () => {
    const doc = await service.create({ title: '修订历史' })
    await service.importText(doc.id, { text: '第一段内容', format: 'markdown' })
    const blockId = service.get(doc.id).blocks[0]?.id ?? ''
    // AI 指令回复：把目标块替换成新段落。
    completeMock.mockImplementationOnce(async () => JSON.stringify({
      operations: [{ op: 'replaceBlock', blockId, block: { id: blockId, type: 'paragraph', style: 'normal', runs: [{ text: 'AI 改过' }] } }],
    }))
    await service.applyInstruction(doc.id, { instruction: '改写第一段' })
    expect(service.revisions(doc.id)).toHaveLength(1)
    expect(service.revisions(doc.id)[0]?.instruction).toBe('改写第一段')
    await service.undo(doc.id)
    expect(service.revisions(doc.id)).toHaveLength(0)
  })

  it('exports hyperlink runs as w:hyperlink with an external relationship', async () => {
    const doc = await service.create({ title: '链接' })
    const withLink = await service.insertBlock(doc.id, {
      index: 0,
      block: {
        type: 'paragraph',
        style: 'normal',
        runs: [
          { text: '详见 ' },
          { text: '官网', href: 'https://example.com/docs?a=1&b=2' },
          { text: ' 与 ' },
          { text: '官网2', href: 'https://example.com/docs?a=1&b=2' },
          { text: ' 及 ' },
          { text: '邮件', href: 'mailto:hi@example.com' },
        ],
      },
    })
    // 非法地址在归一化时被丢弃：javascript: / data: / 超长 / 相对地址
    const cleaned = await service.insertBlock(doc.id, {
      index: 0,
      block: { type: 'paragraph', runs: [{ text: '坏链接', href: 'javascript:alert(1)' }, { text: '长', href: 'https://x.test/' + 'a'.repeat(1990) }] },
    })
    const first = cleaned.blocks[0]
    expect(first?.type === 'paragraph' ? first.runs : []).toEqual([{ text: '坏链接' }, { text: '长' }])
    expect(withLink.blocks[0]?.type).toBe('paragraph')

    const bytes = service.export(doc.id, 'docx').body as Uint8Array
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const parts = new Map<string, Uint8Array>()
    for (const entry of readCentralDirectory(bytes)) parts.set(entry.name, extractEntry(bytes, view, entry))
    const decoder = new TextDecoder()
    const documentXml = decoder.decode(parts.get('word/document.xml') ?? new Uint8Array())
    const relsXml = decoder.decode(parts.get('word/_rels/document.xml.rels') ?? new Uint8Array())
    // 两个超链接片段加一条邮件链接
    expect(documentXml.match(/<w:hyperlink r:id="rIdLink\d+"/g)).toHaveLength(3)
    // 同一 URL 只建一条关系；& 在 XML 里转义
    expect(relsXml).toContain('Target="https://example.com/docs?a=1&amp;b=2" TargetMode="External"')
    expect(relsXml).toContain('Target="mailto:hi@example.com" TargetMode="External"')
    expect(relsXml.match(/TargetMode="External"/g)).toHaveLength(2)
    expect(relsXml).toContain('relationships/hyperlink')
    // 可见文字保留，并带 Hyperlink 字符样式
    expect(documentXml).toContain('>官网</w:t>')
    expect(documentXml).toContain('<w:rStyle w:val="Hyperlink"/>')
  })

  it('marks only the top-of-stack AI revision as revertable after a manual edit', async () => {
    const doc = await service.create({ title: '回退标记' })
    await service.importText(doc.id, { text: '第一段内容', format: 'markdown' })
    const blockId = service.get(doc.id).blocks[0]?.id ?? ''
    completeMock.mockImplementationOnce(async () => JSON.stringify({
      operations: [{ op: 'replaceBlock', blockId, block: { id: blockId, type: 'paragraph', style: 'normal', runs: [{ text: 'AI 改过' }] } }],
    }))
    await service.applyInstruction(doc.id, { instruction: '改写第一段' })
    expect(service.revisions(doc.id).map(item => item.canRevert)).toEqual([true])
    // 手动编辑压在 AI 修改之上：栈顶不再是 AI 修改，不能再按 AI 历史回退。
    await service.updateBlock(doc.id, blockId, { runs: [{ text: '手动改过' }] })
    const history = service.revisions(doc.id)
    expect(history.map(item => item.canRevert)).toEqual([false])
    await expect(service.undoAi(doc.id)).rejects.toThrow('最近一步不是 AI 修改')
    await service.undo(doc.id)
    expect(service.revisions(doc.id).map(item => item.canRevert)).toEqual([true])
  })
})
