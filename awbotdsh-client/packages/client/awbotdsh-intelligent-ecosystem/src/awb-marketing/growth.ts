import type { GrowthIntentLevel, GrowthLead, GrowthLeadStatus, GrowthLeadType } from './types.ts'

export const GROWTH_TYPES: ReadonlyArray<{ value: GrowthLeadType; label: string }> = [
  { value: 'KOL', label: '达人建联' },
  { value: 'GOOGLE', label: 'AI Google 潜客' },
]

export const LEAD_STATUSES: ReadonlyArray<{ value: GrowthLeadStatus; label: string }> = [
  { value: 'NEW', label: '新线索' },
  { value: 'CONTACTED', label: '已触达' },
  { value: 'REPLIED', label: '已回复' },
  { value: 'QUALIFIED', label: '已合格' },
  { value: 'IGNORED', label: '已忽略' },
]

export const INTENT_LEVELS: ReadonlyArray<{ value: GrowthIntentLevel; label: string }> = [
  { value: 'HOT', label: '高意向' },
  { value: 'WARM', label: '中意向' },
  { value: 'COLD', label: '低意向' },
]

export const OUTREACH_CHANNELS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'XHS_DM', label: '小红书私信' },
  { value: 'DOUYIN_COMMENT', label: '抖音评论' },
  { value: 'WECHAT', label: '微信' },
  { value: 'EMAIL', label: '邮件' },
  { value: 'PHONE', label: '电话' },
  { value: 'OTHER', label: '其他' },
]

export const OUTREACH_STATUSES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'DRAFT', label: '草稿' },
  { value: 'SENT', label: '已发送' },
  { value: 'REPLIED', label: '已回复' },
  { value: 'FAILED', label: '失败' },
]

export function leadLevelOf(score: number): GrowthIntentLevel {
  if (score >= 75) return 'HOT'
  if (score >= 45) return 'WARM'
  return 'COLD'
}

/** 线索去重键：优先主页 URL，其次邮箱/电话，最后名称 + 平台。 */
export function leadDedupeKey(lead: Pick<GrowthLead, 'profileUrl' | 'email' | 'phone' | 'name' | 'platform'>): string {
  const url = lead.profileUrl.trim().toLowerCase()
  if (url) return `url:${url}`
  if (lead.email.trim()) return `email:${lead.email.trim().toLowerCase()}`
  if (lead.phone.trim()) return `phone:${lead.phone.trim()}`
  return `name:${lead.platform.trim().toLowerCase()}:${lead.name.trim().toLowerCase()}`
}

export function buildScorePrompt(lead: GrowthLead): string {
  const evidence = lead.evidence.length
    ? lead.evidence.map(item => `- ${item.title} ${item.url}\n${item.snippet}`).join('\n')
    : '（无外部证据，只能依据录入信息判断）'
  return [
    '你是 B2B / 达人建联的线索分析师。请基于线索信息判断合作意向与触达优先级，只输出一个 JSON 对象。',
    `线索类型：${lead.type === 'KOL' ? '达人/创作者' : '企业客户'}`,
    `名称：${lead.name}`,
    lead.company ? `公司：${lead.company}` : '',
    lead.title ? `职位：${lead.title}` : '',
    lead.platform ? `平台：${lead.platform}` : '',
    lead.category ? `类目：${lead.category}` : '',
    lead.followers ? `粉丝数：${lead.followers}` : '',
    lead.contact ? `联系方式：${lead.contact}` : '',
    lead.notes ? `备注：${lead.notes}` : '',
    `证据：\n${evidence}`,
    '输出：{"score":0-100,"reason":"评分依据（不超过 300 字）","opening":"一句自然的开场话术","risk":"触达风险（不超过 120 字，没有写空串）"}',
    '规则：不要编造线索里没有的事实；信息不足时给中等偏低分并说明缺口。',
  ].filter(Boolean).join('\n')
}

export function normalizeScore(raw: unknown): { score: number; reason: string; opening: string; risk: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('评分结果不是 JSON 对象')
  const row = raw as Record<string, unknown>
  const score = Math.max(0, Math.min(100, Math.floor(Number(row.score) || 0)))
  return {
    score,
    reason: typeof row.reason === 'string' ? row.reason.slice(0, 1000) : '',
    opening: typeof row.opening === 'string' ? row.opening.slice(0, 500) : '',
    risk: typeof row.risk === 'string' ? row.risk.slice(0, 300) : '',
  }
}

