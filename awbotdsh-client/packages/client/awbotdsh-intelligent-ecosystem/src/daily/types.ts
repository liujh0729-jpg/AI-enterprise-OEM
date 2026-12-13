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
  model: string
  createdAt: string
  updatedAt: string
}
