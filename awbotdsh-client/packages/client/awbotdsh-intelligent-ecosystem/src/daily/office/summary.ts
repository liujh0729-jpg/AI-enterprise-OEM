/**
 * 长文摘要引擎：分块、长度预算、格式模板与关键信息抽取。
 *
 * 纯本机规则负责“怎么切、要多少字、什么格式、哪些句子重要”，
 * 真正成文由 AWBotDSH 宿主模型网关完成（见 DailyService.summarize）。
 * 不依赖任何外部服务或密钥。
 */

export type SummaryFormat =
  | 'bullets' | 'tldr' | 'takeaways' | 'action-items' | 'executive' | 'meeting'
  | 'email' | 'thread' | 'chapter' | 'eli5' | 'progressive'

export interface SummaryRequest {
  text: string
  format?: SummaryFormat
  /** 目标字数；省略时按格式默认。 */
  length?: number
  /** 目标语言，默认中文。 */
  language?: string
  /** 重点提示，如“关注风险与数字”。 */
  focus?: string
}

export interface SummaryChunk {
  index: number
  text: string
  words: number
}

export interface SummaryPlan {
  format: SummaryFormat
  /** 自动识别时说明依据。 */
  detectedBy: string
  chunked: boolean
  chunks: SummaryChunk[]
  targetWords: number
  outline: string[]
  prompt: string
  /** 原文与前若干条要点，便于界面预览。 */
  stats: { originalChars: number; originalWords: number; sentences: number; paragraphs: number }
}

const MAX_INPUT = 2_000_000
/** 单块送给模型的字符上限（与会议纪要同级，保证上下文可控）。 */
const CHUNK_CHARS = 12_000

/** 各格式的默认目标字数。 */
const DEFAULT_LENGTH: Record<SummaryFormat, number> = {
  bullets: 160, tldr: 50, takeaways: 180, 'action-items': 120, executive: 260,
  meeting: 300, email: 120, thread: 180, chapter: 240, eli5: 150, progressive: 300,
}

/** 格式的写作要求，拼进提示词。 */
const FORMAT_RULES: Record<SummaryFormat, string> = {
  bullets: '用 3-7 条要点，每条一句话；先结论后细节。',
  tldr: '一到两句话，最多 50 字，直给结论，不铺垫。',
  takeaways: '按重要性排序，最多 5 条“必须知道”的洞察；最后一句给底线结论。',
  'action-items': '只列待办：每项写清任务、负责人（文中提到时）、截止时间（文中提到时）；文末汇总提到的日期与人名。没有待办就如实说明。',
  executive: '正式商业摘要：概览、关键发现、影响、建议四部分，语言克制。',
  meeting: '会议纪要：主题、参会人、讨论要点、决议、待办（负责人/截止）、下一步。',
  email: '邮件摘要：目的、关键点、需要我做什么、紧急程度（高/中/低）。',
  thread: '对话摘要：主题、关键观点、共识、未决问题、结果。',
  chapter: '章节摘要：主题、2-3 句梗概、主要情节或论点、值得记住的细节、反复出现的主题。',
  eli5: '像讲给完全不懂的人：日常词汇、一个贴切的类比、最后一句话总结。',
  progressive: '一次给三档：一句 TL;DR、三条短要点、一段中等长度摘要。',
}

function wordsOf(text: string): number {
  const latin = text.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g)?.length ?? 0
  const cjk = text.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g)?.length ?? 0
  return latin + cjk
}

function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[。！？!?；;])\s*|(?<=[.!?])\s+(?=[A-Z0-9])|\n+/)
    .map(item => item.trim())
    .filter(Boolean)
}

function paragraphsOf(text: string): string[] {
  return text.split(/\n{2,}/).map(item => item.trim()).filter(Boolean)
}

