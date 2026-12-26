// @vitest-environment jsdom
// 产物工作台 / 统一预览器：沿用 panel.host.spec.ts 的夹具把面板脚本转译成浏览器脚本后 eval，
// 用 stub 的 fetch 顶替 /api/intelligent-work/daily/* 与 export-to-workspace，不连真实后端与浏览器。
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 面板源码是 TS 但不含模块值语句：去掉纯类型导入后转译成浏览器脚本再 eval。 */
const runScript = (source: string): void => {
  window.eval(ts.transpileModule(source.replace(/^import\s+type\b[^\n]*\r?\n/gm, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    .outputText
    .replace(/^export \{\};?[ \t]*\r?\n?/gm, ''))
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

const panelDir = (): string => {
  const dir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'app.ts')))
  if (!dir) throw new Error('panel directory not found')
  return dir
}

const wordItem = {
  id: 'word:1',
  kind: 'word',
  rawId: 1,
  title: '周报',
  subtitle: 'AI Word · 3 块 · 120 字',
  previewKind: 'word',
  updatedAt: '2026-01-02T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
  editable: true,
  downloadUrl: '/api/intelligent-work/daily/download?what=word&id=1',
}

const imageItem = {
  id: 'image:img-1',
  kind: 'image',
  rawId: 'img-1',
  title: 'pic.png',
  subtitle: '12.0 KB',
  previewKind: 'image',
  updatedAt: '2026-01-03T00:00:00.000Z',
  createdAt: '2026-01-03T00:00:00.000Z',
  editable: false,
  previewUrl: '/api/intelligent-work/daily/download?what=image&id=img-1',
  downloadUrl: '/api/intelligent-work/daily/download?what=image&id=img-1',
  size: 12288,
}

const sampleItems = [wordItem, imageItem]

interface ArtifactCalls {
  urls: string[]
  calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }>
}

/** 按 fetch 动作名返回桩数据；列表接口按 kind / q 过滤，详情接口按 kind + id 查找。 */
function artifactFetch (options: { failListTimes?: number; delayListMs?: number } = {}): ArtifactCalls {
  const recorded: ArtifactCalls = { urls: [], calls: [] }
  let listFailures = options.failListTimes ?? 0
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
    recorded.urls.push(url)
    recorded.calls.push({
      url,
      method: init?.method || 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null,
    })
    if (url.includes('/daily/artifacts/list') && options.delayListMs) {
      await new Promise(resolveTimer => setTimeout(resolveTimer, options.delayListMs))
    }
    if (url.includes('/daily/artifacts/list') && listFailures > 0) {
      listFailures -= 1
      return { ok: false, status: 500, json: async () => ({ error: '列表读取失败' }) }
    }
    if (url.includes('/daily/artifacts/list')) {
      const parsed = new URL(url, 'http://localhost')
      const kind = parsed.searchParams.get('kind')
      const q = parsed.searchParams.get('q')
      const items = sampleItems.filter(item => (!kind || item.kind === kind) && (!q || item.title.includes(q)))
      return json({ items, total: items.length, counts: { word: 1, image: 1 } })
    }
    if (url.includes('/daily/artifacts/get')) {
      const parsed = new URL(url, 'http://localhost')
      const kind = parsed.searchParams.get('kind')
      const id = parsed.searchParams.get('id')
      return json(sampleItems.find(item => item.kind === kind && String(item.rawId) === id) || null)
    }
    if (url.includes('/daily/artifacts/history')) {
      return json([{ id: 'ai:0', label: 'AI 修改 1', at: '2026-01-01T00:00:00.000Z', kind: 'ai-history', canRevert: true }])
    }
    if (url.includes('/daily/export-to-workspace')) {
      return json({ path: 'ai-docs/word-1-周报.docx', name: 'word-1-周报.docx', bytes: 10 })
    }
    return json({})
  }))
  return recorded
}

const dictionary = (): Record<string, string> =>
  (window as unknown as { InsightLocales?: { zh?: Record<string, string> } }).InsightLocales?.zh || {}
const zhText = (key: string): string => dictionary()[key] || key

interface DailyViewsApi {
  openDocument: (kind: string, id: unknown) => void
  artifact: {
    loadArtifacts: () => Promise<void>
    state: () => { sessionId: string }
  }
}

const dailyViewsApi = (): DailyViewsApi =>
  (window as unknown as { __awbotdshDailyViews: DailyViewsApi }).__awbotdshDailyViews

const buttonByText = (text: string, scope: ParentNode = document): HTMLButtonElement | undefined =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text)

