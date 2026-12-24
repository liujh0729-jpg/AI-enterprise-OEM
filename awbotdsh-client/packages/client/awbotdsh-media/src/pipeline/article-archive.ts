/**
 * 公众号文章归档：从已抓取的页面 HTML 提取标题/作者/时间/正文，把正文转成
 * Markdown，并按出现顺序列出去重后的图片引用。
 *
 * 思路熔炼自微信公众号文章爬虫技能包，但抓取改为由调用方完成：在 AWBotDSH 里
 * 用宿主已配置的网页抓取（内置浏览器或 ctx.web）取 HTML，再交给本模块解析；
 * 图片下载走现有下载任务落到数字资产仓库。不引入 requests / BeautifulSoup，
 * 也不依赖任何外部 API Key。
 */

/** 提取结果：正文 Markdown、元信息与图片清单。 */
export interface ArticleArchive {
  title: string
  author: string
  publishDate: string
  markdown: string
  images: Array<{ url: string; alt: string; placeholder: string }>
  /** 正文为空时的原因。 */
  warning: string
}

/** 解码常见实体（数字实体与命名实体）；越界码点保留原文，不抛 RangeError。 */
export function decodeEntities(text: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  const codePoint = (match: string, value: string, radix: number): string => {
    const code = Number.parseInt(value, radix)
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
  }
  return text
    .replace(/&#x([0-9a-f]+);/giu, (match, hex: string) => codePoint(match, hex, 16))
    .replace(/&#(\d+);/gu, (match, dec: string) => codePoint(match, dec, 10))
    .replace(/&([a-z]+);/giu, (match, name: string) => named[name.toLowerCase()] ?? match)
}

/** 去掉标签只留文字。 */
function textOf(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/gu, ' ')).replace(/\s+/gu, ' ').trim()
}

/** 取属性值（单双引号都支持）。 */
function attrOf(tag: string, name: string): string {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'iu').exec(tag)
  return match ? (match[1] ?? match[2] ?? '') : ''
}

