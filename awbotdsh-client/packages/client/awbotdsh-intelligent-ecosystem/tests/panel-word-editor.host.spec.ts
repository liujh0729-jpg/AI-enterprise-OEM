// @vitest-environment jsdom
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 面板源码是 TS 但不含值级模块语句：转译成浏览器脚本后再 eval。 */
const runScript = (source: string): void => {
  // 面板只有 `import type`（word-editor 的 PanelKit）：类型会被擦除，但顶层 import 语句
  // 让文件成为模块，转译结果会补一句 `export {}`，直接 eval 会抛 SyntaxError。先去掉该行。
  const script = source.replace(/^import type [^\n]*\n/m, '')
  window.eval(ts.transpileModule(script, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText)
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

/** 面板 h() 的自由节点属性：只声明本套件读写的字段。 */
interface PanelNode extends HTMLElement {
  value?: string
  checked?: boolean
  disabled?: boolean
  selected?: boolean
}

/** 面板只传字符串 / 数字文本，这里按原语取文本，避免把对象拼成 [object Object]。 */
const asText = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

const append = (node: Node, child: unknown): void => {
  if (child === null || child === undefined || child === false) return
  if (Array.isArray(child)) {
    child.forEach((item) => { append(node, item) })
    return
  }
  if (child instanceof Node) node.appendChild(child)
  else node.appendChild(document.createTextNode(asText(child)))
}

/** app.ts 里 h() 的最小复刻：属性直挂或落成 attribute，子节点摊平后追加。 */
const h = (tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]): PanelNode => {
  const node: PanelNode = document.createElement(tag)
  Object.entries(attrs ?? {}).forEach(([key, value]) => {
    if (value === undefined || value === null || value === false) return
    if (key === 'class') node.className = asText(value)
    else if (key === 'value') node.value = asText(value)
    else if (key === 'checked') node.checked = Boolean(value)
    else if (key === 'disabled') node.disabled = Boolean(value)
    else if (key === 'selected') node.selected = Boolean(value)
    else if (key.slice(0, 2) === 'on' && typeof value === 'function') node.addEventListener(key.slice(2), value as EventListener)
    else node.setAttribute(key, asText(value))
  })
  children.forEach((child) => { append(node, child) })
  return node
}

/** 词典来自已 eval 的 locales.ts：window.InsightLocales.zh。 */
const translate = (key: string, vars?: Record<string, unknown>): string => {
  const dictionary = (window as unknown as { InsightLocales?: { zh?: Record<string, string> } }).InsightLocales?.zh ?? {}
  const text = dictionary[key] ?? key
  if (!vars) return text
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match))
}

interface Call {
  action: string
  body: unknown
  resolve: (value: unknown) => void
}

interface EditorHandle {
  page: () => HTMLElement
  back: () => boolean
  openFile: (request: { path: string; sessionId: string }) => void
}

interface Kit {
  h: typeof h
  t: (key: string, vars?: Record<string, unknown>) => string
  api: (action: string, body?: unknown) => Promise<unknown>
  apiGet: (action: string, params?: Record<string, unknown>) => Promise<unknown>
  table: (
    columns: Array<{ title: string; key?: string; render?: (row: Record<string, unknown>) => unknown }>,
    rows: Array<Record<string, unknown>>,
    emptyText?: string,
  ) => HTMLElement
  toast: (message: string, kind?: string) => void
  reportError: (error: unknown) => void
  formatTime: (value: unknown) => string
  render: () => void
  showModal: (title: string, body: unknown, actions?: unknown[] | null, wide?: boolean) => { close: () => void }
  askAiAgent?: (input: { kind: string; title?: string; prompt: string; what?: string; id?: number }) => boolean
}

/** createBlank 的返回体：空文档 + A4 页边距。 */
const BLANK_DOC = {
  id: 1,
  title: '未命名',
  blocks: [{ id: 'b1', type: 'paragraph', style: 'normal', runs: [] }],
  page: { size: 'a4', marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72 },
}

const panelDir = (): string => {
  const found = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'word-editor.ts')))
  if (!found) throw new Error('panel directory not found for the word editor suite')
  return found
}

