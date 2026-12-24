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

const tabByText = (text: string): HTMLElement => {
  const tab = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].find(node => node.textContent === text)
  if (!tab) throw new Error(`tab missing: ${text}`)
  return tab
}

const byId = (id: string): HTMLElement => {
  const node = document.getElementById(id)
  if (!node) throw new Error(`element missing: ${id}`)
  return node
}

const typeInto = (id: string, value: string): void => {
  const node = byId(id) as HTMLInputElement | HTMLTextAreaElement
  node.value = value
  node.dispatchEvent(new Event('input'))
}

const selectOption = (id: string, value: string): void => {
  const node = byId(id) as HTMLSelectElement
  node.value = value
  node.dispatchEvent(new Event('change'))
}

const panelDir = (): string => {
  const dir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'app.ts')))
  if (!dir) throw new Error('panel directory not found for the panel suite')
  return dir
}

const trendState = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  scope: 'trend',
  scopeLabel: '时尚趋势分析',
  settings: { collectionEnabled: true, autoCollectEnabled: true, maxItemsPerRun: 10, mediaApiEnabled: false, appearance: 'follow' },
  meta: {
    purposes: [
      { key: 'hotspot', label: '内容互动热度' },
      { key: 'trend-element', label: '趋势·元素' },
      { key: 'trend-color', label: '趋势·色彩' },
      { key: 'trend-commercial', label: '趋势·商业选品' },
    ],
    kinds: [
      { key: 'ecomList', label: '电商搜索列表页' },
      { key: 'shopPage', label: '电商店铺列表页' },
      { key: 'customSite', label: '自定义网站源头' },
    ],
    ecomPlatforms: ['taobao', 'tmall', 'jd'],
    socialPlatforms: ['xiaohongshu', 'douyin', 'weixin'],
    platforms: { taobao: '淘宝', tmall: '天猫', jd: '京东', xiaohongshu: '小红书', douyin: '抖音', weixin: '微信公众号', custom: '自定义站点' },
    pageObjects: ['search', 'topic', 'creator', 'list', 'shop', 'custom'],
    frequencies: [{ key: 'manual', label: '仅手动' }, { key: 'daily', label: '每天一次' }],
    limits: { maxItemsPerRunLimit: 50 },
  },
  modelCatalog: { providers: [], defaultSelection: null },
  purposes: [{ key: 'trend-element', label: '趋势·元素' }, { key: 'trend-color', label: '趋势·色彩' }, { key: 'trend-commercial', label: '趋势·商业选品' }],
  kinds: [
    { key: 'ecomList', label: '电商搜索列表页' },
    { key: 'shopPage', label: '电商店铺列表页' },
    { key: 'customSite', label: '自定义网站源头' },
  ],
  sources: [],
  subscriptions: [],
  runs: [],
  reports: [],
  counts: { sources: 0, activeSources: 0, subscriptions: 0, contents: 0, products: 3, reports: 0 },
  analysis: {
    products: 3,
    days: 30,
    avgPrice: 332.33,
    elements: [{ tag: '法式', count: 2, growthRate: 0.5 }, { tag: '雪纺', count: 1, growthRate: 0.25 }],
    colors: [{ hex: '#ff0000', count: 1, share: 33.3, growthRate: 0 }],
    priceBands: [{ band: '100-200', min: 100, max: 200, count: 1, share: 33.3, avgPrice: 199, avgSales: 500, newRatio: 100, hotScore: 60 }],
    quadrant: [],
    categories: [
      { category: '连衣裙', count: 2, share: 66.7, avgPrice: 249, avgSales: 400, hotScore: 70.5 },
      { category: '外套', count: 1, share: 33.3, avgPrice: 499, avgSales: 200, hotScore: 50.1 },
    ],
    attributes: [
      { dimension: 'fabric', value: '雪纺', count: 2, share: 66.7, avgPrice: 249, avgSales: 400 },
      { dimension: 'brand', value: '品牌甲', count: 2, share: 66.7, avgPrice: 249, avgSales: 400 },
    ],
    crossTabs: [{
      id: 'category-color',
      title: '品类 × 色彩',
      rowLabel: '品类',
      colLabel: '色彩',
      rows: ['连衣裙', '外套'],
      cols: ['#ff0000', '#0000ff'],
      cells: [
        { row: '连衣裙', col: '#ff0000', count: 1, avgPrice: 199, avgSales: 500 },
        { row: '外套', col: '#0000ff', count: 1, avgPrice: 499, avgSales: 200 },
      ],
    }],
    priceTrend: [
      { period: '2026-10', count: 1, avgPrice: 199, avgSales: 500 },
      { period: '2026-11', count: 2, avgPrice: 399, avgSales: 250 },
    ],
    hotWords: [{ word: '法式', count: 2, avgSales: 400, hotScore: 7.2 }],
    competitors: [{ shop: '店铺甲', count: 2, avgPrice: 249, totalSales: 800, avgReviews: 60, newRatio: 50, hotScore: 62.4 }],
    rankings: [{
      id: 1, title: '法式碎花连衣裙', shop: '店铺甲', url: 'https://shop.example.com/1',
      price: 199, sales: 500, reviews: 80, hotScore: 95.3, listedAt: '2026-10-05T00:00:00.000Z',
    }],
    topProducts: [{
      id: 1, kind: 'product', sourceId: 1, runId: 1, subscriptionId: 0, purpose: 'trend-element',
      title: '法式碎花连衣裙', url: 'https://shop.example.com/1', platform: 'taobao', shop: '店铺甲',
      price: 199, sales: 500, reviews: 80, imageUrl: '', elementTags: ['法式'], colors: ['#ff0000'],
      listedAt: '2026-10-05T00:00:00.000Z', collectedAt: '2026-12-04T03:00:00.000Z',
    }],
    platformDistribution: [{ platform: '淘宝', count: 3 }],
    stageDistribution: [],
    newContent24h: 0,
  },
  ...overrides,
})

