/**
 * 草稿箱（多工作区）：分组、草稿增删改查、按条件删除、AI 批量生成。
 *
 * 移植自 AiToEarn 的 draft-box（PlanTabBar / DraftListSection / AllListSection /
 * BatchActionBar / ConditionalDeleteDialog）与 material / media 模型，只保留纯逻辑：
 * - 分组（工作区）对应 materialGroup；草稿对应 material；媒体索引对应 media。
 * - 草稿记录 useCount（被发布引用的次数），矩阵发布计划消费草稿时累加。
 * - AI 批量生成必须由用户选择模型（provider::model），按所选平台的标题上限截断。
 */
import type { HubDeps, HubModule } from './hub.ts'
import type { HubDraft, HubMediaAsset } from './hub-store.ts'
import type { TextSelection } from '../types.ts'

/** 各平台标题字数上限（与发布预检一致）；AI 批量生成时取所选平台的最小值。 */
export const DRAFT_TITLE_LIMITS: Record<string, number> = {
  douyin: 30, xhs: 20, rednote: 20, kuaishou: 20, channels: 16, tiktok: 20,
  bilibili: 80, instagram: 2200, twitter: 280, facebook: 5000, youtube: 100,
  toutiao: 30, wechat_mp: 64, zhihu: 100, baijiahao: 30, sohu: 30, netease: 30,
  baidu_baike: 100, wechat_channels: 16, xiaohongshu: 20,
}

const DEFAULT_PAGE_SIZE = 20
const MAX_AI_COUNT = 20

/** useCount 是移植过来的扩展字段（hub-store 的 HubDraft 尚未声明），按扩展记录存取。 */
type DraftRow = HubDraft & { useCount?: number }

export interface DraftMediaSummary {
  id: number
  name: string
  kind: string
  mime: string
  path: string
}

export interface DraftListRow {
  type: 'draft' | 'media'
  id: number
  groupId: number
  title: string
  desc: string
  topics: string[]
  media: DraftMediaSummary[]
  kinds: string[]
  useCount: number
  status: string
  updatedAt: string
}

export function draftUseCountOf (draft: HubDraft): number {
  const value = (draft as DraftRow).useCount
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** 草稿被发布引用一次：useCount +1（矩阵发布计划 CONSUME 策略调用）。 */
export function bumpDraftUseCount (draft: HubDraft): number {
  const next = draftUseCountOf(draft) + 1
  ;(draft as DraftRow).useCount = next
  return next
}

function mediaOf (assets: HubMediaAsset[], ids: number[]): DraftMediaSummary[] {
  return ids.flatMap((id) => {
    const asset = assets.find(item => item.id === id)
    return asset ? [{ id: asset.id, name: asset.name, kind: asset.kind, mime: asset.mime, path: asset.path }] : []
  })
}

function kindsOf (media: DraftMediaSummary[]): string[] {
  return [...new Set(media.map(item => item.kind === 'VIDEO' ? 'video' : item.kind === 'IMAGE' ? 'img' : item.kind.toLowerCase()))]
}

function normalizeTab (value: string | null): 'all' | 'drafts' | 'video' | 'img' {
  return value === 'drafts' || value === 'video' || value === 'img' ? value : 'all'
}

function draftRowOf (draft: HubDraft, assets: HubMediaAsset[]): DraftListRow {
  const media = mediaOf(assets, draft.mediaIds)
  return {
    type: 'draft', id: draft.id, groupId: draft.groupId, title: draft.title, desc: draft.desc,
    topics: draft.topics, media, kinds: kindsOf(media), useCount: draftUseCountOf(draft),
    status: draft.status, updatedAt: draft.updatedAt || draft.createdAt,
  }
}

function mediaRowOf (asset: HubMediaAsset): DraftListRow {
  const summary: DraftMediaSummary = { id: asset.id, name: asset.name, kind: asset.kind, mime: asset.mime, path: asset.path }
  return {
    type: 'media', id: asset.id, groupId: asset.groupId, title: asset.name, desc: '', topics: [],
    media: [summary], kinds: kindsOf([summary]), useCount: 0, status: 'MEDIA', updatedAt: asset.createdAt,
  }
}

function matchKeyword (draft: HubDraft, keyword: string): boolean {
  if (!keyword) return true
  return draft.title.toLowerCase().includes(keyword)
    || draft.desc.toLowerCase().includes(keyword)
    || draft.topics.some(topic => topic.toLowerCase().includes(keyword))
}

function normalizePlatformOptions (raw: unknown): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key && value && typeof value === 'object' && !Array.isArray(value)) out[key] = { ...(value as Record<string, unknown>) }
  }
  return out
}

