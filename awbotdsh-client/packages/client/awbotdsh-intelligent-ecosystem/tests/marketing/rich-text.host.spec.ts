import { describe, expect, it } from 'vitest'
import {
  articleToMarkdown,
  extractArticleBody,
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

describe('article archive', () => {
  const page = [
    '<h1 class="rich_media_title">标题 &amp; 副题</h1>',
    '<span class="rich_media_meta_nickname">公众号</span><em class="rich_media_meta_text">2026-12-20</em>',
    '<div id="js_content"><section>',
    '<p>正文<strong>重点</strong><a href="https://example.com/">链接</a></p>',
    '<p><img data-src="https://mmbiz.qpic.cn/a.png" alt="图"></p>',
    '<h2>小节</h2><ul><li>一</li><li>二</li></ul>',
    '</section></div>',
  ].join('')

  it('extracts the body container', () => {
    expect(extractArticleBody(page)).toContain('正文')
    expect(extractArticleBody('<div class="rich_media_content">类名</div>')).toBe('类名')
    expect(extractArticleBody('<div>x</div>')).toBe('')
  })

  it('builds Markdown with metadata and ordered unique images', () => {
    const result = articleToMarkdown(page, 'https://mp.weixin.qq.com/s/x', '2026-12-21T09:00:00.000Z')
    expect(result.title).toBe('标题 & 副题')
    expect(result.author).toBe('公众号')
    expect(result.publishDate).toBe('2026-12-20')
    expect(result.markdown).toContain('## 小节')
    expect(result.markdown).toContain('- 一\n- 二')
    expect(result.markdown).toContain('**重点**')
    expect(result.markdown).toContain('[链接](https://example.com/)')
    expect(result.markdown).toContain('**抓取时间**：2026-12-21 09:00:00')
    expect(result.images).toEqual([{ url: 'https://mmbiz.qpic.cn/a.png', alt: '图', placeholder: 'wechat-img-001' }])
    expect(result.markdown).toContain('![图](wechat-img-001)')
    expect(result.warning).toBe('')
  })

  it('explains a missing or empty body', () => {
    expect(articleToMarkdown('<html></html>', 'https://x').warning).toContain('#js_content')
    expect(articleToMarkdown('<div id="js_content">  </div>', 'https://x').warning).toContain('没有可转换的内容')
  })
})
