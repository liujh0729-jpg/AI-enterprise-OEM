/**
 * SVG 渲染：只消费 LayoutResult，不重新测量文字。
 * 同一份输出用于界面预览、缩略图、图片导出与 PDF 栅格化。
 */
import { escapeXml } from '../../shared/xml.ts'
import { layoutSheet, type LayoutDecoration, type LayoutEdge, type LayoutNode } from './layout.ts'
import type { MindMapSheet } from './types.ts'

export interface SvgOptions {
  background?: 'theme' | 'white' | 'transparent'
  includeNotes?: boolean
  interactive?: boolean
  resolveImage?: (src: string) => string | null
}

function markerBadge(marker: string, x: number, y: number): string {
  const size = 16
  const priority = /^priority-([1-5])$/u.exec(marker)
  if (priority) {
    const colors = ['#e5484d', '#f76808', '#f2a900', '#46a758', '#5b8def']
    const color = colors[Math.max(0, Math.min(4, Number(priority[1]) - 1))] as string
    return `<circle cx="${x + size / 2}" cy="${y + size / 2}" r="${size / 2}" fill="${color}"/><text x="${x + size / 2}" y="${y + size / 2 + 4}" font-size="10" fill="#fff" text-anchor="middle" font-family="Arial, sans-serif">${escapeXml(priority[1] ?? '')}</text>`
  }
  const task = /^task-(start|quarter|half|3quar|done|pause)$/u.exec(marker)
  if (task) {
    const progress = { start: 0, quarter: 25, half: 50, '3quar': 75, done: 100, pause: -1 } as const
    const value = progress[(task[1] ?? 'start') as keyof typeof progress]
    const color = value === 100 ? '#46a758' : '#8a919e'
    const label = value === -1 ? 'Ⅱ' : `${value}`
    return `<circle cx="${x + size / 2}" cy="${y + size / 2}" r="${size / 2 - 1}" fill="none" stroke="${color}" stroke-width="1.5"/><text x="${x + size / 2}" y="${y + size / 2 + 3}" font-size="8" fill="${color}" text-anchor="middle" font-family="Arial, sans-serif">${label}</text>`
  }
  const flag = /^flag-(red|blue|green|yellow)$/u.exec(marker)
  if (flag) {
    const colors = { red: '#e5484d', blue: '#5b8def', green: '#46a758', yellow: '#f2a900' } as const
    return `<path d="M ${x + 4} ${y + 2} V ${y + 15} M ${x + 4} ${y + 2} H ${x + 14} L ${x + 11} ${y + 7} L ${x + 14} ${y + 12} H ${x + 4}" fill="${colors[(flag[1] ?? 'red') as keyof typeof colors]}" stroke="${colors[(flag[1] ?? 'red') as keyof typeof colors]}" stroke-width="1"/>`
  }
  const star = /^star-(red|yellow|blue|green)$/u.exec(marker)
  if (star) {
    const colors = { red: '#e5484d', yellow: '#f2a900', blue: '#5b8def', green: '#46a758' } as const
    const cx = x + size / 2
    const cy = y + size / 2
    const points: string[] = []
    for (let index = 0; index < 10; index += 1) {
      const radius = index % 2 === 0 ? 7 : 3
      const angle = (Math.PI / 5) * index - Math.PI / 2
      points.push(`${cx + Math.cos(angle) * radius},${cy + Math.sin(angle) * radius}`)
    }
    return `<polygon points="${points.join(' ')}" fill="${colors[(star[1] ?? 'yellow') as keyof typeof colors]}"/>`
  }
  const people = /^people-(red|blue|green|yellow|purple|orange)$/u.exec(marker)
  if (people) {
    const colors = { red: '#e5484d', blue: '#5b8def', green: '#46a758', yellow: '#f2a900', purple: '#b07be0', orange: '#f76808' } as const
    const color = colors[(people[1] ?? 'blue') as keyof typeof colors]
    return `<circle cx="${x + size / 2}" cy="${y + 5}" r="3.5" fill="${color}"/><path d="M ${x + 3} ${y + 15} Q ${x + size / 2} ${y + 7}, ${x + 13} ${y + 15}" fill="${color}"/>`
  }
  if (marker.startsWith('smiley-')) {
    return `<circle cx="${x + size / 2}" cy="${y + size / 2}" r="${size / 2 - 1}" fill="#f2a900"/><circle cx="${x + 5}" cy="${y + 6}" r="1" fill="#5b3a00"/><circle cx="${x + 11}" cy="${y + 6}" r="1" fill="#5b3a00"/><path d="M ${x + 4} ${y + 10} Q ${x + 8} ${y + 13}, ${x + 12} ${y + 10}" fill="none" stroke="#5b3a00" stroke-width="1"/>`
  }
  const symbol = marker === 'symbol-question' ? '?' : marker === 'symbol-exclam' ? '!' : marker === 'other-yes' ? '✓' : marker === 'other-no' ? '×' : marker === 'other-lock' ? 'L' : marker === 'other-unlock' ? 'U' : '·'
  return `<circle cx="${x + size / 2}" cy="${y + size / 2}" r="${size / 2 - 1}" fill="${marker.startsWith('other-') ? '#8a919e' : '#5b8def'}"/><text x="${x + size / 2}" y="${y + size / 2 + 4}" font-size="10" fill="#fff" text-anchor="middle" font-family="Arial, sans-serif">${symbol}</text>`
}

