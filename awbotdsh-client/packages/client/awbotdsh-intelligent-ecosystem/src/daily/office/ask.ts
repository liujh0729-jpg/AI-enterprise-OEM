/**
 * 跨文档问答：先复用办公文档库全文检索取证，再让模型只依据取证片段回答并带引用。
 * 模型输出经过严格收口：引用编号必须对应真实命中，否则丢弃该条引用。
 */
import type { LlmRunner } from '../../llm.ts'
import type { OfficeSearchHit } from './search.ts'

export const OFFICE_ASK_PROMPT = [
  '你是办公文档助手。只能依据「取证片段」回答，不得使用片段之外的知识，也不得编造来源。',
  '输出 JSON 对象：{"answer":"中文回答","citations":[1,2]}。',
  '规则：',
  '1. citations 只能使用片段前给出的编号；每条结论都要能落到某个编号，无依据的编号不要写。',
  '2. 证据不足时 answer 明确说明缺少什么，并给出最接近的片段编号或空数组。',
  '3. 涉及数字、日期、名称时逐字照抄片段，不做换算或推断。',
  '4. 不要输出 Markdown 代码块或 JSON 以外的解释。',
].join('\n')

export interface OfficeAskSource extends OfficeSearchHit {
  /** 在本次取证中的编号（1 起），也是模型引用的编号。 */
  ref: number
  /** 送入模型的证据正文（已截断）。 */
  excerpt: string
}

export interface OfficeAskResult {
  question: string
  answer: string
  citations: Array<{ ref: number; kind: string; id: number; title: string; location: string }>
  sources: OfficeAskSource[]
  /** 取证的命中总数（可能大于 sources 长度）。 */
  matched: number
}

const MAX_EXCERPT = 1200
const MAX_SOURCES = 8

function compact (text: string, max: number): string {
  const value = text.replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/**
 * 依据检索命中回答问题。
 * @param llm - 文本模型执行器；未配置模型时抛出可行动错误。
 * @param question - 用户问题。
 * @param hits - 检索结果（已按相关度排序），只取前 {@link MAX_SOURCES} 条作为取证。
 * @param matched - 检索命中的总数，用于在结果里说明取证覆盖率。
 * @returns 回答、经校验的引用与取证来源。
 */
export async function askOfficeDocuments (
  llm: LlmRunner,
  question: string,
  hits: OfficeSearchHit[],
  matched: number,
): Promise<OfficeAskResult> {
  const query = question.trim()
  if (!query) throw new Error('question 不能为空')
  const sources: OfficeAskSource[] = hits.slice(0, MAX_SOURCES).map((hit, index) => ({
    ...hit,
    ref: index + 1,
    excerpt: compact(hit.text || hit.snippet, MAX_EXCERPT),
  }))
  if (!sources.length) {
    return { question: query, answer: '本机文档库里没有找到与该问题相关的片段。', citations: [], sources: [], matched }
  }
  const evidence = sources
    .map(source => `[${source.ref}] ${source.kind}#${source.id}「${source.title}」·${source.location}\n${source.excerpt}`)
    .join('\n\n')
  const reply = await llm.complete({
    system: OFFICE_ASK_PROMPT,
    user: `问题：${query}\n\n取证片段：\n${evidence}`,
    maxTokens: 1600,
  })
  const parsed = parseAskReply(reply)
  const byRef = new Map(sources.map(source => [source.ref, source]))
  const citations = parsed.citations
    .map(ref => byRef.get(ref))
    .filter((source): source is OfficeAskSource => Boolean(source))
    .map(source => ({ ref: source.ref, kind: source.kind, id: source.id, title: source.title, location: source.location }))
  return { question: query, answer: parsed.answer, citations, sources, matched }
}

/** 解析模型回复：容忍代码块；结构不合法时抛错，不猜测字段。 */
export function parseAskReply (reply: string): { answer: string; citations: number[] } {
  const raw = reply.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型没有返回 JSON 回答')
  let value: unknown
  try {
    value = JSON.parse(raw.slice(start, end + 1))
  } catch {
    throw new Error('模型返回的 JSON 无法解析')
  }
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const answer = typeof record.answer === 'string' ? record.answer.trim() : ''
  if (!answer) throw new Error('模型回答为空')
  const citations = Array.isArray(record.citations)
    ? [...new Set(record.citations
      .map(item => Math.floor(Number(item)))
      .filter(item => Number.isFinite(item) && item > 0))]
    : []
  return { answer, citations }
}
