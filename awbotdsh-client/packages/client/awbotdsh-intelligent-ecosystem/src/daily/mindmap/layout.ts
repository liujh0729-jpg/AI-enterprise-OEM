/**
 * 纯函数布局：输入规范工作表，输出节点矩形、连线和装饰。
 * 不依赖 DOM；界面预览、PNG/JPG、PDF 共用同一份结果。
 */
import { themeOf, paletteColor, type RenderTheme } from './theme.ts'
import type { MindMapNode, MindMapSheet } from './types.ts'
import { MindMapError } from './types.ts'

const PAD = 28
const H_GAP = 44
const V_GAP = 22
const SIBLING_GAP = 14
const PADDING_X = 12
const PADDING_Y = 8
const LINE_HEIGHT = 1.35
const MAX_LINES = 12

export interface LayoutRect {
  x: number
  y: number
  w: number
  h: number
}

export type LayoutNodeKind = 'root' | 'topic' | 'detached' | 'callout'

export interface LayoutNode extends LayoutRect {
  id: string
  kind: LayoutNodeKind
  depth: number
  text: string
  lines: string[]
  fontSize: number
  color: string
  fill: string
  stroke: string
  textColor: string
  labels: string[]
  markers: string[]
  collapsed: boolean
  hiddenCount: number
  hasNote: boolean
  hasHref: boolean
  style?: MindMapNode['style']
  image: LayoutRect | null
  imageSrc?: string
}

export type LayoutEdgeKind = 'branch' | 'relationship' | 'timeline' | 'fishbone'

export interface LayoutEdge {
  id: string
  from: string
  to: string
  d: string
  color: string
  kind: LayoutEdgeKind
  label?: string
}

export interface LayoutDecoration {
  kind: 'boundary' | 'summary' | 'timeline-axis' | 'fishbone-spine'
  id: string
  x: number
  y: number
  w: number
  h: number
  color: string
  text?: string
  d?: string
}

export interface LayoutResult {
  width: number
  height: number
  offsetX: number
  offsetY: number
  theme: RenderTheme
  nodes: LayoutNode[]
  edges: LayoutEdge[]
  decorations: LayoutDecoration[]
}

function charWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0
  if (code === 32) return 0.32
  if (code >= 0x2e80 && code <= 0x9fff) return 1
  if (code >= 0xac00 && code <= 0xd7af) return 1
  if (code >= 0xf900 && code <= 0xfaff) return 1
  if (code >= 0xff00 && code <= 0xffef) return 0.9
  if (char >= '0' && char <= '9') return 0.6
  if (/[A-Z]/.test(char)) return 0.64
  if (/[a-z]/.test(char)) return 0.55
  if (/[，。；：、！？（）【】《》]/.test(char)) return 0.9
  return 0.52
}

export function measureText(text: string, fontSize: number): number {
  let width = 0
  for (const char of text) width += charWidth(char)
  return width * fontSize
}

function isBreak(char: string): boolean {
  return char === ' ' || char === '-' || char === '_' || char === '/' || char === ',' || char === '.' || char === '，' || char === '。' || char === '、' || char === '；' || char === '：'
}

/** 估算换行；超长无空格文本按字符硬断。 */
export function wrapText(text: string, fontSize: number, maxWidth: number): string[] {
  const source = text.replace(/\s+/g, ' ').trim() || '未命名主题'
  const limit = Math.max(fontSize * 2, maxWidth)
  const lines: string[] = []
  let current = ''
  let width = 0
  for (const char of Array.from(source)) {
    const nextWidth = width + measureText(char, fontSize)
    if (current && nextWidth > limit) {
      if (isBreak(char) || isBreak(current.slice(-1))) {
        lines.push(current.trimEnd())
        current = char.trimStart()
        width = measureText(current, fontSize)
      } else {
        lines.push(current)
        current = char
        width = measureText(char, fontSize)
      }
    } else {
      current += char
      width = nextWidth
    }
    if (lines.length >= MAX_LINES) break
  }
  if (current && lines.length < MAX_LINES) lines.push(current.trimEnd())
  if (!lines.length) lines.push('未命名主题')
  if (lines.length === MAX_LINES) {
    const last = lines[MAX_LINES - 1] ?? ''
    if (Array.from(source).length > lines.join('').length) lines[MAX_LINES - 1] = `${last.slice(0, Math.max(0, last.length - 1))}…`
  }
  return lines
}

