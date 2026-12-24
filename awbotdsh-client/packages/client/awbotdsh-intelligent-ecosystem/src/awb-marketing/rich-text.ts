/**
 * 受限 HTML 的清洗与文本转换：与平台 `@enterprise/contracts` 的 rich-text.ts 同口径。
 *
 * 插件独立运行，不能引用企业平台的 contracts 包，因此这里保留一份等价实现；
 * 文章正文会同时落库与投递到第三方发布页，必须白名单清洗——脚本、事件属性、
 * 危险协议、外链样式全部削掉。改口径时两边一起改，并同步 tests/rich-text.host.spec.ts。
 */

const DROPPED_WITH_CONTENT = ['script', 'style', 'noscript', 'template', 'svg', 'math']

const DROPPED_KEEPING_TEXT = [
  'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'input', 'textarea',
  'select', 'option', 'optgroup', 'button', 'link', 'meta', 'base', 'audio', 'video',
  'canvas', 'marquee', 'details', 'summary', 'dialog',
]

const ALLOWED_TAGS: Record<string, readonly string[]> = {
  p: [], div: [], br: [], span: ['style'], b: [], strong: [], i: [], em: [], u: [], s: [],
  strike: [], del: [], sub: [], sup: [], mark: [], h2: [], h3: [], h4: [], ul: [], ol: [],
  li: [], blockquote: [], a: ['href'], code: [], pre: [], font: ['color'], img: ['src', 'alt', 'width', 'height', 'style'],
}

const ALLOWED_STYLE_PROPERTIES = [
  'color', 'background-color', 'font-weight', 'font-style', 'text-decoration', 'text-align', 'max-width',
]

const SAFE_URL_PROTOCOLS = ['http:', 'https:', 'mailto:']

const ATTRIBUTE_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g

