/**
 * 原生 HTML 页面的安全边界：模板自带的 HTML 只作为「外观」渲染，
 * 不允许执行脚本、加载外部资源或携带事件属性。
 * 预览 iframe 与面板同源（带鉴权），所以这里必须把危险内容去掉，
 * 而不是依赖 CSP 事后拦截。
 */

/** 允许保留的标签；其余标签只保留其内容（丢弃标签本身）。 */
const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'address', 'article', 'aside', 'b', 'blockquote', 'br', 'button', 'caption',
  'code', 'col', 'colgroup', 'dd', 'del', 'details', 'dialog', 'div', 'dl', 'dt', 'em',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hr', 'i', 'img', 'input', 'ins', 'kbd', 'label', 'legend', 'li', 'main', 'mark',
  'nav', 'ol', 'optgroup', 'option', 'p', 'pre', 'progress', 'q', 's', 'section', 'select',
  'small', 'span', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'textarea',
  'tfoot', 'th', 'thead', 'time', 'tr', 'u', 'ul', 'svg', 'g', 'path', 'circle', 'rect',
  'line', 'polyline', 'polygon', 'ellipse', 'text', 'tspan', 'defs', 'linearGradient',
  'radialGradient', 'stop', 'clipPath', 'mask', 'use', 'title', 'desc', 'style',
])

/** 整段丢弃（连同内容）的标签。 */
const DROPPED_TAGS = new Set([
  'script', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'template', 'noscript',
  'audio', 'video', 'source', 'track', 'canvas', 'frame', 'frameset', 'applet',
])

const ATTR_URL = /^(href|action|formaction)$/iu
const ATTR_RESOURCE = /^(src|srcset|poster|data|xlink:href)$/iu
const SAFE_URL = /^(https?:|mailto:|#|\/|\.)/iu
/** 资源地址只允许内嵌图片与锚点：预览页不应向外部发起任何请求。 */
const SAFE_RESOURCE = /^(data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);|#)/iu

function sanitizeStyle(value: string): string {
  // 去掉可执行/可外链的 CSS：表达式、脚本 URL、@import、外链 url()。
  return value
    .replace(/expression\s*\(/giu, '')
    .replace(/javascript\s*:/giu, '')
    .replace(/@import[^;]*/giu, '')
    .replace(/url\(\s*(['"]?)(?!data:image\/)([^)'"]*)\1\s*\)/giu, 'none')
    .replace(/<\/?style/giu, '')
}

function sanitizeAttrs(attrs: string): string {
  let out = ''
  const pattern = /([^\s=/>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]*))?/gu
  let match: RegExpExecArray | null
  while ((match = pattern.exec(attrs)) !== null) {
    const name = (match[1] ?? '').toLowerCase()
    const raw = match[2]
    const value = raw === undefined ? '' : raw.replace(/^(["'])([\s\S]*)\1$/u, '$2')
    if (!name || name.startsWith('on')) continue
    if (name === 'style') { out += ` style="${sanitizeStyle(value)}"`; continue }
    if (name === 'srcdoc') continue
    if (ATTR_URL.test(name)) {
      if (!SAFE_URL.test(value.trim())) continue
      out += ` ${name}="${value.replace(/"/gu, '&quot;')}"`
      continue
    }
    if (ATTR_RESOURCE.test(name)) {
      if (!SAFE_RESOURCE.test(value.trim())) continue
      out += ` ${name}="${value.replace(/"/gu, '&quot;')}"`
      continue
    }
    out += raw === undefined ? ` ${name}` : ` ${name}="${value.replace(/"/gu, '&quot;')}"`
  }
  return out
}

/** 清理一段 HTML 片段：保留结构、样式与安全属性，去掉脚本与外部资源。 */
export function sanitizeHtml(input: string, limit = 2_000_000): string {
  const source = input.slice(0, limit)
  let out = ''
  let index = 0
  while (index < source.length) {
    const open = source.indexOf('<', index)
    if (open < 0) { out += source.slice(index); break }
    out += source.slice(index, open)
    const close = source.indexOf('>', open)
    if (close < 0) break
    const inner = source.slice(open + 1, close)
    if (inner.startsWith('!--')) {
      const end = source.indexOf('-->', open + 4)
      index = end < 0 ? source.length : end + 3
      continue
    }
    const closing = inner.startsWith('/')
    const nameMatch = /^\/?\s*([a-zA-Z][\w:-]*)/u.exec(inner)
    const name = nameMatch && nameMatch[1] ? nameMatch[1].toLowerCase() : ''
    if (!name) { index = close + 1; continue }
    if (DROPPED_TAGS.has(name)) {
      if (!closing) {
        const end = source.toLowerCase().indexOf(`</${name}`, close)
        const gt = end < 0 ? -1 : source.indexOf('>', end)
        index = gt < 0 ? source.length : gt + 1
      } else {
        index = close + 1
      }
      continue
    }
    if (!ALLOWED_TAGS.has(name)) { index = close + 1; continue }
    if (closing) {
      out += `</${name}>`
    } else {
      const selfClose = inner.trimEnd().endsWith('/')
      const attrs = inner.replace(/^\/?\s*[a-zA-Z][\w:-]*/u, '').replace(/\/\s*$/u, '')
      out += `<${name}${sanitizeAttrs(attrs)}${selfClose ? ' /' : ''}>`
    }
    index = close + 1
  }
  return out
}

/**
 * 从模板 example.html 里取可渲染的部分：head 里的 <style> 与 <body> 内容。
 * 返回的片段仍要经过 sanitizeHtml。
 */
export function extractTemplateHtml(source: string): { styles: string; body: string } {
  const styles = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/giu)].map(match => match[1] ?? '').join('\n')
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/iu.exec(source)
  const withoutBody = bodyMatch ? bodyMatch[0] : source
  const body = bodyMatch ? bodyMatch[1] ?? '' : withoutBody.replace(/<head[^>]*>[\s\S]*?<\/head>/iu, '')
  return { styles, body }
}
