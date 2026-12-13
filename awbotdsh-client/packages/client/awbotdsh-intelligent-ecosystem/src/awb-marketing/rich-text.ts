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
    .trim()
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

export function decodeRichTextEntities (text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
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
