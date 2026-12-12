/**
 * 评论信号分析：读取一条内容的公开评论，做规则式需求词与提问占比统计。
 *
 * 不落库、不调用模型、不推断情绪；公众号只返回精选评论、抖音只认 aweme_id，
 * 结果必须按这个口径复述。按次计费，空结果同样计一次。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { pickMetric } from './media-collect.ts'
import { list, record } from './knowledge/narrow.ts'

const DEMAND_WORDS = [
  '求链接', '求推荐', '求同款', '怎么买', '哪里买', '在哪买', '多少钱', '价格', '链接', '同款',
  '怎么卖', '好用吗', '适合', '报名', '咨询', '联系方式', '怎么联系', '有货吗', '尺寸', '效果',
] as const

const QUESTION_MARKS = /[?？]|吗|怎么|哪里|多少|哪款|是否|能不能|可不可以/

export interface CommentSignalItem {
  text: string
  likes: number
  demand: string[]
  question: boolean
}

export interface CommentSignal {
  total: number
  withDemand: number
  questions: number
  demandRate: number
  demandKeywords: Array<{ word: string; count: number }>
  top: CommentSignalItem[]
  notices: string[]
}

function itemsOf(reply: unknown): unknown[] {
  const source = record(reply)
  if (Array.isArray(source.items)) return source.items
  const data = record(source.data)
  if (!source.data || typeof source.data !== 'object' || Array.isArray(source.data)) return []
  for (const key of ['comments', 'items', 'list']) {
    const rows = data[key]
    if (Array.isArray(rows)) return list(rows).filter(row=>row && typeof row === 'object')
  }
  return []
}

function commentText(item: unknown): string {
  const row = record(item)
  for (const key of ['text', 'content', 'comment']) {
    const value = row[key]
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 500)
  }
  return ''
}

/**
 * 统计评论里的需求词与提问占比。
 * @param reply - `media_comments` 的返回（items 已带 text 别名）。
 * @returns 条数、需求词频、提问数与高赞样本；没有评论时返回空统计。
 */
export function analyzeComments(reply: unknown): CommentSignal {
  const rows = itemsOf(reply).slice(0, 200)
  const counts = new Map<string, number>()
  const top: CommentSignalItem[] = []
  let withDemand = 0
  let questions = 0
  for (const row of rows) {
    const text = commentText(row)
    if (!text) continue
    const demand = DEMAND_WORDS.filter(word => text.includes(word))
    const question = QUESTION_MARKS.test(text)
    if (demand.length) withDemand += 1
    if (question) questions += 1
    for (const word of demand) counts.set(word, (counts.get(word) ?? 0) + 1)
    const likes = pickMetric(row, ['liked_count', 'like_count', 'digg_count', 'likes', 'praise_count']) ?? 0
    top.push({ text: text.slice(0, 200), likes, demand, question })
  }
  top.sort((left, right) => right.likes - left.likes)
  const total = rows.length
  return {
    total,
    withDemand,
    questions,
    demandRate: total ? Math.round((withDemand / total) * 1000) / 10 : 0,
    demandKeywords: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([word, count]) => ({ word, count })),
    top: top.slice(0, 8),
    notices: [
      '按次计费：每次成功查询计一次，空结果同样计费。',
      '公众号只返回精选评论，不代表全量；抖音评论只认 aweme_id。',
      '需求词与提问占比是规则统计，不是情绪判断；样本不足时不要下结论。',
    ],
  }
}

/** 注册 `intelligent_work_analyze_comments`：一次调用起分析一条内容的公开评论。 */
export function commentSignalTools(service: {
  analyzeComments(input: { platform: unknown; id?: unknown; url?: unknown; cursor?: unknown; signal?: AbortSignal }): Promise<unknown>
}): ToolDefinition[] {
  const output = {
    schema: { type: 'json' as const },
    render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
  }
  return [defineTool({
    name: 'intelligent_work_analyze_comments',
    description: '分析一条小红书笔记/抖音作品/公众号文章的公开评论：返回评论数、需求词频、提问占比与高赞样本。中文：按次计费，空结果同样计一次；公众号只回精选评论、抖音只认 aweme_id；规则统计不是情绪判断。英文: Analyze public comments once; returns demand-word frequency, question ratio and top comments; billed per call.',
    parameters: {
      platform: { type: 'string' as const, required: true, enum: ['xhs', 'dy', 'wx'], description: 'xhs=小红书，dy=抖音，wx=微信公众号' },
      id: { type: 'string' as const, description: '内容 ID：小红书 note_id、抖音 aweme_id；与 url 二选一' },
      url: { type: 'string' as const, description: '公开内容链接；公众号只认 mp.weixin.qq.com 文章链接' },
      cursor: { type: 'string' as const, description: '上一页返回的 next_cursor；续页再计一次费' },
    },
    output,
    timeoutMs: 90_000,
    execute: async (args: Record<string, unknown>, exec: { signal: AbortSignal }): Promise<JsonValue> => {
      const result = await service.analyzeComments({
        platform: args.platform,
        id: args.id,
        url: args.url,
        cursor: args.cursor,
        signal: exec.signal,
      })
      return JSON.parse(JSON.stringify(result)) as JsonValue
    },
  })]
}
