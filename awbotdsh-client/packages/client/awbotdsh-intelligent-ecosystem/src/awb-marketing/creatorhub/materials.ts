/**
 * 素材登记与汇总预览库：登记、筛选（来源 / 类型 / 时间 / 关键词）、分页、预览与删除。
 *
 * 只接收面板上传的内容，不按路径读取本机任意文件；对外返回的素材描述里
 * 只有文件名与 mime，不含目录，因此不会泄露本机绝对路径。
 */
import type { CreatorStore } from './store.ts'
import { extensionOf, safeFileName } from './store.ts'
import type { CreatorMaterial, MaterialKind, MaterialQuery, MaterialSource, PageResult } from './types.ts'

/** 单个素材上限：音视频较大，文本类较小，统一按字节判定并给出可操作提示。 */
export const MAX_UPLOAD_BYTES = 64 * 1024 * 1024
/** 单个素材可保存的文本上限，避免一次拆解把提示词撑爆。 */
export const MAX_TEXT_CHARS = 200_000
/** 默认分页。 */
export const DEFAULT_PAGE_SIZE = 10
export const MAX_PAGE_SIZE = 50

const KIND_LABELS: Record<MaterialKind, string> = {
  video: '视频',
  audio: '音频',
  image: '图片',
  text: '文案',
  document: '文档',
  other: '其它',
}

const VIDEO_EXT = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'])
const AUDIO_EXT = new Set(['mp3', 'm4a', 'wav', 'aac', 'flac', 'ogg', 'opus'])
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'])
const TEXT_EXT = new Set(['txt', 'md', 'srt', 'json', 'csv', 'tsv', 'xml', 'yaml', 'yml', 'log'])
const DOC_EXT = new Set(['docx', 'xlsx', 'pdf'])

/** 素材类型的用户可读名。 */
export function kindLabel (kind: MaterialKind): string {
  return KIND_LABELS[kind]
}

/** 按扩展名与 MIME 归类；两者都认不出时归为 other。 */
export function kindOf (name: string, mime = ''): MaterialKind {
  const ext = extensionOf(name)
  if (VIDEO_EXT.has(ext) || mime.startsWith('video/')) return 'video'
  if (AUDIO_EXT.has(ext) || mime.startsWith('audio/')) return 'audio'
  if (IMAGE_EXT.has(ext) || mime.startsWith('image/')) return 'image'
  if (TEXT_EXT.has(ext) || mime.startsWith('text/') || mime === 'application/json') return 'text'
  if (DOC_EXT.has(ext) || mime.includes('officedocument') || mime === 'application/pdf') return 'document'
  return 'other'
}

const nowIso = (): string => new Date().toISOString()

/** 把一段文本解码成 UTF-8 字符串；空内容按未提供处理。 */
export function decodeText (bytes: Buffer): string {
  return bytes.toString('utf8').replace(/^\uFEFF/, '').replace(/\u0000+$/g, '').trim()
}

/** 上传内容的内部入参。 */
export interface RegisterInput {
  name: string
  mime?: string
  /** base64 编码的原文件；只保存登记过的上传，不读任意路径。 */
  data?: string
  /** 用户直接粘贴的文案。 */
  text?: string
  source?: MaterialSource
  title?: string
  note?: string
  createdAt?: string
}

/** 素材库的读写入口。 */
export class MaterialLibrary {
  constructor (private readonly store: CreatorStore) {}

