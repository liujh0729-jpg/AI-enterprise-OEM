import { describe, expect, it } from 'vitest'
import { extractMaterials } from '../src/shared/material-text.ts'

function base64 (text: string): string {
  return Buffer.from(text, 'utf8').toString('base64')
}

describe('asset material extraction', () => {
  it('reads text materials and keeps their name', () => {
    const rows = extractMaterials([{ name: 'holdings.csv', data: base64('symbol,weight\nA,0.6\nB,0.4') }])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.kind).toBe('text')
    expect(rows[0]?.text).toContain('symbol,weight')
    expect(rows[0]?.chars).toBeGreaterThan(0)
  })

  it('marks unsupported types as skipped without failing the whole batch', () => {
    const rows = extractMaterials([
      { name: 'photo.png', data: base64('not an image') },
      { name: 'notes.md', data: base64('# 标题\n正文') },
    ])
    expect(rows[0]?.kind).toBe('skipped')
    expect(rows[0]?.text).toContain('不支持')
    expect(rows[1]?.kind).toBe('text')
    expect(rows[1]?.text).toContain('正文')
  })

  it('reports empty content instead of throwing', () => {
    const rows = extractMaterials([{ name: 'empty.txt', data: '' }])
    expect(rows[0]?.kind).toBe('skipped')
    expect(rows[0]?.text).toContain('读取失败')
  })
})
