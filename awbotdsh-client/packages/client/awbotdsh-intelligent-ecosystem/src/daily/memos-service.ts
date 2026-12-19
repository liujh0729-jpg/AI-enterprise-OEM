/**
 * 随手记（参考 Memos 核心体验）：本地 JSON 存储 memo、标签、置顶/归档、附件与表情回应。
 * 所有数据留在本机插件目录；附件字节落在 memo-files/，数据库中只存元数据与安全文件名。
 */
import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { pluginRoot } from '../settings.ts'
import { JsonDatabase } from '../shared/json-database.ts'

export type MemoVisibility = 'PRIVATE' | 'PROTECTED' | 'PUBLIC'
export type MemoFileKind = 'image' | 'file'

export interface MemoFileRecord {
  id: number
  name: string
  mime: string
  size: number
  kind: MemoFileKind
  storage: string
  createdAt: string
}

export interface MemoAttachment {
  id: number
  name: string
  mime: string
  size: number
  kind: MemoFileKind
  url: string
}

export interface MemoReaction {
  emoji: string
  count: number
  reacted: boolean
}

export interface MemoView {
  id: number
  name: string
  content: string
  createdAt: string
  updatedAt: string
  pinned: boolean
  archived: boolean
  visibility: MemoVisibility
  attachments: MemoAttachment[]
  reactions: MemoReaction[]
  tags: string[]
}

interface StoredMemo {
  id: number
  content: string
  createdAt: string
  updatedAt: string
  pinned: boolean
  archived: boolean
  visibility: MemoVisibility
  attachmentIds: number[]
  reactions: MemoReaction[]
}

interface MemoDb {
  version: 1
  nextMemoId: number
  nextFileId: number
  memos: StoredMemo[]
  files: MemoFileRecord[]
}

export interface MemoListState {
  memos: MemoView[]
  tags: Array<{ tag: string; count: number }>
  total: number
  archived: number
}

const MAX_CONTENT_LENGTH = 100_000
const MAX_ATTACHMENTS_PER_MEMO = 20
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const MAX_ATTACHMENT_NAME = 180
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif'])
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

function emptyDb(): MemoDb {
  return { version: 1, nextMemoId: 1, nextFileId: 1, memos: [], files: [] }
}

function visibilityOf(value: unknown): MemoVisibility {
  return value === 'PROTECTED' || value === 'PUBLIC' ? value : 'PRIVATE'
}

function parseIso(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined
}

function cleanContent(value: unknown): string {
  if (typeof value !== 'string') return ''
  if (value.length > MAX_CONTENT_LENGTH) throw new Error(`随手记内容过长（最多 ${MAX_CONTENT_LENGTH} 字符）`)
  return value.replace(/\r\n?/g, '\n')
}

function cleanFileName(value: unknown): string {
  const raw = typeof value === 'string' ? basename(value.trim()) : ''
  const name = raw.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').trim().slice(0, MAX_ATTACHMENT_NAME)
  return name || 'attachment'
}

function safeExt(name: string, mime: string): string {
  const fromName = extname(name).toLowerCase().replace(/^\./, '')
  if (/^[a-z0-9]{1,10}$/.test(fromName)) return `.${fromName}`
  for (const [ext, type] of Object.entries(MIME_BY_EXT)) {
    if (type === mime) return `.${ext}`
  }
  return '.bin'
}

function kindOf(mime: string, ext: string): MemoFileKind {
  if (IMAGE_MIMES.has(mime)) return 'image'
  const fromExt = MIME_BY_EXT[ext.replace(/^\./, '')]
  return fromExt !== undefined && IMAGE_MIMES.has(fromExt) ? 'image' : 'file'
}

function normalizeReaction(value: unknown): MemoReaction[] {
  if (!Array.isArray(value)) return []
  const out: MemoReaction[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const emoji = typeof record.emoji === 'string' ? record.emoji.trim().slice(0, 16) : ''
    const count = Math.max(0, Math.floor(Number(record.count) || 0))
    if (!emoji || count <= 0) continue
    out.push({ emoji, count, reacted: record.reacted === true })
  }
  return out
}

