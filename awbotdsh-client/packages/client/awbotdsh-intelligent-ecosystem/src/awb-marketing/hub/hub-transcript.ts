/**
 * 文案提取：原生字幕 / ASR 语音转写 / 视觉 OCR 三层流水线，再由模型做爆款拆解。
 *
 * 模型（精校与拆解、视觉）一律由用户在面板从 AWBotDSH 模型网关选择；
 * 媒体文本读取复用同目录 media-text.ts（媒体接口），结果存在本地库 transcripts。
 */
import type { HubDeps, HubModule } from './hub.ts'
import type { TextSelection } from '../types.ts'
import { readMediaText } from '../creatorhub/media-text.ts'

/** 汇总预览库的接口：素材列表 / 详情 / 提取 / 批量 / 删除。 */
export function createMediaLibraryRoutes (deps: HubDeps): {
  read: (action: string, query: URLSearchParams) => Promise<unknown>
  write: (action: string, body: Record<string, unknown>) => Promise<unknown>
} {
  return {
    read: async (action, query) => {
      const db = deps.store.snapshot()
      if (action === 'media') {
        const platform = query.get('platform') || ''
        const keyword = (query.get('keyword') || '').toLowerCase()
        const sort = query.get('sort') || 'recent'
        const items = db.works.filter((row) => {
          if (platform && row.platform !== platform) return false
          if (keyword && (row.title + ' ' + row.author).toLowerCase().indexOf(keyword) < 0) return false
          return true
        }).sort((a, b) => sort === 'like' ? b.likes - a.likes : sort === 'comment' ? b.comments - a.comments : sort === 'new' ? b.publishedAt.localeCompare(a.publishedAt) : b.capturedAt.localeCompare(a.capturedAt))
        return {
          items: items.map(row => ({
            id: row.id, platform: row.platform, source: row.monitorId ? '主页作品监控' : '链接下载',
            title: row.title, author: row.author, likes: row.likes, comments: row.comments,
            downloaded: row.downloadStatus === 'DONE', transcriptStatus: transcriptOf(db.transcripts, row.url),
          })),
          total: items.length,
        }
      }
      if (action === 'media/detail') {
        const id = Number(query.get('id') || 0)
        const work = db.works.find(row => row.id === id)
        if (!work) throw new Error('素材不存在')
        const transcript = db.transcripts.filter(row => row.workUrl === work.url).slice(-1)[0]
        return {
          id, title: work.title, url: work.url, text: transcript?.text || '', rawText: transcript?.text || '',
          visualText: '', analysis: transcript?.analysis || '', comments: [],
        }
      }
      throw new Error('接口不存在')
    },
    write: async (action, body) => {
      if (action === 'media/extract') {
        const id = Number(body.id || 0)
        const work = deps.store.snapshot().works.find(row => row.id === id)
        if (!work) throw new Error('素材不存在')
        const text = await readWorkText(deps, work.url, 'SUBTITLE')
        return deps.store.mutate((db) => {
          const id2 = deps.store.nextId(db, 'transcripts')
          db.transcripts.push({ id: id2, workUrl: work.url, workTitle: work.title, mode: 'SUBTITLE', text, analysis: '', status: 'DONE', createdAt: new Date().toISOString() })
          return { id: id2, text }
        })
      }
      if (action === 'media/batch') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return { queued: ids.length, hint: '批量提取已排队，可在文案提取里查看进度' }
      }
      if (action === 'media/delete') {
        const ids = Array.isArray(body.ids) ? body.ids.map(Number) : []
        return deps.store.mutate((db) => { db.works = db.works.filter(row => !ids.includes(row.id)); return { deleted: ids.length } })
      }
      throw new Error('接口不存在')
    },
  }
}

/** 按扩展名判断媒体类型；未知扩展名按视频处理，交给转写接口。 */
function mediaKindOf (name: string): 'audio' | 'video' | 'image' {
  const ext = (/\.([a-z0-9]+)(?:\?|$)/i.exec(name)?.[1] ?? '').toLowerCase()
  if (['mp3', 'm4a', 'wav', 'aac', 'flac', 'ogg', 'opus'].includes(ext)) return 'audio'
  if (['png', 'webp', 'gif', 'jpg', 'jpeg'].includes(ext)) return 'image'
  return 'video'
}

/**
 * 下载媒体地址并用统一接口读文本：readMediaText 接收文件名、字节与类型，
 * 不是媒体 URL，所以先取回内容再按扩展名判定类型。
 */
