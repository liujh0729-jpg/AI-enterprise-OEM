/**
 * 演示画布：无边框画布上的帧序列，每帧引用已有产物，并可一键放映为自包含 HTML。
 *
 * 数据存 <DSH_HOME>/awbotdsh-ecosystem/presentation-decks.json（与其它日常工作库同目录），
 * 帧内容在放映时解析，不复制源文档；源文档删改后放映页随之变化。
 */
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { pluginRoot } from '../../settings.ts'
import { JsonDatabase } from '../../shared/json-database.ts'
import type { LocalTableStore } from '../local-tables.ts'
import type { MindMapService } from '../mindmap/service.ts'
import type { PptService } from '../ppt-service.ts'
import type { PrototypeService } from '../prototype/service.ts'
import { renderPresentationHtml, resolveFrame, type FrameResolver } from './html.ts'
import type { FrameLayout, PresentationDeck, PresentationFrame, PresentationSource } from './types.ts'
import { fetchUrlIssue } from '../../shared/url-policy.ts'

export const PRESENTATION_WIDTH = 1280
export const PRESENTATION_HEIGHT = 720
const MAX_DECKS = 100
const MAX_FRAMES = 120
const MAX_SOURCE_TEXT = 200_000

interface PresentationDb {
  version: 1
  nextId: number
  decks: PresentationDeck[]
}

/** 引用源的读取句柄：演示画布只读它们，不写。 */
export interface PresentationSources {
  ppt: Pick<PptService, 'get'>
  tables: LocalTableStore
  mindmap: Pick<MindMapService, 'export'>
  prototype: Pick<PrototypeService, 'list'>
}

function emptyDb(): PresentationDb {
  return { version: 1, nextId: 1, decks: [] }
}

function textOf(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function numOf(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback
}

function colourOf(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toUpperCase() : fallback
}

/** 帧来源归一化：每种来源只保留自己的定位字段，缺关键字段视为无效。 */
function sourceOf(raw: unknown): PresentationSource | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  switch (row.kind) {
    case 'ppt-slide': {
      const deckId = Math.floor(Number(row.deckId) || 0)
      const slideId = textOf(row.slideId, 80)
      return deckId > 0 && slideId ? { kind: 'ppt-slide', deckId, slideId } : null
    }
    case 'table-view': {
      const tableId = Math.floor(Number(row.tableId) || 0)
      if (tableId <= 0) return null
      const view = row.view && typeof row.view === 'object' && !Array.isArray(row.view) ? row.view as Record<string, unknown> : undefined
      return { kind: 'table-view', tableId, ...(view ? { view } : {}) }
    }
    case 'markdown': {
      const markdown = textOf(row.markdown, MAX_SOURCE_TEXT)
      return markdown.trim() ? { kind: 'markdown', markdown } : null
    }
    case 'html': {
      const prototypeId = textOf(row.prototypeId, 80)
      const pageId = textOf(row.pageId, 80)
      return prototypeId ? { kind: 'html', prototypeId, ...(pageId ? { pageId } : {}) } : null
    }
    case 'mindmap': {
      const mindmapId = textOf(row.mindmapId, 80)
      const sheetId = textOf(row.sheetId, 80)
      return mindmapId ? { kind: 'mindmap', mindmapId, ...(sheetId ? { sheetId } : {}) } : null
    }
    case 'embed': {
      const url = textOf(row.url, 2048).trim()
      if (!url) return null
      const issue = fetchUrlIssue(url)
      if (issue) throw new Error(`嵌入地址不可用：${issue}。只允许公开可访问的 http(s) 页面。`)
      return { kind: 'embed', url }
    }
    default:
      return null
  }
}

const LAYOUTS: readonly FrameLayout[] = ['full', 'left', 'right', 'top', 'bottom', 'center']

function layoutOf(value: unknown): FrameLayout | undefined {
  return LAYOUTS.includes(value as FrameLayout) ? value as FrameLayout : undefined
}

