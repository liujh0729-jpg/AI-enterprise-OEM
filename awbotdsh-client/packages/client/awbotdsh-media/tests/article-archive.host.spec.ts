import { describe, expect, it } from 'vitest'
import {
  archiveArticle, decodeEntities, extractContentHtml, extractMeta, extractTitle,
  htmlToMarkdown, replaceImagePlaceholders, resolveUrl, safeFileName,
} from '../src/pipeline/article-archive.ts'

const PAGE = `<!DOCTYPE html><html><head>
<meta property="og:title" content="备用标题">
</head><body>
<div class="rich_media_area_primary">
  <h1 class="rich_media_title"> 装修避坑 &amp; 报价 </h1>
  <span class="rich_media_meta_nickname">某装修号</span>
  <em class="rich_media_meta_text">2026-12-20</em>
  <div id="js_content">
    <section>
      <p>第一段 <strong>重点</strong> <a href="https://example.com/x">链接</a></p>
      <p><img data-src="https://mmbiz.qpic.cn/a.png" alt="示意图"></p>
      <h2>小标题</h2>
      <ul><li>一</li><li>二</li></ul>
      <ol start="3"><li>三</li></ol>
      <blockquote>引用一句话</blockquote>
      <p>第二段<br>换行后</p>
      <p><img src="//mmbiz.qpic.cn/a.png" alt="重复图"></p>
    </section>
  </div>
</div>
</body></html>`

describe('实体与地址', () => {
  it('解码数字与命名实体', () => {
    expect(decodeEntities('&amp;&lt;&#39;&#x41;&nbsp;')).toBe('&<\'A ')
    expect(decodeEntities('&unknown;')).toBe('&unknown;')
  })

  it('补全相对地址', () => {
    expect(resolveUrl('https://mp.weixin.qq.com/s/x', 'https://a.com/b.png')).toBe('https://a.com/b.png')
    expect(resolveUrl('https://mp.weixin.qq.com/s/x', '//a.com/b.png')).toBe('https://a.com/b.png')
    expect(resolveUrl('https://mp.weixin.qq.com/s/x', 'img/b.png')).toBe('https://mp.weixin.qq.com/s/img/b.png')
  })
})

describe('页面提取', () => {
  it('标题优先 h1，其次 og:title，最后用 URL 兜底', () => {
    expect(extractTitle(PAGE, 'https://x')).toBe('装修避坑 & 报价')
    expect(extractTitle('<meta property="og:title" content="OG 标题">', 'https://x')).toBe('OG 标题')
    expect(extractTitle('', 'https://x')).toBe('微信文章 - https://x')
  })

  it('提取作者与发布时间', () => {
    expect(extractMeta(PAGE)).toEqual({ author: '某装修号', publishDate: '2026-12-20' })
    expect(extractMeta('')).toEqual({ author: '', publishDate: '' })
  })

  it('正文容器优先 #js_content', () => {
    expect(extractContentHtml(PAGE)).toContain('第一段')
    expect(extractContentHtml('<div class="rich_media_content">类名正文</div>')).toBe('类名正文')
    expect(extractContentHtml('<div class="rich_media_area_primary"><section>回退正文</section></div>')).toBe('回退正文')
    expect(extractContentHtml('<div>无</div>')).toBe('')
  })

  it('嵌套 div 的正文按深度配对，不被最内层 </div> 截断', () => {
    const html = '<div id="js_content"><div class="wrap"><p>内层</p></div><p>外层</p></div><div>容器之外</div>'
    const content = extractContentHtml(html)
    expect(content).toContain('内层')
    expect(content).toContain('外层')
    expect(content).not.toContain('容器之外')
  })
})

describe('正文转 Markdown', () => {
  const content = extractContentHtml(PAGE)
  const result = htmlToMarkdown(content, 'https://mp.weixin.qq.com/s/x')

  it('保留标题层级、列表、引用、换行与行内强调', () => {
    expect(result.markdown).toContain('## 小标题')
    expect(result.markdown).toContain('- 一\n- 二')
    expect(result.markdown).toContain('3. 三')
    expect(result.markdown).toContain('> 引用一句话')
    expect(result.markdown).toContain('**重点**')
    expect(result.markdown).toContain('[链接](https://example.com/x)')
    expect(result.markdown).toContain('第二段\n换行后')
  })

  it('图片按出现顺序去重，同一地址只占一个占位', () => {
    expect(result.images).toHaveLength(1)
    expect(result.images[0]).toMatchObject({ url: 'https://mmbiz.qpic.cn/a.png', alt: '示意图', placeholder: 'wechat-img-001' })
    expect(result.markdown.match(/!\[[^\]]*\]\(wechat-img-001\)/gu)).toHaveLength(2)
  })
})

describe('归档', () => {
  it('带元信息头部与图片清单', () => {
    const archive = archiveArticle(PAGE, 'https://mp.weixin.qq.com/s/x', '2026-12-21T08:30:00.000Z')
    expect(archive.title).toBe('装修避坑 & 报价')
    expect(archive.author).toBe('某装修号')
    expect(archive.markdown.startsWith('# 装修避坑 & 报价')).toBe(true)
    expect(archive.markdown).toContain('**原文链接**：https://mp.weixin.qq.com/s/x')
    expect(archive.markdown).toContain('**抓取时间**：2026-12-21 08:30:00')
    expect(archive.images).toHaveLength(1)
    expect(archive.warning).toBe('')
  })

  it('没有正文容器或正文为空时给出原因', () => {
    expect(archiveArticle('<html></html>', 'https://x').warning).toContain('#js_content')
    expect(archiveArticle('<div id="js_content">   </div>', 'https://x').warning).toContain('没有可转换的内容')
  })

  it('下载完成后回填本地路径', () => {
    expect(replaceImagePlaceholders('a ![x](wechat-img-001) b', { 'wechat-img-001': 'images/1.png' })).toBe('a ![x](images/1.png) b')
  })

  it('文件名安全化', () => {
    expect(safeFileName('装修/避坑:报价 2026')).toBe('装修避坑报价 2026')
    expect(safeFileName('  ')).toBe('wechat-article')
    expect([...safeFileName('长'.repeat(80))]).toHaveLength(50)
  })
})