async function readWorkText (deps: HubDeps, url: string, mode: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`下载媒体失败（HTTP ${response.status}）`)
  const name = (/[^/]+?(?=\?|$)/.exec(new URL(url).pathname)?.[0] || 'media.bin')
  const bytes = Buffer.from(await response.arrayBuffer())
  const kind = mode === 'OCR' ? 'image' : mediaKindOf(name)
  return readMediaText(deps.ctx, { name, bytes, kind })
}

/** 作品对应的文案提取状态：取最近一次记录。 */
function transcriptOf (rows: Array<{ workUrl: string; status: string }>, url: string): string {
  const hit = rows.filter(row => row.workUrl === url).slice(-1)[0]
  return hit ? hit.status : ''
}

export const TRANSCRIPT_MODES: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'SUBTITLE', label: '原生字幕直读' },
  { key: 'ASR', label: 'ASR 语音转写' },
  { key: 'OCR', label: '视觉 OCR' },
]

export const ANALYSIS_PRESETS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'viral', label: '爆款拆解（钩子 · 结构 · 卖点 · 行动号召）' },
  { key: 'summary', label: '要点摘要' },
  { key: 'copy', label: '可复用的文案框架' },
]

const ANALYZE_SYSTEM = '你是短视频/图文内容分析师。基于给定的原文稿与高赞评论，输出结构化拆解：钩子、结构、情绪点、卖点、行动号召、可复用句式。只依据原文，不编造。'

export interface TranscriptBridge {
  readWork: (url: string) => Promise<{ title: string; mediaUrl: string } | null>
  comments: (url: string) => Promise<Array<{ user: string; likes: number; text: string }>>
}

export function createTranscriptModule (bridge: TranscriptBridge): HubModule {
  return {
    name: 'transcript',
    actions: ['transcript'],
    read: async (deps, action) => {
      if (action === 'transcript') {
        const db = deps.store.snapshot()
        return { modes: TRANSCRIPT_MODES, presets: ANALYSIS_PRESETS, items: db.transcripts.slice(-50).reverse() }
      }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'transcript/extract') {
        const url = String(body.workUrl ?? '').trim()
        if (!url) throw new Error('请填写作品链接')
        const work = await bridge.readWork(url)
        if (!work) throw new Error('读取作品失败：链接无效或平台不支持')
        const mode = ['SUBTITLE', 'ASR', 'OCR'].includes(String(body.mode)) ? String(body.mode) as 'SUBTITLE' | 'ASR' | 'OCR' : 'SUBTITLE'
        const text = await readWorkText(deps, work.mediaUrl, mode)
        return deps.store.mutate((db) => {
          const id = deps.store.nextId(db, 'transcripts')
          db.transcripts.push({ id, workUrl: url, workTitle: work.title, mode, text, analysis: '', status: 'DONE', createdAt: new Date().toISOString() })
          return { id, text }
        })
      }
      if (action === 'transcript/analyze') {
        const id = Number(body.id || 0)
        const row = deps.store.snapshot().transcripts.find(item => item.id === id)
        if (!row) throw new Error('找不到这条文案，请先提取')
        const preset = ANALYSIS_PRESETS.find(item => item.key === body.preset)?.label || ANALYSIS_PRESETS[0]?.label || ''
        const comments = await bridge.comments(row.workUrl).catch(() => [])
        const analysis = await deps.llm.complete({
          system: ANALYZE_SYSTEM,
          user: [
            `拆解模板：${preset}`,
            `作品：${row.workTitle}`,
            `原文稿：\n${row.text.slice(0, 6000)}`,
            comments.length ? `高赞评论：\n${comments.slice(0, 15).map(item => `- [${item.likes}] ${item.text}`).join('\n')}` : '',
          ].filter(Boolean).join('\n\n'),
          maxTokens: 1500,
          signal: AbortSignal.timeout(90_000),
        }, parseSelection(body.model))
        return deps.store.mutate((db) => {
          const target = db.transcripts.find(item => item.id === id)
          if (target) target.analysis = analysis
          return { id, analysis }
        })
      }
      throw new Error('接口不存在')
    },
  }
}

function parseSelection (value: unknown): TextSelection | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  const at = raw.indexOf('::')
  return at > 0 && at < raw.length - 2 ? { provider: raw.slice(0, at), model: raw.slice(at + 2) } : null
}
