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
}

const STROKE = '#3d4b63'
const TEXT = '#1f2329'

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
  return '#ffffff'
}

function nodeStroke(node: FlowNode): string {
  if (node.stroke) return node.stroke
  if (node.shape === 'start' || node.shape === 'end') return '#2f9e5f'
  if (node.shape === 'decision') return '#d98b00'
  if (node.shape === 'text') return 'none'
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
  return `<rect x="${node.x}" y="${node.y}" width="${node.w}" height="${node.h}" rx="8" ${common}/>`
}

function renderNode(node: FlowNode, interactive: boolean): string {
  const fontSize = node.fontSize ?? 14
  const maxText = Math.max(30, node.w - 20)
  const lines = wrapText(node.text || '', fontSize, maxText).slice(0, 8)
  const lineHeight = fontSize * 1.35
  const top = node.y + node.h / 2 - (lines.length * lineHeight) / 2 + fontSize * 0.95
  const color = node.textColor ?? TEXT
  const attrs = interactive ? ` data-flow-node="${escapeXml(node.id)}" class="fc-node"` : ''
  const parts = [`<g${attrs}>`, shapeMarkup(node)]
  lines.forEach((line, index) => {
    parts.push(`<text x="${node.x + node.w / 2}" y="${top + index * lineHeight}" font-size="${fontSize}" fill="${color}" text-anchor="middle" font-family="system-ui, 'Microsoft YaHei', 'Noto Sans SC', sans-serif">${escapeXml(line)}</text>`)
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
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? (side === 'from' ? 'right' : 'left') : (side === 'from' ? 'left' : 'right')
  return dy >= 0 ? (side === 'from' ? 'bottom' : 'top') : (side === 'from' ? 'top' : 'bottom')
}

function edgePath(edge: FlowEdge, from: FlowNode, to: FlowNode): { d: string; mid: { x: number; y: number } } {
  const fromPort = edge.fromPort ?? autoPort(from, to, 'from')
  const toPort = edge.toPort ?? autoPort(from, to, 'to')
  const a = portPoint(from, fromPort)
  const b = portPoint(to, toPort)
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  if (edge.points?.length) {
    const points = [a, ...edge.points, b]
    return { d: points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' '), mid }
  }
  if (edge.router === 'straight') return { d: `M ${a.x} ${a.y} L ${b.x} ${b.y}`, mid }
  if (edge.router === 'curve') {
    const dx = Math.max(40, Math.abs(b.x - a.x) / 2)
    return { d: `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`, mid }
  }
  const horizontal = fromPort === 'left' || fromPort === 'right'
  if (horizontal) {
    const mx = (a.x + b.x) / 2
    return { d: `M ${a.x} ${a.y} L ${mx} ${a.y} L ${mx} ${b.y} L ${b.x} ${b.y}`, mid: { x: mx, y: (a.y + b.y) / 2 } }
  }
  const my = (a.y + b.y) / 2
  return { d: `M ${a.x} ${a.y} L ${a.x} ${my} L ${b.x} ${my} L ${b.x} ${b.y}`, mid: { x: (a.x + b.x) / 2, y: my } }
}

function renderEdge(edge: FlowEdge, from: FlowNode, to: FlowNode, prefix: string): string {
  const path = edgePath(edge, from, to)
  const stroke = '#5b6475'
  const dash = edge.dashed ? ' stroke-dasharray="6 4"' : ''
  const start = edge.arrowStart ? ` marker-start="url(#${prefix}-arrow-start)"` : ''
  const end = edge.arrowEnd !== false ? ` marker-end="url(#${prefix}-arrow)"` : ''
  const parts = [`<path d="${path.d}" fill="none" stroke="${stroke}" stroke-width="1.8"${dash}${start}${end} data-flow-edge="${escapeXml(edge.id)}"/>`]
  if (edge.label) {
    const width = Math.max(30, measureText(edge.label, 12) + 14)
    parts.push(`<rect x="${path.mid.x - width / 2}" y="${path.mid.y - 12}" width="${width}" height="22" rx="11" fill="#ffffff" stroke="#d8dde6"/>`)
    parts.push(`<text x="${path.mid.x}" y="${path.mid.y + 4}" font-size="12" fill="#3d4b63" text-anchor="middle">${escapeXml(edge.label)}</text>`)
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
  for (const edge of doc.edges) {
    const from = nodes.get(edge.from)
    const to = nodes.get(edge.to)
    if (from && to) body.push(renderEdge(edge, from, to, prefix))
  }
  for (const node of [...doc.nodes].sort((a, b) => (a.z ?? 0) - (b.z ?? 0))) body.push(renderNode(node, options.interactive === true))
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(doc.title)}">${defs}${body.join('')}</svg>`
  return { svg, width, height }
}

export function renderFlowThumbnail(doc: FlowDoc, maxWidth = 480): string {
  const rendered = renderFlowSvg(doc)
  const scale = Math.min(1, maxWidth / Math.max(1, rendered.width))
  return rendered.svg.replace(/width="\d+" height="\d+"/u, `width="${Math.round(rendered.width * scale)}" height="${Math.round(rendered.height * scale)}"`)
}
