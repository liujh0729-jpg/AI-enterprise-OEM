// @vitest-environment jsdom
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 面板源码是 TS 但不含模块语句：去掉纯类型导入后转译成浏览器脚本再 eval。 */
const runScript = (source: string): void => {
  window.eval(ts.transpileModule(source.replace(/^import\s+type\b[^\n]*\r?\n/gm, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText)
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

const openTool = (name: string): void => {
  const card = [...document.querySelectorAll<HTMLElement>('.feature-card')]
    .find(node => node.querySelector('h3')?.textContent === name)
  if (!card) throw new Error(`tool card missing: ${name}`)
  const action = card.querySelector('button')
  if (!action) throw new Error(`tool card action missing: ${name}`)
  action.click()
}

const buttons = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('button')]

const buttonByText = (text: string): HTMLElement => {
  const button = buttons().find(node => node.textContent === text)
  if (!button) throw new Error(`button missing: ${text}`)
  return button
}

const panelDir = (): string => {
  const dir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'app.ts')))
  if (!dir) throw new Error('panel directory not found for the panel suite')
  return dir
}

const hotspotState = (): Record<string, unknown> => ({
  scope: 'hotspot',
  scopeLabel: '全域内容热点分析',
  settings: { collectionEnabled: true, autoCollectEnabled: true, maxItemsPerRun: 10, mediaApiEnabled: false, appearance: 'follow' },
  meta: {
    purposes: [
      { key: 'hotspot', label: '内容互动热度' },
      { key: 'trend-element', label: '趋势·元素' },
      { key: 'trend-color', label: '趋势·色彩' },
      { key: 'trend-commercial', label: '趋势·商业选品' },
    ],
    kinds: [
      { key: 'platformSearch', label: '平台搜索页' },
      { key: 'topic', label: '平台话题页' },
      { key: 'creator', label: '博主主页' },
      { key: 'customSite', label: '自定义网站源头' },
    ],
    socialPlatforms: ['xiaohongshu', 'douyin', 'weixin'],
    pageObjects: ['search', 'topic', 'creator', 'list', 'shop', 'custom'],
    frequencies: [{ key: 'manual', label: '仅手动' }, { key: 'daily', label: '每天一次' }],
    limits: { maxItemsPerRunLimit: 50 },
  },
  modelCatalog: { providers: [], defaultSelection: null },
  sources: [],
  subscriptions: [],
  runs: [],
  reports: [],
  contents: [{
    id: 1,
    title: '夏日防晒实测',
    author: '小A',
    platform: 'xiaohongshu',
    keywords: ['防晒'],
    tags: [],
    likes: 120,
    comments: 10,
    shares: 5,
    views: 0,
    publishedAt: '2026-12-03T08:00:00.000Z',
    collectedAt: '2026-12-04T03:00:00.000Z',
  }],
  analysis: {
    contents: 1,
    days: 7,
    hotspots: [{
      name: '防晒',
      stage: 'rising',
      hotScore: 88,
      growthRate: 0.5,
      platforms: ['xiaohongshu'],
      contentCount: 1,
      keywords: ['防晒', '夏日'],
    }],
    stageDistribution: [{ stage: 'rising', count: 1 }],
    platformDistribution: [{ platform: 'xiaohongshu', count: 1 }],
    newContent24h: 1,
  },
  counts: { sources: 0, activeSources: 0, subscriptions: 0, contents: 1, products: 0, reports: 0 },
})

interface FetchCall {
  url: string
  method: string
  body: string
}

const stubPanelFetch = (): FetchCall[] => {
  const calls: FetchCall[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
    const body = typeof init?.body === 'string' ? init.body : ''
    calls.push({ url, method: init?.method || 'GET', body })
    if (url.includes('/api/intelligent-work/state')) return json(hotspotState())
    if (url.includes('/api/intelligent-work/items')) {
      return json({
        total: 1,
        items: [{
          id: 1,
          title: '夏日防晒实测',
          url: 'https://example.com/1',
          platform: 'xiaohongshu',
          author: '小A',
          likes: 120,
          comments: 10,
          shares: 5,
          views: 0,
          keywords: ['防晒'],
          publishedAt: '2026-12-03T08:00:00.000Z',
          collectedAt: '2026-12-04T03:00:00.000Z',
          sourceName: '小红书搜索',
        }],
      })
    }
    if (url.includes('/api/intelligent-work/collect')) return json({ id: 1, status: 'SUCCESS', inserted: 1, failed: 0, skipped: 0 })
    if (url.includes('/api/intelligent-work/source/save')) return json({ id: 1, name: '小红书关键词' })
    return json({})
  }))
  return calls
}

