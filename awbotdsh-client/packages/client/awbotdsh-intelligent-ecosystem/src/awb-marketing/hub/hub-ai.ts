/**
 * AI 助手：营销工作台的的全局对话，可生成文案、采集/发布计划与故障诊断建议。
 *
 * 模型由用户在面板选择（provider::model，来自 AWBotDSH 模型网关 ctx.llm）；
 * 对话历史存在本地库 transcripts（mode 记为 'CHAT' 之外的扩展字段），
 * 不保存模型 Key。涉及发布、采集等写操作时只生成「确认卡」，真正执行仍走各模块。
 */
import type { HubDeps, HubModule } from './hub.ts'
import type { TextSelection } from '../types.ts'

export interface AiMessage {
  role: 'user' | 'assistant'
  text: string
  at: string
}

export interface AiConfirmCard {
  kind: 'publish' | 'collect' | 'monitor'
  title: string
  params: Record<string, unknown>
  safeLabel: string
}

const SYSTEM_PROMPT = [
  '你是 AWBotDSH 新媒体矩阵运营工作台的 AI 助手，服务多平台（抖音/小红书/海外小红书/快手/视频号/TikTok/哔哩哔哩/Instagram/X/Facebook/YouTube/今日头条/微信公众号/知乎/百家号/搜狐号/网易号/百度百科/微信视频号）的内容创作者。',
  '你可以：写平台文案、规划采集与监控、解读数据、诊断任务失败。',
  '你不能替用户直接发布或采集：写操作只能输出确认卡（JSON 字段 confirmCard），由用户确认后由现有引擎执行。',
  '不要编造账号数据或平台能力；不确定时说明限制。',
].join('\n')

export function createAiModule (): HubModule {
  return {
    name: 'ai',
    actions: ['ai'],
    read: async (deps, action, query) => {
      if (action === 'ai') {
        const db = deps.store.snapshot()
        const conversations = groupConversations(db.transcripts)
        const id = Number(query.get('id') || 0)
        const current = id ? conversations.find(item => item.id === id) : conversations[0]
        return { conversations, messages: current ? current.messages : [] }
      }
      throw new Error('接口不存在')
    },
    write: async (deps, action, body) => {
      if (action === 'ai/chat') {
        const prompt = String(body.prompt ?? '').trim()
        if (!prompt) throw new Error('请先输入要问 AI 助手的内容')
        const selection = parseSelection(body.model)
        const conversationId = Number(body.conversationId || 0)
        const history = conversationId ? messagesOf(deps, conversationId) : []
        const reply = await deps.llm.complete({
          system: SYSTEM_PROMPT,
          user: [...history.map(item => `${item.role === 'user' ? '用户' : '助手'}：${item.text}`), `用户：${prompt}`].join('\n'),
          maxTokens: 2000,
          signal: AbortSignal.timeout(90_000),
        }, selection)
        const card = confirmCardOf(reply)
        const saved = await deps.store.mutate((db) => {
          const target = conversationId || (db.counters.transcripts + 1)
          if (!conversationId) db.counters.transcripts += 1
          const at = new Date().toISOString()
          db.transcripts.push({ id: deps.store.nextId(db, 'transcripts'), workUrl: `ai://conversation/${target}`, workTitle: prompt.slice(0, 40), mode: 'SUBTITLE', text: prompt, analysis: reply, status: 'DONE', createdAt: at })
          return { conversationId: target, reply, card }
        })
        return saved
      }
      if (action === 'ai/new') return { conversationId: 0 }
      if (action === 'ai/delete') {
        const id = Number(body.conversationId || 0)
        return deps.store.mutate((db) => {
          db.transcripts = db.transcripts.filter(item => item.workUrl !== `ai://conversation/${id}`)
          return { deleted: id }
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

function groupConversations (rows: Array<{ id: number; workUrl: string; workTitle: string; text: string; analysis: string; createdAt: string }>): Array<{ id: number; title: string; messages: AiMessage[] }> {
  const map = new Map<number, { id: number; title: string; messages: AiMessage[] }>()
  for (const row of rows) {
    const match = /^ai:\/\/conversation\/(\d+)$/.exec(row.workUrl)
    if (!match) continue
    const id = Number(match[1])
    const entry = map.get(id) || { id, title: row.workTitle || '新对话', messages: [] }
    entry.messages.push({ role: 'user', text: row.text, at: row.createdAt })
    if (row.analysis) entry.messages.push({ role: 'assistant', text: row.analysis, at: row.createdAt })
    map.set(id, entry)
  }
  return [...map.values()].sort((a, b) => b.id - a.id)
}

function messagesOf (deps: HubDeps, conversationId: number): AiMessage[] {
  const found = groupConversations(deps.store.snapshot().transcripts).find(item => item.id === conversationId)
  return found ? found.messages.slice(-20) : []
}

/** 从模型回复里识别确认卡：```json {"confirmCard": {...}} ``` 或顶层 confirmCard 字段。 */
function confirmCardOf (reply: string): AiConfirmCard | null {
  const block = /```(?:json)?\s*([\s\S]*?)```/i.exec(reply)
  for (const candidate of [block?.[1], reply].filter(Boolean)) {
    try {
      const parsed = JSON.parse(String(candidate)) as Record<string, unknown>
      const card = parsed.confirmCard as AiConfirmCard | undefined
      if (card && card.kind && card.title) return card
    } catch { /* 不是 JSON，继续 */ }
  }
  return null
}
