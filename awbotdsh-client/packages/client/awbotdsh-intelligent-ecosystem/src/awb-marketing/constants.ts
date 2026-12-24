import type {
  GeoCitationGenre,
  GeoGapType,
  GeoQuestionType,
  GeoSentiment,
  MarketingFeature,
  MarketingGroupKey,
} from './types.ts'

/** GEO 监控平台；与原企业平台保持同一口径。 */
export const GEO_PLATFORMS = [
  'DeepSeek',
  '豆包',
  '元宝',
  'Kimi',
  '千问',
  'GLM',
  'MiMo',
  'MiniMax',
  'GPT',
  'Claude',
  'Gemini',
  'Grok',
] as const

export type GeoPlatform = (typeof GEO_PLATFORMS)[number]

export const GEO_QUESTION_TYPES: ReadonlyArray<{ type: GeoQuestionType; target: number; share: number }> = [
  { type: '品类词', target: 12, share: 40 },
  { type: '决策词', target: 8, share: 25 },
  { type: '竞品对比词', target: 8, share: 25 },
  { type: '品牌词', target: 2, share: 10 },
]

export const GEO_SENTIMENTS: readonly GeoSentiment[] = ['正面', '中性', '负面', '未提及']
export const GEO_CITATION_GENRES: readonly GeoCitationGenre[] = ['报告', '官网', '评测', '百科', '社区', '无']
export const GEO_GAP_TYPES: readonly GeoGapType[] = [
  '引用真空点',
  '竞品覆盖点',
  '弱覆盖点',
  '名次缺口',
  '品牌被错误描述点',
]

/** 自动采集窗口：本地时间每周日 02:00–06:00，未跑完顺延到次日同窗口。 */
export const COLLECT_WINDOW_DAY = 0
export const COLLECT_WINDOW_START_HOUR = 2
export const COLLECT_WINDOW_END_HOUR = 6
export const COLLECT_MAX_ATTEMPTS = 3
export const COLLECT_ITEM_GAP_MS = 500
export const COLLECT_ASK_MAX_TOKENS = 3000
export const COLLECT_PARSE_MAX_TOKENS = 1200

/** 功能分组：与平台营销工具页一致；新媒体运营排在最前。 */
export const MARKETING_GROUPS: ReadonlyArray<{ key: MarketingGroupKey; label: string; desc: string }> = [
  { key: 'newmedia', label: '新媒体运营', desc: '多平台账号矩阵、矩阵群发与私信运营（采集与监控已迁至智慧分析的数据采集）' },
  { key: 'acquisition', label: '获客与转化', desc: '找线索、加客户、把咨询变成商机' },
  { key: 'content', label: '内容与搜索增长', desc: '写作、分发、SEO / GEO 与营销技能' },
  { key: 'data', label: '数据与线索挖掘', desc: '按条件批量取数，结果沉淀为线索' },
  { key: 'touch', label: '触达与客户运营', desc: '外呼、邮件、企点客户运营' },
]

/**
 * 营销面板主页的自媒体运营分组：紧跟「内容与搜索增长」显示，把内容分发、
 * 公众号长文与社媒帖文收在一起。面板按此把卡片从原分组移出显示，
 * 功能仍按 MARKETING_FEATURES 的 group 存储，数据归属不变。
 */
export const SELF_MEDIA_GROUP_AFTER: MarketingGroupKey = 'content'

/** 自媒体运营分组收录的功能 id：多平台内容分发与公众号内容（长文/公众号两个入口）。 */
export const SELF_MEDIA_FEATURE_IDS = ['distribution', 'wechat-mp'] as const

/** 自媒体运营分组收录的技能 key：长文创作与社媒多平台帖文。 */
export const SELF_MEDIA_SKILL_KEYS = ['content-blog', 'social-post'] as const

/**
 * 营销功能目录：与平台营销工具页的四个分组对齐。
 * 只登记插件能独立运行的工具；依赖平台后端代理或外部企业账号直连的
 * 问卷、活码、国际独立站、SalesBuddy 不纳入（见 README「营销工具插件化范围」）。
 */