function countDescendants(node: MindMapNode): number {
  let count = 0
  for (const child of node.children ?? []) count += 1 + countDescendants(child)
  return count
}

function nodeFont(depth: number): number {
  return depth === 0 ? 28 : depth === 1 ? 18 : 14
}

function makeNode(node: MindMapNode, depth: number, kind: LayoutNodeKind, color: string, theme: RenderTheme): LayoutNode {
  const style = node.style
  const fontSize = style?.fontSize ?? nodeFont(depth)
  const custom = node.width ?? (depth === 0 ? 360 : 280)
  const maxText = Math.max(40, custom - PADDING_X * 2)
  const lines = wrapText(node.text || '未命名主题', fontSize, maxText)
  const measured = Math.max(...lines.map(line => measureText(line, fontSize)))
  const w = Math.min(custom, Math.max(depth === 0 ? 120 : 80, measured + PADDING_X * 2))
  const markerRows = (node.markers?.length ?? 0) > 0 ? 20 : 0
  const h = Math.max(38, lines.length * fontSize * LINE_HEIGHT + PADDING_Y * 2) + markerRows
  const image = node.image
    ? { x: 0, y: 0, w: Math.min(w - PADDING_X * 2, node.image.width ?? 120), h: Math.min(120, node.image.height ?? 80) }
    : null
  return {
    id: node.id,
    kind,
    depth,
    text: node.text || '未命名主题',
    lines,
    fontSize,
    x: 0,
    y: 0,
    w,
    h: image ? h + image.h + 6 : h,
    color,
    fill: style?.fill ?? (depth === 0 ? theme.rootFill : kind === 'detached' || kind === 'callout' ? theme.nodeFill : depth === 1 ? `${color}1f` : theme.nodeFill),
    stroke: style?.borderColor ?? (depth === 0 ? theme.rootFill : depth === 1 ? color : theme.nodeStroke),
    textColor: style?.textColor ?? (depth === 0 ? theme.rootText : theme.text),
    ...(style ? { style } : {}),
    labels: node.labels ?? [],
    markers: node.markers ?? [],
    collapsed: node.collapsed === true,
    hiddenCount: node.collapsed ? countDescendants(node) : 0,
    hasNote: Boolean(node.note || node.noteHtml),
    hasHref: Boolean(node.href),
    image: image ? { ...image, x: PADDING_X, y: h - PADDING_Y - image.h + 2 } : null,
    ...(node.image?.src ? { imageSrc: node.image.src } : {}),
  }
}

interface VTree {
  node: LayoutNode
  children: VTree[]
  width: number
  height: number
  source: MindMapNode
}

function buildVertical(node: MindMapNode, depth: number, color: string, theme: RenderTheme, kind: LayoutNodeKind = 'topic'): VTree {
  const layout = makeNode(node, depth, kind, color, theme)
  const children = node.collapsed ? [] : (node.children ?? []).map(child => buildVertical(child, depth + 1, color, theme))
  const total = children.reduce((sum, child) => sum + child.height, 0) + Math.max(0, children.length - 1) * SIBLING_GAP
  return {
    node: layout,
    source: node,
    children,
    width: layout.w + (children.length ? H_GAP + Math.max(...children.map(child => child.width)) : 0),
    height: Math.max(layout.h, total),
  }
}

