/**
 * 产物索引与图片库：把本插件各工具域生成的文档汇总成统一的产物列表（产物工作台 / Agent 工具共用），
 * 并承载本地图片产物的存储与读写。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/artifacts
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { JsonDatabase } from '../shared/json-database.ts'
import { pluginRoot } from '../settings.ts'
import type { DailyService } from './service.ts'

export type ArtifactKind =
  | 'word' | 'excel' | 'ppt' | 'pdf' | 'mindmap' | 'flowchart' | 'prototype'
  | 'presentation' | 'table' | 'memo' | 'code' | 'image' | 'creation'

export type PreviewKind =
  | 'word' | 'excel' | 'ppt' | 'pdf' | 'mindmap' | 'flowchart' | 'prototype'
  | 'presentation' | 'table' | 'memo' | 'code' | 'image' | 'creation' | 'html' | 'markdown' | 'text'

export interface ArtifactSummary {
  /** 稳定 id：`${kind}:${rawId}`。 */
  id: string
  kind: ArtifactKind
  rawId: string | number
  title: string
  subtitle: string
  previewKind: PreviewKind
  updatedAt: string
  createdAt: string
  size?: number
  /** 预览/下载地址（相对本插件 API 前缀）。 */
  previewUrl?: string
  downloadUrl?: string
  /** 是否在插件里有可编辑的编辑器页。 */
  editable: boolean
  thumbnailUrl?: string
  /** 图片来源标记（仅图片产物，如 generate / annotate / upload）。 */
  source?: string
}

export interface ArtifactFilter {
  kind?: string
  q?: string
  limit?: number
  offset?: number
  sort?: 'recent' | 'title' | 'kind'
}

export interface ArtifactListResult {
  items: ArtifactSummary[]
  total: number
  counts: Record<string, number>
}

export interface ArtifactHistoryItem {
  id: string
  label: string
  at: string
  kind: 'revision' | 'ai-history' | 'snapshot'
  canRevert: boolean
}

export interface ImageRecord {
  id: string
  name: string
  ext: string
  bytes: number
  source?: string
  createdAt: string
  updatedAt: string
}

interface ImageDb {
  version: 1
  nextId: number
  items: ImageRecord[]
}

export const IMAGE_EXTENSIONS: readonly string[] = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg']
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
}

export function imageDir (): string {
  return join(pluginRoot(), 'images')
}

function imageIndex (): string {
  return join(imageDir(), 'index.json')
}

/** 从任意值取可读文本：只接受字符串、数字与布尔，避免对象被拼成 [object Object]。 */
function strOf (value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return fallback
}

function imageExtOf (name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

function safeImageName (value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  return raw.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 160)
}

/** 从任意值取有限数字，否则返回 fallback。 */
function numOf (value: unknown, fallback = 0): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** 本地图片产物库：索引 images/index.json，正文 images/files/<id>.<ext>。 */
export class ImageStore {
  private readonly db: JsonDatabase<ImageDb>
  /** 正文图片目录：固定在索引文件同级的 files/ 下，索引与正文永远落在同一个数据根。 */
  private readonly filesDir: string

  constructor (file: string = imageIndex()) {
    this.filesDir = join(dirname(file), 'files')
    this.db = new JsonDatabase<ImageDb>({
      file, label: '图片产物库',
      empty: (): ImageDb => ({ version: 1, nextId: 1, items: [] }),
      normalize: (raw: unknown): ImageDb => {
        const input = raw && typeof raw === 'object' ? raw as Partial<ImageDb> : {}
        const items: ImageRecord[] = Array.isArray(input.items) ? input.items.filter((item): item is ImageRecord => Boolean(item) && typeof item === 'object') : []
        const maxId = items.reduce((max, item) => {
          // id 形如 img-<base36>-<hex>：按 36 进制解析序号。
          const seq = /^img-([0-9a-z]+)/.exec(item.id)?.[1]
          const parsed = seq ? Number.parseInt(seq, 36) : 0
          return Math.max(max, Number.isFinite(parsed) ? parsed : 0)
        }, 0)
        return { version: 1, nextId: Math.max(Number(input.nextId) || 1, maxId + 1), items }
      },
    })
  }