function normalize(raw: unknown): MemoDb {
  const base = emptyDb()
  if (!raw || typeof raw !== 'object') return base
  const input = raw as Partial<MemoDb>
  const files = Array.isArray(input.files)
    ? input.files.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const record = item as Partial<MemoFileRecord>
      const id = Math.floor(Number(record.id) || 0)
      const storage = typeof record.storage === 'string' && /^[A-Za-z0-9._-]+$/.test(record.storage) ? record.storage : ''
      if (id <= 0 || !storage) return []
      const name = cleanFileName(record.name)
      const mime = typeof record.mime === 'string' && record.mime ? record.mime : 'application/octet-stream'
      const size = Math.max(0, Math.floor(Number(record.size) || 0))
      return [{
        id, name, mime, size,
        kind: record.kind === 'image' ? 'image' as const : 'file' as const,
        storage,
        createdAt: parseIso(record.createdAt) ?? new Date().toISOString(),
      }]
    })
    : []
  const fileIds = new Set(files.map(file => file.id))
  const memos = Array.isArray(input.memos)
    ? input.memos.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const record = item as Partial<StoredMemo>
      const id = Math.floor(Number(record.id) || 0)
      if (id <= 0) return []
      const createdAt = parseIso(record.createdAt) ?? new Date().toISOString()
      const updatedAt = parseIso(record.updatedAt) ?? createdAt
      const content = typeof record.content === 'string' ? record.content : ''
      const attachmentIds = Array.isArray(record.attachmentIds)
        ? [...new Set(record.attachmentIds.map(Number).filter(value => Number.isInteger(value) && fileIds.has(value)))]
          .slice(0, MAX_ATTACHMENTS_PER_MEMO)
        : []
      return [{
        id,
        content,
        createdAt,
        updatedAt,
        pinned: record.pinned === true,
        archived: record.archived === true,
        visibility: visibilityOf(record.visibility),
        attachmentIds,
        reactions: normalizeReaction(record.reactions),
      }]
    })
    : []
  return {
    version: 1,
    nextMemoId: Math.max(Math.floor(Number(input.nextMemoId) || 1), ...memos.map(memo => memo.id + 1)),
    nextFileId: Math.max(Math.floor(Number(input.nextFileId) || 1), ...files.map(file => file.id + 1)),
    memos,
    files,
  }
}

