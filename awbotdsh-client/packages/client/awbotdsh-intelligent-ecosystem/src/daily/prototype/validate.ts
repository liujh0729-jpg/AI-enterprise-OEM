/** 原型文档的规范化、查找与通用小工具。 */
import { randomUUID } from 'node:crypto'
import {
  PROTOTYPE_LIMITS,
  PrototypeError,
  type NodePatch,
  type PrototypeAsset,
  type PrototypeDoc,
  type PrototypeInteraction,
  type PrototypeNode,
  type PrototypePage,
  type TextStyle,
  type NodeStyle,
} from './types.ts'

export interface LocatedNode {
  node: PrototypeNode
  parent: PrototypeNode | null
  list: PrototypeNode[]
  index: number
  page: PrototypePage
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function safeFileName(value: string): string {
  return (value || 'prototype').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120)
}

export function textOf(value: unknown, limit: number = PROTOTYPE_LIMITS.text): string | undefined {
  return typeof value === 'string' ? value.slice(0, limit) : undefined
}

export function finiteOf(value: unknown): number | undefined {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

export function positiveOf(value: unknown): number | undefined {
  const parsed = finiteOf(value)
  return parsed !== undefined && parsed > 0 ? parsed : undefined
}

export function sanitizeLink(value: unknown): { url: string; target?: '_blank' | '_self' } | undefined {
  if (!value || typeof value !== 'object') return undefined
  const source = value as Record<string, unknown>
  const url = typeof source.url === 'string' ? source.url.trim().slice(0, 2_000) : ''
  if (!url) return undefined
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return undefined
  const target = source.target === '_blank' || source.target === '_self' ? source.target : undefined
  return { url, ...(target ? { target } : {}) }
}

function colorOf(value: unknown): string | undefined {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/u.test(value) ? value : undefined
}

function styleOf(value: unknown): NodeStyle | undefined {
  if (!value || typeof value !== 'object') return undefined
  const source = value as Record<string, unknown>
  const style: NodeStyle = {}
  const fill = colorOf(source.fill)
  const stroke = colorOf(source.stroke)
  const strokeWidth = finiteOf(source.strokeWidth)
  const radius = finiteOf(source.radius)
  if (fill) style.fill = fill
  if (stroke) style.stroke = stroke
  if (strokeWidth !== undefined) style.strokeWidth = Math.max(0, Math.min(100, strokeWidth))
  if (radius !== undefined) style.radius = Math.max(0, Math.min(1_000, radius))
  for (const side of ['borderTop', 'borderRight', 'borderBottom', 'borderLeft'] as const) {
    if (typeof source[side] === 'boolean') style[side] = source[side]
  }
  return Object.keys(style).length ? style : undefined
}

function textStyleOf(value: unknown): TextStyle | undefined {
  if (!value || typeof value !== 'object') return undefined
  const source = value as Record<string, unknown>
  const style: TextStyle = {}
  if (typeof source.fontFamily === 'string') style.fontFamily = source.fontFamily.slice(0, 120)
  const fontSize = finiteOf(source.fontSize)
  if (fontSize !== undefined) style.fontSize = Math.max(4, Math.min(400, fontSize))
  const fontWeight = finiteOf(source.fontWeight)
  if (fontWeight !== undefined) style.fontWeight = Math.max(100, Math.min(900, Math.round(fontWeight)))
  if (typeof source.italic === 'boolean') style.italic = source.italic
  if (typeof source.underline === 'boolean') style.underline = source.underline
  if (typeof source.strikethrough === 'boolean') style.strikethrough = source.strikethrough
  const color = colorOf(source.color)
  if (color) style.color = color
  if (source.align === 'left' || source.align === 'center' || source.align === 'right' || source.align === 'justify') style.align = source.align
  if (source.verticalAlign === 'top' || source.verticalAlign === 'middle' || source.verticalAlign === 'bottom') style.verticalAlign = source.verticalAlign
  const lineHeight = finiteOf(source.lineHeight)
  if (lineHeight !== undefined) style.lineHeight = Math.max(0.8, Math.min(3, lineHeight))
  return Object.keys(style).length ? style : undefined
}

const IX_ACTION_TYPES = ['navigate', 'openLink', 'show', 'hide', 'toggle', 'setPanelState', 'setText', 'moveBy', 'setVariable', 'unknown'] as const

function actionOf(value: unknown): PrototypeInteraction['cases'][number]['actions'][number] | undefined {
  if (!value || typeof value !== 'object') return undefined
  const source = value as Record<string, unknown>
  const type = IX_ACTION_TYPES.includes(source.type as never) ? source.type as typeof IX_ACTION_TYPES[number] : 'unknown'
  const action: PrototypeInteraction['cases'][number]['actions'][number] = { type }
  if (typeof source.pageId === 'string') action.pageId = source.pageId.slice(0, 80)
  if (typeof source.url === 'string' && /^(https?:|mailto:)/u.test(source.url)) action.url = source.url.slice(0, 2_000)
  if (source.target === '_blank' || source.target === '_self') action.target = source.target
  if (Array.isArray(source.targetIds)) action.targetIds = source.targetIds.filter((item): item is string => typeof item === 'string').map(item => item.slice(0, 80))
  for (const key of ['panelId', 'stateId', 'targetId', 'variable'] as const) {
    const value = source[key]
    if (typeof value === 'string') action[key] = value.slice(0, 200)
  }
  if (typeof source.text === 'string') action.text = source.text.slice(0, PROTOTYPE_LIMITS.text)
  if (typeof source.value === 'string') action.value = source.value.slice(0, 10_000)
  for (const key of ['dx', 'dy'] as const) {
    const parsed = finiteOf(source[key])
    if (parsed !== undefined) action[key] = Math.max(-100_000, Math.min(100_000, parsed))
  }
  if (typeof source.nativeType === 'string') action.nativeType = source.nativeType.slice(0, 200)
  if (typeof source.detail === 'string') action.detail = source.detail.slice(0, 2_000)
  return action
}

function interactionOf(value: unknown): PrototypeInteraction | undefined {
  if (!value || typeof value !== 'object') return undefined
  const source = value as Record<string, unknown>
  if (typeof source.event !== 'string' || !Array.isArray(source.cases)) return undefined
  const cases = source.cases.flatMap((candidate) => {
    if (!candidate || typeof candidate !== 'object') return []
    const entry = candidate as Record<string, unknown>
    return [{
      id: typeof entry.id === 'string' && entry.id ? entry.id : randomUUID(),
      ...(typeof entry.condition === 'string' && entry.condition ? { condition: entry.condition.slice(0, 2_000) } : {}),
      actions: Array.isArray(entry.actions)
        ? entry.actions.map(actionOf).filter((item): item is NonNullable<typeof item> => Boolean(item))
        : [],
    }]
  })
  return {
    id: typeof source.id === 'string' && source.id ? source.id : randomUUID(),
    event: source.event.slice(0, 80),
    cases,
  }
}

export function normalizeNode(input: unknown, path: string): PrototypeNode {
  if (!input || typeof input !== 'object') throw new PrototypeError('invalid_node', `节点必须是对象：${path}`, 'node')
  const source = input as Record<string, unknown>
  const id = typeof source.id === 'string' && source.id ? source.id.slice(0, 80) : randomUUID()
  const type = source.type
  if (!['rect', 'shape', 'text', 'image', 'input', 'line', 'table', 'panel', 'group', 'frame', 'hotspot'].includes(String(type))) {
    throw new PrototypeError('invalid_type', `不支持的节点类型：${String(type)}（${path}）`, 'node')
  }
  const x = finiteOf(source.x) ?? 0
  const y = finiteOf(source.y) ?? 0
  const w = Math.max(1, finiteOf(source.w) ?? 1)
  const h = Math.max(1, finiteOf(source.h) ?? 1)
  const node: PrototypeNode = {
    id,
    type: type as PrototypeNode['type'],
    x,
    y,
    w,
    h,
  }
  if (typeof source.name === 'string' && source.name) node.name = source.name.slice(0, 200)
  const rotation = finiteOf(source.rotation)
  if (rotation !== undefined) node.rotation = rotation
  const opacity = finiteOf(source.opacity)
  if (opacity !== undefined) node.opacity = Math.max(0, Math.min(1, opacity))
  if (source.hidden === true) node.hidden = true
  const style = styleOf(source.style)
  if (style) node.style = style
  const textStyle = textStyleOf(source.textStyle)
  if (textStyle) node.textStyle = textStyle
  const text = textOf(source.text)
  if (text !== undefined) node.text = text
  const note = textOf(source.note, PROTOTYPE_LIMITS.note)
  if (note) node.note = note
  const link = sanitizeLink(source.link)
  if (link) node.link = link
  if (Array.isArray(source.interactions)) {
    const interactions = source.interactions.map(interactionOf).filter((item): item is PrototypeInteraction => Boolean(item))
    if (interactions.length) node.interactions = interactions
  }
  if (typeof source.assetId === 'string') node.assetId = source.assetId.slice(0, 120)
  if (source.fit === 'fill' || source.fit === 'contain' || source.fit === 'cover') node.fit = source.fit
  if (source.inputType === 'text' || source.inputType === 'textarea' || source.inputType === 'select' || source.inputType === 'checkbox' || source.inputType === 'radio') {
    node.inputType = source.inputType
  }
  if (typeof source.placeholder === 'string') node.placeholder = source.placeholder.slice(0, 500)
  if (typeof source.value === 'string') node.value = source.value.slice(0, 10_000)
  if (Array.isArray(source.options)) {
    node.options = source.options.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const entry = item as Record<string, unknown>
      const label = typeof entry.label === 'string' ? entry.label.slice(0, 500) : ''
      const value = typeof entry.value === 'string' ? entry.value.slice(0, 500) : label
      return label ? [{ label, value, ...(entry.selected === true ? { selected: true } : {}) }] : []
    })
  }
  if (typeof source.checked === 'boolean') node.checked = source.checked
  if (typeof source.multiple === 'boolean') node.multiple = source.multiple
  for (const key of ['x1', 'y1', 'x2', 'y2'] as const) {
    const value = finiteOf(source[key])
    if (value !== undefined) node[key] = value
  }
  if (Array.isArray(source.rows)) {
    node.rows = source.rows.flatMap((row) => {
      if (!Array.isArray(row)) return []
      return [row.flatMap((cell) => {
        if (!cell || typeof cell !== 'object') return [{}]
        const entry = cell as Record<string, unknown>
        return [{
          ...(typeof entry.text === 'string' ? { text: entry.text.slice(0, 10_000) } : {}),
          ...(finiteOf(entry.colspan) ? { colspan: Math.max(1, Math.min(50, finiteOf(entry.colspan) ?? 1)) } : {}),
          ...(finiteOf(entry.rowspan) ? { rowspan: Math.max(1, Math.min(50, finiteOf(entry.rowspan) ?? 1)) } : {}),
        }]
      })]
    })
  }
  if (typeof source.clip === 'boolean') node.clip = source.clip
  if (typeof source.activeStateId === 'string') node.activeStateId = source.activeStateId.slice(0, 80)
  if (Array.isArray(source.states)) {
    node.states = source.states.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const entry = item as Record<string, unknown>
      const stateId = typeof entry.id === 'string' && entry.id ? entry.id.slice(0, 80) : randomUUID()
      const name = typeof entry.name === 'string' && entry.name ? entry.name.slice(0, 200) : stateId
      const nodes = Array.isArray(entry.nodes) ? entry.nodes.map((child, index) => normalizeNode(child, `${path}.states[${name}].nodes[${index}]`)) : []
      return [{ id: stateId, name, nodes }]
    })
  }
  if (Array.isArray(source.children)) {
    node.children = source.children.map((child, index) => normalizeNode(child, `${path}.children[${index}]`))
  }
  if (typeof source.src === 'string') node.src = source.src.slice(0, 2_000)
  if (source.native && typeof source.native === 'object') node.native = source.native as Record<string, unknown>
  return node
}

