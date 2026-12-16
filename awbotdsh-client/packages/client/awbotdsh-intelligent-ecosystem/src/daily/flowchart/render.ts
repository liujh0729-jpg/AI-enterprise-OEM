/**
 * 流程图 SVG 渲染：形状、连线、箭头与文字。
 * 与思维导图共用文本测量，但布局和交互完全独立。
 */
import { escapeXml } from '../../shared/xml.ts'
import { measureText, wrapText } from '../mindmap/layout.ts'
import { flowBounds } from './validate.ts'
import type { FlowDoc, FlowEdge, FlowNode, FlowPort } from './types.ts'

export interface FlowSvgOptions {
  interactive?: boolean
  background?: 'theme' | 'white' | 'transparent'
  selected?: string[]
  selectedEdge?: string
}

const STROKE = '#3d4b63'
const TEXT = '#1f2329'
/** 泳道头部带的高度：标题只占这一条，余下是放节点的空白区。 */
const LANE_HEADER = 30

function nodeFill(node: FlowNode): string {
  if (node.fill) return node.fill
  if (node.shape === 'start' || node.shape === 'end') return '#e8f7ee'
  if (node.shape === 'decision') return '#fff7e6'
  if (node.shape === 'io') return '#eef5ff'
  if (node.shape === 'document') return '#f7f2ff'
  if (node.shape === 'database') return '#e9f7fb'
  if (node.shape === 'connector') return '#f2f5fb'
  if (node.shape === 'note') return '#fffbe6'
  if (node.shape === 'text') return 'none'
  if (node.shape === 'lane') return '#fbfcfe'
  if (node.shape === 'data-storage') return '#eef7f0'
  if (node.shape === 'manual' || node.shape === 'manual-input' || node.shape === 'preparation') return '#fdf4f0'
  if (node.shape === 'delay') return '#fff4e8'
  if (node.shape === 'merge' || node.shape === 'or') return '#f3f0ff'
  if (node.shape === 'off-page' || node.shape === 'display') return '#f2f5fb'
  return '#ffffff'
}

function nodeStroke(node: FlowNode): string {
  if (node.stroke) return node.stroke
  if (node.shape === 'start' || node.shape === 'end') return '#2f9e5f'
  if (node.shape === 'decision') return '#d98b00'
  if (node.shape === 'text') return 'none'
  if (node.shape === 'lane') return '#b6c1d1'
  return STROKE
}

