/**
 * XMind 适配层：content.json ↔ 规范文档。
 * 只翻译已知字段；未知字段进入 xmind 袋，导出时合并回写。
 */
import { randomUUID } from 'node:crypto'
import {
  MindMapError,
  STRUCTURE_TO_XMIND,
  isMindMapStructure,
  isMindMapTheme,
  structureFromXmind,
  type MindMapBoundary,
  type MindMapDoc,
  type MindMapNode,
  type MindMapRelationship,
  type MindMapSheet,
  type MindMapStructure,
  type MindMapSummary,
} from '../types.ts'
import { normalizeDoc, safeHref } from '../validate.ts'
import { themeOf } from '../theme.ts'
import { readZip, writeZip, type ZipWriteEntry } from './zip.ts'

const XAP = 'xap:resources/'
const KNOWN_NODE = new Set([
  'id', 'class', 'title', 'titleUnedited', 'attributedTitle', 'notes', 'notesDisplay', 'labels', 'markers', 'href',
  'image', 'position', 'customWidth', 'structureClass', 'children', 'summaries', 'boundaries', 'extensions', 'style', 'branch',
])
const KNOWN_SHEET = new Set([
  'id', 'revisionId', 'class', 'title', 'rootTopic', 'theme', 'relationships', 'extensions', 'topicOverlapping',
  'topicPositioning', 'floatingTopicFlexible', 'compactLayoutModeLevel', 'legend', 'style',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function numberOr(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function bagOf(raw: Record<string, unknown>, known: Set<string>): Record<string, unknown> | undefined {
  const bag: Record<string, unknown> = {}
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) bag[key] = raw[key]
  }
  return Object.keys(bag).length ? bag : undefined
}

function parseRange(value: unknown, childCount: number): MindMapBoundary['range'] | null {
  if (value === 'master') return 'master'
  if (typeof value !== 'string') return null
  const match = /^\((\d+),(\d+)\)$/u.exec(value)
  if (!match) return null
  const start = Math.max(0, Math.min(childCount - 1, Number(match[1])))
  const end = Math.max(start + 1, Math.min(childCount, Number(match[2])))
  return start < childCount ? [start, end] : null
}

function textOfTopic(raw: Record<string, unknown>): string {
  const title = str(raw.title)
  if (title) return title
  const attributed = list(raw.attributedTitle)
  return attributed.map(item => str(record(item).text)).join('')
}

function structureOfSheet(raw: Record<string, unknown>, root: Record<string, unknown>): MindMapStructure {
  const direct = structureFromXmind(root.structureClass)
  if (direct) return direct
  for (const extension of list(raw.extensions)) {
    const content = record(record(extension).content)
    const mapped = structureFromXmind(content.centralTopic) ?? structureFromXmind(content.mainTopic)
    if (mapped) return mapped
  }
  return 'logic-right'
}

function themeOfSheet(raw: Record<string, unknown>): MindMapSheet['theme'] {
  const theme = record(raw.theme)
  const map = record(theme.map)
  const properties = record(map.properties)
  const fill = str(properties['svg:fill'])
  if (fill && /^#(0[0-9a-f]{5}|1[0-9a-f]{5}|2[0-3][0-9a-f]{4})$/iu.test(fill)) return 'dark'
  return 'dawn'
}

function imageOf(raw: unknown, resources: Map<string, Uint8Array>): MindMapNode['image'] | undefined {
  if (!isRecord(raw) || typeof raw.src !== 'string' || !raw.src) return undefined
  const src = raw.src
  const width = numberOr(raw.width, 0)
  const height = numberOr(raw.height, 0)
  if (src.startsWith(XAP)) {
    const name = src.slice(XAP.length)
    const bytes = resources.get(name)
    return {
      src: bytes ? `awb-asset:${name}` : src,
      xmindSrc: src,
      ...(width > 0 ? { width } : {}),
      ...(height > 0 ? { height } : {}),
      ...(typeof raw.align === 'string' && raw.align ? { align: raw.align } : {}),
      ...(typeof raw.lockRatio === 'boolean' ? { lockRatio: raw.lockRatio } : {}),
    }
  }
  return {
    src,
    ...(width > 0 ? { width } : {}),
    ...(height > 0 ? { height } : {}),
    ...(typeof raw.align === 'string' && raw.align ? { align: raw.align } : {}),
  }
}

function summariesOf(raw: Record<string, unknown>, summaryTopics: MindMapNode[], childCount: number): MindMapSummary[] {
  const textById = new Map(summaryTopics.map(topic => [topic.id, topic.text]))
  const result: MindMapSummary[] = []
  for (const item of list(raw.summaries)) {
    const value = record(item)
    const range = parseRange(value.range, childCount)
    if (!range || range === 'master') continue
    const id = str(value.id) || randomUUID()
    const topicId = str(value.topicId)
    const text = textById.get(topicId) ?? ''
    if (!text) continue
    result.push({
      id,
      range,
      text,
      ...(bagOf(value, new Set(['id', 'range', 'topicId', 'class', 'style'])) ? { xmind: bagOf(value, new Set(['id', 'range', 'topicId', 'class', 'style'])) as Record<string, unknown> } : {}),
    })
  }
  return result
}

function boundariesOf(raw: Record<string, unknown>, childCount: number): MindMapBoundary[] {
  const result: MindMapBoundary[] = []
  for (const item of list(raw.boundaries)) {
    const value = record(item)
    const range = parseRange(value.range, childCount)
    if (!range) continue
    const text = str(value.title)
    result.push({
      id: str(value.id) || randomUUID(),
      range,
      ...(text ? { text } : {}),
      ...(bagOf(value, new Set(['id', 'range', 'title', 'class', 'style'])) ? { xmind: bagOf(value, new Set(['id', 'range', 'title', 'class', 'style'])) as Record<string, unknown> } : {}),
    })
  }
  return result
}

function importNode(rawInput: unknown, resources: Map<string, Uint8Array>, depth = 0): MindMapNode {
  const raw = record(rawInput)
  if (depth > 30) throw new MindMapError('too_deep', 'XMind 节点层级过深', 'rootTopic')
  const childrenRaw = record(raw.children)
  const summaryTopics = list(childrenRaw.summary).map(item => importNode(item, resources, depth + 1))
  const children = list(childrenRaw.attached).map(item => importNode(item, resources, depth + 1))
  const detached = list(childrenRaw.detached).map(item => importNode(item, resources, depth + 1))
  const callouts = list(childrenRaw.callout).map(item => importNode(item, resources, depth + 1))
  const notes = record(raw.notes)
  const note = str(record(notes.plain).content)
  const noteHtml = str(record(notes.realHTML).content)
  const labels = list(raw.labels).filter((item): item is string => typeof item === 'string')
  const markers = list(raw.markers).map(item => str(record(item).markerId)).filter(Boolean)
  const href = safeHref(raw.href)
  const image = imageOf(raw.image, resources)
  const position = isRecord(raw.position) && Number.isFinite(Number(raw.position.x)) && Number.isFinite(Number(raw.position.y))
    ? { x: Number(raw.position.x), y: Number(raw.position.y) }
    : undefined
  const width = numberOr(raw.customWidth, 0)
  const collapsed = raw.branch === true || raw.branch === 'folded' || raw.branch === 'collapsed'
  const summaries = summariesOf(raw, summaryTopics, children.length)
  const boundaries = boundariesOf(raw, children.length)
  const bag = bagOf(raw, KNOWN_NODE)
  return {
    id: str(raw.id) || randomUUID(),
    text: textOfTopic(raw),
    ...(note ? { note } : {}),
    ...(noteHtml ? { noteHtml } : {}),
    ...(href ? { href } : {}),
    ...(labels.length ? { labels } : {}),
    ...(markers.length ? { markers } : {}),
    ...(collapsed ? { collapsed: true } : {}),
    ...(width > 0 ? { width } : {}),
    ...(position ? { position } : {}),
    ...(image ? { image } : {}),
    ...(summaries.length ? { summaries } : {}),
    ...(boundaries.length ? { boundaries } : {}),
    ...(children.length ? { children } : {}),
    ...(detached.length ? { detached } : {}),
    ...(callouts.length ? { callouts } : {}),
    ...(bag ? { xmind: bag } : {}),
  }
}

function collectIds(root: MindMapNode): Set<string> {
  const ids = new Set<string>()
  const walk = (node: MindMapNode): void => {
    ids.add(node.id)
    for (const child of node.children ?? []) walk(child)
    for (const child of node.detached ?? []) walk(child)
    for (const child of node.callouts ?? []) walk(child)
  }
  walk(root)
  return ids
}

export interface XmindImportResult {
  doc: MindMapDoc
  resources: Map<string, Uint8Array>
  warnings: string[]
}

/** 导入 .xmind；只读取 content.json 与 resources，不解析 XML。 */
export function importXmind(bytes: Uint8Array, title?: string): XmindImportResult {
  const zip = readZip(bytes)
  const manifest = record(safeJson(zip.files.get('manifest.json')))
  const entries = record(manifest['file-entries'])
  if (Object.keys(entries).length && Object.values(entries).some(value => isRecord(value) && 'encryption-data' in value)) {
    throw new MindMapError('encrypted_xmind', '不支持加密的 .xmind 文件', 'manifest.json')
  }
  const contentBytes = zip.files.get('content.json')
  if (!contentBytes) throw new MindMapError('missing_content', '.xmind 缺少 content.json', 'content.json')
  const parsed = safeJson(contentBytes)
  const sheetsRaw = Array.isArray(parsed) ? parsed : isRecord(parsed) ? [parsed] : []
  if (!sheetsRaw.length) throw new MindMapError('invalid_content', '.xmind 没有工作表', 'content.json')
  const resources = new Map<string, Uint8Array>()
  for (const name of zip.names) {
    if (name.startsWith('resources/') && !name.endsWith('/')) resources.set(name.slice('resources/'.length), zip.files.get(name) as Uint8Array)
  }
  const warnings: string[] = []
  const sheets: MindMapSheet[] = sheetsRaw.map((sheetInput, index) => {
    const raw = record(sheetInput)
    const rootRaw = record(raw.rootTopic)
    const root = importNode(rootRaw, resources)
    const ids = collectIds(root)
    const relationships = list(raw.relationships)
      .map((item): MindMapRelationship => {
        const relation = record(item)
        return {
          id: str(relation.id) || randomUUID(),
          from: str(relation.end1Id),
          to: str(relation.end2Id),
          ...(str(relation.title) ? { label: str(relation.title) } : {}),
          ...(bagOf(relation, new Set(['id', 'end1Id', 'end2Id', 'title', 'class', 'style', 'controlPoints', 'lineEndPoints'])) ? {
            xmind: bagOf(relation, new Set(['id', 'end1Id', 'end2Id', 'title', 'class', 'style', 'controlPoints', 'lineEndPoints'])) as Record<string, unknown>,
          } : {}),
        }
      })
      .filter(relation => ids.has(relation.from) && ids.has(relation.to))
    const sheet: MindMapSheet = {
      id: str(raw.id) || randomUUID(),
      title: str(raw.title, `Sheet ${index + 1}`),
      structure: structureOfSheet(raw, rootRaw),
      theme: themeOfSheet(raw),
      root,
      ...(relationships.length ? { relationships } : {}),
      ...(bagOf(raw, KNOWN_SHEET) ? { xmind: bagOf(raw, KNOWN_SHEET) as Record<string, unknown> } : {}),
    }
    return sheet
  })
  const doc = normalizeDoc({
    version: 1,
    id: randomUUID(),
    title: title || sheets[0]?.title || '导入的思维导图',
    revision: 0,
    sheets,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  })
  if (!doc.sheets.length) throw new MindMapError('empty_xmind', '.xmind 没有可用工作表', 'content.json')
  warnings.push(...zip.names.filter(name => name === 'content.xml').map(() => '已忽略 content.xml（旧版兼容占位）'))
  return { doc, resources, warnings }
}

function safeJson(bytes: Uint8Array | undefined): unknown {
  if (!bytes) return null
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown
  } catch {
    throw new MindMapError('invalid_json', 'content.json 不是有效 JSON', 'content.json')
  }
}

interface ExportContext {
  resources: Map<string, Uint8Array>
  readAsset: (name: string) => Uint8Array | null
}

function registerResource(ctx: ExportContext, name: string, bytes: Uint8Array): string {
  ctx.resources.set(name, bytes)
  return `${XAP}${name}`
}

function imageForExport(image: MindMapNode['image'], ctx: ExportContext): Record<string, unknown> | undefined {
  if (!image) return undefined
  let src = image.src
  if (src.startsWith('awb-asset:')) {
    const name = src.slice('awb-asset:'.length)
    const bytes = ctx.readAsset(name)
    src = bytes ? registerResource(ctx, name, bytes) : image.xmindSrc ?? src
  } else if (src.startsWith('data:')) {
    const match = /^data:image\/([a-z0-9+.-]+);base64,(.+)$/iu.exec(src)
    if (match) {
      const ext = match[1] === 'jpeg' ? 'jpg' : match[1] === 'svg+xml' ? 'svg' : match[1]
      const bytes = Buffer.from(match[2] ?? '', 'base64')
      src = registerResource(ctx, `${randomUUID()}.${ext}`, bytes)
    }
  } else if (image.xmindSrc?.startsWith(XAP)) {
    src = image.xmindSrc
  }
  return {
    src,
    ...(image.width ? { width: image.width } : {}),
    ...(image.height ? { height: image.height } : {}),
    ...(image.align ? { align: image.align } : {}),
    ...(image.lockRatio !== undefined ? { lockRatio: image.lockRatio } : {}),
  }
}

function exportNode(node: MindMapNode, ctx: ExportContext, structure?: MindMapStructure): Record<string, unknown> {
  const children: Record<string, unknown> = {}
  if (node.children?.length) children.attached = node.children.map(child => exportNode(child, ctx))
  if (node.detached?.length) children.detached = node.detached.map(child => exportNode(child, ctx))
  if (node.callouts?.length) children.callout = node.callouts.map(child => exportNode(child, ctx))
  const summaryTopics = node.summaries?.map(summary => ({
    id: summary.id,
    class: 'topic',
    title: summary.text,
  })) ?? []
  if (summaryTopics.length) children.summary = summaryTopics
  const image = imageForExport(node.image, ctx)
  const xmind = node.xmind ?? {}
  return {
    ...xmind,
    id: node.id,
    ...(node.text ? { title: node.text } : {}),
    ...(node.note || node.noteHtml ? {
      notes: {
        ...(node.note ? { plain: { content: node.note } } : {}),
        ...(node.noteHtml ? { realHTML: { content: node.noteHtml } } : {}),
      },
    } : {}),
    ...(node.labels?.length ? { labels: node.labels } : {}),
    ...(node.markers?.length ? { markers: node.markers.map(markerId => ({ markerId })) } : {}),
    ...(node.href ? { href: node.href } : {}),
    ...(image ? { image } : {}),
    ...(node.position ? { position: node.position } : {}),
    ...(node.width ? { customWidth: node.width } : {}),
    ...(structure ? { structureClass: STRUCTURE_TO_XMIND[structure] } : {}),
    ...(node.summaries?.length ? {
      summaries: node.summaries.map(summary => ({
        id: summary.id,
        range: `(${summary.range[0]},${summary.range[1]})`,
        topicId: summary.id,
      })),
    } : {}),
    ...(node.boundaries?.length ? {
      boundaries: node.boundaries.map(boundary => ({
        ...(boundary.xmind ?? {}),
        id: boundary.id,
        range: boundary.range === 'master' ? 'master' : `(${boundary.range[0]},${boundary.range[1]})`,
        ...(boundary.text ? { title: boundary.text } : {}),
      })),
    } : {}),
    ...(Object.keys(children).length ? { children } : {}),
  }
}

function themeForExport(sheet: MindMapSheet): Record<string, unknown> {
  const original = record(record(sheet.xmind).theme)
  if (Object.keys(original).length) return original
  const theme = themeOf(sheet.theme)
  return {
    map: { id: randomUUID(), properties: { 'svg:fill': theme.background } },
    centralTopic: { id: randomUUID(), properties: { 'svg:fill': theme.rootFill, 'fo:color': theme.rootText, 'fo:font-size': '28pt', 'fo:font-weight': '700' } },
    mainTopic: { id: randomUUID(), properties: { 'svg:fill': 'inherited', 'fo:font-size': '18pt', 'fo:font-weight': '600' } },
    subTopic: { id: randomUUID(), properties: { 'svg:fill': 'inherited', 'fo:font-size': '14pt', 'fo:font-weight': '400' } },
    boundary: { id: randomUUID(), properties: { 'line-color': theme.line, 'line-pattern': 'dash' } },
    relationship: { id: randomUUID(), properties: { 'line-color': theme.line, 'line-pattern': 'dash' } },
  }
}

export interface XmindExportOptions {
  creatorVersion?: string
  thumbnail?: Uint8Array
  readAsset?: (name: string) => Uint8Array | null
}

/** 导出 .xmind；兼容读取 content.json 的 XMind（本设计以 27.01 为基准）。 */
export function exportXmind(doc: MindMapDoc, options: XmindExportOptions = {}): Uint8Array {
  const ctx: ExportContext = { resources: new Map(), readAsset: options.readAsset ?? (() => null) }
  const content = doc.sheets.map((sheet) => {
    const sheetBag = sheet.xmind ?? {}
    return {
      ...sheetBag,
      id: sheet.id,
      class: 'sheet',
      title: sheet.title,
      rootTopic: exportNode(sheet.root, ctx, sheet.structure),
      theme: themeForExport(sheet),
      topicOverlapping: 'overlap',
      extensions: [
        {
          provider: 'org.xmind.ui.skeleton.structure.style',
          content: {
            centralTopic: STRUCTURE_TO_XMIND[sheet.structure],
            mainTopic: STRUCTURE_TO_XMIND[sheet.structure],
          },
        },
      ],
      ...(sheet.relationships?.length ? {
        relationships: sheet.relationships.map(relation => ({
          ...(relation.xmind ?? {}),
          id: relation.id,
          end1Id: relation.from,
          end2Id: relation.to,
          ...(relation.label ? { title: relation.label } : {}),
        })),
      } : {}),
    }
  })
  const metadata = {
    dataStructureVersion: '2',
    creator: { name: 'AWBotDSH', version: options.creatorVersion ?? '0.0.0' },
    layoutEngineVersion: '4',
  }
  const entries: Record<string, unknown> = {
    'content.json': {},
    'metadata.json': {},
  }
  for (const name of ctx.resources.keys()) entries[`resources/${name}`] = {}
  if (options.thumbnail) entries['Thumbnails/thumbnail.png'] = {}
  const manifest = { 'file-entries': entries }
  const zipEntries: ZipWriteEntry[] = [
    { name: 'content.json', data: Buffer.from(JSON.stringify(content), 'utf8') },
    { name: 'metadata.json', data: Buffer.from(JSON.stringify(metadata), 'utf8') },
    { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf8') },
  ]
  for (const [name, bytes] of ctx.resources) zipEntries.push({ name: `resources/${name}`, data: bytes })
  if (options.thumbnail) zipEntries.push({ name: 'Thumbnails/thumbnail.png', data: options.thumbnail })
  return writeZip(zipEntries)
}

/** 从图片 src 里取资源名；非资源返回 null。 */
export function assetNameOf(src: string): string | null {
  if (src.startsWith('awb-asset:')) return src.slice('awb-asset:'.length)
  if (src.startsWith(XAP)) return src.slice(XAP.length)
  return null
}

/** 规范化外部传入的结构值，供服务层复用。 */
export function structureOf(value: unknown, fallback: MindMapStructure = 'logic-right'): MindMapStructure {
  return isMindMapStructure(value) ? value : fallback
}

export function themeOfValue(value: unknown): MindMapSheet['theme'] {
  return isMindMapTheme(value) ? value : 'dawn'
}
