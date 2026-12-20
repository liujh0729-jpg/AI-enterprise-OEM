/**
 * 会议 AI 助手：把会议转写整理成纪要，并导出为 Word 文档。
 *
 * 只做文本处理：录音与转写在客户端完成，转写文本经会议入口送入。
 * 模型调用走宿主模型网关（{@link LlmRunner}），不接触任何密钥；
 * Word 由本插件既有的 docx 生成器产出，不引入新依赖。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/meeting/assistant
 */
import type { LlmRunner } from '../llm.ts'
import { buildDocx, paragraphsFromMarkdown } from '../daily/public.ts'

/** 单次送入模型的转写上限；更长的会议先截断并保留开头与结尾。 */
export const TRANSCRIPT_MAX_CHARS = 24_000
/** 保存的纪要正文上限。 */
export const MINUTES_MAX_CHARS = 60_000

export type MinutesErrorCode = 'meeting.minutes-empty' | 'meeting.minutes-too-large' | 'meeting.minutes-no-entry'

/** 纪要域的结构化失败：路由按 code 分支，界面不解析文案。 */
export class MinutesError extends Error {
  constructor (readonly code: MinutesErrorCode, message: string, readonly status = 400) {
    super(message)
    this.name = 'MinutesError'
  }
}

/** 一条会议纪要：由转写 + 标题 + 类型生成。 */
export interface MeetingMinutes {
  id: string
  meetingId: string
  title: string
  /** 生成时间（毫秒）。 */
  createdAt: number
  /** 纪要正文（Markdown）。 */
  markdown: string
  /** 转写字数（仅统计，不保存原文）。 */
  transcriptChars: number
}

export interface MinutesInput {
  /** 会议 id；主持人侧可省略。 */
  meetingId?: string
  title?: string
  type?: string
  /** 会议转写文本（必填）。 */
  transcript: string
}

export interface MinutesDeps {
  llm: Pick<LlmRunner, 'complete'>
  now?(): number
  newId?(): string
}

/** 提示词：要求结构化输出，禁止编造转写里没有的内容。 */
const SYSTEM_PROMPT = [
  '你是专业的会议纪要助手。根据给定的会议转写，输出 Markdown 格式的会议纪要，必须包含：',
  '1. 一级标题「# 会议纪要」；',
  '2. 「## 概要」：2-3 句说明会议主题与结论；',
  '3. 「## 关键讨论」：按议题分条，每条注明发言要点；',
  '4. 「## 决议事项」：已明确决定的事项列表；',
  '5. 「## 待办事项」：表格（负责人 | 事项 | 期限），信息不足填“未指定”；',
  '6. 「## 风险与未决问题」。',
  '只依据转写内容，不得编造；转写含糊处标注「（不清晰）」。使用转写本身的语言。',
].join('\n')

/** 超长转写保留首尾：开头常含议程，结尾常含决定与待办。 */
export function clipTranscript (text: string, max = TRANSCRIPT_MAX_CHARS): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.6)
  const tail = max - head
  return `${text.slice(0, head)}\n\n…（中间省略 ${text.length - max} 字）…\n\n${text.slice(text.length - tail)}`
}

/** Markdown 标题与摘要行：用于列表展示。 */
function summaryOf (markdown: string): string {
  const line = markdown.split('\n').map(item => item.trim()).find(item => item && !item.startsWith('#'))
  return (line ?? '').slice(0, 120)
}

export class MeetingAssistant {
  private readonly items = new Map<string, MeetingMinutes>()
  private readonly now: () => number
  private readonly newId: () => string

  constructor (private readonly deps: MinutesDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.newId = deps.newId ?? (() => Math.random().toString(16).slice(2, 18))
  }

  dispose (): void {
    this.items.clear()
  }

  list (): Array<MeetingMinutes & { summary: string }> {
    return [...this.items.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(item => ({ ...item, summary: summaryOf(item.markdown) }))
  }

  get (id: unknown): MeetingMinutes | null {
    const key = typeof id === 'string' ? id : ''
    const item = key ? this.items.get(key) : undefined
    return item ? { ...item } : null
  }

  remove (id: unknown): { ok: true } {
    const key = typeof id === 'string' ? id : ''
    if (!key || !this.items.delete(key)) throw new MinutesError('meeting.minutes-no-entry', '纪要不存在', 404)
    return { ok: true }
  }

  /** 用模型从转写生成纪要；空转写、超长文本给出可行动错误。 */
  async generate (input: MinutesInput): Promise<MeetingMinutes> {
    const transcript = typeof input.transcript === 'string' ? input.transcript.trim() : ''
    if (!transcript) throw new MinutesError('meeting.minutes-empty', '转写为空：请先在会议中开启录音并完成转写', 400)
    if (transcript.length > 2_000_000) throw new MinutesError('meeting.minutes-too-large', '转写过长：请分段生成纪要', 413)
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 80) : '会议纪要'
    const type = typeof input.type === 'string' ? input.type : ''
    const markdown = await this.deps.llm.complete({
      system: SYSTEM_PROMPT,
      user: [
        `会议标题：${title}`,
        type ? `会议类型：${type}` : '',
        '会议转写：',
        clipTranscript(transcript),
      ].filter(Boolean).join('\n'),
      maxTokens: 4000,
    })
    const clean = markdown.trim().slice(0, MINUTES_MAX_CHARS)
    if (!clean) throw new MinutesError('meeting.minutes-empty', '模型没有返回内容，请换用其它模型后重试', 502)
    const minutes: MeetingMinutes = {
      id: this.newId(),
      meetingId: typeof input.meetingId === 'string' ? input.meetingId.slice(0, 64) : '',
      title,
      createdAt: this.now(),
      markdown: clean,
      transcriptChars: transcript.length,
    }
    this.items.set(minutes.id, minutes)
    return { ...minutes }
  }

  /** 导出为 Word（DOCX）字节；文件名由标题与日期组成。 */
  exportWord (id: unknown): { filename: string; bytes: Buffer } {
    const item = this.get(id)
    if (!item) throw new MinutesError('meeting.minutes-no-entry', '纪要不存在', 404)
    const paragraphs = paragraphsFromMarkdown(item.markdown)
    const bytes = buildDocx(paragraphs, item.title)
    const stamp = new Date(item.createdAt).toISOString().slice(0, 10)
    const safe = item.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 40)
    return { filename: `${safe}-${stamp}.docx`, bytes: Buffer.from(bytes) }
  }
}