/** 解析相对地址。 */
export function resolveUrl(base: string, src: string): string {
  const value = src.trim()
  if (/^https?:\/\//iu.test(value)) return value
  if (value.startsWith('//')) return 'https:' + value
  try {
    return new URL(value, base).toString()
  } catch {
    return value
  }
}

/** 文章标题：优先 h1/h2.rich_media_title，其次 og:title，最后用 URL 兜底。 */
export function extractTitle(html: string, url: string): string {
  const heading = /<(h1|h2)[^>]*class="[^"]*rich_media_title[^"]*"[^>]*>([\s\S]*?)<\/\1>/iu.exec(html)
  if (heading?.[2] && textOf(heading[2])) return textOf(heading[2])
  const og = /<meta[^>]*property=["']og:title["'][^>]*>/iu.exec(html)
  if (og) {
    const content = attrOf(og[0], 'content')
    if (content.trim()) return decodeEntities(content).trim()
  }
  return `微信文章 - ${url}`
}

/** 作者与发布时间：取公众号昵称与 meta 里的时间。 */
export function extractMeta(html: string): { author: string; publishDate: string } {
  const authorTag = /<span[^>]*class="[^"]*rich_media_meta_nickname[^"]*"[^>]*>([\s\S]*?)<\/span>/iu.exec(html)
  const dateTag = /<em[^>]*class="[^"]*rich_media_meta_text[^"]*"[^>]*>([\s\S]*?)<\/em>/iu.exec(html)
  return {
    author: authorTag?.[1] ? textOf(authorTag[1]) : '',
    publishDate: dateTag?.[1] ? textOf(dateTag[1]) : '',
  }
}

/** 正文容器的扫描上限（字符）：容器再长也只读到这个长度，保证配对扫描有界。 */
const CONTENT_SCAN_LIMIT = 2_000_000

/**
 * 取一个 div 的内部 HTML：按开/闭标签计数配对，嵌套 div 不会被惰性 `</div>` 截断。
 * @param html - 整页或片段 HTML。
 * @param open - 匹配 div 开标签的正则。
 * @returns 内部 HTML；没有开标签时为 null。未闭合时返回到扫描上限为止的内容。
 */
function innerDiv(html: string, open: RegExp): string | null {
  const match = open.exec(html)
  if (!match) return null
  const contentStart = match.index + match[0].length
  const limit = Math.min(html.length, contentStart + CONTENT_SCAN_LIMIT)
  const tag = /<div\b[^>]*>|<\/div\s*>/giu
  tag.lastIndex = contentStart
  let depth = 1
  let next: RegExpExecArray | null
  while ((next = tag.exec(html)) !== null && next.index < limit) {
    depth += /^<\/div/iu.test(next[0]) ? -1 : 1
    if (depth === 0) return html.slice(contentStart, next.index)
  }
  return html.slice(contentStart, limit)
}

/** 正文容器：优先 #js_content，其次 .rich_media_content，最后在 .rich_media_area_primary 里找 section。 */
export function extractContentHtml(html: string): string {
  // 返回 body（含空串）表示页面有正文容器；返回 '' 表示没有。
  const byId = innerDiv(html, /<div[^>]*id="js_content"[^>]*>/iu)
  if (byId !== null) return byId
  const byClass = innerDiv(html, /<div[^>]*class="[^"]*rich_media_content[^"]*"[^>]*>/iu)
  if (byClass !== null) return byClass
  const area = innerDiv(html, /<div[^>]*class="[^"]*rich_media_area_primary[^"]*"[^>]*>/iu)
  if (area !== null) {
    const section = /<section[^>]*>([\s\S]*?)<\/section>/iu.exec(area)
    if (section?.[1]) return section[1]
  }
  return ''
}

/** 是否页面里存在正文容器（即使为空）。 */
export function hasContentContainer(html: string): boolean {
  return /id="js_content"/iu.test(html) || /class="[^"]*rich_media_content/iu.test(html)
}

const IMAGE_PLACEHOLDER = 'wechat-img-'

/**
 * 正文 HTML → Markdown：标题、段落、列表、引用、换行与图片。
 * @param contentHtml - 正文容器内的 HTML。
 * @param baseUrl - 原文地址，用于补全图片相对路径。
 */
export function htmlToMarkdown(contentHtml: string, baseUrl: string): { markdown: string; images: ArticleArchive['images'] } {
  const images: ArticleArchive['images'] = []
  const byUrl = new Map<string, string>()

  const imageNode = (tag: string): string => {
    const src = attrOf(tag, 'data-src') || attrOf(tag, 'src')
    if (!src.trim()) return ''
    const url = resolveUrl(baseUrl, src)
    let placeholder = byUrl.get(url)
    if (!placeholder) {
      placeholder = `${IMAGE_PLACEHOLDER}${String(images.length + 1).padStart(3, '0')}`
      byUrl.set(url, placeholder)
      images.push({ url, alt: decodeEntities(attrOf(tag, 'alt')), placeholder })
    }
    return `![${decodeEntities(attrOf(tag, 'alt'))}](${placeholder})`
  }

  const inline = (html: string): string => {
    let out = ''
    let rest = html
    // 先把 img 换成占位，再处理其它标签，避免图片被文字化。
    const img = /<img\b[^>]*>/giu
    let match: RegExpExecArray | null
    let last = 0
    while ((match = img.exec(rest)) !== null) {
      out += rest.slice(last, match.index)
      out += imageNode(match[0])
      last = match.index + match[0].length
    }
    out += rest.slice(last)
    out = out
      .replace(/<br\s*\/?>/giu, '\n')
      .replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/giu, (_m, href: string, inner: string) => {
        const label = textOf(inner)
        const url = resolveUrl(baseUrl, decodeEntities(href))
        return label && /^https?:\/\//iu.test(url) ? `[${label}](${url})` : label
      })
      .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/giu, (_m, _tag, inner: string) => {
        const text = textOf(inner)
        return text ? `**${text}**` : ''
      })
      .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/giu, (_m, _tag, inner: string) => {
        const text = textOf(inner)
        return text ? `*${text}*` : ''
      })
      .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/giu, (_m, inner: string) => '`' + textOf(inner).replace(/`/gu, '') + '`')
      .replace(/<[^>]+>/gu, '')
    return decodeEntities(out).replace(/[ \t]+/gu, ' ').replace(/\n{3,}/gu, '\n\n').trim()
  }

  const blocks: string[] = []
  let rest = contentHtml
  // section/div 只当容器：先把它们剥掉，避免外层 section 吞掉内层标题与列表。
  const container = /<\/?(section|div|article|main|span)\b[^>]*>/giu
  rest = rest.replace(container, (tag) => (/^<\/(section|div|article|main)/iu.test(tag) ? '\n' : ''))
  rest = rest.replace(/<\/?span\b[^>]*>/giu, '')
  const block = /<(p|h[1-6]|ul|ol|blockquote|pre|figure)\b[^>]*>([\s\S]*?)<\/\1>/giu
  let match: RegExpExecArray | null
  let last = 0
  while ((match = block.exec(rest)) !== null) {
    const between = rest.slice(last, match.index)
    if (between.trim()) blocks.push(inline(between))
    last = match.index + match[0].length
    const tag = (match[1] ?? '').toLowerCase()
    const inner = match[2] ?? ''
    if (/^h[1-6]$/u.test(tag)) {
      const level = Number(tag.slice(1))
      const title = textOf(inner)
      if (title) blocks.push(`${'#'.repeat(level)} ${title}`)
    } else if (tag === 'ul' || tag === 'ol') {
      const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/giu)]
      const start = tag === 'ol' ? Number(attrOf(match[0], 'start')) || 1 : 0
      // 同一列表的条目收成一段，块之间才留空行。
      const lines = items.flatMap((item, index) => {
        const line = inline(item[1] ?? '')
        return line ? [`${tag === 'ol' ? `${String(start + index)}. ` : '- '}${line}`] : []
      })
      if (lines.length) blocks.push(lines.join('\n'))
    } else if (tag === 'blockquote') {
      const quote = inline(inner)
      if (quote) blocks.push(quote.split('\n').map(line => `> ${line}`).join('\n'))
    } else if (tag === 'pre') {
      const code = textOf(inner)
      if (code) blocks.push('```\n' + code + '\n```')
    } else {
      const line = inline(inner)
      if (line) blocks.push(line)
    }
    // 段落内的图片也要进清单。
    for (const tagMatch of inner.matchAll(/<img\b[^>]*>/giu)) imageNode(tagMatch[0])
  }
  const tail = rest.slice(last)
  if (tail.trim()) blocks.push(inline(tail))

  const markdown = blocks.filter(Boolean).join('\n\n').replace(/\n{3,}/gu, '\n\n').trim()
  return { markdown, images }
}