function escapeAttrValue (value: string): string {
  return value
    .replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function isSafeUrl (raw: string): boolean {
  const value = raw.trim().replace(/\s+/g, '')
  if (!value) return false
  if (/^[#/?.]/.test(value)) return true
  try {
    return SAFE_URL_PROTOCOLS.includes(new URL(value).protocol)
  } catch {
    return false
  }
}

function sanitizeStyle (value: string): string {
  const kept: string[] = []
  for (const declaration of value.split(';')) {
    const index = declaration.indexOf(':')
    if (index < 0) continue
    const prop = declaration.slice(0, index).trim().toLowerCase()
    const rawValue = declaration.slice(index + 1).trim()
    if (!ALLOWED_STYLE_PROPERTIES.includes(prop)) continue
    if (/url\(|expression|javascript:|@|<|>|\\/i.test(rawValue)) continue
    if (!/^[\w\s#(),.%/-]+$/.test(rawValue)) continue
    kept.push(`${prop}:${rawValue}`)
  }
  return kept.join(';')
}

function rewritePass (html: string): string {
  return html.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g, (_match, closing: string, nameRaw: string, attrText: string) => {
    const name = nameRaw.toLowerCase()
    const allowedAttrs = ALLOWED_TAGS[name]
    if (!allowedAttrs) return ''
    if (closing) return `</${name}>`
    let selfClosing = attrText.trimEnd().endsWith('/')
    const body = selfClosing ? attrText.trimEnd().slice(0, -1) : attrText
    const kept: string[] = []
    ATTRIBUTE_RE.lastIndex = 0
    for (let token = ATTRIBUTE_RE.exec(body); token !== null; token = ATTRIBUTE_RE.exec(body)) {
      const attr = (token[1] ?? '').toLowerCase()
      if (!allowedAttrs.includes(attr)) continue
      const value = token[2] ?? token[3] ?? token[4] ?? ''
      if (attr === 'href') {
        if (!isSafeUrl(value)) continue
        kept.push(`href="${escapeAttrValue(value.trim())}"`)
      } else if (attr === 'src') {
        if (!isSafeUrl(value)) continue
        kept.push(`src="${escapeAttrValue(value.trim())}"`)
      } else if (attr === 'alt') {
        kept.push(`alt="${escapeAttrValue(value.slice(0, 200))}"`)
      } else if (attr === 'width' || attr === 'height') {
        if (!/^\d{1,5}$/.test(value.trim())) continue
        kept.push(`${attr}="${value.trim()}"`)
      } else if (attr === 'style') {
        const style = sanitizeStyle(value)
        if (style) kept.push(`style="${escapeAttrValue(style)}"`)
      } else if (attr === 'color') {
        if (!/^#[0-9a-f]{3,8}$|^[a-z]+$/i.test(value.trim())) continue
        kept.push(`color="${escapeAttrValue(value.trim())}"`)
      }
    }
    if (name === 'br' || name === 'img') selfClosing = true
    return `<${name}${kept.length ? ' ' + kept.join(' ') : ''}${selfClosing ? '/' : ''}>`
  })
}

/** 清洗成「可安全落库并可投递到第三方页面」的 HTML。 */
export function sanitizeRichTextHtml (input: string): string {
  if (!input) return ''
  let html = input
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<![^>]*>/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
  for (const tag of DROPPED_WITH_CONTENT) {
    html = html.replace(new RegExp(`<${tag}\\b(?![\\s\\S]*<\\/${tag}\\s*>)[\\s\\S]*$`, 'gi'), '')
    html = html.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), '')
    html = html.replace(new RegExp(`<${tag}\\b[^>]*/?>`, 'gi'), '')
  }
  for (const tag of DROPPED_KEEPING_TEXT) {
    html = html.replace(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'gi'), '$1')
  }
  let pass = html
  for (let i = 0; i < 6; i += 1) {
    const next = rewritePass(pass)
    if (next === pass) break
    pass = next
  }
  return pass
    .replace(/(?:<br\/?>\s*){3,}/gi, '<br><br>')
    .replace(/(?:<p><\/p>\s*){3,}/gi, '<p></p>')
    // A bare `<` left by an unclosed tag (e.g. `<a href="javascript:...` with no `>`)
    // would be completed by the browser using later markup. Escape every remaining
    // `<` that does not start a well-formed tag so no tag can be reassembled.
    .replace(/<(?![a-z!/][a-z0-9-]*(?:\s[^<>]*)?\/?>)/gi, '&lt;')
    .trim()
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decodeRichTextEntities (text: string): string {
  // Out-of-range or surrogate code points would throw RangeError; keep the raw text instead.
  const codePoint = (match: string, value: string, radix: number): string => {
    const code = parseInt(value, radix)
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : match
  }
  return text
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => codePoint(match, hex, 16))
    .replace(/&#(\d+);/g, (match, dec: string) => codePoint(match, dec, 10))
    .replace(/&([a-z]+);/gi, (match, name: string) => {
      const value = NAMED_ENTITIES[name.toLowerCase()]
      return value === undefined ? match : value
    })
}

function collapseNewlines (text: string): string {
  return text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 富文本 → 纯文本：动态/图文渠道只吃这个（段落/换行保留，列表转「· 」。 */
export function richTextToPlainText (html: string): string {
  if (!html) return ''
  const text = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|ul|ol|blockquote|pre)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '· ')
    .replace(/<[^>]*>/g, '')
  return collapseNewlines(decodeRichTextEntities(text)).replace(/\u00a0/g, ' ')
}

/** 界面计数用：样式标记不占用户的字数额度。 */
export function richTextVisibleLength (html: string): number {
  return richTextToPlainText(html || '').length
}

/** 纯文本 → 富文本：段落成 <p>、行内换行成 <br>。 */
export function plainTextToRichHtml (text: string): string {
  if (!text) return ''
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return escaped.split(/\n{2,}/).map(paragraph => `<p>${paragraph.replace(/\n/g, '<br>')}</p>`).join('')
}

/** 一篇文章归档：元信息、正文 Markdown 与图片清单。 */
export interface ArticleMarkdown {
  title: string
  author: string
  publishDate: string
  markdown: string
  images: Array<{ url: string, alt: string, placeholder: string }>
  warning: string
}

/** 从 open 标签后按 div 配对深度截出容器内容（嵌套 div 不会提前截断）。 */
function sliceBalancedDiv (html: string, openEnd: number): string {
  const tag = /<(\/?)div\b[^>]*>/giu
  tag.lastIndex = openEnd
  let depth = 1
  let match: RegExpExecArray | null
  while ((match = tag.exec(html)) !== null) {
    depth += match[1] === '/' ? -1 : 1
    if (depth === 0) return html.slice(openEnd, match.index)
  }
  return html.slice(openEnd)
}

/** 正文容器：公众号文章的 #js_content / .rich_media_content。 */
export function extractArticleBody (html: string): string {
  const byId = /<div[^>]*id=["']js_content["'][^>]*>/iu.exec(html)
  if (byId) return sliceBalancedDiv(html, byId.index + byId[0].length)
  const byClass = /<div[^>]*class=["'][^"']*rich_media_content[^"']*["'][^>]*>/iu.exec(html)
  return byClass ? sliceBalancedDiv(html, byClass.index + byClass[0].length) : ''
}

/** 页面里是否存在正文容器（即使为空）。 */
export function hasArticleBody (html: string): boolean {
  return /id=["']js_content["']/iu.test(html) || /class=["'][^"']*rich_media_content/iu.test(html)
}

function attrOf (tag: string, name: string): string {
  const match = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'iu').exec(tag)
  return match ? (match[1] ?? match[2] ?? '') : ''
}

function textOnly (html: string): string {
  return decodeRichTextEntities(html.replace(/<[^>]*>/gu, ' ')).replace(/\s+/gu, ' ').trim()
}

function resolveUrl (base: string, src: string): string {
  const value = src.trim()
  let resolved: string
  if (/^https?:\/\//iu.test(value)) resolved = value
  else if (value.startsWith('//')) resolved = 'https:' + value
  else {
    try { resolved = new URL(value, base).toString() } catch { return '' }
  }
  // Only http(s) may reach download tasks or the panel's open flow; `javascript:`,
  // `data:` and other schemes are dropped.
  try {
    const protocol = new URL(resolved).protocol
    return protocol === 'http:' || protocol === 'https:' ? resolved : ''
  } catch {
    return ''
  }
}

/**
 * 已抓取的页面 HTML → 文章归档（Markdown + 图片清单）。
 *
 * 抓取由调用方完成：营销插件的下载 / 链接转化先用宿主网页抓取能力取 HTML，
 * 再调用这里解析；图片交给现有下载任务存进数字资产仓库。
 * @param html - 整页 HTML。
 * @param url - 原文地址，用于补全相对链接。
 * @param fetchedAt - 抓取时间（ISO）。
 */
export function articleToMarkdown (html: string, url: string, fetchedAt = new Date().toISOString()): ArticleMarkdown {
  const heading = /<(h1|h2)[^>]*class=["'][^"']*rich_media_title[^"']*["'][^>]*>([\s\S]*?)<\/\1>/iu.exec(html)
  const og = /<meta[^>]*property=["']og:title["'][^>]*>/iu.exec(html)
  const title = heading?.[2] ? textOnly(heading[2]) : og ? decodeRichTextEntities(attrOf(og[0], 'content')).trim() : ''
  const authorTag = /<span[^>]*class=["'][^"']*rich_media_meta_nickname[^"']*["'][^>]*>([\s\S]*?)<\/span>/iu.exec(html)
  const dateTag = /<em[^>]*class=["'][^"']*rich_media_meta_text[^"']*["'][^>]*>([\s\S]*?)<\/em>/iu.exec(html)
  const body = extractArticleBody(html)
  const bodyPresent = body.trim() !== '' || hasArticleBody(html)
  const images: ArticleMarkdown['images'] = []
  const seen = new Map<string, string>()
  const imageNode = (tag: string): string => {
    const src = attrOf(tag, 'data-src') || attrOf(tag, 'src')
    if (!src.trim()) return ''
    const absolute = resolveUrl(url, src)
    let placeholder = seen.get(absolute)
    if (!placeholder) {
      placeholder = `wechat-img-${String(images.length + 1).padStart(3, '0')}`
      seen.set(absolute, placeholder)
      images.push({ url: absolute, alt: decodeRichTextEntities(attrOf(tag, 'alt')), placeholder })
    }
    return `![${decodeRichTextEntities(attrOf(tag, 'alt'))}](${placeholder})`
  }
  const inline = (source: string): string => {
    let out = ''
    let last = 0
    for (const match of source.matchAll(/<img\b[^>]*>/giu)) {
      out += source.slice(last, match.index)
      out += imageNode(match[0])
      last = match.index + match[0].length
    }
    out += source.slice(last)
    return decodeRichTextEntities(out
      .replace(/<br\s*\/?>/giu, '\n')
      .replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/giu, (_m, href: string, inner: string) => {
        const label = textOnly(inner)
        const target = resolveUrl(url, decodeRichTextEntities(href))
        return label && /^https?:\/\//iu.test(target) ? `[${label}](${target})` : label
      })
      .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/giu, (_m, _tag, inner: string) => textOnly(inner) ? `**${textOnly(inner)}**` : '')
      .replace(/<[^>]+>/gu, ''))
      .replace(/[ \t]+/gu, ' ').trim()
  }
  const blocks: string[] = []
  let last = 0
  // section/div/span 只当容器：先剥掉，避免外层 section 吞掉内层标题与列表。
  const bodyText = body
    .replace(/<\/?(section|div|article|main)\b[^>]*>/giu, tag => (tag.startsWith('</') ? '\n' : ''))
    .replace(/<\/?span\b[^>]*>/giu, '')
  for (const match of bodyText.matchAll(/<(p|h[1-6]|ul|ol|blockquote|pre|figure)\b[^>]*>([\s\S]*?)<\/\1>/giu)) {
    const between = bodyText.slice(last, match.index)
    if (between.trim()) blocks.push(inline(between))
    last = match.index + match[0].length
    const tag = (match[1] ?? '').toLowerCase()
    const inner = match[2] ?? ''
    if (/^h[1-6]$/u.test(tag)) {
      const text = textOnly(inner)
      if (text) blocks.push('#'.repeat(Number(tag.slice(1))) + ' ' + text)
    } else if (tag === 'ul' || tag === 'ol') {
      const items = [...inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/giu)]
      const start = Number(attrOf(match[0], 'start')) || 1
      // 同一列表的条目收成一段，块之间才留空行。
      const lines = items.flatMap((item, index) => {
        const line = inline(item[1] ?? '')
        return line ? [(tag === 'ol' ? String(start + index) + '. ' : '- ') + line] : []
      })
      if (lines.length) blocks.push(lines.join('\n'))
    } else if (tag === 'blockquote') {
      const quote = inline(inner)
      if (quote) blocks.push(quote.split('\n').map(line => '> ' + line).join('\n'))
    } else if (tag === 'pre') {
      const code = textOnly(inner)
      if (code) blocks.push('```\n' + code + '\n```')
    } else {
      const line = inline(inner)
      if (line) blocks.push(line)
    }
    for (const image of inner.matchAll(/<img\b[^>]*>/giu)) imageNode(image[0])
  }
  const tail = bodyText.slice(last)
  if (tail.trim()) blocks.push(inline(tail))
  const content = blocks.filter(Boolean).join('\n\n').replace(/\n{3,}/gu, '\n\n').trim()
  const header = [
    '# ' + (title || '微信文章'),
    authorTag?.[1] ? '**作者**：' + textOnly(authorTag[1]) : '',
    dateTag?.[1] ? '**发布时间**：' + textOnly(dateTag[1]) : '',
    '**原文链接**：' + url,
    '**抓取时间**：' + fetchedAt.replace('T', ' ').slice(0, 19),
    '', '---', '',
  ].filter((line, index) => index < 1 || line !== '').join('\n')
  return {
    title: title || '微信文章',
    author: authorTag?.[1] ? textOnly(authorTag[1]) : '',
    publishDate: dateTag?.[1] ? textOnly(dateTag[1]) : '',
    markdown: content ? header + content + '\n' : header,
    images,
    warning: bodyPresent ? (content ? '' : '正文没有可转换的内容：可能是动态加载或被平台拦截。') : '没有找到正文容器（#js_content）：可能是动态加载页或不是文章页。',
  }
}