function nodeShape(node: LayoutNode, radius: number): string {
  const shape = node.style?.shape
  if (shape === 'rect') return `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" fill="${node.fill}" stroke="${node.stroke}" stroke-width="${node.depth === 0 ? 0 : 1.4}"/>`
  if (shape === 'underline') {
    return `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="${radius}" fill="none" stroke="none"/>`
      + `<path d="M ${node.x + 4} ${node.y + node.h - 2} H ${node.x + node.w - 4}" stroke="${node.stroke}" stroke-width="2.4" stroke-linecap="round"/>`
  }
  if (shape === 'ellipse') return `<ellipse cx="${node.x + node.w / 2}" cy="${node.y + node.h / 2}" rx="${node.w / 2}" ry="${node.h / 2}" fill="${node.fill}" stroke="${node.stroke}" stroke-width="${node.depth === 0 ? 0 : 1.4}"/>`
  return `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="${radius}" fill="${node.fill}" stroke="${node.stroke}" stroke-width="${node.depth === 0 ? 0 : 1.4}"/>`
}

function renderNode(node: LayoutNode, options: SvgOptions): string {
  const radius = node.depth === 0 ? 14 : 10
  const parts: string[] = []
  const attrs = options.interactive ? ` data-id="${escapeXml(node.id)}" data-x="${node.x}" data-y="${node.y}" data-w="${node.w}" data-h="${node.h}" class="mm-node"` : ''
  parts.push(`<g${attrs}>`)
  parts.push(nodeShape(node, radius))
  if (node.depth > 0) {
    parts.push(`<rect x="${node.x}" y="${node.y + 8}" width="3" height="${Math.max(12, node.h - 16)}" rx="1.5" fill="${node.color}"/>`)
  }
  if (node.markers.length) {
    node.markers.slice(0, 6).forEach((marker, index) => {
      parts.push(markerBadge(marker, node.x + 8 + index * 18, node.y + 6))
    })
  }
  const markerOffset = node.markers.length ? 22 : 0
  const textTop = node.y + markerOffset + (node.h - markerOffset) / 2 - (node.lines.length * node.fontSize * 1.35) / 2
  const weight = node.style?.bold ? 700 : node.depth === 0 ? 700 : node.depth === 1 ? 600 : 400
  const slant = node.style?.italic ? ' font-style="italic"' : ''
  node.lines.forEach((line, index) => {
    const y = textTop + index * node.fontSize * 1.35 + node.fontSize * 0.95
    parts.push(`<text x="${node.x + node.w / 2}" y="${y}" font-size="${node.fontSize}" fill="${node.textColor}" text-anchor="middle" font-family="system-ui, 'Microsoft YaHei', 'Noto Sans SC', sans-serif" font-weight="${weight}"${slant}>${escapeXml(line)}</text>`)
  })
  if (node.image) {
    const href = node.imageSrc && options.resolveImage ? options.resolveImage(node.imageSrc) : null
    if (href) {
      parts.push(`<image x="${node.x + node.image.x}" y="${node.y + node.image.y}" width="${node.image.w}" height="${node.image.h}" href="${escapeXml(href)}" preserveAspectRatio="xMidYMid meet"/>`)
    } else {
      parts.push(`<rect x="${node.x + node.image.x}" y="${node.y + node.image.y}" width="${node.image.w}" height="${node.image.h}" rx="6" fill="${node.fill}" stroke="${node.stroke}" stroke-dasharray="4 3"/>`)
      parts.push(`<text x="${node.x + node.image.x + node.image.w / 2}" y="${node.y + node.image.y + node.image.h / 2 + 4}" font-size="11" fill="${node.textColor}" text-anchor="middle">图片</text>`)
    }
  }
  if (node.labels.length) {
    const shown = node.labels.slice(0, 3)
    let x = node.x + 4
    const y = node.y - 20
    shown.forEach((label) => {
      const width = Math.max(28, label.length * 12 + 14)
      parts.push(`<rect x="${x}" y="${y}" width="${width}" height="17" rx="8.5" fill="${node.color}22" stroke="${node.color}55"/>`)
      parts.push(`<text x="${x + width / 2}" y="${y + 12}" font-size="10" fill="${node.textColor}" text-anchor="middle">${escapeXml(label)}</text>`)
      x += width + 6
    })
    if (node.labels.length > shown.length) {
      parts.push(`<text x="${x}" y="${y + 12}" font-size="10" fill="${node.textColor}">+${node.labels.length - shown.length}</text>`)
    }
  }
  if (node.hasNote) {
    parts.push(`<rect x="${node.x + node.w - 16}" y="${node.y + node.h - 14}" width="12" height="9" rx="2" fill="none" stroke="${node.textColor}" stroke-width="1" opacity="0.7"/>`)
    parts.push(`<path d="M ${node.x + node.w - 13} ${node.y + node.h - 11} H ${node.x + node.w - 8} M ${node.x + node.w - 13} ${node.y + node.h - 8} H ${node.x + node.w - 9}" stroke="${node.textColor}" stroke-width="1" opacity="0.7"/>`)
  }
  if (node.hasHref) {
    parts.push(`<path d="M ${node.x + node.w - 18} ${node.y + 6} l 4 -4 a 4 4 0 0 1 5.6 5.6 l -4 4 M ${node.x + node.w - 15} ${node.y + 9} l -4 4 a 4 4 0 0 1 -5.6 -5.6 l 4 -4" fill="none" stroke="${node.textColor}" stroke-width="1.2" opacity="0.8"/>`)
  }
  if (node.collapsed && node.hiddenCount > 0) {
    const cx = node.x + node.w + 10
    const cy = node.y + node.h / 2
    parts.push(`<circle cx="${cx}" cy="${cy}" r="10" fill="${node.color}"/><text x="${cx}" y="${cy + 4}" font-size="10" fill="#fff" text-anchor="middle" font-family="Arial, sans-serif">${node.hiddenCount}</text>`)
  }
  parts.push('</g>')
  return parts.join('')
}