const table: Kit['table'] = (columns, rows, emptyText) => {
  const box = document.createElement('div')
  box.className = 'wrd-table'
  const element = document.createElement('table')
  const head = document.createElement('tr')
  columns.forEach((column) => { append(head, h('th', { title: column.title }, column.title)) })
  const thead = document.createElement('thead')
  thead.appendChild(head)
  element.appendChild(thead)
  const body = document.createElement('tbody')
  if (!rows.length) {
    const row = document.createElement('tr')
    const cell = h('td', { colspan: String(columns.length) }, emptyText ?? '')
    row.appendChild(cell)
    body.appendChild(row)
  }
  rows.forEach((item) => {
    const row = document.createElement('tr')
    columns.forEach((column) => {
      const cell = document.createElement('td')
      append(cell, column.render ? column.render(item) : item[column.key ?? ''])
      row.appendChild(cell)
    })
    body.appendChild(row)
  })
  element.appendChild(body)
  box.appendChild(element)
  return box
}

/** 装载 locales + word-editor，用手工 kit 跑 install，并把列表页挂到 #app。 */
async function boot (
  extras: Partial<Kit> = {},
): Promise<{ calls: Call[]; gets: Call[]; modals: Array<{ title: unknown; body: unknown }> }> {
  const dir = panelDir()
  runScript(await readFile(join(dir, 'locales.ts'), 'utf8'))
  runScript(await readFile(join(dir, 'word-editor.ts'), 'utf8'))

  const calls: Call[] = []
  const gets: Call[] = []
  const pending = (queue: Call[], action: string, body: unknown): Promise<unknown> =>
    new Promise<unknown>((resolvePending) => { queue.push({ action, body, resolve: resolvePending }) })
  const api = vi.fn((action: string, body?: unknown) => pending(calls, action, body))
  const apiGet = vi.fn((action: string, params?: Record<string, unknown>) => pending(gets, action, params))

  let editor: EditorHandle | null = null
  const render = (): void => {
    const app = document.getElementById('app')
    if (!app || !editor) return
    app.replaceChildren()
    app.appendChild(editor.page())
  }

  const modals: Array<{ title: unknown; body: unknown }> = []
  const showModal = (title: unknown, body: unknown, actions?: unknown[] | null): { close: () => void } => {
    const root = document.getElementById('modal-root')
    if (!root) throw new Error('modal root missing')
    root.replaceChildren()
    const modal = document.createElement('div')
    if (body instanceof Node) modal.appendChild(body)
    const close = (): void => { root.replaceChildren() }
    for (const action of (actions ?? []) as Array<{ label: string; onClick?: (close: () => void) => void }>) {
      const button = document.createElement('button')
      button.textContent = action.label
      button.addEventListener('click', () => { if (action.onClick) action.onClick(close); else close() })
      modal.appendChild(button)
    }
    root.appendChild(modal)
    modals.push({ title, body })
    return { close }
  }

  const kit: Kit = {
    h,
    t: translate,
    api,
    apiGet,
    table,
    toast: () => undefined,
    reportError: () => undefined,
    formatTime: () => '',
    render,
    showModal,
    ...extras,
  }

  const installed = window as unknown as { AwbotdshInsightWordEditor: { install: (kit: Kit) => EditorHandle } }
  editor = installed.AwbotdshInsightWordEditor.install(kit)
  render()
  return { calls, gets, modals }
}

/** 列表页点「新建」并把空文档喂回 createBlank 的请求。 */
async function createBlankDoc (calls: Call[], doc: unknown = BLANK_DOC): Promise<void> {
  const create = [...document.querySelectorAll('button')].find(node => node.textContent === '新建')
  if (!create) throw new Error('new-document button missing on the word list page')
  create.click()
  const call = calls[calls.length - 1]
  if (!call) throw new Error('blank-document request missing')
  call.resolve(doc)
  await flush()
}

/** 下载响应：可带 Content-Disposition 文件名，blob 里放占位字节。 */
function downloadResponse (filename?: string): {
  ok: boolean
  status: number
  headers: { get: (name: string) => string }
  blob: () => Promise<Blob>
} {
  return {
    ok: true,
    status: 200,
    headers: {
      get: (name: string) => name.toLowerCase() === 'content-disposition' && filename
        ? `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`
        : '',
    },
    blob: async () => new Blob(['bytes']),
  }
}

/** jsdom 没有 ObjectURL 与真实下载：记录临时链接的 download 文件名与 href。 */
function stubLocalDownload (): { downloads: string[]; hrefs: string[]; createObjectURL: ReturnType<typeof vi.fn> } {
  const downloads: string[] = []
  const hrefs: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this.download)
    hrefs.push(this.href)
  })
  const createObjectURL = vi.fn(() => 'blob:mock')
  Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
  Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true })
  return { downloads, hrefs, createObjectURL }
}

