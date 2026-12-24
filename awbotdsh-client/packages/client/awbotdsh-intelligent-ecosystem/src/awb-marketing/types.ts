/** 营销插件共享数据类型；本文件只放类型，不放运行时代码。 */

/** 宿主模型选择：provider/model 由 DSH 模型网关解析。 */
export interface TextSelection {
  provider: string
  model: string
}

/** 公众号发送配置：AppID 与展示信息走设置；AppSecret 只存宿主凭据服务。 */
export interface WechatMpConfig {
  appId: string
  author: string
  /** 公众号永久图片素材的 media_id，草稿必需；用户在公众平台素材库获取。 */
  thumbMediaId: string
}

/** 插件设置；不含任何密钥。 */
export type MarketingAppearance = 'follow' | 'light' | 'dark'

export interface MarketingSettings {
  /** 面板外观；缺省视为 follow。 */
  appearance?: MarketingAppearance
  /** 解析观测字段使用的模型；为空时跟随宿主默认模型。 */
  parserSelection: TextSelection | null
  /** 监控平台 → 宿主模型。只有完成绑定的平台才参与自动采集。 */
  modelBindings: Record<string, TextSelection>
  wechat: WechatMpConfig
  /** 销售异议推送配置；webhook 明文只存凭据服务，这里只留引用名。 */
  objectionPush?: { wecomWebhookRef: string }
  /** 新媒体矩阵运营的设置（外观、下载、默认模型、MCP 开关）；缺省用内置默认值。 */
  hub?: Record<string, unknown>
}

/** 功能分组：与平台营销工具页的业务动线一致；newmedia 是新媒体矩阵运营。 */
export type MarketingGroupKey = 'newmedia' | 'acquisition' | 'content' | 'data' | 'touch'

/** 营销功能项目录。 */
export interface MarketingFeature {
  id: string
  name: string
  description: string
  status: 'ready'
  tags: string[]
  group: MarketingGroupKey
  /** 已并入其它卡片的子功能：保留目录项与入口，主页不再单列。 */
  hidden?: boolean
}

export type GeoQuestionType = '品类词' | '决策词' | '竞品对比词' | '品牌词'
export type GeoSentiment = '正面' | '中性' | '负面' | '未提及'
export type GeoCitationGenre = '报告' | '官网' | '评测' | '百科' | '社区' | '无'
export type GeoGapType = '引用真空点' | '竞品覆盖点' | '弱覆盖点' | '名次缺口' | '品牌被错误描述点'
export type GeoChannel = 'A' | 'B' | 'C'
export type GeoDataNature = 'simulated' | 'real'
export type GeoQuestionStatus = 'ACTIVE' | 'RETIRED'
export type GeoTopicStatus = 'CANDIDATE' | 'SELECTED' | 'REJECTED'
export type GeoRunStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'CANCELLED' | 'CLOSED'
export type GeoItemStatus = 'PENDING' | 'DONE' | 'FAILED'

export interface GeoProject {
  id: number
  brand: string
  brandAliases: string
  industry: string
  competitors: string[]
  platforms: string[]
  status: 'ACTIVE' | 'PAUSED'
  autoCollect: 0 | 1
  autoCollectBy: string
  autoCollectAt: string | null
  note: string
  createdAt: string
  updatedAt: string
}

export interface GeoQuestion {
  id: number
  projectId: number
  libraryId?: number
  seq: string
  text: string
  type: GeoQuestionType
  scenario: string
  expectedAnswerForm: string
  priority: 'P0' | 'P1' | 'P2'
  status: GeoQuestionStatus
  createdAt: string
  updatedAt: string
}

export interface GeoAttachment {
  id: string
  name: string
  mime: string
  size: number
  kind: 'word' | 'pdf' | 'excel' | 'image' | 'other'
  base64?: string
  note?: string
}

/** 企业通用知识库：字段对齐需求文档图2。 */
export interface GeoEnterpriseKb {
  id: number
  projectId: number
  name: string
  legalName: string
  brandName: string
  brandShortName: string
  address: string
  phones: string
  website: string
  icpSubject: string
  profile: string
  endorsements: string
  promoImages: string
  trustMaterials: string
  attachments: GeoAttachment[]
  /** 绑定的宿主知识库项目（分类）名；为空表示不绑定。由用户自建，可任意选择。 */
  knowledgeProject: string
  createdAt: string
  updatedAt: string
}

/** 产品知识库（SKS 单品）：字段对齐需求文档产品知识库要求。 */
export interface GeoProductKb {
  id: number
  projectId: number
  name: string
  /** 绑定的宿主知识库项目（分类）名；为空表示不绑定。由用户自建，可任意选择。 */
  knowledgeProject: string
  spec: string
  category: string
  origin: string
  year: string
  harvestSeason: string
  grade: string
  treeType: string
  process: string
  flavor: string
  brewing: string
  storage: string
  positioning: string
  sellingPoints: string
  priceRange: string
  services: string
  other: string
  images: GeoAttachment[]
  createdAt: string
  updatedAt: string
}

