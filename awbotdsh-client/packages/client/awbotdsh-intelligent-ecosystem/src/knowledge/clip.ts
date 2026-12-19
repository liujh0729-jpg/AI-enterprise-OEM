/**
 * 网页剪藏：把公开网页的 HTML 转成可入库的 Markdown（纯字符串处理，不执行脚本、不访问网络）。
 *
 * 借鉴 AFFiNE 的 clipper：先剥离非正文节点，再按块级标签序列化，最后交给知识库
 * importExternal 落库；sourceRef 归一化后用于去重与增量更新。
 */

/** 一次剪藏的结果。 */
export interface ClippedPage {
  url: string
  title: string
  markdown: string
  characters: number
}

const MAX_MARKDOWN = 200_000

const namedEntities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', middot: '·', copy: '©', reg: '®',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
}

/** 解码常见命名实体与数字实体；未知实体原样保留。 */
function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : whole
    }
    return namedEntities[body.toLowerCase()] ?? whole
  })
}

/** 剥掉标签只留文字（行内转换用）。 */
function textOf(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()
}

/** 行内标签转 Markdown：链接、换行、图片替代文本；其余标签只保留文字。 */
function inline(html: string): string {
  let value = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<img\b[^>]*\balt\s*=\s*"([^"]*)"[^>]*>/gi, (_whole, alt: string) => alt)
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<a\b[^>]*\bhref\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_whole, href: string, inner: string) => {
      const label = textOf(inner)
      return /^https?:\/\//i.test(href) && label ? `${label} (${decodeEntities(href)})` : label
    })
  value = textOf(value)
  return value
}

/** 去掉指定标签及其内容（包括嵌套同名标签）。 */
function dropBlocks(html: string, tags: string): string {
  const open = new RegExp(`<(${tags})\\b[^>]*>`, 'gi')
  let value = html
  for (let guard = 0; guard < 100; guard += 1) {
    const match = open.exec(value)
    if (!match) break
    const tag = match[1].toLowerCase()
    const start = match.index
    let depth = 1
    const finder = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi')
    finder.lastIndex = start + match[0].length
    let end = value.length
    for (let step = finder.exec(value); step; step = finder.exec(value)) {
      depth += step[1] ? -1 : 1
      if (depth === 0) { end = step.index + step[0].length; break }
      finder.lastIndex = step.index + step[0].length
    }
    value = value.slice(0, start) + value.slice(end)
    open.lastIndex = start
  }
  return value
}

/** 表格行：每行一个 Markdown 表格行。 */
function tableRow(cells: string): string {
  const values = [...cells.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(match => inline(match[1]))
  return values.length ? `| ${values.join(' | ')} |` : ''
}

/** 块级序列化：标题、段落、列表、代码、引用、表格。 */
function blocks(html: string): string {
  const out: string[] = []
  let rest = html
  const blockPattern = /<(h[1-6]|p|div|section|article|pre|blockquote|ul|ol|table|tr)\b[^>]*>([\s\S]*?)<\/\1>/gi
  const pushParagraph = (raw: string): void => {
    const text = inline(raw)
    if (text) out.push(text)
  }
  let last = 0
  for (let match = blockPattern.exec(rest); match; match = blockPattern.exec(rest)) {
    pushParagraph(rest.slice(last, match.index))
    const tag = match[1].toLowerCase()
    const inner = match[2]
    if (/^h[1-6]$/.test(tag)) {
      const text = inline(inner)
      if (text) out.push(`${'#'.repeat(Number(tag[1]))} ${text}`)
    } else if (tag === 'pre') {
      const code = decodeEntities(inner.replace(/<[^>]*>/g, '')).replace(/\n+$/, '')
      if (code.trim()) out.push('```\n' + code + '\n```')
    } else if (tag === 'blockquote') {
      const text = blocks(inner)
      if (text) out.push(text.split('\n').map(line => `> ${line}`).join('\n'))
    } else if (tag === 'ul' || tag === 'ol') {
      let index = 0
      for (const item of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        index += 1
        const text = inline(item[1])
        if (text) out.push(`${tag === 'ol' ? `${index}.` : '-'} ${text}`)
      }
    } else if (tag === 'table') {
      for (const row of inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const line = tableRow(row[1])
        if (line) out.push(line)
      }
    } else if (tag === 'tr') {
      const line = tableRow(inner)
      if (line) out.push(line)
    } else {
      pushParagraph(inner)
    }
    last = match.index + match[0].length
  }
  pushParagraph(rest.slice(last))
  return out.join('\n\n')
}

/** 取第一个完整匹配的容器内部；不存在时原样返回。 */
function innerOf(html: string, tag: string): string | null {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i').exec(html)
  return match ? match[1] : null
}

/**
 * 剪藏一页 HTML。
 * @param html - 页面源码。
 * @param url - 页面地址，只用于标题兜底与来源标记。
 * @returns 标题、Markdown 与字数；Markdown 截断到 200000 字符。
 */
export function clipHtml(html: string, url: string): ClippedPage {
  const source = html.replace(/\r\n/g, '\n')
  const cleaned = dropBlocks(source, 'script|style|noscript|iframe|svg|template')
  const scope = innerOf(cleaned, 'article') ?? innerOf(cleaned, 'main') ?? innerOf(cleaned, 'body') ?? cleaned
  const rawTitle = innerOf(cleaned, 'title')
  const siteSuffix = rawTitle ? /^(.*?)\s+[-|–—]\s+[^-|–—]+$/u.exec(textOf(rawTitle))?.[1] : undefined
  const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(scope)
  let host = url
  try { host = new URL(url).hostname } catch { /* 非法地址时标题直接回落原文 */ }
  const title = (siteSuffix || (h1 ? textOf(h1[1]) : '') || textOf(rawTitle ?? '') || host).slice(0, 200) || host
  const markdown = blocks(scope)
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
  const clipped = markdown.length > MAX_MARKDOWN
    ? markdown.slice(0, MAX_MARKDOWN) + '\n…（已截断）'
    : markdown
  return { url, title, markdown: clipped, characters: clipped.length }
}

const trackingKeys = /^(?:utm_.*|gclid|fbclid|msclkid|spm|from|share_source|share_medium)$/i

/**
 * 归一化来源标识：去掉 hash 与跟踪参数，保留其余查询串。
 * @param url - 原始链接。
 * @returns 形如 `clip:<归一化 URL>`。
 * @throws 链接不是 http(s) 时抛出中文错误。
 */
export function clipSourceRef(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    throw new Error('链接格式不正确')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('链接格式不正确')
  parsed.hash = ''
  for (const key of [...parsed.searchParams.keys()]) if (trackingKeys.test(key)) parsed.searchParams.delete(key)
  parsed.searchParams.sort()
  return `clip:${parsed.toString()}`
}