/** 文件名安全化：去路径分隔符与非法字符，限长。 */
export function safeFileName(title: string, max = 50): string {
  const base = [...title.slice(0, max)].filter(char => /[\p{L}\p{N}\s_-]/u.test(char)).join('').trim()
  return base || 'wechat-article'
}

/**
 * 汇总成归档：frontmatter（标题/作者/时间/原文链接）+ 正文 + 图片清单。
 * @param html - 已抓取的整页 HTML。
 * @param url - 原文地址。
 * @param fetchedAt - 抓取时间（ISO）。
 */
export function archiveArticle(html: string, url: string, fetchedAt = new Date().toISOString()): ArticleArchive {
  const title = extractTitle(html, url)
  const { author, publishDate } = extractMeta(html)
  const contentHtml = extractContentHtml(html)
  const hasContainer = hasContentContainer(html) || contentHtml.trim() !== ''
  const { markdown, images } = contentHtml ? htmlToMarkdown(contentHtml, url) : { markdown: '', images: [] }
  const header = [
    `# ${title}`, '',
    author ? `**作者**：${author}` : '', publishDate ? `**发布时间**：${publishDate}` : '',
    `**原文链接**：${url}`, `**抓取时间**：${fetchedAt.replace('T', ' ').slice(0, 19)}`, '', '---', '',
  ].filter((line, index) => index < 2 || line !== '').join('\n')
  return {
    title, author, publishDate, images,
    markdown: markdown ? `${header}${markdown}\n` : header,
    warning: hasContainer ? (markdown ? '' : '正文没有可转换的内容：可能是动态加载或被平台拦截。') : '没有找到正文容器（#js_content）：可能是动态加载页或不是文章页。',
  }
}

/**
 * 把图片占位换成实际本地路径（下载完成后调用）。
 * @param markdown - 含占位符的正文。
 * @param mapping - 占位符 → 本地相对路径。
 */
export function replaceImagePlaceholders(markdown: string, mapping: Record<string, string>): string {
  let out = markdown
  for (const [placeholder, path] of Object.entries(mapping)) out = out.split(placeholder).join(path)
  return out
}