const loadPanel = async (): Promise<void> => {
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
  const dir = panelDir()
  const locales = await readFile(join(dir, 'locales.ts'), 'utf8')
  const collectViews = await readFile(join(dir, 'collect-views.ts'), 'utf8')
  const app = await readFile(join(dir, 'app.ts'), 'utf8')
  runScript(locales)
  Reflect.deleteProperty(window, '__AWBHUB__')
  runScript(collectViews)
  runScript(app)
  await flush()
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  window.history.pushState({}, '', '/intelligent-work')
  vi.stubGlobal('fetch', vi.fn(async () => json({})))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('hotspot analysis uses the data collection page', () => {
  it('keeps only analysis tabs and has no own collect entry on the hotspot page', async () => {
    stubPanelFetch()
    await loadPanel()

    openTool('热点分析')
    await flush()

    expect(document.body.textContent).toContain('全域内容热点分析')
    const tabs = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].map(node => node.textContent)
    expect(tabs).toEqual(['大盘', '热点榜单', 'AI 快报'])
    expect(tabs).not.toEqual(expect.arrayContaining(['采集数据源', '采集订阅', '采集批次', '内容库']))

    const labels = buttons().map(node => node.textContent || '')
    expect(labels).not.toContain('立即采集')
    expect(labels).not.toContain('手动导入')
    expect(labels).not.toContain('抓取单个链接')
    expect(labels).not.toContain('新增数据源')
    expect(labels).not.toContain('导入 CSV/JSON')
    expect(labels).toContain('去数据采集')

    // 热点分析页能渲染内容采集结果（mock 的 state 里有一条内容与一个热点）。
    expect(document.body.textContent).toContain('防晒')
    expect(document.body.textContent).toContain('88')
  })

  it('jumps from the hotspot hero to the content collection tab', async () => {
    const calls = stubPanelFetch()
    await loadPanel()

    openTool('热点分析')
    await flush()
    buttonByText('去数据采集').click()
    await flush()

    expect(document.body.textContent).toContain('数据采集')
    expect(document.querySelector<HTMLElement>('.tabs .tab.active')?.textContent).toBe('内容采集')
    const subTabs = [...document.querySelectorAll<HTMLElement>('.collect-insight .tabs .tab')].map(node => node.textContent)
    expect(subTabs).toEqual(expect.arrayContaining(['采集数据源', '采集订阅', '采集批次', '内容库']))
    expect(calls.some(call => call.url.includes('/api/intelligent-work/state') && call.url.includes('scope=hotspot'))).toBe(true)
  })

  it('saves a new hotspot source from the content collection tab', async () => {
    const calls = stubPanelFetch()
    await loadPanel()

    openTool('热点分析')
    await flush()
    buttonByText('去数据采集').click()
    await flush()

    // 进入「内容采集 → 采集数据源」子页签，点击「新增数据源」。
    buttonByText('新增数据源').click()
    await flush()

    const nameInput = document.getElementById('src-name') as HTMLInputElement | null
    if (!nameInput) throw new Error('source name input missing')
    nameInput.value = '小红书关键词测试'
    const keywordInput = document.getElementById('src-keyword') as HTMLInputElement | null
    if (keywordInput) keywordInput.value = '防晒'
    const urlTemplateInput = document.getElementById('src-urlTemplate') as HTMLInputElement | null
    if (urlTemplateInput) urlTemplateInput.value = 'https://www.xiaohongshu.com/search_result?keyword={keyword}'

    const saveButton = [...document.querySelectorAll<HTMLElement>('#modal-root button')].find(node => node.textContent === '保存')
    if (!saveButton) throw new Error('source save button missing')
    saveButton.click()
    await flush()

    const saveCall = calls.find(call => call.url === '/api/intelligent-work/source/save')
    expect(saveCall).toBeDefined()
    expect(saveCall!.method).toBe('POST')
    const payload = JSON.parse(saveCall!.body) as Record<string, unknown>
    expect(payload.scope).toBe('hotspot')
    expect(payload.name).toBe('小红书关键词测试')
    expect(payload.keyword).toBe('防晒')
  })

  it('runs collection for the hotspot scope from the toolbar', async () => {
    const calls = stubPanelFetch()
    await loadPanel()

    openTool('热点分析')
    await flush()
    buttonByText('去数据采集').click()
    await flush()

    buttonByText('立即采集').click()
    await flush()

    const collectCall = calls.find(call => call.url === '/api/intelligent-work/collect')
    expect(collectCall).toBeDefined()
    expect(collectCall!.method).toBe('POST')
    expect(JSON.parse(collectCall!.body)).toEqual({ scope: 'hotspot' })
  })

  it('loads the hotspot data rows when switching to the items sub-tab', async () => {
    const calls = stubPanelFetch()
    await loadPanel()

    openTool('热点分析')
    await flush()
    buttonByText('去数据采集').click()
    await flush()

    const itemsTab = [...document.querySelectorAll<HTMLElement>('.collect-insight .tabs .tab')].find(node => node.textContent === '内容库')
    if (!itemsTab) throw new Error('items sub-tab missing')
    itemsTab.click()
    await flush()

    const itemsCall = calls.find(call => call.url.includes('/api/intelligent-work/items'))
    expect(itemsCall).toBeDefined()
    expect(itemsCall!.url).toContain('scope=hotspot')
    expect(document.body.textContent).toContain('夏日防晒实测')
  })
})