/** 版式预设 → 画布矩形；显式 x/y/w/h 仍可逐项覆盖。 */
function layoutRect(layout: FrameLayout, width: number, height: number): { x: number; y: number; w: number; h: number } {
  const pad = 40
  const half = (value: number): number => Math.max(120, Math.round((value - pad * 3) / 2))
  switch (layout) {
    case 'left': return { x: pad, y: pad, w: half(width), h: height - pad * 2 }
    case 'right': return { x: width - pad - half(width), y: pad, w: half(width), h: height - pad * 2 }
    case 'top': return { x: pad, y: pad, w: width - pad * 2, h: half(height) }
    case 'bottom': return { x: pad, y: height - pad - half(height), w: width - pad * 2, h: half(height) }
    case 'center': return { x: Math.round(width * 0.15), y: Math.round(height * 0.15), w: Math.round(width * 0.7), h: Math.round(height * 0.7) }
    default: return { x: pad, y: pad, w: width - pad * 2, h: height - pad * 2 }
  }
}

function frameOf(raw: unknown, index: number, width: number, height: number): PresentationFrame | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const source = sourceOf(row.source)
  if (!source) return null
  const layout = layoutOf(row.layout)
  const rect = layout
    ? layoutRect(layout, width, height)
    : { x: 40 + (index % 3) * (width / 3), y: 40 + Math.floor(index / 3) * (height / 2), w: width - 80, h: height - 80 }
  return {
    id: textOf(row.id, 80) || randomUUID(),
    title: textOf(row.title, 120),
    source,
    x: numOf(row.x, -width * 4, width * 4, rect.x),
    y: numOf(row.y, -height * 4, height * 4, rect.y),
    w: numOf(row.w, 120, width * 2, rect.w),
    h: numOf(row.h, 80, height * 2, rect.h),
    ...(layout ? { layout } : {}),
    order: numOf(row.order, -1_000_000, 1_000_000, index),
    ...(row.hidden === true ? { hidden: true } : {}),
  }
}

function deckOf(raw: unknown, nextId: number): PresentationDeck | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const width = numOf(row.width, 320, 8192, PRESENTATION_WIDTH)
  const height = numOf(row.height, 180, 8192, PRESENTATION_HEIGHT)
  const frames = (Array.isArray(row.frames) ? row.frames : [])
    .flatMap((item, index) => {
      const frame = frameOf(item, index, width, height)
      return frame ? [frame] : []
    })
    .slice(0, MAX_FRAMES)
  const now = new Date().toISOString()
  return {
    id: Math.floor(Number(row.id) || 0) || nextId,
    title: textOf(row.title, 120) || '未命名演示',
    width,
    height,
    background: colourOf(row.background, '#FFFFFF'),
    frames,
    createdAt: textOf(row.createdAt, 40) || now,
    updatedAt: textOf(row.updatedAt, 40) || now,
  }
}

function normalize(raw: unknown): PresentationDb {
  if (!raw || typeof raw !== 'object') return emptyDb()
  const row = raw as Record<string, unknown>
  let nextId = Math.max(1, Math.floor(Number(row.nextId) || 1))
  const decks: PresentationDeck[] = []
  const seen = new Set<number>()
  for (const item of Array.isArray(row.decks) ? row.decks : []) {
    let deck: PresentationDeck | null = null
    try {
      deck = deckOf(item, nextId)
    } catch {
      // 单条记录里的失效引用（例如已不合规的嵌入地址）只丢这一条，不拖垮整个库。
      continue
    }
    if (!deck || seen.has(deck.id)) continue
    seen.add(deck.id)
    nextId = Math.max(nextId, deck.id + 1)
    decks.push(deck)
  }
  return { version: 1, nextId, decks: decks.sort((a, b) => b.id - a.id) }
}

/** 演示画布服务：项目库 + 帧编辑 + 放映页。 */
export class PresentationService {
  private readonly db: JsonDatabase<PresentationDb>