function placeVertical(tree: VTree, left: number, top: number, side: 'right' | 'left', edges: LayoutEdge[], edgeKind: LayoutEdgeKind = 'branch'): void {  const layout = tree.node
  layout.x = side === 'right' ? left : left + tree.width - layout.w
  layout.y = top + (tree.height - layout.h) / 2
  if (!tree.children.length) return
  const block = tree.children.reduce((sum, child) => sum + child.height, 0) + (tree.children.length - 1) * SIBLING_GAP
  let cursor = top + (tree.height - block) / 2
  for (const child of tree.children) {
    if (side === 'right') {
      placeVertical(child, left + layout.w + H_GAP, cursor, side, edges, edgeKind)
      edges.push(edgeBetween(layout, child.node, layout.color, edgeKind, 'right'))
    } else {
      placeVertical(child, left + tree.width - layout.w - H_GAP - child.width, cursor, side, edges, edgeKind)
      edges.push(edgeBetween(layout, child.node, layout.color, edgeKind, 'left'))
    }
    cursor += child.height + SIBLING_GAP
  }
}

interface HTree {
  node: LayoutNode
  children: HTree[]
  width: number
  height: number
}

function buildHorizontal(node: MindMapNode, depth: number, color: string, theme: RenderTheme): HTree {
  const layout = makeNode(node, depth, 'topic', color, theme)
  const children = node.collapsed ? [] : (node.children ?? []).map(child => buildHorizontal(child, depth + 1, color, theme))
  const block = children.reduce((sum, child) => sum + child.width, 0) + Math.max(0, children.length - 1) * H_GAP
  return {
    node: layout,
    children,
    width: Math.max(layout.w, block),
    height: layout.h + (children.length ? V_GAP + Math.max(...children.map(child => child.height)) : 0),
  }
}

function placeHorizontal(tree: HTree, left: number, top: number, direction: 'down' | 'up', edges: LayoutEdge[]): void {
  const layout = tree.node
  layout.y = direction === 'down' ? top : top + tree.height - layout.h
  if (!tree.children.length) {
    layout.x = left + (tree.width - layout.w) / 2
    return
  }
  const block = tree.children.reduce((sum, child) => sum + child.width, 0) + (tree.children.length - 1) * H_GAP
  let cursor = left + (tree.width - block) / 2
  layout.x = left + (tree.width - layout.w) / 2
  for (const child of tree.children) {
    placeHorizontal(child, cursor, direction === 'down' ? top + layout.h + V_GAP : top, direction, edges)
    edges.push(edgeElbow(layout, child.node, layout.color, direction))
    cursor += child.width + H_GAP
  }
}

function edgeBetween(parent: LayoutNode, child: LayoutNode, color: string, kind: LayoutEdgeKind, side: 'right' | 'left'): LayoutEdge {  const x1 = side === 'right' ? parent.x + parent.w : parent.x
  const y1 = parent.y + parent.h / 2
  const x2 = side === 'right' ? child.x : child.x + child.w
  const y2 = child.y + child.h / 2
  const dx = side === 'right' ? Math.max(16, (x2 - x1) / 2) : Math.min(-16, (x2 - x1) / 2)
  return {
    id: `${parent.id}->${child.id}`,
    from: parent.id,
    to: child.id,
    color,
    kind,
    d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
  }
}

function edgeElbow(parent: LayoutNode, child: LayoutNode, color: string, direction: 'down' | 'up'): LayoutEdge {
  const x1 = parent.x + parent.w / 2
  const y1 = direction === 'down' ? parent.y + parent.h : parent.y
  const x2 = child.x + child.w / 2
  const y2 = direction === 'down' ? child.y : child.y + child.h
  const mid = (y1 + y2) / 2
  const r = Math.min(12, Math.abs(y2 - y1) / 2, Math.abs(x2 - x1) / 2)
  const dir = x2 >= x1 ? 1 : -1
  return {
    id: `${parent.id}->${child.id}`,
    from: parent.id,
    to: child.id,
    color,
    kind: 'branch',
    d: `M ${x1} ${y1} L ${x1} ${mid - dir * 0} L ${x2 - dir * r} ${mid} Q ${x2} ${mid} ${x2} ${mid + (direction === 'down' ? r : -r)} L ${x2} ${y2}`,
  }
}