const TREND_RESULTS: Record<string, unknown> = {
  '/api/intelligent-work/trend/research': {
    topic: '法式连衣裙',
    sources: [{ title: '趋势新闻标题', url: 'https://news.example.com/a', snippet: '法式风格走热' }],
    markdown: '# 趋势调研简报\n方向一', generatedAt: '2026-12-04T03:00:00.000Z', degraded: false,
  },
  '/api/intelligent-work/trend/vision-analysis': {
    dimensions: { category: '连衣裙', silhouette: 'A字', fabric: '雪纺', pattern: '碎花', craft: '抽褶', colors: ['#ff0000'], length: '长款', style: '法式' },
    searchPhrases: ['法式雪纺连衣裙'],
    markdown: '# 视觉分析结果', generatedAt: '2026-12-04T03:00:00.000Z', degraded: false, productId: 1, source: 'image',
  },
  '/api/intelligent-work/trend/brand-analysis': {
    brand: '品牌甲', shop: '', products: 3, avgPrice: 332.33, totalSales: 1000, newRatio: 50,
    topProducts: [], markdown: '# 品牌分析结果', generatedAt: '2026-12-04T03:00:00.000Z', degraded: false,
  },
  '/api/intelligent-work/trend/report-analysis': {
    category: 'Garment Trend Report',
    dimensions: [{ name: 'Item', value: '连衣裙' }],
    markdown: '# 报告解析结果', generatedAt: '2026-12-04T03:00:00.000Z',
  },
  '/api/intelligent-work/trend/report-compare': {
    shared: { colors: ['#ff0000'], items: ['连衣裙'], silhouettes: [] },
    productOnly: { colors: [], items: [], silhouettes: ['A字'] },
    reportOnly: { colors: [], items: [], silhouettes: ['宽松'] },
    markdown: '# 报告对比结果', generatedAt: '2026-12-04T03:00:00.000Z',
  },
  '/api/intelligent-work/trend/derive': {
    mode: 'color', prompt: '法式碎花连衣裙，白底棚拍', commentary: '# 衍生点评', markdown: '# 衍生点评',
    images: [{ url: 'https://img.example.com/out.png' }], degraded: false, generatedAt: '2026-12-04T03:00:00.000Z',
  },
  '/api/intelligent-work/trend/display-plan': {
    theme: '冬季法式', markdown: '# 陈列策划结果', prompt: '冬季法式橱窗', images: [],
    degraded: true, reason: '未配置 AIPDD API Key', generatedAt: '2026-12-04T03:00:00.000Z',
  },
  '/api/intelligent-work/trend/write-back': {
    id: 1, title: '法式碎花连衣裙', category: '连衣裙',
  },
}