  async init (): Promise<void> {
    await mkdir(this.filesDir, { recursive: true })
    await this.db.init()
  }

  private fileOf (id: string, ext: string): string {
    return join(this.filesDir, `${id}.${ext}`)
  }

  list (): ImageRecord[] {
    return [...this.db.get().items].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))
  }

  get (id: string): ImageRecord | undefined {
    return this.db.get().items.find(item => item.id === id)
  }

  pathOf (id: string): string {
    const item = this.get(id)
    if (!item) throw new Error(`图片不存在：${id}`)
    return this.fileOf(item.id, item.ext)
  }

  async bytes (id: string): Promise<{ record: ImageRecord; bytes: Uint8Array }> {
    const item = this.get(id)
    if (!item) throw new Error(`图片不存在：${id}`)
    return { record: item, bytes: new Uint8Array(await readFile(this.fileOf(item.id, item.ext))) }
  }

  async save (input: { name?: unknown; base64?: unknown; bytes?: Uint8Array; source?: unknown }): Promise<ImageRecord> {
    const name = safeImageName(input.name) || 'image.png'
    const ext = imageExtOf(name)
    if (!IMAGE_EXTENSIONS.includes(ext)) throw new Error(`不支持的图片格式：${ext ? '.' + ext : '无扩展名'}（支持 ${IMAGE_EXTENSIONS.join(' / ')}）`)
    let bytes: Uint8Array
    if (input.bytes !== undefined) bytes = input.bytes
    else {
      const base64 = typeof input.base64 === 'string' ? input.base64.replace(/^data:[^,]*,/, '') : ''
      if (!base64) throw new Error('缺少图片内容')
      bytes = new Uint8Array(Buffer.from(base64, 'base64'))
    }
    if (!bytes.length) throw new Error('图片内容为空')
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`图片超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB 上限`)
    const now = new Date().toISOString()
    // 先生成 id 并把文件写盘，写入成功后才登记索引；写盘失败不会留下悬空记录。
    const seq = this.db.get().nextId
    const id = `img-${seq.toString(36)}-${randomBytes(3).toString('hex')}`
    await mkdir(this.filesDir, { recursive: true })
    const file = this.fileOf(id, ext)
    await writeFile(file, bytes)
    try {
      const record = await this.db.mutate((db) => {
        db.nextId = Math.max(db.nextId, seq) + 1
        const item: ImageRecord = {
          id, name, ext, bytes: bytes.length,
          ...(typeof input.source === 'string' && input.source ? { source: input.source } : {}),
          createdAt: now, updatedAt: now,
        }
        db.items.push(item)
        return item
      })
      return record
    } catch (error) {
      await rm(file, { force: true })
      throw error
    }
  }

  async rename (id: string, name: unknown): Promise<ImageRecord> {
    const next = safeImageName(name)
    const ext = imageExtOf(next)
    if (!next || !IMAGE_EXTENSIONS.includes(ext)) throw new Error(`不支持的图片格式：${ext ? '.' + ext : '无扩展名'}`)
    const current = this.get(id)
    if (!current) throw new Error(`图片不存在：${id}`)
    // 扩展名变化时先写好新文件再更新索引；索引写入失败时清掉新文件，旧文件保持可用。
    const extChanged = ext !== current.ext
    if (extChanged) await writeFile(this.fileOf(id, ext), await readFile(this.fileOf(id, current.ext)))
    let updated: ImageRecord
    try {
      updated = await this.db.mutate((db) => {
        const item = db.items.find(entry => entry.id === id)
        if (!item) throw new Error(`图片不存在：${id}`)
        item.name = next
        item.ext = ext
        item.updatedAt = new Date().toISOString()
        return { ...item }
      })
    } catch (error) {
      if (extChanged) await rm(this.fileOf(id, ext), { force: true })
      throw error
    }
    if (extChanged) await rm(this.fileOf(id, current.ext), { force: true })
    return updated
  }

  async remove (id: string): Promise<void> {
    const item = this.get(id)
    await this.db.mutate((db) => {
      const index = db.items.findIndex(entry => entry.id === id)
      if (index < 0) throw new Error(`图片不存在：${id}`)
      db.items.splice(index, 1)
    })
    if (item) await rm(this.fileOf(item.id, item.ext), { force: true })
  }
}

