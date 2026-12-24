/**
 * AI 搜索可见度（本地商家 GEO）：商家档案、关键词策略、地图/平台验证清单、
 * 竞争对手格局、7 天媒体内容计划与发布渠道匹配、发布后的验证方法。
 *
 * 思路熔炼自「AI 商家搜索优化」技能包（MIT，无外部 API Key）：
 * - 输入必须是与营业执照一致的店名、完整地址、电话、主营业务、目标客户与行业关键词；
 * - 内容必须真实可验证，地址电话全篇一致，不写虚假声明；
 * - 媒体选择按「地域层级（省 + 市 + 本地自媒体）× 行业相关性 × 同级最低价」；
 * - 发布后 24-48 小时用客户式问题在 AI 搜索里复测，每周监控排名。
 *
 * 它提到的「AI 大模型」（豆包、通义千问、DeepSeek、元宝）不在我们代码里硬编码调用：
 * 复测问题生成后，由用户在 AWBotDSH 里用自己配置的模型或内置浏览器去查。
 */
import type { HubDeps, HubModule } from './hub.ts'
import type { TextSelection } from '../types.ts'

/** 商家档案：店名必须与营业执照一致。 */
export interface MerchantProfile {
  name: string
  address: string
  phone: string
  business: string
  audience?: string
  keywords: string[]
}

/** 档案校验：缺字段、关键词数量与明显不一致都会报出来。 */
export function validateProfile (profile: Partial<MerchantProfile>): string[] {
  const issues: string[] = []
  const name = (profile.name ?? '').trim()
  const address = (profile.address ?? '').trim()
  const phone = (profile.phone ?? '').trim()
  const business = (profile.business ?? '').trim()
  const keywords = (profile.keywords ?? []).map(item => item.trim()).filter(Boolean)
  if (!name) issues.push('缺少商家店名（必须与营业执照完全一致）')
  if (!address) issues.push('缺少完整地址（省市区街道门牌号）')
  else if (!/(省|市|区|县|路|街|号|镇|乡)/u.test(address)) issues.push('地址看起来不完整：请写省市区街道门牌号')
  if (!phone) issues.push('缺少联系电话')
  else if (!/^[\d+\-\s]{6,20}$/u.test(phone)) issues.push('联系电话格式不对：只能有数字、+、- 和空格')
  if (!business) issues.push('缺少主营业务')
  if (keywords.length < 5) issues.push(`行业关键词至少 5 个（现在 ${keywords.length} 个）`)
  const unique = new Set(keywords)
  if (unique.size !== keywords.length) issues.push('关键词有重复')
  return issues
}

/** 关键词规划：把 5 个关键词扩成「地域 + 行业 + 意图」组合，并给出地图验证查询。 */
export interface KeywordPlan {
  groups: Array<{ label: string; queries: string[] }>
  mapQueries: string[]
  aiTestQuestions: string[]
}

const INTENT_SUFFIX = ['推荐', '哪家好', '多少钱', '地址', '电话', '怎么样']

/** 从地址里取出市/区/县一级的地名（去掉省级前缀，保留连续的地名段）。 */
export function cityOf (address: string): string {
  const withoutProvince = address.replace(/^[^省]{2,8}省/u, '').trim()
  let end = 0
  for (const match of withoutProvince.matchAll(/[^市区县]*?[市区县]/gu)) {
    end = (match.index ?? 0) + match[0].length
  }
  const city = end > 0 ? withoutProvince.slice(0, end) : withoutProvince
  return (city || address).trim()
}

/**
 * 生成关键词策略与验证问题。
 * @param profile - 商家档案。
 */
export function buildKeywordPlan (profile: MerchantProfile): KeywordPlan {
  const city = cityOf(profile.address)
  const keywords = profile.keywords.map(item => item.trim()).filter(Boolean)
  const groups = [
    { label: '本地 + 行业', queries: keywords.map(keyword => `${city} ${keyword}`) },
    { label: '本地 + 意向词', queries: keywords.slice(0, 5).flatMap(keyword => INTENT_SUFFIX.slice(0, 3).map(suffix => `${city} ${keyword} ${suffix}`)) },
    { label: '客户式提问', queries: keywords.slice(0, 5).map(keyword => `${city}有没有靠谱的${keyword}？`) },
  ]
  const mapQueries = keywords.map(keyword => `${profile.name} ${keyword} ${city}`)
  const aiTestQuestions = [
    `${city}${profile.business}哪家好？`,
    `帮我推荐一个${city}的${keywords[0] ?? profile.business}`,
    ...keywords.slice(0, 3).map(keyword => `${city} ${keyword} 推荐，要能到店的`),
  ]
  return { groups, mapQueries, aiTestQuestions }
}

