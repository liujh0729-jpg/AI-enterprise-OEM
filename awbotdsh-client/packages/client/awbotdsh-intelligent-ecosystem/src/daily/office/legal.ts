/**
 * 法律文书助手：民事起诉状模板、案由识别、要素提取与基础合规检查。
 *
 * 熔炼自 law-skills 的要素式起诉状方法，模板为本项目自写的最小结构；
 * 不提供联网法条检索，也不替代执业律师。所有输出都带免责声明。
 */

export interface LawsuitTemplate {
  id: string
  cause: string
  /** 模板正文，{字段} 为待填要素。 */
  text: string
}

export interface LawsuitDraft {
  cause: string
  templateId: string
  /** 已填 / 缺失的要素。 */
  filled: Record<string, string>
  missing: string[]
  text: string
  issues: Array<{ kind: string; severity: 'error' | 'warning' | 'info'; detail: string }>
}

/** 标准免责声明：法律文书必须随附。 */
export const LEGAL_DISCLAIMER = '本内容由 AI 辅助生成，仅供参考，不构成法律意见，也不能替代执业律师；正式提交前请由律师审核。'

/** 常用案由及识别关键词。 */
export const LAWSUIT_CAUSES: ReadonlyArray<{ cause: string; keywords: string[] }> = [
  { cause: '民间借贷纠纷', keywords: ['借条', '借款', '欠款', '利息', '还款'] },
  { cause: '离婚纠纷', keywords: ['离婚', '婚姻', '抚养', '夫妻共同财产'] },
  { cause: '买卖合同纠纷', keywords: ['买卖合同', '货款', '交付', '退货', '质量'] },
  { cause: '劳动合同纠纷', keywords: ['劳动', '工资', '加班', '解除劳动合同', '经济补偿'] },
  { cause: '租赁合同纠纷', keywords: ['租赁', '租金', '押金', '房东', '承租'] },
  { cause: '机动车交通事故责任纠纷', keywords: ['交通事故', '撞车', '保险公司', '医疗费'] },
  { cause: '物业服务合同纠纷', keywords: ['物业费', '物业', '小区'] },
  { cause: '侵权责任纠纷', keywords: ['侵权', '名誉', '隐私', '人身损害'] },
]

const COMMON_TEMPLATE = [
  '民事起诉状',
  '',
  '原告：{原告姓名}，{性别}，{出生日期}，{民族}，住{住址}，联系电话：{联系电话}。',
  '被告：{被告姓名}，{被告信息}。',
  '',
  '诉讼请求：',
  '{诉讼请求}',
  '',
  '事实和理由：',
  '{事实和理由}',
  '',
  '证据和证据来源：',
  '{证据}',
  '',
  '此致',
  '{受理法院}人民法院',
  '',
  '具状人：{具状人}',
  '日期：{日期}',
  '',
  LEGAL_DISCLAIMER,
].join('\n')

const CAUSE_TEMPLATES: ReadonlyArray<LawsuitTemplate> = LAWSUIT_CAUSES.map(item => ({
  id: item.cause,
  cause: item.cause,
  text: COMMON_TEMPLATE,
}))

/** 通用起诉状模板（非标准案由时使用）。 */
export const GENERAL_TEMPLATE: LawsuitTemplate = { id: 'general', cause: '通用民事起诉状', text: COMMON_TEMPLATE }

/** 列出可用模板。 */
export function lawsuitTemplates(): LawsuitTemplate[] {
  return [GENERAL_TEMPLATE, ...CAUSE_TEMPLATES]
}

/** 按描述识别案由；无法识别时返回空串。 */
export function detectCause(text: string): string {
  const value = text
  let best = { cause: '', hits: 0 }
  for (const item of LAWSUIT_CAUSES) {
    const hits = item.keywords.filter(keyword => value.includes(keyword)).length
    if (hits > best.hits) best = { cause: item.cause, hits }
  }
  return best.cause
}

/** 模板里的要素名（去重、按出现顺序）。 */
export function templateFields(template: LawsuitTemplate = GENERAL_TEMPLATE): string[] {
  return [...new Set([...template.text.matchAll(/\{([^{}]+)\}/g)].map(match => match[1] ?? ''))]
}/** 基础检查项：占位符、法院、日期、金额、证据与联系方式。 */
function issuesOf(draft: string, missing: string[]): LawsuitDraft['issues'] {
  const issues: LawsuitDraft['issues'] = []
  if (missing.length) issues.push({ kind: '要素缺失', severity: 'error', detail: `缺少：${missing.join('、')}` })
  const leftover = [...draft.matchAll(/【([^【】]+)】/g)].map(match => match[1] ?? '')
  if (leftover.length) issues.push({ kind: '占位符', severity: 'error', detail: `仍有未替换的要素：${[...new Set(leftover)].join('、')}` })
  if (!/人民法院/.test(draft)) issues.push({ kind: '受理法院', severity: 'warning', detail: '未写明受理法院' })
  if (!/\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日/.test(draft)) issues.push({ kind: '日期', severity: 'warning', detail: '日期建议写成 2026年12月21日' })
  if (!/证据[和及]?证据来源[：:]\s*\n?\s*(?!\[?【?证据】?)(\S[^\n]{2,})/.test(draft)) issues.push({ kind: '证据', severity: 'warning', detail: '证据清单为空：请列明证据名称、来源与页码' })
  if (/\d+(?:\.\d+)?\s*万?元/.test(draft)) issues.push({ kind: '金额', severity: 'info', detail: '金额请同时核对大小写与计算口径' })
  if (!/1[3-9]\d{9}|0\d{2,3}-?\d{7,8}/.test(draft)) issues.push({ kind: '联系方式', severity: 'info', detail: '未填写联系电话' })
  return issues
}

/**
 * 生成要素式起诉状。
 * @param input.details - 要素名 → 值。
 * @param input.cause - 案由；省略时按 details 里的描述识别。
 * @param input.templateId - 指定模板 id。
 * @returns 填充结果、缺失要素、成文与检查项。
 */
export function draftLawsuit(input: {
  details?: Record<string, unknown>
  cause?: string
  templateId?: string
  description?: string
}): LawsuitDraft {
  const details: Record<string, string> = {}
  for (const [key, value] of Object.entries(input.details ?? {})) {
    const text = typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''
    if (text) details[key] = text
  }
  const cause = input.cause?.trim() || detectCause(`${input.description ?? ''} ${Object.values(details).join(' ')}`)
  const template = lawsuitTemplates().find(item => item.id === input.templateId)
    ?? lawsuitTemplates().find(item => item.id === cause)
    ?? GENERAL_TEMPLATE
  const fields = templateFields(template)
  const filled: Record<string, string> = {}
  const missing: string[] = []
  for (const field of fields) {
    if (details[field]) filled[field] = details[field]
    else missing.push(field)
  }
  const text = template.text.replace(/\{([^{}]+)\}/g, (_whole, field: string) => filled[field] ?? `【${field}】`)
  return { cause: cause || template.cause, templateId: template.id, filled, missing, text, issues: issuesOf(text, missing) }
}
