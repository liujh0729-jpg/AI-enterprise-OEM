/**
 * 演示画布的放映页面：把帧渲染成一页自包含 HTML（键盘翻页、缩放适配、打印分页）。
 *
 * 帧内容在渲染时解析：Markdown 走本插件已有的块解析，表格走数据视图，
 * 思维导图与 PPT 页只取文本纲要；HTML 原型以 iframe 指向同源预览接口。
 * 所有用户内容都先转义再做结构，避免帧内容变成可执行脚本。
 */
import { parseMarkdownBlocks } from '../../shared/markdown-blocks.ts'
import { fetchUrlIssue } from '../../shared/url-policy.ts'
import { runView } from '../data-view.js'
import type { DailyField, DailyRow } from '../types.js'
import type { PresentationDeck, PresentationFrame } from './types.js'

/** 一帧解析后的放映内容。 */
export interface FrameContent {
  title: string
  /** 可直接放进 <section> 的 HTML（已转义用户文本）。 */
  html: string
  /** 来源说明，放映页脚显示。 */
  source: string
}

/** 帧内容解析器：由服务注入，缺省来源返回可行动的占位说明。 */
export interface FrameResolver {
  pptSlide(deckId: number, slideId: string): { title: string; lines: string[] } | null
  table(tableId: number, view?: Record<string, unknown>): { name: string; fields: DailyField[]; rows: DailyRow[] } | null
  /** 思维导图导出是异步的（读库并序列化）。 */
  mindmap(id: string, sheetId?: string): Promise<{ title: string; outline: string } | null>
  prototypePage(id: string, pageId?: string): { title: string; previewUrl: string } | null
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character)
}

/**
 * 嵌入帧允许的主机：只放行外部 https 页面。
 * 宿主自身 origin 无从在渲染时得知（渲染是纯函数，没有请求上下文），
 * 因此按“可能指向宿主或本机”的主机一律拒绝：localhost / 回环与保留地址、
 * 不带顶级域名的单标签主机名（内网与宿主别名），以及内部专用域名后缀。
 * @param value - 帧里的嵌入地址。
 * @returns 可嵌入时返回解析后的 URL，否则返回 null。
 */
function embedUrl(value: string): URL | null {
  if (fetchUrlIssue(value)) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost')) return null
  // 单标签主机名（含 IPv6 字面量里的短写）没有公共后缀，只会是本机或内网别名。
  if (!host.includes('.') && !host.includes(':')) return null
  return url
}

/** Markdown 帧：解析成块后按最简结构输出，标题层级降一级以内保持可读。 */
function markdownHtml(markdown: string): string {
  const blocks = parseMarkdownBlocks(markdown)
  const parts: string[] = []
  let list: string[] = []
  const flushList = (): void => {
    if (list.length) parts.push(`<ul>${list.join('')}</ul>`)
    list = []
  }
  for (const block of blocks) {
    if (block.kind === 'list-item') {
      list.push(`<li>${escapeHtml(block.text)}</li>`)
      continue
    }
    flushList()
    if (block.kind === 'heading') {
      const level = Math.min(6, Math.max(2, (block.level ?? 1) + 1))
      parts.push(`<h${level}>${escapeHtml(block.text)}</h${level}>`)
    } else if (block.kind === 'paragraph') {
      parts.push(`<p>${escapeHtml(block.text).replace(/\n/g, '<br>')}</p>`)
    } else if (block.kind === 'quote') {
      parts.push(`<blockquote>${escapeHtml(block.text)}</blockquote>`)
    } else if (block.kind === 'code') {
      parts.push(`<pre><code>${escapeHtml(block.text)}</code></pre>`)
    } else if (block.kind === 'table-row') {
      parts.push(`<pre class="table-row">${escapeHtml(block.text)}</pre>`)
    } else if (block.kind === 'divider') {
      parts.push('<hr>')
    }
  }
  flushList()
  return parts.join('\n')
}

