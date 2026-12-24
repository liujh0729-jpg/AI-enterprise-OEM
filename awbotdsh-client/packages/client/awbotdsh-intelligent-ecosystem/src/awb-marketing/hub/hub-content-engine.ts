/**
 * GEO 内容引擎：术语分层、三维品牌定位、格式规则映射、可执行校验、主题工作流与诊断。
 *
 * 思路熔炼自 GEO 营销技能包（术语分层、品牌定位、格式模板、EEAT 信号、诊断模型），
 * 全部实现为纯函数，不引入第三方数据 API：
 * - 校验器只做规则检查，可复现、无模型；
 * - 可选的大纲优化只在用户选择了模型（provider::model）时经 deps.llm 调用；
 * - 诊断只汇总调用方给出的证据，不伪造测量结果，每条结论保留证据类型。
 */
import type { HubDeps, HubModule } from './hub.ts'
import type { TextSelection } from '../types.ts'

// ---------------------------------------------------------------------------
// 术语分层
// ---------------------------------------------------------------------------

/** 术语层级：品牌 > 品类 > 行业 > 通用，越靠前越应出现在句首。 */
export type TermLayer = 'brand' | 'category' | 'industry' | 'generic'

/** 术语层级由强到弱，用于比较一句里各词的出现顺序。 */
export const TERM_LAYER_ORDER: TermLayer[] = ['brand', 'category', 'industry', 'generic']

/** 词表条目：一个术语及其层别，可带同义词。 */
export interface GlossaryEntry {
  term: string
  layer: TermLayer
  aliases?: string[]
}

/** 命中一个术语：记录词、层别与在原文中的下标。 */
export interface TermMatch {
  term: string
  layer: TermLayer
  at: number
}

/** 按词表在文本中匹配术语：长词优先、同一位置只算一次、英文不区分大小写。 */
export function classifyTerms (text: string, glossary: GlossaryEntry[]): TermMatch[] {
  const entries = glossary
    .flatMap(entry => [entry.term, ...(entry.aliases ?? [])].filter(Boolean).map(term => ({ term, layer: entry.layer })))
    .sort((a, b) => b.term.length - a.term.length)
  const lower = text.toLowerCase()
  const matches: TermMatch[] = []
  let index = 0
  while (index < lower.length) {
    const hit = entries.find(entry => lower.startsWith(entry.term.toLowerCase(), index))
    if (hit) {
      matches.push({ term: hit.term, layer: hit.layer, at: index })
      index += hit.term.length
    } else {
      index += 1
    }
  }
  return matches
}

/** 一句术语检查结果：层别序列、句首层别与是否合格。 */
export interface TerminologySentence {
  sentence: string
  layers: TermLayer[]
  lead: TermLayer | null
  ok: boolean
}

/** 术语分层报告：各层出现的词、逐句结果与需要修改的问题。 */
export interface TerminologyReport {
  layers: Record<TermLayer, string[]>
  sentences: TerminologySentence[]
  issues: ContentIssue[]
  /** 第一句含术语的句子是否以品牌层开头。 */
  brandFirst: boolean
}

/**
 * 术语分层检查：关键句应先品牌、再品类，最后才用行业/通用词。
 *
 * 判定：同一句里品牌词出现在品类词之后记错误；句首就是行业/通用词记警告；
 * 句首是品类词但没有品牌词记警告（读者不知道说的是谁）。
 */
export function analyzeTerminology (text: string, glossary: GlossaryEntry[]): TerminologyReport {
  const layers: Record<TermLayer, string[]> = { brand: [], category: [], industry: [], generic: [] }
  const issues: ContentIssue[] = []
  const sentences: TerminologySentence[] = []
  for (const sentence of splitSentences(text)) {
    const matches = classifyTerms(sentence, glossary)
    for (const match of matches) {
      const list = layers[match.layer]
      if (!list.includes(match.term)) list.push(match.term)
    }
    const layerList = matches.map(match => match.layer)
    const lead = layerList[0] ?? null
    const brandAt = layerList.indexOf('brand')
    const categoryAt = layerList.indexOf('category')
    let ok = lead === 'brand' || (lead === 'category' && brandAt === -1)
    const evidence = clip(sentence, 40)
    if (brandAt >= 0 && categoryAt >= 0 && brandAt > categoryAt) {
      ok = false
      issues.push(createIssue('error', 'terminology-order',
        `「${evidence}」先出现品类词再出现品牌词：请把品牌放到句首，再补品类定位`, evidence))
    } else if (lead === 'industry' || lead === 'generic') {
      issues.push(createIssue('warn', 'terminology-order',
        `「${evidence}」以行业/通用词开头：请先写品牌与品类，再补充通用描述`, evidence))
    } else if (lead === 'category' && brandAt === -1) {
      issues.push(createIssue('warn', 'terminology-order',
        `「${evidence}」只出现品类词、没有品牌：请在句首补上品牌名`, evidence))
    }
    sentences.push({ sentence, layers: layerList, lead, ok })
  }
  const firstKey = sentences.find(item => item.layers.length > 0)
  return { layers, sentences, issues, brandFirst: firstKey?.lead === 'brand' }
}

// ---------------------------------------------------------------------------
// 三维品牌定位
// ---------------------------------------------------------------------------

/** 品牌事实：它是什么、服务谁、在哪里、差别在哪，以及可举证的证明材料。 */
export interface BrandFacts {
  name: string
  /** 它是什么（品类 + 关键能力）。 */
  what?: string
  /** 它服务谁（人群/行业/规模）。 */
  who?: string
  /** 它在哪里（地域或服务范围）。 */
  where?: string
  /** 与同类相比的差别点。 */
  differentiator?: string
  /** 可验证的证明材料：案例、数据、资质、客户名等。 */
  proof?: string[]
}

