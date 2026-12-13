import { describe, expect, it } from 'vitest'
import {
  plainTextToRichHtml,
  richTextToPlainText,
  richTextVisibleLength,
  sanitizeRichTextHtml,
} from '../../src/awb-marketing/rich-text.ts'

describe('restricted rich text', () => {
  it('keeps allowed formatting and strips scripts, event handlers and unsafe links', () => {
    const clean = sanitizeRichTextHtml(
      '<h2>标题</h2><p>正文<strong>加粗</strong><span style="color:#1677ff;position:absolute">色</span></p>'
      + '<script>alert(1)</script><img src="javascript:alert(1)"><a href="https://ok.example/" onclick="x()">链接</a>',
    )
    expect(clean).toContain('<h2>标题</h2>')
    expect(clean).toContain('color:#1677ff')
    expect(clean).not.toContain('position')
    expect(clean).not.toContain('script')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('javascript:')
    expect(clean).toContain('href="https://ok.example/"')
  })

  it('drops an unclosed script tag and everything after it', () => {
    const clean = sanitizeRichTextHtml('<p>保留</p><script>alert(1)')
    expect(clean).toBe('<p>保留</p>')
  })

  it('converts between plain text and paragraphs and counts visible characters', () => {
    const html = plainTextToRichHtml('第一段\n续行\n\n第二段')
    expect(html).toBe('<p>第一段<br>续行</p><p>第二段</p>')
    expect(richTextToPlainText('<h2>标</h2><p>正文</p>')).toBe('标\n正文')
    expect(richTextVisibleLength('<p><strong>甲</strong>乙</p>')).toBe(2)
  })
})
