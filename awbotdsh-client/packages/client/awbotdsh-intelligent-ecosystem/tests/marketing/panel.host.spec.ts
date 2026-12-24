// @vitest-environment jsdom
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = {
  features: [
    {
      id: 'creator-hub',
      name: '新媒体矩阵运营',
      description: '11 平台矩阵工作台。',
      status: 'ready',
      tags: ['矩阵'],
      group: 'newmedia',
    },
    {
      id: 'geo',
      name: 'GEO-AI引擎优化',
      description: '监控品牌在生成式 AI 回答中的可见度。',
      status: 'ready',
      tags: ['AI 搜索'],
    },
    {
      id: 'skills',
      name: '营销技能库',
      description: '内容、社媒、邮件等营销技能。',
      status: 'ready',
      tags: ['内容生产'],
    },
    {
      id: 'nav',
      name: '出海导航',
      description: '出海常用站点目录。',
      status: 'ready',
      tags: ['出海'],
    },
    {
      id: 'distribution',
      name: '多平台内容分发',
      description: '一份内容分发到多个平台。',
      status: 'ready',
      tags: ['内容分发'],
    },
    {
      id: 'seo',
      name: 'SEO 优化',
      description: '站点体检、关键词、排名与外链。',
      status: 'ready',
      tags: ['SEO'],
    },
    {
      id: 'acq',
      name: 'AI 获客',
      description: '线索雷达与触达编排。',
      status: 'ready',
      tags: ['获客'],
    },
    {
      id: 'scrm',
      name: '企微 SCRM',
      description: '企微客户镜像与群发。',
      status: 'ready',
      tags: ['企微'],
    },
    {
      id: 'wechat-mp',
      name: '公众号内容',
      description: 'AI 创作公众号文章并发送到草稿箱。',
      status: 'ready',
      tags: ['公众号'],
    },
    {
      id: 'kol',
      name: '达人建联',
      description: '达人目录与建联。',
      status: 'ready',
      tags: ['达人'],
    },
    {
      id: 'google-leads',
      name: 'Google 潜客数据挖掘',
      description: '搜索网页并沉淀线索。',
      status: 'ready',
      tags: ['搜索'],
    },
  ],
  settings: { parserSelection: null, modelBindings: {} },
  meta: {
    platforms: ['DeepSeek', '豆包'],
    availablePlatforms: [],
    questionTypes: [{ type: '品类词', target: 12, share: 40 }],
    sentiments: ['正面', '中性', '负面', '未提及'],
    citationGenres: ['报告', '官网', '评测', '百科', '社区', '无'],
    gapTypes: ['引用真空点', '竞品覆盖点', '弱覆盖点', '名次缺口', '品牌被错误描述点'],
    pressLanguages: [{ value: 'zh', label: '中文' }],
    pressPricing: [{ value: 'paid', label: '付费发稿' }, { value: 'free', label: '免费渠道' }],
    pressPlatforms: [{ name: '投媒网', url: 'https://toumeiw.cn/', languages: ['zh'], pricing: 'paid', intro: '软文发稿' }],
    dataDir: '/tmp/awbotdsh-marketing',
  },
  projects: [{ id: 1, brand: '星链传媒', industry: '本地生活服务', competitors: [], platforms: ['DeepSeek'], brandAliasList: [] }],
  modelCatalog: { providers: [], defaultSelection: null },
  platformKey: { configured: true, masked: 'sk-••••' },
  serpKey: { configured: true, masked: 'ser••••test' },
}

const projectDetail = {
  project: state.projects[0],
  questions: [],
  questionLibraries: [],
  enterpriseKbs: [],
  productKbs: [],
  deliveryTasks: [],
  batches: [],
  topics: [],
  auto: {
    enabled: false,
    updatedBy: '',
    updatedAt: null,
    weekStart: '2026-11-29T00:00:00.000Z',
    weekLabel: '2026-W48',
    windowStart: null,
    windowEnd: null,
    inWindow: false,
    questionCount: 0,
    usablePlatforms: [],
    skippedPlatforms: ['DeepSeek（未绑定模型）'],
    plannedPerRun: 0,
    currentRun: null,
    recentRuns: [],
  },
}

const report = {
  project: state.projects[0],
  questions: [],
  batches: [],
  current: null,
  baseline: null,
  metrics: null,
  prevMetrics: null,
  platforms: [],
  competitors: [],
  gaps: [],
  actions: [],
  summary: [],
}

const dashboardState = {
  projectId: 1,
  generatedAt: '2026-12-17T00:00:00.000Z',
  platforms: [{ platform: 'DeepSeek', answers: 2, indexed: 1, mentionRate: 0.5, prevMentionRate: 0.25, momRate: 100, investmentCount: 3, lastInvestmentAt: '' }],
  competitorTopics: [{ questionId: 1, question: '星链传媒和竞品A怎么选', competitors: ['竞品A'], platforms: ['DeepSeek'] }],
  diagnosis: { id: 1, taskId: 0, projectId: 1, summary: '本周诊断摘要', suggestions: ['补充薄弱平台内容'], createdAt: '2026-12-17T00:00:00.000Z' },
  weeklyDue: false,
}