let sharedImages: Promise<ImageStore> | null = null

/** 进程内共享的图片库：首次使用时初始化，并发调用复用同一个初始化 Promise。 */
export async function imageStore (): Promise<ImageStore> {
  if (sharedImages) return sharedImages
  const pending = (async () => {
    const store = new ImageStore()
    await store.init()
    return store
  })()
  sharedImages = pending
  try {
    return await pending
  } catch (error) {
    // 初始化失败时清掉缓存，下一次调用可以重试。
    sharedImages = null
    throw error
  }
}

export function imageMime (ext: string): string {
  return MIME_BY_EXT[ext.toLowerCase()] ?? 'application/octet-stream'
}

export function imageRecordSummary (item: ImageRecord): ArtifactSummary {
  return {
    id: `image:${item.id}`,
    kind: 'image',
    rawId: item.id,
    title: item.name,
    subtitle: `${(item.bytes / 1024).toFixed(1)} KB`,
    previewKind: 'image',
    updatedAt: item.updatedAt,
    createdAt: item.createdAt,
    size: item.bytes,
    previewUrl: `/api/intelligent-work/daily/download?what=image&id=${encodeURIComponent(item.id)}`,
    downloadUrl: `/api/intelligent-work/daily/download?what=image&id=${encodeURIComponent(item.id)}`,
    editable: false,
    ...(item.source ? { source: item.source } : {}),
  }
}

/** 按扩展名/内容类型推断预览方式（对齐宿主文档预览器的类型集合）。 */
export function classifyPreview (kind: ArtifactKind): PreviewKind {
  return kind
}

const KIND_LABELS: Record<ArtifactKind, string> = {
  word: 'Word', excel: 'Excel', ppt: 'PPT', pdf: 'PDF', mindmap: '思维导图', flowchart: '流程图',
  prototype: '原型', presentation: '演示画布', table: '多维表格', memo: '备忘录', code: '代码', image: '图片',
  creation: '创作项目',
}

export function artifactKindLabel (kind: ArtifactKind): string {
  return KIND_LABELS[kind]
}

type RawItem = { id: string | number; [key: string]: unknown }

function titleOf (value: unknown, fallback: string): string {
  const text = strOf(value).trim()
  return text || fallback
}

function fromWord (item: RawItem): ArtifactSummary {
  const id = Number(item.id)
  return {
    id: `word:${id}`, kind: 'word', rawId: id, title: titleOf(item.title, '未命名文档'),
    subtitle: `AI Word · ${numOf(item.blockCount)} 块 · ${numOf(item.charCount)} 字`,
    previewKind: 'word', createdAt: strOf(item.createdAt), updatedAt: strOf(item.updatedAt),
    downloadUrl: `/api/intelligent-work/daily/download?what=word&id=${id}`, editable: true,
  }
}

function fromExcel (item: RawItem): ArtifactSummary {
  const id = Number(item.id)
  return {
    id: `excel:${id}`, kind: 'excel', rawId: id, title: titleOf(item.title, '未命名表格'),
    subtitle: `AI Excel · ${numOf(item.sheetCount)} 表 · ${numOf(item.rowCount)} 行`,
    previewKind: 'excel', createdAt: strOf(item.createdAt), updatedAt: strOf(item.updatedAt),
    downloadUrl: `/api/intelligent-work/daily/download?what=excel&id=${id}`, editable: true,
  }
}