function collectVertical(tree: VTree, nodes: LayoutNode[]): void {
  nodes.push(tree.node)
  for (const child of tree.children) collectVertical(child, nodes)
}

function collectHorizontal(tree: HTree, nodes: LayoutNode[]): void {
  nodes.push(tree.node)
  for (const child of tree.children) collectHorizontal(child, nodes)
}

function rectCenter(rect: LayoutRect): { x: number; y: number } {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 }
}

function edgeRelationship(from: LayoutNode, to: LayoutNode, color: string, id: string, label?: string): LayoutEdge {
  const a = rectCenter(from)
  const b = rectCenter(to)
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy) || 1
  const offset = 0.35
  const cx = (a.x + b.x) / 2 - (dy / len) * Math.min(80, len * offset)
  const cy = (a.y + b.y) / 2 + (dx / len) * Math.min(80, len * offset)
  return {
    id,
    from: from.id,
    to: to.id,
    color,
    kind: 'relationship',
    d: `M ${a.x} ${a.y} Q ${cx} ${cy}, ${b.x} ${b.y}`,
    ...(label ? { label } : {}),
  }
}

function subtreeRects(nodes: Map<string, LayoutNode>, source: MindMapNode): LayoutRect[] {
  const rects: LayoutRect[] = []
  const walk = (node: MindMapNode): void => {
    const layout = nodes.get(node.id)
    if (layout) rects.push(layout)
    for (const child of node.children ?? []) walk(child)
  }
  walk(source)
  return rects
}

