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
    enterpriseKbs: [],
    productKbs: [],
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

function mockFetch (projectDetail: Record<string, unknown>): void {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    if (input.startsWith('/api/marketing/state')) return json(state)
    if (input.startsWith('/api/marketing/project?')) return json(projectDetail)
    if (input.startsWith('/api/marketing/report?')) return json(report)
    if (input.startsWith('/api/marketing/dashboard?')) return json(dashboardState)
    if (input.startsWith('/api/marketing/skills')) return json(skillsState)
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
  it('renders the form when knowledge projects and enterprise knowledge bases exist', async () => {
    mockFetch(projectDetailOf({
      enterpriseKbs: [{ id: 3, name: '企业库', knowledgeProject: '项目A' }],
      productKbs: [{ id: 4, name: '产品库', knowledgeProject: '项目B' }],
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
    // 不再显示「没有项目 / 没有企业知识库」的提醒。
    expect(text).not.toContain('还没有知识库项目')
    expect(text).not.toContain('请先在「知识库」页签新建企业知识库')
    // 企业知识库 / 产品知识库下拉都带出已绑定的知识库项目。
    const options = Array.from(document.querySelectorAll('#app select option')).map(node => node.textContent || '')
    expect(options.some(label => label.includes('企业库') && label.includes('知识库项目：项目A'))).toBe(true)
    expect(options.some(label => label.includes('产品库') && label.includes('知识库项目：项目B'))).toBe(true)
  }, 25_000)

  it('shows reminders instead of a blank page when no knowledge projects or enterprise knowledge bases exist', async () => {
    mockFetch(projectDetailOf({}))
    await mountPanel()
    await openNewTaskForm()
    const text = document.body.textContent ?? ''
    expect(text).toContain('新建投放任务')
    expect(text).toContain('任务名称')
    expect(text).toContain('还没有知识库项目')
    expect(text).toContain('请先在「知识库」页签新建企业知识库')
    expect(text).toContain('去知识库')
    expect(text).toContain('去新建')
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
})