  constructor(private readonly sources: PresentationSources, file: string = presentationFile()) {
    this.db = new JsonDatabase<PresentationDb>({
      file,
      label: '演示画布项目库',
      empty: emptyDb,
      normalize,
      cap: (db) => {
        if (db.decks.length > MAX_DECKS) db.decks.splice(0, db.decks.length - MAX_DECKS)
      },
    })
  }

  init(): Promise<void> {
    return this.db.init()
  }

  list(): Array<Omit<PresentationDeck, 'frames'> & { frameCount: number }> {
    return this.db.get().decks.map(({ frames, ...deck }) => ({ ...deck, frameCount: frames.length }))
  }

  get(id: number): PresentationDeck {
    const found = this.db.get().decks.find(deck => deck.id === id)
    if (!found) throw new Error(`演示画布 #${id} 不存在`)
    return structuredClone(found)
  }

  create(input: { title?: unknown; width?: unknown; height?: unknown; background?: unknown } = {}): Promise<PresentationDeck> {
    return this.db.mutate((db) => {
      const now = new Date().toISOString()
      const deck: PresentationDeck = {
        id: db.nextId++,
        title: textOf(input.title, 120) || `演示 ${new Date().toISOString().slice(0, 10)}`,
        width: numOf(input.width, 320, 8192, PRESENTATION_WIDTH),
        height: numOf(input.height, 180, 8192, PRESENTATION_HEIGHT),
        background: colourOf(input.background, '#FFFFFF'),
        frames: [],
        createdAt: now,
        updatedAt: now,
      }
      db.decks.unshift(deck)
      return structuredClone(deck)
    })
  }

  update(id: number, patch: { title?: unknown; width?: unknown; height?: unknown; background?: unknown }): Promise<PresentationDeck> {
    return this.db.mutate((db) => {
      const deck = db.decks.find(item => item.id === id)
      if (!deck) throw new Error(`演示画布 #${id} 不存在`)
      if (patch.title !== undefined) deck.title = textOf(patch.title, 120) || deck.title
      if (patch.width !== undefined) deck.width = numOf(patch.width, 320, 8192, deck.width)
      if (patch.height !== undefined) deck.height = numOf(patch.height, 180, 8192, deck.height)
      if (patch.background !== undefined) deck.background = colourOf(patch.background, deck.background)
      deck.updatedAt = new Date().toISOString()
      return structuredClone(deck)
    })
  }

  remove(id: number): Promise<{ id: number; deleted: true }> {
    return this.db.mutate((db) => {
      const index = db.decks.findIndex(deck => deck.id === id)
      if (index < 0) throw new Error(`演示画布 #${id} 不存在`)
      db.decks.splice(index, 1)
      return { id, deleted: true as const }
    })
  }

  /** 加一帧：缺省追加到放映顺序末尾并铺满画布可视区。 */
  addFrame(id: number, input: Record<string, unknown>): Promise<PresentationFrame> {
    return this.db.mutate((db) => {
      const deck = db.decks.find(item => item.id === id)
      if (!deck) throw new Error(`演示画布 #${id} 不存在`)
      if (deck.frames.length >= MAX_FRAMES) throw new Error(`一页最多 ${MAX_FRAMES} 帧`)
      const source = sourceOf(input.source)
      if (!source) throw new Error('帧内容无效：请提供 source.kind 及对应定位字段（ppt-slide / table-view / markdown / html / mindmap）')
      const last = deck.frames.reduce((max, frame) => Math.max(max, frame.order), -1)
      const frame = frameOf({ ...input, source, order: input.order ?? last + 1 }, deck.frames.length, deck.width, deck.height)
      if (!frame) throw new Error('帧内容无效')
      deck.frames.push(frame)
      deck.updatedAt = new Date().toISOString()
      return structuredClone(frame)
    })
  }