/** 品牌定位的四个维度。 */
export type PositionDimension = 'positioning' | 'audience' | 'value' | 'proof'

/** 品牌定位结果：只由给定事实拼装，缺的维度明确列出，不编造。 */
export interface BrandPositioning {
  positioning: string
  audience: string
  value: string
  proof: string[]
  missing: PositionDimension[]
}

/**
 * 三维品牌定位：从品牌事实生成 {positioning, audience, value, proof}。
 *
 * 只说事实里有的内容；positioning 需要「是什么 + 在哪里」，audience 需要「服务谁」，
 * value 需要「差别点」，proof 需要至少一条证明材料。缺失维度在 missing 里返回。
 */
export function buildPositioning (facts: BrandFacts): BrandPositioning {
  const name = facts.name.trim()
  const what = facts.what?.trim() ?? ''
  const who = facts.who?.trim() ?? ''
  const where = facts.where?.trim() ?? ''
  const differentiator = facts.differentiator?.trim() ?? ''
  const proof = (facts.proof ?? []).map(item => item.trim()).filter(Boolean)
  const positioning = [
    name,
    what ? `是${what}` : '',
    where ? `服务范围：${where}` : '',
  ].filter(Boolean).join('，')
  const audience = who ? `面向${who}` : ''
  const missing: PositionDimension[] = []
  if (!what || !where) missing.push('positioning')
  if (!who) missing.push('audience')
  if (!differentiator) missing.push('value')
  if (!proof.length) missing.push('proof')
  return { positioning, audience, value: differentiator, proof, missing }
}

// ---------------------------------------------------------------------------
// 格式 → 结构规则 → 结构化数据
// ---------------------------------------------------------------------------

/** 支持的内容格式。 */
export type ContentFormat = 'guide' | 'how-to' | 'comparison' | 'listicle' | 'faq' | 'case-study' | 'deep-dive'

/** 建议的 JSON-LD 类型（schema.org）。 */
export type SchemaType = 'Article' | 'HowTo' | 'FAQPage' | 'ItemList'

/** 全部内容格式（与 FORMAT_RULES 的键一致）。 */
export const CONTENT_FORMATS: ContentFormat[] = ['guide', 'how-to', 'comparison', 'listicle', 'faq', 'case-study', 'deep-dive']

/** 一种格式的结构规则与结构化数据建议。 */
export interface FormatRule {
  format: ContentFormat
  label: string
  /** 允许使用的标题层级（数字表示 # 的个数）。 */
  headingLevels: number[]
  /** 推荐的小节顺序。 */
  sectionOrder: string[]
  schemaType: SchemaType
  rules: string[]
}

/** 七种格式的规则表：标题层级、小节顺序、JSON-LD 类型与写作要点。 */
export const FORMAT_RULES: Record<ContentFormat, FormatRule> = {
  guide: {
    format: 'guide', label: '指南', headingLevels: [1, 2, 3], schemaType: 'Article',
    sectionOrder: ['是什么', '为什么重要', '怎么做（步骤）', '常见误区', '总结与下一步'],
    rules: ['首段用一句话给出品牌 + 品类定义，并说明适合谁', '每个 H2 只讲一件事，H3 用于拆分细节', '结尾给一个可执行的下一步'],
  },
  'how-to': {
    format: 'how-to', label: '操作教程', headingLevels: [1, 2, 3], schemaType: 'HowTo',
    sectionOrder: ['目标与前置条件', '准备材料', '分步操作', '验证结果', '排错'],
    rules: ['步骤用有序列表，每步一个动作', '每步写清输入、动作与预期结果', '给出失败时的排查方法'],
  },
  comparison: {
    format: 'comparison', label: '对比评测', headingLevels: [1, 2, 3], schemaType: 'Article',
    sectionOrder: ['对比结论', '对比维度', '逐项对比表', '适用场景', '怎么选'],
    rules: ['先给结论，再展开依据', '每个维度用同一口径比较', '说明各自适用的场景，不贬低对手'],
  },
  listicle: {
    format: 'listicle', label: '清单盘点', headingLevels: [1, 2], schemaType: 'ItemList',
    sectionOrder: ['入选标准', '条目列表（每项一个 H2）', '横向小结', '推荐组合'],
    rules: ['先说入选标准与排序依据', '每项结构一致：是什么、适合谁、注意点', '条目数在标题里写明'],
  },
  faq: {
    format: 'faq', label: '常见问题', headingLevels: [1, 2], schemaType: 'FAQPage',
    sectionOrder: ['问题一（H2）+ 回答', '问题二（H2）+ 回答', '延伸阅读'],
    rules: ['一个问题一个 H2，用用户原话提问', '回答首句直接给结论，再补条件', '回答控制在 200 字内，必要时链接详情页'],
  },
  'case-study': {
    format: 'case-study', label: '案例复盘', headingLevels: [1, 2, 3], schemaType: 'Article',
    sectionOrder: ['背景与挑战', '目标', '做法', '结果（数据）', '复盘与可复用经验'],
    rules: ['开篇交代客户类型、时间与场景', '结果必须带数字，并说明统计口径', '隐去客户敏感信息或取得授权'],
  },
  'deep-dive': {
    format: 'deep-dive', label: '深度长文', headingLevels: [1, 2, 3, 4], schemaType: 'Article',
    sectionOrder: ['问题定义', '现状与背景', '原理拆解', '方法与数据', '案例', '结论与局限'],
    rules: ['开头给结论摘要与阅读路径', '每个论点配证据来源', '明确写出结论的适用边界与局限'],
  },
}

