import {
  GEO_CITATION_GENRES,
  GEO_GAP_TYPES,
  GEO_PLATFORMS,
  GEO_QUESTION_TYPES,
  GEO_SENTIMENTS,
} from './constants.ts'
import type {
  GeoBatch,
  GeoGap,
  GeoMetrics,
  GeoObservation,
  GeoProject,
  GeoReport,
  GeoSentiment,
  MarketingDatabase,
  MarketingSettings,
} from './types.ts'

/** 引用质量得分权重：报告/官网/百科=100，评测/社区=60，无引用=30，未知=50。 */
const CITATION_WEIGHT: Record<string, number> = {
  报告: 100,
  官网: 100,
  百科: 100,
  评测: 60,
  社区: 60,
  无: 30,
}
const CITATION_WEIGHT_UNKNOWN = 50

export const round1 = (value: number): number => Math.round(value * 10) / 10
const round3 = (value: number): number => Math.round(value * 1000) / 1000

/** 0-1 比率 → 0-100 得分（分段线性，与企业平台 GEO 口径一致）。 */
export function scoreBucket(rate: number): number {
  if (rate >= 0.6) return 100
  if (rate >= 0.4) return 60 + ((rate - 0.4) / 0.2) * 39
  if (rate >= 0.15) return 30 + ((rate - 0.15) / 0.25) * 29
  return (rate / 0.15) * 30
}

function exposureTier(score: number): string {
  if (score >= 80) return '优'
  if (score >= 60) return '良'
  if (score >= 40) return '中'
  return '差'
}

/** 把来自 JSON 边界的未知值安全地转成文本；对象与数组返回空串。 */
export function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

export function asArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(item => asText(item)) : []
}

export function asStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(item => asText(item).trim()).filter(Boolean)
  return asText(value)
    .split(/[,，、]/)
    .map(item => item.trim())
    .filter(Boolean)
}

export function brandAliases(project: GeoProject): string[] {
  return project.brandAliases
    .split(/[,，、]/)
    .map(item => item.trim())
    .filter(Boolean)
}

/** 观测字段口径：未点名则名次为空、情绪=未提及、引用题材=无。 */
export function normalizeObservation(body: Record<string, unknown>): Pick<GeoObservation,
  'brandMentioned' | 'rankPosition' | 'sentiment' | 'citationGenre' | 'citationDomains' | 'modelVersion' | 'answerExcerpt'> {
  const mentioned = Number(body.brand_mentioned ?? body.brandMentioned ?? 0) ? 1 : 0
  const rankRaw = Number(body.rank_position ?? body.rankPosition ?? 0)
  const genreText = asText(body.citation_genre ?? body.citationGenre)
  const sentimentText = asText(body.sentiment)
  const citationGenre = GEO_CITATION_GENRES.includes(genreText as (typeof GEO_CITATION_GENRES)[number])
    ? genreText as (typeof GEO_CITATION_GENRES)[number]
    : '无'
  const sentiment: GeoSentiment = GEO_SENTIMENTS.includes(sentimentText as GeoSentiment)
    ? sentimentText as GeoSentiment
    : mentioned ? '中性' : '未提及'
  return {
    brandMentioned: mentioned,
    rankPosition: mentioned && rankRaw > 0 ? Math.floor(rankRaw) : null,
    sentiment: mentioned ? sentiment : '未提及',
    citationGenre: mentioned ? citationGenre : '无',
    citationDomains: asText(body.citation_domains ?? body.citationDomains).slice(0, 500),
    modelVersion: asText(body.model_version ?? body.modelVersion).slice(0, 64),
    answerExcerpt: asText(body.answer_excerpt ?? body.answerExcerpt),
  }
}

