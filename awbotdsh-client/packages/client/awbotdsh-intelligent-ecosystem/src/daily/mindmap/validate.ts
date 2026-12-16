/**
 * 规范文档的归一化与校验：所有写入（界面、工具、导入）都先经过这里。
 * 这里只处理规范格式；XMind 字段的翻译在 xmind/adapter.ts。
 */
import { randomUUID } from 'node:crypto'
import {
  MINDMAP_LIMITS,
  MindMapError,
  isMindMapStructure,
  isMindMapTheme,
  type MindMapBoundary,
  type MindMapDoc,
  type MindMapNode,
  type MindMapRelationship,
  type MindMapSheet,
  type MindMapSummary,
} from './types.ts'

const HREF_ALLOWED = /^(https?:|mailto:)/i
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function textOf(value: unknown, max: number, path: string): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new MindMapError('invalid_text', `${path} 必须是字符串`, path)
  return value.replace(CONTROL_CHARS, '').replace(/\r\n?/g, '\n').slice(0, max)
}

function titleOf(value: unknown, max: number, path: string): string {
  return textOf(value, max, path).replace(/\s+/g, ' ').trim()
}

function numberIn(value: unknown, min: number, max: number): number | undefined {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return undefined
  return Math.min(max, Math.max(min, parsed))
}

export function safeHref(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().slice(0, 2000)
  return HREF_ALLOWED.test(trimmed) ? trimmed : undefined
}

function stringList(value: unknown, max: number, maxLength: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const list = value
    .filter((item): item is string => typeof item === 'string')
    .map(item => item.replace(CONTROL_CHARS, '').trim().slice(0, maxLength))
    .filter(Boolean)
    .slice(0, max)
  return list.length ? Array.from(new Set(list)) : undefined
}

function recordOrUndefined(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

const STYLE_COLOR = /^#[0-9a-fA-F]{3,8}$/
const NODE_SHAPES = ['rounded', 'rect', 'underline', 'ellipse'] as const

function styleColor(value: unknown): string | undefined {
  return typeof value === 'string' && STYLE_COLOR.test(value.trim()) ? value.trim() : undefined
}

/** 节点样式覆写：只收白名单字段，非法值直接丢弃，超长字体大小夹在可读范围内。 */
export function sanitizeNodeStyle(raw: unknown): NonNullable<MindMapNode['style']> {
  if (!isRecord(raw)) return {}
  const style: NonNullable<MindMapNode['style']> = {}
  const fill = styleColor(raw.fill)
  const textColor = styleColor(raw.textColor)
  const borderColor = styleColor(raw.borderColor)
  if (fill) style.fill = fill
  if (textColor) style.textColor = textColor
  if (borderColor) style.borderColor = borderColor
  const fontSize = numberIn(raw.fontSize, 8, 96)
  if (fontSize) style.fontSize = fontSize
  if (raw.bold === true) style.bold = true
  if (raw.italic === true) style.italic = true
  if (typeof raw.shape === 'string' && (NODE_SHAPES as readonly string[]).includes(raw.shape)) {
    style.shape = raw.shape as typeof NODE_SHAPES[number]
  }
  return style
}

export function newNode(text = '', id = randomUUID()): MindMapNode {
  return { id, text }
}

export function newSheet(title: string, structure: MindMapSheet['structure'] = 'logic-right', theme: MindMapSheet['theme'] = 'dawn'): MindMapSheet {
  return {
    id: randomUUID(),
    title: title || 'Sheet 1',
    structure,
    theme,
    root: newNode(title || '中心主题'),
  }
}

export function newDoc(title: string, structure: MindMapSheet['structure'] = 'logic-right', theme: MindMapSheet['theme'] = 'dawn'): MindMapDoc {
  const now = new Date().toISOString()
  const clean = titleOf(title, 200, 'title') || '未命名思维导图'
  return {
    version: 1,
    id: randomUUID(),
    title: clean,
    revision: 0,
    sheets: [newSheet(clean, structure, theme)],
    createdAt: now,
    updatedAt: now,
  }
}

function normalizeSummary(raw: unknown, childCount: number, path: string): MindMapSummary | null {
  if (!isRecord(raw)) return null
  const range = Array.isArray(raw.range) && raw.range.length === 2
    ? raw.range.map(item => Math.max(0, Math.floor(Number(item) || 0)))
    : null
  if (!range) return null
  const start = Math.min(range[0] ?? 0, Math.max(0, childCount - 1))
  const end = Math.min(Math.max(range[1] ?? start, start), childCount)
  const text = textOf(raw.text, MINDMAP_LIMITS.text, `${path}.text`)
  if (!text) return null
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : randomUUID(),
    range: [start, end],
    text,
    ...(recordOrUndefined(raw.xmind) ? { xmind: recordOrUndefined(raw.xmind) as Record<string, unknown> } : {}),
  }
}