  updateFrame(id: number, frameId: string, patch: Record<string, unknown>): Promise<PresentationFrame> {
    return this.db.mutate((db) => {
      const deck = db.decks.find(item => item.id === id)
      if (!deck) throw new Error(`演示画布 #${id} 不存在`)
      const index = deck.frames.findIndex(frame => frame.id === frameId)
      if (index < 0) throw new Error(`帧 ${frameId} 不存在`)
      const current = deck.frames[index]
      if (!current) throw new Error(`帧 ${frameId} 不存在`)
      const source = patch.source === undefined ? current.source : sourceOf(patch.source)
      if (!source) throw new Error('帧内容无效：请提供 source.kind 及对应定位字段')
      const merged = frameOf({ ...current, ...patch, source, id: current.id }, index, deck.width, deck.height)
      if (!merged) throw new Error('帧内容无效')
      deck.frames[index] = merged
      deck.updatedAt = new Date().toISOString()
      return structuredClone(merged)
    })
  }

  removeFrame(id: number, frameId: string): Promise<{ id: string; deleted: true }> {
    return this.db.mutate((db) => {
      const deck = db.decks.find(item => item.id === id)
      if (!deck) throw new Error(`演示画布 #${id} 不存在`)
      const index = deck.frames.findIndex(frame => frame.id === frameId)
      if (index < 0) throw new Error(`帧 ${frameId} 不存在`)
      deck.frames.splice(index, 1)
      deck.updatedAt = new Date().toISOString()
      return { id: frameId, deleted: true as const }
    })
  }

