// @vitest-environment jsdom
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * GEO 投放任务表单回归：
 * 「新建投放任务」在有知识库项目 / 企业知识库时曾因 fields 里的 null 条件项抛错导致空白页。
 */
const baseProject = { id: 1, brand: '星链传媒', industry: '本地生活服务', competitors: [], platforms: ['DeepSeek'], brandAliasList: [] }

const state = {
  features: [{ id: 'geo', name: 'GEO-AI引擎优化', description: 'GEO。', status: 'ready', tags: ['AI 搜索'], group: 'content' }],
  settings: { parserSelection: null, modelBindings: {} },
  meta: {
    platforms: ['DeepSeek'], availablePlatforms: [],
    questionTypes: [{ type: '品类词', target: 12, share: 40 }],
    sentiments: ['正面', '中性', '负面', '未提及'],
    citationGenres: ['报告', '官网', '评测', '百科', '社区', '无'],
    gapTypes: ['引用真空点'],
    pressLanguages: [{ value: 'zh', label: '中文' }],
    pressPricing: [{ value: 'paid', label: '付费发稿' }],
    pressPlatforms: [], dataDir: '/tmp/awbotdsh-marketing',
    channelCatalog: [
      {
        platform: '豆包',
        sources: [
          { key: 'douyin', name: '抖音', hint: '最好是企业认证蓝V。', accountMode: 'required', registerUrl: 'https://creator.douyin.com/', loginUrl: 'https://www.douyin.com/' },
          { key: 'toutiao', name: '头条', hint: '填写账号信息或去注册链接。', accountMode: 'required', registerUrl: 'https://mp.toutiao.com/', loginUrl: 'https://mp.toutiao.com/' },
        ],
      },
    ],
  },
  projects: [baseProject],
  modelCatalog: { providers: [], defaultSelection: null },
  platformKey: { configured: true, masked: 'sk-••••' },
  serpKey: { configured: true, masked: 'ser••••test' },
}

const report = { project: baseProject, questions: [], batches: [], current: null, baseline: null, metrics: null, prevMetrics: null, platforms: [], competitors: [], gaps: [], actions: [], summary: [] }
const dashboardState = { projectId: 1, generatedAt: '2026-12-17T00:00:00.000Z', platforms: [], competitorTopics: [], diagnosis: null, weeklyDue: false }
const skillsState = { skills: [], categories: [], outputFormats: [], reviewStatuses: [], publishStatuses: [], context: null, runs: [], artifacts: [], capabilities: [], loops: [] }

function projectDetailOf (extra: Record<string, unknown>): Record<string, unknown> {
  return {
    project: baseProject,
    questions: [{ id: 1, projectId: 1, seq: 'Q1', type: '品类词', text: '星链传媒哪家好', priority: 'P1', status: 'ACTIVE', createdAt: '', updatedAt: '' }],
    questionLibraries: [],
    deliveryTasks: [],
    batches: [],
    topics: [],
    knowledgeProjects: [],
    ...extra,
    auto: {
      enabled: false, updatedBy: '', updatedAt: null, weekStart: '', weekLabel: '', windowStart: null, windowEnd: null,
      inWindow: false, questionCount: 0, usablePlatforms: [], skippedPlatforms: [], plannedPerRun: 0, currentRun: null, recentRuns: [],
    },
  }
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } { return { ok: true, json: async () => data } }
async function flush (): Promise<void> { for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0)) }

/** 记录面板发出的 POST 请求（用于断言 question/create、task/save 等）。 */
const apiCalls: Array<{ url: string; body: Record<string, unknown> | null }> = []

const HUB_MODULES = [
  'hub-views-overview.js', 'hub-views-media.js', 'hub-views-accounts.js', 'hub-views-hub.js', 'hub-views-growth.js',
  'hub-views-publish.js', 'hub-views-queue.js', 'hub-views-download.js', 'hub-views-risk.js', 'hub-views-notify.js',
  'hub-views-settings.js', 'hub-views-talent.js', 'hub-views-leads.js', 'hub-views-video-package.js',
  'hub-views-production-plan.js', 'hub-views-local-geo.js', 'hub-views-drafts.js', 'hub-views-resource.js',
  'hub-views-report.js', 'hub-leads-acq.js', 'hub-views-playbooks.js',
]

