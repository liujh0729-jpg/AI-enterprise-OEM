/**
 * AI 创作规划：把一句话需求扩展成可直接使用的多平台草稿计划。
 *
 * 移植自 AiToEarn 的 draft-generation-planner.service.ts（只保留提示词与输出契约）：
 * - caption 与 媒体提示词 分离：标题/描述/话题只取公开事实，媒体提示词保留原始创作要求；
 * - 避免未成年人形象、语言与用户一致、按平台字数上限截断；
 * - 模型由用户从 AWBotDSH 模型网关选择（provider::model），不自建网关、不保存 Key。
 */
import type { HubModule } from './hub.ts'
import type { HubDraft } from './hub-store.ts'
import type { TextSelection } from '../types.ts'

/** 各平台标题/正文上限（字符），与矩阵群发的限制一致。 */
export const PLATFORM_LIMITS: Readonly<Record<string, { label: string; title: number; desc: number }>> = {
  douyin: { label: '抖音', title: 30, desc: 2200 },
  xhs: { label: '小红书', title: 20, desc: 1000 },
  rednote: { label: '海外小红书', title: 20, desc: 2200 },
  kuaishou: { label: '快手', title: 20, desc: 1000 },
  channels: { label: '视频号', title: 16, desc: 1000 },
  tiktok: { label: 'TikTok', title: 20, desc: 2200 },
  bilibili: { label: '哔哩哔哩', title: 80, desc: 2000 },
  instagram: { label: 'Instagram', title: 125, desc: 2200 },
  twitter: { label: 'X', title: 100, desc: 280 },
  facebook: { label: 'Facebook', title: 100, desc: 5000 },
  youtube: { label: 'YouTube', title: 100, desc: 5000 },
  toutiao: { label: '今日头条', title: 30, desc: 5000 },
  wechat_mp: { label: '微信公众号', title: 64, desc: 20000 },
  zhihu: { label: '知乎', title: 100, desc: 5000 },
  baijiahao: { label: '百家号', title: 30, desc: 5000 },
  sohu: { label: '搜狐号', title: 30, desc: 5000 },
  netease: { label: '网易号', title: 30, desc: 5000 },
  baidu_baike: { label: '百度百科', title: 100, desc: 5000 },
  wechat_channels: { label: '微信视频号', title: 16, desc: 1000 },
  xiaohongshu: { label: '小红书', title: 20, desc: 1000 },
}

export interface DraftPlan {
  title: string
  description: string
  topics: string[]
  videoPrompt: string
  imagePrompts: string[]
  shotList: string[]
}

const SYSTEM_RULES = [
  '你是 AI 创作规划器，把用户的一句话需求扩展成可直接发布的草稿。',
  '绝不描绘儿童、未成年人或看起来未满 18 岁的人；若需求里提到，一律替换为成年人。',
  '当前用户提示词优先于历史记忆；记忆只在没有冲突时自然融入，不要说「根据你的记忆」。',
  '标题、描述、话题只取面向公众的事实（活动名、地点、产品、品牌、场景、卖点、受众），不要抄媒体生成指令、风格、负面约束。',
  '标题和描述推广的是主题本身，不是描述生成的素材，除非用户明确要求。',
  '标题、描述、话题与用户提示词使用同一种语言，不要翻译。',
]

export function buildPlanPrompt (input: { mode: 'video' | 'image-text'; prompt: string; platforms: string[]; count: number; memory: string[] }): string {
  const limits = input.platforms.flatMap(key => PLATFORM_LIMITS[key] ? [`- ${PLATFORM_LIMITS[key].label}：标题≤${PLATFORM_LIMITS[key].title}字`] : [])
  return [
    ...SYSTEM_RULES,
    `## 当前用户需求\n${input.prompt}`,
    input.memory.length ? `## 历史记忆\n${input.memory.map((item, index) => `${index + 1}. ${item}`).join('\n')}` : '## 历史记忆\n无',
    `## 生成上下文\n- 模式：${input.mode === 'video' ? '视频' : '图文'}\n- 计划条数：${input.count}\n- 目标平台：${input.platforms.join(', ') || '默认'}`,
    limits.length ? `## 平台字数上限\n${limits.join('\n')}` : '',
    '## 输出要求',
    '只输出 JSON 数组，每个元素：{"title":"标题","description":"正文/描述","topics":["话题1","话题2"],"videoPrompt":"视频生成提示词（视频模式）","imagePrompts":["图片1提示词"],"shotList":["分镜1：…","分镜2：…"]}。',
    input.mode === 'video'
      ? 'videoPrompt 以用户原提示词为基底，保留其语言、风格与负面约束，去掉标题/话题/字数等发布要求，不要添加用户没写的镜头、光线细节。'
      : 'imagePrompts 按数量拆分，每个画面一个独立提示词（含版式、构图、文字层级），保留图内文字原样，不要加入字数限制。',
    'topics 3-5 个，不带 # 前缀；title 不超过最严格平台的标题上限；没有把握的字段留空，不要编造。',
  ].filter(Boolean).join('\n')
}