function union(rects: LayoutRect[]): LayoutRect | null {
  if (!rects.length) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const rect of rects) {
    minX = Math.min(minX, rect.x)
    minY = Math.min(minY, rect.y)
    maxX = Math.max(maxX, rect.x + rect.w)
    maxY = Math.max(maxY, rect.y + rect.h)
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

function buildDecorations(sheet: MindMapSheet, nodes: Map<string, LayoutNode>, theme: RenderTheme): LayoutDecoration[] {
  const decorations: LayoutDecoration[] = []
  const walk = (node: MindMapNode): void => {
    const layout = nodes.get(node.id)
    if (layout) {
      for (const boundary of node.boundaries ?? []) {
        const rects = boundary.range === 'master'
          ? subtreeRects(nodes, node)
          : (node.children ?? []).slice(boundary.range[0], boundary.range[1]).flatMap(child => subtreeRects(nodes, child))
        const box = union(rects)
        if (box) {
          decorations.push({
            kind: 'boundary',
            id: boundary.id,
            x: box.x - 14,
            y: box.y - 14,
            w: box.w + 28,
            h: box.h + 28,
            color: theme.line,
            ...(boundary.text ? { text: boundary.text } : {}),
          })
        }
      }
      for (const summary of node.summaries ?? []) {
        const rects = (node.children ?? []).slice(summary.range[0], summary.range[1]).flatMap(child => subtreeRects(nodes, child))
        const box = union(rects)
        if (box) {
          const x = box.x + box.w + 16
          const y = box.y + box.h / 2
          decorations.push({
            kind: 'summary',
            id: summary.id,
            x,
            y: y - 14,
            w: 160,
            h: 28,
            color: layout.color,
            text: summary.text,
            d: `M ${box.x + box.w + 4} ${box.y + 6} C ${x - 6} ${box.y + 6}, ${x - 6} ${box.y + box.h - 6}, ${box.x + box.w + 4} ${box.y + box.h - 6}`,
          })
        }
      }
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(sheet.root)
  return decorations
}

function layoutMindmap(sheet: MindMapSheet, theme: RenderTheme, nodes: LayoutNode[], edges: LayoutEdge[]): void {
  const root = makeNode(sheet.root, 0, 'root', theme.rootFill, theme)
  root.x = 0
  root.y = 0
  nodes.push(root)
  const children = sheet.root.collapsed ? [] : sheet.root.children ?? []
  const trees = children.map((child, index) => ({
    tree: buildVertical(child, 1, paletteColor(theme, index), theme),
    side: 'right' as 'left' | 'right',
  }))
  for (const item of trees) collectVertical(item.tree, nodes)
  let leftHeight = 0
  let rightHeight = 0
  for (const item of trees) {
    if (leftHeight <= rightHeight) {
      item.side = 'left'
      leftHeight += item.tree.height
    } else {
      rightHeight += item.tree.height
    }
  }
  const gap = H_GAP * 1.4
  const rightTrees = trees.filter(item => item.side === 'right')
  const leftTrees = trees.filter(item => item.side === 'left')
  const rootCenterY = 0
  root.y = rootCenterY - root.h / 2
  const block = (list: typeof trees): number =>
    list.reduce((sum, item) => sum + item.tree.height, 0) + Math.max(0, list.length - 1) * SIBLING_GAP
  const place = (list: typeof trees, side: 'left' | 'right'): void => {
    let cursor = rootCenterY - block(list) / 2
    for (const item of list) {
      const left = side === 'right' ? root.x + root.w + gap : root.x - gap - item.tree.width
      placeVertical(item.tree, left, cursor, side, edges)
      edges.push(edgeBetween(root, item.tree.node, theme.line, 'branch', side))
      cursor += item.tree.height + SIBLING_GAP
    }
  }
  place(rightTrees, 'right')
  place(leftTrees, 'left')
}

function layoutLogic(sheet: MindMapSheet, theme: RenderTheme, nodes: LayoutNode[], edges: LayoutEdge[], side: 'left' | 'right'): void {
  const root = makeNode(sheet.root, 0, 'root', theme.rootFill, theme)
  nodes.push(root)
  const children = sheet.root.collapsed ? [] : sheet.root.children ?? []
  const trees = children.map((child, index) => buildVertical(child, 1, paletteColor(theme, index), theme))
  for (const tree of trees) collectVertical(tree, nodes)
  const blockH = trees.reduce((sum, tree) => sum + tree.height, 0) + Math.max(0, trees.length - 1) * SIBLING_GAP
  root.y = -root.h / 2
  root.x = 0
  let cursor = -blockH / 2
  for (const tree of trees) {
    const left = side === 'right' ? root.x + root.w + H_GAP : root.x - H_GAP - tree.width
    placeVertical(tree, left, cursor, side, edges)
    edges.push(edgeBetween(root, tree.node, theme.line, 'branch', side))
    cursor += tree.height + SIBLING_GAP
  }
}

function layoutOrg(sheet: MindMapSheet, theme: RenderTheme, nodes: LayoutNode[], edges: LayoutEdge[], direction: 'down' | 'up'): void {
  const root = makeNode(sheet.root, 0, 'root', theme.rootFill, theme)
  nodes.push(root)
  const children = sheet.root.collapsed ? [] : sheet.root.children ?? []
  const trees = children.map((child, index) => buildHorizontal(child, 1, paletteColor(theme, index), theme))
  for (const tree of trees) collectHorizontal(tree, nodes)
  const blockW = trees.reduce((sum, tree) => sum + tree.width, 0) + Math.max(0, trees.length - 1) * H_GAP
  root.x = -root.w / 2
  root.y = direction === 'down' ? 0 : (trees.length ? Math.max(...trees.map(tree => tree.height)) + V_GAP + root.h : 0) - root.h
  let cursor = -blockW / 2
  for (const tree of trees) {
    const top = direction === 'down' ? root.h + V_GAP : -tree.height - V_GAP
    placeHorizontal(tree, cursor, top, direction, edges)
    edges.push(edgeElbow(root, tree.node, theme.line, direction))
    cursor += tree.width + H_GAP
  }
}

function layoutTimeline(sheet: MindMapSheet, theme: RenderTheme, nodes: LayoutNode[], edges: LayoutEdge[], decorations: LayoutDecoration[], direction: 'vertical' | 'horizontal'): void {
  const root = makeNode(sheet.root, 0, 'root', theme.rootFill, theme)
  root.x = -root.w / 2
  root.y = 0
  nodes.push(root)
  const children = sheet.root.collapsed ? [] : sheet.root.children ?? []
  const step = 96
  if (direction === 'vertical') {
    const axisX = 0
    decorations.push({ kind: 'timeline-axis', id: 'timeline-axis', x: axisX - 1, y: root.h, w: 2, h: Math.max(step, children.length * step), color: theme.line })
    children.forEach((child, index) => {
      const tree = buildVertical(child, 1, paletteColor(theme, index), theme)
      collectVertical(tree, nodes)
      const right = index % 2 === 0
      const left = right ? 34 : -34 - tree.width
      placeVertical(tree, left, root.h + 28 + index * step, right ? 'right' : 'left', edges, 'timeline')
      const y = tree.node.y + tree.node.h / 2
      edges.push({
        id: `axis->${child.id}`,
        from: 'axis',
        to: child.id,
        color: paletteColor(theme, index),
        kind: 'timeline',
        d: right
          ? `M ${axisX} ${y} L ${tree.node.x} ${y}`
          : `M ${axisX} ${y} L ${tree.node.x + tree.node.w} ${y}`,
      })
    })
  } else {
    const axisY = 0
    decorations.push({ kind: 'timeline-axis', id: 'timeline-axis', x: root.w, y: axisY - 1, w: Math.max(step, children.length * step), h: 2, color: theme.line })
    children.forEach((child, index) => {
      const tree = buildHorizontal(child, 1, paletteColor(theme, index), theme)
      collectHorizontal(tree, nodes)
      const below = index % 2 === 0
      placeHorizontal(tree, root.w + 28 + index * step, below ? 30 : -30 - tree.height, below ? 'down' : 'up', edges)
      const x = tree.node.x + tree.node.w / 2
      edges.push({
        id: `axis->${child.id}`,
        from: 'axis',
        to: child.id,
        color: paletteColor(theme, index),
        kind: 'timeline',
        d: `M ${x} ${axisY} L ${x} ${below ? tree.node.y : tree.node.y + tree.node.h}`,
      })
    })
  }
}

function layoutFishbone (
  sheet: MindMapSheet,
  theme: RenderTheme,
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  decorations: LayoutDecoration[],
): void {
  const root = makeNode(sheet.root, 0, 'root', theme.rootFill, theme)
  root.x = 0
  root.y = 0
  nodes.push(root)
  const spineY = root.h / 2
  const children = sheet.root.collapsed ? [] : sheet.root.children ?? []
  const step = 190
  const spineWidth = Math.max(320, children.length * step)
  decorations.push({ kind: 'fishbone-spine', id: 'fishbone-spine', x: root.w, y: spineY - 1, w: spineWidth, h: 2, color: theme.line })
  children.forEach((child, index) => {
    const tree = buildVertical(child, 1, paletteColor(theme, index), theme)
    collectVertical(tree, nodes)
    const above = index % 2 === 0
    const x = root.w + 90 + index * step
    const y = above ? spineY - 120 - tree.height : spineY + 120
    placeVertical(tree, x, y, 'right', edges, 'fishbone')
    edges.push({
      id: `bone->${child.id}`,
      from: 'spine',
      to: child.id,
      color: paletteColor(theme, index),
      kind: 'fishbone',
      d: `M ${x} ${spineY} L ${tree.node.x} ${tree.node.y + tree.node.h / 2}`,
    })
  })
}

function placeDetached(sheet: MindMapSheet, theme: RenderTheme, nodes: LayoutNode[], edges: LayoutEdge[]): void {
  const root = sheet.root
  const rootLayout = nodes.find(node => node.id === root.id)
  let index = 0
  for (const node of root.detached ?? []) {
    const tree = buildVertical(node, 1, paletteColor(theme, index + 2), theme, 'detached')
    collectVertical(tree, nodes)
    const x = node.position?.x ?? ((rootLayout?.x ?? 0) + (rootLayout?.w ?? 0) + 80)
    const y = node.position?.y ?? ((rootLayout?.y ?? 0) + (rootLayout?.h ?? 0) + 80 + index * 40)
    placeVertical(tree, x, y, 'right', edges)
    index += 1
  }
}

function layoutCallouts(sheet: MindMapSheet, theme: RenderTheme, nodes: LayoutNode[], edges: LayoutEdge[]): void {
  const byId = new Map(nodes.map(node => [node.id, node]))
  const walk = (node: MindMapNode): void => {
    const parent = byId.get(node.id)
    if (parent) {
      let offset = 0
      for (const callout of node.callouts ?? []) {
        const tree = buildVertical(callout, parent.depth + 1, paletteColor(theme, parent.depth), theme, 'callout')
        collectVertical(tree, nodes)
        const x = parent.x + parent.w + 24
        const y = parent.y + offset
        placeVertical(tree, x, y, 'right', edges)
        offset += tree.height + 8
      }
    }
    for (const child of node.children ?? []) walk(child)
  }
  walk(sheet.root)
}

function bounds (
  nodes: LayoutNode[],
  decorations: LayoutDecoration[],
  edges: LayoutEdge[],
): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const node of nodes) {
    minX = Math.min(minX, node.x)
    minY = Math.min(minY, node.y)
    maxX = Math.max(maxX, node.x + node.w)
    maxY = Math.max(maxY, node.y + node.h)
  }
  for (const item of decorations) {
    minX = Math.min(minX, item.x)
    minY = Math.min(minY, item.y)
    maxX = Math.max(maxX, item.x + item.w)
    maxY = Math.max(maxY, item.y + item.h)
  }
  // 关系线可能绕出节点范围：用路径里的数字做粗略兜底。
  for (const edge of edges) {
    if (edge.kind !== 'relationship') continue
    for (const match of edge.d.matchAll(/-?\d+(?:\.\d+)?/g)) {
      const value = Number(match[0])
      if (!Number.isFinite(value)) continue
    }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  return { minX, minY, maxX, maxY }
}

/** 布局一张工作表。 */
export function layoutSheet(sheet: MindMapSheet): LayoutResult {
  const theme = themeOf(sheet.theme)
  const nodes: LayoutNode[] = []
  const edges: LayoutEdge[] = []
  const decorations: LayoutDecoration[] = []
  const structure = sheet.structure
  if (structure === 'mindmap' || structure === 'unbalanced') layoutMindmap(sheet, theme, nodes, edges)
  else if (structure === 'logic-left') layoutLogic(sheet, theme, nodes, edges, 'left')
  else if (structure === 'org-down') layoutOrg(sheet, theme, nodes, edges, 'down')
  else if (structure === 'org-up') layoutOrg(sheet, theme, nodes, edges, 'up')
  else if (structure === 'timeline-vertical') layoutTimeline(sheet, theme, nodes, edges, decorations, 'vertical')
  else if (structure === 'timeline-horizontal') layoutTimeline(sheet, theme, nodes, edges, decorations, 'horizontal')
  else if (structure === 'fishbone-left') layoutFishbone(sheet, theme, nodes, edges, decorations)
  else layoutLogic(sheet, theme, nodes, edges, 'right')
  placeDetached(sheet, theme, nodes, edges)
  layoutCallouts(sheet, theme, nodes, edges)
  const nodeMap = new Map(nodes.map(node => [node.id, node]))
  decorations.push(...buildDecorations(sheet, nodeMap, theme))
  for (const relation of sheet.relationships ?? []) {
    const from = nodeMap.get(relation.from)
    const to = nodeMap.get(relation.to)
    if (from && to) edges.push(edgeRelationship(from, to, theme.muted, relation.id, relation.label))
  }
  const box = bounds(nodes, decorations, edges)
  if (!nodes.length) throw new MindMapError('empty_map', '工作表没有可布局的节点', 'root')
  return {
    width: Math.max(1, box.maxX - box.minX + PAD * 2),
    height: Math.max(1, box.maxY - box.minY + PAD * 2),
    offsetX: PAD - box.minX,
    offsetY: PAD - box.minY,
    theme,
    nodes,
    edges,
    decorations,
  }
}