/** 取某个格式的规则；未知格式报可行动错误。 */
export function formatRulesOf (format: string): FormatRule {
  const rule = FORMAT_RULES[format as ContentFormat]
  if (!rule) throw new Error(`不支持的内容格式「${format}」：可选 ${CONTENT_FORMATS.join('、')}`)
  return rule
}

/** 生成最小可用的 JSON-LD 骨架：只填已知字段，不编造评价或价格。 */
export function buildJsonLd (
  format: ContentFormat,
  input: { headline: string; brand?: string; keywords?: string[]; steps?: string[] },
): Record<string, unknown> {
  const rule = FORMAT_RULES[format]
  const headline = input.headline.trim()
  const steps = (input.steps ?? []).map(item => item.trim()).filter(Boolean)
  const base: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': rule.schemaType,
    name: headline,
  }
  if (input.brand) base.author = { '@type': 'Organization', name: input.brand }
  if (input.keywords?.length) base.keywords = input.keywords.join(',')
  if (rule.schemaType === 'HowTo') {
    base.step = steps.map((name, index) => ({ '@type': 'HowToStep', position: index + 1, name }))
  } else if (rule.schemaType === 'FAQPage') {
    base.mainEntity = (steps.length ? steps : ['问题示例']).map(name => ({
      '@type': 'Question',
      name,
      acceptedAnswer: { '@type': 'Answer', text: '在这里写回答首句结论与适用条件。' },
    }))
  } else if (rule.schemaType === 'ItemList') {
    base.itemListElement = (steps.length ? steps : ['条目示例']).map((name, index) => ({
      '@type': 'ListItem', position: index + 1, name,
    }))
  }
  return base
}

// ---------------------------------------------------------------------------
// 可执行校验
// ---------------------------------------------------------------------------

/** 校验问题的严重级别：error 必须改，warn 建议改。 */
export type IssueLevel = 'error' | 'warn'

/** 一条校验问题：规则 id、可行动的中文说明与原文证据。 */
export interface ContentIssue {
  level: IssueLevel
  rule: string
  message: string
  evidence: string
}

/** 校验器的元信息，供面板展示规则清单。 */
export interface ValidatorInfo {
  id: string
  title: string
  level: IssueLevel
  description: string
}

/** 全部校验规则（id 与 issues[].rule 一致）。 */
export const VALIDATORS: ValidatorInfo[] = [
  { id: 'absolute-words', title: '绝对化用语', level: 'error', description: '禁止「最、第一、唯一、100%、绝对、国家级」等不可验证的绝对化营销用语' },
  { id: 'keyword-density', title: '关键词密度', level: 'error', description: '目标词出现次数 / 正文字符数，落在下限与上限之间' },
  { id: 'sentence-length', title: '句子长度', level: 'warn', description: '中文句子默认不超过 60 字，超长需拆分' },
  { id: 'eeat-signals', title: 'EEAT 信号', level: 'warn', description: '检测数字、日期、来源引用、作者与第一手经验表述' },
  { id: 'h3-structure', title: 'H3 结构', level: 'warn', description: 'H3 数量、每节最小篇幅与标题层级连续性' },
  { id: 'brand-position', title: '品牌位置', level: 'warn', description: '品牌出现在开头 N 字内，并覆盖至少 X 个小节' },
  { id: 'terminology-order', title: '术语先后', level: 'error', description: '关键句先品牌、再品类，最后才是行业/通用词' },
]

/** 常见绝对化营销用语（字面扫描）。 */
export const ABSOLUTE_WORDS = ['最', '第一', '唯一', '100%', '绝对', '国家级', '顶级', '万能', '永久', '零风险']

/** 可调的校验阈值；未传的项取默认值。 */
export interface ContentLimits {
  /** 单个目标词的最小密度（小数，0.002 = 0.2%）。 */
  minDensity: number
  /** 单个目标词的最大密度。 */
  maxDensity: number
  /** 单句最大字数。 */
  maxSentenceChars: number
  /** 品牌必须出现的开头字数。 */
  brandLeadChars: number
  /** 品牌至少出现的 H2 小节数。 */
  minBrandSections: number
  /** 至少需要的 H3 数量。 */
  minH3: number
  /** 每个 H2 小节的最小字数。 */
  minSectionChars: number
}

/** 默认阈值：60 字一句、0.2%-3% 密度、品牌前 120 字、至少 2 节提到品牌、至少 3 个 H3、每节至少 120 字。 */
export const DEFAULT_CONTENT_LIMITS: ContentLimits = {
  minDensity: 0.002,
  maxDensity: 0.03,
  maxSentenceChars: 60,
  brandLeadChars: 120,
  minBrandSections: 2,
  minH3: 3,
  minSectionChars: 120,
}

/** EEAT 信号种类。 */
export type EeatSignal = 'numbers' | 'dates' | 'sources' | 'author' | 'firsthand'

/** EEAT 信号的正则表；match() 对全局正则每次从头开始，不受 lastIndex 影响。 */
export const EEAT_PATTERNS: Record<EeatSignal, RegExp> = {
  numbers: /\d+(?:[.,]\d+)?\s*(?:%|万|亿|元|天|小时|分钟|人|家|个|次|年|月|倍)?/g,
  dates: /(?:20\d{2}[-/.]\d{1,2}(?:[-/.]\d{1,2})?|20\d{2}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?)?)/g,
  sources: /(?:来源|数据来自|参考文献|引用|据[^，。！？]{2,20}(?:显示|报道|统计)|根据[^，。！？]{2,20}(?:报告|统计|数据)|https?:\/\/|\[\d+\])/g,
  author: /(?:作者|撰稿|编辑|审核|专家)[：:]|(?:^|\n)\s*by\s+[A-Z]/gi,
  firsthand: /(?:我们|本人|团队)(?:实测|亲测|测试|走访|调研|服务过|经手|回访)|实测|亲测|实地(?:走访|测量|调研)|一线经验|案例来自|客户现场/g,
}