function shapeMarkup(node: FlowNode): string {
  const fill = nodeFill(node)
  const stroke = nodeStroke(node)
  const common = `fill="${fill}" stroke="${stroke}" stroke-width="1.6"`
  if (node.shape === 'start' || node.shape === 'end') {
    return `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="${node.h / 2}" ${common}/>`
  }
  if (node.shape === 'decision') {
    return `<path d="M ${node.x + node.w / 2} ${node.y} L ${node.x + node.w} ${node.y + node.h / 2} L ${node.x + node.w / 2} ${node.y + node.h} L ${node.x} ${node.y + node.h / 2} Z" ${common}/>`
  }
  if (node.shape === 'io') {
    const k = Math.min(24, node.w / 5)
    return `<path d="M ${node.x + k} ${node.y} H ${node.x + node.w} L ${node.x + node.w - k} ${node.y + node.h} H ${node.x} Z" ${common}/>`
  }
  if (node.shape === 'document') {
    const wave = Math.min(18, node.h / 4)
    return `<path d="M ${node.x} ${node.y} H ${node.x + node.w} V ${node.y + node.h - wave} C ${node.x + node.w * 0.75} ${node.y + node.h - wave * 2}, ${node.x + node.w * 0.55} ${node.y + node.h + wave}, ${node.x + node.w * 0.3} ${node.y + node.h - wave * 0.4} S ${node.x + node.w * 0.1} ${node.y + node.h - wave}, ${node.x} ${node.y + node.h - wave * 0.2} Z" ${common}/>`
  }
  if (node.shape === 'database') {
    const ry = Math.min(14, node.h / 6)
    return `<path d="M ${node.x} ${node.y + ry} A ${node.w / 2} ${ry} 0 0 1 ${node.x + node.w} ${node.y + ry} V ${node.y + node.h - ry} A ${node.w / 2} ${ry} 0 0 1 ${node.x} ${node.y + node.h - ry} Z" ${common}/><ellipse cx="${node.x + node.w / 2}" cy="${node.y + ry}" rx="${node.w / 2}" ry="${ry}" fill="none" stroke="${stroke}" stroke-width="1.6"/>`
  }
  if (node.shape === 'connector') {
    return `<circle cx="${node.x + node.w / 2}" cy="${node.y + node.h / 2}" r="${Math.min(node.w, node.h) / 2}" ${common}/>`
  }
  if (node.shape === 'note') {
    const fold = Math.min(18, node.w / 4)
    return `<path d="M ${node.x} ${node.y} H ${node.x + node.w - fold} L ${node.x + node.w} ${node.y + fold} V ${node.y + node.h} H ${node.x} Z" ${common}/><path d="M ${node.x + node.w - fold} ${node.y} V ${node.y + fold} H ${node.x + node.w}" fill="none" stroke="${stroke}" stroke-width="1.2"/>`
  }
  if (node.shape === 'text') return ''
  if (node.shape === 'manual') {
    // 手动操作：上窄下宽的梯形。
    const k = Math.min(24, node.w / 5)
    return `<path d="M ${node.x + k} ${node.y} H ${node.x + node.w - k} L ${node.x + node.w} ${node.y + node.h} H ${node.x} Z" ${common}/>`
  }
  if (node.shape === 'manual-input') {
    // 手动输入：顶边倾斜的四边形。
    const k = Math.min(24, node.h / 3)
    return `<path d="M ${node.x} ${node.y + k} L ${node.x + node.w} ${node.y} V ${node.y + node.h} H ${node.x} Z" ${common}/>`
  }
  if (node.shape === 'preparation') {
    // 准备：六边形。
    const k = Math.min(28, node.w / 4, node.h / 2)
    return `<path d="M ${node.x + k} ${node.y} H ${node.x + node.w - k} L ${node.x + node.w} ${node.y + node.h / 2} L ${node.x + node.w - k} ${node.y + node.h} H ${node.x + k} L ${node.x} ${node.y + node.h / 2} Z" ${common}/>`
  }
  if (node.shape === 'delay') {
    // 延迟：右端半圆的 D 形。
    const r = Math.min(node.h / 2, node.w / 2)
    return `<path d="M ${node.x} ${node.y} H ${node.x + node.w - r} A ${r} ${r} 0 0 1 ${node.x + node.w - r} ${node.y + node.h} H ${node.x} Z" ${common}/>`
  }
  if (node.shape === 'display') {
    // 显示：左侧内凹的屏幕形。
    const k = Math.min(24, node.w / 4)
    return `<path d="M ${node.x + k} ${node.y} H ${node.x + node.w} V ${node.y + node.h} H ${node.x + k} Q ${node.x} ${node.y + node.h / 2} ${node.x + k} ${node.y} Z" ${common}/>`
  }
  if (node.shape === 'off-page') {
    // 跨页连接：尖角朝下的五边形。
    const k = Math.min(28, node.h / 3)
    return `<path d="M ${node.x} ${node.y} H ${node.x + node.w} V ${node.y + node.h - k} L ${node.x + node.w / 2} ${node.y + node.h} L ${node.x} ${node.y + node.h - k} Z" ${common}/>`
  }
  if (node.shape === 'merge') {
    // 合并：尖角朝下的三角形。
    return `<path d="M ${node.x} ${node.y} H ${node.x + node.w} L ${node.x + node.w / 2} ${node.y + node.h} Z" ${common}/>`
  }
  if (node.shape === 'or') {
    return `<circle cx="${node.x + node.w / 2}" cy="${node.y + node.h / 2}" r="${Math.min(node.w, node.h) / 2}" ${common}/>`
  }
  if (node.shape === 'data-storage') {
    // 数据存储：左侧带两条竖线的矩形，与圆柱形数据库区分。
    const k = Math.min(20, node.w / 4)
    return `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="4" ${common}/><path d="M ${node.x + k * 0.5} ${node.y} V ${node.y + node.h} M ${node.x + k} ${node.y} V ${node.y + node.h}" fill="none" stroke="${stroke}" stroke-width="1.4"/>`
  }
  if (node.shape === 'lane') {
    // 泳道：底层大矩形，顶部一条标题带。
    const header = Math.min(LANE_HEADER, node.h / 3)
    return `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="6" ${common}/><rect x="${node.x}" y="${node.y}" width="${node.w}" height="${header}" rx="6" fill="${node.fill ? fill : '#eef2f8'}" stroke="${stroke}" stroke-width="1.2"/><path d="M ${node.x} ${node.y + header} H ${node.x + node.w}" fill="none" stroke="${stroke}" stroke-width="1.2"/>`
  }
  return `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="8" ${common}/>`
}

