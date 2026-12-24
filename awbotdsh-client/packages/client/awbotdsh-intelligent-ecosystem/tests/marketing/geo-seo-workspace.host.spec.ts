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
      group: 'content',
    },
    {
      id: 'seo',
      name: 'SEO 优化',
      description: '站点体检、关键词、排名与外链。',
      status: 'ready',
      tags: ['SEO'],
      group: 'content',
    },
  ],
  settings: { parserSelection: null, modelBindings: {} },
  meta: {
    platforms: ['DeepSeek'],
    availablePlatforms: [],
    questionTypes: [{ type: '品类词', target: 12, share: 40 }],
    sentiments: ['正面', '中性', '负面', '未提及'],
    citationGenres: ['报告', '官网', '评测', '百科', '社区', '无'],
    gapTypes: ['引用真空点', '竞品覆盖点', '弱覆盖点', '名次缺口', '品牌被错误描述点'],
    pressLanguages: [{ value: 'zh', label: '中文' }],
    pressPricing: [{ value: 'paid', label: '付费发稿' }, { value: 'free', label: '免费渠道' }],
    pressPlatforms: [],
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
    skippedPlatforms: [],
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
  platforms: [],
  competitorTopics: [],
  diagnosis: null,
  weeklyDue: false,
}

const seoProject = {
  id: 1,
  domain: 'example.com',
  brandName: '示例品牌',
  locationCode: 2840,
  languageCode: 'zh',
  competitors: [],
  keyPages: [],
  note: '',
  createdAt: '',
  updatedAt: '',
}

const seoState = {
  projects: [seoProject],
  project: seoProject,
  overview: {
    project: null,
    healthScore: 88,
    keywordCount: 2,
    trackerCount: 1,
    auditCount: 1,
    backlinkTotal: null,
    referringDomains: null,
    geoMentionRate: null,
    ga4Sessions: null,
    rankTrend: [],
    setup: [{ key: 'project', label: '创建项目', done: true }],
    providerConnected: false,
    googleConnected: false,
  },
  audits: [],
  pages: [],
  issues: [],
  keywords: [
    { id: 1, projectId: 1, keyword: '餐饮代运营', tags: [], clusterId: null, volume: null, cpc: null, difficulty: null, intent: 'informational', source: 'AI', metricsAt: null, createdAt: '' },
  ],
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
  meta: {
    views: [
      { value: 'overview', label: '概览' },
      { value: 'audit', label: '站点体检' },
      { value: 'keywords', label: '关键词' },
    ],
    devices: [],
    frequencies: [],
    keywordSources: [],
    keyPageRoles: [],
    prospectStatuses: [],
    schemaTypes: [],
    provider: { configured: false, masked: '' },
  },
}

const skillsState = {
  skills: [],
  categories: [],
  outputFormats: [],
  reviewStatuses: [],
  publishStatuses: [],
  context: null,
  runs: [],
  artifacts: [],
  capabilities: [],
  loops: [],
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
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
  Reflect.deleteProperty(window, '__AWBHUB__')
  const hubFiles = ['hub-core.js', ...HUB_MODULES, 'marketing-app.js']
  const hubScripts: string[] = []
  for (const name of hubFiles) hubScripts.push(await readFile(join(panelDir, name), 'utf8'))
  window.eval(locales)
  window.eval(hubScripts.join('\n;\n'))
  await flush()
}

async function clickButton (text: string): Promise<void> {
  const button = Array.from(document.querySelectorAll('button')).find(node => node.textContent === text)
  if (!button) throw new Error(`button is missing: ${text}`)
  button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
}

async function openTool (name: string): Promise<void> {
  const card = Array.from(document.querySelectorAll('article.feature-card'))
    .find(node => node.querySelector('h3')?.textContent === name)
  if (!card) throw new Error(`tool card is missing: ${name}`)
  const open = card.querySelector('button')
  if (!open) throw new Error(`tool card action is missing: ${name}`)
  open.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
}