function normalizeBoundary(raw: unknown, childCount: number, path: string): MindMapBoundary | null {
  if (!isRecord(raw)) return null
  let range: MindMapBoundary['range']
  if (raw.range === 'master') range = 'master'
  else if (Array.isArray(raw.range) && raw.range.length === 2) {
    const start = Math.max(0, Math.min(childCount - 1, Math.floor(Number(raw.range[0]) || 0)))
    const end = Math.max(start, Math.min(childCount, Math.floor(Number(raw.range[1]) || start + 1)))
    if (start >= childCount) return null
    range = [start, end]
  } else return null
  const text = textOf(raw.text, 500, `${path}.text`)
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : randomUUID(),
    range,
    ...(text ? { text } : {}),
    ...(recordOrUndefined(raw.xmind) ? { xmind: recordOrUndefined(raw.xmind) as Record<string, unknown> } : {}),
  }
}

function normalizeImage(raw: unknown, path: string, counters: { images: number }): MindMapNode['image'] | undefined {
  if (!isRecord(raw) || typeof raw.src !== 'string' || !raw.src.trim()) return undefined
  counters.images += 1
  if (counters.images > MINDMAP_LIMITS.images) {
    throw new MindMapError('too_many_images', `图片数量超过 ${MINDMAP_LIMITS.images} 张`, path)
  }
  const width = numberIn(raw.width, 1, 4000)
  const height = numberIn(raw.height, 1, 4000)
  return {
    src: raw.src.slice(0, 4000),
    ...(typeof raw.xmindSrc === 'string' && raw.xmindSrc ? { xmindSrc: raw.xmindSrc.slice(0, 4000) } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    ...(typeof raw.align === 'string' && raw.align ? { align: raw.align.slice(0, 20) } : {}),
    ...(typeof raw.lockRatio === 'boolean' ? { lockRatio: raw.lockRatio } : {}),
  }
}

function normalizeNode(
  raw: unknown,
  path: string,
  depth: number,
  ids: Set<string>,
  counters: { nodes: number; images: number },
): MindMapNode {
  if (!isRecord(raw)) throw new MindMapError('invalid_node', `${path} 必须是对象`, path)
  if (depth > MINDMAP_LIMITS.depth) {
    throw new MindMapError('too_deep', `节点层级超过 ${MINDMAP_LIMITS.depth}`, path)
  }
  counters.nodes += 1
  if (counters.nodes > MINDMAP_LIMITS.nodes) {
    throw new MindMapError('too_many_nodes', `节点数量超过 ${MINDMAP_LIMITS.nodes}`, path)
  }
  let id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : randomUUID()
  if (ids.has(id)) {
    if (typeof raw.id === 'string' && raw.id.trim()) throw new MindMapError('duplicate_id', `节点 ID 重复：${id}`, path)
    id = randomUUID()
  }
  ids.add(id)

  const childrenRaw = Array.isArray(raw.children) ? raw.children : []
  const detachedRaw = Array.isArray(raw.detached) ? raw.detached : []
  const calloutsRaw = Array.isArray(raw.callouts) ? raw.callouts : []
  const children = childrenRaw.map((item, index) => normalizeNode(item, `${path}.children[${index}]`, depth + 1, ids, counters))
  const detached = detachedRaw.map((item, index) => normalizeNode(item, `${path}.detached[${index}]`, depth + 1, ids, counters))
  const callouts = calloutsRaw.map((item, index) => normalizeNode(item, `${path}.callouts[${index}]`, depth + 1, ids, counters))

  const labels = stringList(raw.labels, MINDMAP_LIMITS.labels, 60)
  const markers = stringList(raw.markers, MINDMAP_LIMITS.markers, 60)
  const href = safeHref(raw.href)
  const width = numberIn(raw.width, 60, MINDMAP_LIMITS.width)
  const note = textOf(raw.note, MINDMAP_LIMITS.note, `${path}.note`)
  const noteHtml = textOf(raw.noteHtml, MINDMAP_LIMITS.note, `${path}.noteHtml`)
  const position = isRecord(raw.position) && Number.isFinite(Number(raw.position.x)) && Number.isFinite(Number(raw.position.y))
    ? { x: Number(raw.position.x), y: Number(raw.position.y) }
    : undefined
  const summaries = Array.isArray(raw.summaries)
    ? raw.summaries.map((item, index) => normalizeSummary(item, children.length, `${path}.summaries[${index}]`)).filter((item): item is MindMapSummary => Boolean(item))
    : []
  const boundaries = Array.isArray(raw.boundaries)
    ? raw.boundaries.map((item, index) => normalizeBoundary(item, children.length, `${path}.boundaries[${index}]`)).filter((item): item is MindMapBoundary => Boolean(item))
    : []
  const image = normalizeImage(raw.image, `${path}.image`, counters)
  const xmind = recordOrUndefined(raw.xmind)
  const style = raw.style !== undefined ? sanitizeNodeStyle(raw.style) : undefined

  return {
    id,
    text: textOf(raw.text ?? raw.title, MINDMAP_LIMITS.text, `${path}.text`),
    ...(note ? { note } : {}),
    ...(noteHtml ? { noteHtml } : {}),
    ...(href ? { href } : {}),
    ...(labels ? { labels } : {}),
    ...(markers ? { markers } : {}),
    ...(raw.collapsed === true ? { collapsed: true } : {}),
    ...(width ? { width } : {}),
    ...(style && Object.keys(style).length ? { style } : {}),
    ...(position ? { position } : {}),
    ...(image ? { image } : {}),
    ...(summaries.length ? { summaries } : {}),
    ...(boundaries.length ? { boundaries } : {}),
    ...(children.length ? { children } : {}),
    ...(detached.length ? { detached } : {}),
    ...(callouts.length ? { callouts } : {}),
    ...(xmind ? { xmind } : {}),
  }
}

function normalizeRelationship(raw: unknown, path: string, ids: Set<string>, seen: Set<string>): MindMapRelationship {
  if (!isRecord(raw)) throw new MindMapError('invalid_relationship', `${path} 必须是对象`, path)
  const from = typeof raw.from === 'string' ? raw.from : typeof raw.end1Id === 'string' ? raw.end1Id : ''
  const to = typeof raw.to === 'string' ? raw.to : typeof raw.end2Id === 'string' ? raw.end2Id : ''
  if (!ids.has(from) || !ids.has(to)) {
    throw new MindMapError('dangling_relationship', `关系线端点不存在：${from} → ${to}`, path)
  }
  let id = typeof raw.id === 'string' && raw.id ? raw.id : randomUUID()
  if (seen.has(id)) id = randomUUID()
  seen.add(id)
  const label = textOf(raw.label ?? raw.title, 200, `${path}.label`)
  const xmind = recordOrUndefined(raw.xmind)
  return {
    id,
    from,
    to,
    ...(label ? { label } : {}),
    ...(xmind ? { xmind } : {}),
  }
}

function normalizeSheet (
  raw: unknown,
  path: string,
  seen: Set<string>,
  ids: Set<string>,
  counters: { nodes: number; images: number },
): MindMapSheet {
  if (!isRecord(raw)) throw new MindMapError('invalid_sheet', `${path} 必须是对象`, path)
  let id = typeof raw.id === 'string' && raw.id ? raw.id.trim().slice(0, 80) : randomUUID()
  if (seen.has(id)) id = randomUUID()
  seen.add(id)
  const structure = isMindMapStructure(raw.structure) ? raw.structure : 'logic-right'
  const theme = isMindMapTheme(raw.theme) ? raw.theme : 'dawn'
  const root = normalizeNode(raw.root, `${path}.root`, 0, ids, counters)
  const relationshipsRaw = Array.isArray(raw.relationships) ? raw.relationships : []
  const seenRelationships = new Set<string>()
  const relationships = relationshipsRaw
    .map((item, index) => normalizeRelationship(item, `${path}.relationships[${index}]`, ids, seenRelationships))
    .slice(0, MINDMAP_LIMITS.relationships)
  const xmind = recordOrUndefined(raw.xmind)
  return {
    id,
    title: titleOf(raw.title, 200, `${path}.title`) || 'Sheet 1',
    structure,
    theme,
    root,
    ...(relationships.length ? { relationships } : {}),
    ...(xmind ? { xmind } : {}),
  }
}

export interface NormalizeOptions {
  id?: string
  title?: string
  now?: string
}

/** 把任意输入归一化成规范文档；用于 JSON 源码、导入与工具写入。 */
export function normalizeDoc(input: unknown, options: NormalizeOptions = {}): MindMapDoc {
  if (!isRecord(input)) throw new MindMapError('invalid_document', '文档必须是 JSON 对象', '')
  const sheetsRaw = Array.isArray(input.sheets) ? input.sheets : []
  if (!sheetsRaw.length) throw new MindMapError('missing_sheet', '文档至少需要一个工作表', 'sheets')
  if (sheetsRaw.length > MINDMAP_LIMITS.sheets) {
    throw new MindMapError('too_many_sheets', `工作表数量超过 ${MINDMAP_LIMITS.sheets}`, 'sheets')
  }
  const seenSheets = new Set<string>()
  const ids = new Set<string>()
  const counters = { nodes: 0, images: 0 }
  const sheets = sheetsRaw.map((item, index) => normalizeSheet(item, `sheets[${index}]`, seenSheets, ids, counters))
  const now = options.now ?? new Date().toISOString()
  const createdAt = typeof input.createdAt === 'string' && !Number.isNaN(Date.parse(input.createdAt)) ? new Date(input.createdAt).toISOString() : now
  const updatedAt = typeof input.updatedAt === 'string' && !Number.isNaN(Date.parse(input.updatedAt)) ? new Date(input.updatedAt).toISOString() : now
  const revision = Math.max(0, Math.floor(Number(input.revision) || 0))
  const xmind = recordOrUndefined(input.xmind)
  return {
    version: 1,
    id: options.id ?? (typeof input.id === 'string' && input.id ? input.id.trim().slice(0, 80) : randomUUID()),
    title: options.title ?? (titleOf(input.title, 200, 'title') || sheets[0]?.title || '未命名思维导图'),
    revision,
    sheets,
    createdAt,
    updatedAt,
    ...(xmind ? { xmind } : {}),
  }
}

/** 遍历一个工作表里的所有节点（含自由主题、标注、摘要节点之外的子节点）。 */
export function walkSheetNodes(sheet: MindMapSheet, visit: (node: MindMapNode, parent: MindMapNode | null, depth: number) => void): void {
  const walk = (node: MindMapNode, parent: MindMapNode | null, depth: number): void => {
    visit(node, parent, depth)
    for (const child of node.children ?? []) walk(child, node, depth + 1)
    for (const child of node.detached ?? []) walk(child, node, depth + 1)
    for (const child of node.callouts ?? []) walk(child, node, depth + 1)
  }
  walk(sheet.root, null, 0)
}

export function nodeCount(doc: MindMapDoc): number {
  let count = 0
  for (const sheet of doc.sheets) walkSheetNodes(sheet, () => { count += 1 })
  return count
}

export function nodeIndex(doc: MindMapDoc): Map<string, MindMapNode> {
  const index = new Map<string, MindMapNode>()
  for (const sheet of doc.sheets) walkSheetNodes(sheet, (node) => { index.set(node.id, node) })
  return index
}

export function parentIndex(doc: MindMapDoc): Map<string, MindMapNode> {
  const index = new Map<string, MindMapNode>()
  for (const sheet of doc.sheets) {
    walkSheetNodes(sheet, (node, parent) => { if (parent) index.set(node.id, parent) })
  }
  return index
}

export function findSheet(doc: MindMapDoc, sheetId?: string): MindMapSheet {
  if (!sheetId) return doc.sheets[0] as MindMapSheet
  return doc.sheets.find(sheet => sheet.id === sheetId) ?? (doc.sheets[0] as MindMapSheet)
}

export function findNodeInSheet(sheet: MindMapSheet, id: string): MindMapNode | null {
  let found: MindMapNode | null = null
  walkSheetNodes(sheet, (node) => { if (node.id === id) found = node })
  return found
}

/** 浅克隆文档，避免界面与工具共享引用。 */
export function cloneDoc(doc: MindMapDoc): MindMapDoc {
  return structuredClone(doc)
}