/** 各类形状内部可放文字的区域：菱形、圆形、圆柱的有效内区都比外接矩形小。 */
function textArea(node: FlowNode): { w: number; h: number } {
  if (node.shape === 'decision') return { w: Math.max(20, node.w * 0.62), h: Math.max(16, node.h * 0.55) }
  if (node.shape === 'connector' || node.shape === 'or') {
    const d = Math.min(node.w, node.h)
    return { w: Math.max(16, d * 0.72), h: Math.max(16, d * 0.72) }
  }
  if (node.shape === 'database') {
    const ry = Math.min(14, node.h / 6)
    return { w: Math.max(16, node.w - 16), h: Math.max(16, node.h - ry * 2 - 10) }
  }
  if (node.shape === 'data-storage') {
    const k = Math.min(20, node.w / 4)
    return { w: Math.max(16, node.w - k - 12), h: Math.max(12, node.h - 16) }
  }
  if (node.shape === 'start' || node.shape === 'end') return { w: Math.max(16, node.w - 24), h: Math.max(12, node.h - 8) }
  if (node.shape === 'text') return { w: Math.max(16, node.w - 4), h: Math.max(12, node.h) }
  if (node.shape === 'lane') {
    // 泳道文字是标题，只放在顶部标题带里。
    const header = Math.min(LANE_HEADER, node.h / 3)
    return { w: Math.max(16, node.w - 20), h: Math.max(12, header - 8) }
  }
  if (node.shape === 'manual' || node.shape === 'preparation' || node.shape === 'display') {
    return { w: Math.max(16, node.w * 0.72), h: Math.max(12, node.h - 16) }
  }
  if (node.shape === 'manual-input') return { w: Math.max(16, node.w - 20), h: Math.max(12, node.h - Math.min(24, node.h / 3) - 10) }
  if (node.shape === 'delay') {
    const r = Math.min(node.h / 2, node.w / 2)
    return { w: Math.max(16, node.w - 20 - r * 0.4), h: Math.max(12, node.h - 16) }
  }
  if (node.shape === 'off-page') {
    const k = Math.min(28, node.h / 3)
    return { w: Math.max(16, node.w - 24), h: Math.max(12, node.h - k - 10) }
  }
  if (node.shape === 'merge') return { w: Math.max(16, node.w * 0.56), h: Math.max(12, node.h * 0.5) }
  return { w: Math.max(16, node.w - 20), h: Math.max(12, node.h - 16) }
}

/**
 * 让文字适配形状：先用设定字号换行，装不下就逐级缩小，最小仍装不下则按行数截断并加省略号。
 * 这样导入文档里偏小的节点也不会把文字溢出到框外。
 */
