/**
 * AI 科研域的数据类型：项目、文献、实验、论文章节与审阅报告。
 * PaperSection 与标书的 BidSection 同形，界面可复用同一套章节编辑视图。
 */

/** 文献来源：本机知识库检索或网页检索。 */
export interface LiteratureRow {
  id: string
  title: string
  url: string
  snippet: string
  source: 'knowledge' | 'web'
  /** 用户是否勾选为「重点参考」；生成章节时优先注入。 */
  picked: boolean
  addedAt: string
}

/** 一次实验运行：计划、脚本、命令、状态、日志与产物。 */
export interface ExperimentRun {
  id: string
  title: string
  /** 用户给出的实验方案（假设、数据、指标）。 */
  plan: string
  /** 模型生成的 Python 脚本，落在 experiments/<id>/main.py。 */
  script: string
  command: string
  status: 'pending' | 'running' | 'done' | 'failed'
  exitCode: number | null
  /** 运行日志，最多保留 20000 字。 */
  log: string
  /** 产物相对路径（复制到项目 artifacts/<id>/ 下）。 */
  artifacts: string[]
  startedAt: string
  finishedAt: string
}

/** 论文大纲项：与标书章节同形。 */
export interface PaperSection {
  id: string
  title: string
  level: number
  /** 大纲权重：界面显示优先级。 */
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

/** 审阅单项：key 固定为 evidence / reproducible / novelty / correctness / writing。 */
export interface ReviewItem {
  key: string
  ok: boolean
  note: string
}

/** 模型自检报告：总分、总体评价与逐项结论。 */
export interface ReviewReport {
  score: number
  summary: string
  items: ReviewItem[]
}

/** 科研项目类型。 */
export type ResearchKind = 'science' | 'ai' | 'engineering'

/** 一个科研项目：自带工作区，串起文献、大纲正文、实验与审阅。 */
export interface ResearchProject {
  id: number
  title: string
  field: string
  goal: string
  /** 种子材料：摘要、笔记或立项背景。 */
  seedText: string
  kind: ResearchKind
  /** 项目工作区绝对路径（research/<id>）。 */
  workspace: string
  model: string
  literature: LiteratureRow[]
  experiments: ExperimentRun[]
  sections: PaperSection[]
  outlineConfirmed: boolean
  review: ReviewReport | null
  createdAt: string
  updatedAt: string
}