const skillsState = {
  skills: [{
    id: -1,
    key: 'content-blog',
    name: '长文创作',
    category: 'CONTENT',
    description: '按主题与受众产出结构化长文。',
    channel: '官网 / 公众号',
    promptTemplate: '围绕「{{topic}}」写作。',
    inputs: [],
    outputFormat: 'MARKDOWN',
    builtin: true,
    enabled: true,
    runCount: 0,
    createdAt: '',
    updatedAt: '',
  }, {
    id: -2,
    key: 'ads-copy',
    name: '广告投放文案 A/B',
    category: 'ADS',
    description: '产出 3 组广告标题与描述，给出差异化假设。',
    channel: '信息流 / 搜索',
    promptTemplate: '围绕「{{sellingPoint}}」输出 3 组 A/B 文案。',
    inputs: [],
    outputFormat: 'MARKDOWN',
    builtin: true,
    enabled: true,
    runCount: 0,
    createdAt: '',
    updatedAt: '',
  }, {
    id: -3,
    key: 'market-research',
    name: '竞品调研提纲',
    category: 'RESEARCH',
    description: '围绕竞品与目标客群生成调研提纲与访谈问题。',
    channel: '调研',
    promptTemplate: '研究主题「{{topic}}」，输出调研提纲。',
    inputs: [],
    outputFormat: 'BRIEF',
    builtin: true,
    enabled: true,
    runCount: 0,
    createdAt: '',
    updatedAt: '',
  }, {
    id: -4,
    key: 'seo-brief',
    name: 'SEO 落地页简报',
    category: 'SEO',
    description: '根据关键词生成落地页 brief：搜索意图、结构、标题与内链建议。',
    channel: '官网',
    promptTemplate: '目标关键词「{{keyword}}」，页面类型「{{pageType}}」。',
    inputs: [],
    outputFormat: 'BRIEF',
    builtin: true,
    enabled: true,
    runCount: 0,
    createdAt: '',
    updatedAt: '',
  }],
  categories: [{ key: 'CONTENT', label: '内容' }],
  outputFormats: [{ value: 'MARKDOWN', label: 'Markdown' }],
  reviewStatuses: [],
  publishStatuses: [],
  context: null,
  runs: [],
  artifacts: [],
  capabilities: [],
  loops: [],
}

const articleState = {
  articles: [{
    id: 1,
    title: '年度内容规划',
    summary: '给市场负责人的规划',
    htmlBody: '<h2>目标</h2><p>正文</p>',
    plainText: '目标\n正文',
    tags: ['规划'],
    channel: '官网',
    status: 'DRAFT',
    reviewStatus: 'NONE',
    reviewRound: 0,
    reviewerId: '',
    reviewedAt: '',
    reviewNote: '',
    publishStatus: 'NONE',
    wordCount: 4,
    coverImageUrl: '',
    sourceRunId: 0,
    publishedPlatforms: [],
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
  }],
  logs: [],
  platforms: [{ code: 'zhihu', name: '知乎', mediaType: 'ARTICLE', publishUrl: 'https://zhuanlan.zhihu.com/write', homepage: 'https://www.zhihu.com/' }],
  meta: {},
  reviewStatuses: [],
  publishStatuses: [],
}

const navState = {
  categories: [{ id: 1, name: '网络与基础设施', parentId: null, sortOrder: 0, visible: true }],
  items: [{ id: 1, categoryId: 1, title: 'Cloudflare', description: 'CDN 与 DNS。', url: 'https://www.cloudflare.com/', logoUrl: '', sortOrder: 0, visible: true }],
}

const growthState = {
  meta: {
    statuses: [{ value: 'NEW', label: '新线索' }],
    levels: [{ value: 'WARM', label: '中意向' }],
    channels: [{ value: 'WECHAT', label: '微信' }],
    outreachStatuses: [{ value: 'DRAFT', label: '草稿' }],
    types: [],
  },
  leads: [{
    id: 1,
    type: 'KOL',
    name: '测试线索',
    company: '测试公司',
    title: '',
    platform: '',
    profileUrl: '',
    contact: '',
    email: '',
    phone: '',
    category: '',
    followers: 0,
    tags: [],
    score: 60,
    level: 'WARM',
    scoreReason: '',
    opening: '',
    risk: '',
    status: 'NEW',
    notes: '',
    source: 'AI 获客',
    evidence: [],
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
  }],
  outreach: [],
  followUps: [],
  stats: { total: 1, hot: 0, contacted: 0, qualified: 0, pendingFollowUps: 0 },
}

const connectionsMeta = {
  categories: [
    { value: 'marketing', label: '营销达人' },
    { value: 'community', label: '社群' },
    { value: 'individual', label: '个人' },
    { value: 'company', label: '企业 / 法人' },
  ],
  dictionaries: {
    options: {
      channels: [{ key: 'xiaohongshu', label: '小红书' }],
      talentCategories: [{ key: 'beauty', label: '美妆' }],
    },
    issues: [],
  },
  locations: [{ value: '浙江', label: '浙江', children: [{ value: '杭州', label: '杭州' }] }],
  platformKey: { configured: true, masked: 'sk-••••' },
  error: '',
}

const connectionsPage = {
  list: [{
    id: 't1',
    sourceType: 'talent',
    category: 'marketing',
    name: '达人大V',
    headline: '美妆测评',
    description: '小红书美妆达人',
    province: '浙江',
    city: '杭州',
    tags: ['美妆'],
    channel: '小红书',
    followers: 100000,
    memberCount: 0,
    avgScore: 4.5,
    favorited: false,
  }],
  total: 1,
  page: 1,
  pageSize: 9,
}

const wechatState = {
  config: { appId: 'wx123', author: '品牌部', thumbMediaId: 'thumb-1' },
  secret: { configured: true, masked: '••••' },
  statuses: [
    { value: 'DRAFT', label: '草稿' },
    { value: 'SENT', label: '已进草稿箱' },
    { value: 'PUBLISHED', label: '已发布' },
    { value: 'FAILED', label: '失败' },
  ],
  articles: [{
    id: 1,
    title: '公众号标题',
    digest: '摘要',
    content: '<p>正文</p>',
    author: '品牌部',
    thumbMediaId: 'thumb-1',
    status: 'DRAFT',
    mediaId: '',
    publishId: '',
    error: '',
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
  }],
}

const distributionState = {
  meta: {
    platforms: [
      { code: 'weibo', name: '微博', mediaType: 'MOMENT', publishUrl: 'https://weibo.com/', homepage: 'https://weibo.com/' },
      { code: 'zhihu', name: '知乎', mediaType: 'ARTICLE', publishUrl: 'https://zhuanlan.zhihu.com/write', homepage: 'https://www.zhihu.com/' },
    ],
    mediaTypes: [{ value: 'MOMENT', label: '动态/图文' }, { value: 'ARTICLE', label: '文章' }],
    logStatuses: [],
    contentStatuses: [{ value: 'DRAFT', label: '未分发' }, { value: 'DISTRIBUTED', label: '已分发' }],
  },
  contents: [{
    id: 1,
    title: '测试内容',
    content: '正文',
    mediaType: 'MOMENT',
    images: [],
    platformCodes: ['weibo'],
    platformNames: ['微博'],
    autoPublish: false,
    status: 'DRAFT',
    tags: '',
    lastDistributedAt: null,
    variants: {},
    totalViews: 0,
    totalLikes: 0,
    totalComments: 0,
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
  }],
}

