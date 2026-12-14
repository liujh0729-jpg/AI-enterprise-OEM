// @vitest-environment jsdom
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = {
  features: [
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
  const back = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '← 返回')
  if (!back) return
  back.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
}

async function openTool (name: string): Promise<void> {
  await backToOverview()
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
    if (input.startsWith('/api/marketing/skills')) return json(skillsState)
    if (input.startsWith('/api/marketing/articles')) return json(articleState)
    if (input.startsWith('/api/marketing/seo')) return json(seoState)
    if (input.startsWith('/api/marketing/acq')) return json(acqState)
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
    const app = await readFile(join(panelDir, 'marketing-app.js'), 'utf8')
    window.eval(locales)
    window.eval(app)
    await flush()

    expect(document.body.textContent).toContain('营销工具')
    expect(document.body.textContent).toContain('GEO-AI引擎优化')
    expect(document.body.textContent).toContain('独立启动')
    // 总览按平台四大分组排布。
    expect(document.body.textContent).toContain('获客与转化')
    expect(document.body.textContent).toContain('内容与搜索增长')
    expect(document.body.textContent).toContain('数据与线索挖掘')
    expect(document.body.textContent).toContain('触达与客户运营')

    await openTool('GEO-AI引擎优化')

    expect(document.body.textContent).toContain('星链传媒')
    expect(document.body.textContent).toContain('可见度报告')
    expect(document.body.textContent).toContain('监控问题库')

    const batches = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '采集批次')
    if (!batches) throw new Error('batch tab is missing')
    batches.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.body.textContent).toContain('自动采集')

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
    expect(document.body.textContent).toContain('Google 潜客（SerpAPI）')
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

    await openTool('营销技能库')
    expect(document.body.textContent).toContain('长文创作')
    expect(document.body.textContent).toContain('内容资产')

    // 文章页签：列表显示已有文章，编辑打开富文本工具栏。
    const articlesTab = Array.from(document.querySelectorAll('button.tab')).find(button => button.textContent === '文章')
    if (!articlesTab) throw new Error('articles tab is missing')
    articlesTab.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.body.textContent).toContain('年度内容规划')
    const editArticle = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '编辑')
    if (!editArticle) throw new Error('article edit button is missing')
    editArticle.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.querySelector('.rt-toolbar')).toBeTruthy()
    expect(document.querySelector('.rt-editor')).toBeTruthy()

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

    await openTool('多平台内容分发')
    expect(document.body.textContent).toContain('测试内容')
    expect(document.body.textContent).toContain('微博')

    const addContent = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '＋ 新建内容')
    if (!addContent) throw new Error('distribution add button is missing')
    addContent.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.querySelectorAll('.check-list input[type=checkbox]').length).toBeGreaterThan(1)
    const cancelForm = Array.from(document.querySelectorAll('button')).find(button => button.textContent === '取消')
    cancelForm?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    await openTool('公众号内容')
    expect(document.body.textContent).toContain('发送配置')
    expect(document.body.textContent).toContain('公众号标题')
    expect(document.body.textContent).toContain('发送草稿')

    await openTool('达人建联')
    expect(document.body.textContent).toContain('达人建联（AIworkin 建联资源）')
    expect(document.body.textContent).toContain('达人大V')
    expect(document.body.textContent).toContain('新增达人')

    await openTool('Google 潜客数据挖掘')
    expect(document.body.textContent).toContain('搜索关键词')
  }, 15_000)
})