function renderEdge(edge: LayoutEdge, id: string): string {
  const dash = edge.kind === 'relationship' ? ' stroke-dasharray="5 4"' : edge.kind === 'timeline' || edge.kind === 'fishbone' ? ' stroke-dasharray="3 3"' : ''
  const arrow = edge.kind === 'relationship' ? ` marker-end="url(#${id}-arrow)"` : ''
  const width = edge.kind === 'relationship' ? 1.6 : edge.kind === 'timeline' || edge.kind === 'fishbone' ? 1.4 : 2
  const parts = [`<path d="${edge.d}" fill="none" stroke="${edge.color}" stroke-width="${width}"${dash}${arrow}/>`]
  if (edge.label) {
    const numbers = Array.from(edge.d.matchAll(/-?\d+(?:\.\d+)?/g)).map(match => Number(match[0]))
    const cx = numbers.length >= 4 ? ((numbers[0] ?? 0) + (numbers[2] ?? 0)) / 2 : 0
    const cy = numbers.length >= 4 ? ((numbers[1] ?? 0) + (numbers[3] ?? 0)) / 2 : 0
    const widthLabel = Math.max(30, edge.label.length * 12 + 12)
    parts.push(`<rect x="${cx - widthLabel / 2}" y="${cy - 11}" width="${widthLabel}" height="20" rx="10" fill="#ffffffdd" stroke="${edge.color}55"/>`)
    parts.push(`<text x="${cx}" y="${cy + 4}" font-size="11" fill="${edge.color}" text-anchor="middle">${escapeXml(edge.label)}</text>`)
  }
  return parts.join('')
}