export function buildOutreachPrompt(lead: GrowthLead, channel: string, goal: string): string {
  const isKol = lead.type === 'KOL'
  return [
    isKol ? '你是品牌商务，正在给达人/创作者写第一条建联消息。' : '你是销售开发代表，正在给潜在客户写第一条触达消息。',
    `对象：${lead.name}${lead.company ? `（${lead.company}）` : ''}${lead.title ? ` · ${lead.title}` : ''}`,
    lead.platform ? `平台：${lead.platform}` : '',
    lead.category ? `类目：${lead.category}` : '',
    lead.followers ? `粉丝数：${lead.followers}` : '',
    lead.notes ? `背景：${lead.notes}` : '',
    `渠道：${channel}`,
    goal ? `目标：${goal}` : '',
    '要求：中文、口语化、不超过 150 字；先建立相关性，再给一个轻量行动；不要群发感、不要夸大承诺、不要编造合作案例。只输出消息正文。',
  ].filter(Boolean).join('\n')
}

/** 第一步：让模型把用户提示词改写成 1-3 条 Google 搜索词。 */
export function buildSearchPlanPrompt(query: string, maxResults: number): string {
  return [
    '你是 B2B 潜客搜索规划助手：把用户的找客需求改写成 Google 搜索词。',
    `用户提示词：${query}`,
    `期望客户数：${maxResults}`,
    '只输出 JSON 对象：{"queries":["搜索词1","搜索词2"]}，1-3 条，中文或英文均可，可带 site: 或引号等常见语法。',
    '要求：每条搜索词聚焦一个角度（如品牌官网、联系方式、招商合作页）；不要写解释，不要编造不存在的公司名。',
  ].join('\n')
}

/** 搜索结果里已读页面的正文：标题、地址、正文摘录。 */
export interface ReadPage {
  title: string
  url: string
  text: string
}

/** 最后一步：把页面正文 + 用户提示词交给模型，整理候选客户。 */
export function buildLeadExtractPrompt(query: string, pages: ReadPage[], maxResults: number): string {
  return [
    '你是潜客线索整理助手。下面是 Google 搜索结果页被逐个读取后的公开网页正文，请按用户提示词筛出潜在客户。',
    `用户提示词：${query}`,
    `最多整理 ${maxResults} 个候选客户，按匹配程度排序。`,
    '已读网页：',
    ...pages.map((item, index) => `### ${index + 1}. ${item.title}\n地址：${item.url}\n正文：${item.text}`),
    '只输出 JSON 数组，每项：{"name":"名称","company":"公司/品牌","title":"联系人职位或空串","profileUrl":"网页地址","contact":"公开联系方式或空串","category":"类目或空串","notes":"为什么值得跟进（≤120字）"}。',
    '不要编造网页里没有的信息；不确定的字段留空；没有符合的客户就输出 []。',
  ].join('\n')
}

/** 解析第一步的搜索词规划：容忍数组或 {queries: []}，去重、限长，最多 3 条。 */
export function normalizeSearchPlan(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? (raw as Record<string, unknown>).queries
      : null
  if (!Array.isArray(list)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    const value = typeof item === 'string' ? item.trim().replace(/\s+/g, ' ').slice(0, 120) : ''
    const key = value.toLowerCase()
    if (!value || seen.has(key)) continue
    seen.add(key)
    out.push(value)
    if (out.length >= 3) break
  }
  return out
}

export function normalizeExtractedLeads(raw: unknown): Array<Record<string, string>> {
  if (!Array.isArray(raw)) throw new Error('模型返回的线索不是数组')
  return raw.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const row = item as Record<string, unknown>
    const name = typeof row.name === 'string' ? row.name.trim() : ''
    if (!name) return []
    const value = (key: string): string => {
      const raw = row[key]
      return typeof raw === 'string' ? raw.trim() : ''
    }
    return [{
      name: name.slice(0, 120),
      company: value('company').slice(0, 160),
      title: value('title').slice(0, 120),
      profileUrl: value('profileUrl').slice(0, 500),
      contact: value('contact').slice(0, 200),
      category: value('category').slice(0, 80),
      notes: value('notes').slice(0, 500),
    }]
  })
}