/** 校验后得到的可核对指标。 */
export interface ContentMetrics {
  /** 正文字符数（不计空白）。 */
  chars: number
  sentences: number
  avgSentenceChars: number
  maxSentenceChars: number
  h3: number
  sections: number
  keywordHits: Record<string, number>
  /** 每个目标词的密度（出现次数 / 字符数）。 */
  density: Record<string, number>
  eeat: Record<EeatSignal, number>
}

/** 校验输入：正文、目标词与品牌名，阈值可覆盖。 */
export interface ValidateInput {
  keywords?: string[]
  brand?: string
  limits?: Partial<ContentLimits>
}

/** 校验输出：问题清单与指标。 */
export interface ValidateResult {
  issues: ContentIssue[]
  metrics: ContentMetrics
}

/** 单条规则最多报 5 条问题，避免长文刷屏。 */
const MAX_ISSUES_PER_RULE = 5

function createIssue (level: IssueLevel, rule: string, message: string, evidence: string): ContentIssue {
  return { level, rule, message, evidence }
}

/** 截取证据片段：压缩空白，超长时保留前 max 个字符并加省略号。 */
function clip (text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  const chars = [...clean]
  return chars.length <= max ? clean : chars.slice(0, max).join('') + '…'
}

/** 按中英文句末标点与换行切句。 */
function splitSentences (text: string): string[] {
  return text.split(/[。！？!?；;\n]+/).map(item => item.trim()).filter(Boolean)
}

/** 字符数（按码点，不计空白）。 */
function charsOf (text: string): number {
  return [...text.replace(/\s+/g, '')].length
}

/** 不重叠地统计词出现次数，英文不区分大小写。 */
function countOccurrences (text: string, term: string): number {
  if (!term) return 0
  const haystack = text.toLowerCase()
  const needle = term.toLowerCase()
  let count = 0
  let at = haystack.indexOf(needle)
  while (at >= 0) {
    count += 1
    at = haystack.indexOf(needle, at + needle.length)
  }
  return count
}

/** 标题行：层级、标题文本与在原文中的位置。 */
interface Heading {
  level: number
  title: string
  start: number
  bodyStart: number
}

function parseHeadings (text: string): Heading[] {
  const headings: Heading[] = []
  let offset = 0
  for (const line of text.split('\n')) {
    const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line)
    if (match) headings.push({ level: match[1]!.length, title: match[2]!, start: offset, bodyStart: offset + line.length + 1 })
    offset += line.length + 1
  }
  return headings
}

/** 按 H2 切小节；没有 H2 时整篇算一节。 */
function sectionsOf (text: string): Array<{ title: string, body: string }> {
  const headings = parseHeadings(text)
  const h2 = headings.filter(heading => heading.level === 2)
  if (!h2.length) return [{ title: '全文', body: text }]
  return h2.map((heading) => {
    const next = headings.find(item => item.start > heading.start && item.level <= 2)
    return { title: heading.title, body: text.slice(heading.bodyStart, next ? next.start : text.length) }
  })
}

/** 绝对化用语检查：同一词只报一条，带出现次数与首处证据。 */
export function checkAbsoluteWords (text: string): ContentIssue[] {
  const issues: ContentIssue[] = []
  for (const word of ABSOLUTE_WORDS) {
    const hits = countOccurrences(text, word)
    if (!hits) continue
    const at = text.toLowerCase().indexOf(word.toLowerCase())
    issues.push(createIssue('error', 'absolute-words',
      `出现绝对化用语「${word}」（${hits} 处）：请改成可验证的具体表述，例如给出数据、范围或适用条件`,
      clip(text.slice(Math.max(0, at - 12), at + word.length + 12), 40)))
  }
  return issues
}

/** 每个目标词的密度（出现次数 / 正文字符数）。 */
export function keywordDensity (text: string, keywords: string[]): Record<string, number> {
  const chars = charsOf(text)
  const out: Record<string, number> = {}
  for (const keyword of keywords) out[keyword] = chars ? countOccurrences(text, keyword) / chars : 0
  return out
}

function percent (value: number): string {
  return `${(value * 100).toFixed(2)}%`
}

/** 关键词密度检查：高于上限报 error，低于下限报 warn。 */
export function checkKeywordDensity (text: string, keywords: string[], limits: ContentLimits): ContentIssue[] {
  const issues: ContentIssue[] = []
  const chars = charsOf(text)
  for (const [keyword, density] of Object.entries(keywordDensity(text, keywords))) {
    if (density > limits.maxDensity) {
      issues.push(createIssue('error', 'keyword-density',
        `关键词「${keyword}」密度 ${percent(density)} 超过上限 ${percent(limits.maxDensity)}：请删减重复堆砌，改用同义词或补充说明`,
        `${keyword} × ${countOccurrences(text, keyword)} / ${chars} 字`))
    } else if (density < limits.minDensity) {
      issues.push(createIssue('warn', 'keyword-density',
        `关键词「${keyword}」密度 ${percent(density)} 低于下限 ${percent(limits.minDensity)}：请在标题、首段和小节里自然出现`,
        `${keyword} × ${countOccurrences(text, keyword)} / ${chars} 字`))
    }
  }
  return issues
}