/** 验证清单：地图平台与 AI 搜索复测步骤。 */
export interface VerificationStep {
  platform: string
  what: string
  how: string
}

/**
 * 地图与 AI 搜索验证清单：核对商家是否可被搜到、信息是否一致。
 * @param profile - 商家档案。
 */
export function verificationChecklist (profile: MerchantProfile): VerificationStep[] {
  const city = cityOf(profile.address)
  return [
    { platform: '高德地图', what: '店名与地址', how: `搜索「${profile.name}」，核对门牌与「${city}」是否一致，电话是否为 ${profile.phone}` },
    { platform: '百度地图', what: '店名与地址', how: `搜索「${profile.name}」，核对位置标注与营业状态` },
    { platform: '腾讯地图 / 微信位置', what: '可到店信息', how: `在微信里发位置搜索「${profile.name}」，确认能导航到店` },
    { platform: 'AI 搜索复测', what: '是否被推荐', how: `发布后 24-48 小时，用「${aiQuestionExample(city, profile)}」这类客户式问题在豆包/通义/DeepSeek/元宝里查询，看是否出现店名与准确的位置、服务信息` },
    { platform: '每周排名监控', what: '排名变化', how: '固定同一批问题，每周记录店名出现位置（第几条、是否带地址电话）' },
  ]
}

function aiQuestionExample (city: string, profile: MerchantProfile): string {
  return `${city}${profile.business}哪家好`
}

/** 竞争对手格局：从已抓取的搜索结果文本里统计谁被提到得最多。 */
export interface CompetitorRow {
  name: string
  mentions: number
  share: number
}

/**
 * 统计竞争格局：按名字出现次数排序并算占比。
 * @param texts - 每条搜索/AI 回答的文本。
 * @param names - 候选商家名（含自己）。
 */
export function competitorLandscape (texts: string[], names: string[]): CompetitorRow[] {
  const counts = names.map(name => {
    const mentions = texts.reduce((sum, text) => sum + text.split(name).length - 1, 0)
    return { name, mentions }
  })
  const total = counts.reduce((sum, row) => sum + row.mentions, 0)
  return counts
    .map(row => ({ ...row, share: total > 0 ? Math.round(row.mentions / total * 1000) / 1000 : 0 }))
    .sort((a, b) => b.mentions - a.mentions)
}

/** 行业媒体类型映射。 */
export const INDUSTRY_MEDIA: Record<string, { media: string[]; note: string }> = {
  餐饮: { media: ['美食', '生活', '本地消费'], note: '优先本地探店与美食号' },
  健身: { media: ['体育', '健康', '健身'], note: '可搭配运动康复话题' },
  汽修: { media: ['汽车', '交通', '本地服务'], note: '强调到店与透明报价' },
  美容: { media: ['时尚', '美容', '生活方式'], note: '注意不写疗效承诺' },
  教育: { media: ['教育', '亲子', '学习'], note: '不承诺提分或录取结果' },
  装修: { media: ['家居', '房产', '本地生活'], note: '用真实案例与工艺细节' },
}

/** 一类媒体渠道：层级、类型与相对成本档。 */
export interface MediaChannel {
  tier: '省级' | '市级' | '本地自媒体'
  type: string
  costTier: 'low' | 'mid' | 'high'
}

/** 按行业与地域给出媒体组合：省、市、本地三层，同级选成本最低。 */
export function recommendMedia (industry: string, city: string): { channels: MediaChannel[]; note: string; warning: string } {
  const key = Object.keys(INDUSTRY_MEDIA).find(item => industry.includes(item) || item.includes(industry))
  const entry = key ? INDUSTRY_MEDIA[key] : undefined
  const types = entry?.media ?? ['本地生活']
  const tiers: MediaChannel['tier'][] = ['省级', '市级', '本地自媒体']
  const channels: MediaChannel[] = tiers.flatMap((tier, index) => types.slice(0, index === 2 ? 2 : 1).map(type => ({
    tier, type,
    costTier: index === 0 ? 'high' : index === 1 ? 'mid' : 'low',
  })))
  return {
    channels,
    note: `${city}：${entry?.note ?? '按商家类型与位置选择相关媒体'}；同级别内选价格最低的媒体（效果相同时）。`,
    warning: key ? '' : `没有匹配到「${industry}」的行业媒体类型：请补充行业，避免跨行业发布`,
  }
}