function fromPpt (item: RawItem): ArtifactSummary {
  const id = Number(item.id)
  const styleName = strOf(item.styleName)
  return {
    id: `ppt:${id}`, kind: 'ppt', rawId: id, title: titleOf(item.title, '未命名演示'),
    subtitle: `AI PPT · ${numOf(item.slideCount)} 页${styleName ? ' · ' + styleName : ''}`,
    previewKind: 'ppt', createdAt: strOf(item.createdAt), updatedAt: strOf(item.updatedAt),
    downloadUrl: `/api/intelligent-work/daily/download?what=ppt&id=${id}`, editable: true,
  }
}

function fromPdf (item: RawItem): ArtifactSummary {
  const id = Number(item.id)
  return {
    id: `pdf:${id}`, kind: 'pdf', rawId: id, title: titleOf(item.name, '未命名.pdf'),
    subtitle: `PDF · ${numOf(item.pages)} 页${item.encrypted ? ' · 已加密' : ''}`,
    previewKind: 'pdf', createdAt: strOf(item.createdAt), updatedAt: strOf(item.updatedAt),
    size: numOf(item.bytes),
    previewUrl: `/api/intelligent-work/daily/download?what=pdf&id=${id}&disposition=inline`,
    downloadUrl: `/api/intelligent-work/daily/download?what=pdf&id=${id}`, editable: true,
  }
}

function fromMindmap (item: RawItem): ArtifactSummary {
  const id = String(item.id)
  return {
    id: `mindmap:${id}`, kind: 'mindmap', rawId: id, title: titleOf(item.title, '未命名思维导图'),
    subtitle: `思维导图 · ${numOf(item.nodeCount)} 节点`,
    previewKind: 'mindmap', createdAt: strOf(item.createdAt) || strOf(item.updatedAt), updatedAt: strOf(item.updatedAt),
    ...(item.hasThumbnail ? { thumbnailUrl: `/api/intelligent-work/daily/mindmap/asset?id=${encodeURIComponent(id)}&name=thumbnail.svg` } : {}),
    editable: true,
  }
}

function fromFlowchart (item: RawItem): ArtifactSummary {
  const id = String(item.id)
  return {
    id: `flowchart:${id}`, kind: 'flowchart', rawId: id, title: titleOf(item.title, '未命名流程图'),
    subtitle: `流程图 · ${numOf(item.nodeCount)} 节点 · ${numOf(item.edgeCount)} 连线`,
    previewKind: 'flowchart', createdAt: strOf(item.createdAt) || strOf(item.updatedAt), updatedAt: strOf(item.updatedAt),
    ...(item.hasThumbnail ? { thumbnailUrl: `/api/intelligent-work/daily/flowchart/asset?id=${encodeURIComponent(id)}&name=thumbnail.svg` } : {}),
    editable: true,
  }
}

function fromPrototype (item: RawItem): ArtifactSummary {
  const id = String(item.id)
  return {
    id: `prototype:${id}`, kind: 'prototype', rawId: id, title: titleOf(item.title, '未命名原型'),
    subtitle: `原型 · ${numOf(item.pageCount)} 页 · ${numOf(item.nodeCount)} 元素`,
    previewKind: 'prototype', createdAt: strOf(item.createdAt) || strOf(item.updatedAt), updatedAt: strOf(item.updatedAt),
    previewUrl: `/api/intelligent-work/daily/prototype/preview?id=${encodeURIComponent(id)}`,
    editable: true,
  }
}

function fromPresentation (item: RawItem): ArtifactSummary {
  const id = Number(item.id)
  return {
    id: `presentation:${id}`, kind: 'presentation', rawId: id, title: titleOf(item.title, '未命名演示画布'),
    subtitle: `演示画布 · ${numOf(item.frameCount)} 帧`,
    previewKind: 'presentation', createdAt: strOf(item.createdAt), updatedAt: strOf(item.updatedAt), editable: true,
  }
}

