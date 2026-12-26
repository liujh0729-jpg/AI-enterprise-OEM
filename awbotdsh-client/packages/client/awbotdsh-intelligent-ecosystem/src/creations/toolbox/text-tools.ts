/**
 * 创作工具箱·文本类工具执行器：全部经宿主模型网关（LlmRunner）完成，不依赖外部二进制。
 * 每个执行器只依赖 `{ llm }`，便于单测与后续接入其它模型类别。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/toolbox/text-tools
 */
import type { LlmRunner } from '../../llm.ts'
import type { ToolKind } from './spec.ts'

export interface TextToolContext {
  llm: LlmRunner
}

/** 工具箱执行结果：主文本 + 格式 + 可选附加产物（如 Markdown/HTML 双格式）。 */
export interface ToolboxResult {
  kind: ToolKind
  title: string
  content: string
  format: 'markdown' | 'text' | 'html'
  meta?: Record<string, unknown>
}

export type TextToolExecutor = (input: Record<string, unknown>, ctx: TextToolContext) => Promise<ToolboxResult>

function textOf (value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/** 取「主题 / 素材」：topic 优先，其次媒体工具箱常见别名。 */
function topicOf (input: Record<string, unknown>): string {
  return textOf(input.topic) || textOf(input.prompt) || textOf(input.text) || textOf(input.source)
}

/** 输入为空时的统一可行动错误。 */
function requireTopic (input: Record<string, unknown>): string {
  const topic = topicOf(input)
  if (!topic) throw new Error('请填写主题或素材')
  return topic
}

function requirementClause (input: Record<string, unknown>): string {
  const requirement = textOf(input.requirement)
  return requirement ? `\n额外要求：${requirement}` : ''
}

/** 把 HTML 文本拆成 `<span leaf="">` 段落（微信 / 公众号兼容），并转义特殊字符。 */
export function toSpanLeafHtml (lines: string[]): string {
  const escape = (value: string): string => value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
  return lines
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => `<p><span leaf="">${escape(line)}</span></p>`)
    .join('\n')
}

/** 从模型回复里拆出 Markdown 与 HTML：优先 JSON，其次整段按 Markdown 行生成 HTML。 */
function parseArticleReply (reply: string): { markdown: string; html: string } {
  const trimmed = reply.trim()
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const row = parsed as Record<string, unknown>
      const markdown = textOf(row.markdown) || textOf(row.content)
      const html = textOf(row.html)
      if (markdown) return { markdown, html: html || toSpanLeafHtml(markdown.split('\n')) }
    }
  } catch { /* 非 JSON 时按 Markdown 处理。 */ }
  return { markdown: trimmed, html: toSpanLeafHtml(trimmed.split('\n')) }
}

export const TEXT_TOOL_EXECUTORS: Partial<Record<ToolKind, TextToolExecutor>> = {
  'short-video-plan': async (input, ctx) => {
    const topic = requireTopic(input)
    const reply = await ctx.llm.complete({
      system: '你是短视频策划。根据主题写出短视频选题、开场 3 秒钩子、分镜节奏（0-3s/3-10s/10-30s/结尾）与发布要点。中文，结构化 Markdown。',
      user: `主题：${topic}${requirementClause(input)}`,
      maxTokens: 1800,
    })
    return { kind: 'short-video-plan', title: `短视频规划：${topic.slice(0, 30)}`, content: reply.trim(), format: 'markdown' }
  },
  'oral-script': async (input, ctx) => {
    const topic = requireTopic(input)
    const reply = await ctx.llm.complete({
      system: '你是短视频口播稿编剧。写成可直接念的逐字稿：开头 3 秒抓人、口语化短句、有节奏停顿提示、结尾行动号召；并给出 3 个标题候选。中文。',
      user: `主题 / 素材：${topic}${requirementClause(input)}`,
      maxTokens: 1800,
    })
    return { kind: 'oral-script', title: `口播稿：${topic.slice(0, 30)}`, content: reply.trim(), format: 'text' }
  },
  'media-copywrite': async (input, ctx) => {
    const topic = requireTopic(input)
    const reply = await ctx.llm.complete({
      system: '你是社媒文案编辑。把素材改写成适合短视频 / 小红书 / 公众号发布的文案，给出 3 个风格版本（直给、故事感、清单感），带话题标签。中文。',
      user: `素材：${topic}${requirementClause(input)}`,
      maxTokens: 1800,
    })
    return { kind: 'media-copywrite', title: `文案：${topic.slice(0, 30)}`, content: reply.trim(), format: 'markdown' }
  },
  'article-video': async (input, ctx) => {
    const topic = requireTopic(input)
    const reply = await ctx.llm.complete({
      system: '你是公众号作者。写一篇完整的公众号文章，输出 JSON：{"markdown":"完整 Markdown 正文","html":"可选 HTML 正文"}。正文 800-1500 字，有标题与小节。',
      user: `主题：${topic}${requirementClause(input)}`,
      maxTokens: 3000,
    })
    const parsed = parseArticleReply(reply)
    return {
      kind: 'article-video', title: `公众号文章：${topic.slice(0, 30)}`, content: parsed.markdown, format: 'markdown',
      meta: { html: parsed.html },
    }
  },
  'novel-evaluate': async (input, ctx) => {
    const topic = requireTopic(input)
    const reply = await ctx.llm.complete({
      system: '你是网文主编。从开篇吸引力、人物、冲突、节奏、爽点 / 钩子五个维度给故事打分（满分 10），列出具体问题与可执行改进建议，最后给出是否值得继续写的结论。中文。',
      user: `待评估的故事 / 小说：\n${topic}${requirementClause(input)}`,
      maxTokens: 2000,
    })
    return { kind: 'novel-evaluate', title: `故事评估：${topic.slice(0, 30)}`, content: reply.trim(), format: 'markdown' }
  },
  'publish-review': async (input, ctx) => {
    const topic = requireTopic(input)
    const reply = await ctx.llm.complete({
      system: '你是内容合规与编辑审核员。检查给定文案的：合规风险（广告法极限词、医疗 / 金融承诺、敏感表述）、错别字与语病、标题吸引力、行动号召，逐条给出位置与修改建议。中文，结构化 Markdown。',
      user: `待审阅文案：\n${topic}${requirementClause(input)}`,
      maxTokens: 1800,
    })
    return { kind: 'publish-review', title: `发布前审阅：${topic.slice(0, 30)}`, content: reply.trim(), format: 'markdown' }
  },
}