/** 表格帧：复用数据视图的筛选/排序/分组，放映页只展示前 20 行。 */
function tableViewHtml(input: { name: string; fields: DailyField[]; rows: DailyRow[] }, view?: Record<string, unknown>): string {
  const raw = view && typeof view === 'object' && !Array.isArray(view) ? view : {}
  const keys = new Set(input.fields.map(field => field.fieldKey))
  const filters = (Array.isArray(raw.filters) ? raw.filters : [])
    .flatMap(item => (item && typeof item === 'object' && !Array.isArray(item) ? [item as Record<string, unknown>] : []))
    .filter(item => keys.has(String(item.key ?? '')))
    .map(item => ({ key: String(item.key), op: String(item.op ?? 'is') as never, ...(item.value !== undefined ? { value: item.value } : {}) }))
  const sorts = (Array.isArray(raw.sorts) ? raw.sorts : [])
    .flatMap(item => (item && typeof item === 'object' && !Array.isArray(item) ? [item as Record<string, unknown>] : []))
    .filter(item => keys.has(String(item.key ?? '')))
    .map(item => ({ key: String(item.key), direction: item.direction === 'desc' ? 'desc' as const : 'asc' as const }))
  const result = runView(input.fields, input.rows, { filters, sorts })
  const fields = input.fields.slice(0, 10)
  const rows = result.rows.slice(0, 20)
  const head = fields.map(field => `<th>${escapeHtml(field.name)}</th>`).join('')
  const body = rows.map(row => `<tr>${fields.map(field => {
    const value = row.data[field.fieldKey]
    return `<td>${escapeHtml(value === undefined || value === null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value))}</td>`
  }).join('')}</tr>`).join('\n')
  return `<p class="meta">${escapeHtml(input.name)} · 共 ${result.total} 行，显示 ${rows.length} 行</p><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`
}

/**
 * 解析一帧的放映内容。
 * @param frame - 帧定义。
 * @param resolver - 访问已有产物的解析器。
 * @returns 标题、HTML 与来源说明；来源不存在时 html 是可行动的占位说明。
 */
export async function resolveFrame(frame: PresentationFrame, resolver: FrameResolver): Promise<FrameContent> {
  const source = frame.source
  if (source.kind === 'markdown') {
    return { title: frame.title, html: markdownHtml(source.markdown), source: 'Markdown' }
  }
  if (source.kind === 'ppt-slide') {
    const slide = resolver.pptSlide(source.deckId, source.slideId)
    return slide
      ? { title: frame.title || slide.title, html: slide.lines.map(line => `<p>${escapeHtml(line)}</p>`).join('\n'), source: `PPT #${source.deckId}` }
      : { title: frame.title, html: '<p class="missing">引用的演示文稿或页面不存在：请先在 PPT 中打开项目并确认页面 id。</p>', source: 'PPT' }
  }
  if (source.kind === 'table-view') {
    const table = resolver.table(source.tableId, source.view)
    return table
      ? { title: frame.title || table.name, html: tableViewHtml(table, source.view), source: `多维表格 #${source.tableId}` }
      : { title: frame.title, html: '<p class="missing">引用的本地多维表格不存在：请先在表格中确认表 id。</p>', source: '多维表格' }
  }
  if (source.kind === 'mindmap') {
    const map = await resolver.mindmap(source.mindmapId, source.sheetId)
    return map
      ? { title: frame.title || map.title, html: markdownHtml(map.outline), source: `思维导图 ${source.mindmapId}` }
      : { title: frame.title, html: '<p class="missing">引用的思维导图不存在：请先在思维导图中确认文档 id。</p>', source: '思维导图' }
  }
  if (source.kind === 'embed') {
    // 外站页面放进沙箱 iframe：不给同源权限（allow-scripts + allow-same-origin 同时开可被解沙箱），
    // 也不许它弹窗逃逸或顶层跳转。指向宿主自身或本机的地址即使没有同源权限也拒绝：
    // 它与页面里其它帧组合起来就能绕过沙箱。只看 https 的外部源。
    const url = embedUrl(source.url)
    if (!url) {
      return { title: frame.title, html: '<p class="missing">嵌入地址不可用：只允许外部 https 页面。</p>', source: '嵌入' }
    }
    return {
      title: frame.title || url.hostname,
      html: `<iframe class="embed" src="${escapeHtml(url.href)}" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" loading="lazy" title="${escapeHtml(frame.title || '嵌入页面')}"></iframe>`,
      source: `嵌入 ${url.hostname}`,
    }
  }
  const page = resolver.prototypePage(source.prototypeId, source.pageId)
  // 原型预览与面板同源：不给 sandbox 就等于让它执行同源脚本，因此只放行脚本、不给同源。
  return page
    ? { title: frame.title || page.title, html: `<iframe sandbox="allow-scripts" src="${escapeHtml(page.previewUrl)}" title="${escapeHtml(page.title)}"></iframe>`, source: `HTML 原型 ${source.prototypeId}` }
    : { title: frame.title, html: '<p class="missing">引用的原型或页面不存在：请先在原型画布中确认 id。</p>', source: 'HTML 原型' }
}