/** 指标计算；平均排名只统计上榜样本。 */
export function computeMetrics(rows: GeoObservation[]): GeoMetrics {
  const total = rows.length
  const mentioned = rows.filter(item => item.brandMentioned === 1).length
  const ranks = rows
    .map(item => item.rankPosition || 0)
    .filter(item => item > 0)
  const listed = ranks.length
  const negative = rows.filter(item => item.brandMentioned === 1 && item.sentiment === '负面').length
  const mentionRate = total ? mentioned / total : 0
  const listRate = total ? listed / total : 0
  const negativeRate = mentioned ? negative / mentioned : 0
  const citationQuality = total
    ? rows.reduce((sum, item) => sum + (CITATION_WEIGHT[item.citationGenre] ?? CITATION_WEIGHT_UNKNOWN), 0) / total
    : 0
  const exposureScore = round1(
    scoreBucket(mentionRate) * 0.4 + scoreBucket(listRate) * 0.3 + citationQuality * 0.3,
  )
  return {
    total,
    mentioned,
    listed,
    negative,
    mentionRate: round3(mentionRate),
    listRate: round3(listRate),
    avgRank: ranks.length ? round1(ranks.reduce((sum, item) => sum + item, 0) / ranks.length) : null,
    negativeRate: round3(negativeRate),
    citationQuality: round1(citationQuality),
    exposureScore,
    tier: exposureTier(exposureScore),
  }
}

function suggestForm(type: string): string {
  if (type === '竞品对比词') return '对比表'
  if (type === '决策词') return '清单/FAQ'
  if (type === '品牌词') return '官方说明'
  return '数据文/指南'
}

/** §6 下一步动作清单：由缺口规则生成，不编造事实。 */
function buildActions(
  gaps: GeoGap[],
  metrics: GeoMetrics,
  dataNature: string,
): GeoReport['actions'] {
  const actions: GeoReport['actions'] = []
  const has = (type: string): boolean => gaps.some(item => item.gapType === type)
  if (has('品牌被错误描述点')) {
    actions.push({
      action: '修复负面/错误描述：产出勘误文与官方说明，优先覆盖对应平台',
      skill: '04 优化-高引用GEO内容创作',
      owner: '品牌方 + 服务商内容运营',
      priority: 'P0',
      due: '1 周内',
    })
  }
  if (has('引用真空点')) {
    actions.push({
      action: '补齐引用真空点：按缺口问题生产清单/对比/数据类内容，投向报告、官网、百科等高权重载体',
      skill: '04 优化-高引用GEO内容创作',
      owner: '服务商内容运营',
      priority: 'P0',
      due: '2 周内',
    })
  }
  if (has('名次缺口')) {
    actions.push({
      action: '提升上榜名次：对已上榜问题补充结构化数据与权威引用，争取进入前 3 位',
      skill: '04 优化-高引用GEO内容创作',
      owner: '服务商内容运营',
      priority: 'P1',
      due: '1 个月',
    })
  }
  if (has('弱覆盖点')) {
    actions.push({
      action: '为已点名问题补充可引用依据（报告/官网/百科），提高引用质量得分',
      skill: '04 优化-高引用GEO内容创作',
      owner: '服务商内容运营',
      priority: 'P1',
      due: '1 个月',
    })
  }
  actions.push({
    action: `按季度评审问题库有效性（当前 ${metrics.total} 条回答样本）并淘汰长期无品牌/无竞品的问题`,
    skill: '02 监控-多平台大模型监控模拟',
    owner: '服务商 GEO 分析',
    priority: 'P2',
    due: '每季度',
  })
  if (dataNature === 'simulated') {
    actions.push({
      action: '接入真实监控平台复采本轮问题库，用真实值替换模拟数据后复核结论',
      skill: '02 监控-多平台大模型监控模拟',
      owner: '服务商 GEO 分析',
      priority: 'P0',
      due: '2 周内',
    })
  }
  return actions
}

const pct = (rate: number): string => `${round1(rate * 100)}%`