export function normalizePage(input: unknown, index: number): PrototypePage {
  if (!input || typeof input !== 'object') throw new PrototypeError('invalid_page', `页面必须是对象：pages[${index}]`, 'page')
  const source = input as Record<string, unknown>
  const id = typeof source.id === 'string' && source.id ? source.id.slice(0, 80) : randomUUID()
  const name = typeof source.name === 'string' && source.name ? source.name.slice(0, 200) : `页面 ${index + 1}`
  const width = Math.max(1, finiteOf(source.width) ?? 1440)
  const height = Math.max(1, finiteOf(source.height) ?? 900)
  const nodes = Array.isArray(source.nodes) ? source.nodes.map((node, nodeIndex) => normalizeNode(node, `pages[${index}].nodes[${nodeIndex}]`)) : []
  const page: PrototypePage = { id, name, width, height, nodes }
  if (Array.isArray(source.folder)) page.folder = source.folder.filter(item => typeof item === 'string').map(item => item.slice(0, 200))
  const background = colorOf(source.background)
  if (background) page.background = background
  const notes = textOf(source.notes, PROTOTYPE_LIMITS.note)
  if (notes) page.notes = notes
  if (typeof source.html === 'string' && source.html.trim()) page.html = source.html.slice(0, PROTOTYPE_LIMITS.pageHtml)
  if (typeof source.css === 'string' && source.css.trim()) page.css = source.css.slice(0, PROTOTYPE_LIMITS.pageCss)
  if (Array.isArray(source.interactions)) {
    const interactions = source.interactions.map(interactionOf).filter((item): item is PrototypeInteraction => Boolean(item))
    if (interactions.length) page.interactions = interactions
  }
  return page
}