function fromTable (item: RawItem): ArtifactSummary {
  const id = Number(item.id)
  return {
    id: `table:${id}`, kind: 'table', rawId: id, title: titleOf(item.name, '未命名多维表格'),
    subtitle: `多维表格 · ${numOf(item.rowCount)} 行`,
    previewKind: 'table', createdAt: strOf(item.createdAt), updatedAt: strOf(item.updatedAt),
    downloadUrl: `/api/intelligent-work/daily/download?what=table&id=${id}`, editable: true,
  }
}

function fromMemo (item: RawItem): ArtifactSummary {
  const id = Number(item.id)
  const content = strOf(item.content).replace(/\s+/g, ' ').trim()
  return {
    id: `memo:${id}`, kind: 'memo', rawId: id, title: titleOf(item.name, '未命名备忘录'),
    subtitle: `备忘录 · ${content.slice(0, 80)}${content.length > 80 ? '…' : ''}`,
    previewKind: 'memo', createdAt: strOf(item.createdAt), updatedAt: strOf(item.updatedAt), editable: true,
  }
}

/** 创作项目没有文件预览，通过创作页打开；editable 表示可改名/删除。 */
function fromCreation (project: RawItem): ArtifactSummary {
  const id = String(project.id)
  return {
    id: `creation:${id}`, kind: 'creation', rawId: id, title: titleOf(project.title, '未命名项目'),
    subtitle: `创作项目 · ${numOf(project.chapters)} 章 · ${numOf(project.episodes)} 集 · ${numOf(project.sourceChars)} 字`,
    previewKind: 'creation', createdAt: strOf(project.createdAt), updatedAt: strOf(project.updatedAt),
    editable: true,
  }
}

/** 创作项目域的最小读取接口：旧服务或测试 fake 可能没有该域，需要容错。 */
interface CreationLister {
  listProjects?: () => Promise<{ projects?: Array<Record<string, unknown>> }>
}

function collectSafe<T> (read: () => T[], fallback: T[] = []): T[] {
  try {
    const value = read()
    return Array.isArray(value) ? value : fallback
  } catch {
    return fallback
  }
}

/** 聚合所有文档域为统一产物列表；单个域读失败不影响其它域。 */
export async function listAllArtifacts (service: DailyService): Promise<ArtifactSummary[]> {
  const items: ArtifactSummary[] = []
  for (const item of collectSafe(() => service.word.list() as unknown as RawItem[])) items.push(fromWord(item))
  for (const item of collectSafe(() => service.ppt.list() as unknown as RawItem[])) items.push(fromPpt(item))
  for (const item of collectSafe(() => service.excel.list() as unknown as RawItem[])) items.push(fromExcel(item))
  for (const item of collectSafe(() => service.pdf.list() as unknown as RawItem[])) items.push(fromPdf(item))
  for (const item of collectSafe(() => service.mindmap.list() as unknown as RawItem[])) items.push(fromMindmap(item))
  for (const item of collectSafe(() => service.flowchart.list() as unknown as RawItem[])) items.push(fromFlowchart(item))
  for (const item of collectSafe(() => service.prototype.list() as unknown as RawItem[])) items.push(fromPrototype(item))
  for (const item of collectSafe(() => service.presentation.list() as unknown as RawItem[])) items.push(fromPresentation(item))
  for (const item of collectSafe(() => service.local.list() as unknown as RawItem[])) items.push(fromTable(item))
  for (const item of collectSafe(() => service.memos.list().memos as unknown as RawItem[])) items.push(fromMemo(item))
  try {
    const store = await imageStore()
    for (const item of store.list()) items.push(imageRecordSummary(item))
  } catch { /* 图片库尚未初始化或读取失败时不影响其它产物。 */ }
  try {
    const creation = (service as unknown as { creation?: CreationLister }).creation
    if (creation && typeof creation.listProjects === 'function') {
      const result = await creation.listProjects()
      for (const item of result.projects ?? []) items.push(fromCreation(item as RawItem))
    }
  } catch { /* 创作项目读取失败不影响其它产物。 */ }
  return items
}

