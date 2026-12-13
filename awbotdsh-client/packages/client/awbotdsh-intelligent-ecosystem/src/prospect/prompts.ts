import type { InsightProspect, ProspectLevel, ProspectStatus } from '../types.ts'

export const PROSPECT_STATUSES: readonly { value: ProspectStatus; label: string }[] = [
  { value: 'NEW', label: '新潜客' },
  { value: 'CONTACTED', label: '已触达' },
  { value: 'REPLIED', label: '已回复' },
  { value: 'QUALIFIED', label: '已合格' },
  { value: 'IGNORED', label: '已忽略' },
]

export const PROSPECT_LEVELS: readonly { value: ProspectLevel; label: string }[] = [
  { value: 'HOT', label: '高意向' },
  { value: 'WARM', label: '中意向' },
  { value: 'COLD', label: '低意向' },
]

export const PROSPECT_OUTREACH_CHANNELS: readonly { value: string; label: string }[] = [
  { value: 'EMAIL', label: '邮件' },
  { value: 'PHONE', label: '电话' },
  { value: 'WECHAT', label: '微信' },
  { value: 'LINKEDIN', label: 'LinkedIn' },
  { value: 'OTHER', label: '其他' },
]

export function levelOf (score: number): ProspectLevel {
  if (score >= 75) return 'HOT'
  if (score >= 45) return 'WARM'
  return 'COLD'
}

function text (value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''
}

function firstText (row: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = text(row[key])
    if (value) return value
  }
  return ''
}

function numberValue (value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0
}

/** 把共享数据行按常见字段名映射成潜客；只做原值映射，不编造缺失字段。 */
export function mapProspectRow (dataset: string, datasetLabel: string, scene: string, raw: Record<string, unknown>): Omit<InsightProspect, 'id' | 'createdAt' | 'updatedAt' | 'score' | 'level' | 'scoreReason' | 'opening' | 'risk' | 'outreachText' | 'status'> {
  const first = firstText(raw, ['first_name', 'given_name'])
  const last = firstText(raw, ['last_name', 'family_name'])
  const personName = [first, last].filter(Boolean).join(' ')
  const name = firstText(raw, ['enterprise_name', 'buyer_name', 'account', 'company', 'name']) || personName || firstText(raw, ['kol_name', 'poi_name']) || '未命名潜客'
  const company = firstText(raw, ['company', 'enterprise_name', 'buyer_name', 'account'])
  const country = firstText(raw, ['country', 'region'])
  const city = firstText(raw, ['city', 'province'])
  const notes = firstText(raw, ['description', 'content_track', 'track', 'sub_category', 'address'])
  return {
    dataset,
    datasetLabel,
    sourceRowId: text(raw.id),
    name,
    company,
    title: firstText(raw, ['position', 'title', 'contact_person']),
    platform: firstText(raw, ['channel', 'platform']),
    country,
    city,
    industry: firstText(raw, ['industry', 'industry_category', 'sub_category']),
    email: firstText(raw, ['email', 'primary_email', 'backup_email']),
    phone: firstText(raw, ['phone', 'mobile', 'bd_phone']),
    website: firstText(raw, ['website']),
    profileUrl: firstText(raw, ['linkedin', 'twitter', 'social_account', 'website']),
    followers: numberValue(raw.followers),
    scene,
    notes,
    payload: raw,
  }
}

export function buildProspectScorePrompt (prospect: InsightProspect, scene: string): string {
  const evidence = Object.entries(prospect.payload)
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .slice(0, 40)
    .map(([key, value]) => `- ${key}: ${String(value).slice(0, 200)}`)
    .join('\n')
  return [
    '你是 B2B 潜客分析师。请基于共享数据行判断合作意向与触达优先级，只输出一个 JSON 对象。',
    `挖掘场景：${scene || prospect.scene || '未声明'}`,
    `数据集：${prospect.datasetLabel || prospect.dataset}`,
    `名称：${prospect.name}`,
    prospect.company ? `公司：${prospect.company}` : '',
    prospect.title ? `职位：${prospect.title}` : '',
    prospect.industry ? `行业：${prospect.industry}` : '',
    prospect.country || prospect.city ? `地区：${[prospect.country, prospect.city].filter(Boolean).join(' · ')}` : '',
    prospect.platform ? `平台：${prospect.platform}` : '',
    prospect.followers ? `粉丝数：${prospect.followers}` : '',
    prospect.email ? `邮箱：${prospect.email}` : '',
    prospect.phone ? `电话：${prospect.phone}` : '',
    `数据行：\n${evidence || '（无更多字段）'}`,
    '输出：{"score":0-100,"reason":"评分依据（不超过 300 字）","opening":"一句自然的开场话术","risk":"触达风险（不超过 120 字，没有写空串）"}',
    '规则：不要编造数据行里没有的事实；信息不足时给中等偏低分并说明缺口。',
  ].filter(Boolean).join('\n')
}

export function normalizeProspectScore (raw: unknown): { score: number; reason: string; opening: string; risk: string } {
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

export function buildProspectOutreachPrompt (prospect: InsightProspect, channel: string, goal: string): string {
  return [
    '你是销售开发代表，正在给共享数据里发现的潜客写第一条触达消息。',
    `对象：${prospect.name}${prospect.company ? `（${prospect.company}）` : ''}${prospect.title ? ` · ${prospect.title}` : ''}`,
    prospect.industry ? `行业：${prospect.industry}` : '',
    prospect.country || prospect.city ? `地区：${[prospect.country, prospect.city].filter(Boolean).join(' · ')}` : '',
    prospect.notes ? `背景：${prospect.notes}` : '',
    `渠道：${channel}`,
    goal ? `目标：${goal}` : '',
    '要求：中文、口语化、不超过 150 字；先建立相关性，再给一个轻量行动；不要群发感、不要夸大承诺、不要编造合作案例。只输出消息正文。',
  ].filter(Boolean).join('\n')
}
