/**
 * 小说评分体系（熔炼自 novel-evaluator）。
 *
 * 六维 100 分：情节 25 / 人物 20 / 文笔 15 / 世界观 15 / 情感 15 / 创新 10。
 * 这里给出可复现的本地指标（文笔维度可直接统计），其余维度由模型按维度标准打分后
 * 用 `combineScores` 加权汇总；等级线固定，便于跨作品比较。
 */

/** 六个维度及其满分。 */
export const NOVEL_DIMENSIONS = [
  { id: 'plot', label: '情节架构', max: 25 },
  { id: 'character', label: '人物塑造', max: 20 },
  { id: 'prose', label: '文笔质量', max: 15 },
  { id: 'world', label: '世界观设定', max: 15 },
  { id: 'emotion', label: '情感共鸣', max: 15 },
  { id: 'innovation', label: '创新性', max: 10 },
] as const

export type NovelDimensionId = (typeof NOVEL_DIMENSIONS)[number]['id']

/** 各维度的 10 分制参考描述（来自评分标准）。 */
export const DIMENSION_RUBRIC: Readonly<Record<NovelDimensionId, readonly { range: string; text: string }[]>> = {
  plot: [
    { range: '9-10', text: '情节紧凑，转折巧妙，悬念迭起' },
    { range: '7-8', text: '情节流畅，有亮点，小瑕疵可忽略' },
    { range: '5-6', text: '情节完整，但缺乏吸引力' },
    { range: '3-4', text: '逻辑有问题，节奏拖沓' },
    { range: '1-2', text: '情节混乱，无法继续阅读' },
  ],
  character: [
    { range: '9-10', text: '人物鲜活，令人难忘' },
    { range: '7-8', text: '人物饱满，有血有肉' },
    { range: '5-6', text: '人物基本合格，但缺乏深度' },
    { range: '3-4', text: '人物扁平，行为矛盾' },
    { range: '1-2', text: '人物刻板，无法共情' },
  ],
  prose: [
    { range: '9-10', text: '文笔优美，风格独特' },
    { range: '7-8', text: '文字流畅，表达清晰' },
    { range: '5-6', text: '文字通顺，但缺乏亮点' },
    { range: '3-4', text: '文字生硬，有语病' },
    { range: '1-2', text: '文字粗糙，影响阅读' },
  ],
  world: [
    { range: '9-10', text: '世界观宏大严谨，细节丰富' },
    { range: '7-8', text: '设定完整，有独特之处' },
    { range: '5-6', text: '设定基本合理，但较普通' },
    { range: '3-4', text: '设定有漏洞，或过于简单' },
    { range: '1-2', text: '设定混乱，前后矛盾' },
  ],
  emotion: [
    { range: '9-10', text: '情感真挚，令人动容' },
    { range: '7-8', text: '情感饱满，有感染力' },
    { range: '5-6', text: '情感表达基本到位' },
    { range: '3-4', text: '情感虚假，或过于刻意' },
    { range: '1-2', text: '情感空洞，无法共情' },
  ],
  innovation: [
    { range: '9-10', text: '极具创新，开创性作品' },
    { range: '7-8', text: '有明显创新点' },
    { range: '5-6', text: '有一定新意' },
    { range: '3-4', text: '较套路化' },
    { range: '1-2', text: '完全套路，无新意' },
  ],
}

/** 每个维度 10 分制得分 → 加权总分（0–100）。 */
export function combineScores(scores: Readonly<Record<NovelDimensionId, number>>): {
  total: number
  breakdown: Array<{ id: string; label: string; raw10: number; earned: number; max: number }>
} {
  const breakdown = NOVEL_DIMENSIONS.map((dimension) => {
    const raw10 = Math.min(10, Math.max(0, scores[dimension.id]))
    return {
      id: dimension.id,
      label: dimension.label,
      raw10: Math.round(raw10 * 10) / 10,
      earned: Math.round(raw10 * dimension.max) / 10,
      max: dimension.max,
    }
  })
  const total = Math.round(breakdown.reduce((sum, item) => sum + item.earned, 0) * 10) / 10
  return { total, breakdown }
}

