/**
 * 公众号/财经长文写作规范：字数与段落、标题、结构、用词与合规自检。
 *
 * 熔炼自 weixin-article-writer 的写作方法（推断纪律、五条品质底线、财新风格），
 * 全部为本机规则；不联网、不调用外部服务，成文仍由 AWBotDSH 宿主模型完成。
 */

export interface ArticleDraft {
  title: string
  /** Markdown 正文（含 ## 小标题）。 */
  body: string
}

export interface ArticleIssue {
  kind: string
  severity: 'error' | 'warning' | 'info'
  detail: string
  /** 命中的原文片段。 */
  excerpt?: string
}

export interface ArticleReport {
  words: number
  paragraphs: number
  longestParagraph: number
  subtitleCount: number
  titleOk: boolean
  issues: ArticleIssue[]
  score: number
}

/** 字数硬上限（约 15 分钟阅读）。 */
export const ARTICLE_MAX_WORDS = 4000
/** 单段建议上限。 */
const PARAGRAPH_MAX = 150
/** 情绪化/流量化标题与正文用词。 */
const HYPE = ['震惊', '重磅', '爆发', '碾压', '炸裂', '风口', '暴跌', '暴涨', '史诗级', '颠覆', '必看', '一文看懂']
/** 空洞 AI 味表达。 */
const EMPTY_PHRASES = ['值得注意的是', '综上所述', '总的来说', '不难发现', '毋庸置疑', '众所周知', '在这个时代']
/** 投资建议红线。 */
const ADVICE = ['建议买入', '建议卖出', '强烈推荐', '稳赚', '必涨', '抄底', '目标价']

function wordsOf(text: string): number {
  const latin = text.match(/[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g)?.length ?? 0
  const cjk = text.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g)?.length ?? 0
  return latin + cjk
}