interface FetchCall {
  url: string
  method: string
  body: string
}

const stubPanelFetch = (state: Record<string, unknown> = trendState()): FetchCall[] => {
  const calls: FetchCall[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
    const body = typeof init?.body === 'string' ? init.body : ''
    calls.push({ url, method: init?.method || 'GET', body })
    if (url.includes('/api/intelligent-work/state')) return json(state)
    if (url.includes('/api/intelligent-work/source/save')) return json({ id: 1, name: '淘宝连衣裙列表页' })
    if (url.includes('/api/intelligent-work/collect')) return json({ id: 1, status: 'SUCCESS', inserted: 2, failed: 0, skipped: 0 })
    if (url.includes('/api/intelligent-work/items')) return json({ total: 0, items: [] })
    for (const [path, result] of Object.entries(TREND_RESULTS)) {
      if (url === path) return json(result)
    }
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

describe('fashion trend analysis upgrade and data collection entry', () => {
  it('shows only analysis tabs (dashboards, AI insights, brief) and no own collection controls', async () => {
    stubPanelFetch()
    await loadPanel()
    openTool('时尚趋势分析')
    await flush()

    expect(document.body.textContent).toContain('时尚趋势分析')
    const tabs = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].map(node => node.textContent)
    expect(tabs).toEqual([
      '大盘', '元素趋势', '色彩趋势', '商业与价格带', '红蓝海四象限',
      '品类结构', '属性分析', '交叉分析', '价格趋势', '热词', '竞店对比', '爆款榜',
      '趋势调研', '视觉分析', '品牌分析', '报告解析', '报告对比', '款式衍生', '陈列策划', 'AI 快报',
    ])
    expect(tabs).not.toEqual(expect.arrayContaining(['采集数据源', '采集订阅', '采集批次', '内容库']))

    const labels = buttons().map(node => node.textContent || '')
    expect(labels).not.toContain('立即采集')
    expect(labels).not.toContain('手动导入')
    expect(labels).not.toContain('抓取单个链接')
    expect(labels).not.toContain('新增数据源')
    expect(labels).not.toContain('导入 CSV/JSON')
    expect(labels).toContain('去数据采集')
  })

  it('jumps from the trend hero to the product collection tab in data collection', async () => {
    stubPanelFetch()
    await loadPanel()
    openTool('时尚趋势分析')
    await flush()
    buttonByText('去数据采集').click()
    await flush()

    expect(document.body.textContent).toContain('数据采集')
    expect(document.querySelector<HTMLElement>('.tabs .tab.active')?.textContent).toBe('商品采集')
    const subTabs = [...document.querySelectorAll<HTMLElement>('.collect-insight .tabs .tab')].map(node => node.textContent)
    expect(subTabs).toEqual(expect.arrayContaining(['采集数据源', '采集订阅', '采集批次', '商品库']))
  })

  it('saves a new product source from the product collection tab with scope trend', async () => {
    const calls = stubPanelFetch()
    await loadPanel()
    openTool('时尚趋势分析')
    await flush()
    buttonByText('去数据采集').click()
    await flush()

    buttonByText('新增数据源').click()
    await flush()
    const nameInput = document.getElementById('src-name') as HTMLInputElement | null
    if (!nameInput) throw new Error('source name input missing')
    nameInput.value = '淘宝连衣裙列表页'
    const keywordInput = document.getElementById('src-keyword') as HTMLInputElement | null
    if (keywordInput) keywordInput.value = '连衣裙'
    const urlTemplateInput = document.getElementById('src-urlTemplate') as HTMLInputElement | null
    if (urlTemplateInput) urlTemplateInput.value = 'https://s.taobao.com/search?q={keyword}'
    const saveButton = [...document.querySelectorAll<HTMLElement>('#modal-root button')].find(node => node.textContent === '保存')
    if (!saveButton) throw new Error('source save button missing')
    saveButton.click()
    await flush()

    const saveCall = calls.find(call => call.url === '/api/intelligent-work/source/save')
    expect(saveCall).toBeDefined()
    expect(saveCall!.method).toBe('POST')
    const payload = JSON.parse(saveCall!.body) as Record<string, unknown>
    expect(payload.scope).toBe('trend')
    expect(payload.name).toBe('淘宝连衣裙列表页')
    expect(payload.kind).toBe('ecomList')
    expect(payload.purpose).toBe('trend-element')
  })

  it('collects the trend scope from the product collection toolbar', async () => {
    const calls = stubPanelFetch()
    await loadPanel()
    openTool('时尚趋势分析')
    await flush()
    buttonByText('去数据采集').click()
    await flush()

    buttonByText('立即采集').click()
    await flush()
    const collectCall = calls.find(call => call.url === '/api/intelligent-work/collect')
    expect(collectCall).toBeDefined()
    expect(collectCall!.method).toBe('POST')
    expect(JSON.parse(collectCall!.body)).toEqual({ scope: 'trend' })
  })

  it('renders every upgraded trend tab from the analysis state', async () => {
    stubPanelFetch()
    await loadPanel()
    openTool('时尚趋势分析')
    await flush()

    const expectTab = async (tab: string, expected: string[]): Promise<void> => {
      tabByText(tab).click()
      await flush()
      const content = document.body.textContent || ''
      for (const text of expected) expect(content, `${tab} → ${text}`).toContain(text)
    }
    await expectTab('品类结构', ['连衣裙', '外套', '66.7%', '249', '400'])
    await expectTab('属性分析', ['面料', '雪纺', '品牌', '品牌甲'])
    await expectTab('交叉分析', ['品类 × 色彩', '连衣裙', '#ff0000'])
    await expectTab('价格趋势', ['2026-10', '2026-11', '399'])
    await expectTab('热词', ['法式'])
    await expectTab('竞店对比', ['店铺甲', '800'])
    await expectTab('爆款榜', ['法式碎花连衣裙', '95.3'])
  })
})

describe('fashion trend AI insight tabs', () => {
  const openTrend = async (state?: Record<string, unknown>): Promise<FetchCall[]> => {
    const calls = stubPanelFetch(state)
    await loadPanel()
    openTool('时尚趋势分析')
    await flush()
    return calls
  }

  it('runs trend research and renders sources and markdown', async () => {
    const calls = await openTrend()
    tabByText('趋势调研').click()
    await flush()
    typeInto('ai-research-topic', '法式连衣裙')
    typeInto('ai-research-notes', '关注秋冬')
    buttonByText('开始分析').click()
    await flush()

    const call = calls.find(item => item.url === '/api/intelligent-work/trend/research')
    expect(call).toBeDefined()
    expect(call!.method).toBe('POST')
    expect(JSON.parse(call!.body)).toEqual({ topic: '法式连衣裙', notes: '关注秋冬' })
    expect(document.body.textContent).toContain('趋势调研简报')
    expect(document.body.textContent).toContain('趋势新闻标题')
    expect(document.body.textContent).toContain('复制结果')
  })

  it('runs vision analysis, shows dimensions and writes back to the selected product', async () => {
    const calls = await openTrend()
    tabByText('视觉分析').click()
    await flush()
    typeInto('ai-vision-desc', '红色碎花短袖连衣裙')
    typeInto('ai-vision-image', 'https://img.example.com/1.jpg')
    buttonByText('开始分析').click()
    await flush()

    const call = calls.find(item => item.url === '/api/intelligent-work/trend/vision-analysis')
    expect(call).toBeDefined()
    expect(call!.method).toBe('POST')
    expect(JSON.parse(call!.body)).toEqual({ description: '红色碎花短袖连衣裙', imageUrls: ['https://img.example.com/1.jpg'] })
    expect(document.body.textContent).toContain('视觉分析结果')
    expect(document.body.textContent).toContain('法式雪纺连衣裙')
    expect(document.body.textContent).toContain('雪纺')
    expect(document.body.textContent).toContain('写回商品行')

    selectOption('ai-vision-target', '1')
    await flush()
    buttonByText('写回商品行').click()
    await flush()
    const writeBack = calls.find(item => item.url === '/api/intelligent-work/trend/write-back')
    expect(writeBack).toBeDefined()
    expect(writeBack!.method).toBe('POST')
    expect(JSON.parse(writeBack!.body)).toEqual({
      productId: 1,
      fields: {
        category: '连衣裙', silhouette: 'A字', fabric: '雪纺', pattern: '碎花', craft: '抽褶',
        length: '长款', style: '法式', colors: ['#ff0000'],
      },
    })
  })

  it('runs brand analysis and shows the aggregated product stats', async () => {
    const calls = await openTrend()
    tabByText('品牌分析').click()
    await flush()
    typeInto('ai-brand-name', '品牌甲')
    typeInto('ai-brand-url', 'https://brand.example.com')
    buttonByText('开始分析').click()
    await flush()

    const call = calls.find(item => item.url === '/api/intelligent-work/trend/brand-analysis')
    expect(call).toBeDefined()
    expect(call!.method).toBe('POST')
    expect(JSON.parse(call!.body)).toEqual({ brand: '品牌甲', shop: '', brandUrl: 'https://brand.example.com' })
    expect(document.body.textContent).toContain('品牌分析结果')
    expect(document.body.textContent).toContain('已采商品：3 款')
  })

  it('runs report analysis and renders category and dimensions', async () => {
    const calls = await openTrend()
    tabByText('报告解析').click()
    await flush()
    typeInto('ai-report-text', '这是一份包含连衣裙与A字廓形的趋势报告原文，颜色为酒红色。')
    buttonByText('开始分析').click()
    await flush()

    const call = calls.find(item => item.url === '/api/intelligent-work/trend/report-analysis')
    expect(call).toBeDefined()
    expect(call!.method).toBe('POST')
    expect(JSON.parse(call!.body)).toEqual({ text: '这是一份包含连衣裙与A字廓形的趋势报告原文，颜色为酒红色。' })
    expect(document.body.textContent).toContain('报告解析结果')
    expect(document.body.textContent).toContain('报告分类：Garment Trend Report')
    expect(document.body.textContent).toContain('连衣裙')
  })

  it('runs report comparison and renders shared and differing metrics', async () => {
    const calls = await openTrend()
    tabByText('报告对比').click()
    await flush()
    typeInto('ai-compare-text', '本季秀场主推 #ff0000 连衣裙，廓形偏宽松。')
    buttonByText('开始分析').click()
    await flush()

    const call = calls.find(item => item.url === '/api/intelligent-work/trend/report-compare')
    expect(call).toBeDefined()
    expect(call!.method).toBe('POST')
    expect(JSON.parse(call!.body)).toEqual({ text: '本季秀场主推 #ff0000 连衣裙，廓形偏宽松。' })
    expect(document.body.textContent).toContain('报告对比结果')
    expect(document.body.textContent).toContain('共同内容')
    expect(document.body.textContent).toContain('#ff0000')
    expect(document.body.textContent).toContain('仅已采商品')
    expect(document.body.textContent).toContain('仅报告资料')
  })

  it('runs style derivation with mode and product and renders generated images', async () => {
    const calls = await openTrend()
    tabByText('款式衍生').click()
    await flush()
    selectOption('ai-derive-product', '1')
    await flush()
    selectOption('ai-derive-mode', 'fusion')
    await flush()
    typeInto('ai-derive-note', '更明亮的配色')
    buttonByText('开始分析').click()
    await flush()

    const call = calls.find(item => item.url === '/api/intelligent-work/trend/derive')
    expect(call).toBeDefined()
    expect(call!.method).toBe('POST')
    expect(JSON.parse(call!.body)).toEqual({ mode: 'fusion', referenceText: '', note: '更明亮的配色', productId: 1 })
    expect(document.body.textContent).toContain('衍生点评')
    expect(document.body.textContent).toContain('法式碎花连衣裙，白底棚拍')
    const image = document.querySelector<HTMLImageElement>('img[src="https://img.example.com/out.png"]')
    expect(image).not.toBeNull()
  })

  it('runs visual merchandising planning and shows the degraded notice', async () => {
    const calls = await openTrend()
    tabByText('陈列策划').click()
    await flush()
    typeInto('ai-display-theme', '冬季法式橱窗')
    typeInto('ai-display-categories', '连衣裙')
    buttonByText('开始分析').click()
    await flush()

    const call = calls.find(item => item.url === '/api/intelligent-work/trend/display-plan')
    expect(call).toBeDefined()
    expect(call!.method).toBe('POST')
    expect(JSON.parse(call!.body)).toEqual({ theme: '冬季法式橱窗', categories: '连衣裙' })
    expect(document.body.textContent).toContain('陈列策划结果')
    expect(document.body.textContent).toContain('未配置 AIPDD API Key')
  })

  it('offers the data collection jump when there are no collected products', async () => {
    const emptyState = trendState({
      counts: { sources: 0, activeSources: 0, subscriptions: 0, contents: 0, products: 0, reports: 0 },
      analysis: { ...((trendState().analysis) as Record<string, unknown>), products: 0, topProducts: [] },
    })
    await openTrend(emptyState)
    tabByText('视觉分析').click()
    await flush()
    expect(document.body.textContent).toContain('还没有商品数据')
    const collectButton = buttons().find(node => node.textContent === '去数据采集')
    expect(collectButton).toBeDefined()
    collectButton!.click()
    await flush()
    expect(document.querySelector<HTMLElement>('.tabs .tab.active')?.textContent).toBe('商品采集')
  })

  it('keeps the result when switching away and back, and disables the run button while waiting', async () => {
    let release: (() => void) | null = null
    const state = trendState()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      if (url.includes('/api/intelligent-work/state')) return json(state)
      if (url === '/api/intelligent-work/trend/research') {
        await new Promise<void>((resolve) => { release = resolve })
        return json(TREND_RESULTS['/api/intelligent-work/trend/research'])
      }
      return json({})
    }))
    await loadPanel()
    openTool('时尚趋势分析')
    await flush()
    tabByText('趋势调研').click()
    await flush()
    typeInto('ai-research-topic', '法式连衣裙')
    buttonByText('开始分析').click()
    await flush()
    const running = buttonByText('分析中…')
    expect((running as HTMLButtonElement).disabled).toBe(true)
    release!()
    await flush()
    expect(document.body.textContent).toContain('趋势调研简报')

    tabByText('大盘').click()
    await flush()
    tabByText('趋势调研').click()
    await flush()
    expect(document.body.textContent).toContain('趋势调研简报')
  })
})
