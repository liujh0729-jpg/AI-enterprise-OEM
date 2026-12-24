import type { WordBlock, WordDoc, WordParagraphBlock, WordRun } from '../word-types.ts'

export type AiToneLevel = 'A' | 'B' | 'C' | 'F' | 'H' | 'X'
export type AiToneGrade = 'low' | 'medium' | 'high'

export interface AiToneIssue {
  id: string
  level: AiToneLevel
  code: string
  label: string
  path: string
  blockId?: string
  excerpt: string
  advice: string
}

export interface AiToneMetrics {
  chars: number
  paragraphs: number
  sentences: number
  sentenceLengthCv: number | null
  headingDensity: number
  dashCount: number
  dashPerThousand: number
  semicolonCount: number
  semicolonPerThousand: number
  quoteCount: number
  isomorphicPairsPerHundredParagraphs: number
  isomorphicTriples: number
  excludedCounts: Record<string, number>
}

export interface AiToneReport {
  score: number
  grade: AiToneGrade
  counts: Record<AiToneLevel, number>
  metrics: AiToneMetrics
  issues: AiToneIssue[]
  suggestions: string[]
}

export interface AiToneRewriteOptions {
  levels?: unknown
  dryRun?: unknown
  maxBlocks?: unknown
  signal?: AbortSignal | undefined
}

export interface AiToneRewriteResult {
  doc: WordDoc
  previewDoc?: WordDoc
  reportBefore: AiToneReport
  reportAfter: AiToneReport
  changes: string[]
  dryRun: boolean
}

interface RuleDefinition {
  code: string
  label: string
  pattern: RegExp
  advice: string
}

const PROMPT_COLON_PATTERN = new RegExp('(?:' + [
  '一句话(?:总结|说|概括)', '简单说', '说白了', '总结', '小结', '结论',
  '核心(?:是|在于|观点)?', '关键(?:是|在于)?', '重点(?:是)?', '原因(?:如下|有|在于)?',
  '问题(?:是|在于)?', '答案(?:是)?', '本质(?:是|上)?', '具体(?:来说|如下|包括)?',
  '举例(?:来说)?', '换句话说', '也就是说', '建议(?:是)?',
].join('|') + ')[：:]', 'g')