function fitText (text: string, fontSize: number, maxW: number, maxH: number): { lines: string[]; size: number } {
  const source = (text || '').trim()
  if (!source) return { lines: [], size: fontSize }
  let size = fontSize
  for (; size >= 9; size -= 1) {
    const lines = wrapText(source, size, maxW)
    if (lines.length * size * 1.35 <= maxH) return { lines, size }
  }
  size = 9
  const lines = wrapText(source, size, maxW)
  const lineHeight = size * 1.35
  const maxLines = Math.max(1, Math.floor(maxH / lineHeight))
  if (lines.length <= maxLines) return { lines, size }
  const clipped = lines.slice(0, maxLines)
  const last = clipped[maxLines - 1] ?? ''
  clipped[maxLines - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : '…'
  return { lines: clipped, size }
}

function renderNode(node: FlowNode, interactive: boolean, selected: boolean): string {
  const area = textArea(node)
  const fitted = fitText(node.text || '', node.fontSize ?? 14, area.w, area.h)
  const lines = fitted.lines
  const fontSize = fitted.size
  const lineHeight = fontSize * 1.35
  // 泳道的文字是标题，贴顶部标题带；其余形状在形状内居中。
  const top = node.shape === 'lane'
    ? node.y + 8 + fontSize * 0.95
    : node.y + node.h / 2 - (lines.length * lineHeight) / 2 + fontSize * 0.95
  const color = node.textColor ?? TEXT
  const attrs = interactive
    ? ` data-flow-node="${escapeXml(node.id)}" data-x="${node.x}" data-y="${node.y}" data-w="${node.w}" data-h="${node.h}" class="fc-node${node.group ? ' fc-grouped' : ''}${selected ? ' fc-selected' : ''}"`
    : ''
  const parts = [`<g${attrs}>`]
  parts.push(shapeMarkup(node))
  if (selected) {
    parts.push(`<rect x="${node.x - 3}" y="${node.y - 3}" width="${node.w + 6}" height="${node.h + 6}" rx="6" fill="none" stroke="#2f6fed" stroke-width="1.6" stroke-dasharray="6 3" pointer-events="none"/>`)
  }
  lines.forEach((line, index) => {
    // 泳道标题默认左对齐；其余形状默认居中。
    const align = node.align ?? (node.shape === 'lane' ? 'left' : 'center')
    const anchor = align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle'
    const x = align === 'left' ? node.x + 10 : align === 'right' ? node.x + node.w - 10 : node.x + node.w / 2
    parts.push(`<text x="${x}" y="${top + index * lineHeight}" font-size="${fontSize}" fill="${color}" text-anchor="${anchor}" font-family="system-ui, 'Microsoft YaHei', 'Noto Sans SC', sans-serif">${escapeXml(line)}</text>`)
  })
  if (node.note) {
    parts.push(`<path d="M ${node.x + node.w - 16} ${node.y + node.h - 14} h 10 v 9 h -10 z" fill="none" stroke="${color}" stroke-width="1" opacity="0.6"/>`)
  }
  if (node.link) {
    parts.push(`<path d="M ${node.x + node.w - 18} ${node.y + 7} l 4 -4 a 4 4 0 0 1 5.6 5.6 l -4 4 M ${node.x + node.w - 15} ${node.y + 10} l -4 4 a 4 4 0 0 1 -5.6 -5.6 l 4 -4" fill="none" stroke="${color}" stroke-width="1.2" opacity="0.8"/>`)
  }
  parts.push('</g>')
  return parts.join('')
}

function portPoint(node: FlowNode, port: FlowPort): { x: number; y: number } {
  if (port === 'left') return { x: node.x, y: node.y + node.h / 2 }
  if (port === 'right') return { x: node.x + node.w, y: node.y + node.h / 2 }
  if (port === 'top') return { x: node.x + node.w / 2, y: node.y }
  return { x: node.x + node.w / 2, y: node.y + node.h }
}

function autoPort(from: FlowNode, to: FlowNode, side: 'from' | 'to'): FlowPort {
  const dx = (to.x + to.w / 2) - (from.x + from.w / 2)
  const dy = (to.y + to.h / 2) - (from.y + from.h / 2)
  // 两节点在某个轴上有明显重叠时，优先沿重叠的那一侧出入，避免绕远路。
  const overlapX = Math.min(from.x + from.w, to.x + to.w) - Math.max(from.x, to.x)
  const overlapY = Math.min(from.y + from.h, to.y + to.h) - Math.max(from.y, to.y)
  if (overlapX > 0 && overlapY <= 0) return dy >= 0 ? (side === 'from' ? 'bottom' : 'top') : (side === 'from' ? 'top' : 'bottom')
  if (overlapY > 0 && overlapX <= 0) return dx >= 0 ? (side === 'from' ? 'right' : 'left') : (side === 'from' ? 'left' : 'right')
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? (side === 'from' ? 'right' : 'left') : (side === 'from' ? 'left' : 'right')
  return dy >= 0 ? (side === 'from' ? 'bottom' : 'top') : (side === 'from' ? 'top' : 'bottom')
}

function edgePath(edge: FlowEdge, from: FlowNode, to: FlowNode): { d: string; mid: { x: number; y: number } } {
  const fromPort = edge.fromPort ?? autoPort(from, to, 'from')
  const toPort = edge.toPort ?? autoPort(to, to, 'to')
  const a = portPoint(from, fromPort)
  const b = portPoint(to, toPort)
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  if (edge.points?.length) {
    const points = [a, ...edge.points, b]
    return { d: points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' '), mid }
  }
  if (edge.router === 'straight') return { d: `M ${a.x} ${a.y} L ${b.x} ${b.y}`, mid }
  if (edge.router === 'curve') {
    const horizontal = fromPort === 'left' || fromPort === 'right'
    const c1 = { x: a.x + (horizontal ? Math.max(40, Math.abs(b.x - a.x) / 2) * (b.x >= a.x ? 1 : -1) : 0), y: a.y + (horizontal ? 0 : Math.max(40, Math.abs(b.y - a.y) / 2) * (b.y >= a.y ? 1 : -1)) }
    const c2 = { x: b.x - (horizontal ? Math.max(40, Math.abs(b.x - a.x) / 2) * (b.x >= a.x ? 1 : -1) : 0), y: b.y - (horizontal ? 0 : Math.max(40, Math.abs(b.y - a.y) / 2) * (b.y >= a.y ? 1 : -1)) }
    return { d: `M ${a.x} ${a.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${b.x} ${b.y}`, mid }
  }
  // 正交折线：起点方向上先出一小段“stub”，再从两段的中线折过去，避免线贴着节点边缘。
  const stub = 18
  const fromHorizontal = fromPort === 'left' || fromPort === 'right'
  const aOut = fromHorizontal ? { x: a.x + (fromPort === 'right' ? stub : -stub), y: a.y } : { x: a.x, y: a.y + (fromPort === 'bottom' ? stub : -stub) }
  const toHorizontal = toPort === 'left' || toPort === 'right'
  const bOut = toHorizontal ? { x: b.x + (toPort === 'right' ? stub : -stub), y: b.y } : { x: b.x, y: b.y + (toPort === 'bottom' ? stub : -stub) }
  if (fromHorizontal && toHorizontal) {
    const mx = (aOut.x + bOut.x) / 2
    return { d: `M ${a.x} ${a.y} L ${aOut.x} ${aOut.y} L ${mx} ${aOut.y} L ${mx} ${bOut.y} L ${bOut.x} ${bOut.y} L ${b.x} ${b.y}`, mid: { x: mx, y: (aOut.y + bOut.y) / 2 } }
  }
  if (!fromHorizontal && !toHorizontal) {
    const my = (aOut.y + bOut.y) / 2
    return { d: `M ${a.x} ${a.y} L ${aOut.x} ${aOut.y} L ${aOut.x} ${my} L ${bOut.x} ${my} L ${bOut.x} ${bOut.y} L ${b.x} ${b.y}`, mid: { x: (aOut.x + bOut.x) / 2, y: my } }
  }
  if (fromHorizontal) {
    return { d: `M ${a.x} ${a.y} L ${bOut.x} ${aOut.y} L ${bOut.x} ${bOut.y} L ${b.x} ${b.y}`, mid: { x: (aOut.x + bOut.x) / 2, y: (aOut.y + bOut.y) / 2 } }
  }
  return { d: `M ${a.x} ${a.y} L ${aOut.x} ${bOut.y} L ${bOut.x} ${bOut.y} L ${b.x} ${b.y}`, mid: { x: (aOut.x + bOut.x) / 2, y: (aOut.y + bOut.y) / 2 } }
}