function assetOf(value: unknown): PrototypeAsset | undefined {
  if (!value || typeof value !== 'object') return undefined
  const source = value as Record<string, unknown>
  if (typeof source.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(source.sha256)) return undefined
  if (source.ext !== 'png' && source.ext !== 'jpg') return undefined
  const bytes = finiteOf(source.bytes)
  if (bytes === undefined || bytes < 1) return undefined
  const width = finiteOf(source.width)
  const height = finiteOf(source.height)
  return {
    sha256: source.sha256,
    ext: source.ext,
    bytes,
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  }
}

export function normalizeDoc(input: unknown, options: { id: string; now?: string }): PrototypeDoc {
  if (!input || typeof input !== 'object') throw new PrototypeError('invalid_doc', '文档必须是对象', 'json')
  const source = input as Record<string, unknown>
  const pagesInput = Array.isArray(source.pages) ? source.pages : []
  if (!pagesInput.length) throw new PrototypeError('no_pages', '文档至少需要一个页面', 'page')
  if (pagesInput.length > PROTOTYPE_LIMITS.pages) throw new PrototypeError('too_many_pages', '页面数量超过上限', 'page')
  const pages = pagesInput.map(normalizePage)
  const ids = new Set<string>()
  let nodeCount = 0
  for (const page of pages) {
    if (ids.has(page.id)) throw new PrototypeError('duplicate_id', `页面 ID 重复：${page.id}`, 'id')
    ids.add(page.id)
    walkNodes(page.nodes, (node) => {
      nodeCount += 1
      if (ids.has(node.id)) throw new PrototypeError('duplicate_id', `节点 ID 重复：${node.id}`, 'id')
      ids.add(node.id)
    })
  }
  if (nodeCount > PROTOTYPE_LIMITS.nodes) throw new PrototypeError('too_many_nodes', '节点数量超过上限', 'node')
  const canvasSource = source.canvas && typeof source.canvas === 'object' ? source.canvas as Record<string, unknown> : {}
  const maxWidth = Math.max(1, ...pages.map(page => page.width))
  const maxHeight = Math.max(1, ...pages.map(page => page.height))
  const canvas = {
    width: Math.max(320, finiteOf(canvasSource.width) ?? maxWidth),
    height: Math.max(240, finiteOf(canvasSource.height) ?? maxHeight),
    background: colorOf(canvasSource.background) ?? '#FFFFFF',
  }
  const variables = Array.isArray(source.variables)
    ? source.variables.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const entry = item as Record<string, unknown>
      const name = typeof entry.name === 'string' ? entry.name.slice(0, 200) : ''
      if (!name) return []
      return [{ id: typeof entry.id === 'string' && entry.id ? entry.id.slice(0, 80) : randomUUID(), name, value: typeof entry.value === 'string' ? entry.value.slice(0, 10_000) : '' }]
    })
    : undefined
  const assets: Record<string, PrototypeAsset> = {}
  if (source.assets && typeof source.assets === 'object') {
    for (const [key, value] of Object.entries(source.assets as Record<string, unknown>)) {
      const asset = assetOf(value)
      if (asset) assets[key] = asset
    }
  }
  const now = options.now ?? nowIso()
  const doc: PrototypeDoc = {
    version: 1,
    id: options.id,
    title: typeof source.title === 'string' && source.title.trim() ? source.title.trim().slice(0, PROTOTYPE_LIMITS.title) : '未命名原型',
    revision: Math.max(1, Math.floor(finiteOf(source.revision) ?? 1)),
    canvas,
    pages,
    assets,
    createdAt: typeof source.createdAt === 'string' ? source.createdAt : now,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : now,
  }
  if (variables?.length) doc.variables = variables
  if (source.design && typeof source.design === 'object') {
    const design = source.design as Record<string, unknown>
    const systemId = typeof design.systemId === 'string' ? design.systemId.slice(0, 80) : ''
    const templateId = typeof design.templateId === 'string' ? design.templateId.slice(0, 80) : ''
    if (systemId || templateId) doc.design = { ...(systemId ? { systemId } : {}), ...(templateId ? { templateId } : {}) }
  }
  if (source.source && typeof source.source === 'object') doc.source = source.source as NonNullable<PrototypeDoc['source']>
  if (source.importReport && typeof source.importReport === 'object') doc.importReport = source.importReport as NonNullable<PrototypeDoc['importReport']>
  return doc
}

