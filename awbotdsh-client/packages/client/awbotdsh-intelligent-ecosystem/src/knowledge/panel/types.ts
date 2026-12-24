/** 面板侧对宿主 JSON 返回值的最小声明面；仅描述模板实际读取的字段。 */
import type { Entry, Job, Settings, Tool } from '../types.js'
import type { ToolDirectory } from '../tool-directory.js'
import type { ModelCatalog } from '../model-selection.js'

/** 会话列表行（宿主 listSessions 的返回）。 */
export interface SessionRow { id: string; title: string; cwd?: string }
/** 单会话详情（/api/kb/session 返回）。 */
export interface SessionDetail {
  id: string
  title: string
  cwd?: string
  messageCount: number
  lastSeq: number
  model?: { provider: string; model: string }
}
/** 落库/导入任务共用的进度。 */
export interface ProgressInfo { done: number; total: number }
/** 列表/条目模板使用的知识行（含检索 excerpt 变体）。 */
export type EntryRow = Partial<Entry> & { id: string; title: string; type: string; updatedAt: string; excerpt?: string; body?: string }
/** 运行记录分页（/api/kb/jobs 返回）。 */
export interface JobPage { items: Job[]; offset: number; total: number }
/** 检索结果的单条卡片。 */
export interface SearchEntryRow {
  id: string
  title: string
  excerpt?: string
  body?: string
  tier?: string
  valid?: boolean
  score?: number
}
/** 检索分页（/api/kb/search?mode=… 返回）。 */
export interface SearchPage {
  items: SearchEntryRow[]
  total: number
  engine?: string
  truncated?: boolean
  offset: number
}
/** 召回记录行（/api/kb/recall 返回）。 */
export interface RecallRow {
  id: string
  injected: boolean
  entryIds: string[]
  reason: string
  latencyMs: number | string
  at: string
  seq: number
  citedIds?: string[]
  missedSteps?: number | string
  query?: string
  entries?: RecallEntryRow[]
  feedback?: Record<string, string>
}
/** 召回行内嵌条目。 */
export interface RecallEntryRow { id: string; title?: string; project?: string }
/** 召回分页。 */
export interface RecallPage { items: RecallRow[]; offset: number; total: number }
/** 导入任务行（/api/kb/imports 返回）。 */
export interface ImportJobRow {
  id: string
  title: string
  stage: string
  status: string
  progress: ProgressInfo
  entryIds: string[]
  duplicates: number
  conflicts: number
  skipped: Array<{ path: string; reason: string }>
  error?: string
  finishedAt?: string
  importType?: string
  importProject?: string
}
/** 自动召回设置回显面。 */
export interface RecallOptionsView {
  mode: string
  characters: number
  count: number
  threshold: number
  acknowledged: boolean
  smartRewrite: boolean
  blockedEntries: string[]
  blockedProjects: string[]
}
/** 关联图谱返回的节点（工具 id 带 tool: 前缀）。 */
export interface RelatedNode { id: string; title: string }
/** 线上知识库状态（/api/kb-online/status 经 toOnlineState 归一）。 */
export interface OnlineState {
  connected: boolean
  syncedAt: string
  spaceId: number
  spaceName: string
  syncStats?: { pages?: number; memories?: number }
}
/** /api/kb/state 返回的面板视图。 */
export interface KbState {
  jobs: Job[]
  tools: Tool[]
  entries: EntryRow[]
  pending: Record<string, { title: string; updatedAt: string }>
  warnings: string[]
  projects?: string[]
  stats: { cards: number; notes: number; tools: number; available: number; pending: number; runs: number }
  settings: Settings
  recall: { warning?: string; options: RecallOptionsView }
  metadataJob?: { status?: string; error?: string }
}
export type { ToolDirectory, ModelCatalog }