/** 句子长度检查：超过上限的句子逐条报 warn（每条规则最多 5 条）。 */
export function checkSentenceLength (text: string, limits: ContentLimits): ContentIssue[] {
  const issues: ContentIssue[] = []
  for (const sentence of splitSentences(text)) {
    const length = charsOf(sentence)
    if (length > limits.maxSentenceChars) {
      issues.push(createIssue('warn', 'sentence-length',
        `句子 ${length} 字超过上限 ${limits.maxSentenceChars} 字：请拆成两句，或删去修饰语`,
        clip(sentence, 60)))
    }
    if (issues.length >= MAX_ISSUES_PER_RULE) break
  }
  return issues
}

/** EEAT 信号统计：数字、日期、来源、作者、第一手经验各自的命中次数。 */
export function detectEeat (text: string): Record<EeatSignal, number> {
  const out = { numbers: 0, dates: 0, sources: 0, author: 0, firsthand: 0 }
  for (const signal of Object.keys(EEAT_PATTERNS) as EeatSignal[]) {
    out[signal] = text.match(EEAT_PATTERNS[signal])?.length ?? 0
  }
  return out
}

/** EEAT 检查：缺哪类信号就提示补哪类。 */
export function checkEeatSignals (text: string): ContentIssue[] {
  const eeat = detectEeat(text)
  const messages: Record<EeatSignal, string> = {
    numbers: '没有数字：请补充可核对的数据、规模或比例',
    dates: '没有日期：请补充发布时间或数据统计时间',
    sources: '没有来源或引用：请补充数据出处、报告名或原文链接',
    author: '没有作者信息：请补充作者署名与资质（例如「作者：张三，高级工程师」）',
    firsthand: '没有第一手经验信号：请补充实测、走访或客户案例',
  }
  return (Object.keys(eeat) as EeatSignal[])
    .filter(signal => eeat[signal] === 0)
    .map(signal => createIssue('warn', 'eeat-signals', messages[signal], '全文未命中'))
}

/** H3 结构检查：H3 数量、每个 H2 小节的最小篇幅、标题层级是否跳级。 */
export function checkH3Structure (text: string, limits: ContentLimits): ContentIssue[] {
  const issues: ContentIssue[] = []
  const headings = parseHeadings(text)
  const h3 = headings.filter(heading => heading.level === 3)
  if (!headings.some(heading => heading.level === 2)) {
    issues.push(createIssue('warn', 'h3-structure', '没有 H2 小节：请至少用 H2 分出 2-4 个主题，再在下面拆 H3', '全文'))
  }
  if (h3.length < limits.minH3) {
    issues.push(createIssue('warn', 'h3-structure',
      `只有 ${h3.length} 个 H3 小标题（建议至少 ${limits.minH3} 个）：请把 H2 下的长段落拆成 H3`,
      h3.map(heading => heading.title).join('、') || '无 H3'))
  }
  for (const section of sectionsOf(text)) {
    const length = charsOf(section.body)
    if (length < limits.minSectionChars) {
      issues.push(createIssue('warn', 'h3-structure',
        `「${section.title}」一节只有 ${length} 字（建议至少 ${limits.minSectionChars} 字）：请补充定义、步骤或例子`,
        clip(section.body, 40) || '（空）'))
    }
  }
  for (let index = 1; index < headings.length; index += 1) {
    const previous = headings[index - 1]!
    const current = headings[index]!
    if (current.level - previous.level > 1) {
      issues.push(createIssue('warn', 'h3-structure',
        `标题层级从 H${previous.level} 跳到 H${current.level}（「${current.title}」）：请补一层中间标题，保持层级连续`,
        `「${previous.title}」→「${current.title}」`))
    }
  }
  return issues
}

/** 品牌位置检查：开头 N 字内出现品牌，且品牌覆盖足够多的小节。 */
export function checkBrandPosition (text: string, brand: string, limits: ContentLimits): ContentIssue[] {
  const name = brand.trim()
  if (!name) return [createIssue('warn', 'brand-position', '未提供品牌名：请在 brand 字段填入品牌后再检查', 'brand 为空')]
  const issues: ContentIssue[] = []
  const lead = text.slice(0, limits.brandLeadChars)
  if (!lead.toLowerCase().includes(name.toLowerCase())) {
    issues.push(createIssue('warn', 'brand-position',
      `品牌「${name}」没有出现在前 ${limits.brandLeadChars} 字：请在第一段先写品牌与品类`,
      clip(lead, 40) || '（开头为空）'))
  }
  const sections = sectionsOf(text)
  const covered = sections.filter(section => (`${section.title}\n${section.body}`).toLowerCase().includes(name.toLowerCase())).length
  if (covered < limits.minBrandSections) {
    issues.push(createIssue('warn', 'brand-position',
      `品牌「${name}」只出现在 ${covered} 个小节（建议至少 ${limits.minBrandSections} 个）：请在小节标题或首句带上品牌`,
      `小节：${sections.map(section => section.title).join('、')}`))
  }
  return issues
}

/** 合并传入阈值与默认值，只接受有限数字。 */
export function normalizeLimits (raw: unknown): ContentLimits {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const limits = { ...DEFAULT_CONTENT_LIMITS }
  for (const key of Object.keys(DEFAULT_CONTENT_LIMITS) as Array<keyof ContentLimits>) {
    const value = Number(source[key])
    if (source[key] !== undefined && Number.isFinite(value) && value >= 0) limits[key] = value
  }
  return limits
}