/** 正文段落（去掉标题、表格、引用与空行）；单换行不算分段，段落以空行或标题分隔。 */
function paragraphsOf(body: string): string[] {
  const out: string[] = []
  let buffer: string[] = []
  const flush = (): void => {
    const text = buffer.join('\n').trim()
    buffer = []
    if (text && !text.split('\n').every(line => /^\|/.test(line.trim()))) out.push(text)
  }
  for (const line of body.split('\n')) {
    if (/^#{1,6}\s/.test(line)) { flush(); continue }
    if (!line.trim()) { flush(); continue }
    buffer.push(line)
  }
  flush()
  return out
}

/** 标题是否是总结全文核心判断的完整陈述句。 */
export function judgeTitle(title: string): { ok: boolean; reason: string } {
  const value = title.trim()
  if (!value) return { ok: false, reason: '标题为空' }
  const hype = HYPE.find(word => value.includes(word))
  if (hype) return { ok: false, reason: `含流量化用词「${hype}」` }
  if (/[？?]$/.test(value)) return { ok: false, reason: '设问式标题没有给出判断' }
  if (ADVICE.some(word => value.includes(word))) return { ok: false, reason: '标题带投资建议意味' }
  if (value.length > 30) return { ok: false, reason: `标题 ${value.length} 字，手机端会截断（建议 ≤30）` }
  return { ok: true, reason: '标题为陈述句' }
}

/** 小标题是否是概括整节的完整判断句（而不是话题标签或设问）。 */
export function judgeSubtitle(text: string): { ok: boolean; reason: string } {
  const value = text.trim()
  if (!value) return { ok: false, reason: '小标题为空' }
  if (/[？?]$/.test(value)) return { ok: false, reason: '设问式小标题没有结论' }
  if (value.length < 6) return { ok: false, reason: '小标题太短，像话题标签' }
  if (!/[，。：；、,.]/.test(value) && value.length < 12) return { ok: false, reason: '小标题像短语而不是判断句' }
  return { ok: true, reason: '小标题是判断句' }
}

/**
 * 审查公众号长文：字数、段落、标题、小标题、用词与合规。
 * @param draft - 标题与 Markdown 正文。
 * @returns 统计、问题清单与 0-100 评分。
 */
export function reviewArticle(draft: ArticleDraft): ArticleReport {
  const title = judgeTitle(draft.title)
  const paragraphs = paragraphsOf(draft.body)
  const words = wordsOf(draft.body)
  const issues: ArticleIssue[] = []
  if (!title.ok) issues.push({ kind: '标题', severity: 'error', detail: title.reason, excerpt: draft.title })
  const subtitles = [...draft.body.matchAll(/^##\s+(.+)$/gm)].map(match => match[1] ?? '')
  if (subtitles.length !== 2) issues.push({ kind: '小标题', severity: 'warning', detail: `应有恰好 2 个 ## 小标题，当前 ${subtitles.length} 个` })
  for (const subtitle of subtitles) {
    const judged = judgeSubtitle(subtitle)
    if (!judged.ok) issues.push({ kind: '小标题', severity: 'warning', detail: judged.reason, excerpt: subtitle })
  }
  if (words > ARTICLE_MAX_WORDS) issues.push({ kind: '字数', severity: 'error', detail: `${words} 字，超过 ${ARTICLE_MAX_WORDS} 字上限` })
  const longest = paragraphs.reduce((max, item) => Math.max(max, wordsOf(item)), 0)
  if (longest > PARAGRAPH_MAX) issues.push({ kind: '段落', severity: 'warning', detail: `最长一段 ${longest} 字，手机端建议 ≤${PARAGRAPH_MAX}` })
  for (const phrase of EMPTY_PHRASES) {
    if (draft.body.includes(phrase)) issues.push({ kind: 'AI 味', severity: 'warning', detail: `空洞表达「${phrase}」`, excerpt: phrase })
  }
  for (const word of HYPE) {
    if (draft.body.includes(word)) issues.push({ kind: '情绪化用词', severity: 'warning', detail: `正文含「${word}」，改用数据陈述`, excerpt: word })
  }
  for (const word of ADVICE) {
    if (draft.body.includes(word)) issues.push({ kind: '合规', severity: 'error', detail: `疑似投资建议「${word}」`, excerpt: word })
  }
  if (!/\d/.test(draft.body)) issues.push({ kind: '数据', severity: 'info', detail: '正文没有数字：财经文章应以数据支撑判断' })
  if (!/来源|据[^，。]{2,20}(?:数据|报告|公告)/.test(draft.body)) issues.push({ kind: '来源', severity: 'info', detail: '未见数据来源说明' })
  const deductions = issues.reduce((sum, issue) => sum + (issue.severity === 'error' ? 20 : issue.severity === 'warning' ? 6 : 1), 0)
  return {
    words,
    paragraphs: paragraphs.length,
    longestParagraph: longest,
    subtitleCount: subtitles.length,
    titleOk: title.ok,
    issues,
    score: Math.max(0, 100 - deductions),
  }
}

/**
 * 写作规范提示词：供 AI Word 的写作指令使用，含结构、语体、推断纪律与自检。
 * @param topic - 选题。
 * @param angle - 已确认的角度。
 * @returns 可直接作为 instruction 的中文提示词。
 */
export function articlePrompt(topic: string, angle = ''): string {
  return [
    `请写一篇公众号财经长文，选题：${topic}${angle ? `；角度：${angle}` : ''}。`,
    '硬性要求：',
    `1. 不超过 ${ARTICLE_MAX_WORDS} 字；手机端阅读，每段 ≤150 字，每 3 段至少一个短段。`,
    '2. 首行 `# 大标题`：必须是总结全文核心判断的完整陈述句，严肃财经媒体风格，不用设问、流量体、情绪化词汇或投资建议。',
    '3. 恰好 2 个 `## 小标题`，每个都是概括整节的完整判断句，禁止编号式标题。',
    '4. 开篇 50 字内必须有抓手：事实切入、反常识数据或细节特写，且基于可溯源事实。',
    '5. 每个数据服务于一个判断，不写“裸数据”；关键数据注明口径与来源。',
    '6. 推断纪律：因果要给机制；外推要声明边界；类比只帮助理解不作论据；并置不等于关联；归因区分已确认与可能。',
    '7. 语体冷静克制、正式书面，不用口语化和网络化表达；不做投资建议，不传内幕。',
    '8. 去 AI 味：不用“值得注意的是/综上所述/众所周知”等套话，不用空洞排比与强行升华。',
    '9. 收束用数据或事实闭环，不强求升华。',
  ].join('\n')
}