const requireButton = (text: string, scope?: ParentNode): HTMLButtonElement => {
  const button = buttonByText(text, scope || document)
  if (!button) throw new Error(`button missing: ${text}`)
  return button
}

/** 预览工具栏里的按钮：列表项里也有同名按钮（如「添加到对话」「在编辑器中打开」），断言必须限定在工具栏内。 */
const toolbar = (): HTMLElement => {
  const node = document.querySelector<HTMLElement>('.art-preview-actions')
  if (!node) throw new Error('artifact preview toolbar missing')
  return node
}

/** 每次测试都在同一 jsdom 窗口里 eval 面板脚本：先清掉上一次测试装上的全局对象与 message 监听，保证状态隔离。 */
const windowMessageListeners: Array<{ listener: EventListenerOrEventListenerObject; options?: boolean | AddEventListenerOptions | undefined }> = []
const nativeAddEventListener = window.addEventListener.bind(window)
const nativeRemoveEventListener = window.removeEventListener.bind(window)

function resetPanelGlobals (): void {
  const host = window as unknown as Record<string, unknown>
  host.AwbotdshInsightArtifactPreview = undefined
  host.AwbotdshInsightArtifactImage = undefined
  host.AwbotdshInsightCreationViews = undefined
  host.AwbotdshInsightDailyViews = undefined
  host.AwbotdshInsightWordEditor = undefined
  host.AwbotdshInsightExcelEditor = undefined
  host.AwbotdshInsightPptEditor = undefined
  host.__awbotdshDailyViews = undefined
}

/** 加载演示用到的全部面板脚本，并进入日常工作落地页。 */
async function bootPanel (): Promise<void> {
  const dir = panelDir()
  const files = ['locales.ts', 'word-editor.ts', 'excel-editor.ts', 'ppt-editor.ts', 'artifact-image.ts', 'artifact-preview.ts', 'creation-views.ts', 'daily-views.ts', 'app.ts']
  const sources = await Promise.all(files.map(file => readFile(join(dir, file), 'utf8')))
  window.history.pushState({}, '', '/intelligent-work/daily')
  for (const source of sources) runScript(source)
  await flush()
}

/**
 * 宿主 iframe 语义：postToHost 只在 window.parent !== window 时调用 parent.postMessage，
 * 这里把 parent 指向 window.postMessage 的 spy，从而同时断言载荷与 targetOrigin。
 */
async function asHostedPanel (run: (postSpy: ReturnType<typeof vi.spyOn>) => Promise<void>): Promise<void> {
  const postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
  const originalParent = window.parent
  Object.defineProperty(window, 'parent', { value: { postMessage: postSpy }, configurable: true })
  try {
    await run(postSpy)
  } finally {
    Object.defineProperty(window, 'parent', { value: originalParent, configurable: true })
    postSpy.mockRestore()
  }
}

/** 点「产物与文件」卡片进入产物工作台，并取一次列表。 */
async function openWorkbench (): Promise<void> {
  await bootPanel()
  const title = zhText('daily.artifactsTitle')
  const card = [...document.querySelectorAll<HTMLElement>('.feature-card')].find(node => (node.textContent || '').includes(title))
  if (!card) throw new Error('artifacts card missing')
  const action = card.querySelector('button')
  if (!action) throw new Error('artifacts card button missing')
  action.click()
  await flush()
  await dailyViewsApi().artifact.loadArtifacts()
  await flush()
}

beforeEach(() => {
  for (const entry of windowMessageListeners) nativeRemoveEventListener('message', entry.listener, entry.options)
  windowMessageListeners.length = 0
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
    if (type === 'message') windowMessageListeners.push({ listener, options })
    nativeAddEventListener(type, listener, options)
  })
  resetPanelGlobals()
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  window.history.pushState({}, '', '/intelligent-work/daily')
  window.localStorage.clear()
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
})

afterEach(() => {
  for (const entry of windowMessageListeners) nativeRemoveEventListener('message', entry.listener, entry.options)
  windowMessageListeners.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.history.pushState({}, '', '/intelligent-work')
})