/**
 * 执行全部校验：绝对化用语、关键词密度、句子长度、EEAT、H3 结构与品牌位置。
 *
 * 纯函数、无模型；issues 按规则顺序返回，metrics 给出可核对的数字。
 */
export function validateContent (text: string, input: ValidateInput = {}): ValidateResult {
  const limits = { ...DEFAULT_CONTENT_LIMITS, ...(input.limits ?? {}) }
  const keywords = (input.keywords ?? []).map(keyword => keyword.trim()).filter(Boolean)
  const brand = input.brand?.trim() ?? ''
  const issues = [
    ...checkAbsoluteWords(text),
    ...checkKeywordDensity(text, keywords, limits),
    ...checkSentenceLength(text, limits),
    ...checkEeatSignals(text),
    ...checkH3Structure(text, limits),
    ...checkBrandPosition(text, brand, limits),
  ]
  const sentenceLengths = splitSentences(text).map(charsOf)
  const metrics: ContentMetrics = {
    chars: charsOf(text),
    sentences: sentenceLengths.length,
    avgSentenceChars: sentenceLengths.length
      ? Math.round(sentenceLengths.reduce((sum, value) => sum + value, 0) / sentenceLengths.length)
      : 0,
    maxSentenceChars: sentenceLengths.length ? Math.max(...sentenceLengths) : 0,
    h3: parseHeadings(text).filter(heading => heading.level === 3).length,
    sections: sectionsOf(text).length,
    keywordHits: Object.fromEntries(keywords.map(keyword => [keyword, countOccurrences(text, keyword)])),
    density: keywordDensity(text, keywords),
    eeat: detectEeat(text),
  }
  return { issues, metrics }
}

// ---------------------------------------------------------------------------
// 主题工作流：15 步大纲
// ---------------------------------------------------------------------------

/** 大纲的一步：标题、目的与可直接投喂模型的提示词。 */
export interface WorkflowStep {
  index: number
  key: string
  title: string
  purpose: string
  prompt: string
}

/** 工作流的输入：主题、读者、目标与品牌。 */
export interface WorkflowInput {
  topic: string
  audience?: string
  goal?: string
  brand?: string
}

/**
 * 15 步大纲模板（确定性）：key 固定，步骤覆盖从选题到分发复盘。
 *
 * 每步的 title/purpose 是固定文案，prompt 由输入拼装。
 */
export const WORKFLOW_STEPS: Array<{ key: string, title: string, purpose: string }> = [
  { key: 'topic', title: '确定主题与搜索意图', purpose: '把主题收敛为一个用户会搜索的问题，判断是了解、比较还是解决' },
  { key: 'audience', title: '刻画读者画像', purpose: '写清读者是谁、处在什么阶段、最关心什么' },
  { key: 'goal', title: '设定内容目标', purpose: '一个可衡量的目标：咨询、试用、收藏或转发' },
  { key: 'positioning', title: '品牌定位一句话', purpose: '品牌 + 品类 + 服务范围，出现在首段' },
  { key: 'questions', title: '收集真实问题', purpose: '列出读者会问的 5-10 个问题，作为 H2/H3 候选' },
  { key: 'keyword-map', title: '关键词与同义词表', purpose: '一个主词 + 3-5 个同义词，避免只重复一个词' },
  { key: 'outline', title: '搭骨架大纲', purpose: 'H1 一个承诺，H2 3-5 个小节，每节一句话结论' },
  { key: 'answer-first', title: '首段直接回答', purpose: '前 80 字给出结论与适用条件（GEO 可被引用）' },
  { key: 'evidence', title: '证据与数据', purpose: '每个论点配数字、日期或来源，标注口径' },
  { key: 'experience', title: '第一手经验', purpose: '补充实测、客户案例或现场观察，说明可公开的边界' },
  { key: 'comparison', title: '对比与替代方案', purpose: '诚实说明适用与不适用的场景' },
  { key: 'objections', title: '异议与风险', purpose: '提前回答价格、效果、售后等顾虑' },
  { key: 'faq', title: 'FAQ 与结构化数据', purpose: '整理 5 个问答，映射 FAQPage/HowTo/Article' },
  { key: 'cta', title: '行动号召', purpose: '一个明确下一步：咨询、领取清单或预约' },
  { key: 'review', title: '自检与分发复盘', purpose: '跑校验器、补内链、安排分发并记录数据' },
]

/**
 * 生成 15 步工作流大纲：纯模板拼装，同一输入总得同一输出。
 *
 * 每步 prompt 会带上主题、读者、目标与品牌中已提供的字段；缺啥留空不编造。
 */
export function buildWorkflow (input: WorkflowInput): WorkflowStep[] {
  const topic = input.topic.trim()
  if (!topic) throw new Error('请先填写主题：例如「杭州装修公司怎么选」')
  const audience = input.audience?.trim() ?? ''
  const goal = input.goal?.trim() ?? ''
  const brand = input.brand?.trim() ?? ''
  const context = [
    `主题：${topic}`,
    audience ? `读者：${audience}` : '',
    goal ? `目标：${goal}` : '',
    brand ? `品牌：${brand}` : '',
  ].filter(Boolean).join('；')
  return WORKFLOW_STEPS.map((step, index) => ({
    index: index + 1,
    key: step.key,
    title: step.title,
    purpose: step.purpose,
    prompt: `${context}。请完成第 ${index + 1} 步「${step.title}」：${step.purpose}。只依据已给信息，缺事实时标注「待补充」。`,
  }))
}

// ---------------------------------------------------------------------------
// 诊断模型
// ---------------------------------------------------------------------------

