import { describe, expect, it } from 'vitest'
import { ConvertService } from '../../src/daily/convert/service.ts'
import { parseCsv, toCsv, tableFromJson, markdownToHtml, htmlToText, markdownToText } from '../../src/daily/convert/readers.ts'

const service = new ConvertService()

function base64 (text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

function textOf (result: { outputs: Array<{ base64: string }> }): string {
  return Buffer.from(result.outputs[0]?.base64 ?? '', 'base64').toString('utf8')
}

describe('convert readers', () => {
  it('parses CSV with quotes, escaped quotes and embedded newlines, and round-trips', () => {
    const rows = parseCsv('a,b\n"x,1","he said ""hi"""\n"multi\nline",2\n')
    expect(rows[0]).toEqual(['a', 'b'])
    expect(rows[1]).toEqual(['x,1', 'he said "hi"'])
    expect(rows[2]).toEqual(['multi\nline', '2'])
    expect(parseCsv(toCsv(rows))).toEqual(rows)
  })

  it('turns JSON arrays of objects into a header row plus data rows', () => {
    expect(tableFromJson('[{"id":1,"name":"a"},{"id":2,"name":"b"}]')).toEqual([
      ['id', 'name'], ['1', 'a'], ['2', 'b'],
    ])
  })

  it('renders markdown headings, lists and inline code to HTML', () => {
    const html = markdownToHtml('# 标题\n\n- one\n- `two`\n')
    expect(html).toContain('<h1>标题</h1>')
    expect(html).toContain('<li><code>two</code></li>')
  })

  it('strips HTML and markdown markup back to text', () => {
    expect(htmlToText('<p>Hello&nbsp;<b>world</b></p><p>next</p>')).toBe('Hello world\nnext')
    expect(markdownToText('## Title\n\n**bold** and [link](http://x)')).toBe('Title\n\nbold and link')
  })
})

describe('convert service', () => {
  it('converts text to markdown and markdown to HTML', async () => {
    const md = await service.convert({ kind: 'file', name: 'note.txt', from: 'txt', to: 'md', base64: base64('hello') })
    expect(md.ok).toBe(true)
    expect(md.outputs[0]?.name).toBe('note.md')
    expect(textOf(md)).toBe('hello')

    const html = await service.convert({ kind: 'file', name: 'note.md', from: 'md', to: 'html', base64: base64('# Hi') })
    expect(html.ok).toBe(true)
    expect(textOf(html)).toContain('<h1>Hi</h1>')
  })

  it('converts CSV to JSON and to an XLSX workbook that reads back as the same table', async () => {
    const json = await service.convert({ kind: 'file', name: 't.csv', from: 'csv', to: 'json', base64: base64('id,name\n1,a\n2,b\n') })
    expect(json.ok).toBe(true)
    expect(JSON.parse(textOf(json))).toEqual([{ id: '1', name: 'a' }, { id: '2', name: 'b' }])

    const xlsx = await service.convert({ kind: 'file', name: 't.csv', from: 'csv', to: 'xlsx', base64: base64('id,name\n1,a\n') })
    expect(xlsx.ok).toBe(true)
    const back = await service.convert({ kind: 'file', name: 't.xlsx', from: 'xlsx', to: 'csv', base64: xlsx.outputs[0]?.base64 ?? '' })
    expect(back.ok).toBe(true)
    expect(textOf(back).trim()).toBe('id,name\n1,a')
  })

  it('converts text to a PDF with a valid header, then reads it back to text', async () => {
    const pdf = await service.convert({ kind: 'file', name: 'note.txt', from: 'txt', to: 'pdf', base64: base64('hello pdf') })
    expect(pdf.ok).toBe(true)
    const bytes = Buffer.from(pdf.outputs[0]?.base64 ?? '', 'base64')
    expect(bytes.subarray(0, 5).toString('ascii')).toBe('%PDF-')
    const back = await service.convert({ kind: 'file', name: 'note.pdf', from: 'pdf', to: 'txt', base64: pdf.outputs[0]?.base64 ?? '' })
    expect(back.ok).toBe(true)
    expect(textOf(back)).toContain('hello pdf')
  })

  it('reports an actionable error for an unsupported pair instead of throwing', async () => {
    const result = await service.convert({ kind: 'file', name: 'a.docx', from: 'docx', to: 'mp4', base64: base64('x') })
    expect(result.ok).toBe(false)
    expect(result.error).toBeTruthy()
  })

  it('converts PDF text into DOCX, XLSX, CSV, JSON, TSV and JSONL', async () => {
    const pdf = await service.convert({ kind: 'file', name: 'src.txt', from: 'txt', to: 'pdf', base64: base64('alpha\nbeta') })
    const pdfBase64 = pdf.outputs[0]?.base64 ?? ''
    for (const target of ['docx', 'xlsx', 'csv', 'json', 'tsv', 'jsonl']) {
      const result = await service.convert({ kind: 'file', name: 'src.pdf', from: 'pdf', to: target, base64: pdfBase64 })
      expect(result.ok, `pdf → ${target}`).toBe(true)
      expect(result.outputs[0]?.name).toBe(`src.${target}`)
    }
    const csv = await service.convert({ kind: 'file', name: 'src.pdf', from: 'pdf', to: 'csv', base64: pdfBase64 })
    expect(Buffer.from(csv.outputs[0]?.base64 ?? '', 'base64').toString('utf8')).toContain('alpha')
  })

  it('converts HTML into DOCX and XLSX through its first table', async () => {
    const html = base64('<table><tr><th>id</th><th>name</th></tr><tr><td>1</td><td>a</td></tr></table>')
    expect((await service.convert({ kind: 'file', name: 'p.html', from: 'html', to: 'docx', base64: html })).ok).toBe(true)
    const xlsx = await service.convert({ kind: 'file', name: 'p.html', from: 'html', to: 'xlsx', base64: html })
    expect(xlsx.ok).toBe(true)
    const back = await service.convert({ kind: 'file', name: 'p.xlsx', from: 'xlsx', to: 'csv', base64: xlsx.outputs[0]?.base64 ?? '' })
    expect(Buffer.from(back.outputs[0]?.base64 ?? '', 'base64').toString('utf8')).toContain('name')
  })

  it('lists built-in pairs and media targets in the catalog', () => {
    const catalog = service.catalog()
    expect(catalog.pairs.some(pair => pair.from === 'csv' && pair.to === 'xlsx')).toBe(true)
    expect(catalog.mediaTargets).toContain('mp4')
  })
})
