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
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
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
    expect(toolTitles()).toEqual(['热点分析', '趋势分析', '电商情报', 'AI-FDE 实施分析', '企业咨询诊断', '潜客数据挖掘', '资产分析'])
    // 首页卡片按分区标题分组：内容洞察 / 企业智能 / 资产与金融；大数据卡已迁到应用基础设置的 P2P 设置。
    expect([...document.querySelectorAll<HTMLElement>('.card-group .group-title')].map(node => node.textContent)).toEqual(['内容洞察', '企业智能', '资产与金融'])
    // 分组标题已承担结构，不再额外渲染「工具」小标题。
    expect([...document.querySelectorAll('.section-title')].some(node => node.textContent === '工具')).toBe(false)

    openTool('热点分析')
    await flush()
    expect(document.body.textContent).toContain('全域内容热点分析')

    const back = [...document.querySelectorAll('button')].find(button => button.textContent === '← 返回首页')
    if (!back) throw new Error('back button missing')
    back.click()
    await flush()
    expect(toolTitles()).toEqual(['热点分析', '趋势分析', '电商情报', 'AI-FDE 实施分析', '企业咨询诊断', '潜客数据挖掘', '资产分析'])

  })

  it('opens Ecommerce Intel and renders the local feed', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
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
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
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
    expect(document.body.textContent).toContain('P2P 数据底座未启用')
    const poolTab = [...document.querySelectorAll<HTMLElement>('button.tab')].find(node => node.textContent === '潜客池')
    if (!poolTab) throw new Error('prospect pool tab missing')
    poolTab.click()
    await flush()
    expect(document.body.textContent).toContain('潜客池还是空的')
  })

  it('renders the AI-FDE and consulting forms from the state catalog', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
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

    const backToTools = [...document.querySelectorAll('button')].find(node => node.textContent === '← 返回首页')
    if (!backToTools) throw new Error('back button missing on the AI-FDE page')
    backToTools.click()
    await flush()
    openTool('企业咨询诊断')
    await flush()
    expect(document.body.textContent).toContain('咨询框架')
    expect(document.body.textContent).toContain('SWOT')
    expect(document.body.textContent).toContain('还没有咨询诊断')
  })

  it('lands on the daily workbench with AI bidding, AI PPT, AI Word, AI Excel, table, coding and mailbox cards', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const wordEditor = await readFile(join(panelDir, 'word-editor.ts'), 'utf8')
    const excelEditor = await readFile(join(panelDir, 'excel-editor.ts'), 'utf8')
    const pptEditor = await readFile(join(panelDir, 'ppt-editor.ts'), 'utf8')
    const daily = await readFile(join(panelDir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
    // 左侧「日常工作」菜单把面板指到 /insight/daily，落地页就是这张卡片工作台。
    window.history.pushState({}, '', '/intelligent-work/daily')
    runScript(locales)
    runScript(wordEditor)
    runScript(excelEditor)
    runScript(pptEditor)
    runScript(daily)
    runScript(app)
    await flush()

    expect(document.body.textContent).toContain('日常工作')
    expect(toolTitles()).toEqual(['AI Word/Markdown/HTML/社媒', 'AI PPT', 'AI Excel', 'AI PDF', '多维表格', '全能格式转换', '编程', '原型设计', '思维导图', '流程图', 'AI 邮箱', 'AI 招投标', 'AI 科研'])
    // 工作台即本页根节点，不给「返回工具」按钮。
    expect([...document.querySelectorAll('button')].some(node => node.textContent === '← 返回首页')).toBe(false)
    // 日常工作自带加载节奏，顶部不提供刷新按钮。
    expect([...document.querySelectorAll('button')].some(node => node.textContent === '刷新')).toBe(false)

    // 右上角设置按钮进入日常工作设置：左侧是日常工具目录，右侧是工具自己的设置。
    const settingsButton = [...document.querySelectorAll('button')].find(node => node.textContent === '设置')
    if (!settingsButton) throw new Error('daily settings button missing')
    settingsButton.click()
    await flush()
    expect([...document.querySelectorAll<HTMLElement>('.settings-nav-item')].map(node => node.textContent))
      .toEqual(['AI 招投标', 'AI PPT', '多维表格', '编程', 'AI 邮箱'])
    expect(document.body.textContent).toContain('招投标数据源（可多选）')
    const bidNav = [...document.querySelectorAll<HTMLElement>('.settings-nav-item')].find(node => node.textContent === 'AI 招投标')
    if (!bidNav) throw new Error('daily settings nav missing AI bidding section')
    bidNav.click()
    await flush()
    expect(document.body.textContent).toContain('招投标数据源（可多选）')
    const settingsBack = [...document.querySelectorAll('button')].find(node => node.textContent === '← 返回首页')
    if (!settingsBack) throw new Error('daily settings back button missing')
    settingsBack.click()
    await flush()
    expect(toolTitles()).toEqual(['AI Word/Markdown/HTML/社媒', 'AI PPT', 'AI Excel', 'AI PDF', '多维表格', '全能格式转换', '编程', '原型设计', '思维导图', '流程图', 'AI 邮箱', 'AI 招投标', 'AI 科研'])

    openTool('AI 招投标')
    await flush()
    const bidTab = [...document.querySelectorAll('button')].find(node => node.textContent === '做标书')
    if (!bidTab) throw new Error('AI bidding bid tab missing')
    bidTab.click()
    await flush()
    expect(document.body.textContent).toContain('新建标书项目')

    openToolBackToWorkbench()
    openTool('AI PPT')
    await flush()
    expect(document.body.textContent).toContain('演示文稿')
    expect(document.body.textContent).toContain('新建')
    expect(document.body.textContent).not.toContain('新建演示文稿项目')

    openToolBackToWorkbench()
    openTool('AI Word/Markdown/HTML/社媒')
    await flush()
    expect(document.body.textContent).toContain('AI Word/Markdown/HTML')
    expect([...document.querySelectorAll('button')].some(node => node.textContent === '新建')).toBe(true)
    expect(document.body.textContent).not.toContain('我的 Word 文档')

    openToolBackToWorkbench()
    openTool('AI Excel')
    await flush()
    expect(document.body.textContent).toContain('Excel 工作簿')
    expect(document.body.textContent).toContain('新建')

    openToolBackToWorkbench()
    openTool('AI 邮箱')
    expect(post.mock.calls.some(call => (call[0] as { type?: string }).type === 'awbotdsh-intelligent-work:open-mail')).toBe(true)

    // 复位地址，后续用例仍从工具首页启动。
    window.history.pushState({}, '', '/intelligent-work')
  })

  it('opens the new AI PPT editor list without the old outline form', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 0 })
    window.scrollTo = vi.fn()
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const pptEditor = await readFile(join(panelDir, 'ppt-editor.ts'), 'utf8')
    const daily = await readFile(join(panelDir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      if (url.includes('daily/state')) return json({ sources: [], enabledSources: [], account: { connected: false } })
      if (url.includes('daily/ppt/projects')) return json([])
      if (url.includes('daily/ppt/styles')) return json([])
      return json({})
    }))
    window.history.pushState({}, '', '/intelligent-work/daily')
    runScript(locales)
    runScript(pptEditor)
    runScript(daily)
    runScript(app)
    await flush()
    openTool('AI PPT')
    await flush()
    expect(document.body.textContent).toContain('演示文稿')
    expect(document.body.textContent).toContain('新建')
    expect(document.body.textContent).toContain('还没有演示文稿')
    // 旧大纲/逐页生成表单已删除，不再出现。
    expect(document.body.textContent).not.toContain('新建演示文稿项目')
    expect(document.body.textContent).not.toContain('第一步：规划演示大纲')
    window.history.pushState({}, '', '/intelligent-work')
  })

  it('opens an asset tool, computes, and renders the deterministic result', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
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

    openTool('资产分析')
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
    expect((JSON.parse(window.localStorage.getItem('insight.asset.records') || '[]') as unknown[]).length).toBe(1)
  })

  it('offers a confirmed network download on the asset page and renders the result', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const assetViews = await readFile(join(panelDir, 'asset-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const calls: Array<{ url: string; body: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      if (url.includes('/api/intelligent-work/assets')) {
        calls.push({ url, body: init && typeof init.body === 'string' ? JSON.parse(init.body) as unknown : null })
        return json({ path: '/home/plugin/downloads/a.pdf', sha256: 'a'.repeat(64), bytes: 42, pieces: 3, endpoint: 'http://peer-a' })
      }
      return json({})
    }))
    runScript(locales)
    runScript(assetViews)
    runScript(app)
    await flush()

    openTool('资产分析')
    await flush()

    // 入口与说明：只写本机插件下载目录 + 逐片/整包校验 + 需要 P2P。
    expect(document.body.textContent).toContain('从网络下载')
    expect(document.body.textContent).toContain('只写本机插件下载目录')
    expect(document.body.textContent).toContain('校验 SHA-256')
    expect(document.body.textContent).toContain('P2P')

    // 缺 SHA：本地阻止，不发请求。
    const download = [...document.querySelectorAll('button')].find(node => node.textContent === '下载')
    if (!download) throw new Error('network download button missing')
    download.click()
    await flush()
    expect(document.body.textContent).toContain('必须是 64 位十六进制')
    expect(calls.length).toBe(0)

    // 填好摘要后先二次确认；确认前不请求。
    const sha = document.getElementById('n-sha') as HTMLInputElement | null
    if (!sha) throw new Error('sha input missing')
    sha.value = 'a'.repeat(64)
    const version = document.getElementById('n-version') as HTMLInputElement | null
    if (!version) throw new Error('version input missing')
    version.value = '2'
    const again = [...document.querySelectorAll('button')].find(node => node.textContent === '下载')
    if (!again) throw new Error('network download button missing after validation')
    again.click()
    await flush()
    expect(document.body.textContent).toContain('确认从网络下载')
    expect(calls.length).toBe(0)

    const confirm = [...document.querySelectorAll<HTMLElement>('#modal-root button')].find(node => node.textContent === '确认下载')
    if (!confirm) throw new Error('confirm download button missing')
    confirm.click()
    await flush()

    // 动作名走请求体的 action；成功后显示落盘路径、字节数与分片数。
    expect(calls.length).toBe(1)
    expect(calls[0]!.body).toEqual({ action: 'networkDownload', fileSha256: 'a'.repeat(64), version: 2 })
    expect(document.body.textContent).toContain('下载结果')
    expect(document.body.textContent).toContain('/home/plugin/downloads/a.pdf')
    expect(document.body.textContent).toContain('42 字节')
    const piecesRow = [...document.querySelectorAll<HTMLElement>('.asset-network .kv-row')]
      .find(node => node.querySelector('.kv-key')?.textContent === '分片数')
    expect(piecesRow?.querySelector('.kv-cell')?.textContent).toBe('3')
    expect(document.body.textContent).toContain('http://peer-a')
  })

  it('renders an actionable error when the network download fails', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const assetViews = await readFile(join(panelDir, 'asset-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      if (url.includes('/api/intelligent-work/assets')) {
        return { ok: false, status: 400, json: async () => ({ error: '网络资产下载需要 P2P 公共服务（awbotdshP2P）：请先在设置里启用共享大数据网络' }) }
      }
      return json({})
    }))
    runScript(locales)
    runScript(assetViews)
    runScript(app)
    await flush()

    openTool('资产分析')
    await flush()
    const sha = document.getElementById('n-sha') as HTMLInputElement | null
    if (!sha) throw new Error('sha input missing')
    sha.value = 'b'.repeat(64)
    const download = [...document.querySelectorAll('button')].find(node => node.textContent === '下载')
    if (!download) throw new Error('network download button missing')
    download.click()
    await flush()
    const confirm = [...document.querySelectorAll<HTMLElement>('#modal-root button')].find(node => node.textContent === '确认下载')
    if (!confirm) throw new Error('confirm download button missing')
    confirm.click()
    await flush()

    expect(document.body.textContent).toContain('P2P 公共服务')
    // 可行动的下一步：提示先启用 P2P 共享大数据网络。
    expect(document.body.textContent).toContain('P2P 共享网络未就绪')
    expect(document.body.textContent).not.toContain('下载结果')
  })

  it('keeps the failed FDE record with its error in history and does not resubmit while busy', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const views = await readFile(join(panelDir, 'analysis-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    let analyses: unknown[] = []
    let analyzeCalls = 0
    let release: (() => void) | null = null
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      if (url.includes('/fde/analyze')) {
        analyzeCalls += 1
        await new Promise<void>((resolve) => { release = resolve as () => void })
        analyses = [{ id: 7, companyName: '失败制造', industryLabel: '制造', status: 'failed', readinessScore: 0, oneLineDiagnosis: '', error: '模型返回的分析结果不完整', createdAt: '2026-12-10T02:00:00.000Z' }]
        return { ok: false, status: 500, json: async () => ({ error: '模型返回的分析结果不完整' }) }
      }
      if (url.includes('/fde/analyses')) return json(analyses)
      if (url.includes('/consulting/analyses')) return json([])
      if (url.includes('/api/intelligent-work/state')) {
        return json({ settings: {}, meta: { analysis: { fdeFields: [], fdeGroups: [], consultingFields: [], consultingGroups: [], frameworks: [], frameworkGroups: [] } } })
      }
      return json({})
    }))
    runScript(locales)
    runScript(views)
    runScript(app)
    await flush()
    openTool('AI-FDE 实施分析')
    await flush()

    const runButton = (): HTMLButtonElement => {
      const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '开始分析')
      if (!node) throw new Error('run button missing')
      return node
    }
    runButton().click()
    await flush()
    // 提交中按钮禁用：重复点击不再发请求。
    expect(runButton().disabled).toBe(true)
    runButton().click()
    await flush()
    expect(analyzeCalls).toBe(1)
    ;(release as (() => void) | null)?.()
    await flush()
    // 失败后历史仍在，并显示失败原因而不是空白摘要。
    expect(document.body.textContent).toContain('失败制造')
    expect(document.body.textContent).toContain('模型返回的分析结果不完整')
    expect(runButton().disabled).toBe(false)
  })

  it('summarizes truncated asset tables instead of silently dropping rows', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const assetViews = await readFile(join(panelDir, 'asset-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const rows = Array.from({ length: 205 }, (_, index) => ({ day: index + 1, close: 10 + index }))
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      if (url.includes('/asset/metrics')) return json({ rows, ratio: Number.NaN })
      return json({})
    }))
    runScript(locales)
    runScript(assetViews)
    runScript(app)
    await flush()
    openTool('资产分析')
    await flush()
    const sample = [...document.querySelectorAll('button')].find(node => node.textContent === '填入示例')
    if (!sample) throw new Error('load-sample button missing')
    sample.click()
    await flush()
    const compute = [...document.querySelectorAll('button')].find(node => node.textContent === '计算')
    if (!compute) throw new Error('compute button missing')
    compute.click()
    await flush()
    // 大表格截断到 200 行并明确告知总数；NaN 显示为「—」。
    expect(document.querySelectorAll('.asset-result tbody tr').length).toBe(200)
    expect(document.body.textContent).toContain('仅显示前 200 行（共 205 行）')
    expect(document.body.textContent).not.toContain('NaN')
  })

  it('opens the insight settings from the top-right button', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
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
    expect(navItems).toEqual(expect.arrayContaining(['热点分析', '趋势分析', '电商情报', 'AI-FDE 实施分析']))
    const hotspotNav = [...document.querySelectorAll<HTMLElement>('.settings-nav-item')].find(node => node.textContent === '热点分析')
    if (!hotspotNav) throw new Error('hotspot settings nav missing')
    hotspotNav.click()
    await flush()
    expect(document.querySelector('.settings-nav-item.active')?.textContent).toBe('热点分析')
    expect(document.body.textContent).toContain('单次最多抽取条数')
  })

  it('opens the coding card and installs a toolchain by its installable id', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const daily = await readFile(join(panelDir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null })
      if (url.includes('/daily/code/state')) {
        return json({
          projects: [],
          runs: [],
          env: [{ id: 'code-git', status: 'missing', required: false, detail: { zh: 'Git', en: 'Git' }, installable: 'git' }],
          capabilities: { shell: true, env: true },
        })
      }
      if (url.includes('/daily/code/toolchain/install')) return json({ ok: true, env: [] })
      if (url.includes('/daily/state')) return json({ sources: [], enabledSources: [], account: { connected: false }, counts: {} })
      if (url.includes('/daily/account')) return json({ connected: false })
      return json({})
    }))
    vi.stubGlobal('confirm', vi.fn(() => true))
    window.history.pushState({}, '', '/intelligent-work/daily')
    runScript(locales)
    runScript(daily)
    runScript(app)
    await flush()

    openTool('编程')
    await flush()
    expect(document.body.textContent).toContain('编程工作台')
    expect(document.body.textContent).toContain('Git')
    const install = [...document.querySelectorAll('button')].find(node => node.textContent === '安装')
    if (!install) throw new Error('coding toolchain install button missing')
    install.click()
    await flush()
    const installCall = calls.find(call => call.url.includes('/daily/code/toolchain/install'))
    expect(installCall?.body).toMatchObject({ id: 'git', confirm: true })

    window.history.pushState({}, '', '/intelligent-work')
  })

  it('creates a coding project from a template in the coding card', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const daily = await readFile(join(panelDir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null })
      if (url.includes('/daily/code/state')) return json({ projects: [], runs: [], env: [], capabilities: { shell: true, env: true } })
      if (url.includes('/daily/code/templates')) return json([{ id: 'web-static', name: '纯静态网页', description: '静态页', kind: 'web' }])
      if (url.includes('/daily/code/project/create')) return json({ template: 'web-static', project: { id: 1, name: 'demo', path: 'D:/tmp/demo', kind: 'web', packageManager: '', scripts: {} } })
      if (url.includes('/daily/state')) return json({ sources: [], enabledSources: [], account: { connected: false }, counts: {} })
      if (url.includes('/daily/account')) return json({ connected: false })
      return json({})
    }))
    window.history.pushState({}, '', '/intelligent-work/daily')
    runScript(locales)
    runScript(daily)
    runScript(app)
    await flush()

    openTool('编程')
    await flush()
    expect(document.body.textContent).toContain('新建工程')
    const pathInput = [...document.querySelectorAll<HTMLInputElement>('input')].find(node => node.placeholder === '新工程目录绝对路径')
    if (!pathInput) throw new Error('new project path input missing')
    pathInput.value = 'D:/tmp/demo'
    pathInput.dispatchEvent(new Event('change'))
    const create = [...document.querySelectorAll('button')].find(node => node.textContent === '创建并绑定')
    if (!create) throw new Error('create project button missing')
    create.click()
    await flush()
    const createCall = calls.find(call => call.url.includes('/daily/code/project/create'))
    expect(createCall?.body).toMatchObject({ template: 'web-static', path: 'D:/tmp/demo' })

    window.history.pushState({}, '', '/intelligent-work')
  })

  it('confirms custom commands and carries the run timeout gate', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const daily = await readFile(join(panelDir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const project = { id: 1, name: 'demo', path: 'D:/tmp/demo', kind: 'web', packageManager: 'npm', scripts: { build: 'npm run build' }, customCommands: [] }
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null })
      if (url.includes('/daily/code/state')) return json({ projects: [project], runs: [], env: [], capabilities: { shell: true, env: true } })
      if (url.includes('/daily/code/scripts')) return json([{ name: 'build', command: 'npm run build' }])
      if (url.includes('/daily/code/run/start')) return json({ id: 7 })
      if (url.includes('/daily/state')) return json({ sources: [], enabledSources: [], account: { connected: false }, counts: {} })
      if (url.includes('/daily/account')) return json({ connected: false })
      return json({})
    }))
    const confirm = vi.fn(() => true)
    vi.stubGlobal('confirm', confirm)
    window.history.pushState({}, '', '/intelligent-work/daily')
    runScript(locales)
    runScript(daily)
    runScript(app)
    await flush()

    openTool('编程')
    await flush()
    const select = [...document.querySelectorAll('button')].find(node => node.textContent === '查看')
    if (!select) throw new Error('project select button missing')
    select.click()
    await flush()

    // 自定义命令旁的「单次最长运行」默认 120 分钟，边界为 1..480。
    expect(document.body.textContent).toContain('单次最长运行')
    const timeout = document.getElementById('code-timeout') as HTMLInputElement | null
    if (!timeout) throw new Error('code timeout input missing')
    expect(timeout.value).toBe('120')
    expect(timeout.min).toBe('1')
    expect(timeout.max).toBe('480')

    const command = document.getElementById('code-command') as HTMLInputElement | null
    if (!command) throw new Error('custom command input missing')
    command.value = 'npm run lint'
    command.dispatchEvent(new Event('change'))

    // 非法超时值只提示并阻止，不发起运行请求，也不弹二次确认。
    timeout.value = '999'
    timeout.dispatchEvent(new Event('change'))
    const runCustom = [...document.querySelectorAll('button')].find(node => node.textContent === '运行命令')
    if (!runCustom) throw new Error('custom run button missing')
    runCustom.click()
    await flush()
    expect(calls.some(call => call.url.includes('/daily/code/run/start'))).toBe(false)
    expect(document.getElementById('toast-root')?.textContent).toContain('1-480')
    expect(confirm).not.toHaveBeenCalled()

    // 合法超时值：先二次确认，再带 confirm 与 timeoutMinutes 启动。
    timeout.value = '120'
    timeout.dispatchEvent(new Event('change'))
    runCustom.click()
    await flush()
    expect(confirm).toHaveBeenCalledTimes(1)
    const customCall = calls.filter(call => call.url.includes('/daily/code/run/start')).pop()
    expect(customCall?.body).toMatchObject({ projectId: 1, kind: 'custom', command: 'npm run lint', confirm: true, timeoutMinutes: 120 })

    // 模板预设命令直接启动：不带 confirm，也不带 timeoutMinutes。
    const build = [...document.querySelectorAll('button')].find(node => node.textContent === '构建')
    if (!build) throw new Error('build run button missing')
    build.click()
    await flush()
    const buildCall = calls.filter(call => call.url.includes('/daily/code/run/start')).pop()
    expect(buildCall?.body).toMatchObject({ projectId: 1, kind: 'build', command: 'npm run build' })
    expect(buildCall?.body && 'confirm' in buildCall.body).toBe(false)
    expect(buildCall?.body && 'timeoutMinutes' in buildCall.body).toBe(false)

    window.history.pushState({}, '', '/intelligent-work')
  })

  it('deep links the daily word view when opened in the AI surface side panel', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const wordEditor = await readFile(join(panelDir, 'word-editor.ts'), 'utf8')
    const daily = await readFile(join(panelDir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    vi.stubGlobal('fetch', vi.fn(async () => json({})))
    window.history.pushState({}, '', '/intelligent-work/daily?view=word&aiSurface=side')
    runScript(locales)
    runScript(wordEditor)
    runScript(daily)
    runScript(app)
    await flush()
    expect(document.documentElement.classList.contains('in-ai-side')).toBe(true)
    expect(document.body.textContent).toContain('我的文档')
    expect(document.body.textContent).not.toContain('按用途分组')
    document.documentElement.classList.remove('in-ai-side')
    window.history.pushState({}, '', '/intelligent-work')
  })
})

/** 从日常工作二级页退回卡片工作台。 */
function openToolBackToWorkbench (): void {
  const back = [...document.querySelectorAll('button')].find(node => node.textContent === '← 返回首页')
  if (!back) throw new Error('daily back button missing')
  back.click()
}