/** 问题词库：同一项目可建多个，用于承接关键词蒸馏与人工批量问题。 */
export interface GeoQuestionLibrary {
  id: number
  projectId: number
  name: string
  keyword: string
  companyName: string
  createdAt: string
  updatedAt: string
}

export interface GeoChannelSource {
  key: string
  name: string
  hint: string
  accountMode: 'required' | 'optional'
  /** 账号缺失时的注册/开通链接。 */
  registerUrl?: string
  /** 官网来源是否需要官网地址，缺失时提示建站。 */
  needsSite?: boolean
  /** 登录/开通地址。 */
  loginUrl?: string
}

export interface GeoChannelCatalogItem {
  platform: string
  sources: GeoChannelSource[]
}

/** GEO 投放任务：问题 + 企业知识库 + 产品知识库 -> 多平台渠道账号投放。 */
export interface GeoDeliveryTask {
  id: number
  projectId: number
  name: string
  status: 'ACTIVE' | 'PAUSED'
  platforms: string[]
  /** platform -> source keys */
  channels: Record<string, string[]>
  /** `${platform}:${source}` -> 账号信息 */
  accounts: Record<string, string>
  questionId: number
  enterpriseKbId: number
  productKbId: number
  auto: boolean
  cron: string
  lastRunAt: string
  nextRunAt: string
  createdAt: string
  updatedAt: string
}

export interface GeoTaskRun {
  id: number
  taskId: number
  projectId: number
  platform: string
  source: string
  questionId: number
  status: 'SUCCESS' | 'FAILED'
  content: string
  aiIndexed: 0 | 1
  error: string
  createdAt: string
  updatedAt: string
}

export interface GeoTaskDiagnosis {
  id: number
  taskId: number
  projectId: number
  summary: string
  suggestions: string[]
  createdAt: string
}

