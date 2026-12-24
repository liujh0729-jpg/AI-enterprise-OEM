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

const buttonsByText = (text: string): HTMLButtonElement[] =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].filter(node => node.textContent === text)

const activeTab = (): string | null | undefined =>
  document.querySelector<HTMLElement>('.tabs .tab.active')?.textContent

async function loadPanel (fetchImpl: (url: string) => unknown): Promise<string[]> {
  const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'app.ts')))
  if (!panelDir) throw new Error('panel directory not found for the panel suite')
  const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
  const collectViews = await readFile(join(panelDir, 'collect-views.ts'), 'utf8')
  const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
  const fetches: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
    fetches.push(url)
    return json(fetchImpl(url))
  }))
  // 每个用例独立装载：清掉上一个用例可能遗留的 hub 注册表。
  Reflect.deleteProperty(window, '__AWBHUB__')
  runScript(locales)
  runScript(collectViews)
  runScript(app)
  await flush()
  return fetches
}

const intelStatus = (contents: number): Record<string, unknown> => ({
  contents,
  creators: contents,
  activeSources: contents,
  lastRunAt: '2026-12-04T03:00:00.000Z',
  favorites: 0,
  localContents: contents,
  sharedContents: 0,
  sources: contents ? [{ name: '本机采集源', count: contents }] : [],
})

const corpusDisabled = {
  enabled: false,
  contributeBack: false,
  local: { contents: 0, products: 0 },
  contributed: { contents: 0, products: 0 },
  sharedImported: { contents: 0, products: 0 },
  lastSyncAt: '',
  lastContributeAt: '',
  inbox: null,
  message: '',
}

const feedPayload = {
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
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ecommerce intel collection entry', () => {
  it('routes the empty state to data collection and drops the separate import button', async () => {
    await loadPanel((url) => {
      if (url.includes('/api/intelligent-work/intel/status')) return intelStatus(0)
      if (url.includes('/api/intelligent-work/intel/favorites')) return []
      if (url.includes('/api/intelligent-work/corpus/status')) return corpusDisabled
      if (url.includes('/api/intelligent-work/state')) return { sources: [], runs: [], counts: {} }
      return {}
    })

    openTool('电商情报')
    await flush()
    expect(document.body.textContent).toContain('还没有可分析的数据')
    expect(document.body.textContent).toContain('数据采集 → 内容采集')
    expect(buttonsByText('去导入')).toHaveLength(0)
    expect(document.body.textContent).not.toContain('去导入')
    // 顶部 hero 与空态面板各有一个「去数据采集」主按钮。
    const goCollect = buttonsByText('去数据采集')
    expect(goCollect).toHaveLength(2)
    const emptyAction = document.querySelector<HTMLButtonElement>('.panel .toolbar button.btn.primary')
    if (!emptyAction) throw new Error('empty state collect button missing')
    expect(emptyAction.textContent).toBe('去数据采集')
    expect(emptyAction.disabled).toBe(false)

    emptyAction.click()
    await flush()
    expect(activeTab()).toBe('内容采集')
    expect(document.body.textContent).toContain('数据采集')
    // 不再跳到「热点分析」的采集数据源 / 内容库页签。
    expect(document.body.textContent).not.toContain('全域内容热点分析')
  })

  it('keeps the feed rendering and routes 去数据采集 to the content collection tab', async () => {
    await loadPanel((url) => {
      if (url.includes('/api/intelligent-work/intel/status')) return intelStatus(1)
      if (url.includes('/api/intelligent-work/intel/favorites')) return []
      if (url.includes('/api/intelligent-work/corpus/status')) return corpusDisabled
      if (url.includes('/api/intelligent-work/intel/feed')) return feedPayload
      if (url.includes('/api/intelligent-work/state')) return { sources: [], runs: [], counts: {} }
      return {}
    })

    openTool('电商情报')
    await flush()
    expect(document.body.textContent).toContain('电商情报（本机 + 共享）')
    expect(document.body.textContent).toContain('冬日穿搭测试')
    expect(document.body.textContent).toContain('本机采集源 · 1')
    expect(document.body.textContent).toContain('本机 1 条')
    expect(buttonsByText('去导入')).toHaveLength(0)

    const goCollect = buttonsByText('去数据采集')
    expect(goCollect.length).toBeGreaterThanOrEqual(1)
    expect(goCollect[0]!.disabled).toBe(false)
    goCollect[0]!.click()
    await flush()
    expect(activeTab()).toBe('内容采集')
    expect(document.body.textContent).not.toContain('全域内容热点分析')
  })

  it('never lands on the hotspot collection or import tabs from intel', async () => {
    const fetches = await loadPanel((url) => {
      if (url.includes('/api/intelligent-work/intel/status')) return intelStatus(0)
      if (url.includes('/api/intelligent-work/intel/favorites')) return []
      if (url.includes('/api/intelligent-work/corpus/status')) return corpusDisabled
      if (url.includes('/api/intelligent-work/state')) return { sources: [], runs: [], counts: {} }
      return {}
    })

    openTool('电商情报')
    await flush()
    const goCollect = buttonsByText('去数据采集')
    expect(goCollect).toHaveLength(2)
    goCollect[1]!.click()
    await flush()

    // 数据采集页的当前页签必须是「内容采集」，不是热点分析的采集数据源或内容库。
    expect(activeTab()).toBe('内容采集')
    const tabs = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].map(node => node.textContent)
    expect(tabs).toContain('内容采集')
    expect(tabs).toEqual(expect.arrayContaining(['内容采集', '商品采集']))
    expect(fetches.some(url => url.includes('/api/intelligent-work/state'))).toBe(true)
    // 数据采集页「内容采集」的采集 / 导入入口都在统一页面里。
    expect(document.body.textContent).toContain('导入 CSV/JSON')
    expect(document.body.textContent).toContain('抓取单个链接')
    expect(document.body.textContent).not.toContain('全域内容热点分析')
  })
})