const seoState = {
  projects: [{ id: 1, domain: 'example.com', brandName: '示例品牌', locationCode: 2840, languageCode: 'zh', competitors: [], keyPages: [], note: '', createdAt: '', updatedAt: '' }],
  project: { id: 1, domain: 'example.com', brandName: '示例品牌', locationCode: 2840, languageCode: 'zh', competitors: [], keyPages: [], note: '', createdAt: '', updatedAt: '' },
  overview: { project: null, healthScore: 88, keywordCount: 2, trackerCount: 1, auditCount: 1, backlinkTotal: null, referringDomains: null, geoMentionRate: null, ga4Sessions: null, rankTrend: [], setup: [{ key: 'project', label: '创建项目', done: true }], providerConnected: false, googleConnected: false },
  audits: [],
  pages: [],
  issues: [],
  keywords: [{ id: 1, projectId: 1, keyword: '餐饮代运营', tags: [], clusterId: null, volume: null, cpc: null, difficulty: null, intent: 'informational', source: 'AI', metricsAt: null, createdAt: '' }],
  clusters: [],
  trackers: [],
  rankKeywords: [],
  snapshots: [],
  prospects: [],
  programmaticRuns: [],
  programmaticPages: [],
  indexnow: [],
  baidu: [],
  reports: [],
  meta: { views: [{ value: 'overview', label: '概览' }, { value: 'audit', label: '站点体检' }, { value: 'keywords', label: '关键词' }], devices: [], frequencies: [], keywordSources: [], keyPageRoles: [], prospectStatuses: [], schemaTypes: [], provider: { configured: false, masked: '' } },
}

const acqState = {
  leads: [{ id: 1, platform: '小红书', platformUserId: 'u1', nickname: '测试线索', profileUrl: 'https://xhs/u1', intentScore: 70, intentLevel: 'WARM', intentTags: [], scoreMode: 'rule', scoreReason: '', status: 'NEW', blockReason: '', ownerUserId: '', evidenceCount: 1, contactCount: 1, firstSeenAt: '', lastSeenAt: '' }],
  outreach: [],
  profiles: [],
  playbooks: [],
  followUps: [],
  qcReviews: [],
  dashboard: { range: { from: '', to: '' }, funnel: [{ stage: 'NEW', label: '新线索', count: 1, rate: 1 }], channels: [] },
  meta: {
    leadStatuses: [{ value: 'NEW', label: '新线索' }, { value: 'CONVERTED', label: '已转化' }],
    levels: [{ value: 'WARM', label: '中意向' }],
    channels: [{ value: 'WECHAT', label: '微信' }],
    outreachStatuses: [],
    businessStatuses: [{ value: 'NEW', label: '新客户' }],
    playbookStatuses: [],
  },
}

const scrmState = {
  settings: { configured: false, corpId: '', corpName: '', agentId: '', status: 'DISCONNECTED', enabled: false, hasContactSecret: false, hasAppSecret: false, hasCallback: false, callbackUrl: '', syncSource: 'WECOM', qidianPaused: false, lastSyncAt: '', lastSyncResult: '' },
  contacts: [{ id: 1, externalUserId: 'wx-ext-1', name: '企微客户', avatar: '', gender: '', region: '杭州', remark: '', description: '', status: 'ACTIVE', sourceCodeId: 0, sourceCodeName: '', addedAt: '2026-12-06T00:00:00.000Z', lostAt: '', lostReason: '', lastInteractionAt: '', staff: [], tags: [], chatCount: 0, fields: [] }],
  tags: [{ id: 1, name: '高意向', groupName: '意向', source: 'MANUAL' }],
  codes: [], welcomes: [], mass: [], sops: [], sensitiveWords: [], materials: [],
  stats: {
    contacts: 1, todayAdded: 1, lost: 0, chats: 0, chatMembers: 0,
    todayMassSent: 0, todayMassDelivered: 0, activeStaff: 0, daily: [],
  },
  meta: { contactStatuses: [{ value: 'ACTIVE', label: '正常' }, { value: 'LOST', label: '已流失' }], staffStrategies: [], massTypes: [], massStatuses: [], sopTriggers: [], sopActions: [], sensitiveActions: [], sensitiveDirections: [], materialTypes: [] },
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

async function backToOverview (): Promise<void> {
  const back = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '← 返回首页')
  if (!back) return
  back.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
}

const HUB_MODULES = [
  'hub-views-overview.js', 'hub-views-media.js', 'hub-views-accounts.js',
  'hub-views-hub.js', 'hub-views-growth.js',
  'hub-views-publish.js', 'hub-views-queue.js', 'hub-views-download.js', 'hub-views-risk.js',
  'hub-views-notify.js', 'hub-views-settings.js', 'hub-views-talent.js', 'hub-views-leads.js', 'hub-views-video-package.js', 'hub-views-production-plan.js', 'hub-views-local-geo.js', 'hub-views-drafts.js', 'hub-views-resource.js', 'hub-views-report.js', 'hub-leads-acq.js', 'hub-views-playbooks.js',
]

async function mountPanel (): Promise<void> {
  const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'marketing-app.js')))
  if (!panelDir) throw new Error('panel directory not found for the panel suite')
  const locales = await readFile(join(panelDir, 'marketing-locales.js'), 'utf8')
  // 每个用例独立装载：清掉上一个用例的 hub 注册表，避免视图重复注册。
  Reflect.deleteProperty(window, '__AWBHUB__')
  const hubFiles = ['hub-core.js', ...HUB_MODULES, 'marketing-app.js']
  const hubScripts: string[] = []
  for (const name of hubFiles) hubScripts.push(await readFile(join(panelDir, name), 'utf8'))
  window.eval(locales)
  window.eval(hubScripts.join('\n;\n'))
  await flush()
}