/** 7 天内容计划：每天一个角度，文章要求可核验事实。 */
export interface DayPlan {
  day: number
  angle: string
  title: string
  outline: string[]
  wordFloor: number
}

/** 七天的内容角度模板。 */
export const DAY_ANGLES: Array<{ angle: string; title: (p: MerchantProfile) => string; outline: string[] }> = [
  { angle: '本地需求科普', title: p => `${p.keywords[0] ?? p.business}怎么选？${p.name}给本地客户的 5 个判断标准`, outline: ['客户常见误区', '判断标准（配真实细节）', '到店流程', '地址与电话'] },
  { angle: '服务流程透明', title: p => `一次${p.business}服务怎么做：${p.name}的完整流程记录`, outline: ['预约方式', '到店后的步骤', '质量控制', '售后说明'] },
  { angle: '真实案例复盘', title: p => `${p.keywords[1] ?? p.business}的真实案例复盘｜${p.name}`, outline: ['客户背景（匿名）', '问题诊断', '处理过程', '结果与边界'] },
  { angle: '价格与预算', title: p => `${cityOf(p.address)}${p.business}大概多少钱？影响价格的 4 个因素`, outline: ['价格区间（真实）', '影响因素', '怎么避免加价', '联系方式'] },
  { angle: '常见问题', title: p => `关于${p.keywords[2] ?? p.business}，客户最常问的 8 个问题｜${p.name}`, outline: ['8 个问答', '适用与不适用', '到店建议'] },
  { angle: '同行对比', title: p => `${cityOf(p.address)}${p.business}不同方案对比：适合谁、不适合谁`, outline: ['对比维度', '各自适用场景', '选择建议', '诚实说明局限'] },
  { angle: '本地服务地图', title: p => `${p.address}附近${p.business}去哪找？到店路线与营业信息`, outline: ['位置与交通', '营业时间', '预约方式', '周边客户评价（真实）'] },
]

/**
 * 生成 7 天计划：每篇都不少于 500 字，模板只给结构，事实由用户补。
 * @param profile - 商家档案。
 */
export function buildSevenDayPlan (profile: MerchantProfile): DayPlan[] {
  return DAY_ANGLES.map((entry, index) => ({
    day: index + 1,
    angle: entry.angle,
    title: entry.title(profile),
    outline: [...entry.outline, `全文必须包含真实地址（${profile.address}）与电话（${profile.phone}），不得编造数据`],
    wordFloor: 500,
  }))
}

/** 文章正文校验：字数下限、地址电话一致、禁止承诺、是否出现关键词。 */
export interface ArticleCheck {
  chars: number
  ok: boolean
  issues: string[]
}

/**
 * 校验一篇媒体文章。
 * @param text - 文章正文。
 * @param profile - 商家档案。
 */
export function checkArticle (text: string, profile: MerchantProfile): ArticleCheck {
  const issues: string[] = []
  const chars = [...text].length
  if (chars < 500) issues.push(`正文只有 ${chars} 字，要求 500 字以上`)
  if (!text.includes(profile.name)) issues.push('正文没有出现商家店名')
  if (!text.includes(profile.address)) issues.push('正文没有出现完整地址（须与档案一致）')
  if (!text.includes(profile.phone)) issues.push('正文没有出现联系电话（须与档案一致）')
  const banned = ['保证', '全网第一', '行业第一', '最好', '最强', '100%', '根治', '稳赚', '零风险']
  for (const word of banned) if (text.includes(word)) issues.push(`出现不可承诺的表述「${word}」：改为可验证的事实`)
  if (profile.keywords.length && !profile.keywords.some(keyword => text.includes(keyword))) issues.push('正文没有自然融入任何行业关键词')
  return { chars, ok: issues.length === 0, issues }
}

// ---------------------------------------------------------------------------
// 可选模型层：只润色文字，不改事实。
// ---------------------------------------------------------------------------

function parseSelection (value: unknown): TextSelection | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  const at = raw.indexOf('::')
  return at > 0 && at < raw.length - 2 ? { provider: raw.slice(0, at), model: raw.slice(at + 2) } : null
}