describe('artifact workbench', () => {
  it('shows the artifacts card and opens the workbench with the list auto-loaded', async () => {
    const calls = artifactFetch()
    await bootPanel()
    const title = zhText('daily.artifactsTitle')
    expect(title).toBe('产物与文件')
    const card = [...document.querySelectorAll<HTMLElement>('.feature-card')].find(node => (node.textContent || '').includes(title))
    if (!card) throw new Error('artifacts card missing')
    const action = card.querySelector('button')
    if (!action) throw new Error('artifacts card button missing')
    action.click()
    await flush()
    await flush()
    expect(document.querySelector('.art-page')).not.toBeNull()
    // 首次进入工作台页即自动取数（S.items 初始为 null），无需手动点刷新。
    expect(calls.urls.some(url => url.includes('/daily/artifacts/list'))).toBe(true)
    const items = [...document.querySelectorAll<HTMLElement>('.art-item')]
    expect(items).toHaveLength(2)
    expect(items.map(node => node.dataset.kind)).toEqual(['word', 'image'])
  })

  it('does not loop when the list request fails, and retries from the error notice', async () => {
    const calls = artifactFetch({ failListTimes: 1 })
    await bootPanel()
    const card = [...document.querySelectorAll<HTMLElement>('.feature-card')]
      .find(node => (node.textContent || '').includes(dictionary()['daily.artifactsTitle'] || ''))
    const action = card?.querySelector('button')
    if (!action) throw new Error('artifacts card button missing')
    action.click()
    await flush()
    await flush()
    // 失败后只发一次请求，不因重绘反复重试。
    const listCalls = (): number => calls.calls.filter(call => call.url.includes('/daily/artifacts/list')).length
    expect(listCalls()).toBe(1)
    const notice = document.querySelector<HTMLElement>('.art-list-panel .notice.error')
    expect(notice?.textContent).toContain(zhText('common.retry'))
    // 点击重试后重新取数并渲染列表。
    requireButton(zhText('common.retry'), notice || document).click()
    await flush()
    await flush()
    expect(listCalls()).toBe(2)
    expect(document.querySelectorAll('.art-item')).toHaveLength(2)
    expect(document.querySelector('.art-list-panel .notice.error')).toBeNull()
  })

  it('refetches with the new filter when it changes while a list request is in flight', async () => {
    const calls = artifactFetch({ delayListMs: 40 })
    await openWorkbench()
    const listCalls = (): number => calls.calls.filter(call => call.url.includes('/daily/artifacts/list')).length
    const before = listCalls()
    // 首个请求还在途时切换筛选：等它结束后要按 kind=image 再取一次。
    const kindFilter = document.querySelector<HTMLSelectElement>('#art-kind-filter')
    if (!kindFilter) throw new Error('artifact kind filter missing')
    kindFilter.value = 'image'
    kindFilter.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise(resolveTimer => setTimeout(resolveTimer, 120))
    await flush()
    expect(listCalls()).toBeGreaterThanOrEqual(before + 1)
    expect(calls.urls.filter(url => url.includes('kind=image')).length).toBeGreaterThanOrEqual(1)
    expect([...document.querySelectorAll('.art-item')].map(node => node.getAttribute('data-kind'))).toEqual(['image'])
  })

  it('exits fullscreen on Escape', async () => {
    artifactFetch()
    await openWorkbench()
    const hit = document.querySelector<HTMLButtonElement>('.art-item[data-kind="word"] .art-item-hit')
    if (!hit) throw new Error('word item hit missing')
    hit.click()
    await flush()
    const fullscreenButton = [...document.querySelectorAll<HTMLButtonElement>('.art-preview-head button')]
      .find(node => node.getAttribute('aria-label') === zhText('art.fullscreen'))
    if (!fullscreenButton) throw new Error('fullscreen button missing')
    fullscreenButton.click()
    await flush()
    expect(document.querySelector('.art-page-fullscreen')).not.toBeNull()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flush()
    expect(document.querySelector('.art-page-fullscreen')).toBeNull()
  })

  it('opens an image artifact and renders the image viewer', async () => {
    const calls = artifactFetch()
    await openWorkbench()
    const hit = document.querySelector<HTMLButtonElement>('.art-item[data-kind="image"] .art-item-hit')
    if (!hit) throw new Error('image item hit missing')
    hit.click()
    await flush()

    const getUrl = calls.urls.find(url => url.includes('/daily/artifacts/get'))
    expect(getUrl).toBeTruthy()
    expect(getUrl).toContain('kind=image')
    expect(getUrl).toContain('id=img-1')

    expect(document.querySelector('.art-image-viewer')).not.toBeNull()
    const img = document.querySelector<HTMLImageElement>('.art-image-viewer .art-image-stage img')
    expect(img?.getAttribute('src')).toBe('/api/intelligent-work/daily/download?what=image&id=img-1')
    expect(img?.getAttribute('src')?.endsWith('/daily/download?what=image&id=img-1')).toBe(true)
  })

  it('dedupes tabs for the same artifact', async () => {
    artifactFetch()
    await openWorkbench()

    const imageHit = (): HTMLButtonElement => {
      const node = document.querySelector<HTMLButtonElement>('.art-item[data-kind="image"] .art-item-hit')
      if (!node) throw new Error('image item hit missing')
      return node
    }
    imageHit().click()
    await flush()
    imageHit().click()
    await flush()
    expect(document.querySelectorAll('.art-tab')).toHaveLength(1)

    const wordHit = document.querySelector<HTMLButtonElement>('.art-item[data-kind="word"] .art-item-hit')
    if (!wordHit) throw new Error('word item hit missing')
    wordHit.click()
    await flush()
    expect(document.querySelectorAll('.art-tab')).toHaveLength(2)
  })

  it('restores the persisted tab pool and its active preview on open', async () => {
    artifactFetch()
    window.localStorage.setItem('awbotdsh.art.tabs.local', JSON.stringify({
      tabs: [
        { key: 'word:1', kind: 'word', rawId: '1', title: '周报' },
        { key: 'image:img-1', kind: 'image', rawId: 'img-1', title: 'pic.png' },
      ],
      activeTab: 'image:img-1',
    }))
    await openWorkbench()
    const tabs = [...document.querySelectorAll('.art-tab')]
    expect(tabs).toHaveLength(2)
    expect(document.querySelector('.art-tab.active .art-tab-label')?.textContent).toContain('pic.png')
    expect(document.querySelector('.art-image-viewer')).not.toBeNull()
  })

  it('switches and closes tabs', async () => {
    artifactFetch()
    await openWorkbench()

    const hitFor = (kind: string): HTMLButtonElement => {
      const node = document.querySelector<HTMLButtonElement>(`.art-item[data-kind="${kind}"] .art-item-hit`)
      if (!node) throw new Error(`${kind} item hit missing`)
      return node
    }
    hitFor('word').click()
    await flush()
    hitFor('image').click()
    await flush()
    expect(document.querySelector('.art-image-viewer')).not.toBeNull()
    expect(document.querySelectorAll('.art-tab')).toHaveLength(2)

    // 点第一个页签标签（word）：切回 word 摘要，图片查看器消失。
    const firstLabel = document.querySelector<HTMLButtonElement>('.art-tab-label')
    if (!firstLabel) throw new Error('first tab label missing')
    firstLabel.click()
    await flush()
    expect(document.querySelector('.art-image-viewer')).toBeNull()
    expect(document.querySelector('.art-summary-card')).not.toBeNull()
    expect(document.querySelector('.art-tab.active .art-tab-label')?.textContent).toContain('周报')

    // 关闭当前激活页签：剩下 image 页签并自动激活，预览切回图片查看器。
    const activeClose = document.querySelector<HTMLButtonElement>('.art-tab.active .art-tab-close')
    if (!activeClose) throw new Error('active tab close button missing')
    activeClose.click()
    await flush()
    expect(document.querySelectorAll('.art-tab')).toHaveLength(1)
    expect(document.querySelector('.art-tab.active .art-tab-label')?.textContent).toContain('pic.png')
    expect(document.querySelector('.art-image-viewer')).not.toBeNull()
  })

  it('filters the list by keyword and kind', async () => {
    const calls = artifactFetch()
    await openWorkbench()
    const before = calls.urls.length

    const search = document.querySelector<HTMLInputElement>('#art-search')
    if (!search) throw new Error('artifact search input missing')
    search.value = '周报'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    // 输入防抖 250ms 后才取数。
    await new Promise(resolve => setTimeout(resolve, 350))
    await flush()
    const searchUrl = calls.urls.slice(before).filter(url => url.includes('/daily/artifacts/list')).pop()
    expect(searchUrl).toBeTruthy()
    expect(searchUrl).toContain('q=' + encodeURIComponent('周报'))
    expect(searchUrl).toContain('q=%E5%91%A8%E6%8A%A5')
    expect([...document.querySelectorAll('.art-item')].map(node => node.getAttribute('data-kind'))).toEqual(['word'])

    // 切换类型筛选：请求带上 kind=image（此时关键词仍保留，两者组合过滤）。
    const afterSearch = calls.urls.length
    const kindFilter = document.querySelector<HTMLSelectElement>('#art-kind-filter')
    if (!kindFilter) throw new Error('artifact kind filter missing')
    kindFilter.value = 'image'
    kindFilter.dispatchEvent(new Event('change', { bubbles: true }))
    await flush()
    const kindUrl = calls.urls.slice(afterSearch).filter(url => url.includes('/daily/artifacts/list')).pop()
    expect(kindUrl).toBeTruthy()
    expect(kindUrl).toContain('kind=image')
    expect([...document.querySelectorAll('.art-item')]).toHaveLength(0)
  })

  it('adds an artifact to chat', async () => {
    artifactFetch()
    await openWorkbench()
    const hit = document.querySelector<HTMLButtonElement>('.art-item[data-kind="word"] .art-item-hit')
    if (!hit) throw new Error('word item hit missing')
    hit.click()
    await flush()

    await asHostedPanel(async (postSpy) => {
      requireButton(zhText('art.addToChat'), toolbar()).click()
      await flush()
      expect(postSpy).toHaveBeenCalledWith(
        { type: 'awbotdsh-intelligent-work:add-artifact-to-chat', kind: 'word', id: 1, title: '周报' },
        window.location.origin,
      )
    })
  })

  it('reports an unsupported kind instead of falling back to the Word editor', async () => {
    const calls = artifactFetch()
    await openWorkbench()
    dailyViewsApi().openDocument('bogus', 1)
    await flush()
    expect(document.getElementById('toast-root')?.textContent).toContain(zhText('daily.artifactsKindUnsupported'))
    expect(calls.urls.some(url => url.includes('/daily/word/'))).toBe(false)
  })

  it('opens an artifact in its editor', async () => {
    artifactFetch()
    await openWorkbench()
    const hit = document.querySelector<HTMLButtonElement>('.art-item[data-kind="word"] .art-item-hit')
    if (!hit) throw new Error('word item hit missing')
    hit.click()
    await flush()

    const openDocument = vi.fn()
    dailyViewsApi().openDocument = openDocument
    requireButton(zhText('art.openInEditor'), toolbar()).click()
    await flush()
    expect(openDocument).toHaveBeenCalledWith('word', 1)
  })

  it('previews an artifact in the right sidebar after exporting to workspace', async () => {
    const calls = artifactFetch()
    await openWorkbench()
    const hit = document.querySelector<HTMLButtonElement>('.art-item[data-kind="word"] .art-item-hit')
    if (!hit) throw new Error('word item hit missing')
    hit.click()
    await flush()

    // 宿主广播当前会话 id：产物工作台据此导出到会话工作区。
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'awbotdsh-intelligent-work:agent-context', sessionId: 'session-1', workspacePath: 'E:/ws' },
      origin: window.location.origin,
      source: window as unknown as MessageEventSource,
    }))
    await flush()
    expect(dailyViewsApi().artifact.state().sessionId).toBe('session-1')

    await asHostedPanel(async (postSpy) => {
      requireButton(zhText('art.previewInRight'), toolbar()).click()
      await flush()
      expect(postSpy).toHaveBeenCalledWith(
        { type: 'awbotdsh-intelligent-work:open-preview', path: 'ai-docs/word-1-周报.docx', sessionId: 'session-1' },
        window.location.origin,
      )
    })

    const exportCall = calls.calls.find(call => call.url.includes('/daily/export-to-workspace'))
    expect(exportCall).toBeTruthy()
    expect(exportCall?.url).toBe('/api/intelligent-work/daily/export-to-workspace')
    expect(exportCall?.method).toBe('POST')
    expect(exportCall?.body).toEqual({ sessionId: 'session-1', what: 'word', id: 1 })
  })

  it('opens the image annotation editor', async () => {
    artifactFetch()
    await openWorkbench()
    const hit = document.querySelector<HTMLButtonElement>('.art-item[data-kind="image"] .art-item-hit')
    if (!hit) throw new Error('image item hit missing')
    hit.click()
    await flush()

    // jsdom 里的 new Image() 会真的尝试加载 URL；这里用不触发 onload 的假类替代，
    // 只验证编辑器外壳（工具条 + 画布）挂载。
    const OriginalImage = window.Image
    Object.defineProperty(window, 'Image', {
      value: class {
        src = ''
        crossOrigin = ''
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        naturalWidth = 0
        naturalHeight = 0
      },
      configurable: true,
      writable: true,
    })
    try {
      requireButton(zhText('art.imageEdit'), toolbar()).click()
      await flush()
      expect(document.querySelector('.art-image-editor')).not.toBeNull()
      expect(document.querySelectorAll('.art-editor-tools button').length).toBeGreaterThanOrEqual(8)
      expect(document.querySelector('canvas#art-image-canvas')).not.toBeNull()
    } finally {
      Object.defineProperty(window, 'Image', { value: OriginalImage, configurable: true, writable: true })
    }
  })
})