function numberList (raw: unknown): number[] {
  return Array.isArray(raw) ? raw.map(Number).filter(value => Number.isFinite(value)) : []
}

function parseSelection (value: unknown): TextSelection | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  const at = raw.indexOf('::')
  return at > 0 && at < raw.length - 2 ? { provider: raw.slice(0, at), model: raw.slice(at + 2) } : null
}

/** 按字符（码点）截断标题，超限时保留省略号。 */
function truncateTitle (title: string, limit: number | undefined): string {
  if (!limit || !Number.isFinite(limit) || limit <= 0) return title
  const chars = [...title]
  if (chars.length <= limit) return title
  return chars.slice(0, Math.max(1, limit - 1)).join('').trimEnd() + '…'
}

function normalizeGeneratedDrafts (raw: unknown): Array<{ title: string; desc: string; topics: string[] }> {
  const holder = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const list = Array.isArray(raw) ? raw : (holder.drafts ?? holder.items ?? holder.list)
  if (!Array.isArray(list)) return []
  return list.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return []
    const item = entry as Record<string, unknown>
    const title = String(item.title ?? item.name ?? '').trim()
    if (!title) return []
    const desc = String(item.desc ?? item.description ?? item.content ?? '').trim()
    const topics = Array.isArray(item.topics)
      ? item.topics.map(topic => String(topic).replace(/^#+/, '').trim()).filter(Boolean)
      : []
    return [{ title, desc, topics }]
  })
}

function listDrafts (deps: HubDeps, query: URLSearchParams): Record<string, unknown> {
  const db = deps.store.snapshot()
  const groupId = Number(query.get('groupId') || 0)
  const tab = normalizeTab(query.get('tab'))
  const keyword = (query.get('keyword') || '').trim().toLowerCase()
  const page = Math.max(1, Number(query.get('page') || 1) || 1)
  const pageSize = Math.min(100, Math.max(1, Number(query.get('pageSize') || DEFAULT_PAGE_SIZE) || DEFAULT_PAGE_SIZE))

  const draftRows = db.drafts
    .filter(draft => (!groupId || draft.groupId === groupId) && matchKeyword(draft, keyword))
    .map(draft => draftRowOf(draft, db.mediaAssets))
  const mediaRows = db.mediaAssets
    .filter(asset => (!groupId || asset.groupId === groupId) && (!keyword || asset.name.toLowerCase().includes(keyword)))
    .map(mediaRowOf)

  const counts = {
    all: draftRows.length + mediaRows.length,
    drafts: draftRows.length,
    video: draftRows.filter(row => row.kinds.includes('video')).length + mediaRows.filter(row => row.kinds.includes('video')).length,
    img: draftRows.filter(row => row.kinds.includes('img')).length + mediaRows.filter(row => row.kinds.includes('img')).length,
  }
  const visible = tab === 'all'
    ? [...draftRows, ...mediaRows]
    : tab === 'drafts'
      ? draftRows
      : [...draftRows.filter(row => row.kinds.includes(tab)), ...mediaRows.filter(row => row.kinds.includes(tab))]
  visible.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id)
  const start = (page - 1) * pageSize
  const rows = visible.slice(start, start + pageSize)
  return { rows, total: visible.length, page, pageSize, hasMore: start + rows.length < visible.length, tab, counts }
}

function readDrafts (deps: HubDeps, action: string, query: URLSearchParams): unknown {
  if (action === 'drafts') return listDrafts(deps, query)
  const db = deps.store.snapshot()
  if (action === 'drafts/groups') {
    return {
      groups: db.draftGroups.map(group => ({
        ...group,
        draftCount: db.drafts.filter(draft => draft.groupId === group.id).length,
        mediaCount: db.mediaAssets.filter(asset => asset.groupId === group.id).length,
      })),
    }
  }
  if (action === 'drafts/get') {
    const id = Number(query.get('id') || 0)
    const draft = db.drafts.find(item => item.id === id)
    if (!draft) throw new Error('草稿不存在或已被删除')
    return { draft: draftRowOf(draft, db.mediaAssets) }
  }
  throw new Error('接口不存在')
}