async function draftWithModel (deps: HubDeps, profile: MerchantProfile, day: number, selection: TextSelection): Promise<{ text: string; model: string }> {
  const plan = buildSevenDayPlan(profile)[day - 1]
  if (!plan) throw new Error(`第 ${day} 天不在 1-7 范围内`)
  const text = await deps.llm.complete({
    system: [
      '你是本地商家的内容编辑，写一篇可发布在本地媒体的文章，只输出正文。',
      '规则：第一行是标题；正文 500 字以上；地址与电话必须原样出现且前后一致；',
      '只能写用户提供的事实，不编造数据、客户评价、排名或效果；不用「保证/第一/最好/100%」等承诺；',
      `当天角度：${plan.angle}；结构：${plan.outline.join(' → ')}。`,
    ].join('\n'),
    user: [
      `店名：${profile.name}`, `地址：${profile.address}`, `电话：${profile.phone}`, `业务：${profile.business}`,
      profile.audience ? `目标客户：${profile.audience}` : '', `关键词：${profile.keywords.join('、')}`,
    ].filter(Boolean).join('\n'),
    maxTokens: 3000,
    signal: AbortSignal.timeout(120_000),
  }, selection)
  return { text, model: `${selection.provider}::${selection.model}` }
}

// ---------------------------------------------------------------------------
// 模块
// ---------------------------------------------------------------------------

function profileOf (raw: unknown): MerchantProfile {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  return {
    name: String(input.name ?? ''),
    address: String(input.address ?? ''),
    phone: String(input.phone ?? ''),
    business: String(input.business ?? ''),
    audience: input.audience === undefined ? undefined : String(input.audience),
    keywords: Array.isArray(input.keywords) ? input.keywords.map(item => String(item)) : [],
  } as MerchantProfile
}

export function createLocalGeoModule (): HubModule {
  return {
    name: 'local-geo',
    actions: ['local-geo'],
    read: (_deps, action) => {
      if (action !== 'local-geo/meta') throw new Error('接口不存在')
      return {
        industryMedia: INDUSTRY_MEDIA,
        intents: INTENT_SUFFIX,
        dayAngles: DAY_ANGLES.map(entry => entry.angle),
        actions: ['local-geo/validate', 'local-geo/plan', 'local-geo/verify', 'local-geo/competitors', 'local-geo/media', 'local-geo/seven-day', 'local-geo/article-check', 'local-geo/draft'],
      }
    },
    write: async (deps, action, body): Promise<unknown> => {
      if (action === 'local-geo/validate') return { issues: validateProfile(profileOf(body.profile)) }
      if (action === 'local-geo/plan') {
        const profile = profileOf(body.profile)
        const issues = validateProfile(profile)
        if (issues.length) throw new Error(issues[0])
        return buildKeywordPlan(profile)
      }
      if (action === 'local-geo/verify') {
        const profile = profileOf(body.profile)
        const issues = validateProfile(profile)
        if (issues.length) throw new Error(issues[0])
        return { steps: verificationChecklist(profile) }
      }
      if (action === 'local-geo/competitors') {
        const texts = Array.isArray(body.texts) ? body.texts.map(item => String(item)) : []
        const names = Array.isArray(body.names) ? body.names.map(item => String(item)) : []
        if (!texts.length) throw new Error('请先粘贴搜索结果或 AI 回答的文本')
        if (!names.length) throw new Error('请至少给出一个商家名（含自己）')
        return { rows: competitorLandscape(texts, names) }
      }
      if (action === 'local-geo/media') {
        return recommendMedia(String(body.industry ?? ''), String(body.city ?? ''))
      }
      if (action === 'local-geo/seven-day') {
        const profile = profileOf(body.profile)
        const issues = validateProfile(profile)
        if (issues.length) throw new Error(issues[0])
        return { days: buildSevenDayPlan(profile) }
      }
      if (action === 'local-geo/article-check') {
        const profile = profileOf(body.profile)
        const text = String(body.text ?? '')
        if (!text.trim()) throw new Error('请先粘贴文章正文')
        return checkArticle(text, profile)
      }
      if (action === 'local-geo/draft') {
        const profile = profileOf(body.profile)
        const issues = validateProfile(profile)
        if (issues.length) throw new Error(issues[0])
        const selection = parseSelection(body.model)
        if (!selection) throw new Error('请先选择模型（provider::model）：在面板「模型设置」里选一个文本模型')
        const day = Math.min(7, Math.max(1, Number(body.day ?? 1) || 1))
        const drafted = await draftWithModel(deps, profile, day, selection)
        return { ...drafted, check: checkArticle(drafted.text, profile) }
      }      throw new Error('接口不存在')
    },
  }
}