  /**
   * 从 Markdown 大纲一键成帧：每个一级或二级标题开一帧，标题下的内容作为该帧正文；
   * 第一个标题之前的内容作为开场帧。
   * @param id - 演示画布 id。
   * @param input - `outline` 大纲文本；`replace` 为 true 时清空现有帧。
   * @returns 新建的帧（按放映顺序）。
   */
  fromOutline(id: number, input: { outline?: unknown; replace?: unknown }): Promise<PresentationFrame[]> {
    // 整个函数体放进异步链：声明返回 Promise，校验失败也必须以拒绝而不是同步抛出。
    return Promise.resolve().then(async () => {
      const outline = textOf(input.outline, MAX_SOURCE_TEXT).replace(/\r\n/g, '\n')
      if (!outline.trim()) throw new Error('大纲为空：请提供 Markdown 文本')
      const chunks: Array<{ title: string; markdown: string }> = []
      let current: { title: string; lines: string[] } | null = null
      for (const line of outline.split('\n')) {
        const heading = /^(#{1,2})\s+(.+?)\s*$/.exec(line)
        if (heading) {
          if (current) chunks.push({ title: current.title, markdown: current.lines.join('\n').trim() })
          current = { title: heading[2] ?? '', lines: [line] }
        } else if (current) current.lines.push(line)
        else if (line.trim()) current = { title: '开场', lines: [line] }
      }
      if (current) chunks.push({ title: current.title, markdown: current.lines.join('\n').trim() })
      if (!chunks.length) throw new Error('大纲里没有可用内容')
      return await this.db.mutate((db) => {
        const deck = db.decks.find(item => item.id === id)
        if (!deck) throw new Error(`演示画布 #${id} 不存在`)
        if (input.replace === true) deck.frames = []
        if (deck.frames.length + chunks.length > MAX_FRAMES) throw new Error(`一页最多 ${MAX_FRAMES} 帧，当前已有 ${deck.frames.length} 帧`)
        const created: PresentationFrame[] = []
        for (const chunk of chunks) {
          const last = deck.frames.reduce((max, frame) => Math.max(max, frame.order), -1)
          const frame = frameOf({ title: chunk.title, source: { kind: 'markdown', markdown: chunk.markdown }, layout: 'full', order: last + 1 }, deck.frames.length, deck.width, deck.height)
          if (!frame) continue
          deck.frames.push(frame)
          created.push(structuredClone(frame))
        }
        deck.updatedAt = new Date().toISOString()
        return created
      })
    })
  }

  /** 调整放映顺序：把帧移到给定 order 之后（其它帧顺移）。 */  moveFrame(id: number, frameId: string, input: { direction?: unknown; order?: unknown }): Promise<PresentationDeck> {
    return this.db.mutate((db) => {
      const deck = db.decks.find(item => item.id === id)
      if (!deck) throw new Error(`演示画布 #${id} 不存在`)
      const sorted = [...deck.frames].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      const index = sorted.findIndex(frame => frame.id === frameId)
      if (index < 0) throw new Error(`帧 ${frameId} 不存在`)
      const target = input.order !== undefined
        ? numOf(input.order, 0, sorted.length - 1, index)
        : input.direction === 'up' ? Math.max(0, index - 1) : Math.min(sorted.length - 1, index + 1)
      const [frame] = sorted.splice(index, 1)
      if (!frame) throw new Error(`帧 ${frameId} 不存在`)
      sorted.splice(target, 0, frame)
      sorted.forEach((item, order) => { item.order = order })
      deck.updatedAt = new Date().toISOString()
      return structuredClone(deck)
    })
  }

  /** 放映页 HTML：帧内容在请求时解析，源文档删改后放映页随之变化。 */
  presentHtml(id: number): Promise<string> {
    const deck = this.get(id)
    return renderPresentationHtml(deck, this.resolver())
  }

  /** 单帧预览 HTML：同一放映页只保留一帧，便于画布上选中帧时查看。 */
  framePreviewHtml(id: number, frameId: string): Promise<string> {
    const deck = this.get(id)
    const frame = deck.frames.find(item => item.id === frameId)
    if (!frame) throw new Error(`帧 ${frameId} 不存在`)
    return renderPresentationHtml({ ...deck, frames: [{ ...frame, hidden: false }] }, this.resolver())
  }

  /** 帧引用源的可读性核对：返回每帧是否能解析到源。 */
  async check(id: number): Promise<Array<{ frameId: string; title: string; source: string; ok: boolean }>> {
    const deck = this.get(id)
    const resolver = this.resolver()
    return Promise.all(deck.frames.map(async frame => {
      const content = await resolveFrame(frame, resolver)
      return { frameId: frame.id, title: content.title, source: content.source, ok: !content.html.includes('class="missing"') }
    }))
  }

  private resolver(): FrameResolver {
    return {
      pptSlide: (deckId, slideId) => {
        try {
          const deck = this.sources.ppt.get(deckId)
          const slide = deck.slides.find(item => item.id === slideId)
          if (!slide) return null
          return {
            title: deck.title,
            lines: slide.elements.flatMap((element) => {
              const text = 'text' in element && typeof element.text === 'string' ? element.text : ''
              return text ? [text] : []
            }),
          }
        } catch {
          return null
        }
      },
      table: (tableId) => {
        try {
          const table = this.sources.tables.get(tableId)
          return { name: table.name, fields: table.fields, rows: this.sources.tables.rows(tableId, { page: 1, pageSize: 200 }).list }
        } catch {
          return null
        }
      },
      mindmap: async (mindmapId, sheetId) => {
        try {
          const exported = await this.sources.mindmap.export(mindmapId, 'outline', sheetId ? { sheetId } : {})
          return { title: exported.filename.replace(/\.[^.]+$/, ''), outline: typeof exported.body === 'string' ? exported.body : '' }
        } catch {
          return null
        }
      },
      prototypePage: (prototypeId, pageId) => {
        try {
          const doc = this.sources.prototype.list().find(item => item.id === prototypeId)
          if (!doc) return null
          const query = new URLSearchParams({ id: prototypeId, ...(pageId ? { page: pageId } : {}) })
          return { title: doc.title, previewUrl: `/api/intelligent-work/daily/prototype/preview?${query.toString()}` }
        } catch {
          return null
        }
      },
    }
  }
}

function presentationFile(): string {
  return join(pluginRoot(), 'presentation-decks.json')
}