function renderDecoration(item: LayoutDecoration): string {
  if (item.kind === 'boundary') {
    return `<rect x="${item.x}" y="${item.y}" width="${item.w}" height="${item.h}" rx="12" fill="${item.color}14" stroke="${item.color}" stroke-width="1.4" stroke-dasharray="6 4"/>`
      + (item.text ? `<text x="${item.x + 10}" y="${item.y + 16}" font-size="11" fill="${item.color}">${escapeXml(item.text)}</text>` : '')
  }
  if (item.kind === 'summary') {
    return `<path d="${item.d ?? ''}" fill="none" stroke="${item.color}" stroke-width="1.6"/>`
      + `<text x="${item.x}" y="${item.y + 18}" font-size="12" fill="${item.color}">${escapeXml(item.text ?? '')}</text>`
  }
  return `<rect x="${item.x}" y="${item.y}" width="${item.w}" height="${item.h}" fill="${item.color}"/>`
}

/** 渲染 SVG；不传 background 时使用主题背景。 */
export function renderSvg(sheet: MindMapSheet, options: SvgOptions = {}): { svg: string; width: number; height: number } {
  const layout = layoutSheet(sheet)
  const background = options.background ?? 'theme'
  const fill = background === 'transparent' ? null : background === 'white' ? '#ffffff' : layout.theme.background
  const safeId = `mm-${sheet.id.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const defs = `<defs><marker id="${safeId}-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="${layout.theme.muted}"/></marker></defs>`
  const body: string[] = []
  if (fill) body.push(`<rect width="${layout.width}" height="${layout.height}" fill="${fill}"/>`)
  body.push(`<g transform="translate(${layout.offsetX} ${layout.offsetY})" data-mm-offset-x="${layout.offsetX}" data-mm-offset-y="${layout.offsetY}" font-family="${escapeXml(layout.theme.fontFamily)}">`)
  for (const item of layout.decorations) body.push(renderDecoration(item))
  for (const edge of layout.edges) body.push(renderEdge(edge, safeId))
  for (const node of layout.nodes) body.push(renderNode(node, options))
  body.push('</g>')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(layout.width)}" height="${Math.ceil(layout.height)}" viewBox="0 0 ${Math.ceil(layout.width)} ${Math.ceil(layout.height)}" role="img" aria-label="${escapeXml(sheet.title)}">${defs}${body.join('')}</svg>`
  return { svg, width: Math.ceil(layout.width), height: Math.ceil(layout.height) }
}

/** 供界面使用的轻量缩略图：按最大宽度等比缩放。 */
export function renderThumbnailSvg(sheet: MindMapSheet, maxWidth = 480): string {
  const rendered = renderSvg(sheet, { background: 'theme' })
  const scale = Math.min(1, maxWidth / Math.max(1, rendered.width))
  return rendered.svg.replace(/width="\d+" height="\d+"/u, `width="${Math.round(rendered.width * scale)}" height="${Math.round(rendered.height * scale)}"`)
}