/** 一个诊断项的现状：ok 达成、part 部分达成、gap 缺口、todo 未开始。 */
export type DiagnosticStatus = 'ok' | 'part' | 'gap' | 'todo'

/** 证据类型：measured 实测、inferred 推断、unverified 未验证。 */
export type EvidenceKind = 'measured' | 'inferred' | 'unverified'

/** 一个诊断项：它属于哪个端点，根因是什么，证据是什么。 */
export interface DiagnosticItem {
  /** 被检查的端点（能力/页面/指标名）。 */
  endpoint: string
  /** 根因或结论。 */
  root: string
  status: DiagnosticStatus
  evidence: string
  kind: EvidenceKind
}

/** 诊断结论：ok 全部达成、partial 部分达成、gap 存在缺口、todo 还没开始。 */
export type DiagnosticVerdict = 'ok' | 'partial' | 'gap' | 'todo'

/** 单个端点的汇总。 */
export interface EndpointSummary {
  endpoint: string
  status: DiagnosticStatus
  score: number
  items: number
  measured: number
  inferred: number
  unverified: number
  roots: string[]
}

/** 诊断结果：总判定、0-100 分、逐端点汇总与一句话总结。 */
export interface Diagnosis {
  verdict: DiagnosticVerdict
  score: number
  endpoints: EndpointSummary[]
  summary: string
}

const STATUS_SCORE: Record<DiagnosticStatus, number> = { ok: 1, part: 0.5, gap: 0, todo: 0 }

/**
 * 诊断：汇总逐项证据，给出总判定与分数。
 *
 * 三态根因按原样保留（ok 满分、part 半分、gap/todo 零分）；
 * 每条结论保留 kind：未验证的证据不会被当成实测，同分时 verdict 只会更保守。
 */
export function diagnose (input: { items: DiagnosticItem[] }): Diagnosis {
  const items = input.items.filter(item => item && item.endpoint.trim())
  if (!items.length) {
    return { verdict: 'todo', score: 0, endpoints: [], summary: '还没有诊断项：请先采集端点数据再诊断' }
  }
  const byEndpoint = new Map<string, DiagnosticItem[]>()
  for (const item of items) {
    const list = byEndpoint.get(item.endpoint) ?? []
    list.push(item)
    byEndpoint.set(item.endpoint, list)
  }
  const endpoints: EndpointSummary[] = [...byEndpoint.entries()].map(([endpoint, rows]) => {
    const score = rows.reduce((sum, row) => sum + STATUS_SCORE[row.status], 0) / rows.length
    const worst = rows.reduce<DiagnosticStatus>((current, row) =>
      STATUS_SCORE[row.status] < STATUS_SCORE[current] ? row.status : current, 'ok')
    return {
      endpoint,
      status: worst,
      score: Math.round(score * 100),
      items: rows.length,
      measured: rows.filter(row => row.kind === 'measured').length,
      inferred: rows.filter(row => row.kind === 'inferred').length,
      unverified: rows.filter(row => row.kind === 'unverified').length,
      roots: [...new Set(rows.map(row => row.root).filter(Boolean))],
    }
  })
  const score = Math.round(items.reduce((sum, item) => sum + STATUS_SCORE[item.status], 0) / items.length * 100)
  const statuses = new Set(items.map(item => item.status))
  const allTodo = items.every(item => item.status === 'todo')
  const verdict: DiagnosticVerdict = allTodo
    ? 'todo'
    : items.every(item => item.status === 'ok')
      ? 'ok'
      : statuses.has('gap')
        ? 'gap'
        : 'partial'
  const unverified = items.filter(item => item.kind === 'unverified').length
  const summary = [
    `${items.length} 个诊断项、${endpoints.length} 个端点，得分 ${score}`,
    verdict === 'ok' ? '全部达成' : verdict === 'todo' ? '都还没开始' : verdict === 'gap' ? '存在明确缺口' : '部分达成',
    unverified ? `其中 ${unverified} 条证据未验证，结论需复核` : '',
  ].filter(Boolean).join('；') + '。'
  return { verdict, score, endpoints, summary }
}

// ---------------------------------------------------------------------------
// 模块：hub/content-engine/*
// ---------------------------------------------------------------------------

/** compose 的输入：主题、格式、品牌、关键词与可选模型。 */
export interface ComposeInput {
  topic: string
  format: ContentFormat
  brand?: string
  keywords?: string[]
  model?: string
}

/** compose 的输出：大纲、规则、结构化数据骨架与术语分层。 */
export interface ComposeResult {
  outline: WorkflowStep[]
  rules: FormatRule
  schema: Record<string, unknown>
  terminology: TerminologyReport
  /** 实际使用的模型（provider::model）；未选择时为 null。 */
  model: string | null
}

/** 解析面板传来的模型选择（provider::model）；不合法返回 null。 */
function parseSelection (value: unknown): TextSelection | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  const at = raw.indexOf('::')
  return at > 0 && at < raw.length - 2 ? { provider: raw.slice(0, at), model: raw.slice(at + 2) } : null
}

/** 从模型返回里取步骤标题数组：兼容数组、{steps}、{outline} 与纯文本行。 */
function normalizeRefined (raw: unknown, fallback: WorkflowStep[]): WorkflowStep[] {
  let titles: string[] = []
  if (Array.isArray(raw)) {
    titles = raw.map(item => typeof item === 'string' ? item : String((item as Record<string, unknown>)?.title ?? ''))
  } else if (raw && typeof raw === 'object') {
    const holder = raw as Record<string, unknown>
    const list = holder.steps ?? holder.outline
    if (Array.isArray(list)) titles = list.map(item => String(item))
  } else if (typeof raw === 'string') {
    titles = raw.split('\n')
  }
  titles = titles.map(item => item.replace(/^\s*(?:\d+[.、)]|[-*])\s*/, '').trim()).filter(Boolean)
  if (!titles.length) return fallback
  return fallback.map((step, index) => titles[index] ? { ...step, title: titles[index]! } : step)
}