export async function listArtifacts (service: DailyService, filter: ArtifactFilter = {}): Promise<ArtifactListResult> {
  const all = await listAllArtifacts(service)
  const counts: Record<string, number> = {}
  for (const item of all) counts[item.kind] = (counts[item.kind] ?? 0) + 1
  const kind = typeof filter.kind === 'string' && filter.kind !== '' && filter.kind !== 'all' ? filter.kind : ''
  const q = typeof filter.q === 'string' ? filter.q.trim().toLowerCase() : ''
  let items = all.filter(item =>
    (!kind || item.kind === kind)
    && (!q || item.title.toLowerCase().includes(q) || item.subtitle.toLowerCase().includes(q) || item.id.toLowerCase().includes(q)))
  const sort = filter.sort ?? 'recent'
  items = [...items].sort((a, b) => {
    if (sort === 'title') return a.title.localeCompare(b.title, 'zh-CN')
    if (sort === 'kind') return a.kind.localeCompare(b.kind) || (b.updatedAt || '').localeCompare(a.updatedAt || '')
    return (b.updatedAt || '').localeCompare(a.updatedAt || '') || a.title.localeCompare(b.title, 'zh-CN')
  })
  const total = items.length
  const offset = Math.max(0, Math.floor(Number(filter.offset) || 0))
  const limit = Math.min(500, Math.max(1, Math.floor(Number(filter.limit) || 100)))
  return { items: items.slice(offset, offset + limit), total, counts }
}

/** 解析 `kind:id` 或显式 kind + rawId 为一段产物摘要。 */
export async function getArtifact (service: DailyService, kindInput: unknown, rawIdInput?: unknown): Promise<ArtifactSummary | null> {
  let kind = typeof kindInput === 'string' ? kindInput.trim() : ''
  let rawId = rawIdText(rawIdInput)
  if (!kind && rawId.includes(':')) {
    const cut = rawId.indexOf(':')
    kind = rawId.slice(0, cut)
    rawId = rawId.slice(cut + 1)
  } else if (kind.includes(':') && !rawId) {
    const cut = kind.indexOf(':')
    rawId = kind.slice(cut + 1)
    kind = kind.slice(0, cut)
  }
  if (!kind || !rawId) return null
  const all = await listAllArtifacts(service)
  return all.find(item => item.kind === kind && String(item.rawId) === rawId) ?? null
}

