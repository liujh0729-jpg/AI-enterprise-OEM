import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { extractMaterials } from '../src/shared/material-text.ts'

function base64 (text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

// 仓库内已有的示例 PDF（多页文本型），用来验证 PDF 正文确实能读出来。
const SAMPLE_PDF = 'E:/wwwroot/oem-enterprise/.tmp/new-api-ref/new-api-main/artifacts/seedance-concurrency-50-20260813-184409/REPORT.pdf'

describe('asset material extraction', () => {
  it('reads text materials and keeps their name', async () => {
    const rows = await extractMaterials([{ name: 'holdings.csv', data: base64('symbol,weight\nA,0.6\nB,0.4') }])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.kind).toBe('text')
    expect(rows[0]?.text).toContain('symbol,weight')
    expect(rows[0]?.chars).toBeGreaterThan(0)
  })

  it('marks unsupported types as skipped without failing the whole batch', async () => {
    const rows = await extractMaterials([
      { name: 'photo.png', data: base64('not an image') },
      { name: 'notes.md', data: base64('# 标题\n正文') },
    ])
    expect(rows[0]?.kind).toBe('skipped')
    expect(rows[0]?.text).toContain('不支持')
    expect(rows[1]?.kind).toBe('text')
    expect(rows[1]?.text).toContain('正文')
  })

  it('reports empty content instead of throwing', async () => {
    const rows = await extractMaterials([{ name: 'empty.txt', data: '' }])
    expect(rows[0]?.kind).toBe('skipped')
    expect(rows[0]?.text).toContain('读取失败')
  })

  it('extracts the text layer of a PDF', async () => {
    const bytes = await readFile(SAMPLE_PDF)
    const rows = await extractMaterials([{ name: 'REPORT.pdf', data: bytes.toString('base64') }])
    expect(rows[0]?.kind).toBe('pdf')
    expect(rows[0]?.chars).toBeGreaterThan(0)
    expect(rows[0]?.text).toContain('第 1 页')
  })
})