  /**
   * 登记一条素材：优先保存上传文件，其次保存粘贴的文案。
   * @param input - 面板提交的上传内容。
   * @returns 新建的素材登记。
   */
  async register (input: RegisterInput): Promise<CreatorMaterial> {
    // 只保留文件名：调用方可能传来带目录的名字，登记时不保存任何目录信息。
    const fileName = safeFileName((input.name || '').trim()) || '未命名素材'
    const mime = (input.mime || '').trim()
    const pastedRaw = input.text ?? ''
    const pasted = pastedRaw.trim()
    const raw = (input.data ?? '').trim()
    if (!raw && pastedRaw && !pasted) throw new Error('粘贴的文案为空')
    if (!pasted && !raw) throw new Error('请上传文件或粘贴文案后再登记')
    const bytes = raw ? Buffer.from(raw, 'base64') : Buffer.alloc(0)
    if (raw && !bytes.length) throw new Error('上传内容为空，或不是有效的 base64 数据')
    if (bytes.length > MAX_UPLOAD_BYTES) {
      throw new Error(`文件超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB 上限：请压缩或截取后再上传`)
    }
    const kind = pasted && !raw ? 'text' : kindOf(fileName, mime)
    const text = pasted
      ? pasted.slice(0, MAX_TEXT_CHARS)
      : kind === 'text' ? decodeText(bytes).slice(0, MAX_TEXT_CHARS) : ''
    if (pasted && !text) throw new Error('粘贴的文案为空')
    const now = nowIso()
    const titleFallback = fileName.replace(/\.[^.]+$/, '').slice(0, 120) || '未命名素材'
    const source: MaterialSource = input.source === 'PROJECT' || input.source === 'CONTENT' ? input.source : 'UPLOAD'
    const id = await this.store.mutate((db) => {
      const next = (db.counters.materials || 0) + 1
      db.counters.materials = next
      db.materials.push({
        id: next,
        title: (input.title || '').trim().slice(0, 120) || titleFallback,
        source,
        kind,
        fileName,
        mime,
        bytes: bytes.length,
        text,
        textStatus: text ? 'READY' : 'EMPTY',
        textError: '',
        note: (input.note || '').trim().slice(0, 500),
        hasFile: bytes.length > 0,
        createdAt: input.createdAt && !Number.isNaN(Date.parse(input.createdAt)) ? new Date(input.createdAt).toISOString() : now,
        updatedAt: now,
      })
      return next
    })
    if (bytes.length) await this.store.saveFile(id, fileName, bytes)
    return this.get(id)
  }

  /** 取一条素材；不存在时报可操作错误。 */
  get (id: number): CreatorMaterial {
    const row = this.store.snapshot().materials.find(item => item.id === id)
    if (!row) throw new Error('素材不存在：可能已被删除，请刷新列表')
    return row
  }

  /**
   * 汇总预览库的筛选与分页。
   * @param query - 来源 / 类型 / 时间范围 / 关键词与分页参数。
   * @returns 当前页的素材与总数。
   */
  list (query: MaterialQuery = {}): PageResult<CreatorMaterial> {
    const keyword = (query.keyword || '').trim().toLowerCase()
    const from = query.from ? Date.parse(query.from) : Number.NaN
    const to = query.to ? Date.parse(query.to) : Number.NaN
    const rows = this.store.snapshot().materials
      .filter((row) => {
        if (query.source && row.source !== query.source) return false
        if (query.kind && row.kind !== query.kind) return false
        const at = Date.parse(row.createdAt)
        if (!Number.isNaN(from) && at < from) return false
        if (!Number.isNaN(to) && at > to) return false
        if (keyword && !`${row.title} ${row.fileName} ${row.text} ${row.note}`.toLowerCase().includes(keyword)) return false
        return true
      })
      .sort((left, right) => right.id - left.id)
    const pageSize = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.round(Number(query.pageSize) || DEFAULT_PAGE_SIZE)))
    const pages = Math.max(1, Math.ceil(rows.length / pageSize))
    const page = Math.max(1, Math.min(pages, Math.round(Number(query.page) || 1)))
    return {
      items: rows.slice((page - 1) * pageSize, page * pageSize),
      total: rows.length,
      page,
      pageSize,
      pages,
    }
  }

  /** 预览：文本直接返回；有原文件时返回文件名与大小（不返回本机路径）。 */
  preview (id: number): { material: CreatorMaterial; text: string; file: { name: string; mime: string; bytes: number } | null } {
    const material = this.get(id)
    return {
      material,
      text: material.text,
      file: material.hasFile ? { name: material.fileName, mime: material.mime, bytes: material.bytes } : null,
    }
  }

  /** 读取素材原文件字节；没有保存原文件时返回 null。 */
  async fileOf (id: number): Promise<Buffer | null> {
    const material = this.get(id)
    if (!material.hasFile) return null
    return this.store.readFile(id, material.fileName)
  }

  /** 登记 / 覆盖一条素材的文本。 */
  async saveText (id: number, text: string, status: CreatorMaterial['textStatus'] = 'READY', error = ''): Promise<CreatorMaterial> {
    return this.store.mutate((db) => {
      const row = db.materials.find(item => item.id === id)
      if (!row) throw new Error('素材不存在：可能已被删除，请刷新列表')
      row.text = text.slice(0, MAX_TEXT_CHARS)
      row.textStatus = status
      row.textError = error.slice(0, 500)
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  /** 删除素材原文件与登记（内容资产保留，便于追溯来源）。 */
  async remove (id: number): Promise<void> {
    const material = this.get(id)
    await this.store.mutate((db) => {
      db.materials = db.materials.filter(item => item.id !== id)
    })
    if (material.hasFile) await this.store.removeFile(id, material.fileName)
  }
}