/** 从入参中取 rawId 文本：只接受字符串与数字，其它值返回空串。 */
function rawIdText (value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/**
 * 某产物的历史版本：Word 修订 + 各编辑器 AI 历史 + 快照（PDF / 思维导图 / 流程图 / 原型）。
 * @param service - 日常工作域服务。
 * @param kindInput - 产物类型。
 * @param rawIdInput - 产物在该类型下的 id。
 * @returns 历史条目列表（最新在前）。
 */
export async function historyOf (service: DailyService, kindInput: unknown, rawIdInput: unknown): Promise<ArtifactHistoryItem[]> {
  const kind = strOf(kindInput).trim()
  const rawId = rawIdText(rawIdInput)
  if (!kind || !rawId) return []
  const items: ArtifactHistoryItem[] = []
  if (kind === 'word') {
    const id = Number(rawId)
    const wordRevisions = collectSafe(() => service.word.revisions(id) as unknown as RawItem[])
    wordRevisions.forEach((entry, index) => {
      items.push({
        id: `ai:${String(index)}`,
        label: strOf(entry.label) || strOf(entry.instruction) || 'AI 修改',
        at: strOf(entry.at),
        kind: 'ai-history',
        // AI 历史只能撤销撤销栈顶的那一条；栈顶不是 AI 修改时也不能回退。
        canRevert: entry.canRevert === true,
      })
    })
    for (const revision of collectSafe(() => service.word.trackedRevisions(id) as unknown as RawItem[])) {
      items.push({
        id: `revision:${strOf(revision.id)}`,
        label: strOf(revision.summary) || strOf(revision.kind) || '修订',
        at: strOf(revision.createdAt),
        kind: 'revision',
        canRevert: revision.status === 'pending',
      })
    }
  } else if (kind === 'pdf' || kind === 'mindmap' || kind === 'flowchart' || kind === 'prototype') {
    const snapshots: Array<{ id: string; label: string; at: string; bytes: number }> = kind === 'pdf'
      ? await service.pdf.snapshots(Number(rawId))
      : kind === 'mindmap'
        ? await service.mindmap.snapshots(rawId)
        : kind === 'flowchart'
          ? await service.flowchart.snapshots(rawId)
          : await service.prototype.snapshots(rawId)
    for (const entry of snapshots) {
      items.push({ id: entry.id, label: entry.label, at: entry.at, kind: 'snapshot', canRevert: true })
    }
  } else if (kind === 'ppt') {
    const id = Number(rawId)
    collectSafe(() => service.ppt.revisions(id) as unknown as RawItem[]).forEach((entry, index) => {
      items.push({
        id: `ai:${strOf(entry.index, String(index))}`,
        label: strOf(entry.label) || 'AI 修改',
        at: '',
        kind: 'ai-history',
        canRevert: entry.canRevert === true,
      })
    })
  } else if (kind === 'excel') {
    const id = Number(rawId)
    collectSafe(() => service.excel.revisions(id) as unknown as RawItem[]).forEach((entry, index) => {
      items.push({
        id: `ai:${strOf(entry.at, String(index))}`,
        label: strOf(entry.label) || 'AI 修改',
        at: strOf(entry.at),
        kind: 'ai-history',
        canRevert: entry.canRevert === true,
      })
    })
  }
  return items
}

/**
 * 校验要回退的 AI 历史版本：
 * - 未指定版本时允许撤销最近一步；
 * - 指定 `ai:*` 时必须是当前最新的一条 AI 历史；
 * - 指定其它未知版本时抛错，避免静默撤销无关的最近修改。
 */
async function ensureLatestAiHistory (service: DailyService, kind: string, rawId: string, version: string): Promise<void> {
  if (!version) return
  if (!version.startsWith('ai:')) throw new Error(`不支持的版本：${version}`)
  const history = await historyOf(service, kind, rawId)
  const newest = history.find(entry => entry.kind === 'ai-history')
  if (!newest || newest.id !== version) throw new Error('AI 历史只能回退最新一条记录')
  if (!newest.canRevert) throw new Error('最近一步不是 AI 修改，无法按 AI 历史回退')
}

/**
 * 回退历史：AI 历史走各编辑器的 undo；Word 修订走 rejectRevision（丢弃修订、恢复到修订前的块内容）；
 * 快照类（PDF / 思维导图 / 流程图 / 原型）走 restoreSnapshot。
 */
export async function revertArtifact (
  service: DailyService, kindInput: unknown, rawIdInput: unknown, versionId?: unknown,
): Promise<{ ok: true }> {
  const kind = strOf(kindInput).trim()
  const rawId = rawIdText(rawIdInput)
  const version = strOf(versionId)
  if (!kind || !rawId) throw new Error('缺少产物类型或 id')
  if (kind === 'word') {
    if (version.startsWith('revision:')) {
      const revisionId = version.slice('revision:'.length)
      const revisions = collectSafe(() => service.word.trackedRevisions(Number(rawId)) as unknown as RawItem[])
      const target = revisions.find(item => strOf(item.id) === revisionId)
      if (!target) throw new Error(`修订不存在：${revisionId}`)
      if (strOf(target.status) !== 'pending') throw new Error(`修订 ${revisionId} 已处理，不能再回退`)
      // 「回退到修订前」＝拒绝该修订（acceptRevision 会保留修改后的内容，语义相反）。
      await service.word.rejectRevision(Number(rawId), revisionId)
      return { ok: true }
    }
    await ensureLatestAiHistory(service, kind, rawId, version)
    await service.word.undoAi(Number(rawId))
    return { ok: true }
  }
  if (kind === 'ppt') {
    await ensureLatestAiHistory(service, kind, rawId, version)
    await service.ppt.undoAi(Number(rawId))
    return { ok: true }
  }
  if (kind === 'excel') {
    await ensureLatestAiHistory(service, kind, rawId, version)
    await service.excel.undoAi(Number(rawId))
    return { ok: true }
  }
  if (kind === 'pdf' || kind === 'mindmap' || kind === 'flowchart' || kind === 'prototype') {
    if (version) {
      if (kind === 'pdf') await service.pdf.restoreSnapshot(Number(rawId), version)
      else if (kind === 'mindmap') await service.mindmap.restoreSnapshot(rawId, version)
      else if (kind === 'flowchart') await service.flowchart.restoreSnapshot(rawId, version)
      else await service.prototype.restoreSnapshot(rawId, version)
      return { ok: true }
    }
    throw new Error(`该产物类型需要指定快照版本：${kind}`)
  }
  throw new Error(`该产物类型暂不支持回退历史：${kind}`)
}

export async function removeArtifact (service: DailyService, kindInput: unknown, rawIdInput: unknown): Promise<{ removed: true }> {
  const kind = strOf(kindInput).trim()
  const rawId = rawIdText(rawIdInput)
  if (!kind || !rawId) throw new Error('缺少产物类型或 id')
  switch (kind) {
    case 'word': await service.word.remove(Number(rawId)); break
    case 'ppt': await service.ppt.remove(Number(rawId)); break
    case 'excel': await service.excel.remove(Number(rawId)); break
    case 'pdf': await service.pdf.remove(Number(rawId)); break
    case 'mindmap': await service.mindmap.remove(rawId); break
    case 'flowchart': await service.flowchart.remove(rawId); break
    case 'prototype': await service.prototype.remove(rawId); break
    case 'presentation': await service.presentation.remove(Number(rawId)); break
    case 'table': await service.local.remove(Number(rawId)); break
    case 'memo': await service.memos.remove(Number(rawId)); break
    case 'image': await (await imageStore()).remove(rawId); break
    case 'creation': await service.creation.removeProject(rawId); break
    default: throw new Error(`不支持的产物类型：${kind}`)
  }
  return { removed: true }
}

export async function renameArtifact (
  service: DailyService, kindInput: unknown, rawIdInput: unknown, titleInput: unknown,
): Promise<ArtifactSummary> {
  const kind = strOf(kindInput).trim()
  const rawId = rawIdText(rawIdInput)
  const title = strOf(titleInput).trim()
  if (!kind || !rawId) throw new Error('缺少产物类型或 id')
  if (!title) throw new Error('名称不能为空')
  switch (kind) {
    case 'word': await service.word.update(Number(rawId), { title }); break
    case 'ppt': await service.ppt.update(Number(rawId), { title }); break
    case 'excel': await service.excel.rename(Number(rawId), title); break
    case 'pdf': await service.pdf.rename(Number(rawId), title); break
    case 'mindmap': await service.mindmap.update(rawId, { title }); break
    case 'flowchart': await service.flowchart.update(rawId, { title }); break
    case 'prototype': await service.prototype.update(rawId, { title }); break
    case 'presentation': await service.presentation.update(Number(rawId), { title }); break
    case 'table': await service.local.update(Number(rawId), { name: title }); break
    case 'image': await (await imageStore()).rename(rawId, title); break
    case 'creation': await service.creation.renameProject(rawId, title); break
    case 'memo': throw new Error('备忘录没有名称，不支持重命名')
    default: throw new Error(`不支持的产物类型：${kind}`)
  }
  const updated = await getArtifact(service, kind, rawId)
  if (!updated) throw new Error('产物不存在')
  return updated
}

/** 内容指纹：图片产物与 OCR 结果缓存等场景的稳定摘要。 */
export function digestOf (bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}
