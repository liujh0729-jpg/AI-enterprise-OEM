/**
 * 日常工作域的数据类型：本地多维表格、平台账号连接、招标数据源与投标文件项目。
 * 与平台契约（packages/contracts/src/automation.ts 的多维表格结构）保持同名字段，
 * 云端与本地表可以互相搬运。
 */

/** 与平台多维表格一致的列类型闭集。 */
export type DailyFieldType = 'text' | 'number' | 'boolean' | 'date' | 'url' | 'email' | 'json' | 'select'

export interface DailyField {
  id: number
  tableId: number
  name: string
  fieldKey: string
  fieldType: DailyFieldType
  sortOrder: number
  options: Record<string, unknown>
  required: boolean
  createdAt: string
}

export interface DailyRow {
  id: number
  tableId: number
  data: Record<string, unknown>
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface DailyTable {
  id: number
  createdBy: string
  name: string
  description: string
  createdAt: string
  updatedAt: string
  fields: DailyField[]
  rowCount: number
}

/** 招标信息的数据源目录项；内置源与外来源同构，外来源由用户增删。 */
export interface TenderSource {
  key: string
  name: string
  url: string
  host: string
  note: string
  builtin: boolean
}

/** 一次招标查询抽出的结构化行。 */
export interface TenderRow {
  projectName: string
  purchaser: string
  agency: string
  region: string
  category: string
  budget: number | null
  announceAt: string
  deadline: string
  sourceName: string
  sourceUrl: string
  summary: string
  contact: string
}

/** 标书章节大纲项。 */
export interface BidSection {
  id: string
  title: string
  level: number
  /** 大纲权重：用于把总字数目标分配到章节。 */
  weight: number
  targetChars: number
  /** 本章默认提示词；用户改写后只影响本章。 */
  prompt: string
  /** 绑定的技能名（ctx.skills 里的技能）。 */
  skills: string[]
  /** 绑定的知识库项目名；空数组表示不绑定。 */
  knowledge: string[]
  content: string
  status: 'pending' | 'generating' | 'done' | 'failed'
  error: string
  updatedAt: string
}

/** 招标文件解析结果中的一条要求项。 */
export interface TenderRequirement {
  /** 所属类别：资格条件、评分办法、技术需求、商务要求、废标条款、时间节点等。 */
  category: string
  /** 要求原文要点。 */
  text: string
  /** 强制 / 重要 / 参考。 */
  level: '强制' | '重要' | '参考'
}

/** 招标文件审查发现的一条问题。 */
export interface TenderFinding {
  /** 合规、歧视性、排他性、评分办法、完整性、矛盾、风险。 */
  kind: string
  /** 致命 / 严重 / 提示。 */
  severity: '致命' | '严重' | '提示'
  /** 问题所在章节或条款。 */
  location: string
  /** 问题说明。 */
  detail: string
  /** 修改或应对建议。 */
  suggestion: string
}

/** 一次招标文件解析 + 审查的结果。 */
export interface TenderReview {
  /** 基本信息：项目名称、编号、采购人、预算、地区等键值。 */
  basics: Record<string, string>
  /** 要求清单。 */
  requirements: TenderRequirement[]
  /** 评分办法要点。 */
  scoring: string
  /** 关键时间节点。 */
  timeline: string
  /** 审查发现。 */
  findings: TenderFinding[]
  /** 总体结论。 */
  conclusion: string
  createdAt: string
  updatedAt: string
}

/** 招标解析审查项目：原始招标文件文本 + 最近一次审查结果。 */
export interface TenderReviewProject {
  id: number
  title: string
  tenderText: string
  review: TenderReview | null
  /** 上一版审查结果：重新解析时保留，用于对比条款变化。 */
  previousReview: TenderReview | null
  model: string
  createdAt: string
  updatedAt: string
}

/** 标书质量审查的一个问题项。 */
export interface BidIssue {
  /** 合规、查重、核对、一致性。 */
  kind: string
  severity: '致命' | '严重' | '提示'
  location: string
  detail: string
  suggestion: string
}

/** 一次标书质量审查的结果。 */
export interface BidReviewResult {
  /** 综合得分（0-100）。 */
  score: number
  /** 各维度得分。 */
  dimensions: Array<{ name: string; score: number; note: string }>
  issues: BidIssue[]
  conclusion: string
  createdAt: string
}

/** 一个投标文件项目：从招标原文到大纲确认再到逐章正文。 */
export interface BidProject {
  id: number
  title: string
  tenderText: string
  /** 招标文件里读出的评分办法 / 资格要求摘要。 */
  requirements: string
  targetMin: number
  targetMax: number
  outlineSource: 'extracted' | 'generated' | ''
  outlineConfirmed: boolean
  sections: BidSection[]
  /** 最近一次质量审查结果。 */
  review: BidReviewResult | null
  model: string
  createdAt: string
  updatedAt: string
}
