/**
 * 互动（移植自 AiToEarn 的 channels/engagement）。
 *
 * 只移植纯逻辑：互动函数清单（点赞/评论/回复/关注/转发/收藏）、任务队列与执行记录、
 * 确认后才执行写操作；去掉 MongoDB 仓储与平台 SDK 凭证，
 * 改为本地库（HubStore.engagementTasks / engagementRecords）+ 内置 Chromium 执行。
 *
 * 安全约定：
 * - 所有真实写操作（发表评论、关注、点赞、转发）必须带 confirm=true；
 *   否则只返回「将执行的动作」预览，不打开页面也不写记录。
 * - 平台页面结构会变：失败时记录原因并把任务标 FAILED，不重试到死。
 */
import type { HubDeps, HubModule } from './hub.ts'
import type { HubEngagementRecord, HubEngagementTask } from './hub-store.ts'
import type { TextSelection } from '../types.ts'

export type EngagementKind = 'reply' | 'comment' | 'like' | 'follow' | 'repost'

export const ENGAGEMENT_KINDS: ReadonlyArray<{ value: EngagementKind; label: string; writes: boolean }> = [
  { value: 'reply', label: '回复评论', writes: true },
  { value: 'comment', label: '发表评论', writes: true },
  { value: 'like', label: '点赞作品', writes: true },
  { value: 'follow', label: '关注作者', writes: true },
  { value: 'repost', label: '转发作品', writes: true },
]

/** 一个互动动作在页面上的执行步骤（按顺序 act）。 */
interface ActionPlan {
  /** 人类可读的动作摘要，预览与记录都用它。 */
  summary: string
  steps: Array<{ action: string; selector?: string; value?: string; key?: string; ms?: number }>
}

const AI_REPLY_PROMPT = [
  '你在替一位中文内容创作者回复作品评论区的用户。',
  '人设：真诚、口语化，像本人打字，不端着、不套话。',
  '要求：只输出一条回复正文，不超过 80 字，不要加引号、不要解释，不要 emoji 以外的格式。',
].join('\n')

export function createEngagementModule (): HubModule {
  return {
    name: 'engagement',
    actions: ['engagement'],
    read: (deps, action, query) => handleEngagement(deps, action, key => query.get(key) || '', {}),
    write: (deps, action, body) => handleEngagement(deps, action, key => {
      const value = body[key]
      return value === undefined || value === null ? '' : String(value)
    }, body),
  }
}

type Param = (key: string) => string

/** GET 与 POST 共用同一套动作实现；body 只在写操作里用到。 */
export async function handleEngagement (deps: HubDeps, action: string, param: Param, body: Record<string, unknown>): Promise<unknown> {
  if (action === 'engagement/comments') return listComments(deps, param)
  if (action === 'engagement/tasks') return listTasks(deps, param)
  if (action === 'engagement/records') return listRecords(deps, param)
  if (action === 'engagement/task/save') return saveTask(deps, param)
  if (action === 'engagement/task/run') return runTask(deps, param, body)
  if (action === 'engagement/ai-reply') return aiReply(deps, param)
  throw new Error('接口不存在')
}

async function listComments (deps: HubDeps, param: Param): Promise<unknown> {
  const platform = param('platform').trim()
  const url = param('url').trim()
  if (!platform) throw new Error('请选择平台')
  if (!url) throw new Error('请填写作品链接（url）')
  const text = await pageText(deps, url, 8000)
  const comments = extractComments(text)
  return {
    platform,
    url,
    items: comments,
    total: comments.length,
    hint: comments.length ? '已从页面文本抽取评论；平台结构变化时可能不全' : '页面里没有读到评论：可能未登录、需要展开评论区，或页面结构已变化',
  }
}

/** 评论抽取是尽力而为：<n> 作者 / 正文 这类文本块，结构未知时返回空。 */
export function extractComments (text: string): Array<{ author: string; content: string; likes: number | null }> {
  const rows: Array<{ author: string; content: string; likes: number | null }> = []
  if (!text) return rows
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  for (const line of lines) {
    const match = /^(.{1,24}?)[:：]\s*(.{2,200})$/.exec(line) || /^(.{1,24}?)\s+·\s*(.{2,200})$/.exec(line)
    const author = match?.[1]
    const content = match?.[2]
    if (!author || !content) continue
    if (rows.some(row => row.author === author && row.content === content)) continue
    rows.push({ author, content, likes: null })
    if (rows.length >= 100) break
  }
  return rows
}

function listTasks (deps: HubDeps, param: Param): unknown {
  const status = param('status').trim().toUpperCase()
  const tasks = deps.store.snapshot().engagementTasks.filter(item => !status || item.status === status)
  return { tasks: tasks.slice().reverse(), kinds: ENGAGEMENT_KINDS }
}

function listRecords (deps: HubDeps, param: Param): unknown {
  const taskId = Number(param('taskId') || 0)
  const records = deps.store.snapshot().engagementRecords.filter(item => !taskId || item.taskId === taskId)
  return { records: records.slice().reverse() }
}

function saveTask (deps: HubDeps, param: Param): unknown {
  const kind = param('kind').trim() as EngagementKind
  if (!ENGAGEMENT_KINDS.some(item => item.value === kind)) throw new Error('请选择互动类型（reply/comment/like/follow/repost）')
  const platform = param('platform').trim()
  if (!platform) throw new Error('请选择平台')
  const targetUrl = param('targetUrl').trim()
  if (!targetUrl) throw new Error('请填写目标作品或主页链接')
  const content = param('content').trim()
  if ((kind === 'reply' || kind === 'comment') && !content) throw new Error('回复/评论任务必须填写内容')
  if (content.length > 1000) throw new Error('互动内容过长（最多 1000 字）')
  const model = param('model').trim()
  if (model && !parseSelection(model)) throw new Error('模型格式应为 provider::model')
  const task: HubEngagementTask = {
    id: 0,
    kind,
    platform,
    accountId: Number(param('accountId') || 0),
    targetUrl,
    content,
    model,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
  }
  return deps.store.mutate((db) => {
    task.id = deps.store.nextId(db, 'engagementTasks')
    db.engagementTasks.push(task)
    return { id: task.id, status: task.status, preview: planFor(task).summary }
  })
}