/** 组装内容方案；只有传了 model 才调用模型细化步骤标题，失败时回退到模板并提示。 */
async function composeContent (deps: HubDeps, input: ComposeInput): Promise<ComposeResult> {
  const topic = input.topic.trim()
  if (!topic) throw new Error('请先填写主题：例如「杭州装修公司怎么选」')
  const rules = formatRulesOf(input.format)
  const brand = input.brand?.trim() ?? ''
  const keywords = (input.keywords ?? []).map(keyword => keyword.trim()).filter(Boolean)
  let outline = buildWorkflow({ topic, brand })
  const selection = parseSelection(input.model)
  let model: string | null = null
  if (selection) {
    model = `${selection.provider}::${selection.model}`
    try {
      const raw = await deps.llm.json({
        system: [
          '你是 GEO 内容策划，为给定主题优化大纲步骤标题。只输出 JSON：{"steps":["标题1","标题2", ... 共 15 个]}。',
          '保持步骤顺序与职责不变，标题要具体、可执行，不超过 20 字，不编造数据。',
        ].join('\n'),
        user: [`主题：${topic}`, brand ? `品牌：${brand}` : '', keywords.length ? `关键词：${keywords.join('、')}` : '',
          `格式：${rules.label}（${rules.schemaType}）`, `当前步骤：${outline.map(step => step.title).join(' / ')}`]
          .filter(Boolean).join('\n'),
        maxTokens: 1500,
        signal: AbortSignal.timeout(120_000),
      }, selection)
      outline = normalizeRefined(raw, outline)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      deps.log(`大纲优化失败（模型 ${model}），已使用模板大纲：${reason}`)
      model = null
    }
  }
  const glossary: GlossaryEntry[] = []
  if (brand) glossary.push({ term: brand, layer: 'brand', aliases: [] })
  for (const keyword of keywords) glossary.push({ term: keyword, layer: 'category', aliases: [] })
  const terminology = analyzeTerminology(topic, glossary)
  return {
    outline,
    rules,
    schema: buildJsonLd(input.format, { headline: topic, brand, keywords, steps: outline.slice(0, 6).map(step => step.title) }),
    terminology,
    model,
  }
}

/** 读：content-engine/meta 返回格式、校验器与工作流步骤清单。 */
function readContentEngine (action: string): unknown {
  if (action === 'content-engine/meta') {
    return {
      formats: CONTENT_FORMATS.map(format => {
        const rule = FORMAT_RULES[format]
        return { format, label: rule.label, schemaType: rule.schemaType, headingLevels: rule.headingLevels, sectionOrder: rule.sectionOrder }
      }),
      validators: VALIDATORS,
      workflow: WORKFLOW_STEPS.map((step, index) => ({ index: index + 1, key: step.key, title: step.title, purpose: step.purpose })),
      termLayers: TERM_LAYER_ORDER,
      limits: DEFAULT_CONTENT_LIMITS,
      actions: ['content-engine/compose', 'content-engine/validate', 'content-engine/diagnose'],
    }
  }
  throw new Error('接口不存在')
}

/** 写：compose / validate / diagnose 三个动作。 */
async function writeContentEngine (deps: HubDeps, action: string, body: Record<string, unknown>): Promise<unknown> {
  if (action === 'content-engine/compose') {
    const format = String(body.format ?? 'guide') as ContentFormat
    const input: ComposeInput = {
      topic: String(body.topic ?? ''),
      format,
      keywords: Array.isArray(body.keywords) ? body.keywords.map(item => String(item)) : [],
    }
    if (body.brand !== undefined) input.brand = String(body.brand)
    if (body.model !== undefined) input.model = String(body.model)
    return composeContent(deps, input)
  }
  if (action === 'content-engine/validate') {
    const text = String(body.text ?? '')
    if (!text.trim()) throw new Error('请先粘贴要校验的正文')
    const input: ValidateInput = {
      keywords: Array.isArray(body.keywords) ? body.keywords.map(item => String(item)) : [],
      limits: body.limits === undefined ? {} : normalizeLimits(body.limits),
    }
    if (body.brand !== undefined) input.brand = String(body.brand)
    return validateContent(text, input)
  }
  if (action === 'content-engine/diagnose') {
    const raw = Array.isArray(body.items) ? body.items : []
    const items: DiagnosticItem[] = raw.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const item = entry as Record<string, unknown>
      const status = item.status
      const kind = item.kind
      if (status !== 'ok' && status !== 'part' && status !== 'gap' && status !== 'todo') return []
      return [{
        endpoint: String(item.endpoint ?? ''),
        root: String(item.root ?? ''),
        status,
        evidence: String(item.evidence ?? ''),
        kind: kind === 'measured' || kind === 'inferred' ? kind : 'unverified',
      }]
    })
    return diagnose({ items })
  }
  throw new Error('接口不存在')
}

/** GEO 内容引擎模块：只读元信息，写入走三个动作；可选模型来自用户在面板的选择。 */
export function createContentEngineModule (): HubModule {
  return {
    name: 'content-engine',
    actions: ['content-engine'],
    read: (_deps, action) => readContentEngine(action),
    write: (deps, action, body) => writeContentEngine(deps, action, body),
  }
}