/** 容错归一化：接收数组或 {plans:[]}，逐条校验，跳过无效项而不是整批失败。 */
export function normalizePlans (raw: unknown, mode: 'video' | 'image-text'): { plans: DraftPlan[]; skipped: number } {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).plans)
      ? (raw as { plans: unknown[] }).plans
      : Array.isArray((raw as Record<string, unknown> | null)?.drafts) ? ((raw as { drafts: unknown[] }).drafts) : null
  if (!list) throw new Error('模型没有返回可用的草稿计划（不是数组）：可以换个模型或简化提示词后重试')
  const plans: DraftPlan[] = []
  let skipped = 0
  for (const item of list) {
    if (!item || typeof item !== 'object') { skipped += 1; continue }
    const row = item as Record<string, unknown>
    const title = typeof row.title === 'string' ? row.title.trim().slice(0, 200) : ''
    const description = typeof row.description === 'string' ? row.description.trim().slice(0, 2200) : ''
    if (!title && !description) { skipped += 1; continue }
    const strings = (value: unknown, max = 5): string[] => Array.isArray(value) ? value.flatMap(entry => typeof entry === 'string' && entry.trim() ? [entry.trim()] : []).slice(0, max) : []
    plans.push({
      title,
      description,
      topics: strings(row.topics, 5).map(topic => topic.replace(/^#+/, '')),
      videoPrompt: mode === 'video' && typeof row.videoPrompt === 'string' ? row.videoPrompt.trim().slice(0, 4000) : '',
      imagePrompts: mode === 'image-text' ? strings(row.imagePrompts, 9) : [],
      shotList: strings(row.shotList, 12),
    })
  }
  return { plans, skipped }
}

/** 按最严格的目标平台截断标题（保留原意，只截断）。 */
export function truncateForPlatforms (title: string, platforms: string[]): string {
  const limits = platforms.flatMap(key => PLATFORM_LIMITS[key] ? [PLATFORM_LIMITS[key].title] : [])
  if (!limits.length) return title
  const max = Math.min(...limits)
  return title.length > max ? title.slice(0, max) : title
}

function parseSelection (value: unknown): TextSelection | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  const at = raw.indexOf('::')
  return at > 0 && at < raw.length - 2 ? { provider: raw.slice(0, at), model: raw.slice(at + 2) } : null
}

export function createAiDraftModule (): HubModule {
  return {
    name: 'ai-draft',
    actions: ['ai-draft'],
    read: async (_deps, action) => {
      if (action === 'ai-draft/platform-limits') return { limits: PLATFORM_LIMITS }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'ai-draft/plan') {
        const mode = body.mode === 'image-text' ? 'image-text' : 'video'
        const prompt = String(body.prompt || '').trim()
        if (!prompt) throw new Error('请先写下你的需求，例如「为新品寿司拼盘做一个 8 秒竖屏宣传视频」')
        const selection = parseSelection(body.model)
        if (!selection) throw new Error('请先选择模型：模型来自 AWBotDSH 模型网关')
        const platforms = Array.isArray(body.platforms) ? body.platforms.map(String).filter(key => PLATFORM_LIMITS[key]) : []
        const count = Math.max(1, Math.min(5, Number(body.count) || 1))
        const memory = Array.isArray(body.memory) ? body.memory.map(String).slice(0, 20) : []
        const raw = await deps.llm.json({
          system: '你只输出 JSON，不编造事实。',
          user: buildPlanPrompt({ mode, prompt, platforms, count, memory }),
          maxTokens: 3000,
          signal: AbortSignal.timeout(90_000),
        }, selection)
        const { plans, skipped } = normalizePlans(raw, mode)
        if (!plans.length) throw new Error('模型没有给出可用的草稿：可以换个模型或补充更具体的需求后重试')
        return {
          plans: plans.slice(0, count).map(plan => ({ ...plan, title: truncateForPlatforms(plan.title, platforms) })),
          skipped,
        }
      }
      if (action === 'ai-draft/save') {
        const plans = Array.isArray(body.plans) ? body.plans as DraftPlan[] : []
        if (!plans.length) throw new Error('没有可保存的计划：先生成草稿')
        const groupId = Number(body.groupId || 0)
        return deps.store.mutate((db) => {
          const ids: number[] = []
          for (const plan of plans) {
            const id = deps.store.nextId(db, 'drafts')
            const row: HubDraft = {
              id, groupId, title: String(plan.title || '').slice(0, 200), desc: String(plan.description || '').slice(0, 2200),
              topics: Array.isArray(plan.topics) ? plan.topics.slice(0, 5).map(String) : [], mediaIds: [],
              platformOptions: {}, status: 'DRAFT', publishAt: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
            }
            db.drafts.push(row)
            ids.push(id)
          }
          return { ids }
        })
      }
      throw new Error('接口不存在')
    },
  }
}