async function runTask (deps: HubDeps, param: Param, body: Record<string, unknown>): Promise<unknown> {
  const id = Number(param('id') || 0)
  const task = deps.store.snapshot().engagementTasks.find(item => item.id === id)
  if (!task) throw new Error('互动任务不存在')
  const plan = planFor(task)
  const confirmed = body.confirm === true || param('confirm') === 'true'
  if (!confirmed) {
    return {
      id,
      confirmed: false,
      action: plan.summary,
      steps: plan.steps.map(step => step.action),
      hint: '这是将要执行的动作预览。确认无误后带 confirm=true 再执行',
    }
  }
  if (task.status === 'DONE') return { id, status: task.status, hint: '任务已执行过，不重复操作' }
  await deps.store.mutate((db) => {
    const row = db.engagementTasks.find(item => item.id === id)
    if (row) row.status = 'RUNNING'
  })
  const records: HubEngagementRecord[] = []
  let failure = ''
  try {
    await deps.browser.openTab(task.targetUrl)
    for (const step of plan.steps) {
      const detail = await deps.browser.act(step)
      records.push({ id: 0, taskId: id, platform: task.platform, action: step.action, targetId: task.targetUrl, content: task.content, status: `OK ${clip(detail)}`, at: new Date().toISOString() })
    }
  } catch (error) {
    failure = messageOf(error)
    records.push({ id: 0, taskId: id, platform: task.platform, action: plan.steps[0]?.action || task.kind, targetId: task.targetUrl, content: task.content, status: `FAILED ${failure}`, at: new Date().toISOString() })
  }
  return deps.store.mutate((db) => {
    const row = db.engagementTasks.find(item => item.id === id)
    if (row) row.status = failure ? 'FAILED' : 'DONE'
    for (const record of records) {
      record.id = deps.store.nextId(db, 'engagementRecords')
      db.engagementRecords.push(record)
    }
    return { id, status: row?.status || '', records: records.map(item => ({ id: item.id, action: item.action, status: item.status })), error: failure }
  })
}

async function aiReply (deps: HubDeps, param: Param): Promise<unknown> {
  const commentText = param('commentText').trim()
  if (!commentText) throw new Error('请粘贴要回复的评论文本')
  const selection = parseSelection(param('model'))
  if (!selection) throw new Error('请先在面板选择模型（provider::model）')
  const workTitle = param('workTitle').trim()
  const reply = await deps.llm.complete({
    system: AI_REPLY_PROMPT,
    user: [
      workTitle ? `作品标题：${workTitle}` : '',
      `用户评论：${commentText.slice(0, 500)}`,
      '请写一条回复。',
    ].filter(Boolean).join('\n'),
    maxTokens: 300,
    signal: AbortSignal.timeout(60_000),
  }, selection)
  return { reply: clip(reply.trim(), 160), hint: '这是建议文案：确认后再创建 reply 任务执行' }
}

/** 每个互动类型在页面上的步骤；选择器是多平台通用猜测，失败会记录原因。 */
function planFor (task: HubEngagementTask): ActionPlan {
  switch (task.kind) {
    case 'like':
      return { summary: '点赞目标作品', steps: [{ action: 'click', selector: '[data-e2e="like-icon"], [class*="like" i] button, button[aria-label*="赞" i]' }] }
    case 'follow':
      return { summary: '关注目标作者', steps: [{ action: 'click', selector: 'button:has-text("关注"), [data-e2e="follow"], button[aria-label*="关注" i]' }] }
    case 'repost':
      return { summary: '转发目标作品', steps: [{ action: 'click', selector: '[data-e2e="share-icon"], button[aria-label*="分享" i], [class*="share" i] button' }, { action: 'click', selector: 'button:has-text("转发"), button:has-text("分享")' }] }
    case 'reply':
    case 'comment':
      return {
        summary: task.kind === 'reply' ? '在作品评论区发表回复' : '在作品下发表评论',
        steps: [
          { action: 'click', selector: 'textarea, [contenteditable="true"], [class*="comment" i] input' },
          { action: 'fill', selector: 'textarea, [contenteditable="true"], [class*="comment" i] input', value: task.content },
          { action: 'press', key: 'Enter' },
        ],
      }
    default:
      return { summary: `未知互动类型 ${task.kind}`, steps: [] }
  }
}

/** 模型选择：provider::model。 */
function parseSelection (value: string): TextSelection | null {
  const raw = value.trim()
  const at = raw.indexOf('::')
  return at > 0 && at < raw.length - 2 ? { provider: raw.slice(0, at), model: raw.slice(at + 2) } : null
}

async function pageText (deps: HubDeps, url: string, maxChars: number): Promise<string> {
  if (!deps.browser.available()) {
    throw new Error('内置浏览器不可用：请先安装并启用「接口能力」插件（awbotdsh-api-link），再在「应用基础设置 → 浏览器」确认内核已就绪')
  }
  await deps.browser.openTab(url)
  return deps.browser.read({ mode: 'text', maxChars })
}

function clip (text: string, max = 200): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max)
}

function messageOf (error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