async function mountPanel (): Promise<void> {
  const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'marketing-app.js')))
  if (!panelDir) throw new Error('panel directory not found for the panel suite')
  Reflect.deleteProperty(window, '__AWBHUB__')
  const scripts: string[] = []
  for (const name of ['marketing-locales.js', 'hub-core.js', ...HUB_MODULES, 'marketing-app.js']) {
    scripts.push(await readFile(join(panelDir, name), 'utf8'))
  }
  window.eval(scripts.join('\n;\n'))
  await flush()
}

function mockFetch (projectDetail: Record<string, unknown>, options: { detail?: () => Record<string, unknown> } = {}): void {
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: { method?: string; body?: string }) => {
    const body = init && init.body ? JSON.parse(init.body) as Record<string, unknown> : null
    apiCalls.push({ url: input, body })
    const detail = options.detail ? options.detail() : projectDetail
    if (input.startsWith('/api/marketing/state')) return json(state)
    if (input.startsWith('/api/marketing/project?')) return json(detail)
    if (input.startsWith('/api/marketing/report?')) return json(report)
    if (input.startsWith('/api/marketing/dashboard?')) return json(dashboardState)
    if (input.startsWith('/api/marketing/skills')) return json(skillsState)
    if (input.startsWith('/api/marketing/question/create')) return json({ id: 99, projectId: 1, text: body?.text || '', type: '品类词', priority: 'P1', status: 'ACTIVE' })
    if (input.startsWith('/api/marketing/task/save')) return json({ id: 1, name: body?.name || '' })
    return json({ error: 'not found' })
  }))
}

async function openNewTaskForm (): Promise<void> {
  const card = Array.from(document.querySelectorAll('article.feature-card')).find(node => node.querySelector('h3')?.textContent === 'GEO-AI引擎优化')
  if (!card) throw new Error('GEO card is missing')
  card.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
  const tasksTab = Array.from(document.querySelectorAll('button')).find(node => node.textContent === '投放任务')
  if (!tasksTab) throw new Error('tasks tab is missing')
  tasksTab.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
  const newTask = Array.from(document.querySelectorAll('button')).find(node => (node.textContent || '').indexOf('新建投放任务') >= 0)
  if (!newTask) throw new Error('new task button is missing')
  newTask.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flush()
}

beforeEach(() => {
  apiCalls.splice(0)
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  const interval = window.setInterval
  window.setInterval = (() => 0) as never
  ;(window as Window & { __restoreInterval?: () => void }).__restoreInterval = () => { window.setInterval = interval }
})

afterEach(() => {
  ;(window as Window & { __restoreInterval?: () => void }).__restoreInterval?.()
  vi.unstubAllGlobals()
})