/** 生成可见度报告（对齐企业平台 GEO 报告 §1-§6 口径）。 */
export function buildReport(db: MarketingDatabase, projectId: number, batchId = 0): GeoReport {
  const project = db.projects.find(item => item.id === projectId)
  if (!project) throw new Error('GEO 项目不存在')
  const batches = db.batches
    .filter(item => item.projectId === projectId)
    .sort((left, right) => right.id - left.id)
  const questions = db.questions
    .filter(item => item.projectId === projectId)
    .sort((left, right) => left.priority.localeCompare(right.priority) || left.id - right.id)
  const countOf = (id: number): number => db.observations.filter(item => item.batchId === id).length
  const reportBatches = batches.map(item => ({ ...item, observationCount: countOf(item.id) }))
  const filled = batches.filter(item => countOf(item.id) > 0)
  const current = batches.find(item => item.id === batchId) || filled[0] || batches[0] || null
  const prev = current ? filled.find(item => item.id < current.id) || null : null
  const currentReport = current
    ? reportBatches.find(item => item.id === current.id) || null
    : null
  const base = {
    project: { ...project, brandAliasList: brandAliases(project) },
    questions,
    batches: reportBatches,
    current: currentReport,
    baseline: batches.length ? batches[batches.length - 1] ?? null : null,
  }
  if (!current || !currentReport) {
    return {
      ...base,
      metrics: null,
      prevMetrics: null,
      platforms: [],
      competitors: [],
      gaps: [],
      actions: [],
      summary: [],
    }
  }
  const rows = db.observations
    .filter(item => item.batchId === current.id)
    .sort((left, right) => left.id - right.id)
  const prevRows = prev ? db.observations.filter(item => item.batchId === prev.id) : []
  const metrics = computeMetrics(rows)
  const prevMetrics = prevRows.length ? computeMetrics(prevRows) : null
  const platformRows = [
    ...new Set([...asArray(current.platforms), ...rows.map(item => item.platform)]),
  ].map((platform) => {
    const own = rows.filter(item => item.platform === platform)
    const ownMetrics = own.length ? computeMetrics(own) : null
    const prevOwn = prevRows.filter(item => item.platform === platform)
    const prevMentionRate = prevOwn.length ? computeMetrics(prevOwn).mentionRate : null
    const mentionRate = ownMetrics ? ownMetrics.mentionRate : 0
    const momRate = prevMentionRate === null ? null : round1((mentionRate - prevMentionRate) * 100)
    const taskRuns = Array.isArray(db.geoTaskRuns) ? db.geoTaskRuns : []
    const investmentCount = taskRuns.filter(run => run.projectId === projectId && run.platform === platform).length
    const counts = new Map<string, number>()
    for (const item of own) {
      if (item.citationGenre === '无') continue
      counts.set(item.citationGenre, (counts.get(item.citationGenre) || 0) + 1)
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '无引用'
    return {
      platform,
      total: own.length,
      mentioned: ownMetrics?.mentioned || 0,
      mentionRate,
      prevMentionRate,
      momRate,
      investmentCount,
      listed: ownMetrics?.listed || 0,
      avgRank: ownMetrics?.avgRank ?? null,
      topCitation: own.length ? top : '—',
      tip: current.dataNature === 'simulated' ? '模拟数据' : '',
    }
  })
  const competitorNames = asArray(project.competitors)
  const aliases = [project.brand, ...brandAliases(project)].filter(Boolean)
  const competitorRows = competitorNames.map((name) => {
    const hit = rows.filter(item => item.answerExcerpt.includes(name)).length
    const competitorOwn = rows.filter(item =>
      item.answerExcerpt.includes(name)
      && !aliases.some(alias => item.answerExcerpt.includes(alias)),
    ).length
    return {
      name,
      mentionRate: rows.length ? round1((hit / rows.length) * 100) : 0,
      coverGap: competitorOwn,
      listRate: null,
      avgRank: null,
      exposureScore: null,
      topics: questions
        .filter(question => rows.some(row => row.questionId === question.id && row.answerExcerpt.includes(name)))
        .map(question => question.text)
        .slice(0, 10),
    }
  })
  const byQuestion = new Map<number, GeoObservation[]>()
  for (const row of rows) {
    const list = byQuestion.get(row.questionId) || []
    list.push(row)
    byQuestion.set(row.questionId, list)
  }
  const gaps: GeoGap[] = []
  for (const question of questions) {
    if (question.status !== 'ACTIVE') continue
    const own = byQuestion.get(question.id) || []
    if (!own.length) continue
    const mentioned = own.filter(item => item.brandMentioned === 1)
    const cited = mentioned.filter(item => item.citationGenre !== '无')
    const negative = mentioned.filter(item => item.sentiment === '负面')
    const ranks = mentioned.map(item => item.rankPosition || 0).filter(item => item > 0)
    const rivals = competitorNames.filter(name =>
      own.some(item => item.answerExcerpt.includes(name)),
    )
    let gapType = ''
    let detail = ''
    if (negative.length) {
      gapType = '品牌被错误描述点'
      detail = `${negative.length} 条回答出现负面描述（P0 修复级）`
    } else if (!mentioned.length && rivals.length) {
      gapType = '竞品覆盖点'
      detail = `我方未被点名，${rivals.join(' / ')} 被回答提及`
    } else if (!mentioned.length) {
      gapType = '引用真空点'
      detail = `${own.length} 个平台均未点名品牌`
    } else if (!cited.length) {
      gapType = '弱覆盖点'
      detail = '被点名但无任何引用依据'
    } else if (ranks.length && Math.min(...ranks) > 3) {
      gapType = '名次缺口'
      detail = `已上榜但最好名次为第 ${Math.min(...ranks)} 位`
    }
    if (!gapType) continue
    gaps.push({
      questionId: question.id,
      type: question.type,
      priority: question.priority,
      text: question.text,
      gapType,
      detail,
      platforms: own.map(item => item.platform),
      suggestForm: question.expectedAnswerForm || suggestForm(question.type),
    })
  }
  gaps.sort((a, b) => a.priority.localeCompare(b.priority))
  const actions = buildActions(gaps, metrics, current.dataNature)
  const summary = [
    `本期（${current.periodLabel}）共采集 ${metrics.total} 条回答，品牌被点名 ${metrics.mentioned} 条（提及率 ${pct(metrics.mentionRate)}），上榜 ${metrics.listed} 条（上榜率 ${pct(metrics.listRate)}）${metrics.avgRank === null ? '，无上榜样本不计算平均排名' : `，平均排名第 ${round1(metrics.avgRank)} 位`}。`,
    `曝光效果分数 ${metrics.exposureScore} 分（${metrics.tier}），${metrics.negative ? `存在 ${metrics.negative} 条负面描述需 P0 修复；` : ''}引用质量得分 ${round1(metrics.citationQuality)} 分，主要缺口为 ${gaps.length ? [...new Set(gaps.map(item => item.gapType))].join(' / ') : '暂无明显缺口'}。`,
    current.dataNature === 'simulated'
      ? '本批次为模拟数据（人工录入），结论仅用于校准方法；接入真实平台后按真实值替换。'
      : '本批次为真实采集数据，结论可直接用于下一步内容生产与投放。',
  ]
  return {
    ...base,
    metrics,
    prevMetrics,
    platforms: platformRows,
    competitors: competitorRows,
    gaps,
    actions,
    summary,
  }
}

/** 前端选项：平台、问题类型配比、情绪、引用题材、缺口类型与当前可用平台。 */
export function geoMeta(settings: MarketingSettings): Record<string, unknown> {
  const availablePlatforms = GEO_PLATFORMS.filter(platform => Boolean(settings.modelBindings[platform]))
  return {
    platforms: [...GEO_PLATFORMS],
    availablePlatforms,
    questionTypes: GEO_QUESTION_TYPES.map(item => ({ ...item })),
    sentiments: [...GEO_SENTIMENTS],
    citationGenres: [...GEO_CITATION_GENRES],
    gapTypes: [...GEO_GAP_TYPES],
  }
}

/** 选题四维评分：多平台同现缺口（≥3）加 2 分，黑名单判 0。 */
export function topicScore(input: {
  gapScore: number
  citableScore: number
  businessScore: number
  supplyScore: number
  styleBonus: number
  platformCount: number
  blacklisted: boolean
}): number {
  const clamp = (value: number): number => Math.max(0, Math.min(10, Math.floor(value)))
  const gap = Math.min(10, clamp(input.gapScore) + (input.platformCount >= 3 ? 2 : 0))
  const citable = Math.min(10, clamp(input.citableScore) + Math.max(0, Math.min(2, Math.floor(input.styleBonus))))
  return input.blacklisted
    ? 0
    : round1(gap * 0.3 + citable * 0.3 + clamp(input.businessScore) * 0.25 + clamp(input.supplyScore) * 0.15)
}

export type { GeoBatch }
