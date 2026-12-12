// @vitest-environment jsdom
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 面板源码是 TS 但不含模块语句：转译成浏览器脚本后再 eval。 */
const runScript = (source: string): void => {
  window.eval(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

const toolTitles = (): Array<string | null | undefined> =>
  [...document.querySelectorAll<HTMLElement>('.feature-card')].map(node => node.querySelector('h3')?.textContent)

const openTool = (name: string): void => {
  const card = [...document.querySelectorAll<HTMLElement>('.feature-card')]
    .find(node => node.querySelector('h3')?.textContent === name)
  if (!card) throw new Error(`tool card missing: ${name}`)
  const action = card.querySelector('button')
  if (!action) throw new Error(`tool card action missing: ${name}`)
  action.click()
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  vi.stubGlobal('fetch', vi.fn(async () => json({})))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('insight panel', () => {
  it('starts from tool cards and returns from a tool', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-work/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const views = await readFile(join(panelDir, 'analysis-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    runScript(locales)
    runScript(views)
    runScript(app)
    await flush()

    expect(document.body.textContent).toContain('智慧分析')
    expect(toolTitles()).toEqual(['热点分析', '趋势分析', '电商情报', 'AI-FDE 实施分析', '企业咨询诊断', '潜客数据挖掘', '资产研究分析', '组合与策略分析', '信贷组合分析', '信用建模与结构化融资', '链上资产（RWA）', '大数据'])
    // 首页卡片按分区标题分组：内容洞察 / 企业智能 / 资产与金融 / 数据底座。
    expect([...document.querySelectorAll<HTMLElement>('.card-group .group-title')].map(node => node.textContent)).toEqual(['内容洞察', '企业智能', '资产与金融', '数据底座'])
    // 分组标题已承担结构，不再额外渲染「工具」小标题。
    expect([...document.querySelectorAll('.section-title')].some(node => node.textContent === '工具')).toBe(false)

    openTool('热点分析')
    await flush()
    expect(document.body.textContent).toContain('全域内容热点分析')

    const back = [...document.querySelectorAll('button')].find(button => button.textContent === '← 返回工具')
    if (!back) throw new Error('back button missing')
    back.click()
    await flush()
    expect(toolTitles()).toEqual(['热点分析', '趋势分析', '电商情报', 'AI-FDE 实施分析', '企业咨询诊断', '潜客数据挖掘', '资产研究分析', '组合与策略分析', '信贷组合分析', '信用建模与结构化融资', '链上资产（RWA）', '大数据'])

  })

  it('opens Ecommerce Intel and renders the local feed', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-work/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      // 面板只会用字符串或 URL 调 fetch；显式分支，避免 Request 一类对象走默认 toString。
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      if (url.includes('/api/intelligent-work/intel/status')) {
        return json({ contents: 1, creators: 1, activeSources: 1, lastRunAt: '2026-12-04T03:00:00.000Z', favorites: 0, localContents: 1, sharedContents: 0, sources: [{ name: '本机采集源', count: 1 }] })
      }
      if (url.includes('/api/intelligent-work/intel/favorites')) return json([])
      if (url.includes('/api/intelligent-work/corpus/status')) {
        return json({ enabled: false, contributeBack: false, local: { contents: 1, products: 0 }, contributed: { contents: 0, products: 0 }, sharedImported: { contents: 0, products: 0 }, lastSyncAt: '', lastContributeAt: '', inbox: null, message: '' })
      }
      if (url.includes('/api/intelligent-work/intel/feed')) {
        return json({
          items: [{
            id: 1,
            title: '冬日穿搭测试',
            url: 'https://example.com/v/1',
            platform: '抖音',
            author: '小A',
            tags: ['服饰内衣'],
            keywords: ['穿搭'],
            likes: 100,
            comments: 2,
            shares: 3,
            views: 0,
            publishedAt: '2026-12-03T08:00:00.000Z',
            collectedAt: '2026-12-04T03:00:00.000Z',
            interaction: 22.1,
            score: 20.1,
            favorite: false,
          }],
          total: 1,
          offset: 0,
          limit: 50,
          hasMore: false,
          method: 'smart',
          generatedAt: '2026-12-04T03:20:00.000Z',
        })
      }
      return json({})
    }))
    runScript(locales)
    runScript(app)
    await flush()
    openTool('电商情报')
    await flush()
    expect(document.body.textContent).toContain('电商情报（本机 + 共享）')
    expect(document.body.textContent).toContain('冬日穿搭测试')
    expect(document.body.textContent).toContain('本机采集源 · 1')
    expect(document.body.textContent).toContain('本机 1 条')
  })

  it('opens prospect mining and explains the shared-data requirement', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-work/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    runScript(locales)
    runScript(app)
    await flush()
    openTool('潜客数据挖掘')
    await flush()
    expect(document.body.textContent).toContain('潜客数据挖掘（共享大数据）')
    expect(document.body.textContent).toContain('共享大数据模块未启用')
    const poolTab = [...document.querySelectorAll<HTMLElement>('button.tab')].find(node => node.textContent === '潜客池')
    if (!poolTab) throw new Error('prospect pool tab missing')
    poolTab.click()
    await flush()
    expect(document.body.textContent).toContain('潜客池还是空的')
  })

  it('renders the AI-FDE and consulting forms from the state catalog', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-work/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const views = await readFile(join(panelDir, 'analysis-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      if (url.includes('/fde/analyses')) return json([{ id: 1, companyName: '测试制造', industryLabel: '制造', status: 'success', readinessScore: 62, oneLineDiagnosis: '数据基础可用，缺治理', createdAt: '2026-12-09T02:00:00.000Z' }])
      if (url.includes('/consulting/analyses')) return json([])
      if (url.includes('/api/intelligent-work/state')) {
        return json({
          settings: {},
          meta: {
            analysis: {
              fdeFields: [{ key: 'companyName', label: '企业名称', control: 'text', required: true, group: 'base' }],
              fdeGroups: [{ key: 'base', label: '企业基本信息', desc: '' }],
              consultingFields: [{ key: 'companyName', label: '企业名称', control: 'text', required: true, group: 'base' }],
              consultingGroups: [{ key: 'base', label: '企业基本信息', desc: '' }],
              frameworks: [{ key: 'swot', group: 'strategy', label: 'SWOT', desc: '优势劣势机会威胁' }],
              frameworkGroups: [{ key: 'strategy', label: '战略', desc: '方向选择' }],
            },
          },
        })
      }
      return json({})
    }))
    runScript(locales)
    runScript(views)
    runScript(app)
    await flush()

    openTool('AI-FDE 实施分析')
    await flush()
    expect(document.body.textContent).toContain('AI-FDE 实施分析')
    expect(document.body.textContent).toContain('企业基本信息')
    expect(document.body.textContent).toContain('历史分析')
    expect(document.body.textContent).toContain('测试制造')
    expect(document.body.textContent).toContain('已完成')

    const backToTools = [...document.querySelectorAll('button')].find(node => node.textContent === '← 返回工具')
    if (!backToTools) throw new Error('back button missing on the AI-FDE page')
    backToTools.click()
    await flush()
    openTool('企业咨询诊断')
    await flush()
    expect(document.body.textContent).toContain('咨询框架')
    expect(document.body.textContent).toContain('SWOT')
    expect(document.body.textContent).toContain('还没有咨询诊断')
  })

  it('lands on the daily workbench with tender, bid, deck, table and mailbox cards', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-work/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const daily = await readFile(join(panelDir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
    // 左侧「日常工作」菜单把面板指到 /insight/daily，落地页就是这张卡片工作台。
    window.history.pushState({}, '', '/intelligent-work/daily')
    runScript(locales)
    runScript(daily)
    runScript(app)
    await flush()

    expect(document.body.textContent).toContain('日常工作')
    expect(toolTitles()).toEqual(['查询招标信息', '做标书', '写 PPT', '多维表格', 'AI 邮箱'])
    // 工作台即本页根节点，不给「返回工具」按钮。
    expect([...document.querySelectorAll('button')].some(node => node.textContent === '← 返回工具')).toBe(false)
    // 日常工作自带加载节奏，顶部不提供刷新按钮。
    expect([...document.querySelectorAll('button')].some(node => node.textContent === '刷新')).toBe(false)

    // 右上角设置按钮进入日常工作设置：左侧是日常工具目录，右侧是工具自己的设置。
    const settingsButton = [...document.querySelectorAll('button')].find(node => node.textContent === '设置')
    if (!settingsButton) throw new Error('daily settings button missing')
    settingsButton.click()
    await flush()
    expect([...document.querySelectorAll<HTMLElement>('.settings-nav-item')].map(node => node.textContent))
      .toEqual(['查询招标信息', '做标书', '写 PPT', '多维表格', 'AI 邮箱'])
    expect(document.body.textContent).toContain('招投标数据源（可多选）')
    const bidNav = [...document.querySelectorAll<HTMLElement>('.settings-nav-item')].find(node => node.textContent === '做标书')
    if (!bidNav) throw new Error('daily settings nav missing bid section')
    bidNav.click()
    await flush()
    expect(document.body.textContent).toContain('该功能无需设置')
    const settingsBack = [...document.querySelectorAll('button')].find(node => node.textContent === '← 返回工具')
    if (!settingsBack) throw new Error('daily settings back button missing')
    settingsBack.click()
    await flush()
    expect(toolTitles()).toEqual(['查询招标信息', '做标书', '写 PPT', '多维表格', 'AI 邮箱'])

    openTool('做标书')
    await flush()
    expect(document.body.textContent).toContain('新建标书项目')

    openToolBackToWorkbench()
    openTool('写 PPT')
    await flush()
    expect(document.body.textContent).toContain('素材')

    openToolBackToWorkbench()
    openTool('AI 邮箱')
    expect(post.mock.calls.some(call => (call[0] as { type?: string }).type === 'awbotdsh-intelligent-work:open-mail')).toBe(true)

    // 复位地址，后续用例仍从工具首页启动。
    window.history.pushState({}, '', '/intelligent-work')
  })

  it('opens an asset tool, computes, and renders the deterministic result', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-work/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const assetViews = await readFile(join(panelDir, 'asset-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      if (url.includes('/asset/metrics')) return json({ metrics: { sharpe: 1.234, maxDrawdown: -0.087 }, latest: { rsi14: 55.5 } })
      return json({})
    }))
    runScript(locales)
    runScript(assetViews)
    runScript(app)
    await flush()

    openTool('资产研究分析')
    await flush()
    expect(document.body.textContent).toContain('行情与指标')
    // 统一空态带「填入示例」：填入后价格输入框有示例值。
    const sample = [...document.querySelectorAll('button')].find(node => node.textContent === '填入示例')
    if (!sample) throw new Error('load-sample button missing')
    sample.click()
    await flush()
    expect((document.getElementById('a-prices') as HTMLTextAreaElement | null)?.value).toContain('12.4')
    const compute = [...document.querySelectorAll('button')].find(node => node.textContent === '计算')
    if (!compute) throw new Error('compute button missing')
    compute.click()
    await flush()
    expect(document.body.textContent).toContain('1.234')
    expect(document.body.textContent).toContain('55.5')

    // 保存结果 → 分析记录出现，可回看。
    window.localStorage.clear()
    const save = [...document.querySelectorAll('button')].find(node => node.textContent === '保存结果')
    if (!save) throw new Error('save-result button missing')
    save.click()
    await flush()
    expect(document.body.textContent).toContain('分析记录')
    const view = [...document.querySelectorAll('button')].find(node => node.textContent === '查看')
    if (!view) throw new Error('record view button missing')
    view.click()
    await flush()
    expect(document.body.textContent).toContain('1.234')
    expect(JSON.parse(window.localStorage.getItem('insight.asset.records') || '[]').length).toBe(1)
  })

  it('opens the insight settings from the top-right button', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-work/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const views = await readFile(join(panelDir, 'analysis-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    vi.stubGlobal('fetch', vi.fn(async () => json({
      scope: 'hotspot',
      settings: { appearance: 'follow', collectionEnabled: true, autoCollectEnabled: true, maxItemsPerRun: 10, mediaApiEnabled: false },
      meta: { dataDir: 'D:/insight', storeFile: 'D:/insight/store.json', limits: { maxItemsPerRunLimit: 50 } },
      modelCatalog: { providers: [], defaultSelection: null },
      counts: { contents: 0, products: 0, activeSources: 0 },
      sources: [], subscriptions: [], runs: [], reports: [],
      analysis: { contents: 0, days: 7, hotspots: [], stageDistribution: [], platformDistribution: [], newContent24h: 0 },
    })))
    runScript(locales)
    runScript(views)
    runScript(app)
    await flush()

    // 右上角设置入口必须存在（与日常工作一致）。
    const settingsButton = [...document.querySelectorAll<HTMLElement>('button')].find(node => node.textContent === '设置')
    if (!settingsButton) throw new Error('settings button missing on the insight panel')
    settingsButton.click()
    await flush()

    expect(document.body.textContent).toContain('目录')
    const navItems = [...document.querySelectorAll('.settings-nav-item')].map(node => node.textContent)
    expect(navItems[0]).toBe('通用')
    expect(navItems).toEqual(expect.arrayContaining(['热点分析', '趋势分析', '电商情报', 'AI-FDE 实施分析', '大数据']))
    const hotspotNav = [...document.querySelectorAll<HTMLElement>('.settings-nav-item')].find(node => node.textContent === '热点分析')
    if (!hotspotNav) throw new Error('hotspot settings nav missing')
    hotspotNav.click()
    await flush()
    expect(document.querySelector('.settings-nav-item.active')?.textContent).toBe('热点分析')
    expect(document.body.textContent).toContain('单次最多抽取条数')
  })
})

/** 从日常工作二级页退回卡片工作台。 */
function openToolBackToWorkbench (): void {
  const back = [...document.querySelectorAll('button')].find(node => node.textContent === '← 返回工具')
  if (!back) throw new Error('daily back button missing')
  back.click()
}