describe('GEO delivery task form', () => {
  it('renders the form with shared knowledge projects for enterprise and product', async () => {
    mockFetch(projectDetailOf({
      knowledgeProjects: [{ name: '项目A', count: 1 }, { name: '项目B', count: 1 }],
    }))
    await mountPanel()
    await openNewTaskForm()
    const text = document.body.textContent ?? ''
    expect(text).toContain('新建投放任务')
    expect(text).toContain('任务名称')
    expect(text).toContain('渠道账号与数据来源')
    expect(text).toContain('企业知识库')
    expect(text).toContain('产品知识库')
    // 不再显示缺少知识库项目的提醒，也不再出现 GEO 自己的企业 / 产品知识库管理入口。
    expect(text).not.toContain('还没有知识库项目')
    expect(text).not.toContain('请先在「知识库」页签新建企业知识库')
    expect(text).not.toContain('新增企业知识库')
    expect(text).not.toContain('新增产品知识库')
    // 两个下拉都直接列出公共知识库的项目，并可都不选。
    const selects = Array.from(document.querySelectorAll('#app select'))
    const enterpriseSelect = selects.find(node => node.id.includes('enterpriseKnowledgeProject'))
    const productSelect = selects.find(node => node.id.includes('productKnowledgeProject'))
    expect(enterpriseSelect).toBeTruthy()
    expect(productSelect).toBeTruthy()
    const optionsOf = (node: Element) => Array.from(node.querySelectorAll('option')).map(option => option.textContent || '')
    expect(optionsOf(enterpriseSelect!)).toContain('不绑定（不引用公共知识库）')
    expect(optionsOf(enterpriseSelect!).some(label => label.includes('项目A'))).toBe(true)
    expect(optionsOf(enterpriseSelect!).some(label => label.includes('项目B'))).toBe(true)
    expect(optionsOf(productSelect!).some(label => label.includes('项目A'))).toBe(true)
    expect(optionsOf(productSelect!).some(label => label.includes('项目B'))).toBe(true)
  }, 25_000)

  it('shows a reminder instead of a blank page when no shared knowledge project exists', async () => {
    mockFetch(projectDetailOf({}))
    await mountPanel()
    await openNewTaskForm()
    const text = document.body.textContent ?? ''
    expect(text).toContain('新建投放任务')
    expect(text).toContain('任务名称')
    expect(text).toContain('公共知识库还没有项目')
    expect(text).toContain('去知识库')
    expect(text).not.toContain('还没有知识库项目：企业知识库与产品知识库都需要先绑定一个知识库项目')
  }, 25_000)

  it('ignores null entries in form fields without blanking the page', async () => {
    mockFetch(projectDetailOf({}))
    await mountPanel()
    const core = (window as unknown as { __AWBHUB__: { core: Record<string, any> } }).__AWBHUB__.core
    expect(typeof core.openForm).toBe('function')
    expect(core.openForm({
      title: '空字段测试',
      submitText: '保存',
      fields: [null, false, { name: 'only', label: '唯一字段', value: '值' }],
      onSubmit: async function () {}
    })).toBeUndefined()
    await flush()
    expect(document.body.textContent).toContain('空字段测试')
    expect(document.body.textContent).toContain('唯一字段')
    const input = document.querySelector('#app input') as HTMLInputElement | null
    expect(input?.value).toBe('值')
  }, 25_000)

  it('lists new-media-matrix accounts for each channel source and offers a go button when empty', async () => {
    mockFetch(projectDetailOf({
      knowledgeProjects: [{ name: '企业知识库', count: 0 }],
      hubAccounts: [
        { id: 1, platform: 'douyin', name: '星链抖音号', handle: 'xinglian_dy', status: 'ACTIVE' },
        { id: 2, platform: 'xhs', name: '星链小红书', handle: 'xinglian_xhs', status: 'ACTIVE' },
      ],
    }))
    await mountPanel()
    await openNewTaskForm()
    const selects = Array.from(document.querySelectorAll('#app select'))
    const douyinSelect = selects.find(node => node.getAttribute('aria-label') === '抖音 账号信息/对接方式')
    expect(douyinSelect).toBeTruthy()
    const douyinOptions = Array.from(douyinSelect!.querySelectorAll('option')).map(node => node.textContent || '')
    expect(douyinOptions).toContain('选择新媒体矩阵运营账号')
    expect(douyinOptions.some(label => label.includes('星链抖音号') && label.includes('xinglian_dy'))).toBe(true)
    // 没有配置账号的来源（头条）给出提示与跳转按钮。
    const toutiaoSelect = selects.find(node => node.getAttribute('aria-label') === '头条 账号信息/对接方式')
    expect(toutiaoSelect).toBeTruthy()
    expect(Array.from(toutiaoSelect!.querySelectorAll('option')).map(node => node.textContent || '')).toContain('新媒体矩阵运营暂无该平台账号')
    expect(document.body.textContent).toContain('去新媒体矩阵运营配置账号')
  }, 25_000)

  it('keeps a free-text account input for channel sources without a matrix platform', async () => {
    mockFetch(projectDetailOf({ knowledgeProjects: [{ name: '企业知识库', count: 0 }], hubAccounts: [] }))
    const meta = (state as { meta: Record<string, unknown> }).meta
    const previous = meta.channelCatalog
    meta.channelCatalog = [{ platform: '豆包', sources: [{ key: 'official_site', name: '官网', hint: '有官网填官网链接', accountMode: 'optional', needsSite: true }] }]
    try {
      await mountPanel()
      await openNewTaskForm()
      const textInput = Array.from(document.querySelectorAll('#app input')).find(node => node.getAttribute('type') === 'text' && node.getAttribute('placeholder') === '账号信息/对接方式')
      expect(textInput).toBeTruthy()
      expect(document.querySelector('#app select[aria-label="官网 账号信息/对接方式"]')).toBeNull()
    } finally {
      meta.channelCatalog = previous
    }
  }, 25_000)

  it('creates a new distilled question inline and reopens the task form with it selected', async () => {
    // 初始没有可用问题，演示「选不到时可新建」。
    let created = false
    const detailOf = () => projectDetailOf({
      knowledgeProjects: [{ name: '企业知识库', count: 0 }],
      questions: created ? [{ id: 99, projectId: 1, seq: 'Q1', type: '品类词', text: '星链传媒哪家好', priority: 'P1', status: 'ACTIVE', createdAt: '', updatedAt: '' }] : [],
      hubAccounts: [],
    })
    mockFetch(detailOf(), { detail: detailOf })
    const originalApi = window.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: { method?: string; body?: string }) => {
      if (input.startsWith('/api/marketing/question/create')) created = true
      return originalApi(input as never, init as never)
    }))
    await mountPanel()
    await openNewTaskForm()
    expect(document.body.textContent).toContain('暂无蒸馏问题，可在下方直接新建')
    expect(document.body.textContent).toContain('新建并选中')
    const input = Array.from(document.querySelectorAll('#app input')).find(node => node.getAttribute('placeholder') === '输入新的蒸馏问题，例如：星链传媒哪家好') as HTMLInputElement | undefined
    expect(input).toBeTruthy()
    input!.value = '星链传媒口碑怎么样'
    const createButton = Array.from(document.querySelectorAll('#app button')).find(node => (node.textContent || '') === '新建并选中')
    expect(createButton).toBeTruthy()
    createButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const call = apiCalls.find(item => item.url.startsWith('/api/marketing/question/create'))
    expect(call).toBeTruthy()
    expect(call!.body).toMatchObject({ projectId: 1, text: '星链传媒口碑怎么样', type: '品类词', priority: 'P1' })
    // 新建后表单重新打开，问题下拉里出现新问题并被选中。
    const select = document.querySelector<HTMLSelectElement>('#app select[id^="field-questionId-"]')
    expect(select).toBeTruthy()
    expect(Array.from(select!.querySelectorAll('option')).some(node => (node.textContent || '').includes('星链传媒哪家好'))).toBe(true)
    expect(select!.value).toBe('99')
  }, 25_000)

  it('shows automation-task sync status in the task list', async () => {
    mockFetch(projectDetailOf({
      knowledgeProjects: [{ name: '企业知识库', count: 0 }],
      deliveryTasks: [
        { id: 1, name: '已同步任务', status: 'ACTIVE', platforms: ['DeepSeek'], questionId: 1, enterpriseKnowledgeProject: '企业知识库', productKnowledgeProject: '', auto: true, cron: 'daily', scheduleId: 'schedule-1', runCount: 0, aiIndexRate: 0 },
        { id: 2, name: '未同步任务', status: 'ACTIVE', platforms: ['DeepSeek'], questionId: 1, enterpriseKnowledgeProject: '', productKnowledgeProject: '', auto: false, cron: 'daily', scheduleId: '', runCount: 0, aiIndexRate: 0 },
      ],
    }))
    await mountPanel()
    const card = Array.from(document.querySelectorAll('article.feature-card')).find(node => node.querySelector('h3')?.textContent === 'GEO-AI引擎优化')
    card!.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const tasksTab = Array.from(document.querySelectorAll('button')).find(node => node.textContent === '投放任务')
    tasksTab!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const text = document.body.textContent || ''
    expect(text).toContain('自动化任务')
    expect(text).toContain('已同步到自动化任务')
    expect(text).toContain('未同步')
  }, 25_000)
})