/** 清掉手工挂到 URL 上的 ObjectURL 桩，避免影响后续用例。 */
function restoreLocalDownload (): void {
  Reflect.deleteProperty(URL, 'createObjectURL')
  Reflect.deleteProperty(URL, 'revokeObjectURL')
}

/** 取可编辑段落里的第一个文本节点，用来摆选区。 */
function firstTextNode (root: Node): Text {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const node = walker.nextNode()
  if (!node) throw new Error('text node missing')
  return node as Text
}

/** 设置 DOM 选区（左闭右开的字符偏移）。 */
function placeSelection (startNode: Node, startOffset: number, endNode: Node = startNode, endOffset: number = startOffset): void {
  const range = document.createRange()
  range.setStart(startNode, startOffset)
  range.setEnd(endNode, endOffset)
  const selection = window.getSelection()
  if (!selection) throw new Error('selection missing')
  selection.removeAllRanges()
  selection.addRange(range)
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  vi.stubGlobal('fetch', vi.fn(async () => json({})))
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
  vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('word editor panel', () => {
  it('creates a blank document without title or material fields and opens the editor', async () => {
    const { calls, gets } = await boot()

    const app = document.getElementById('app')
    if (!app) throw new Error('app root missing')
    expect(app.textContent).toContain('新建')
    const openLabel = [...app.querySelectorAll<HTMLElement>('label')].find(node => node.textContent === '打开')
    expect(openLabel?.querySelector('input[type="file"]')?.getAttribute('accept')).toContain('.docx')
    expect(gets[0]?.action).toBe('daily/word/projects')
    gets[0]?.resolve([])
    await flush()
    expect(app.textContent).toContain('还没有 Word 文档')

    const create = [...app.querySelectorAll('button')].find(node => node.textContent === '新建')
    if (!create) throw new Error('new-document button missing')
    create.click()

    // 新建只发一个空请求体：标题、素材、字数都由后端决定，面板不代填。
    const call = calls[0]
    if (!call) throw new Error('blank-document request missing')
    expect(call.action).toBe('daily/word/project/create')
    expect(call.body).toEqual({})

    call.resolve(BLANK_DOC)
    await flush()

    expect(document.querySelector<HTMLInputElement>('.wrd-title-input')?.value).toBe('未命名')
    expect(document.querySelector('.wrd-ribbon')).not.toBeNull()
    expect([...document.querySelectorAll('.wrd-ribbon-tab')].map(node => node.textContent)).toEqual(['开始', '插入', '布局', '审阅', 'AI'])
    expect(document.querySelector('.wrd-format-switch')).not.toBeNull()
  })

  it('labels the AI ribbon button "AI" and hands the document to the host agent', async () => {
    const askAiAgent = vi.fn((_input: { kind: string; title?: string; prompt: string; what?: string; id?: number }) => true)
    const { calls } = await boot({ askAiAgent })
    await createBlankDoc(calls)

    const aiTab = [...document.querySelectorAll<HTMLElement>('.wrd-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('AI ribbon tab missing')
    aiTab.click()

    const aiButton = [...document.querySelectorAll<HTMLElement>('.wrd-ribbon-btn')].find(node => node.textContent === 'AI')
    if (!aiButton) throw new Error('AI ribbon button missing')
    aiButton.click()
    await flush()

    expect(askAiAgent).toHaveBeenCalledOnce()
    const input = askAiAgent.mock.calls[0]?.[0]
    expect(input).toMatchObject({ kind: 'daily-word', what: 'word', id: 1 })
    expect(input?.prompt).toContain('未命名')
    // 宿主接住了就不再打开页内 AI 侧栏。
    expect(document.querySelector('.wrd-side')).toBeNull()
  })

  it('offers the full theme and style catalogs when the AI assistant is toggled on', async () => {
    const { calls } = await boot()
    await createBlankDoc(calls)

    const aiTab = [...document.querySelectorAll<HTMLElement>('.wrd-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('AI ribbon tab missing')
    aiTab.click()

    const toggle = [...document.querySelectorAll<HTMLElement>('.wrd-ribbon-btn')].find(node => node.title === 'AI 助手')
    if (!toggle) throw new Error('AI assistant toggle missing')
    toggle.click()

    expect(document.querySelector('.wrd-side')).not.toBeNull()
    const selects = [...document.querySelectorAll<HTMLSelectElement>('.wrd-ai select')]
    // 选区范围 + 样式主题 + 文章风格：主题 16 种、风格 7 种，各带一个「不指定」。
    expect(selects.length).toBe(3)
    const theme = selects.find(node => node.querySelector('option')?.textContent === '不指定主题')
    const style = selects.find(node => node.querySelector('option')?.textContent === '不指定风格')
    expect(theme?.querySelectorAll('option').length).toBe(17)
    expect(style?.querySelectorAll('option').length).toBe(8)
    const labels = (select: HTMLSelectElement | undefined): Array<string | null> =>
      select ? [...select.options].map(node => node.textContent) : []
    expect(labels(theme)).toContain('摸鱼绿 · 教程、测评、清单、工具盘点')
    expect(labels(style)).toContain('卡兹克风 · AI/科技深度长文、亲测体验')
  })

  it('opens the writer toolbox and runs a text-cleanup action from the side panel', async () => {
    const { calls } = await boot()
    await createBlankDoc(calls)

    const aiTab = [...document.querySelectorAll<HTMLElement>('.wrd-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('AI ribbon tab missing')
    aiTab.click()
    const toggle = [...document.querySelectorAll<HTMLElement>('.wrd-ribbon-btn')].find(node => node.title === 'AI 助手')
    if (!toggle) throw new Error('AI assistant toggle missing')
    toggle.click()

    const writerTab = [...document.querySelectorAll<HTMLElement>('.wrd-side-tab')].find(node => node.textContent === '写作')
    if (!writerTab) throw new Error('writer side tab missing')
    writerTab.click()
    expect(document.querySelector('.wrd-side')?.textContent).toContain('摘要、清洗、要点')

    const area = document.querySelector<HTMLTextAreaElement>('.wrd-side textarea')
    if (!area) throw new Error('writer textarea missing')
    area.value = '这 是  需要清洗的文本。'
    area.dispatchEvent(new Event('input'))

    const action = document.querySelector<HTMLSelectElement>('.wrd-side select')
    if (!action) throw new Error('writer action select missing')
    action.value = 'cleanup'
    action.dispatchEvent(new Event('change'))
    const run = [...document.querySelectorAll<HTMLElement>('.wrd-side .btn')].find(node => node.textContent === '运行')
    if (!run) throw new Error('writer run button missing')
    run.click()
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(calls.some(call => call.action === 'daily/word/text-cleanup' && (call.body as any)?.text === '这 是  需要清洗的文本。')).toBe(true)
  })

  it('switches the ribbon to Markdown tools without dropping the document title', async () => {
    const { calls } = await boot()
    await createBlankDoc(calls)
    const ribbonButtonTitles = (): Array<string> =>
      [...document.querySelectorAll<HTMLElement>('.wrd-ribbon-btn')].map(node => node.title)
    expect(ribbonButtonTitles()).not.toContain('代码块')
    expect(document.querySelector('.wrd-style-gallery')).not.toBeNull()

    const markdown = [...document.querySelectorAll<HTMLElement>('.wrd-format-btn')].find(node => node.textContent === 'Markdown')
    if (!markdown) throw new Error('markdown format button missing')
    markdown.click()

    // Markdown 视图换成源码工具：标题级别 / 行内代码 / 代码块，Word 样式库让位。
    expect(document.querySelector('.wrd-format-btn.active')?.textContent).toBe('Markdown')
    expect([...document.querySelectorAll('.wrd-ribbon-label')].map(node => node.textContent)).toEqual(
      expect.arrayContaining(['标题级别', '列表']),
    )
    expect(ribbonButtonTitles()).toEqual(expect.arrayContaining(['行内代码', '代码块']))
    expect(document.querySelector('.wrd-style-gallery')).toBeNull()
    expect(document.querySelector<HTMLInputElement>('.wrd-title-input')?.value).toBe('未命名')
  })

  it('keeps the outline on the left and toggles it with a button', async () => {
    const { calls } = await boot()
    await createBlankDoc(calls)

    const main = document.querySelector('.wrd-main')
    const aside = main?.querySelector(':scope > .wrd-outline')
    expect(aside).not.toBeNull()
    expect(aside?.querySelector('.wrd-outline-title')?.textContent).toBe('大纲')
    expect(aside?.classList.contains('wrd-outline-collapsed')).toBe(false)

    const collapse = aside?.querySelector<HTMLButtonElement>('.wrd-outline-toggle')
    if (!collapse) throw new Error('outline collapse button missing')
    collapse.click()
    expect(document.querySelector('.wrd-outline')?.classList.contains('wrd-outline-collapsed')).toBe(true)
    expect(document.querySelector('.wrd-outline-toggle')?.textContent).toBe('»')

    const expand = document.querySelector<HTMLButtonElement>('.wrd-outline-toggle')
    if (!expand) throw new Error('outline expand button missing')
    expand.click()
    expect(document.querySelector('.wrd-outline')?.classList.contains('wrd-outline-collapsed')).toBe(false)
  })

  it('opens the send modal with title and channels only, then sends through the backend', async () => {
    const { calls, modals } = await boot()
    await createBlankDoc(calls)

    const sendButton = document.querySelector<HTMLButtonElement>('.wrd-send-btn')
    if (!sendButton) throw new Error('send button missing')
    expect(sendButton.textContent).toBe('多平台发送')
    sendButton.click()
    expect(modals[0]?.title).toBe('多平台发送')

    // 只保留标题、渠道与发送按钮：不再有预览框、生成文案与复制按钮。
    expect(document.querySelector('.wrd-send-preview')).toBeNull()
    expect(document.body.textContent).not.toContain('复制到剪贴板')
    expect(document.body.textContent).not.toContain('生成发布文案')
    const boxes = [...document.querySelectorAll<HTMLInputElement>('.wrd-send-platforms input[type="checkbox"]')]
    expect(boxes).toHaveLength(13)
    const titleInput = document.querySelector<HTMLInputElement>('.wrd-send-title')
    if (!titleInput) throw new Error('send title input missing')
    titleInput.value = '发布标题'
    boxes[0]!.click()

    const send = [...document.querySelectorAll<HTMLButtonElement>('#modal-root button')].find(node => node.textContent === '发送')
    if (!send) throw new Error('modal send button missing')
    send.click()
    const call = calls[calls.length - 1]
    if (!call) throw new Error('send request missing')
    expect(call.action).toBe('daily/word/send')
    expect(call.body).toEqual({ id: 1, title: '发布标题', platforms: ['weixin'] })

    call.resolve({
      ok: true,
      results: [{ platform: 'weixin', name: '微信公众号', status: 'SUCCESS', method: 'extension', publishedUrl: 'https://mp.weixin.qq.com/s/1', errorMsg: '' }],
    })
    await flush()
    expect(document.querySelector('.wrd-send-status')?.textContent).toBe('发送完成')
    const row = document.querySelector('.wrd-send-result')
    expect(row?.textContent).toContain('微信公众号')
    expect(row?.textContent).toContain('已发送')
    expect(row?.textContent).toContain('Chrome 插件')
  })

  it('applies ribbon formatting and injects the document id for undo/redo', async () => {
    const { calls } = await boot()
    const docWithText = {
      ...BLANK_DOC,
      blocks: [{ id: 'b1', type: 'paragraph', style: 'normal', runs: [{ text: '正文' }] }],
    }
    await createBlankDoc(calls, docWithText)

    const bold = [...document.querySelectorAll<HTMLButtonElement>('.wrd-ribbon-btn')].find(node => node.title === '加粗')
    if (!bold) throw new Error('bold button missing')
    bold.click()
    await flush()
    const patch = calls[calls.length - 1]
    if (!patch) throw new Error('block update missing')
    expect(patch.action).toBe('daily/word/block/update')
    expect(patch.body).toMatchObject({
      id: 1,
      blockId: 'b1',
      runs: [{ text: '正文', bold: true }],
    })
    patch.resolve({ ...docWithText, blocks: [{ id: 'b1', type: 'paragraph', style: 'normal', runs: [{ text: '正文', bold: true }] }] })
    await flush()

    const undo = [...document.querySelectorAll<HTMLButtonElement>('.wrd-ribbon-btn')].find(node => node.title === '撤销')
    if (!undo) throw new Error('undo button missing')
    undo.click()
    await flush()
    const undoCall = calls[calls.length - 1]
    if (!undoCall) throw new Error('undo request missing')
    expect(undoCall.action).toBe('daily/word/undo')
    expect(undoCall.body).toEqual({ id: 1 })
  })

  it('saves the current document locally as docx, markdown and html through fetch + blob anchor', async () => {
    const { calls } = await boot()
    await createBlankDoc(calls, { ...BLANK_DOC, title: '测试文档' })

    const fetchMock = vi.fn(async (url: string) => url.includes('format=docx')
      ? downloadResponse('工作文档.docx')
      : downloadResponse())
    vi.stubGlobal('fetch', fetchMock)
    const { downloads, hrefs, createObjectURL } = stubLocalDownload()

    try {
      // 功能区里有「另存为本地」分组与三种格式按钮。
      expect([...document.querySelectorAll('.wrd-ribbon-label')].map(node => node.textContent)).toContain('另存为本地')
      const button = (title: string): HTMLButtonElement => {
        const found = [...document.querySelectorAll<HTMLButtonElement>('.wrd-ribbon-btn')].find(node => node.title === title)
        if (!found) throw new Error('export button missing: ' + title)
        return found
      }

      button('Word (.docx)').click()
      await flush()
      expect(fetchMock).toHaveBeenCalledWith('/api/intelligent-work/daily/download?what=word&id=1&format=docx')
      expect(createObjectURL).toHaveBeenCalledTimes(1)

      button('Markdown (.md)').click()
      await flush()
      expect(fetchMock).toHaveBeenLastCalledWith('/api/intelligent-work/daily/download?what=word&id=1&format=markdown')

      button('HTML (.html)').click()
      await flush()
      expect(fetchMock).toHaveBeenLastCalledWith('/api/intelligent-work/daily/download?what=word&id=1&format=html')

      // docx 用响应头里的文件名；没有响应头时用文档标题 + 扩展名。
      expect(downloads).toEqual(['工作文档.docx', '测试文档.md', '测试文档.html'])
      expect(hrefs).toEqual(['blob:mock', 'blob:mock', 'blob:mock'])
      expect(createObjectURL).toHaveBeenCalledTimes(3)
    } finally {
      restoreLocalDownload()
    }
  })

  it('renders the whole document inside a single editable surface', async () => {
    const { calls } = await boot()
    const doc = {
      ...BLANK_DOC,
      blocks: [
        { id: 'b1', type: 'paragraph', style: 'normal', runs: [{ text: '第一段' }] },
        { id: 'b2', type: 'paragraph', style: 'h2', runs: [{ text: '第二段' }] },
      ],
    }
    await createBlankDoc(calls, doc)

    const editor = document.querySelector<HTMLElement>('.wrd-editor')
    expect(editor?.getAttribute('contenteditable')).toBe('true')
    expect(document.querySelectorAll('.wrd-editor > .wrd-block-text')).toHaveLength(2)
    // 段落本身不再是独立可编辑块。
    expect(document.querySelector('.wrd-block-text[data-block="b1"]')?.getAttribute('contenteditable')).toBeNull()
  })

  it('splits the current paragraph on Enter and saves the continuous block list', async () => {
    const { calls } = await boot()
    const doc = { ...BLANK_DOC, blocks: [{ id: 'b1', type: 'paragraph', style: 'normal', runs: [{ text: '第一段第二段' }] }] }
    await createBlankDoc(calls, doc)

    const editor = document.querySelector<HTMLElement>('.wrd-editor')
    const block = document.querySelector<HTMLElement>('.wrd-block-text[data-block="b1"]')
    if (!editor || !block) throw new Error('editor missing')
    placeSelection(firstTextNode(block), 3)
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect([...document.querySelectorAll('.wrd-editor > .wrd-block-text')].map(node => node.textContent)).toEqual(['第一段', '第二段'])

    editor.dispatchEvent(new Event('blur'))
    await flush()
    const call = calls[calls.length - 1]
    if (!call) throw new Error('replace request missing')
    expect(call.action).toBe('daily/word/blocks/replace')
    expect((call.body as { blocks: Array<{ runs: Array<{ text: string }> }> }).blocks.map(item => item.runs.map(run => run.text).join(''))).toEqual(['第一段', '第二段'])
  })

  it('merges into the previous paragraph on Backspace at the start of a paragraph', async () => {
    const { calls } = await boot()
    const doc = {
      ...BLANK_DOC,
      blocks: [
        { id: 'b1', type: 'paragraph', style: 'normal', runs: [{ text: '第一段' }] },
        { id: 'b2', type: 'paragraph', style: 'normal', runs: [{ text: '第二段' }] },
      ],
    }
    await createBlankDoc(calls, doc)

    const editor = document.querySelector<HTMLElement>('.wrd-editor')
    const second = document.querySelector<HTMLElement>('.wrd-block-text[data-block="b2"]')
    if (!editor || !second) throw new Error('editor missing')
    placeSelection(firstTextNode(second), 0)
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
    expect([...document.querySelectorAll('.wrd-editor > .wrd-block-text')].map(node => node.textContent)).toEqual(['第一段第二段'])

    editor.dispatchEvent(new Event('blur'))
    await flush()
    const call = calls[calls.length - 1]
    if (!call) throw new Error('replace request missing')
    expect(call.action).toBe('daily/word/blocks/replace')
    expect((call.body as { blocks: Array<{ runs: Array<{ text: string }> }> }).blocks).toHaveLength(1)
    expect((call.body as { blocks: Array<{ runs: Array<{ text: string }> }> }).blocks[0]?.runs.map(run => run.text).join('')).toBe('第一段第二段')
  })

  it('applies formatting across a selection spanning multiple paragraphs', async () => {
    const { calls } = await boot()
    const doc = {
      ...BLANK_DOC,
      blocks: [
        { id: 'b1', type: 'paragraph', style: 'normal', runs: [{ text: '第一段' }] },
        { id: 'b2', type: 'paragraph', style: 'normal', runs: [{ text: '第二段' }] },
      ],
    }
    await createBlankDoc(calls, doc)

    const first = document.querySelector<HTMLElement>('.wrd-block-text[data-block="b1"]')
    const second = document.querySelector<HTMLElement>('.wrd-block-text[data-block="b2"]')
    if (!first || !second) throw new Error('paragraph missing')
    placeSelection(firstTextNode(first), 1, firstTextNode(second), 2)

    const bold = [...document.querySelectorAll<HTMLButtonElement>('.wrd-ribbon-btn')].find(node => node.title === '加粗')
    if (!bold) throw new Error('bold button missing')
    bold.click()
    await flush()

    const call = calls[calls.length - 1]
    if (!call) throw new Error('replace request missing')
    expect(call.action).toBe('daily/word/blocks/replace')
    const blocks = (call.body as { blocks: Array<{ runs: Array<{ text: string; bold?: boolean }> }> }).blocks
    expect(blocks[0]?.runs).toEqual([{ text: '第' }, { text: '一段', bold: true }])
    expect(blocks[1]?.runs).toEqual([{ text: '第二', bold: true }, { text: '段' }])
    expect(window.getSelection()?.toString()).toBe('一段第二')
  })

  it('pastes multi-line plain text as continuous paragraphs', async () => {
    const { calls } = await boot()
    const doc = { ...BLANK_DOC, blocks: [{ id: 'b1', type: 'paragraph', style: 'normal', runs: [{ text: '开头' }] }] }
    await createBlankDoc(calls, doc)

    const editor = document.querySelector<HTMLElement>('.wrd-editor')
    const block = document.querySelector<HTMLElement>('.wrd-block-text[data-block="b1"]')
    if (!editor || !block) throw new Error('editor missing')
    const textNode = firstTextNode(block)
    placeSelection(textNode, textNode.nodeValue?.length ?? 0)
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => '开头\n新行' } })
    editor.dispatchEvent(paste)
    expect([...document.querySelectorAll('.wrd-editor > .wrd-block-text')].map(node => node.textContent)).toEqual(['开头开头', '新行'])

    editor.dispatchEvent(new Event('blur'))
    await flush()
    const call = calls[calls.length - 1]
    if (!call) throw new Error('replace request missing')
    expect(call.action).toBe('daily/word/blocks/replace')
  })

  it('offers per-channel setup buttons with login links and WeChat API configuration', async () => {
    const { calls, gets } = await boot()
    await createBlankDoc(calls)
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    const openSend = (): void => {
      const send = document.querySelector<HTMLButtonElement>('.wrd-send-btn')
      if (!send) throw new Error('send button missing')
      send.click()
    }
    openSend()
    const rows = [...document.querySelectorAll<HTMLElement>('.wrd-send-check-row')]
    expect(rows).toHaveLength(13)
    expect(rows.every(row => row.querySelector('.wrd-channel-config-btn') !== null)).toBe(true)

    const weiboRow = rows.find(row => row.textContent?.includes('微博'))
    if (!weiboRow) throw new Error('weibo row missing')
    weiboRow.querySelector<HTMLButtonElement>('.wrd-channel-config-btn')?.click()
    expect(document.querySelector('.wrd-channel-config')?.textContent).toContain('Chrome CDP')
    const weiboLogin = document.querySelector<HTMLButtonElement>('.wrd-channel-login-btn')
    if (!weiboLogin) throw new Error('weibo login button missing')
    weiboLogin.click()
    expect(openSpy).toHaveBeenCalledWith('https://weibo.com/login.php', '_blank', 'noopener')

    openSend()
    const weixinRow = [...document.querySelectorAll<HTMLElement>('.wrd-send-check-row')].find(row => row.textContent?.includes('微信公众号'))
    if (!weixinRow) throw new Error('weixin row missing')
    weixinRow.querySelector<HTMLButtonElement>('.wrd-channel-config-btn')?.click()
    const statusCall = gets.find(item => item.action === 'daily/word/wechat-config')
    if (!statusCall) throw new Error('wechat config status request missing')
    statusCall.resolve({ appId: 'wx123', secretConfigured: true, configured: true, author: '编辑' })
    await flush()
    expect(document.body.textContent).toContain('IP白名单')
    expect(document.body.textContent).toContain('40164')
    const wechatLogin = document.querySelector<HTMLButtonElement>('.wrd-channel-login-btn')
    if (!wechatLogin) throw new Error('wechat login button missing')
    wechatLogin.click()
    expect(openSpy).toHaveBeenCalledWith('https://mp.weixin.qq.com/', '_blank', 'noopener')

    const password = document.querySelector<HTMLInputElement>('.wrd-wechat-fields input[type="password"]')
    if (!password) throw new Error('wechat secret input missing')
    expect(password.placeholder).toBe('已保存，留空则保持不变')
    password.value = 'new-secret'
    const save = [...document.querySelectorAll<HTMLButtonElement>('#modal-root button')].find(node => node.textContent === '保存配置')
    if (!save) throw new Error('wechat save button missing')
    save.click()
    await flush()
    const saveCall = calls.find(call => call.action === 'daily/word/wechat-config/save')
    if (!saveCall) throw new Error('wechat config save request missing')
    expect(saveCall.body).toMatchObject({ appId: 'wx123', author: '编辑', secret: 'new-secret' })
    saveCall.resolve({ appId: 'wx123', secretConfigured: true, configured: true, author: '编辑' })
    await flush()
  })

  it('flushes pending edits before downloading the edited document', async () => {
    const { calls } = await boot()
    const docWithText = {
      ...BLANK_DOC,
      title: '保存测试',
      blocks: [{ id: 'b1', type: 'paragraph', style: 'normal', runs: [{ text: '旧内容' }] }],
    }
    await createBlankDoc(calls, docWithText)

    // 模拟正文改字后失焦：block/update 进入保存队列但响应还没回来。
    const editable = document.querySelector<HTMLElement>('.wrd-block-text[data-block="b1"]')
    if (!editable) throw new Error('paragraph editor missing')
    editable.textContent = '新内容'
    editable.dispatchEvent(new Event('blur'))
    await flush()
    const patch = calls[calls.length - 1]
    if (!patch) throw new Error('block update missing')
    expect(patch.action).toBe('daily/word/block/update')
    expect(patch.body).toMatchObject({ id: 1, blockId: 'b1', runs: [{ text: '新内容' }] })

    const fetchMock = vi.fn(async () => downloadResponse())
    vi.stubGlobal('fetch', fetchMock)
    const { downloads } = stubLocalDownload()
    try {
      const button = [...document.querySelectorAll<HTMLButtonElement>('.wrd-ribbon-btn')].find(node => node.title === 'Word (.docx)')
      if (!button) throw new Error('docx export button missing')
      button.click()
      await flush()
      // 保存请求未落地前不开始下载。
      expect(fetchMock).not.toHaveBeenCalled()

      patch.resolve({ ...docWithText, blocks: [{ id: 'b1', type: 'paragraph', style: 'normal', runs: [{ text: '新内容' }] }] })
      await flush()
      expect(fetchMock).toHaveBeenCalledWith('/api/intelligent-work/daily/download?what=word&id=1&format=docx')
      expect(downloads).toEqual(['保存测试.docx'])
    } finally {
      restoreLocalDownload()
    }
  })
})