function renderEdge(edge: FlowEdge, from: FlowNode, to: FlowNode, prefix: string, selected = false): string {
  const path = edgePath(edge, from, to)
  const stroke = selected ? '#2f6fed' : '#5b6475'
  const dash = edge.dashed ? ' stroke-dasharray="6 4"' : ''
  const start = edge.arrowStart ? ` marker-start="url(#${prefix}-arrow-start)"` : ''
  const end = edge.arrowEnd !== false ? ` marker-end="url(#${prefix}-arrow)"` : ''
  const hit = ` data-flow-edge-hit="${escapeXml(edge.id)}" style="cursor:pointer"` 
  const parts = [`<path d="${path.d}" fill="none" stroke="transparent" stroke-width="12"${hit}/>`]
  parts.push(`<path d="${path.d}" fill="none" stroke="${stroke}" stroke-width="${selected ? 2.6 : 1.8}"${dash}${start}${end} data-flow-edge="${escapeXml(edge.id)}"/>`)
  if (edge.label) {
    const width = Math.max(30, measureText(edge.label, 12) + 14)
    // 标签位置 = 连线中点 + 用户拖动产生的偏移；静态导出同样保留偏移。
    const dx = edge.labelOffset?.x ?? 0
    const dy = edge.labelOffset?.y ?? 0
    const x = path.mid.x + dx
    const y = path.mid.y + dy
    const shift = dx || dy ? ` transform="translate(${dx} ${dy})"` : ''
    parts.push(`<g data-flow-edge-label="${escapeXml(edge.id)}" data-label-x="${x}" data-label-y="${y}" data-label-dx="${dx}" data-label-dy="${dy}"${shift} style="cursor:pointer"><rect x="${path.mid.x - width / 2}" y="${path.mid.y - 12}" width="${width}" height="22" rx="11" fill="#ffffff" stroke="#d8dde6"/><text x="${path.mid.x}" y="${path.mid.y + 4}" font-size="12" fill="#3d4b63" text-anchor="middle" pointer-events="none">${escapeXml(edge.label)}</text></g>`)
  }
  // 选中时给每个手动拐点画一个可拖拽的操作点；未选中不出，保持导图干净。
  if (selected) {
    ;(edge.points ?? []).forEach((point, index) => {
      parts.push(`<circle cx="${point.x}" cy="${point.y}" r="5" fill="#ffffff" stroke="#2f6fed" stroke-width="1.6" data-flow-waypoint="${escapeXml(edge.id)}" data-waypoint-index="${index}" style="cursor:move"/>`)
    })
  }
  return parts.join('')
}