/** 按内容特征自动选格式：用户没指定时使用。 */
export function detectSummaryFormat(text: string): { format: SummaryFormat; reason: string } {
  const words = wordsOf(text)
  if (/^(发件人|from)\s*[:：]|^(主题|subject)\s*[:：]/im.test(text)) return { format: 'email', reason: '检测到邮件头' }
  if (/(参会|出席|与会|议程|会议|发言人\s*[:：]|\[?\d{1,2}:\d{2}\]?)/m.test(text)) return { format: 'meeting', reason: '检测到会议/发言记录特征' }
  if (/(第[一二三四五六七八九十\d]+章|chapter\s+\d+)/i.test(text)) return { format: 'chapter', reason: '检测到章节结构' }
  if (words < 100) return { format: 'tldr', reason: '文本很短（少于 100 词）' }
  if (/(需要|请于|务必|TODO|待办|负责人|deadline|action item)/i.test(text) && words < 1500) return { format: 'action-items', reason: '检测到任务与截止时间' }
  if (/(第[一二三四五六七八九十\d]+章|chapter\s+\d+)/i.test(text)) return { format: 'chapter', reason: '检测到章节结构' }
  const turns = (text.match(/(用户|user|assistant|助手|甲方|乙方)\s*[:：]/gi) ?? []).length
  if (turns >= 4) return { format: 'thread', reason: '检测到多轮对话' }
  if (words > 1200) return { format: 'executive', reason: '长文（超过 1200 词）' }
  return { format: 'bullets', reason: '通用文本' }
}

/**
 * 把长文切成有界的块：优先按段落边界，单段过长再按句子切。
 * @param text - 原文。
 * @param maxChars - 单块字符上限。
 */
export function chunkText(text: string, maxChars = CHUNK_CHARS): SummaryChunk[] {
  const chunks: SummaryChunk[] = []
  let buffer = ''
  const flush = (): void => {
    if (!buffer.trim()) return
    chunks.push({ index: chunks.length, text: buffer.trim(), words: wordsOf(buffer) })
    buffer = ''
  }
  for (const paragraph of paragraphsOf(text)) {
    if (paragraph.length > maxChars) {
      flush()
      let piece = ''
      for (const sentence of sentencesOf(paragraph)) {
        if (piece.length + sentence.length > maxChars) {
          buffer = piece
          flush()
          piece = ''
        }
        piece += sentence
      }
      buffer = piece
      flush()
      continue
    }
    if (buffer.length + paragraph.length + 2 > maxChars) flush()
    buffer += (buffer ? '\n\n' : '') + paragraph
  }
  flush()
  return chunks
}

/**
 * 制定摘要计划：自动识别格式、分块、给出目标字数与提示词。
 * @param request - 文本、格式、长度、语言与重点。
 * @returns 提示词、分块与统计；文本为空时抛错。
 */
export function planSummary(request: SummaryRequest): SummaryPlan {
  const raw = request.text
  if (!raw.trim()) throw new Error('请先粘贴或选择要摘要的内容')
  const text = raw.length > MAX_INPUT ? raw.slice(0, MAX_INPUT) : raw
  const detected = request.format ? { format: request.format, reason: '用户指定' } : detectSummaryFormat(text)
  const format = detected.format
  const targetWords = Math.max(20, Math.min(4000, Math.floor(Number(request.length) || DEFAULT_LENGTH[format])))
  const chunks = chunkText(text)
  const sentences = sentencesOf(text)
  const outline = paragraphsOf(text)
    .flatMap(paragraph => paragraph.split('\n'))
    .filter(line => /^#{1,6}\s|^[一二三四五六七八九十]+、|^\d+[.、]/.test(line))
    .slice(0, 12)
    .map(line => line.replace(/^#{1,6}\s*/, '').trim().slice(0, 60))
    .filter(Boolean)
  const language = (request.language?.trim()) || '中文'
  const focus = (request.focus ?? '').trim()
  const prompt = [
    `你是文字编辑。请用${language}总结下面的内容，只依据原文，不编造。`,
    `格式要求：${FORMAT_RULES[format]}`,
    `目标长度：约 ${targetWords} 字（允许 ±20%）。`,
    focus ? `重点关注：${focus}。` : '',
    outline.length ? `原文结构：${outline.join(' / ')}` : '',
    '保留原文中的人名、数字、日期与结论；去掉重复和客套。',
    chunks.length > 1
      ? `原文较长，已分 ${chunks.length} 块；请先综合各块，再输出一份完整摘要（不要逐块罗列）。`
      : '',
    '',
    '原文：',
    text,
  ].filter(Boolean).join('\n')
  return {
    format,
    detectedBy: detected.reason,
    chunked: chunks.length > 1,
    chunks,
    targetWords,
    outline,
    prompt,
    stats: { originalChars: text.length, originalWords: wordsOf(text), sentences: sentences.length, paragraphs: paragraphsOf(text).length },
  }
}