const A_RULES: RuleDefinition[] = [
  {
    code: 'A_CONTRAST_FRAME', label: '先立后破式对举',
    pattern: /(?:并非|不是|不在于|与其说)[^，。！？\n]{1,20}[，,]?(?:而是|而在于|不如说)/g,
    advice: '直接说出正面判断，去掉“不是 A 而是 B”的对举骨架；别丢掉原文的限定信息。',
  },
  {
    code: 'A_PROMPT_COLON', label: '提示语冒号',
    pattern: PROMPT_COLON_PATTERN,
    advice: '提示语不承载信息时删掉直接写；前半句承接上文时保留前半句，只调整标点。',
  },
  {
    code: 'A_STARTER', label: '口语提示起手式',
    pattern: /(?:说白了|说穿了|先说结论)[，,]/g,
    advice: '删掉起手式，直接给出判断。',
  },
  {
    code: 'A_WHEN_CLAUSE', label: '“当…时”前置从句',
    pattern: /当[^，。\n]{2,20}(?<!的时候)时[，,]/g,
    advice: '去掉“当”和“时”，让从句直接作前一分句；时点是必要限定时保留。',
  },
  {
    code: 'A_TOPIC_SHELL', label: '前置话题外壳',
    pattern: /(?:对于[^，。\n]{2,15}来说|对[^，。\n]{2,15}而言|就[^，。\n]{2,15}而言|在[^，。\n]{2,12}方面)/g,
    advice: '对象本来就是句子主语时，去掉“对于…来说/就…而言”的外壳。',
  },
  {
    code: 'A_FAKE_TARGET', label: '先立后破的假靶子',
    pattern: /(?:不是|并非)[^，。！？\n]{2,24}[，,]\s*(?:而是|而在于)/g,
    advice: '前半句否定的是没人下过的判断时，直接删掉前半句，只保留正面结论。',
  },
  {
    code: 'A_NNY', label: '否定列举拖延',
    pattern: /不是[^，。！？\n]{2,20}[。！？]\s*不是[^，。！？\n]{2,20}[。！？]\s*(?:只是|而是)/g,
    advice: '“不是 X。不是 Y。只是 Z。”先否定两项再抛结论；直接说 Z。',
  },
  {
    code: 'A_RHETORICAL_QUESTION', label: '自问自答',
    pattern: /(?:这叫什么|说明什么|为什么|怎么回事|看明白了吗|看到没有|你品|想想看)[？?]\s*(?:这|那|说明|因为|就是|答案)?/g,
    advice: '删掉提问，直接陈述观点；真人不会连续自导自演。',
  },
  {
    code: 'A_YOU_THINK', label: '“你以为…实际上…”',
    pattern: /你以为[^，。！？\n]{2,30}[，,]\s*(?:实际上|其实|事实上)/g,
    advice: '删掉“你以为”的错误认知铺垫，直接说结论。',
  },
  {
    code: 'A_FAKE_MARKER', label: '虚假宣告 / 套话',
    pattern: /(?:值得注意的是|需要指出的是|不难发现|不可否认|毫无疑问|综上所述|总的来说|让我们来看看|接下来让我们|从某种意义上说)[，,：:]?/g,
    advice: '套话删掉，直接给内容。',
  },
  {
    code: 'A_LEAD_CONNECTOR', label: '段首路标连接词',
    pattern: /(?:^|[。！？\n]\s*)(?:然而|因此|此外|与此同时|换言之|总而言之)[，、]/g,
    advice: '把连接词移到主语后，或换成更自然的衔接；确实承担论证路标时可保留。',
  },
]

const B_RULES: RuleDefinition[] = [
  {
    code: 'B_ENUMERATION', label: '顿号密集并列',
    pattern: /[^，。！？；：、\n]{1,14}、[^，。！？；：、\n]{1,14}、[^，。！？；：、\n]{1,14}/g,
    advice: '能概括就概括；必须逐项保留时，改变其中一项的句法，避免三项同结构排开。',
  },
  {
    code: 'B_LONG_PREMARK', label: '过长前置定语',
    pattern: /(一个|一种|一套|这种|这个)[^，。、；：！？\n]{15,}的[\u4e00-\u9fff]{2,5}/g,
    advice: '把长定语拆成两个分句，先给中心判断再补修饰信息。',
  },
  {
    code: 'B_NOMINALIZATION', label: '动作变名词',
    pattern: /(?:进行|实现|完成|执行|开展|加以)[\u4e00-\u9fff]{2,6}(?:操作|处理|管理|优化|提升|传递|配置)/g,
    advice: '找回动词和主语：问“谁，做什么”，直接写动作。',
  },
  {
    code: 'B_INVENTED_MODIFIER', label: '自造修饰词',
    pattern: /[\u4e00-\u9fff]{2,6}(?:矩阵|体系|维度|闭环|抓手|组合拳|生态位|方法论)/g,
    advice: '这个定语删了信息有没有少？没少就删，或换成人话。',
  },
  {
    code: 'B_TERM_STACK', label: '术语堆叠',
    pattern: /[^，。！？\n]{0,12}(?:协议|寄存器|算法|架构|范式|模型|接口)[^，。！？\n]{0,8}(?:协议|寄存器|算法|架构|范式|模型|接口)[^，。！？\n]{0,8}(?:协议|寄存器|算法|架构|范式|模型|接口)/g,
    advice: '一句最多留一个专业词，其余换成动作或数量；技术细节段可保留术语。',
  },
]