export function newDoc(title: string, width = 1440, height = 900): PrototypeDoc {
  const now = nowIso()
  const id = randomUUID()
  const page: PrototypePage = {
    id: randomUUID(),
    name: '页面 1',
    width,
    height,
    nodes: [],
  }
  return {
    version: 1,
    id,
    title: (title || '未命名原型').slice(0, PROTOTYPE_LIMITS.title),
    revision: 1,
    canvas: { width, height, background: '#FFFFFF' },
    pages: [page],
    assets: {},
    source: { kind: 'created' },
    createdAt: now,
    updatedAt: now,
  }
}

export function walkNodes(nodes: PrototypeNode[], visit: (node: PrototypeNode) => void): void {
  for (const node of nodes) {
    visit(node)
    if (node.children?.length) walkNodes(node.children, visit)
    for (const state of node.states ?? []) walkNodes(state.nodes, visit)
  }
}

export function nodeIds(nodes: PrototypeNode[]): Set<string> {
  const ids = new Set<string>()
  walkNodes(nodes, node => ids.add(node.id))
  return ids
}

export function findNode(nodes: PrototypeNode[], id: string, page: PrototypePage): LocatedNode | null {
  const walk = (list: PrototypeNode[], parent: PrototypeNode | null): LocatedNode | null => {
    for (let index = 0; index < list.length; index += 1) {
      const node = list[index]
      if (!node) continue
      if (node.id === id) return { node, parent, list, index, page }
      const child = node.children ? walk(node.children, node) : null
      if (child) return child
      for (const state of node.states ?? []) {
        const found = walk(state.nodes, node)
        if (found) return found
      }
    }
    return null
  }
  return walk(nodes, null)
}