/** 放映页样式：深色背景、16:9 帧、可打印。 */
const STYLE = `
:root{color-scheme:light dark}
*{box-sizing:border-box}
html,body{margin:0;height:100%;font:16px/1.6 system-ui,"PingFang SC","Microsoft YaHei",sans-serif}
body{background:#111;color:#eee;overflow:hidden}
main{height:100%;display:flex;align-items:center;justify-content:center}
section{display:none;width:min(92vw,1280px);max-height:92vh;overflow:auto;padding:40px 48px;border-radius:12px;background:var(--frame,#fff);color:#1a1a1a;box-shadow:0 12px 40px rgba(0,0,0,.5)}
section.active{display:block}
section h1{font-size:2em;margin:.2em 0 .6em}
section h2{font-size:1.6em}section h3{font-size:1.3em}
section p{margin:.5em 0}
section pre{background:#f4f4f5;padding:12px;border-radius:8px;overflow:auto;font-size:.85em}
section blockquote{border-left:3px solid #999;margin:0;padding-left:12px;color:#555}
section table{border-collapse:collapse;width:100%;font-size:.85em;margin-top:12px}
section th,section td{border:1px solid #ddd;padding:6px 8px;text-align:left}
section th{background:#f0f2f4}
section iframe{width:100%;height:60vh;border:1px solid #ddd;border-radius:8px}
section iframe.embed{height:70vh;background:#fff}
section .meta{color:#666;font-size:.85em}
section .missing{color:#a33}
footer{position:fixed;bottom:12px;left:0;right:0;display:flex;justify-content:space-between;padding:0 24px;font-size:12px;color:#999}
footer .dots{letter-spacing:6px}
@media print{
  body{background:#fff;overflow:visible}
  main{display:block;height:auto}
  section{display:block!important;page-break-after:always;box-shadow:none;max-height:none;width:100%;overflow:visible;padding:24px}
  footer{display:none}
}
`

const SCRIPT = `
const sections=[...document.querySelectorAll('section')];
const dots=document.querySelector('.dots');
let current=Math.max(0,sections.findIndex(section=>section.classList.contains('active')));
function show(index){
  current=Math.min(sections.length-1,Math.max(0,index));
  sections.forEach((section,i)=>section.classList.toggle('active',i===current));
  if(dots)dots.textContent=sections.map((_,i)=>i===current?'●':'○').join('');
  history.replaceState(null,'','#'+(current+1));
}
document.addEventListener('keydown',event=>{
  if(['ArrowRight','ArrowDown','PageDown',' '].includes(event.key)){event.preventDefault();show(current+1);}
  else if(['ArrowLeft','ArrowUp','PageUp'].includes(event.key)){event.preventDefault();show(current-1);}
  else if(event.key==='Home')show(0);
  else if(event.key==='End')show(sections.length-1);
});
document.addEventListener('click',event=>{
  if(event.target.closest('a,iframe'))return;
  show(event.clientX<innerWidth/3?current-1:current+1);
});
const initial=Number(location.hash.slice(1))-1;
show(Number.isInteger(initial)&&initial>=0?initial:current);
`

/**
 * 生成放映页 HTML。
 * @param deck - 演示画布。
 * @param resolver - 访问已有产物的解析器。
 * @returns 自包含的放映页；帧按放映顺序排列，隐藏帧被跳过。
 */
export async function renderPresentationHtml(deck: PresentationDeck, resolver: FrameResolver): Promise<string> {
  const frames = deck.frames
    .filter(frame => !frame.hidden)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
  const sections = await Promise.all(frames.map(async (frame, index) => {
    const content = await resolveFrame(frame, resolver)
    return `<section${index === 0 ? ' class="active"' : ''} data-frame="${escapeHtml(frame.id)}">
<h1>${escapeHtml(content.title || '未命名帧')}</h1>
${content.html}
<p class="meta">第 ${index + 1} 帧 · ${escapeHtml(content.source)}</p>
</section>`
  }))
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(deck.title)} · 演示画布</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${sections.join('\n') || '<section class="active"><h1>空画布</h1><p>还没有帧：先在演示画布里添加帧。</p></section>'}
</main>
<footer><span>${escapeHtml(deck.title)}</span><span class="dots"></span><span>← → 翻页 · 点击两侧</span></footer>
<script data-proto-fixed>${SCRIPT}</script>
</body>
</html>
`
}