const fetchMock = vi.fn(async (input: string) => {
  if (input.startsWith('/api/marketing/state')) return json(state)
  if (input.startsWith('/api/marketing/project?')) return json(projectDetail)
  if (input.startsWith('/api/marketing/report?')) return json(report)
  if (input.startsWith('/api/marketing/dashboard?')) return json(dashboardState)
  if (input.startsWith('/api/marketing/skills')) return json(skillsState)
  if (input.startsWith('/api/marketing/seo')) return json(seoState)
  return json({ error: 'not found' })
})

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  const interval = window.setInterval
  window.setInterval = (() => 0) as never
  ;(window as Window & { __restoreInterval?: () => void }).__restoreInterval = () => { window.setInterval = interval }
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  ;(window as Window & { __restoreInterval?: () => void }).__restoreInterval?.()
  vi.unstubAllGlobals()
})

describe('GEO workspace with merged SEO optimization', () => {
  it('hides the standalone SEO card from the marketing overview', async () => {
    await mountPanel()
    const homeCards = Array.from(document.querySelectorAll('article.feature-card h3')).map(node => node.textContent)
    expect(homeCards).toContain('GEO-AI引擎优化')
    expect(homeCards).not.toContain('SEO 优化')
  }, 25_000)

  it('opens GEO with GEO / SEO mode switches and defaults to GEO tabs', async () => {
    await mountPanel()
    await openTool('GEO-AI引擎优化')
    const modeButtons = Array.from(document.querySelectorAll('[data-geo-modes] button')).map(node => node.textContent)
    expect(modeButtons).toEqual(['GEO 优化', 'SEO 优化'])
    // 默认 GEO 模式：显示 GEO 页签，且不请求 SEO 数据。
    expect(document.body.textContent).toContain('看板')
    expect(document.body.textContent).toContain('可见度报告')
    expect(fetchMock.mock.calls.some(call => String(call[0]).startsWith('/api/marketing/seo'))).toBe(false)
  }, 25_000)

  it('switches into the SEO workspace inside GEO and back to GEO tabs', async () => {
    await mountPanel()
    await openTool('GEO-AI引擎优化')
    const seoMode = document.querySelector('[data-geo-mode="seo"]') as HTMLButtonElement | null
    expect(seoMode).toBeTruthy()
    seoMode!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    // 点击 SEO 模式后才请求 /api/marketing/seo。
    expect(fetchMock.mock.calls.some(call => String(call[0]).startsWith('/api/marketing/seo'))).toBe(true)
    // SEO 项目栏与页签渲染在 GEO 工作区内（不重复渲染 main / hero）。
    expect(document.querySelectorAll('main.page')).toHaveLength(1)
    expect(document.body.textContent).toContain('example.com')
    expect(document.body.textContent).toContain('传统搜索引擎侧工作台')
    const seoTabs = Array.from(document.querySelectorAll('[data-seo-workspace] .tabs button')).map(node => node.textContent)
    expect(seoTabs).toEqual(['概览', '站点体检', '关键词'])
    expect(document.body.textContent).toContain('上手清单')

    // 切换到 SEO 的「站点体检」页签。
    await clickButton('站点体检')
    expect(document.body.textContent).toContain('运行站点体检')

    // 切回 GEO 模式：恢复 GEO 页签。
    const geoMode = document.querySelector('[data-geo-mode="geo"]') as HTMLButtonElement | null
    expect(geoMode).toBeTruthy()
    geoMode!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const geoTabs = Array.from(document.querySelectorAll('.tabs button')).map(node => node.textContent)
    expect(geoTabs).toContain('看板')
    expect(geoTabs).toContain('可见度报告')
    expect(geoTabs).toContain('监控问题库')
    expect(document.body.textContent).toContain('星链传媒')
  }, 25_000)

  it('merges a feature=seo deep link into the GEO workspace SEO mode', async () => {
    window.history.replaceState(null, '', '/?feature=seo')
    try {
      await mountPanel()
      await flush()
      expect(document.querySelectorAll('main.page')).toHaveLength(1)
      expect(document.body.textContent).toContain('example.com')
      const seoTabs = Array.from(document.querySelectorAll('[data-seo-workspace] .tabs button')).map(node => node.textContent)
      expect(seoTabs).toEqual(['概览', '站点体检', '关键词'])
      expect(document.querySelector('[data-geo-mode="seo"]')?.classList.contains('active')).toBe(true)
    } finally {
      window.history.replaceState(null, '', '/')
    }
  }, 25_000)
})