async function openTool (name: string): Promise<void> {  await backToOverview()
  const card = Array.from(document.querySelectorAll('article.feature-card'))
    .find(node => node.querySelector('h3')?.textContent === name)
  if (!card) throw new Error(`tool card is missing: ${name}`)
  const open = card.querySelector('button')
  if (!open) throw new Error(`tool card action is missing: ${name}`)
  open.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  const interval = window.setInterval
  window.setInterval = (() => 0) as never
  ;(window as Window & { __restoreInterval?: () => void }).__restoreInterval = () => { window.setInterval = interval }
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    if (input.startsWith('/api/marketing/state')) return json(state)
    if (input.startsWith('/api/marketing/project?')) return json(projectDetail)
    if (input.startsWith('/api/marketing/report?')) return json(report)
    if (input.startsWith('/api/marketing/dashboard?')) return json(dashboardState)
    if (input.startsWith('/api/marketing/skills')) return json(skillsState)
    if (input.startsWith('/api/marketing/articles')) return json(articleState)
    if (input.startsWith('/api/marketing/seo')) return json(seoState)
    if (input.startsWith('/api/marketing/acq')) return json(acqState)
    if (input.startsWith('/api/marketing/hub/overview')) return json({ online: 1, totalAccounts: 1, fans: 1280, fansDelta: 6, published: 2, captured: 5, downloaded: 3, todayCaptured: 1, runningMonitors: 1, comments: 10, activeTasks: 1, unreadDm: 2, platforms: [{ key: 'douyin', label: '抖音', color: '#fe2c55', online: 1, total: 1, fans: 1280, monitors: 1, todayCaptured: 1, unreadDm: 2, running: 1 }] })
    if (input.startsWith('/api/marketing/hub/accounts')) return json({ accounts: [], groups: [], roles: [], platforms: {}, health: {} })
    if (input.startsWith('/api/marketing/hub')) return json({ items: [], total: 0, tasks: [], conversations: [], messages: [] })
    if (input.startsWith('/api/marketing/scrm')) return json(scrmState)
    if (input.startsWith('/api/marketing/nav')) return json(navState)
    if (input.startsWith('/api/marketing/distribution')) return json(distributionState)
    if (input.startsWith('/api/marketing/wechat')) return json(wechatState)
    if (input.startsWith('/api/marketing/growth')) return json(growthState)
    if (input.startsWith('/api/marketing/connections/meta')) return json(connectionsMeta)
    if (input.startsWith('/api/marketing/connections/contact')) return json({ wechat: 'wx-1', phone: '13800000000', email: 'kol@example.com' })
    if (input.startsWith('/api/marketing/connections')) return json(connectionsPage)
    return json({ error: 'not found' })
  }))
})

afterEach(() => {
  ;(window as Window & { __restoreInterval?: () => void }).__restoreInterval?.()
  vi.unstubAllGlobals()
})