export interface GeoBatch {
  id: number
  projectId: number
  periodLabel: string
  channel: GeoChannel
  dataNature: GeoDataNature
  platforms: string[]
  note: string
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface GeoObservation {
  id: number
  batchId: number
  questionId: number
  platform: string
  brandMentioned: 0 | 1
  rankPosition: number | null
  sentiment: GeoSentiment
  citationGenre: GeoCitationGenre
  citationDomains: string
  modelVersion: string
  answerExcerpt: string
  createdAt: string
  updatedAt: string
}

export interface GeoTopic {
  id: number
  projectId: number
  title: string
  gapType: GeoGapType
  questionId: number
  platformCount: number
  gapScore: number
  citableScore: number
  businessScore: number
  supplyScore: number
  styleBonus: number
  totalScore: number
  blacklisted: 0 | 1
  status: GeoTopicStatus
  note: string
  createdAt: string
  updatedAt: string
}

export interface GeoCollectItem {
  id: number
  runId: number
  projectId: number
  questionId: number
  platform: string
  status: GeoItemStatus
  attempts: number
  error: string
  observationId: number
  modelVersion: string
  rawAnswer: string | null
  answeredAt: string | null
  createdAt: string
  updatedAt: string
}

export interface GeoCollectRun {
  id: number
  projectId: number
  weekStart: string
  periodLabel: string
  mode: 'auto' | 'manual'
  status: GeoRunStatus
  planned: number
  done: number
  failed: number
  batchId: number
  startedAt: string | null
  finishedAt: string | null
  windowStart: string | null
  windowEnd: string | null
  lastError: string
  items: GeoCollectItem[]
  createdAt: string
  updatedAt: string
}

export type SkillInputType = 'TEXT' | 'TEXTAREA' | 'SELECT' | 'NUMBER'

export interface SkillInput {
  key: string
  label: string
  type: SkillInputType
  required: boolean
  placeholder: string
  options: string[]
}

export interface MktSkill {
  id: number
  /** 技能 key（与平台 mktSkillSchema.key 同名同义）。 */
  key: string
  name: string
  category: string
  description: string
  channel: string
  promptTemplate: string
  inputs: SkillInput[]
  outputFormat: string
  builtin: boolean
  enabled: boolean
  runCount: number
  createdAt: string
  updatedAt: string
}

export interface MktSkillRun {
  id: number
  skillId: number
  skillKey: string
  skillName: string
  status: 'RUNNING' | 'DONE' | 'FAILED'
  /** llm＝宿主模型生成；rule＝缺少模型时的规则式产出（不伪造文章内容）。 */
  mode: 'llm' | 'rule'
  input: Record<string, unknown>
  output: string
  artifactId: number
  /** 本次消耗的 token 数与积分（宿主未回报用量时为 0）。 */
  tokens: number
  points: number
  error: string
  createdAt: string
  finishedAt: string | null
}

export interface BrandContext {
  brandName: string
  industry: string
  positioning: string
  tone: string
  audiences: string[]
  keywords: string[]
  competitors: string[]
  updatedAt: string
}

export type MktArtifactReviewStatus = 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED'
export type MktArtifactPublishStatus = 'NONE' | 'PENDING' | 'PUBLISHED'

export interface MktArtifact {
  id: number
  title: string
  kind: string
  body: string
  status: 'DRAFT' | 'READY' | 'ARCHIVED'
  sourceRunId: number
  /** 内容审核（对齐平台 mktArtifactSchema.review*）：通过后进入渠道发布待办。 */
  reviewStatus: MktArtifactReviewStatus
  reviewRound: number
  reviewerId: string
  reviewedAt: string
  reviewNote: string
  /** 渠道发布（对齐平台 mktArtifactSchema.publish*）。 */
  publishStatus: MktArtifactPublishStatus
  publishChannel: string
  publishNote: string
  publishedAt: string
  createdAt: string
  updatedAt: string
}

/** 渠道连接（对齐平台 mktCapabilitySchema）：已连接的营销渠道账号。 */
export interface MktCapability {
  key: string
  name: string
  category: string
  connected: boolean
  accountName: string
  connectedAt: string
  lastSyncAt: string
  note: string
}

/** 定时任务（对齐平台 mktLoopSchema）。 */
export interface MktLoop {
  id: number
  skillKey: string
  skillName: string
  name: string
  cron: string
  enabled: boolean
  lastRunAt: string
  nextRunAt: string
  createdAt: string
}

/** 运行评估（对齐平台 mktEvalSchema）。 */
export interface MktEval {
  runId: number
  mode: 'llm' | 'rule'
  score: number
  dimensions: Array<{ name: string; score: number; note: string }>
  suggestions: string[]
  generatedAt: string
}

export interface NavCategory {
  id: number
  name: string
  parentId: number | null
  sortOrder: number
  visible: boolean
}

export interface NavItem {
  id: number
  categoryId: number
  title: string
  description: string
  url: string
  logoUrl: string
  sortOrder: number
  visible: boolean
}

export type DistributionMediaType = 'MOMENT' | 'ARTICLE'
export type DistributionLogStatus = 'FILLED' | 'SUCCESS' | 'FAILED'

export interface DistributionImage {
  name: string
  url: string
}

export interface DistributionVariant {
  title: string
  content: string
}

export interface DistributionContent {
  id: number
  title: string
  content: string
  mediaType: DistributionMediaType
  images: DistributionImage[]
  platformCodes: string[]
  autoPublish: boolean
  status: 'DRAFT' | 'DISTRIBUTED'
  tags: string
  lastDistributedAt: string | null
  variants: Record<string, DistributionVariant>
  createdAt: string
  updatedAt: string
}

/** 效果数据来源（对齐平台 DISTRIBUTION_METRIC_SOURCES）：EXTENSION＝媒体接口读取，MANUAL＝人工补录。 */
export type DistributionMetricSource = 'EXTENSION' | 'MANUAL'

export interface DistributionLog {
  id: number
  contentId: number
  platformCode: string
  platformName: string
  status: DistributionLogStatus
  publishedUrl: string
  errorMsg: string
  source: 'MANUAL' | 'AI'
  /** 平台侧作品标识（对齐平台 distributionLogSchema.publishedItemId），用于对齐是哪一条内容。 */
  publishedItemId: string
  views: number
  likes: number
  comments: number
  /** 效果来源与抓取时间（对齐平台 metricsSource / metricsCapturedAt）；未回写时为空串 / null。 */
  metricsSource: DistributionMetricSource | ''
  metricsCapturedAt: string | null
  createdAt: string
  updatedAt: string
}

/** 文章状态（对齐平台 mktArtifact 的 status / reviewStatus / publishStatus 三态）。 */
export type ArticleStatus = 'DRAFT' | 'READY' | 'PUBLISHED'

/** 文章：长文创作产物，富文本正文 + 多平台发布记录。 */
export interface Article {
  id: number
  title: string
  summary: string
  /** 受限 HTML 正文（白名单清洗后落库）。 */
  htmlBody: string
  plainText: string
  tags: string[]
  channel: string
  status: ArticleStatus
  reviewStatus: MktArtifactReviewStatus
  reviewRound: number
  reviewerId: string
  reviewedAt: string
  reviewNote: string
  publishStatus: MktArtifactPublishStatus
  wordCount: number
  coverImageUrl: string
  sourceRunId: number
  createdAt: string
  updatedAt: string
}

/** 文章的逐平台发布记录（字段对齐平台 distributionLogSchema）。 */
export interface ArticlePublishLog {
  id: number
  articleId: number
  platformCode: string
  platformName: string
  status: DistributionLogStatus
  title: string
  content: string
  publishedUrl: string
  publishedItemId: string
  errorMsg: string
  source: 'MANUAL' | 'AI'
  views: number
  likes: number
  comments: number
  metricsSource: DistributionMetricSource | ''
  metricsCapturedAt: string | null
  createdAt: string
  updatedAt: string
}

export type GrowthLeadType = 'KOL' | 'GOOGLE'
export type GrowthLeadStatus = 'NEW' | 'CONTACTED' | 'REPLIED' | 'QUALIFIED' | 'IGNORED'
export type GrowthIntentLevel = 'HOT' | 'WARM' | 'COLD'

export type WechatArticleStatus = 'DRAFT' | 'SENT' | 'PUBLISHED' | 'FAILED'

export interface WechatArticle {
  id: number
  title: string
  digest: string
  content: string
  author: string
  thumbMediaId: string
  status: WechatArticleStatus
  mediaId: string
  publishId: string
  error: string
  createdAt: string
  updatedAt: string
}

export interface GrowthEvidence {
  title: string
  url: string
  snippet: string
}

export interface GrowthLead {
  id: number
  type: GrowthLeadType
  name: string
  company: string
  title: string
  platform: string
  profileUrl: string
  contact: string
  email: string
  phone: string
  category: string
  followers: number
  tags: string[]
  score: number
  level: GrowthIntentLevel
  scoreReason: string
  opening: string
  risk: string
  status: GrowthLeadStatus
  notes: string
  source: string
  evidence: GrowthEvidence[]
  createdAt: string
  updatedAt: string
}

export interface OutreachRecord {
  id: number
  leadId: number
  channel: string
  draft: string
  finalText: string
  status: 'DRAFT' | 'SENT' | 'REPLIED' | 'FAILED'
  sentAt: string | null
  createdAt: string
  updatedAt: string
}

export interface FollowUpRecord {
  id: number
  leadId: number
  dueAt: string
  note: string
  status: 'PENDING' | 'DONE' | 'CANCELLED'
  createdAt: string
  updatedAt: string
}

/** 销售异议诊断记录：客户聊天诊断与生成话术，沉淀成本机可共享的信息库。 */
export interface ObjectionRecord {
  id: number
  /** 客户 / 公司名，检索与分组用。 */
  customer: string
  /** 销售阶段或场景，如「初次接触」「报价后」。 */
  stage: string
  /** 预设问题 key 或用户自定义异议。 */
  objection: string
  /** 诊断输入：粘贴的聊天文本。 */
  chatText: string
  /** 诊断输入：截图文件（本机路径），仅供支持图片的模型使用。 */
  screenshots: string[]
  /** 模型诊断：真实顾虑、需求画像。 */
  diagnosis: string
  /** 生成的话术。 */
  script: string
  /** 需要的证据材料。 */
  evidence: string
  /** 跟进动作。 */
  followUp: string
  tags: string[]
  /** 推送记录：渠道与结果。 */
  pushes: Array<{ channel: string; at: string; ok: boolean; note: string }>
  createdBy: string
  createdAt: string
  updatedAt: string
}

/** 预设异议问题库条目；内置项不可删除，只可停用。 */
export interface ObjectionPreset {
  key: string
  label: string
  group: string
  builtin: boolean
  enabled: boolean
}

export type CounterKey = 'projects' | 'questions' | 'batches' | 'observations' | 'topics' | 'runs' | 'items'
  | 'geoEnterpriseKbs' | 'geoProductKbs' | 'geoQuestionLibraries' | 'geoDeliveryTasks' | 'geoTaskRuns' | 'geoTaskDiagnoses'
  | 'skills' | 'skillRuns' | 'artifacts' | 'navCategories' | 'navItems'
  | 'distributionContents' | 'distributionLogs'
  | 'articles' | 'articlePublishLogs' | 'loops'
  | 'seoProjects' | 'seoAudits' | 'seoAuditPages' | 'seoAuditIssues'
  | 'seoKeywords' | 'seoClusters' | 'seoTrackers' | 'seoRankKeywords' | 'seoRankSnapshots'
  | 'seoLinkProspects' | 'seoProgrammaticRuns' | 'seoProgrammaticPages'
  | 'seoIndexnowSubmissions' | 'seoBaiduSubmissions' | 'seoReports'
  | 'acqLeads' | 'acqEvidence' | 'acqOutreach' | 'acqProfiles' | 'acqProfileEvents'
  | 'acqPlaybooks' | 'acqFollowUps' | 'acqQcReviews' | 'acqTasks'
  | 'scrmContacts' | 'scrmTags' | 'scrmCodes' | 'scrmWelcomes' | 'scrmMass'
  | 'scrmSops' | 'scrmSensitiveWords' | 'scrmMaterials'
  | 'leads' | 'outreach' | 'followUps'
  | 'objectionRecords' | 'objectionPresets'
  | 'wechatArticles'

/** 插件本地数据库；整体原子写回 store.json。 */
export interface MarketingDatabase {
  version: 1
  counters: Record<CounterKey, number>
  projects: GeoProject[]
  questions: GeoQuestion[]
  batches: GeoBatch[]
  observations: GeoObservation[]
  topics: GeoTopic[]
  runs: GeoCollectRun[]
  geoEnterpriseKbs: GeoEnterpriseKb[]
  geoProductKbs: GeoProductKb[]
  geoQuestionLibraries: GeoQuestionLibrary[]
  geoDeliveryTasks: GeoDeliveryTask[]
  geoTaskRuns: GeoTaskRun[]
  geoTaskDiagnoses: GeoTaskDiagnosis[]
  skills: MktSkill[]
  skillRuns: MktSkillRun[]
  artifacts: MktArtifact[]
  brandContext: BrandContext | null
  navCategories: NavCategory[]
  navItems: NavItem[]
  distributionContents: DistributionContent[]
  distributionLogs: DistributionLog[]
  articles: Article[]
  articlePublishLogs: ArticlePublishLog[]
  capabilities: MktCapability[]
  loops: MktLoop[]
  seoProjects: SeoProject[]
  seoAudits: SeoAudit[]
  seoAuditPages: SeoAuditPage[]
  seoAuditIssues: SeoAuditIssue[]
  seoKeywords: SeoKeyword[]
  seoClusters: SeoKeywordCluster[]
  seoTrackers: SeoRankTracker[]
  seoRankKeywords: SeoRankKeyword[]
  seoRankSnapshots: SeoRankSnapshot[]
  seoLinkProspects: SeoLinkProspect[]
  seoProgrammaticRuns: SeoProgrammaticRun[]
  seoProgrammaticPages: SeoProgrammaticPage[]
  seoIndexnowSubmissions: SeoIndexnowSubmission[]
  seoBaiduSubmissions: SeoBaiduSubmission[]
  seoReports: SeoReport[]
  acqLeads: AcqLead[]
  acqEvidence: AcqLeadEvidence[]
  acqOutreach: AcqOutreach[]
  acqProfiles: AcqProfile[]
  acqProfileEvents: AcqProfile['events']
  acqPlaybooks: AcqPlaybook[]
  acqFollowUps: AcqFollowUp[]
  acqQcReviews: AcqQcReview[]
  acqTasks: AcqTask[]
  scrmContacts: ScrmContact[]
  scrmTags: ScrmTag[]
  scrmCodes: ScrmCode[]
  scrmWelcomes: ScrmWelcome[]
  scrmMass: ScrmMass[]
  scrmSops: ScrmSop[]
  scrmSensitiveWords: ScrmSensitiveWord[]
  scrmMaterials: ScrmMaterial[]
  leads: GrowthLead[]
  outreach: OutreachRecord[]
  followUps: FollowUpRecord[]
  objectionRecords: ObjectionRecord[]
  objectionPresets: ObjectionPreset[]
  wechatArticles: WechatArticle[]
}

export interface GeoMetrics {
  total: number
  mentioned: number
  listed: number
  negative: number
  mentionRate: number
  listRate: number
  avgRank: number | null
  negativeRate: number
  citationQuality: number
  exposureScore: number
  tier: string
}

export interface GeoGap {
  questionId: number
  type: string
  priority: string
  text: string
  gapType: string
  detail: string
  platforms: string[]
  suggestForm: string
}

export interface GeoReport {
  project: GeoProject & { brandAliasList: string[] }
  questions: GeoQuestion[]
  batches: Array<GeoBatch & { observationCount: number }>
  current: (GeoBatch & { observationCount: number }) | null
  baseline: GeoBatch | null
  metrics: GeoMetrics | null
  prevMetrics: GeoMetrics | null
  platforms: Array<{
    platform: string
    total: number
    mentioned: number
    mentionRate?: number
    prevMentionRate?: number | null
    momRate?: number | null
    investmentCount?: number
    listed: number
    avgRank: number | null
    topCitation: string
    tip: string
  }>
  competitors: Array<{
    name: string
    mentionRate: number
    coverGap: number
    listRate: number | null
    avgRank: number | null
    exposureScore: number | null
    topics?: string[]
  }>
  gaps: GeoGap[]
  actions: Array<{
    action: string
    skill: string
    owner: string
    priority: string
    due: string
  }>
  summary: string[]
}

export interface PressPlatform {
  name: string
  url: string
  languages: string[]
  pricing: 'paid' | 'free'
  intro: string
}

// ---------- 企微 SCRM（字段对齐平台 packages/contracts/src/wecom-scrm.ts） ----------

export type ScrmContactStatus = 'ACTIVE' | 'LOST'
export type ScrmStaffStrategy = 'ROUND_ROBIN' | 'FIXED' | 'WEIGHTED'
export type ScrmMassType = 'CONTACT' | 'CHAT' | 'MOMENT'
export type ScrmMassStatus = 'DRAFT' | 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'SUBMITTED' | 'DONE' | 'PARTIAL' | 'FAILED'
export type ScrmSopTrigger = 'JOIN' | 'TAG' | 'KEYWORD' | 'SCHEDULE' | 'MANUAL'
export type ScrmSopAction = 'WELCOME' | 'MATERIAL' | 'MASS' | 'TASK' | 'NOTIFY' | 'TAG'
export type ScrmSensitiveAction = 'ALERT' | 'BLOCK' | 'REPLACE'
export type ScrmSensitiveDirection = 'INBOUND' | 'OUTBOUND' | 'CHAT'
export type ScrmMaterialType = 'TEXT' | 'IMAGE' | 'LINK' | 'MINIPROGRAM' | 'FILE'
export type ScrmFieldType = 'TEXT' | 'SELECT' | 'MULTI' | 'DATE' | 'PHONE' | 'EMAIL' | 'NUMBER' | 'BIRTHDAY' | 'IMAGE'
export type ScrmTagSource = 'WECOM' | 'AUTO' | 'MANUAL'

export interface ScrmSettings {
  configured: boolean
  corpId: string
  corpName: string
  agentId: string
  status: string
  enabled: boolean
  hasContactSecret: boolean
  hasAppSecret: boolean
  hasCallback: boolean
  callbackUrl: string
  syncSource: string
  qidianPaused: boolean
  lastSyncAt: string
  lastSyncResult: string
}

export interface ScrmContactTag {
  id: number
  name: string
  groupName: string
  source: ScrmTagSource
}

export interface ScrmContactFieldValue {
  fieldKey: string
  label?: string
  type?: string
  value: string | string[]
}

export interface ScrmContact {
  id: number
  externalUserId: string
  name: string
  avatar: string
  gender: string
  region: string
  remark: string
  description: string
  status: ScrmContactStatus
  sourceCodeId: number
  sourceCodeName: string
  addedAt: string
  lostAt: string
  lostReason: string
  lastInteractionAt: string
  staff: Array<{ staffUserId: string; name: string }>
  tags: ScrmContactTag[]
  chatCount: number
  fields: ScrmContactFieldValue[]
}

export interface ScrmTag {
  id: number
  name: string
  groupName: string
  source: ScrmTagSource
}

export interface ScrmCodeStaff {
  staffUserId: string
  weight: number
  dailyLimit: number
}

export interface ScrmCode {
  id: number
  name: string
  groupName: string
  configId: string
  qrUrl: string
  scene: string
  tagIds: number[]
  tagNames: string[]
  welcomeId: number
  staffStrategy: ScrmStaffStrategy
  dailyLimit: number
  status: string
  scanned: number
  added: number
  staff: ScrmCodeStaff[]
  createdAt: string
}

export interface ScrmWelcome {
  id: number
  name: string
  scope: string
  text: string
}

export interface ScrmMassContent {
  text: string
  linkUrl: string
  linkTitle: string
  linkDesc: string
  imageMediaId: string
  miniProgram: { appId: string; title: string; page: string }
}

export interface ScrmMass {
  id: number
  type: ScrmMassType
  name: string
  targetFilter: { tagIds: number[]; staffUserIds: string[]; contactIds: number[]; addedFrom: string; addedTo: string }
  content: ScrmMassContent
  status: ScrmMassStatus
  scheduledAt: string
  submittedAt: string
  reviewNote: string
  total: number
  sent: number
  failed: number
  unknown: number
  createdAt: string
}

export interface ScrmSop {
  id: number
  name: string
  trigger: ScrmSopTrigger
  triggerConfig: Record<string, unknown>
  actions: Array<{ kind: ScrmSopAction; config: Record<string, unknown> }>
  enabled: boolean
  version: number
  createdAt: string
}

export interface ScrmSensitiveWord {
  id: number
  group: string
  word: string
  action: ScrmSensitiveAction
  direction: ScrmSensitiveDirection
  replacement: string
  enabled: boolean
  createdAt: string
}

export interface ScrmMaterial {
  id: number
  type: ScrmMaterialType
  title: string
  content: string
  assetId: number
  link: string
  miniProgram: Record<string, unknown>
  createdAt: string
}

// ---------- AI 获客（字段对齐平台 packages/contracts/src/acquisition.ts） ----------

export type AcqLeadStatus = 'NEW' | 'CONTACTED' | 'REPLIED' | 'QUALIFIED' | 'IGNORED' | 'CONVERTED'
export type AcqContactField = 'email' | 'wechat' | 'phone' | 'homepage'
export type AcqContactVisibility = 'PROFILE_PUBLIC' | 'BIO_PUBLIC'
export type AcqEvidenceSource = 'SEARCH' | 'COMMENT' | 'POST' | 'PROFILE'
export type AcqOutreachStatus = 'DRAFT' | 'QUEUED' | 'SENDING' | 'SENT' | 'REPLIED' | 'FAILED' | 'BLOCKED' | 'CANCELLED'
export type AcqReceiptStatus = 'PENDING' | 'DELIVERED' | 'READ' | 'REPLIED' | 'FAILED' | 'UNKNOWN'
export type AcqBusinessStatus = 'NEW' | 'ENGAGED' | 'INTENT' | 'WON' | 'LOST'
export type AcqPlaybookStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'
export type AcqFollowUpStatus = 'PENDING' | 'SENT' | 'FAILED' | 'DONE' | 'CANCELLED'

export interface AcqLeadContact {
  field: AcqContactField
  value: string
  visibility: AcqContactVisibility
}

export interface AcqLeadEvidence {
  id: number
  leadId: number
  runId: number
  sourceType: AcqEvidenceSource
  url: string
  excerpt: string
  summary: string
  contacts: AcqLeadContact[]
  capturedAt: string
}

export interface AcqLead {
  id: number
  platform: string
  platformUserId: string
  nickname: string
  profileUrl: string
  intentScore: number
  intentLevel: 'HOT' | 'WARM' | 'COLD'
  intentTags: string[]
  scoreMode: 'rule' | 'llm'
  scoreReason: string
  status: AcqLeadStatus
  blockReason: string
  ownerUserId: string
  evidenceCount: number
  contactCount: number
  firstSeenAt: string
  lastSeenAt: string
  /** 详情：证据、去重联系方式、开场与风险、已发触达。 */
  evidence: AcqLeadEvidence[]
  contacts: Array<AcqLeadContact & { url: string; capturedAt: string }>
  opening: string
  risk: string
  outreach: Array<{ id: number; channel: string; action: string; status: string; receiptStatus: string; sentAt: string; finalText: string }>
}

export interface AcqOutreach {
  id: number
  leadId: number
  leadNickname: string
  platform: string
  channel: string
  action: string
  targetUrl: string
  externalUserId: string
  draft: string
  finalText: string
  status: AcqOutreachStatus
  moderation: string
  moderationNote: string
  blockedReason: string
  scheduledAt: string
  sentAt: string
  receiptStatus: string
  receiptRef: string
  retryCount: number
  createdBy: string
  createdAt: string
}

export interface AcqProfile {
  id: number
  crmLeadId: number
  channelPeerKey: string
  displayName: string
  businessStatus: AcqBusinessStatus
  purpose: string
  source: string
  budget: string
  timeline: string
  decisionRole: string
  objections: string[]
  tags: string[]
  healthScore: number
  ownerUserId: string
  nextActionAt: string
  lastContactAt: string
  createdAt: string
  updatedAt: string
  /** 事件流（详情）。 */
  events: Array<{ id: number; profileId: number; kind: string; refId: number; summary: string; createdAt: string }>
  followUps: Array<{ id: number; followUpAt: string; reason: string; status: string; retryCount: number }>
}

export interface AcqPlaybook {
  id: number
  name: string
  goal: string
  persona: {
    alias: string
    personality: string
    canDo: string[]
    cannotDo: string[]
    tone: string
    format: string
    maxLinks: number
  }
  boundaries: {
    noPricePromise: boolean
    noTimelinePromise: boolean
    noCompensationPromise: boolean
    noCustomPromise: boolean
    noFabricatedCases: boolean
    extra: string[]
  }
  escalation: { triggers: string[]; handoffText: string; agentUserIds: string[] }
  openers: Array<{ scene: string; text: string }>
  objections: Array<{ topic: string; acknowledge: string; conclusion: string; evidence: string; nextStep: string }>
  status: AcqPlaybookStatus
  currentVersion: number
  createdAt: string
  updatedAt: string
}

export interface AcqFollowUp {
  id: number
  profileId: number
  profileName: string
  channelPeerKey: string
  externalUserId: string
  channel: string
  accountId: string
  followUpAt: string
  reason: string
  contextSummary: string
  status: AcqFollowUpStatus
  sentText: string
  retryCount: number
  completedAt: string
  createdAt: string
}

export interface AcqQcReview {
  id: number
  conversationId: number
  agentUserId: string
  playbookId: number
  score: number
  dimensions: Array<{ key: string; name: string; score: number; note: string }>
  issues: Array<{ dimension: string; quote: string; problem: string; rewrite: string }>
  suggestions: string[]
  mode: 'rule' | 'llm'
  createdAt: string
}

export type AcqTaskKind = 'LEAD_IMPORT' | 'GOOGLE_PROSPECT'
export type AcqTaskStatus = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED'
export type AcqTaskChannelStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED' | 'SKIPPED'

/** 任务内单个获客渠道的执行记录：搜索词、已读页数、找到的候选数与失败原因。 */
export interface AcqTaskChannelRun {
  key: string
  label: string
  method: 'media' | 'google'
  status: AcqTaskChannelStatus
  queries: string[]
  pagesRead: number
  found: number
  warning: string
}

/** 任务产出的候选客户；导入时映射为线索并保留来源页作为证据。 */
export interface AcqTaskCandidate {
  name: string
  company: string
  platform: string
  profileUrl: string
  contact: string
  category: string
  notes: string
  sourceUrl: string
  channel: string
}

/**
 * 获客任务：提交后立即返回，后台持续执行并按渠道推进。
 * 执行进度写回本机库，面板轮询展示；进程重启时未完成任务标记为中断。
 */
export interface AcqTask {
  id: number
  kind: AcqTaskKind
  prompt: string
  channelKeys: string[]
  channelLabels: string[]
  maxResults: number
  model: string
  status: AcqTaskStatus
  stage: string
  channels: AcqTaskChannelRun[]
  candidates: AcqTaskCandidate[]
  warnings: string[]
  error: string
  cancelRequested: boolean
  imported: number
  duplicate: number
  /** Google 潜客的完整结果（answer/sources/searchQueries/pagesRead 等），完成后面板直接渲染。 */
  result: unknown
  createdAt: string
  startedAt: string
  finishedAt: string
}

export interface AcqDashboard {
  range: { from: string; to: string }
  funnel: Array<{ stage: string; label: string; count: number; rate: number }>
  channels: Array<{
    key: string
    label: string
    leads: number
    contacted: number
    replied: number
    qualified: number
    promoted: number
    conversionRate: number
  }>
}

// ---------- SEO 优化（字段对齐平台 packages/contracts/src/seo.ts） ----------

export type SeoAuditStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED'
export type SeoSeverity = 'CRITICAL' | 'WARNING' | 'INFO'
export type SeoFetchStatus = 'OK' | 'BLOCKED' | 'TIMEOUT' | 'NON_HTML' | 'ERROR'
export type SeoDevice = 'MOBILE' | 'DESKTOP'
export type SeoFrequency = 'DAILY' | 'WEEKLY' | 'MONTHLY'
export type SeoKeywordSource = 'DATAFORSEO' | 'AI' | 'GSC'
export type SeoKeyPageRole = 'HUB' | 'CONTENT' | 'MONEY' | 'OTHER'
export type SeoRunStatus = 'PENDING' | 'RUNNING' | 'DONE' | 'FAILED'

export interface SeoKeyPage {
  url: string
  role: SeoKeyPageRole
}

export interface SeoProject {
  id: number
  domain: string
  brandName: string
  locationCode: number
  languageCode: string
  competitors: string[]
  keyPages: SeoKeyPage[]
  note: string
  createdAt: string
  updatedAt: string
}

export interface SeoAudit {
  id: number
  projectId: number
  startUrl: string
  maxPages: number
  status: SeoAuditStatus
  phase: string
  healthScore: number | null
  pageCount: number
  issueCount: number
  criticalCount: number
  warningCount: number
  errorCode: string
  createdAt: string
  finishedAt: string | null
}

export interface SeoAuditPage {
  id: number
  auditId: number
  url: string
  fetchStatus: SeoFetchStatus
  title: string
  metaDescription: string
  canonical: string
  h1: string[]
  wordCount: number
  imageCount: number
  imagesMissingAlt: number
  internalLinks: number
  externalLinks: number
  hasJsonLd: boolean
  bytes: number
  blockingScripts: number
  inSitemap: boolean
}

export interface SeoAuditIssue {
  id: number
  auditId: number
  pageId: number | null
  url: string
  type: string
  typeLabel: string
  severity: SeoSeverity
  detail: string
  fixHint: string
}

export interface SeoKeyword {
  id: number
  projectId: number
  keyword: string
  tags: string[]
  clusterId: number | null
  volume: number | null
  cpc: number | null
  difficulty: number | null
  intent: string
  source: SeoKeywordSource
  metricsAt: string | null
  createdAt: string
}

export interface SeoKeywordCluster {
  id: number
  projectId: number
  name: string
  intent: string
  mappedPageUrl: string
  keywordCount: number
}

export interface SeoRankTracker {
  id: number
  projectId: number
  domain: string
  locationCode: number
  languageCode: string
  device: SeoDevice
  depth: number
  frequency: SeoFrequency
  reads: number
  nextRunAt: string | null
  enabled: boolean
  keywordCount: number
  lastPosition: number | null
  createdAt: string
}

export interface SeoRankKeyword {
  id: number
  trackerId: number
  keyword: string
  pinned: boolean
  lastPosition: number | null
}

export interface SeoRankSnapshot {
  keyword: string
  device: string
  position: number | null
  url: string
  checkedAt: string
}

export interface SeoBacklinkOverview {
  available: boolean
  totalBacklinks: number
  referringDomains: number
  followLinks: number
  nofollowLinks: number
  anchors: Array<{ text: string; count: number }>
  queriedAt: string | null
}

export interface SeoCompetitorOverview {
  available: boolean
  domain: string
  organicKeywords: number
  organicTraffic: number
  backlinks: number
  referringDomains: number
  rankedKeywords: Array<{ keyword: string; position: number; volume: number | null }>
  overlap: Array<{ keyword: string; myPosition: number | null; theirPosition: number }>
}

export interface SeoLocalTracker {
  id: number
  projectId: number
  businessName: string
  keyword: string
  centerLat: number
  centerLng: number
  gridSize: number
  radiusKm: number
  createdAt: string
}

export interface SeoLinkProspect {
  id: number
  projectId: number
  domain: string
  url: string
  sourceQuery: string
  contactEmail: string
  contactUrl: string
  outreachAngle: string
  status: string
  draftArtifactId: number | null
  note: string
  createdAt: string
}

export interface SeoProgrammaticRun {
  id: number
  projectId: number
  tableId: number
  tableName: string
  keywordPattern: string
  rowCount: number
  status: SeoRunStatus
  createdAt: string
}

export interface SeoProgrammaticPage {
  id: number
  runId: number
  slug: string
  title: string
  metaDescription: string
  body: string
  jsonLd: string
}

export interface SeoIndexnowKey {
  keyValue: string
  verifiedAt: string | null
  keyFileUrl: string
}

export interface SeoIndexnowSubmission {
  id: number
  urls: string[]
  responseCode: number
  submittedBy: string
  createdAt: string
}

export interface SeoBaiduCredential {
  site: string
  configured: boolean
}

export interface SeoBaiduSubmission {
  id: number
  urls: string[]
  success: number
  remain: number | null
  notValid: string[]
  submittedBy: string
  createdAt: string
}

export interface SeoReport {
  id: number
  title: string
  body: string
  status: string
  shareUrl: string
  createdAt: string
}

export interface SeoSchemaResult {
  jsonLd: string
  valid: boolean
  issues: string[]
  mode: 'llm' | 'rule'
}