/** 等级线。 */
export const NOVEL_GRADES: readonly { min: number; grade: string; text: string }[] = [
  { min: 90, grade: 'S', text: '精品佳作，具备出版/影视改编潜力' },
  { min: 80, grade: 'A', text: '优秀小说，有明显亮点' },
  { min: 70, grade: 'B', text: '良好，基本功扎实' },
  { min: 60, grade: 'C', text: '合格，有改进空间' },
  { min: 0, grade: 'D', text: '需大幅修改' },
]

/** 按总分取等级。 */
export function gradeOf(total: number): { grade: string; text: string } {
  const row = NOVEL_GRADES.find(item => total >= item.min) ?? NOVEL_GRADES.at(-1)
  return { grade: row?.grade ?? 'D', text: row?.text ?? '' }
}

/** AI 味套路表达（常见扣分项）。 */
export const AI_TELL_PHRASES: readonly string[] = [
  '深吸一口气', '嘴角微微上扬', '眼神变得坚定', '心中涌起一股暖流', '无奈地摇了摇头', '紧紧地握着', '缓缓地开口',
]

/** 文笔维度的本地可测指标。 */
export interface ProseMetrics {
  /** 每万字的 AI 味短语命中数。 */
  readonly aiTellPer10k: number
  /** 命中的具体短语与次数。 */
  readonly aiTells: Readonly<Record<string, number>>
  /** 超过 30 字的连续长句占比（0–1）。 */
  readonly longSentenceRatio: number
  /** 「很」「非常」等副词滥用密度（每千字）。 */
  readonly adverbPer1k: number
  /** 三连以上形容词堆砌次数。 */
  readonly adjectivePiles: number
  /** 总字数。 */
  readonly chars: number
}

/** 统计文笔指标：纯本地、确定性。 */
export function proseMetrics(text: string): ProseMetrics {
  const chars = [...text.replace(/\s/gu, '')].length || 1
  const aiTells: Record<string, number> = {}
  for (const phrase of AI_TELL_PHRASES) {
    const hits = text.split(phrase).length - 1
    if (hits > 0) aiTells[phrase] = hits
  }
  const aiTellCount = Object.values(aiTells).reduce((sum, count) => sum + count, 0)
  const sentences = text.split(/[。！？!?…\n]/u).map(item => item.trim()).filter(Boolean)
  const longSentences = sentences.filter(item => [...item].length > 30).length
  const adverbs = (text.match(/[很非常极了特别]/gu) ?? []).length
  const adjectives = /[\u4e00-\u9fa5]{2}[、，]?[\u4e00-\u9fa5]{2}[、，]?[\u4e00-\u9fa5]{2}[、，]?[\u4e00-\u9fa5]{2}(?:的)/gu
  const adjectivePiles = (text.match(adjectives) ?? []).length
  return {
    aiTellPer10k: Math.round((aiTellCount / chars) * 10000 * 10) / 10,
    aiTells,
    longSentenceRatio: sentences.length === 0 ? 0 : Math.round((longSentences / sentences.length) * 100) / 100,
    adverbPer1k: Math.round((adverbs / chars) * 1000 * 10) / 10,
    adjectivePiles,
    chars,
  }
}

/**
 * 文笔维度的 10 分制启发式得分：从 10 分起扣。
 * AI 味每万字 5 次扣 1 分；长句占比每超 0.3 扣 1 分；副词每千字 10 个扣 0.5 分。
 */
export function proseScore(metrics: ProseMetrics): number {
  let score = 10
  score -= Math.min(4, metrics.aiTellPer10k / 5)
  score -= Math.max(0, metrics.longSentenceRatio - 0.3) * 3
  score -= Math.min(2, metrics.adverbPer1k / 20)
  score -= Math.min(2, metrics.adjectivePiles * 0.2)
  return Math.round(Math.max(0, score) * 10) / 10
}