describe('marketing panel', () => {
  it('renders the overview and switches into the GEO workspace', async () => {
    // 面板是浏览器脚本，测试按浏览器方式装载同一份源码；vitest 的模块 URL 不是 file 协议，因此按工作目录定位。
    // 营销面板已随智慧工作插件分发：资源在 awbotdsh-insight/panel/ 下，文件名带 marketing- 前缀。
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'marketing-app.js')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'marketing-locales.js'), 'utf8')
    // 按 marketing.html 的顺序装载：hub-core → 各 hub 视图模块 → marketing-app。
    const hubFiles = ['hub-core.js', ...HUB_MODULES, 'marketing-app.js']
    const hubScripts: string[] = []
    for (const name of hubFiles) hubScripts.push(await readFile(join(panelDir, name), 'utf8'))
    window.eval(locales)
    window.eval(hubScripts.join('\n;\n'))
    await flush()

    expect(document.body.textContent).toContain('营销工具')
    expect(document.body.textContent).toContain('GEO-AI引擎优化')
    expect(document.body.textContent).toContain('独立启动')
    // 总览按平台四大分组排布；新媒体运营排在最前。
    expect(document.body.textContent).toContain('获客与转化')
    expect(document.body.textContent).toContain('内容与搜索增长')
    expect(document.body.textContent).toContain('数据与线索挖掘')
    expect(document.body.textContent).toContain('触达与客户运营')
    expect(document.body.textContent).toContain('新媒体运营')
    const groupOrder = Array.from(document.querySelectorAll('.group-title')).map(node => node.textContent)
    expect(groupOrder.indexOf('新媒体运营')).toBe(0)
    expect(groupOrder.indexOf('新媒体运营')).toBeLessThan(groupOrder.indexOf('内容与搜索增长'))

    await openTool('GEO-AI引擎优化')

    expect(document.body.textContent).toContain('星链传媒')
    expect(document.body.textContent).toContain('可见度报告')
    expect(document.body.textContent).toContain('监控问题库')
    expect(document.body.textContent).toContain('看板')
    expect(document.body.textContent).toContain('较上月提升率')
    expect(document.body.textContent).toContain('竞品话题')

    for (const tab of ['知识库', '投放任务', '任务监控', '监控问题库']) {
      const button = Array.from(document.querySelectorAll('button')).find(node => node.textContent === tab)
      if (!button) throw new Error('geo tab is missing: ' + tab)
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await flush()
    }
    expect(document.body.textContent).toContain('AI 蒸馏拓展')

    const batches = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '采集批次')
    if (!batches) throw new Error('batch tab is missing')
    batches.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.body.textContent).toContain('自动采集')

    // 原「SEO 落地页简报」技能卡已融合进 GEO：新增「落地页简报」页签，表单与空态正确渲染。
    const briefTab = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '落地页简报')
    if (!briefTab) throw new Error('landing brief tab is missing')
    briefTab.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.body.textContent).toContain('生成简报')
    expect(document.body.textContent).toContain('目标关键词')
    expect(document.body.textContent).toContain('页面类型')
    const briefKeyword = document.querySelector('#geo-brief-keyword') as HTMLInputElement | null
    expect(briefKeyword).toBeTruthy()
    // 未选模型时点击生成给出可行动提示，不会发起请求。
    const briefGenerate = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '生成简报')
    if (!briefGenerate) throw new Error('generate brief button is missing')
    briefGenerate.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.getElementById('toast-root')?.textContent ?? '').toContain('请先填写目标关键词')

    // 设置是独立页：从顶栏「设置」进入，不再藏在 GEO 页签里。
    const settings = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '设置')
    if (!settings) throw new Error('settings button is missing')
    settings.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.body.textContent).toContain('营销工具设置')
    // 设置页改为左侧目录（营销工具卡片）+ 右侧该卡片的分区；从 GEO 进入默认选中 GEO。
    expect(document.body.textContent).toContain('设置目录')
    expect(document.body.textContent).toContain('监控平台绑定')
    expect((document.body.textContent?.match(/还没有同步平台模型/g) || [])).toHaveLength(1)
    // Google 潜客的设置在其自己的目录项下。
    const googleNav = Array.from(document.querySelectorAll('button.settings-nav-item')).find(button => button.textContent === 'Google 潜客数据挖掘')
    if (!googleNav) throw new Error('settings nav for google leads is missing')
    googleNav.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.body.textContent).toContain('AI Google 潜客数据挖掘（SerpAPI）')
    // 外观主题在「通用」分区。
    const generalNav = Array.from(document.querySelectorAll('button.settings-nav-item')).find(button => button.textContent === '通用')
    if (!generalNav) throw new Error('settings nav for general is missing')
    generalNav.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.body.textContent).toContain('外观主题')

    const appearance = document.querySelector('#set-appearance') as HTMLSelectElement | null
    expect(appearance).toBeTruthy()
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'awbotdsh:theme', appearance: 'light', source: 'client' },
      origin: window.location.origin,
      source: window.parent,
    }))
    expect(document.documentElement.dataset.theme).toBe('light')
    appearance!.value = 'dark'
    appearance!.dispatchEvent(new Event('change', { bubbles: true }))
    expect(document.documentElement.dataset.theme).toBe('dark')

    // 技能已平铺到主页：长文创作与社媒多平台帖文已迁入 AI Word 编辑器；
    // 内容资产 / 品牌上下文 / 广告投放文案 A/B 的业务价值已迁入本地知识库，定时任务使用本 DSH 自带能力：
    // 这四张卡片不再出现在营销工具首页，渠道连接仍保留。
    await backToOverview()
    const overviewText = document.body.textContent ?? ''
    expect(overviewText).not.toContain('长文创作')
    expect(overviewText).not.toContain('社媒多平台帖文')
    const homeCards = Array.from(document.querySelectorAll('article.feature-card h3')).map(node => node.textContent)
    expect(homeCards).not.toContain('内容资产')
    expect(homeCards).not.toContain('品牌上下文')
    expect(homeCards).not.toContain('定时任务')
    expect(homeCards).not.toContain('广告投放文案 A/B')
    expect(homeCards).not.toContain('竞品调研提纲')
    expect(homeCards).not.toContain('SEO 落地页简报')
    expect(homeCards).toContain('渠道连接')
    await openTool('渠道连接')
    expect(document.body.textContent).toContain('把营销渠道账号连接到本插件')

    // 文章工作台已迁往创作工作台（Word 编辑器）：面板里只保留迁移提示。
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'awbotdsh-media:open-marketing-view', view: 'distribution' },
      origin: window.location.origin,
      source: window.parent,
    }))
    await flush()
    expect(document.body.textContent).toContain('已迁移到创作工作台')
    expect(document.body.textContent).toContain('打开创作工作台')

    await openTool('SEO 优化')
    expect(document.body.textContent).toContain('上手清单')
    expect(document.body.textContent).toContain('example.com')

    await openTool('AI 获客')
    expect(document.body.textContent).toContain('线索雷达')
    expect(document.body.textContent).toContain('测试线索')

    await openTool('企微 SCRM')
    expect(document.body.textContent).toContain('企微客户')
    expect(document.body.textContent).toContain('合规质检')

    await openTool('出海导航')
    expect(document.body.textContent).toContain('Cloudflare')
    expect(document.body.textContent).toContain('网络与基础设施')

    // 多平台内容分发与公众号内容已迁往创作工作台：主页不再出现这两张卡。
    await backToOverview()
    const cardNames = Array.from(document.querySelectorAll('article.feature-card h3')).map(node => node.textContent)
    expect(cardNames).not.toContain('多平台内容分发')
    expect(cardNames).not.toContain('公众号内容')

    // 达人建联已并入「新媒体矩阵运营」：主页不再有独立卡片。
    await backToOverview()
    const mergedCardNames = Array.from(document.querySelectorAll('article.feature-card h3')).map(node => node.textContent)
    expect(mergedCardNames).not.toContain('达人建联')

    await openTool('Google 潜客数据挖掘')
    expect(document.body.textContent).toContain('找客提示词')

    // 新媒体矩阵运营：进入后左侧导航齐全，并逐页切换渲染各视图。
    await openTool('新媒体矩阵运营')
    expect(document.body.textContent).toContain('指挥概览')
    // 平台芯片在支持平台筛选的视图显示。
    expect(Array.from(document.querySelectorAll('.pill')).some(node => (node.textContent || '').indexOf('全平台 · 11') >= 0)).toBe(true)
    const nav = (key: string): void => {
      const button = Array.from(document.querySelectorAll('.hub-nav button')).find(node => (node.textContent || '').indexOf(key) >= 0)
      if (!button) throw new Error(`hub nav item is missing: ${key}`)
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
    for (const key of ['汇总预览库', '账号矩阵', '矩阵数据与私信', '增长监控', '矩阵群发', '任务队列', '链接下载', '达人建联', 'GEO 内容引擎', '合规扫描', '增长方法', '外贸线索', '项目商机']) {
      nav(key)
      await flush()
    }
    // 工具类视图不适用平台筛选：芯片隐藏，避免无效按钮。
    nav('链接下载')
    await flush()
    expect(Array.from(document.querySelectorAll('.pill')).some(node => (node.textContent || '').indexOf('全平台 · 11') >= 0)).toBe(false)
    // 顶部平台芯片只在「指挥概览」显示；账号矩阵先引导用户新建矩阵组（演示数据里没有组）。
    nav('账号矩阵')
    await flush()
    expect(Array.from(document.querySelectorAll('.pill')).some(node => (node.textContent || '').indexOf('全平台 · 11') >= 0)).toBe(false)
    expect(document.body.textContent).toContain('第 1 步：先新建矩阵组')
    expect(document.body.textContent).not.toContain('该视图正在建设中')
    // 对话式 AI 助手不再在矩阵页内单独实现：统一走宿主 DSH 的 AI Agent 右栏。
    expect(Array.from(document.querySelectorAll('.hub-nav button')).some(node => (node.textContent || '').indexOf('AI 助手') >= 0)).toBe(false)
    expect(document.querySelector('[data-ai-surface-toggle="marketing-creator-hub"]')).toBeTruthy()
  }, 25_000)

  it('keeps hub navigation accessible and remembers the current view', async () => {
    window.localStorage.clear()
    await mountPanel()
    await openTool('新媒体矩阵运营')

    // 1) 导航不再出现写死的假角标数字「11」。
    const navRoot = document.querySelector('.hub-nav')
    expect(navRoot).toBeTruthy()
    expect(navRoot!.textContent || '').not.toContain('11')

    // 2) 当前项带 aria-current="page"，且每个导航按钮有 title 为自身 label。
    const currentButtons = () => Array.from(document.querySelectorAll('.hub-nav button[aria-current="page"]'))
    expect(currentButtons()).toHaveLength(1)
    expect(currentButtons()[0]!.textContent).toContain('指挥概览')
    const allNavButtons = Array.from(document.querySelectorAll('.hub-nav button'))
    expect(allNavButtons.length).toBeGreaterThan(20)
    for (const button of allNavButtons) expect(button.getAttribute('title')).toBeTruthy()
    expect(Array.from(document.querySelectorAll('.hub-nav button')).find(node => (node.textContent || '').indexOf('草稿箱') >= 0)!.getAttribute('title')).toBe('草稿箱')

    // 3) 子分组标题可见：「运营与分发」拆成多个逻辑子组。
    // 「采集与监控」已迁到「智慧分析 → 数据采集」，营销面板导航里不再出现。
    const subheaders = Array.from(document.querySelectorAll('.hub-nav .hub-nav-subheader')).map(node => node.textContent)
    expect(subheaders).toContain('发布与分发')
    expect(subheaders).toContain('下载与资源')
    expect(subheaders).toContain('数据与增长')
    expect(subheaders).not.toContain('采集')
    expect(subheaders).not.toContain('监控')
    expect(document.querySelector('.hub-nav')?.textContent || '').not.toContain('采集与监控')
    // 导航不再有首页推荐流 / 关键词采集 / 主页作品监控 / 评论监控 / 弹幕监控 / 采集方案。
    for (const moved of ['首页推荐流', '关键词采集', '采集方案', '主页作品监控', '评论监控', '弹幕监控']) {
      expect(Array.from(document.querySelectorAll('.hub-nav button')).some(node => (node.textContent || '').indexOf(moved) >= 0)).toBe(false)
    }
    // 营销面板的系统设置里提供「采集设置」按钮，点击后通知宿主跳到数据采集页。
    const settingsNav = Array.from(document.querySelectorAll('.hub-nav button')).find(node => (node.textContent || '').indexOf('系统设置') >= 0)
    if (!settingsNav) throw new Error('hub nav item is missing: 系统设置')
    settingsNav.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const posted: Array<Record<string, unknown>> = []
    const postSpy = vi.spyOn(window.parent, 'postMessage').mockImplementation((message: unknown) => { posted.push(message as Record<string, unknown>) })
    const settingsButton = Array.from(document.querySelectorAll('button')).find(node => node.textContent === '采集设置')
    if (!settingsButton) throw new Error('collection settings button missing')
    settingsButton.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(posted.some(message => message.type === 'awbotdsh-intelligent-work:open-collection')).toBe(true)
    postSpy.mockRestore()

    // 4) 进入「草稿箱」：当前项切换、面包屑包含子组/分组名与视图名，并写入 localStorage。
    const drafts = Array.from(document.querySelectorAll('.hub-nav button')).find(node => (node.textContent || '').indexOf('草稿箱') >= 0)
    if (!drafts) throw new Error('hub nav item is missing: 草稿箱')
    drafts.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(currentButtons()).toHaveLength(1)
    expect(currentButtons()[0]!.textContent).toContain('草稿箱')
    const breadcrumb = document.querySelector('.hub-breadcrumb')
    expect(breadcrumb).toBeTruthy()
    expect(breadcrumb!.textContent).toContain('运营与分发')
    expect(breadcrumb!.textContent).toContain('草稿箱')
    expect(breadcrumb!.textContent).toContain('›')
    expect(window.localStorage.getItem('marketing.hub.nav')).toBe('drafts')

    // 5) 重新装载面板并进入矩阵后恢复上次视图（草稿箱），而不是回到指挥概览。
    await mountPanel()
    await openTool('新媒体矩阵运营')
    expect((Array.from(document.querySelectorAll('.hub-nav button[aria-current="page"]'))[0]?.textContent) || '').toContain('草稿箱')
    expect(document.querySelector('.hub-breadcrumb')?.textContent).toContain('草稿箱')

    // 6) 无效的记住值会回落默认，不会停在空白页。
    window.localStorage.setItem('marketing.hub.nav', 'not-a-real-view')
    await mountPanel()
    await openTool('新媒体矩阵运营')
    expect((Array.from(document.querySelectorAll('.hub-nav button[aria-current="page"]'))[0]?.textContent) || '').toContain('指挥概览')
    expect(window.localStorage.getItem('marketing.hub.nav')).toBeNull()
  }, 25_000)

  it('appends backend guidance to api error messages', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.startsWith('/api/marketing/state')) return json(state)
      if (input.startsWith('/api/marketing/guidance-fail')) return { ok: false, status: 400, json: async () => ({ error: '额度不足', guidance: '请先在设置中配置模型或升级套餐' }) }
      return json({ error: 'not found' })
    }))
    await mountPanel()
    const core = (window as unknown as { __AWBHUB__: { core: { api: (action: string, body?: unknown, options?: unknown) => Promise<unknown> } } }).__AWBHUB__.core
    let caught: Error | null = null
    try {
      await core.api('guidance-fail', {})
    } catch (error) {
      caught = error as Error
    }
    expect(caught).toBeTruthy()
    expect(caught!.message).toContain('额度不足')
    expect(caught!.message).toContain('请先在设置中配置模型或升级套餐')
  }, 25_000)

  it('runs confirmDanger onConfirm only after the user confirms', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.startsWith('/api/marketing/state')) return json(state)
      return json({ error: 'not found' })
    }))
    await mountPanel()
    const core = (window as unknown as { __AWBHUB__: { core: { confirmDanger: (options: unknown) => Promise<unknown> } } }).__AWBHUB__.core
    let calls = 0
    const pending = core.confirmDanger({
      title: '确认清除',
      message: '确定清除全部缓存？',
      confirmLabel: '清除',
      onConfirm: async () => { calls += 1; return 'done' }
    })
    await flush()
    // 弹窗打开但未点击确认：不执行 onConfirm。
    expect(document.querySelector('#modal-root .modal')).toBeTruthy()
    expect(calls).toBe(0)
    // 按 Esc 取消：不执行 onConfirm。
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()
    expect(document.querySelector('#modal-root .modal')).toBeFalsy()
    expect(await pending).toBe(false)
    expect(calls).toBe(0)
    // 再次打开并点击确认按钮：执行 onConfirm 并透传结果。
    const second = core.confirmDanger({
      title: '确认清除',
      message: '确定清除全部缓存？',
      confirmLabel: '清除',
      onConfirm: async () => { calls += 1; return 'done' }
    })
    await flush()
    const ok = Array.from(document.querySelectorAll('#modal-root button')).find(node => node.textContent === '清除')
    expect(ok).toBeTruthy()
    ok!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(await second).toBe('done')
    expect(calls).toBe(1)
  }, 25_000)

  it('keeps form input values and label associations after a failed submit', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      if (input.startsWith('/api/marketing/state')) return json(state)
      if (input.startsWith('/api/marketing/hub/accounts')) return json({ accounts: [], groups: [], roles: [], platforms: {}, health: {} })
      if (input.startsWith('/api/marketing/hub/overview')) return json({ online: 1, totalAccounts: 1, fans: 1280, fansDelta: 6, published: 2, captured: 5, downloaded: 3, todayCaptured: 1, runningMonitors: 1, comments: 10, activeTasks: 1, unreadDm: 2, platforms: [] })
      if (input.startsWith('/api/marketing/hub')) return json({ items: [], total: 0, tasks: [], conversations: [], messages: [] })
      return json({ error: 'not found' })
    }))
    await mountPanel()
    const core = (window as unknown as { __AWBHUB__: { core: { openForm: (options: unknown) => void } } }).__AWBHUB__.core
    core.openForm({
      title: '新建测试项',
      submitText: '提交',
      fields: [
        { name: 'title', label: '标题', value: '', required: true },
        { name: 'note', label: '备注', type: 'textarea', value: '' }
      ],
      onSubmit: async () => { throw new Error('保存失败：标题重复') }
    })
    await flush()
    const titleInput = Array.from(document.querySelectorAll('input')).find(node => node.id.indexOf('field-title-') === 0) as HTMLInputElement | undefined
    expect(titleInput).toBeTruthy()
    const noteInput = Array.from(document.querySelectorAll('textarea')).find(node => node.id.indexOf('field-note-') === 0) as HTMLTextAreaElement | undefined
    expect(noteInput).toBeTruthy()
    // label 的 for 指向控件的生成 id。
    const titleLabel = titleInput!.closest('.field')?.querySelector('label')
    expect(titleLabel?.getAttribute('for')).toBe(titleInput!.id)
    const noteLabel = noteInput!.closest('.field')?.querySelector('label')
    expect(noteLabel?.getAttribute('for')).toBe(noteInput!.id)
    // 输入内容并触发 input 事件写回字段值。
    titleInput!.value = '保留的标题'
    titleInput!.dispatchEvent(new Event('input', { bubbles: true }))
    noteInput!.value = '保留的备注'
    noteInput!.dispatchEvent(new Event('input', { bubbles: true }))
    // 点击提交：onSubmit 抛错 → 重绘并显示错误。
    const submit = Array.from(document.querySelectorAll('.panel button')).find(node => node.textContent === '提交')
    expect(submit).toBeTruthy()
    submit!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.body.textContent).toContain('保存失败：标题重复')
    const titleAfter = Array.from(document.querySelectorAll('input')).find(node => node.id.indexOf('field-title-') === 0) as HTMLInputElement | undefined
    const noteAfter = Array.from(document.querySelectorAll('textarea')).find(node => node.id.indexOf('field-note-') === 0) as HTMLTextAreaElement | undefined
    expect(titleAfter?.value).toBe('保留的标题')
    expect(noteAfter?.value).toBe('保留的备注')
    // 重绘后 id 保持稳定，label/for 仍对应控件 id。
    expect(titleAfter?.id).toBe(titleInput!.id)
    expect(titleAfter?.closest('.field')?.querySelector('label')?.getAttribute('for')).toBe(titleAfter!.id)
    expect(noteAfter?.id).toBe(noteInput!.id)
    expect(noteAfter?.closest('.field')?.querySelector('label')?.getAttribute('for')).toBe(noteAfter!.id)
  }, 25_000)

  it('switches hub views to English through the locale protocol', async () => {
    window.localStorage.clear()
    const baseFetch = globalThis.fetch as unknown as (input: string, init?: RequestInit) => Promise<unknown>
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      // 草稿箱：工作区列表与草稿分页数据。
      if (input.startsWith('/api/marketing/hub/drafts/groups')) {
        return json({ groups: [{ id: 1, name: 'Default workspace', draftCount: 0 }] })
      }
      if (input.startsWith('/api/marketing/hub/drafts?')) {
        return json({
          rows: [{
            id: 1, type: 'draft', title: 'Launch checklist', desc: 'A sample draft for the English locale test.',
            topics: ['launch'], kinds: ['draft'], groupId: 1, useCount: 0, updatedAt: '2026-12-06T00:00:00.000Z'
          }],
          total: 1, counts: {}, hasMore: false
        })
      }
      if (input.startsWith('/api/marketing/hub/content-engine/meta')) {
        return json({
          formats: [{ format: 'guide', label: '指南' }, { format: 'faq', label: '问答' }],
          rules: [], limits: {}
        })
      }
      return baseFetch(input, init)
    }))
    await mountPanel()
    await openTool('新媒体矩阵运营')

    // 通过 postMessage 协议切到英文（与 marketing-app.js 的 message 监听一致）。
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'awbotdsh-marketing:locale', locale: 'en' },
      origin: window.location.origin,
      source: window
    }))
    await flush()
    expect(document.querySelector('h1')?.textContent).toBe('Marketing tools')

    const nav = (key: string): void => {
      const button = Array.from(document.querySelectorAll('.hub-nav button')).find(node => (node.textContent || '').indexOf(key) >= 0)
      if (!button) throw new Error(`hub nav item is missing: ${key}`)
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
    // 导航与视图文案都随 locale 切换为英文。
    nav('Draft box')
    await flush()

    const text = document.body.textContent ?? ''
    expect(text).toContain('Draft box')
    expect(text).toContain('All workspaces')
    expect(text).toContain('New workspace')
    expect(text).toContain('New draft')
    expect(text).toContain('Launch checklist')
    expect(text).not.toContain('新建工作区')
    expect(text).not.toContain('新建草稿')
    expect(text).not.toContain('全部工作区')

    // 导航里不再出现中文导航项，当前项仍带 aria-current="page" 且 title 为英文。
    expect(document.querySelector('.hub-nav')?.textContent ?? '').not.toContain('草稿箱')
    const current = Array.from(document.querySelectorAll('.hub-nav button[aria-current="page"]'))
    expect(current).toHaveLength(1)
    expect(current[0]!.textContent).toContain('Draft box')
    expect(current[0]!.getAttribute('title')).toBe('Draft box')
    expect(document.querySelector('.hub-breadcrumb')?.textContent ?? '').toContain('Draft box')

    // GEO 内容引擎（playbooks 视图）在英文下导航与按钮均为英文，不再是「组装」。
    nav('GEO content engine')
    await flush()
    const playbookText = document.body.textContent ?? ''
    expect(playbookText).toContain('GEO content engine')
    expect(playbookText).toContain('Compose')
    expect(playbookText).not.toContain('组装')
  }, 25_000)

  it('keeps Chinese labels by default and supports form label association', async () => {
    window.localStorage.clear()
    await mountPanel()
    await openTool('新媒体矩阵运营')

    expect(document.querySelector('h1')?.textContent).toBe('营销工具')

    const nav = (key: string): void => {
      const button = Array.from(document.querySelectorAll('.hub-nav button')).find(node => (node.textContent || '').indexOf(key) >= 0)
      if (!button) throw new Error(`hub nav item is missing: ${key}`)
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
    nav('草稿箱')
    await flush()

    const text = document.body.textContent ?? ''
    expect(text).toContain('草稿箱')
    expect(text).toContain('全部工作区')
    expect(text).toContain('新建工作区')
    expect(text).toContain('新建草稿')
    expect(text).not.toContain('New workspace')

    // 点击「新建工作区」打开整页表单（openForm → detailShell）。
    const newGroup = Array.from(document.querySelectorAll('.hub-view button')).find(node => node.textContent === '新建工作区')
    if (!newGroup) throw new Error('new group button is missing')
    newGroup.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    expect(document.body.textContent).toContain('工作区名称')
    const labels = Array.from(document.querySelectorAll('label[for]'))
    expect(labels.length).toBeGreaterThan(0)
    for (const label of labels) {
      const target = label.getAttribute('for') || ''
      const control = document.getElementById(target)
      expect(control).toBeTruthy()
      expect(control!.id).toBe(target)
    }
    const nameInput = document.querySelector('input[id^="field-name-"]') as HTMLInputElement | null
    expect(nameInput).toBeTruthy()
    expect(nameInput!.closest('.field')?.querySelector('label')?.getAttribute('for')).toBe(nameInput!.id)

    // 取消关闭表单，回到草稿箱列表。
    const cancel = Array.from(document.querySelectorAll('.panel button')).find(node => node.textContent === '取消')
    if (!cancel) throw new Error('cancel button is missing')
    cancel.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.querySelector('input[id^="field-name-"]')).toBeFalsy()
    expect(document.body.textContent).toContain('新建草稿')
  }, 25_000)

  it('opens accessible modals with core.openModal and copies text through core.copyText', async () => {
    window.localStorage.clear()
    await mountPanel()
    await openTool('新媒体矩阵运营')

    const core = (window as unknown as { __AWBHUB__: { core: Record<string, any> } }).__AWBHUB__.core
    expect(typeof core.openModal).toBe('function')
    expect(typeof core.copyText).toBe('function')

    // 触发焦点元素，用来验证关闭弹层后焦点恢复。
    const trigger = document.createElement('button')
    trigger.id = 'open-modal-trigger'
    trigger.textContent = 'trigger'
    document.body.appendChild(trigger)
    trigger.focus()
    expect(document.activeElement).toBe(trigger)

    // core.openModal 渲染带 dialog 语义的弹层，关闭后移除并恢复焦点。
    const modal = core.openModal({ content: document.createTextNode('弹层内容'), width: 'min(400px, 90vw)' })
    const dialog = document.querySelector('#modal-root .modal') as HTMLElement | null
    expect(dialog).toBeTruthy()
    expect(dialog!.getAttribute('role')).toBe('dialog')
    expect(dialog!.getAttribute('aria-modal')).toBe('true')
    expect(dialog!.textContent).toContain('弹层内容')

    // 按 Esc 关闭。
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()
    expect(document.querySelector('#modal-root .modal')).toBeFalsy()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()

    // 点击遮罩关闭。
    const modal2 = core.openModal({ content: document.createTextNode('第二个弹层') })
    const backdrop = document.querySelector('#modal-root .modal-backdrop') as HTMLElement
    backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.querySelector('#modal-root .modal')).toBeFalsy()
    modal2.close()

    // core.copyText 统一反馈「已复制」；剪贴板不可用时给出错误。
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    core.copyText('hello')
    await flush()
    expect(writeText).toHaveBeenCalledWith('hello')
    expect(document.getElementById('toast-root')?.textContent ?? '').toContain('已复制')

    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => { throw new Error('denied') }) }, configurable: true })
    core.copyText('world')
    await flush()
    expect(document.getElementById('toast-root')?.textContent ?? '').toContain('复制失败')
    modal.close()
  }, 25_000)
})