export function shiftNodes(nodes: PrototypeNode[], dx: number, dy: number): void {
  for (const node of nodes) {
    node.x += dx
    node.y += dy
    if (node.x1 !== undefined) node.x1 += dx
    if (node.y1 !== undefined) node.y1 += dy
    if (node.x2 !== undefined) node.x2 += dx
    if (node.y2 !== undefined) node.y2 += dy
    if (node.children) shiftNodes(node.children, dx, dy)
    for (const state of node.states ?? []) shiftNodes(state.nodes, dx, dy)
  }
}

export function applyPatch(node: PrototypeNode, patch: NodePatch): void {
  if (patch.name !== undefined) {
    if (patch.name) node.name = patch.name.slice(0, 200)
    else delete node.name
  }
  if (patch.text !== undefined) {
    if (patch.text) node.text = patch.text.slice(0, PROTOTYPE_LIMITS.text)
    else delete node.text
  }
  if (patch.note !== undefined) {
    if (patch.note) node.note = patch.note.slice(0, PROTOTYPE_LIMITS.note)
    else delete node.note
  }
  for (const key of ['x', 'y', 'w', 'h', 'rotation', 'opacity'] as const) {
    const value = patch[key]
    if (value !== undefined && Number.isFinite(value)) {
      if (key === 'w' || key === 'h') node[key] = Math.max(1, value)
      else if (key === 'opacity') node.opacity = Math.max(0, Math.min(1, value))
      else node[key] = value
    }
  }
  if (patch.hidden !== undefined) {
    if (patch.hidden) node.hidden = true
    else delete node.hidden
  }
  if (patch.style !== undefined) {
    const style = styleOf(patch.style)
    if (style) node.style = style
    else delete node.style
  }
  if (patch.textStyle !== undefined) {
    const style = textStyleOf(patch.textStyle)
    if (style) node.textStyle = style
    else delete node.textStyle
  }
  if (patch.link !== undefined) {
    if (patch.link === null) delete node.link
    else {
      const link = sanitizeLink(patch.link)
      if (link) node.link = link
      else throw new PrototypeError('invalid_link', '链接只允许 http、https 或 mailto', 'node')
    }
  }
}
