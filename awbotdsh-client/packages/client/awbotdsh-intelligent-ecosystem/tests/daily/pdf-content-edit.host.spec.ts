import { describe, expect, it } from 'vitest'
import { replaceContentText } from '../../src/daily/pdf/content-edit.ts'

describe('pdf content text replacement', () => {
  it('replaces text inside literal strings and keeps other operators', () => {
    const content = Buffer.from('BT /F1 12 Tf 72 720 Td (Hello World) Tj ET', 'latin1')
    const result = replaceContentText(content, 'World', 'PDF')
    expect(result.replaced).toBe(1)
    const out = result.content.toString('latin1')
    expect(out).toContain('BT /F1 12 Tf 72 720 Td')
    expect(out).toContain('ET')
    // 替换值写成带 BOM 的 UTF-16BE 十六进制串。
    expect(out).toContain('<FEFF')
    expect(out).not.toContain('(Hello World)')
  })

  it('replaces Chinese text in hex strings and counts every occurrence', () => {
    const chinese = Buffer.from(Buffer.from('年度报告', 'utf16le')).swap16().toString('hex')
    const content = Buffer.from(`BT <${chinese}> Tj (<${chinese}>) Tj ET`, 'latin1')
    const result = replaceContentText(content, '年度报告', '季度报告')
    expect(result.replaced).toBe(1)
    const out = result.content.toString('latin1')
    const expected = Buffer.from(Buffer.from('季度报告', 'utf16le')).swap16().toString('hex').toUpperCase()
    expect(out).toContain(expected)
  })

  it('counts multiple occurrences within one string', () => {
    const content = Buffer.from('BT (a-b-a-b) Tj ET', 'latin1')
    expect(replaceContentText(content, 'a', 'x').replaced).toBe(2)
  })

  it('returns the original content when nothing matches', () => {
    const content = Buffer.from('BT (Hello) Tj ET', 'latin1')
    const result = replaceContentText(content, 'missing', 'x')
    expect(result.replaced).toBe(0)
    expect(result.content).toBe(content)
  })

  it('handles escaped parentheses without corrupting the stream', () => {
    const content = Buffer.from('BT (a \\(b\\) c) Tj ET', 'latin1')
    const result = replaceContentText(content, 'b', 'B')
    expect(result.replaced).toBe(1)
    expect(result.content.toString('latin1')).toContain('ET')
  })

  it('ignores dictionary keys but edits string values', () => {
    const content = Buffer.from('<< /Title (Hello) >> Tj', 'latin1')
    expect(replaceContentText(content, 'Hello', 'x').replaced).toBe(1)
    expect(replaceContentText(content, 'Title', 'x').replaced).toBe(0)
  })
})