export const MARKETING_FEATURES: readonly MarketingFeature[] = [
  {
    // 新媒体矩阵运营：复刻 CreatorHub 的多平台矩阵工作台；达人建联并为其子功能。
    id: 'creator-hub',
    name: '新媒体矩阵运营',
    description: '11 平台账号矩阵、增长预警、文案提取与 AI 拆解、矩阵群发与私信、任务队列、风控、通知与 MCP；达人建联作为子功能，需配置 AIPDD API Key。采集与监控（首页推荐流、关键词采集、采集方案、主页作品监控、评论监控、弹幕监控）已迁至智慧分析的数据采集。',
    status: 'ready',
    tags: ['账号矩阵', '多平台采集', '矩阵群发', '达人建联'],
    group: 'newmedia',
  },
  {
    id: 'geo',
    name: 'GEO-AI引擎优化',
    description: '监控品牌在生成式 AI 回答中的可见度：问题库、采集批次、可见度报告、缺口与选题池。',
    status: 'ready',
    tags: ['AI 搜索', '品牌可见度', '内容增长'],
    group: 'content',
  },
  {
    // 入口卡：技能库的卡片（技能、文章、内容资产、品牌上下文、渠道连接、循环）都在营销技能详情页内。
    id: 'skills',
    name: '营销技能',
    description: '内容、社媒、邮件、SEO、广告、调研与销售七类营销技能，含长文创作、文章、内容资产、品牌上下文、渠道连接与定时任务；填参数即用宿主模型生成。',
    status: 'ready',
    tags: ['内容生产', '品牌上下文', '长文创作'],
    group: 'content',
  },
  {
    id: 'nav',
    name: '出海导航',
    description: '出海常用站点目录：网络与基础设施、跨境电商、支付、广告流量、内容社媒、物流合规与服务商，可自行增删维护。',
    status: 'ready',
    tags: ['出海', '站点目录', '本地可维护'],
    group: 'content',
  },
  {
    id: 'seo',
    name: 'SEO 优化',
    description: '站点体检、关键词研究与聚类、排名跟踪、竞品洞察、外链机会、程序化页面、结构化数据与收录提交、SEO 报告。',
    status: 'ready',
    tags: ['站点体检', '关键词', '排名', '结构化数据'],
    group: 'content',
  },
  {
    id: 'distribution',
    name: '多平台内容分发',
    description: '一份内容生成多平台文案，按平台打开发布页、复制文案并回写发布结果与效果；账号与登录态留在你自己的浏览器里。',
    status: 'ready',
    tags: ['内容分发', '多平台', '半自动'],
    group: 'content',
  },
  {
    id: 'wechat-mp',
    name: '公众号内容',
    description: 'AI 生成公众号文章（标题、摘要、HTML 正文），确认后保存草稿并发送到公众号草稿箱或提交发布。',
    status: 'ready',
    tags: ['公众号', 'AI 创作', '草稿发送'],
    group: 'content',
  },
  {
    id: 'scrm',
    name: '企微 SCRM',
    description: '以企业微信为客户唯一来源的本地镜像：客户与标签、活码与欢迎语、群发（人工确认不可关闭）、SOP、敏感词与素材；凭据为你自己的企微信息。',
    status: 'ready',
    tags: ['企微', '客户镜像', '群发', 'SOP'],
    group: 'acquisition',
  },
  {
    id: 'google-leads',
    name: 'AI Google 潜客数据挖掘',
    description: 'AI 先规划 Google 搜索词，再逐个读取公开结果页正文，按提示词整理潜客候选并沉淀为线索交给 AI 评分。',
    status: 'ready',
    tags: ['SerpAPI', 'AI 读网页', '线索沉淀'],
    group: 'acquisition',
  },
  {
    id: 'acq',
    name: 'AI 获客',
    description: '线索雷达、触达编排、客户档案、销售剧本、跟进计划与质检看板；采集与私信/评论触达为半自动，服务端做评分、风控与回执。',
    status: 'ready',
    tags: ['线索雷达', '触达编排', '销售剧本', '质检看板'],
    group: 'acquisition',
  },
  {
    id: 'kol',
    name: '达人建联',
    description: '对接 AIworkin 建联资源：按营销达人 / 社群 / 个人 / 企业（法人）分类搜索与筛选，查看联系方式并一键新增到本地达人库。需先在「应用基础设置 → API 聚合设置」配置 AIPDD API Key。',
    status: 'ready',
    tags: ['AIworkin', '达人库', '建联话术'],
    group: 'acquisition',
    // 卡片已并入「新媒体矩阵运营」的子功能，主页不再显示。
    hidden: true,
  },
  {
    id: 'objection',
    name: '销售技能',
    description: '预设异议问题库 + 粘贴客户聊天文本诊断真实顾虑，生成可照读话术，沉淀成本机信息库并可推送到企业微信 / 公众号；含销售异议应对话术（共情-证据-推进模板）。',
    status: 'ready',
    tags: ['销售赋能', '异议诊断', '应对话术', '信息库'],
    group: 'acquisition',
  },
]