/** 提取正文里的 #标签（支持中文、数字与 / 分层）。 */
export function memoTags(content: string): string[] {
  const found = new Set<string>()
  const pattern = /(?:^|[\s(（\[【,，;；:：])#([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu
  for (const match of content.matchAll(pattern)) {
    const tag = (match[1] ?? '').replace(/[/-]+$/g, '')
    if (tag) found.add(tag)
  }
  return [...found]
}

export function memosFile(): string {
  return join(pluginRoot(), 'memos.json')
}

export function memoFilesDir(): string {
  return join(pluginRoot(), 'memo-files')
}

export class MemoService {
  private readonly db: JsonDatabase<MemoDb>
  private readonly filesDir: string

  constructor(file: string = memosFile(), filesDir: string = memoFilesDir()) {
    this.filesDir = filesDir
    this.db = new JsonDatabase<MemoDb>({
      file,
      label: '随手记存储',
      empty: emptyDb,
      normalize,
    })
  }

  init(): Promise<void> {
    return this.db.init()
  }

  list(): MemoListState {
    const db = this.db.get()
    const files = new Map(db.files.map(file => [file.id, file]))
    const memos = db.memos
      .map(memo => this.viewOf(memo, files))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id - left.id)
    const tagCounts = new Map<string, number>()
    for (const memo of memos) {
      if (memo.archived) continue
      for (const tag of memo.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
    }
    const tags = [...tagCounts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((left, right) => right.count - left.count || left.tag.localeCompare(right.tag))
    return {
      memos,
      tags,
      total: memos.length,
      archived: memos.filter(memo => memo.archived).length,
    }
  }

  get(id: number): MemoView {
    const db = this.db.get()
    const memo = db.memos.find(item => item.id === id)
    if (!memo) throw new Error(`随手记 #${id} 不存在`)
    return this.viewOf(memo, new Map(db.files.map(file => [file.id, file])))
  }

  async create(input: Record<string, unknown>): Promise<MemoView> {
    const content = cleanContent(input.content)
    const attachmentIds = this.attachmentIdsOf(input.attachmentIds)
    if (!content.trim() && attachmentIds.length === 0) throw new Error('写点内容或添加附件后再保存')
    const visibility = visibilityOf(input.visibility)
    const createdAt = parseIso(input.createdAt) ?? new Date().toISOString()
    return await this.db.mutate((db) => {
      const now = new Date().toISOString()
      const memo: StoredMemo = {
        id: db.nextMemoId++,
        content,
        createdAt,
        updatedAt: now,
        pinned: input.pinned === true,
        archived: false,
        visibility,
        attachmentIds,
        reactions: [],
      }
      db.memos.push(memo)
      return this.viewOf(memo, new Map(db.files.map(file => [file.id, file])))
    })
  }

  async update(id: number, input: Record<string, unknown>): Promise<MemoView> {
    const result = await this.db.mutate((db) => {
      const memo = db.memos.find(item => item.id === id)
      if (!memo) throw new Error(`随手记 #${id} 不存在`)
      const removedFiles: MemoFileRecord[] = []
      if (input.content !== undefined) memo.content = cleanContent(input.content)
      if (input.attachmentIds !== undefined) {
        const nextIds = this.attachmentIdsOf(input.attachmentIds, db.files)
        const nextSet = new Set(nextIds)
        for (const fileId of memo.attachmentIds) {
          if (nextSet.has(fileId)) continue
          const file = db.files.find(item => item.id === fileId)
          if (file) removedFiles.push(file)
        }
        memo.attachmentIds = nextIds
      }
      if (!memo.content.trim() && memo.attachmentIds.length === 0) throw new Error('写点内容或添加附件后再保存')
      if (typeof input.pinned === 'boolean') memo.pinned = input.pinned
      if (typeof input.archived === 'boolean') memo.archived = input.archived
      if (input.visibility !== undefined) memo.visibility = visibilityOf(input.visibility)
      if (input.createdAt !== undefined) {
        const createdAt = parseIso(input.createdAt)
        if (createdAt) memo.createdAt = createdAt
      }
      memo.updatedAt = new Date().toISOString()
      const files = new Map(db.files.map(file => [file.id, file]))
      return {
        memo: this.viewOf(memo, files),
        removed: removedFiles.filter(file => !db.memos.some(item => item.attachmentIds.includes(file.id))),
      }
    })
    await this.removeFiles(result.removed)
    return result.memo
  }

  async remove(id: number): Promise<{ id: number; deleted: true }> {
    const removed = await this.db.mutate((db) => {
      const index = db.memos.findIndex(item => item.id === id)
      if (index < 0) throw new Error(`随手记 #${id} 不存在`)
      const [memo] = db.memos.splice(index, 1)
      const files = (memo?.attachmentIds ?? [])
        .map(fileId => db.files.find(file => file.id === fileId))
        .filter((file): file is MemoFileRecord => Boolean(file))
      const stillUsed = new Set(db.memos.flatMap(item => item.attachmentIds))
      return files.filter(file => !stillUsed.has(file.id))
    })
    await this.removeFiles(removed)
    return { id, deleted: true }
  }

  async addAttachment(input: { name?: unknown; mime?: unknown; base64?: unknown }): Promise<MemoAttachment> {
    const name = cleanFileName(input.name)
    const raw = typeof input.base64 === 'string' ? input.base64.trim() : ''
    const encoded = raw.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
    if (!encoded || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 === 1) {
      throw new Error('附件内容不是有效的 base64')
    }
    const bytes = Buffer.from(encoded, 'base64')
    if (bytes.length === 0) throw new Error('附件内容为空')
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error('单个附件不能超过 10MB')
    const ext = safeExt(name, typeof input.mime === 'string' ? input.mime : '')
    const declaredMime = typeof input.mime === 'string' ? input.mime.trim().toLowerCase() : ''
    const mime = declaredMime || MIME_BY_EXT[ext.replace(/^\./, '')] || 'application/octet-stream'
    const kind = kindOf(mime, ext)
    const id = await this.db.mutate((db) => db.nextFileId++)
    const storage = `file-${id}-${randomUUID().slice(0, 8)}${ext}`
    await mkdir(this.filesDir, { recursive: true })
    await writeFile(join(this.filesDir, storage), bytes)
    const record: MemoFileRecord = {
      id,
      name,
      mime,
      size: bytes.length,
      kind,
      storage,
      createdAt: new Date().toISOString(),
    }
    try {
      await this.db.mutate((db) => { db.files.push(record) })
    } catch (error) {
      await rm(join(this.filesDir, storage), { force: true }).catch(() => undefined)
      throw error
    }
    return this.attachmentOf(record)
  }

  file(id: number): { path: string; name: string; mime: string; kind: MemoFileKind; size: number } {
    const record = this.db.get().files.find(file => file.id === id)
    if (!record) throw new Error(`附件 #${id} 不存在`)
    return {
      path: join(this.filesDir, record.storage),
      name: record.name,
      mime: record.mime,
      kind: record.kind,
      size: record.size,
    }
  }

  async toggleReaction(id: number, emojiValue: unknown): Promise<MemoView> {
    const emoji = typeof emojiValue === 'string' ? emojiValue.trim().slice(0, 16) : ''
    if (!emoji) throw new Error('表情不能为空')
    return await this.db.mutate((db) => {
      const memo = db.memos.find(item => item.id === id)
      if (!memo) throw new Error(`随手记 #${id} 不存在`)
      const existing = memo.reactions.find(item => item.emoji === emoji)
      if (!existing) {
        memo.reactions.push({ emoji, count: 1, reacted: true })
      } else if (existing.reacted) {
        existing.count = Math.max(0, existing.count - 1)
        existing.reacted = false
      } else {
        existing.count += 1
        existing.reacted = true
      }
      memo.reactions = memo.reactions.filter(item => item.count > 0)
      return this.viewOf(memo, new Map(db.files.map(file => [file.id, file])))
    })
  }

  private attachmentIdsOf(value: unknown, files?: MemoFileRecord[]): number[] {
    const ids = Array.isArray(value)
      ? value.map(Number).filter((id): id is number => Number.isInteger(id) && id > 0)
      : []
    const unique = [...new Set(ids)]
    if (unique.length > MAX_ATTACHMENTS_PER_MEMO) throw new Error(`一条随手记最多添加 ${MAX_ATTACHMENTS_PER_MEMO} 个附件`)
    const known = new Set((files ?? this.db.get().files).map(file => file.id))
    for (const id of unique) {
      if (!known.has(id)) throw new Error(`附件 #${id} 不存在`)
    }
    return unique
  }

  private viewOf(memo: StoredMemo, files: Map<number, MemoFileRecord>): MemoView {
    const attachments = memo.attachmentIds
      .map(id => files.get(id))
      .filter((file): file is MemoFileRecord => Boolean(file))
      .map(file => this.attachmentOf(file))
    return {
      id: memo.id,
      name: `memos/${memo.id}`,
      content: memo.content,
      createdAt: memo.createdAt,
      updatedAt: memo.updatedAt,
      pinned: memo.pinned,
      archived: memo.archived,
      visibility: memo.visibility,
      attachments,
      reactions: memo.reactions.map(item => ({ ...item })),
      tags: memoTags(memo.content),
    }
  }

  private attachmentOf(record: MemoFileRecord): MemoAttachment {
    return {
      id: record.id,
      name: record.name,
      mime: record.mime,
      size: record.size,
      kind: record.kind,
      url: `/api/intelligent-work/daily/memo-file?id=${record.id}`,
    }
  }

  private async removeFiles(files: MemoFileRecord[]): Promise<void> {
    if (files.length === 0) return
    const ids = new Set(files.map(file => file.id))
    await this.db.mutate((db) => { db.files = db.files.filter(file => !ids.has(file.id)) }).catch(() => undefined)
    for (const file of files) {
      await rm(join(this.filesDir, file.storage), { force: true }).catch(() => undefined)
    }
  }
}