const SYNONYM_GROUPS: readonly string[][] = [
  ['使用', '采用', '运用', '利用', '借助'],
  ['方法', '方式', '途径', '路径', '做法'],
  ['提升', '提高', '增强', '强化', '优化'],
  ['显示', '表明', '揭示', '反映', '说明'],
  ['重要', '关键', '核心', '至关重要'],
  ['问题', '难题', '挑战', '困境', '痛点'],
  ['帮助', '协助', '助力', '支持'],
]

const PERSONIFICATION = /(?:像|如同|好比|犹如|相当于)[^，。！？\n]{0,6}[一位名个][^，。！？\n]{0,14}(?:导师|秘书|助手|顾问|管家|审查员|实习生|军师|教练|伙伴|专家|舵手|灯塔)/g
/** 轻佻措辞：用情绪词代替具体描述（“大白话”“记流水账”），出现即提示。 */
const FLIPPANT = /(?:大白话|记流水账|扒一扒|掰开揉碎|往死里说|讲白了|摊开说|捞干的)/g
/** 一段内重复出现的高频堆叠副词。 */
const STACKED_ADVERBS = /(?:极其|极度|猛地|死死|狠狠|稳稳|偏偏|生生|硬生生|活生生|瞬间|紧接着|骤然)/g
const EXCLUDED_RULES: Array<{ key: string; pattern: RegExp }> = [
  { key: 'ordinalHeading', pattern: /^(?:[一二三四五六七八九十]+[、.]|#{1,6}\s*[一二三四五六七八九十]+[、.])/gm },
  { key: 'meansRepeat', pattern: /(?:这意味着|这表明|这说明)/g },
  { key: 'emptyLeadList', pattern: /[^，。！？\n]{0,25}[：:]\s*(?:\n|$)/g },
]

function paragraphText(block: WordParagraphBlock): string {
  return block.runs.map(run => run.text).join('')
}

function isParagraph(block: WordBlock): block is WordParagraphBlock {
  return block.type === 'paragraph'
}

function splitSentences(text: string): string[] {
  return text.split(/[。！？；]/).map(item => item.trim()).filter(item => item.length >= 4)
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function coefficientOfVariation(values: number[]): number | null {
  if (values.length < 2) return null
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  if (mean <= 0) return null
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length
  return round(Math.sqrt(variance) / mean, 3)
}

function matchesOf(pattern: RegExp, text: string): string[] {
  const regex = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`)
  return [...text.matchAll(regex)].map(match => match[0].replace(/^[。！？\n]\s*/, '').trim()).filter(Boolean)
}

function sentenceSignature(sentence: string): string {
  return JSON.stringify([
    (sentence.match(/，/g) ?? []).length,
    /[：:]/.test(sentence),
    /[（(]/.test(sentence),
    Math.floor(sentence.length / 15),
  ])
}

function collectCounts(doc: WordDoc): { issues: Omit<AiToneIssue, 'id'>[]; metrics: AiToneMetrics } {
  const issues: Omit<AiToneIssue, 'id'>[] = []
  const paragraphs: Array<{ blockId: string; path: string; text: string }> = []
  doc.blocks.forEach((block, index) => {
    if (!isParagraph(block)) return
    const text = paragraphText(block)
    if (!text.trim()) return
    paragraphs.push({ blockId: block.id, path: `第 ${index + 1} 块`, text })
  })
  const fullText = paragraphs.map(item => item.text).join('\n')
  const chars = fullText.replace(/\s/g, '').length
  const perThousand = (count: number): number => chars > 0 ? round(count / chars * 1000, 2) : 0

  for (const paragraph of paragraphs) {
    for (const rule of A_RULES) {
      for (const excerpt of matchesOf(rule.pattern, paragraph.text)) {
        issues.push({
          level: 'A', code: rule.code, label: rule.label, path: paragraph.path, blockId: paragraph.blockId,
          excerpt: excerpt.slice(0, 60), advice: rule.advice,
        })
      }
    }
    for (const rule of B_RULES) {
      for (const excerpt of matchesOf(rule.pattern, paragraph.text)) {
        issues.push({
          level: 'B', code: rule.code, label: rule.label, path: paragraph.path, blockId: paragraph.blockId,
          excerpt: excerpt.slice(0, 60), advice: rule.advice,
        })
      }
    }
    for (const group of SYNONYM_GROUPS) {
      const used = group.filter(word => paragraph.text.includes(word))
      if (used.length >= 2) {
        issues.push({
          level: 'B', code: 'B_SYNONYM_ROTATION', label: '近义词轮换', path: paragraph.path, blockId: paragraph.blockId,
          excerpt: used.join(' / '),
          advice: '同一概念在段内尽量复用同一个词，减少读者做“X 就是 Y”的等同连接。',
        })
      }
    }
    const personified = matchesOf(PERSONIFICATION, paragraph.text)
    for (const excerpt of personified) {
      issues.push({
        level: 'H', code: 'H_PERSONIFICATION', label: '拟人化比喻', path: paragraph.path, blockId: paragraph.blockId,
        excerpt: excerpt.slice(0, 60), advice: '比喻是否贴切需人工判断，默认保留；可改为平实说明它实际做了什么。',
      })
    }
    for (const excerpt of matchesOf(FLIPPANT, paragraph.text)) {
      issues.push({
        level: 'B', code: 'B_FLIPPANT', label: '轻佻措辞', path: paragraph.path, blockId: paragraph.blockId,
        excerpt: excerpt.slice(0, 60), advice: '换成具体描述：读者听完要知道“具体是什么”，而不是一个情绪词。',
      })
    }
    const adverbs = matchesOf(STACKED_ADVERBS, paragraph.text)
    const repeated = [...new Set(adverbs)].filter(adverb => adverbs.filter(item => item === adverb).length >= 2)
    for (const adverb of repeated) {
      issues.push({
        level: 'B', code: 'B_STACKED_ADVERB', label: '堆叠副词', path: paragraph.path, blockId: paragraph.blockId,
        excerpt: `${adverb} × ${adverbs.filter(item => item === adverb).length}`,
        advice: '一段内重复的副词只留最必要的一处，其余换成具体动作或删掉。',
      })
    }
  }

  // 结构指标
  const sentences = paragraphs.flatMap(item => splitSentences(item.text))
  const sentenceLengths = sentences.map(item => item.replace(/\s/g, '').length)
  const sentenceLengthCv = coefficientOfVariation(sentenceLengths)
  const headingCount = doc.blocks.filter(block => isParagraph(block) && /^h[1-6]$/.test(block.style)).length
  const headingDensity = perThousand(headingCount)

  let pairCount = 0
  let tripleCount = 0
  let paragraphWithTriple = 0
  for (const paragraph of paragraphs) {
    const sents = splitSentences(paragraph.text).filter(item => item.length > 10)
    const signatures = sents.map(sentenceSignature)
    let hasTriple = false
    for (let index = 0; index + 1 < signatures.length; index += 1) {
      if (signatures[index] === signatures[index + 1] && (sents[index]?.match(/，/g)?.length ?? 0) >= 1) pairCount += 1
    }
    for (let index = 0; index + 2 < signatures.length; index += 1) {
      if (signatures[index] === signatures[index + 1] && signatures[index] === signatures[index + 2]) {
        tripleCount += 1
        hasTriple = true
      }
    }
    if (hasTriple) {
      paragraphWithTriple += 1
      issues.push({
        level: 'B', code: 'B_TEMPLATE_TRIPLE', label: '连续同构句式', path: paragraph.path, blockId: paragraph.blockId,
        excerpt: paragraph.text.replace(/\s+/g, ' ').slice(0, 80),
        advice: '打散其中一句的句法骨架（合并、拆分或换语序），保留原信息。',
      })
    }
  }
  const pairsPerHundred = paragraphs.length ? round(pairCount / paragraphs.length * 100, 2) : 0

  if (sentenceLengthCv !== null && sentenceLengths.length >= 4 && sentenceLengthCv < 0.55) {
    issues.push({
      level: 'C', code: 'C_SENTENCE_RHYTHM', label: '句长节奏偏均匀',
      path: '全文', excerpt: `句长变异系数 ${sentenceLengthCv}`,
      advice: '只作整篇提示，默认不改；不要机械制造长短句交替。',
    })
  }
  if (headingCount >= 2 && chars >= 200 && headingDensity > 0.8) {
    issues.push({
      level: 'C', code: 'C_HEADING_DENSITY', label: '小标题切分偏碎',
      path: '全文', excerpt: `每千字 ${headingDensity} 个小标题`,
      advice: '只作整篇提示；说明正文连写时要保留原有层级，不随意增删标题。',
    })
  }
  if (triplesOrMore(tripleCount, pairsPerHundred)) {
    issues.push({
      level: 'C', code: 'C_STRUCTURE_HOMOGENEITY', label: '相邻句结构重复偏多',
      path: '全文', excerpt: `同构三连 ${tripleCount} 组，同构句对 ${pairCount} 对`,
      advice: '只作整篇提示，优先人工复核语义后再决定是否调整。',
    })
  }

  const dashCount = (fullText.match(/——/g) ?? []).length
  const semicolonCount = (fullText.match(/；/g) ?? []).length
  const quoteCount = (fullText.match(/[“”]/g) ?? []).length
  const dashPerThousand = perThousand(dashCount)
  const semicolonPerThousand = perThousand(semicolonCount)
  if (dashCount > 0) {
    for (const paragraph of paragraphs) {
      if (!paragraph.text.includes('——')) continue
      issues.push({
        level: 'F', code: 'F_DASH', label: '破折号用法',
        path: paragraph.path, blockId: paragraph.blockId,
        excerpt: paragraph.text.slice(Math.max(0, paragraph.text.indexOf('——') - 16), paragraph.text.indexOf('——') + 24),
        advice: dashPerThousand > 2
          ? '破折号密度偏高，优先改成完整句子或逗号/句号；必要强调可保留并说明作用。'
          : '检查破折号是否只是装饰性停顿，能直说时改为完整句子；必要强调可保留。',
      })
    }
  }
  if (semicolonCount > 0) {
    for (const paragraph of paragraphs) {
      if (!paragraph.text.includes('；')) continue
      issues.push({
        level: 'F', code: 'F_SEMICOLON', label: '分号长句',
        path: paragraph.path, blockId: paragraph.blockId,
        excerpt: paragraph.text.slice(Math.max(0, paragraph.text.indexOf('；') - 16), paragraph.text.indexOf('；') + 24),
        advice: '能安全拆句时改为句号；确有并列层级或逻辑对应时保留。',
      })
    }
  }

  const excludedCounts: Record<string, number> = {}
  for (const rule of EXCLUDED_RULES) {
    const matched = [...fullText.matchAll(new RegExp(rule.pattern.source, rule.pattern.flags))].length
    excludedCounts[rule.key] = matched
  }

  return {
    issues,
    metrics: {
      chars,
      paragraphs: paragraphs.length,
      sentences: sentences.length,
      sentenceLengthCv,
      headingDensity,
      dashCount,
      dashPerThousand,
      semicolonCount,
      semicolonPerThousand,
      quoteCount,
      isomorphicPairsPerHundredParagraphs: pairsPerHundred,
      isomorphicTriples: tripleCount,
      excludedCounts,
    },
  }
}

function triplesOrMore(tripleCount: number, pairsPerHundred: number): boolean {
  return tripleCount >= 1 || pairsPerHundred > 8
}

export function detectAiTone(doc: WordDoc): AiToneReport {
  const { issues: drafts, metrics } = collectCounts(doc)
  const issues: AiToneIssue[] = drafts.map((draft, index) => ({ ...draft, id: `${draft.level}${index + 1}` }))
  const counts: Record<AiToneLevel, number> = { A: 0, B: 0, C: 0, F: 0, H: 0, X: 0 }
  for (const issue of issues) counts[issue.level] += 1
  counts.X = Object.values(metrics.excludedCounts).reduce((sum, value) => sum + value, 0)
  const score = Math.min(100, Math.round(counts.A * 12 + counts.B * 8 + counts.F * 4 + counts.C * 3 + counts.H * 2))
  const grade: AiToneGrade = score >= 45 ? 'high' : score >= 20 ? 'medium' : 'low'
  const suggestions: string[] = []
  if (counts.A > 0) suggestions.push('优先清理机械句式：提示语冒号、起手式、对举骨架、话题外壳与段首连接词。')
  if (counts.B > 0) suggestions.push('逐段复核顿号密集并列、同义轮换、过长定语与同构句式，只做最小改写。')
  if (counts.F > 0) suggestions.push('检查破折号与分号是否承担必要强调或层级关系，能安全拆句时再改。')
  if (counts.C > 0) suggestions.push('整篇节奏指标仅作提示，默认不改，避免机械制造参差。')
  if (counts.H > 0) suggestions.push('拟人化比喻需人工判断贴切度，默认保留。')
  if (counts.X > 0) suggestions.push('序数词小标题、“这意味着”等已否决特征已统计但不会改写。')
  return { score, grade, counts, metrics, issues, suggestions }
}

export function selectedAiToneLevels(raw: unknown): AiToneLevel[] {
  if (!Array.isArray(raw)) return ['A', 'B', 'F']
  const levels = raw.filter((item): item is AiToneLevel => item === 'A' || item === 'B' || item === 'C' || item === 'F' || item === 'H')
  return levels.length ? [...new Set(levels)] : ['A', 'B', 'F']
}

function runStyleOf(run: WordRun | undefined): Omit<WordRun, 'text' | 'href'> {
  if (!run) return {}
  const { text: _text, href: _href, ...style } = run
  return style
}

export interface AiToneRewritePlan {
  blockIds: string[]
  issuesByBlock: Map<string, AiToneIssue[]>
}

export function aiToneRewritePlan(doc: WordDoc, report: AiToneReport, levels: AiToneLevel[]): AiToneRewritePlan {
  const allowed = new Set(levels)
  const issuesByBlock = new Map<string, AiToneIssue[]>()
  for (const issue of report.issues) {
    if (!issue.blockId || !allowed.has(issue.level)) continue
    const block = doc.blocks.find(item => item.id === issue.blockId)
    if (!block || block.type !== 'paragraph') continue
    const list = issuesByBlock.get(issue.blockId) ?? []
    list.push(issue)
    issuesByBlock.set(issue.blockId, list)
  }
  return { blockIds: [...issuesByBlock.keys()], issuesByBlock }
}

export function applyAiToneRewrites(
  doc: WordDoc,
  rewrites: Map<string, string>,
  issuesByBlock: Map<string, AiToneIssue[]>,
): { doc: WordDoc; changes: string[] } {
  const next = structuredClone(doc)
  const changes: string[] = []
  next.blocks = next.blocks.map((block, index) => {
    if (block.type !== 'paragraph') return block
    const text = rewrites.get(block.id)
    if (text === undefined) return block
    const trimmed = text.trim()
    if (!trimmed) return block
    const originalText = paragraphText(block)
    if (trimmed === originalText) return block
    const firstStyled = block.runs.find(run => run.text.trim()) ?? block.runs[0]
    const updated: WordParagraphBlock = {
      ...block,
      runs: [{ ...runStyleOf(firstStyled), text: trimmed }],
    }
    const codes = [...new Set((issuesByBlock.get(block.id) ?? []).map(issue => issue.label))]
    changes.push(`第 ${index + 1} 块改写${codes.length ? `（${codes.join('、')}）` : ''}`)
    return updated
  })
  return { doc: next, changes }
}