export function renderFlowSvg(doc: FlowDoc, options: FlowSvgOptions = {}): { svg: string; width: number; height: number } {
  const bounds = flowBounds(doc)
  const width = Math.ceil(bounds.width)
  const height = Math.ceil(bounds.height)
  const background = options.background ?? 'white'
  const prefix = `fc-${doc.id.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const defs = `<defs>
    <marker id="${prefix}-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#5b6475"/></marker>
    <marker id="${prefix}-arrow-start" viewBox="0 0 10 10" refX="2" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 10 0 L 0 5 L 10 10 z" fill="#5b6475"/></marker>
  </defs>`
  const body: string[] = []
  if (background !== 'transparent') body.push(`<rect width="${width}" height="${height}" fill="${background === 'white' ? '#ffffff' : doc.background}"/>`)
  const nodes = new Map(doc.nodes.map(node => [node.id, node]))
  const selected = new Set(options.selected ?? [])
  for (const edge of doc.edges) {
    const from = nodes.get(edge.from)
    const to = nodes.get(edge.to)
    if (from && to) body.push(renderEdge(edge, from, to, prefix, options.selectedEdge === edge.id))
  }
  for (const node of [...doc.nodes].sort((a, b) => (a.z ?? 0) - (b.z ?? 0))) body.push(renderNode(node, options.interactive === true, selected.has(node.id)))
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(doc.title)}">${defs}${body.join('')}</svg>`
  return { svg, width, height }
}

export function renderFlowThumbnail(doc: FlowDoc, maxWidth = 480): string {
  const rendered = renderFlowSvg(doc)
  const scale = Math.min(1, maxWidth / Math.max(1, rendered.width))
  return rendered.svg.replace(/width="\d+" height="\d+"/u, `width="${Math.round(rendered.width * scale)}" height="${Math.round(rendered.height * scale)}"`)
}