async function saveDraft (deps: HubDeps, body: Record<string, unknown>): Promise<unknown> {
  const id = Number(body.id || 0)
  const title = String(body.title ?? '').trim()
  const desc = String(body.desc ?? '').trim()
  const topics = Array.isArray(body.topics) ? body.topics.map(topic => String(topic).replace(/^#+/, '').trim()).filter(Boolean) : []
  const mediaIds = numberList(body.mediaIds)
  const platformOptions = normalizePlatformOptions(body.platformOptions)
  const groupId = Number(body.groupId || 0)
  return deps.store.mutate((db) => {
    if (id) {
      const draft = db.drafts.find(item => item.id === id)
      if (!draft) throw new Error('草稿不存在或已被删除')
      if (title) draft.title = title
      if (body.desc !== undefined) draft.desc = desc
      if (body.topics !== undefined) draft.topics = topics
      if (body.mediaIds !== undefined) draft.mediaIds = mediaIds
      if (body.platformOptions !== undefined) draft.platformOptions = platformOptions
      if (groupId && db.draftGroups.some(group => group.id === groupId)) draft.groupId = groupId
      draft.updatedAt = new Date().toISOString()
      return { id: draft.id, updated: true }
    }
    if (!title) throw new Error('请填写草稿标题')
    const targetGroup = groupId && db.draftGroups.some(group => group.id === groupId)
      ? groupId
      : db.draftGroups[0]?.id ?? 0
    const at = new Date().toISOString()
    const draft: DraftRow = {
      id: deps.store.nextId(db, 'drafts'), groupId: targetGroup, title, desc, topics, mediaIds, platformOptions,
      status: 'DRAFT', publishAt: '', createdAt: at, updatedAt: at, useCount: 0,
    }
    db.drafts.push(draft)
    return { id: draft.id, created: true }
  })
}

async function aiGenerate (deps: HubDeps, body: Record<string, unknown>): Promise<unknown> {
  const prompt = String(body.prompt ?? '').trim()
  if (!prompt) throw new Error('请先填写 AI 生成提示词')
  const selection = parseSelection(body.model)
  if (!selection) throw new Error('请先选择模型（provider::model）：在面板「模型设置」里选一个文本模型再生成')
  const count = Math.min(MAX_AI_COUNT, Math.max(1, Number(body.count || 3) || 3))
  const platforms = Array.isArray(body.platforms) ? body.platforms.map(item => String(item)).filter(key => DRAFT_TITLE_LIMITS[key] !== undefined) : []
  const titleLimit = platforms.length
    ? Math.min(...platforms.map(key => DRAFT_TITLE_LIMITS[key] ?? Infinity).filter(Number.isFinite))
    : undefined
  const limitHint = platforms.length
    ? `\n各平台标题字数上限：${platforms.map(key => `${key} ${DRAFT_TITLE_LIMITS[key]}`).join('、')}。请全部标题不超过 ${titleLimit} 字。`
    : ''

  let raw: unknown
  try {
    raw = await deps.llm.json({
      system: [
        '你是新媒体内容策划，为多平台发布批量写草稿，只输出 JSON，不编造事实。',
        '输出格式：{"drafts":[{"title":"标题","desc":"正文描述","topics":["话题"]}]}。',
        '每条草稿的标题精炼、描述完整可直接发布，话题不加 # 前缀。',
      ].join('\n'),
      user: `主题：${prompt}\n生成 ${count} 条草稿。${limitHint}`,
      maxTokens: 4000,
      signal: AbortSignal.timeout(120_000),
    }, selection)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`AI 生成失败（模型 ${selection.provider}::${selection.model}）：${reason}。请检查模型是否可用，或换一个模型重试`)
  }

  const generated = normalizeGeneratedDrafts(raw).slice(0, count)
  if (!generated.length) throw new Error('AI 没有返回可用的草稿：请换个更具体的提示词，或换一个模型重试')
  const rows = generated.map(item => ({
    title: truncateTitle(item.title, titleLimit),
    desc: item.desc,
    topics: item.topics,
    platforms,
  }))
  const saved = await deps.store.mutate((db) => {
    const groupId = Number(body.groupId || 0) && db.draftGroups.some(group => group.id === Number(body.groupId))
      ? Number(body.groupId)
      : db.draftGroups[0]?.id ?? 0
    const at = new Date().toISOString()
    const ids: number[] = []
    for (const row of rows) {
      const draft: DraftRow = {
        id: deps.store.nextId(db, 'drafts'), groupId, title: row.title, desc: row.desc, topics: row.topics,
        mediaIds: [], platformOptions: Object.fromEntries(row.platforms.map(key => [key, {}])),
        status: 'DRAFT', publishAt: '', createdAt: at, updatedAt: at, useCount: 0,
      }
      db.drafts.push(draft)
      ids.push(draft.id)
    }
    return ids
  })
  return { created: saved.length, ids: saved, drafts: rows, titleLimit: titleLimit ?? null, model: `${selection.provider}::${selection.model}` }
}

function conditionalMatch (draft: HubDraft, titleKeyword: string, minUseCount: number | undefined): boolean {
  if (titleKeyword && !draft.title.toLowerCase().includes(titleKeyword)) return false
  if (minUseCount !== undefined && draftUseCountOf(draft) < minUseCount) return false
  return true
}

async function writeDrafts (deps: HubDeps, action: string, body: Record<string, unknown>): Promise<unknown> {
  if (action === 'drafts/group/save') {
    const name = String(body.name ?? '').trim()
    if (!name) throw new Error('请填写工作区名称')
    const id = Number(body.id || 0)
    const description = String(body.description ?? '').trim()
    return deps.store.mutate((db) => {
      const existing = id ? db.draftGroups.find(group => group.id === id) : undefined
      if (existing) {
        existing.name = name
        existing.description = description
        return { id: existing.id, updated: true }
      }
      const group = { id: deps.store.nextId(db, 'draftGroups'), name, description, createdAt: new Date().toISOString() }
      db.draftGroups.push(group)
      return { id: group.id, created: true }
    })
  }
  if (action === 'drafts/group/delete') {
    const id = Number(body.id || 0)
    return deps.store.mutate((db) => {
      const group = db.draftGroups.find(item => item.id === id)
      if (!group) throw new Error('工作区不存在或已被删除')
      const used = db.drafts.filter(draft => draft.groupId === id).length
      if (used > 0) throw new Error(`工作区「${group.name}」还有 ${used} 条草稿：请先把草稿移动到其它工作区再删除`)
      db.draftGroups = db.draftGroups.filter(item => item.id !== id)
      return { deleted: id }
    })
  }
  if (action === 'drafts/save') return saveDraft(deps, body)
  if (action === 'drafts/delete') {
    const ids = numberList(body.ids)
    if (!ids.length) throw new Error('请先选择要删除的草稿')
    return deps.store.mutate((db) => {
      const before = db.drafts.length
      db.drafts = db.drafts.filter(draft => !ids.includes(draft.id))
      return { deleted: before - db.drafts.length }
    })
  }
  if (action === 'drafts/transfer') {
    const ids = numberList(body.ids)
    const groupId = Number(body.groupId || 0)
    if (!ids.length) throw new Error('请先选择要移动的草稿')
    return deps.store.mutate((db) => {
      const group = db.draftGroups.find(item => item.id === groupId)
      if (!group) throw new Error('目标工作区不存在')
      const rows = db.drafts.filter(draft => ids.includes(draft.id))
      if (!rows.length) throw new Error('所选草稿不存在或已被删除')
      for (const draft of rows) {
        draft.groupId = groupId
        draft.updatedAt = new Date().toISOString()
      }
      return { moved: rows.length, groupId }
    })
  }
  if (action === 'drafts/conditional-delete') {
    const titleKeyword = String(body.titleKeyword ?? '').trim().toLowerCase()
    const minUseCount = body.minUseCount === undefined || body.minUseCount === null || body.minUseCount === ''
      ? undefined
      : Number(body.minUseCount)
    if (!titleKeyword && minUseCount === undefined) throw new Error('请至少填写一个删除条件（标题关键词或最小使用次数）')
    if (minUseCount !== undefined && !Number.isFinite(minUseCount)) throw new Error('最小使用次数必须是数字')
    const matches = deps.store.snapshot().drafts.filter(draft => conditionalMatch(draft, titleKeyword, minUseCount))
    if (body.confirm !== true) return { matched: matches.length, ids: matches.map(draft => draft.id), deleted: 0, confirmRequired: true }
    const ids = matches.map(draft => draft.id)
    return deps.store.mutate((db) => {
      db.drafts = db.drafts.filter(draft => !ids.includes(draft.id))
      return { matched: ids.length, ids, deleted: ids.length }
    })
  }
  if (action === 'drafts/ai-generate') return aiGenerate(deps, body)
  throw new Error('接口不存在')
}

export function createDraftsModule (): HubModule {
  return {
    name: 'drafts',
    actions: ['drafts'],
    read: (deps, action, query) => readDrafts(deps, action, query),
    write: (deps, action, body) => writeDrafts(deps, action, body),
  }
}
