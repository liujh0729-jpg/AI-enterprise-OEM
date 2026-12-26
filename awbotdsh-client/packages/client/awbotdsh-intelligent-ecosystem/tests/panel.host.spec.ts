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
    expect(toolTitles()).toEqual(['数据采集', '热点分析', '时尚趋势分析', '电商情报', 'AI-FDE 实施分析', '企业咨询诊断', '潜客数据挖掘', '资产分析'])
    // 首页卡片按分区标题分组：数据、内容、洞察 / 企业智能 / 资产与金融；大数据卡已迁到应用基础设置的 P2P 设置。
    expect([...document.querySelectorAll<HTMLElement>('.card-group .group-title')].map(node => node.textContent)).toEqual(['数据、内容、洞察', '企业智能', '资产与金融'])
    // 分组标题已承担结构，不再额外渲染「工具」小标题。
    expect([...document.querySelectorAll('.section-title')].some(node => node.textContent === '工具')).toBe(false)

    openTool('热点分析')
    await flush()
    expect(document.body.textContent).toContain('全域内容热点分析')

    const back = [...document.querySelectorAll('button')].find(button => button.textContent === '← 返回首页')
    if (!back) throw new Error('back button missing')
    back.click()
    await flush()
    expect(toolTitles()).toEqual(['数据采集', '热点分析', '时尚趋势分析', '电商情报', 'AI-FDE 实施分析', '企业咨询诊断', '潜客数据挖掘', '资产分析'])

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
    expect(toolTitles()).toEqual(['产物与文件', '创作', 'AI Word/Markdown/HTML/社媒', 'AI PPT', 'AI Excel', 'AI PDF', '多维表格', '全能格式转换', '编程', '原型设计', '思维导图', '流程图', 'AI 邮箱', '随手记', '演示画布', 'AI 招投标', 'AI 科研'])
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
      .toEqual(['AI 招投标', '创作', 'AI PPT', '多维表格', '编程', 'AI 邮箱'])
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
    expect(toolTitles()).toEqual(['产物与文件', '创作', 'AI Word/Markdown/HTML/社媒', 'AI PPT', 'AI Excel', 'AI PDF', '多维表格', '全能格式转换', '编程', '原型设计', '思维导图', '流程图', 'AI 邮箱', '随手记', '演示画布', 'AI 招投标', 'AI 科研'])

    openTool('AI 招投标')
    await flush()
    // 工作台先呈现两条递进路径，再从「编标书」路径进入做标书。
    expect(document.body.textContent).toContain('路径一 · 找商机')
    expect(document.body.textContent).toContain('路径二 · 编标书')
    const bidStart = [...document.querySelectorAll('button')].find(node => node.textContent === '去编标')
    if (!bidStart) throw new Error('AI bidding go-to-bid button missing')
    bidStart.click()
    await flush()
    expect(document.body.textContent).toContain('第 1 步 · 新建招标解析')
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
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null })
      // 失败记录已在服务端落库（带 error）：刷新历史并留在页面上，用户能看到失败原因。
      if (url.includes('/fde/analyses')) return json([{ id: 7, companyName: '失败制造', industryLabel: '制造', status: 'failed', readinessScore: 0, oneLineDiagnosis: '', error: '模型返回的分析结果不完整', createdAt: '2026-12-10T02:00:00.000Z' }])
      if (url.includes('/consulting/analyses')) return json([])
      if (url.includes('/api/intelligent-work/state')) {
        return json({
          settings: {},
          meta: {
            analysis: { fdeFields: [], fdeGroups: [], consultingFields: [], consultingGroups: [], frameworks: [], frameworkGroups: [] },
          },
        })
      }
      return json({})
    }))
    const post = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
    runScript(locales)
    runScript(views)
    runScript(app)
    await flush()
    openTool('AI-FDE 实施分析')
    await flush()

    // 失败记录仍在历史里，并显示失败原因而不是空白摘要。
    expect(document.body.textContent).toContain('失败制造')
    expect(document.body.textContent).toContain('模型返回的分析结果不完整')

    // 与面板 t() 相同的查词逻辑：字典未收录时回退到 key 本身。
    const dictionary = (window as unknown as { InsightLocales?: { zh?: Record<string, string> } }).InsightLocales?.zh || {}
    const t = (key: string, vars?: Record<string, string>): string => {
      let value = dictionary[key] || key
      Object.keys(vars || {}).forEach((name) => { value = value.split('{' + name + '}').join(String(vars![name])) })
      return value
    }

    const runButton = (): HTMLButtonElement => {
      const node = [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === '开始分析')
      if (!node) throw new Error('run button missing')
      return node
    }
    const promptInput = document.getElementById('analysis-prompt') as HTMLTextAreaElement | null
    if (!promptInput) throw new Error('analysis prompt input missing')
    promptInput.value = '帮我看看客服场景'
    promptInput.dispatchEvent(new Event('input'))

    // 「开始分析」不再直接提交，而是打开交给三栏工作台 Agent 的提示词弹窗。
    runButton().click()
    await flush()
    const modal = document.querySelector('#modal-root .modal')
    if (!modal) throw new Error('agent handoff modal missing')
    expect(modal.querySelector('h3')?.textContent).toBe(t('analysis.agentTitle'))
    const promptTextarea = document.getElementById('analysis-agent-prompt') as HTMLTextAreaElement | null
    if (!promptTextarea) throw new Error('agent prompt textarea missing')
    // 预填的提示词包含用户输入，并附带 analysis_fde 工具的提示。
    expect(promptTextarea.value).toContain('帮我看看客服场景')
    expect(promptTextarea.value).toContain(t('analysis.agentToolsHint', { tool: 'analysis_fde' }))
    if (dictionary['analysis.agentToolsHint']?.includes('{tool}')) expect(promptTextarea.value).toContain('analysis_fde')
    // 打开弹窗不发起分析请求，按钮也不进入提交中禁用态。
    expect(calls.some(call => call.url.includes('/fde/analyze'))).toBe(false)
    expect(runButton().disabled).toBe(false)

    // 发送：面板处于顶层窗口（没有宿主 iframe）时只提示无法打开工作台，不通知宿主、不发请求。
    const send = [...document.querySelectorAll<HTMLButtonElement>('#modal-root .modal button')].find(node => node.textContent === t('analysis.agentSend'))
    if (!send) throw new Error('agent send button missing')
    send.click()
    await flush()
    expect(document.getElementById('toast-root')?.textContent).toContain(t('analysis.agentNoHost'))
    expect(calls.some(call => call.url.includes('/fde/analyze'))).toBe(false)
    expect(post.mock.calls.some(([message]) => Boolean(message && (message as { type?: string }).type === 'awbotdsh-intelligent-work:open-ai-coding'))).toBe(false)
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

  it('exports the asset result as CSV and moves tabs with the arrow keys', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const assetViews = await readFile(join(panelDir, 'asset-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      if (url.includes('/asset/metrics')) return json({ rows: [{ day: 1, close: 10 }, { day: 2, close: 11 }], note: 'a,b' })
      return json({})
    }))
    // 拦截 Blob 构造，拿到 CSV 文本（下载动作本身在 jsdom 里是空操作）。
    const blobs: string[] = []
    const RealBlob = globalThis.Blob
    vi.stubGlobal('Blob', class extends RealBlob {
      constructor (parts: BlobPart[], options?: BlobPropertyBag) {
        super(parts, options)
        blobs.push(parts.join(''))
      }
    })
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

    const csv = [...document.querySelectorAll('button')].find(node => node.textContent === '另存 CSV')
    if (!csv) throw new Error('csv export button missing')
    csv.click()
    await flush()
    // CSV 文本带 BOM 以便 Excel 识别中文；表头取自第一组对象行。
    expect(blobs.length).toBe(1)
    expect(blobs[0]).toContain('day,close')
    expect(blobs[0]).toContain('1,10')

    // 方向键在页签间移动：焦点在「行情与指标」，按 → 切到下一个页签。
    const firstTab = [...document.querySelectorAll<HTMLElement>('.tabs [role="tab"][data-tab]')].find(node => node.textContent === '行情与指标')
    if (!firstTab) throw new Error('first tab missing')
    firstTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await flush()
    const activeTab = document.querySelector('.tabs [role="tab"][data-tab][aria-selected="true"]')
    expect(activeTab?.textContent).toBe('相关性')
  })

  it('creates a presentation deck and adds a markdown frame from the canvas page', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const daily = await readFile(join(panelDir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = []
    let decks: Array<Record<string, unknown>> = []
    let frames: Array<Record<string, unknown>> = []
    const deck = (): Record<string, unknown> => ({ id: 1, title: '季度汇报', width: 1280, height: 720, background: '#ffffff', frames, createdAt: '', updatedAt: '2026-12-21T09:00:00.000Z' })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null })
      if (url.includes('/daily/presentation/list')) return json(decks)
      if (url.includes('/daily/presentation/get')) return json(deck())
      if (url.includes('/daily/presentation/create')) {
        decks = [{ id: 1, title: '季度汇报', frameCount: 0, updatedAt: '2026-12-21T09:00:00.000Z' }]
        return json(deck())
      }
      if (url.includes('/daily/presentation/frame/add')) {
        frames = [{ id: 'f1', title: '', source: { kind: 'markdown', markdown: '# 第一页' }, x: 0, y: 0, w: 1280, h: 720, order: 1 }]
        return json(deck())
      }
      if (url.includes('/daily/state')) return json({ sources: [], enabledSources: [], account: { connected: false }, counts: {} })
      if (url.includes('/daily/account')) return json({ connected: false })
      return json({})
    }))
    window.history.pushState({}, '', '/intelligent-work/daily')
    runScript(locales)
    runScript(daily)
    runScript(app)
    await flush()

    openTool('演示画布')
    await flush()
    expect(document.body.textContent).toContain('还没有演示')
    const title = document.getElementById('pres-new-title') as HTMLInputElement | null
    if (!title) throw new Error('presentation title input missing')
    title.value = '季度汇报'
    const create = [...document.querySelectorAll('button')].find(node => node.textContent === '新建演示')
    if (!create) throw new Error('create presentation button missing')
    create.click()
    await flush()

    const addFrame = [...document.querySelectorAll('button')].find(node => node.textContent === '添加帧')
    if (!addFrame) throw new Error('add frame button missing')
    addFrame.click()
    await flush()
    const md = document.getElementById('pf-md') as HTMLTextAreaElement | null
    if (!md) throw new Error('markdown frame input missing')
    md.value = '# 第一页'
    md.dispatchEvent(new Event('input'))
    const save = [...document.querySelectorAll('button')].find(node => node.textContent === '保存')
    if (!save) throw new Error('save frame button missing')
    save.click()
    await flush()

    const addCall = calls.find(call => call.url.includes('/daily/presentation/frame/add'))
    expect(addCall?.body).toMatchObject({ id: 1, frame: { source: { kind: 'markdown', markdown: '# 第一页' } } })

    window.history.pushState({}, '', '/intelligent-work')
  })

  it('creates a quick note from the workbench card and shows it in the list', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const daily = await readFile(join(panelDir, 'daily-views.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const calls: Array<{ url: string; body: Record<string, unknown> | null }> = []
    let memos: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      calls.push({ url, body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null })
      if (url.includes('/daily/memos/state')) return json({ memos, tags: [], total: memos.length, archived: 0 })
      if (url.includes('/daily/memos/create')) {
        memos = [{ id: 1, name: '随手记 1', content: '周三前发报价单 #客户', createdAt: '2026-12-21T08:00:00.000Z', updatedAt: '2026-12-21T08:00:00.000Z', pinned: false, archived: false, visibility: 'PRIVATE', attachments: [], reactions: [], tags: ['客户'] }]
        return json(memos[0])
      }
      if (url.includes('/daily/state')) return json({ sources: [], enabledSources: [], account: { connected: false }, counts: {} })
      if (url.includes('/daily/account')) return json({ connected: false })
      return json({})
    }))
    window.history.pushState({}, '', '/intelligent-work/daily')
    runScript(locales)
    runScript(daily)
    runScript(app)
    await flush()

    openTool('随手记')
    await flush()
    expect(document.body.textContent).toContain('还没有随手记')
    const create = [...document.querySelectorAll('button')].find(node => node.textContent === '新建随手记')
    if (!create) throw new Error('new memo button missing')
    create.click()
    await flush()
    const content = document.getElementById('memo-content') as HTMLTextAreaElement | null
    if (!content) throw new Error('memo content input missing')
    content.value = '周三前发报价单 #客户'
    content.dispatchEvent(new Event('input'))
    const save = [...document.querySelectorAll('button')].find(node => node.textContent === '保存')
    if (!save) throw new Error('memo save button missing')
    save.click()
    await flush()

    const createCall = calls.find(call => call.url.includes('/daily/memos/create'))
    expect(createCall?.body).toMatchObject({ content: '周三前发报价单 #客户' })
    // 保存后回到列表并能看到新记录与标签。
    expect(document.body.textContent).toContain('周三前发报价单')
    expect(document.body.textContent).toContain('#客户')

    window.history.pushState({}, '', '/intelligent-work')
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
    expect(navItems).toEqual(expect.arrayContaining(['数据采集', '热点分析', '时尚趋势分析', '电商情报', 'AI-FDE 实施分析']))
    const hotspotNav = [...document.querySelectorAll<HTMLElement>('.settings-nav-item')].find(node => node.textContent === '热点分析')
    if (!hotspotNav) throw new Error('hotspot settings nav missing')
    hotspotNav.click()
    await flush()
    expect(document.querySelector('.settings-nav-item.active')?.textContent).toBe('热点分析')
    // 采集参数已迁到「数据采集 → 采集设置」，热点设置页只指向数据采集。
    expect(document.body.textContent).not.toContain('单次最多抽取条数')
    expect(document.body.textContent).toContain('采集已统一到「智慧分析 → 数据采集」')
    // 通用设置里仍保留采集参数面板（全局设置）。
    const generalNav = [...document.querySelectorAll<HTMLElement>('.settings-nav-item')].find(node => node.textContent === '通用')
    if (!generalNav) throw new Error('general settings nav missing')
    generalNav.click()
    await flush()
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
    const nativeConfirm = vi.fn(() => true)
    vi.stubGlobal('confirm', nativeConfirm)
    window.history.pushState({}, '', '/intelligent-work/daily')
    runScript(locales)
    runScript(daily)
    runScript(app)
    await flush()

    openTool('编程')
    await flush()
    expect(document.body.textContent).toContain('编程工作台')
    // 工具链明细收在顶部「编程工具链」弹层里，先点开再装。
    const envButton = [...document.querySelectorAll('button')].find(node => (node.textContent || '').includes('编程工具链'))
    if (!envButton) throw new Error('coding toolchain button missing')
    envButton.click()
    await flush()
    expect(document.body.textContent).toContain('Git')
    const install = [...document.querySelectorAll('button')].find(node => node.textContent === '安装')
    if (!install) throw new Error('coding toolchain install button missing')
    install.click()
    await flush()
    // 安装前弹出统一样式的确认框（#modal-root 内的模态框，不再是原生 window.confirm）；确认前不发请求。
    const modal = document.querySelector('#modal-root .modal')
    expect(modal).toBeTruthy()
    expect(modal?.textContent).toContain('安装 code-git 会下载并改动本机环境，确认继续？')
    expect(calls.some(call => call.url.includes('/daily/code/toolchain/install'))).toBe(false)
    expect(nativeConfirm).not.toHaveBeenCalled()
    const confirmButton = [...(modal?.querySelectorAll<HTMLButtonElement>('button') || [])].find(node => node.textContent === '安装')
    if (!confirmButton) throw new Error('toolchain install confirm button missing')
    confirmButton.click()
    await flush()
    const installCall = calls.find(call => call.url.includes('/daily/code/toolchain/install'))
    expect(installCall?.body).toEqual({ id: 'git', confirm: true })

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
    // 未绑定工程时入口页按「打开已有 / 新建 / 克隆」分页签，新建表单在「新建工程」页签下。
    const createTab = [...document.querySelectorAll('button')].find(node => node.textContent === '新建工程')
    if (!createTab) throw new Error('new project tab missing')
    createTab.click()
    await flush()
    expect(document.body.textContent).toContain('新建工程')
    const pathInput = [...document.querySelectorAll<HTMLInputElement>('input')].find(node => node.id === 'code-new-path')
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
    const nativeConfirm = vi.fn(() => true)
    vi.stubGlobal('confirm', nativeConfirm)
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

    // 绑定工程后主标签分页，脚本与自定义命令在「运行」页签。
    const runTab = [...document.querySelectorAll('button')].find(node => node.textContent === '运行')
    if (!runTab) throw new Error('run tab missing')
    runTab.click()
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

    // 非法超时值只提示并阻止：不弹确认框、不发起运行请求。
    timeout.value = '999'
    timeout.dispatchEvent(new Event('change'))
    const runCustom = [...document.querySelectorAll('button')].find(node => node.textContent === '运行命令')
    if (!runCustom) throw new Error('custom run button missing')
    runCustom.click()
    await flush()
    expect(document.querySelector('#modal-root .modal')).toBeFalsy()
    expect(calls.some(call => call.url.includes('/daily/code/run/start'))).toBe(false)
    expect(document.getElementById('toast-root')?.textContent).toContain('1-480')
    expect(nativeConfirm).not.toHaveBeenCalled()

    // 合法超时值：先在 #modal-root 弹确认框（不再是原生 window.confirm），确认前不发请求。
    timeout.value = '120'
    timeout.dispatchEvent(new Event('change'))
    runCustom.click()
    await flush()
    const modal = document.querySelector('#modal-root .modal')
    if (!modal) throw new Error('custom run confirm modal missing')
    expect(modal.textContent).toContain('npm run lint')
    expect(calls.some(call => call.url.includes('/daily/code/run/start'))).toBe(false)
    const runConfirm = [...modal.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === '运行')
    if (!runConfirm) throw new Error('custom run confirm button missing')
    runConfirm.click()
    await flush()
    expect(nativeConfirm).not.toHaveBeenCalled()
    const customCall = calls.filter(call => call.url.includes('/daily/code/run/start')).pop()
    expect(customCall?.body).toEqual({ projectId: 1, kind: 'custom', command: 'npm run lint', timeoutMinutes: 120, confirm: true })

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

  it('filters global search by document type and keeps recent searches', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const fetches: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      fetches.push(url)
      if (url.includes('office/search')) {
        return json({ total: 1, scanned: 3, items: [{ kind: 'word', id: 1, title: '年度报告', location: '第 2 段', snippet: '现金流为正' }] })
      }
      return json({})
    }))
    runScript(locales)
    runScript(app)
    await flush()

    const searchButton = [...document.querySelectorAll('button')].find(node => node.textContent === '⌕ 搜索')
    if (!searchButton) throw new Error('topbar search button missing')
    searchButton.click()
    await flush()

    const input = document.querySelector<HTMLInputElement>('#quick-search-input')
    if (!input) throw new Error('quick search input missing')
    input.value = '现金流'
    input.dispatchEvent(new Event('input'))

    const wordChip = [...document.querySelectorAll<HTMLElement>('.chip')].find(node => node.textContent === 'Word')
    if (!wordChip) throw new Error('kind chip missing')
    wordChip.click()
    await flush()

    const run = [...document.querySelectorAll('button')].find(node => node.textContent === '搜索')
    if (!run) throw new Error('search run button missing')
    run.click()
    await flush()

    const searchCall = fetches.find(url => url.includes('office/search'))
    expect(searchCall).toContain('kinds=word')
    expect(document.querySelector('.office-change-diff mark')?.textContent).toBe('现金流')
    // 最近搜索在清空输入并重绘后再次出现。
    input.value = ''
    input.dispatchEvent(new Event('input'))
    wordChip.click()
    await flush()
    expect([...document.querySelectorAll('.chip')].some(node => node.textContent === '现金流')).toBe(true)
    window.history.pushState({}, '', '/intelligent-work')
  })

  it('renders the data collection card with the migrated collect and monitor views', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const collectViews = await readFile(join(panelDir, 'collect-views.ts'), 'utf8')
    const fetches: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      fetches.push(url)
      if (url.includes('/api/marketing/hub/feed')) {
        return json({
          kpi: { works: 2, saves: 3, comments: 4, tasks: 0 },
          tasks: [],
          items: [{ id: 1, title: '首页推荐作品', author: '作者甲', platform: 'douyin', likes: 10, saves: 2, comments: 1, downloadStatus: 'DONE' }],
        })
      }
      if (url.includes('/api/marketing/hub/collections')) {
        return json({ jobs: [{ id: 11, platform: 'douyin', keywords: ['护肤'], status: 'DONE', foundWorks: 2, foundComments: 5 }], kpi: { works: 2, comments: 5, errors: 0 } })
      }
      if (url.includes('/api/marketing/hub/monitors')) return json({ items: [], total: 0 })
      return json({})
    }))
    runScript(locales)
    runScript(collectViews)
    runScript(app)
    await flush()

    openTool('数据采集')
    await flush()
    expect(document.body.textContent).toContain('数据采集')
    const tabs = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].map(node => node.textContent)
    expect(tabs).toEqual(expect.arrayContaining(['内容采集', '商品采集', '首页推荐流', '关键词采集', '采集方案', '主页作品监控', '评论监控', '弹幕监控']))
    // 默认页签是内容采集：读取热点 scope 的洞察状态，并显示采集子页签。
    expect(document.querySelector<HTMLElement>('.tabs .tab.active')?.textContent).toBe('内容采集')
    expect(fetches.some(url => url.includes('/api/intelligent-work/state') && url.includes('scope=hotspot'))).toBe(true)
    const subTabs = [...document.querySelectorAll<HTMLElement>('.collect-insight .tabs .tab')].map(node => node.textContent)
    expect(subTabs).toEqual(expect.arrayContaining(['采集数据源', '采集订阅', '采集批次', '内容库']))

    // 切到商品采集页签：读取 trend scope 的洞察状态。
    const productTab = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].find(node => node.textContent === '商品采集')
    if (!productTab) throw new Error('product collect tab missing')
    productTab.click()
    await flush()
    expect(document.querySelector<HTMLElement>('.tabs .tab.active')?.textContent).toBe('商品采集')
    expect(fetches.some(url => url.includes('/api/intelligent-work/state') && url.includes('scope=trend'))).toBe(true)

    // 切换到首页推荐流页签：调用 /api/marketing/hub/feed 并渲染作品。
    const feedTab = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].find(node => node.textContent === '首页推荐流')
    if (!feedTab) throw new Error('feed tab missing')
    feedTab.click()
    await flush()
    expect(fetches.some(url => url.includes('/api/marketing/hub/feed'))).toBe(true)
    expect(document.body.textContent).toContain('首页推荐作品')

    // 切换到关键词采集页签：调用 /api/marketing/hub/collections 并渲染采集任务。
    const collectTab = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].find(node => node.textContent === '关键词采集')
    if (!collectTab) throw new Error('collect tab missing')
    collectTab.click()
    await flush()
    expect(fetches.some(url => url.includes('/api/marketing/hub/collections'))).toBe(true)
    expect(document.body.textContent).toContain('护肤')

    // 宿主切换面板后通过 open-view 消息直达数据采集页的指定页签。
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'awbotdsh-intelligent-work:open-view', view: 'collect', tab: 'monitor' },
      origin: window.location.origin,
      source: window.parent,
    }))
    await flush()
    const activeTab = document.querySelector<HTMLElement>('.tabs .tab.active')
    expect(activeTab?.textContent).toBe('主页作品监控')

    // 其它业务可注册自己的采集页签与视图，复用在同一个数据采集页面上。
    const host = window as unknown as {
      InsightLocales: { zh: Record<string, string>; en: Record<string, string> }
      AwbotdshInsightCollectViews: { api: { registerTab: (key: string, labelKey?: string) => void; register: (key: string, fn: () => Node) => void } }
    }
    host.InsightLocales.zh['collect.tab.custom'] = '自定义采集'
    host.InsightLocales.en['collect.tab.custom'] = 'Custom collection'
    host.AwbotdshInsightCollectViews.api.registerTab('custom-source', 'collect.tab.custom')
    host.AwbotdshInsightCollectViews.api.register('custom-source', () => {
      const node = document.createElement('div')
      node.textContent = '自定义采集内容'
      return node
    })
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'awbotdsh-intelligent-work:open-view', view: 'collect', tab: 'custom-source' },
      origin: window.location.origin,
      source: window.parent,
    }))
    await flush()
    expect(document.querySelector<HTMLElement>('.tabs .tab.active')?.textContent).toBe('自定义采集')
    expect(document.body.textContent).toContain('自定义采集内容')
  })

  it('configures the shared AIPDD API key from the data collection settings tab', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const collectViews = await readFile(join(panelDir, 'collect-views.ts'), 'utf8')
    const calls: Array<{ url: string; body: string }> = []
    let configured = false
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      const body = typeof init?.body === 'string' ? init.body : ''
      calls.push({ url, body })
      if (url === '/api/platform/link/key-status') {
        return json({
          configured, masked: configured ? 'sk-****abcd' : '', source: configured ? 'file' : '',
          verifiedAt: configured ? '2026-12-01T00:00:00.000Z' : '', platformSites: 'https://www.aipdd.work / https://www.aiworkin.com',
          sharedWith: '供需服务、AIPDD 多模态、模型 → AIPDD、小世界 AIworkin 连接',
        })
      }
      if (url === '/api/platform/link/key-save') {
        configured = true
        return json({ configured: true, masked: 'sk-****abcd', source: 'file', verifiedAt: '2026-12-01T00:00:00.000Z', platformSites: 'https://www.aipdd.work', sharedWith: '模型 → AIPDD' })
      }
      if (url === '/api/platform/link/key-test') {
        return json({ configured: true, masked: 'sk-****abcd', source: 'file', verifiedAt: '2026-12-01T00:00:00.000Z', platformSites: 'https://www.aipdd.work', sharedWith: '模型 → AIPDD' })
      }
      if (url === '/api/platform/link/key-clear') {
        configured = false
        return json({ configured: false, masked: '', source: '', verifiedAt: '', platformSites: 'https://www.aipdd.work', sharedWith: '模型 → AIPDD' })
      }
      return json({ items: [], total: 0, tasks: [], jobs: [], kpi: {} })
    }))
    runScript(locales)
    runScript(collectViews)
    runScript(app)
    await flush()

    openTool('数据采集')
    await flush()
    const settingsTab = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].find(node => node.textContent === '采集设置')
    if (!settingsTab) throw new Error('collect settings tab missing')
    settingsTab.click()
    await flush()
    expect(calls.some(call => call.url === '/api/platform/link/key-status')).toBe(true)
    expect(document.body.textContent).toContain('AIPDD API Key')
    expect(document.body.textContent).toContain('模型 → AIPDD')
    expect(document.body.textContent).toContain('未配置')

    // 填入 Key 并保存：POST /api/platform/link/key-save，保存成功后显示掩码。
    const input = document.querySelector<HTMLInputElement>('input[type="password"]')
    if (!input) throw new Error('aipdd key input missing')
    input.value = 'sk-demo-key'
    input.dispatchEvent(new Event('input'))
    await flush()
    const buttonByText = (text: string): HTMLButtonElement | undefined =>
      [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text)
    const saveButton = buttonByText('保存并验证')
    if (!saveButton) throw new Error('save button missing')
    saveButton.click()
    await flush()
    const saved = calls.find(call => call.url === '/api/platform/link/key-save')
    expect(saved).toBeTruthy()
    expect(JSON.parse(saved!.body)).toEqual({ method: 'key-save', key: 'sk-demo-key' })
    expect(document.body.textContent).toContain('sk-****abcd')

    // 测试连接与清除（清除需确认）。
    buttonByText('测试连接')!.click()
    await flush()
    expect(calls.some(call => call.url === '/api/platform/link/key-test')).toBe(true)
    buttonByText('清除')!.click()
    await flush()
    expect(calls.some(call => call.url === '/api/platform/link/key-clear')).toBe(false)
    const confirm = [...document.querySelectorAll<HTMLButtonElement>('#modal-root .modal button')].find(node => node.textContent === '清除')
    if (!confirm) throw new Error('clear confirm button missing')
    confirm.click()
    await flush()
    expect(calls.some(call => call.url === '/api/platform/link/key-clear')).toBe(true)
    expect(document.body.textContent).toContain('未配置')
  })

  it('asks for confirmation before deleting a profile monitor on the data collection page and skips the POST when cancelled', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const collectViews = await readFile(join(panelDir, 'collect-views.ts'), 'utf8')
    const calls: Array<{ url: string; method: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      calls.push({ url, method: (init && init.method) || 'GET' })
      if (url.startsWith('/api/marketing/hub/monitors?')) {
        return json({ items: [{ id: 7, kind: 'PROFILE', platform: 'douyin', target: 'https://www.douyin.com/user/x', targetName: '演示监控号', frequency: '每 5 分钟', status: 'RUNNING', downloaded: 3 }], total: 1 })
      }
      if (url.startsWith('/api/marketing/hub/monitors/delete')) return json({ deleted: 1 })
      return json({ items: [], total: 0, tasks: [], jobs: [], kpi: {} })
    }))
    runScript(locales)
    runScript(collectViews)
    runScript(app)
    await flush()

    openTool('数据采集')
    await flush()
    const monitorTab = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].find(node => node.textContent === '主页作品监控')
    if (!monitorTab) throw new Error('monitor tab missing')
    monitorTab.click()
    await flush()
    expect(document.body.textContent).toContain('演示监控号')

    const deleteButton = Array.from(document.querySelectorAll('.hub-view button.danger')).find(node => node.textContent === '删除') as HTMLButtonElement | undefined
    expect(deleteButton).toBeTruthy()
    deleteButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()

    const modal = document.querySelector('#modal-root .modal')
    expect(modal).toBeTruthy()
    expect(modal!.textContent).toContain('删除监控')
    expect(modal!.textContent).toContain('演示监控号')
    expect(calls.filter(call => call.url.indexOf('hub/monitors/delete') >= 0)).toHaveLength(0)

    // 取消：弹窗关闭，不发出删除请求。
    const cancel = Array.from(modal!.querySelectorAll('button')).find(node => node.textContent === '取消')
    if (!cancel) throw new Error('cancel button is missing')
    cancel.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.querySelector('#modal-root .modal')).toBeFalsy()
    expect(calls.filter(call => call.url.indexOf('hub/monitors/delete') >= 0)).toHaveLength(0)

    // 再次点击并确认：发出 POST 删除请求。
    const deleteAgain = Array.from(document.querySelectorAll('.hub-view button.danger')).find(node => node.textContent === '删除') as HTMLButtonElement | undefined
    expect(deleteAgain).toBeTruthy()
    deleteAgain!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const modalAgain = document.querySelector('#modal-root .modal')
    const confirm = Array.from(modalAgain!.querySelectorAll('button')).find(node => node.textContent === '删除')
    if (!confirm) throw new Error('confirm button is missing')
    confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const deletes = calls.filter(call => call.url.indexOf('hub/monitors/delete') >= 0)
    expect(deletes).toHaveLength(1)
    expect(deletes[0]!.method).toBe('POST')
    expect(document.getElementById('toast-root')?.textContent).toContain('已删除')
  }, 25_000)

  it('batch-deletes selected collection jobs through confirmation with real ids on the data collection page', async () => {
    vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
    const panelDir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
      .find(candidate => existsSync(join(candidate, 'app.ts')))
    if (!panelDir) throw new Error('panel directory not found for the panel suite')
    const locales = await readFile(join(panelDir, 'locales.ts'), 'utf8')
    const app = await readFile(join(panelDir, 'app.ts'), 'utf8')
    const collectViews = await readFile(join(panelDir, 'collect-views.ts'), 'utf8')
    const calls: Array<{ url: string; method: string; body: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
      const body = typeof init?.body === 'string' ? init.body : ''
      calls.push({ url, method: (init && init.method) || 'GET', body })
      if (url === '/api/marketing/hub/collections' || url.startsWith('/api/marketing/hub/collections?')) {
        return json({
          jobs: [
            { id: 11, platform: 'douyin', keywords: ['关键词甲'], status: 'DONE', foundWorks: 2, foundComments: 5, maxWorksPerKeyword: 20, maxComments: 0, downloadMedia: true, createdAt: '2026-12-01T00:00:00.000Z' },
            { id: 12, platform: 'xhs', keywords: ['关键词乙'], status: 'FAILED', foundWorks: 0, foundComments: 0, maxWorksPerKeyword: 20, maxComments: 0, downloadMedia: false, createdAt: '2026-12-02T00:00:00.000Z' },
          ],
          kpi: { works: 2, comments: 5, errors: 1 },
        })
      }
      if (url.startsWith('/api/marketing/hub/collections/delete')) return json({ deleted: 1 })
      return json({ items: [], total: 0, tasks: [], jobs: [], kpi: {} })
    }))
    runScript(locales)
    runScript(collectViews)
    runScript(app)
    await flush()

    openTool('数据采集')
    await flush()
    const collectTab = [...document.querySelectorAll<HTMLElement>('.tabs .tab')].find(node => node.textContent === '关键词采集')
    if (!collectTab) throw new Error('collect tab missing')
    collectTab.click()
    await flush()
    expect(document.body.textContent).toContain('关键词甲')
    expect(document.body.textContent).toContain('关键词乙')

    const jobBoxes = Array.from(document.querySelectorAll('.hub-view article.feature-card input[type="checkbox"]')) as HTMLInputElement[]
    expect(jobBoxes).toHaveLength(2)
    jobBoxes[0]!.click()
    await flush()
    // 选中一项后，批量删除按钮可点。
    const batchButton = () => Array.from(document.querySelectorAll('.hub-view button')).find(node => node.textContent === '批量删除') as HTMLButtonElement | undefined
    expect(batchButton()).toBeTruthy()
    expect(batchButton()!.disabled).toBe(false)

    // 点批量删除：先弹确认，不直接发请求。
    batchButton()!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const modal = document.querySelector('#modal-root .modal')
    expect(modal).toBeTruthy()
    expect(modal!.textContent).toContain('批量删除')
    expect(modal!.textContent).toContain('删除所选 1 个采集任务')
    expect(calls.filter(call => call.url.indexOf('hub/collections/delete') >= 0)).toHaveLength(0)

    // 取消：不调用接口。
    const cancel = Array.from(modal!.querySelectorAll('button')).find(node => node.textContent === '取消')
    if (!cancel) throw new Error('cancel button is missing')
    cancel.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(calls.filter(call => call.url.indexOf('hub/collections/delete') >= 0)).toHaveLength(0)

    // 再次点击并确认：发出 POST，带真实 ids。
    batchButton()!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const confirm = Array.from(document.querySelector('#modal-root .modal')!.querySelectorAll('button')).find(node => node.textContent === '删除')
    if (!confirm) throw new Error('confirm button is missing')
    confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    const deletes = calls.filter(call => call.url.indexOf('hub/collections/delete') >= 0)
    expect(deletes).toHaveLength(1)
    expect(deletes[0]!.method).toBe('POST')
    expect(JSON.parse(deletes[0]!.body)).toEqual({ ids: [11] })
    expect(document.getElementById('toast-root')?.textContent).toContain('已删除')
  }, 25_000)
})

/** 从日常工作二级页退回卡片工作台。 */
function openToolBackToWorkbench (): void {
  const back = [...document.querySelectorAll('button')].find(node => node.textContent === '← 返回首页')
  if (!back) throw new Error('daily back button missing')
  back.click()
}
