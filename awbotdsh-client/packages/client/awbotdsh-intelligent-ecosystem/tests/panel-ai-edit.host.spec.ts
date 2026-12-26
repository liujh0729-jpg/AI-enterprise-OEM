// @vitest-environment jsdom
// Word / Excel / PPT 三个编辑器的「AI 编辑」入口：功能区按钮 → 弹窗收集修改要求 → 交给宿主
// askAiAgentEdit（没有宿主时提示并退回页内 AI 助手）。沿用 panel-word-editor / panel-office-editors
// 的夹具：面板源码转译成浏览器脚本后 eval，再用自造的 kit 调 install()。
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 面板源码是 TS 但不含模块值语句：转译成浏览器脚本后再 eval。 */
const runScript = (source: string): void => {
  // 编辑器脚本顶部有 `import type`，转译会给模块补一行 `export {}`；浏览器脚本里它没有意义，去掉再 eval。
  window.eval(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    .outputText
    .replace(/^export \{\};?[ \t]*\r?\n?/gm, ''))
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

type Row = Record<string, unknown>

interface EditorHandle {
  page: () => unknown
  back: () => boolean
  openFile: (request: { path: string; sessionId: string }) => void
}

interface ModalAction {
  label: string
  kind?: string
  disabled?: boolean
  onClick?: (close: () => void) => void
}

interface AiEditInput {
  kind: string
  title?: string
  what?: string
  id?: number | string
  instruction: string
  selection?: string
}

interface Kit {
  h: (tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]) => HTMLElement
  t: (key: string, vars?: Record<string, unknown>) => string
  api: (action: string, body?: unknown) => Promise<unknown>
  apiGet: (action: string, params?: Record<string, unknown>) => Promise<unknown>
  table: (columns: Array<{ title: string; key?: string; render?: (row: Row) => unknown }>, rows: Row[], emptyText?: string) => HTMLElement
  toast: (message: string, kind?: string) => void
  reportError: (error: unknown) => void
  formatTime: (value: unknown) => string
  render: () => void
  showModal: (title: unknown, body: unknown, actions?: ModalAction[] | null) => { close: () => void }
  confirmDialog: (message: unknown, options?: unknown) => Promise<boolean>
  askAiAgent?: (input: { kind: string; title?: string; prompt: string; what?: string; id?: number }) => boolean
  askAiAgentEdit?: (input: AiEditInput) => boolean
}

type FormNode = HTMLElement & { value?: string; checked?: boolean; selected?: boolean; disabled?: boolean }

const textValue = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return ''
}

const appendChild = (node: Node, child: unknown): void => {
  if (child === null || child === undefined || child === false) return
  if (Array.isArray(child)) {
    for (const item of child) appendChild(node, item)
    return
  }
  if (child instanceof Node) node.appendChild(child)
  else node.appendChild(document.createTextNode(textValue(child)))
}

/** app.ts 里 h() 的最小复刻：属性直挂或落成 attribute，子节点摊平后追加。 */
const h = (tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]): HTMLElement => {
  const node: FormNode = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = textValue(value)
    else if (key === 'value') node.value = textValue(value)
    else if (key === 'checked') node.checked = Boolean(value)
    else if (key === 'disabled') node.disabled = Boolean(value)
    else if (key === 'selected') node.selected = Boolean(value)
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value as EventListener)
    else node.setAttribute(key, textValue(value))
  }
  for (const child of children) appendChild(node, child)
  return node
}

const table: Kit['table'] = (columns, rows, emptyText) => {
  if (rows.length === 0) return h('div', { class: 'table-wrap' }, h('div', { class: 'empty' }, emptyText || ''))
  return h('div', { class: 'table-wrap' },
    h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, columns.map(column => h('th', null, column.title)))),
      h('tbody', null, rows.map(row => h('tr', null, columns.map(column => h(
        'td',
        null,
        column.render ? column.render(row) : row[column.key || ''],
      )))))))
}

const dictionary = (): Record<string, string> =>
  (window as unknown as { InsightLocales?: { zh?: Record<string, string> } }).InsightLocales?.zh || {}

const translate = (key: string, vars?: Record<string, unknown>): string => {
  let value = dictionary()[key] ?? key
  for (const [name, replacement] of Object.entries(vars || {})) value = value.split('{' + name + '}').join(String(replacement))
  return value
}

const panelDir = (): string => {
  const found = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'word-editor.ts')))
  if (!found) throw new Error('panel directory not found for the AI edit suite')
  return found
}

interface Harness {
  kit: Kit
  api: ReturnType<typeof vi.fn>
  apiGet: ReturnType<typeof vi.fn>
  toast: ReturnType<typeof vi.fn>
  answer: (action: string, value: unknown) => void
  mount: (handle: EditorHandle) => void
}

/** 与 app.ts 的 showModal 一致：弹窗内容与操作按钮真实放进 #modal-root，便于点击。 */
function createKit (extras: Partial<Kit> = {}): Harness {
  const queued = new Map<string, unknown[]>()
  const dequeue = (action: string, fallback: unknown): Promise<unknown> => {
    const pending = queued.get(action)
    if (pending && pending.length > 0) return Promise.resolve(pending.shift())
    return Promise.resolve(fallback)
  }
  const api = vi.fn((action: string) => dequeue(action, {}))
  const apiGet = vi.fn((action: string) => dequeue(action, []))
  const toast = vi.fn((_message: string, _kind?: string) => undefined)
  let handle: EditorHandle | null = null
  const render = (): void => {
    const host = document.getElementById('app')
    if (!host) throw new Error('panel host missing')
    host.replaceChildren()
    const page = handle ? handle.page() : null
    if (page instanceof Node) host.appendChild(page)
  }
  const showModal = (title: unknown, body: unknown, actions?: ModalAction[] | null): { close: () => void } => {
    const root = document.getElementById('modal-root')
    if (!root) throw new Error('modal root missing')
    root.replaceChildren()
    const modal = document.createElement('div')
    modal.className = 'modal'
    modal.setAttribute('role', 'dialog')
    modal.appendChild(h('h3', null, title))
    if (body instanceof Node) modal.appendChild(body)
    else if (body !== null && body !== undefined) appendChild(modal, body)
    const close = (): void => { root.replaceChildren() }
    const actionsBox = document.createElement('div')
    actionsBox.className = 'modal-actions'
    for (const action of actions ?? []) {
      const button = document.createElement('button')
      button.className = 'btn ' + (action.kind || '')
      button.disabled = Boolean(action.disabled)
      button.textContent = action.label
      button.addEventListener('click', () => {
        if (action.onClick) action.onClick(close)
        else close()
      })
      actionsBox.appendChild(button)
    }
    modal.appendChild(actionsBox)
    root.appendChild(modal)
    return { close }
  }
  const kit: Kit = {
    h,
    t: translate,
    api,
    apiGet,
    table,
    toast,
    reportError: vi.fn((_error: unknown) => undefined),
    formatTime: (value: unknown) => textValue(value ?? ''),
    render,
    showModal,
    confirmDialog: vi.fn(async () => true),
    ...extras,
  }
  return {
    kit,
    api,
    apiGet,
    toast,
    answer: (action: string, value: unknown) => {
      const pending = queued.get(action)
      if (pending) pending.push(value)
      else queued.set(action, [value])
    },
    mount: (next: EditorHandle) => {
      handle = next
      render()
    },
  }
}

const zh = (key: string): string => {
  const value = dictionary()[key]
  if (value === undefined) throw new Error(`locale key missing: ${key}`)
  return value
}

const buttonByText = (text: string, scope: ParentNode = document): HTMLButtonElement | undefined =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text)

const requireButton = (text: string, scope: ParentNode = document): HTMLButtonElement => {
  const button = buttonByText(text, scope)
  if (!button) throw new Error(`button missing: ${text}`)
  return button
}

/** 输入框的可访问名称：优先 aria-label，其次关联的 label（for 指向输入框 id）。 */
const accessibleName = (input: HTMLElement): string => {
  const aria = input.getAttribute('aria-label')
  if (aria) return aria
  const labels = (input as HTMLInputElement).labels
  if (labels && labels.length > 0) return [...labels].map(node => node.textContent || '').join(' ').trim()
  return ''
}

/** 模拟用户在输入框按下 Enter。 */
const pressEnter = (input: HTMLElement): void => {
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
}

/** 按文案找到功能区里的「AI 编辑」按钮。 */
const requireButtonBySelector = (selector: string, text: string): HTMLButtonElement => {
  const button = [...document.querySelectorAll<HTMLButtonElement>(selector)].find(node => node.textContent === text)
  if (!button) throw new Error(`button missing: ${text}`)
  return button
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  vi.stubGlobal('fetch', vi.fn(async () => json({})))
  // 面板的轮询与宿主通信不属于本套用例的观察对象。
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
  vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

interface WordBoot {
  harness: Harness
  calls: Array<{ action: string; body: unknown; resolve: (value: unknown) => void }>
}

const WORD_DOC = {
  id: 1,
  title: '未命名',
  blocks: [{ id: 'b1', type: 'paragraph', style: 'normal', runs: [{ text: '原始段落文本' }] }],
  page: { size: 'a4', marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72 },
}

/** 装载 locales + word-editor，新建一篇带正文的文档并切到「AI」页签。 */
async function bootWord (extras: Partial<Kit> = {}): Promise<WordBoot> {
  const dir = panelDir()
  runScript(await readFile(join(dir, 'locales.ts'), 'utf8'))
  runScript(await readFile(join(dir, 'ui-icons.ts'), 'utf8'))
  runScript(await readFile(join(dir, 'word-editor.ts'), 'utf8'))

  const calls: WordBoot['calls'] = []
  // api 需要按用例手动 resolve，所以先建 harness，再把 kit.api 换成排队版本。
  const harness = createKit(extras)
  const api = vi.fn((action: string, body?: unknown) => new Promise<unknown>((resolvePending) => {
    calls.push({ action, body, resolve: resolvePending })
  }))
  harness.kit.api = api
  const globals = window as unknown as {
    AwbotdshInsightWordEditor?: { install: (kit: Kit) => EditorHandle }
  }
  const extension = globals.AwbotdshInsightWordEditor
  if (!extension) throw new Error('panel script did not register: word-editor.ts')
  harness.mount(extension.install(harness.kit))
  await flush()

  const create = requireButton('新建')
  create.click()
  const call = calls[calls.length - 1]
  if (!call) throw new Error('blank-document request missing')
  expect(call.action).toBe('daily/word/project/create')
  call.resolve(WORD_DOC)
  await flush()

  const aiTab = [...document.querySelectorAll<HTMLElement>('.wrd-ribbon-tab')].find(node => node.textContent === 'AI')
  if (!aiTab) throw new Error('word AI ribbon tab missing')
  aiTab.click()
  await flush()
  return { harness, calls }
}

describe('word editor AI edit', () => {
  it('opens the AI edit modal from the AI ribbon and hands selection + instruction to the host', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    const { harness } = await bootWord({ askAiAgentEdit })

    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.wrd-ribbon-btn')]
      .find(node => node.textContent === zh('wrd.aiEdit'))
    expect(editButton).toBeTruthy()
    expect(editButton?.title).toBe(zh('wrd.aiEditHint'))
    editButton!.click()
    await flush()

    const input = document.getElementById('wrd-ai-edit-input') as HTMLInputElement | null
    expect(input).not.toBeNull()
    // 没有 DOM 选区时退回选中块的正文。
    expect(document.getElementById('modal-root')?.textContent).toContain('原始段落文本')

    input!.value = '把标题改短'
    requireButton(zh('common.ok'), document.getElementById('modal-root')!).click()
    await flush()

    expect(askAiAgentEdit).toHaveBeenCalledOnce()
    expect(askAiAgentEdit).toHaveBeenCalledWith({
      kind: 'daily-word',
      title: zh('daily.wordTitle'),
      what: 'word',
      id: 1,
      instruction: '把标题改短',
      selection: '原始段落文本',
    })
    expect(document.getElementById('modal-root')?.childElementCount).toBe(0)
    expect(harness.toast).not.toHaveBeenCalled()
  })

  it('prefers the DOM selection text and sends it to the host', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    await bootWord({ askAiAgentEdit })

    const block = document.querySelector<HTMLElement>('.wrd-block-text[data-block="b1"]')
    if (!block) throw new Error('block text missing')
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    const textNode = walker.nextNode() as Text | null
    if (!textNode) throw new Error('text node missing')
    const range = document.createRange()
    range.setStart(textNode, 0)
    range.setEnd(textNode, 2)
    const selection = window.getSelection()
    if (!selection) throw new Error('selection missing')
    selection.removeAllRanges()
    selection.addRange(range)

    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.wrd-ribbon-btn')]
      .find(node => node.textContent === zh('wrd.aiEdit'))
    editButton!.click()
    await flush()
    const input = document.getElementById('wrd-ai-edit-input') as HTMLInputElement
    input.value = '更简洁'
    requireButton(zh('common.ok'), document.getElementById('modal-root')!).click()
    await flush()

    expect(askAiAgentEdit).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'daily-word', id: 1, instruction: '更简洁', selection: '原始',
    }))
  })

  it('rejects an empty instruction with a toast and keeps the modal open', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    const { harness } = await bootWord({ askAiAgentEdit })

    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.wrd-ribbon-btn')]
      .find(node => node.textContent === zh('wrd.aiEdit'))
    editButton!.click()
    await flush()
    const input = document.getElementById('wrd-ai-edit-input') as HTMLInputElement
    input.value = '   '
    requireButton(zh('common.ok'), document.getElementById('modal-root')!).click()
    await flush()

    expect(harness.toast).toHaveBeenCalledWith(zh('wrd.aiEditNeedInstruction'), 'error')
    expect(askAiAgentEdit).not.toHaveBeenCalled()
    expect(document.getElementById('wrd-ai-edit-input')).not.toBeNull()
  })

  it('falls back to the in-page AI assistant when no host is available', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => false)
    const { harness } = await bootWord({ askAiAgentEdit })

    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.wrd-ribbon-btn')]
      .find(node => node.textContent === zh('wrd.aiEdit'))
    editButton!.click()
    await flush()
    const input = document.getElementById('wrd-ai-edit-input') as HTMLInputElement
    input.value = '润色'
    requireButton(zh('common.ok'), document.getElementById('modal-root')!).click()
    await flush()

    expect(askAiAgentEdit).toHaveBeenCalledOnce()
    expect(harness.toast).toHaveBeenCalledWith(zh('wrd.aiEditLocalFallback'))
    expect(document.querySelector('.wrd-side')).not.toBeNull()
  })

  it('labels the instruction input so assistive tech can name it', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    await bootWord({ askAiAgentEdit })

    requireButtonBySelector('.wrd-ribbon-btn', zh('wrd.aiEdit')).click()
    await flush()

    const input = document.getElementById('wrd-ai-edit-input') as HTMLInputElement
    expect(input).not.toBeNull()
    expect(accessibleName(input)).toBe(zh('wrd.aiEditInstruction'))
  })

  it('submits the instruction when Enter is pressed in the input', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    await bootWord({ askAiAgentEdit })

    requireButtonBySelector('.wrd-ribbon-btn', zh('wrd.aiEdit')).click()
    await flush()
    const input = document.getElementById('wrd-ai-edit-input') as HTMLInputElement
    input.value = '把段落改短'
    pressEnter(input)
    await flush()

    expect(askAiAgentEdit).toHaveBeenCalledOnce()
    expect(askAiAgentEdit).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'daily-word', id: 1, instruction: '把段落改短', selection: '原始段落文本',
    }))
    expect(document.getElementById('modal-root')?.childElementCount).toBe(0)
  })

  it('warns on Enter with an empty instruction and keeps the modal open', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    const { harness } = await bootWord({ askAiAgentEdit })

    requireButtonBySelector('.wrd-ribbon-btn', zh('wrd.aiEdit')).click()
    await flush()
    const input = document.getElementById('wrd-ai-edit-input') as HTMLInputElement
    pressEnter(input)
    await flush()

    expect(harness.toast).toHaveBeenCalledWith(zh('wrd.aiEditNeedInstruction'), 'error')
    expect(askAiAgentEdit).not.toHaveBeenCalled()
    expect(document.getElementById('wrd-ai-edit-input')).not.toBeNull()
  })

  it('does not let the user AI-edit before the document is loaded', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    const dir = panelDir()
    runScript(await readFile(join(dir, 'locales.ts'), 'utf8'))
    runScript(await readFile(join(dir, 'ui-icons.ts'), 'utf8'))
    runScript(await readFile(join(dir, 'word-editor.ts'), 'utf8'))
    const harness = createKit({ askAiAgentEdit })
    // 列表先有项目行；点开项目后 project 请求挂起，此时 doc 为空。
    const pending: Array<{ action: string; resolve: (value: unknown) => void }> = []
    harness.kit.apiGet = vi.fn((action: string) => {
      if (action === 'daily/word/projects') return Promise.resolve([{ id: 1, title: '季度报告', blockCount: 1, updatedAt: '' }])
      return new Promise<unknown>((resolvePending) => { pending.push({ action, resolve: resolvePending }) })
    })
    const globals = window as unknown as { AwbotdshInsightWordEditor?: { install: (kit: Kit) => EditorHandle } }
    const extension = globals.AwbotdshInsightWordEditor
    if (!extension) throw new Error('panel script did not register: word-editor.ts')
    const handle = extension.install(harness.kit)
    harness.mount(handle)
    await flush()

    const row = document.querySelector<HTMLElement>('.tbl a.link')
    if (!row) throw new Error('word project row link missing')
    row.click()
    await flush()

    // 文档尚未载入：如果实现仍渲染功能区，「AI 编辑」按钮必须禁用；无论是否渲染，都不能打开弹窗。
    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.wrd-ribbon-btn')]
      .find(node => node.textContent === zh('wrd.aiEdit'))
    if (editButton) expect(editButton.disabled).toBe(true)
    expect(document.getElementById('wrd-ai-edit-input')).toBeNull()

    // 文档返回后按钮恢复可用并能打开弹窗。
    const projectCall = pending.find(call => call.action === 'daily/word/project')
    if (!projectCall) throw new Error('word project request missing')
    projectCall.resolve(WORD_DOC)
    await flush()
    const aiTab = [...document.querySelectorAll<HTMLElement>('.wrd-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('word AI ribbon tab missing')
    aiTab.click()
    await flush()
    const enabledButton = [...document.querySelectorAll<HTMLButtonElement>('.wrd-ribbon-btn')]
      .find(node => node.textContent === zh('wrd.aiEdit'))
    expect(enabledButton).toBeTruthy()
    expect(enabledButton?.disabled).toBe(false)
  })
})

const EXCEL_BOOK = {
  id: 1,
  title: '工作簿',
  sheets: [{ id: 's1', name: 'Sheet1', rows: [], merges: [] }],
  activeSheet: 's1',
  revision: 0,
}

const PPT_DECK = {
  id: 1,
  title: '演示',
  styleId: 'moyun',
  slides: [{
    id: 's1',
    kind: 'cover',
    background: '',
    speakerNotes: '',
    elements: [{
      id: 't1',
      type: 'text',
      x: 100,
      y: 100,
      w: 220,
      h: 80,
      rotation: 0,
      z: 1,
      text: '封面标题',
      style: { fontFamily: 'inherit', fontSize: 24, bold: false, italic: false, underline: false, align: 'left', color: '#111111' },
    }],
  }],
  width: 960,
  height: 540,
}

async function bootOffice (
  script: 'excel-editor.ts' | 'ppt-editor.ts',
  prefix: 'daily/excel' | 'daily/ppt',
  fixture: Row,
  extras: Partial<Kit> = {},
): Promise<Harness> {
  const dir = panelDir()
  runScript(await readFile(join(dir, 'locales.ts'), 'utf8'))
  runScript(await readFile(join(dir, 'ui-icons.ts'), 'utf8'))
  runScript(await readFile(join(dir, script), 'utf8'))
  const globals = window as unknown as {
    AwbotdshInsightExcelEditor?: { install: (kit: Kit) => EditorHandle }
    AwbotdshInsightPptEditor?: { install: (kit: Kit) => EditorHandle }
  }
  const extension = script === 'excel-editor.ts' ? globals.AwbotdshInsightExcelEditor : globals.AwbotdshInsightPptEditor
  if (!extension) throw new Error(`panel script did not register: ${script}`)
  const harness = createKit(extras)
  if (script === 'ppt-editor.ts') harness.answer('daily/ppt/styles', [])
  harness.mount(extension.install(harness.kit))
  await flush()
  harness.answer(prefix + '/project/create', fixture)
  harness.answer(prefix + '/project', fixture)
  requireButton('新建').click()
  await flush()
  return harness
}

describe('excel editor AI edit', () => {
  it('opens the AI edit modal from the AI ribbon and hands the selected range + instruction to the host', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    await bootOffice('excel-editor.ts', 'daily/excel', EXCEL_BOOK, { askAiAgentEdit })

    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')]
      .find(node => node.textContent === zh('xls2.aiEdit'))
    expect(editButton).toBeTruthy()
    expect(editButton?.title).toBe(zh('xls2.aiEditHint'))
    editButton!.click()
    await flush()

    const input = document.getElementById('xls2-ai-edit-input') as HTMLInputElement | null
    expect(input).not.toBeNull()
    // 默认选区是 A1。
    expect(document.getElementById('modal-root')?.textContent).toContain('A1')

    input!.value = '给这一列求和'
    requireButton(zh('common.ok'), document.getElementById('modal-root')!).click()
    await flush()

    expect(askAiAgentEdit).toHaveBeenCalledOnce()
    expect(askAiAgentEdit).toHaveBeenCalledWith({
      kind: 'daily-excel',
      title: zh('daily.excelTitle'),
      what: 'excel',
      id: 1,
      instruction: '给这一列求和',
      selection: 'A1',
    })
  })

  it('falls back to the in-page AI assistant when no host is available', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => false)
    const harness = await bootOffice('excel-editor.ts', 'daily/excel', EXCEL_BOOK, { askAiAgentEdit })

    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')]
      .find(node => node.textContent === zh('xls2.aiEdit'))
    editButton!.click()
    await flush()
    const input = document.getElementById('xls2-ai-edit-input') as HTMLInputElement
    input.value = '整理表头'
    requireButton(zh('common.ok'), document.getElementById('modal-root')!).click()
    await flush()

    expect(askAiAgentEdit).toHaveBeenCalledOnce()
    expect(harness.toast).toHaveBeenCalledWith(zh('xls2.aiEditLocalFallback'))
    expect(document.querySelector('.xls2-ai')).not.toBeNull()
  })

  it('rejects an empty instruction with a toast', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    const harness = await bootOffice('excel-editor.ts', 'daily/excel', EXCEL_BOOK, { askAiAgentEdit })

    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')]
      .find(node => node.textContent === zh('xls2.aiEdit'))
    editButton!.click()
    await flush()
    requireButton(zh('common.ok'), document.getElementById('modal-root')!).click()
    await flush()

    expect(harness.toast).toHaveBeenCalledWith(zh('xls2.aiEditNeedInstruction'), 'error')
    expect(askAiAgentEdit).not.toHaveBeenCalled()
    expect(document.getElementById('xls2-ai-edit-input')).not.toBeNull()
  })

  it('labels the instruction input so assistive tech can name it', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    await bootOffice('excel-editor.ts', 'daily/excel', EXCEL_BOOK, { askAiAgentEdit })

    requireButtonBySelector('.xls2-ribbon-btn', zh('xls2.aiEdit')).click()
    await flush()

    const input = document.getElementById('xls2-ai-edit-input') as HTMLInputElement
    expect(input).not.toBeNull()
    expect(accessibleName(input)).toBe(zh('xls2.aiEditInstruction'))
  })

  it('submits the instruction when Enter is pressed in the input', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    await bootOffice('excel-editor.ts', 'daily/excel', EXCEL_BOOK, { askAiAgentEdit })

    requireButtonBySelector('.xls2-ribbon-btn', zh('xls2.aiEdit')).click()
    await flush()
    const input = document.getElementById('xls2-ai-edit-input') as HTMLInputElement
    input.value = '这列改成百分比'
    pressEnter(input)
    await flush()

    expect(askAiAgentEdit).toHaveBeenCalledOnce()
    expect(askAiAgentEdit).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'daily-excel', id: 1, instruction: '这列改成百分比', selection: 'A1',
    }))
    expect(document.getElementById('modal-root')?.childElementCount).toBe(0)
  })

  it('warns on Enter with an empty instruction and keeps the modal open', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    const harness = await bootOffice('excel-editor.ts', 'daily/excel', EXCEL_BOOK, { askAiAgentEdit })

    requireButtonBySelector('.xls2-ribbon-btn', zh('xls2.aiEdit')).click()
    await flush()
    const input = document.getElementById('xls2-ai-edit-input') as HTMLInputElement
    pressEnter(input)
    await flush()

    expect(harness.toast).toHaveBeenCalledWith(zh('xls2.aiEditNeedInstruction'), 'error')
    expect(askAiAgentEdit).not.toHaveBeenCalled()
    expect(document.getElementById('xls2-ai-edit-input')).not.toBeNull()
  })

  it('does not let the user AI-edit before the workbook is loaded', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    const dir = panelDir()
    runScript(await readFile(join(dir, 'locales.ts'), 'utf8'))
    runScript(await readFile(join(dir, 'ui-icons.ts'), 'utf8'))
    runScript(await readFile(join(dir, 'excel-editor.ts'), 'utf8'))
    const harness = createKit({ askAiAgentEdit })
    const pending: Array<{ action: string; resolve: (value: unknown) => void }> = []
    harness.kit.apiGet = vi.fn((action: string) => {
      if (action === 'daily/excel/projects') return Promise.resolve([{ id: 1, title: '工作簿', sheetCount: 1, updatedAt: '' }])
      return new Promise<unknown>((resolvePending) => { pending.push({ action, resolve: resolvePending }) })
    })
    const globals = window as unknown as { AwbotdshInsightExcelEditor?: { install: (kit: Kit) => EditorHandle } }
    const extension = globals.AwbotdshInsightExcelEditor
    if (!extension) throw new Error('panel script did not register: excel-editor.ts')
    const handle = extension.install(harness.kit)
    harness.mount(handle)
    await flush()

    const row = document.querySelector<HTMLElement>('.tbl a.link')
    if (!row) throw new Error('excel workbook row link missing')
    row.click()
    await flush()

    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')]
      .find(node => node.textContent === zh('xls2.aiEdit'))
    if (editButton) expect(editButton.disabled).toBe(true)
    expect(document.getElementById('xls2-ai-edit-input')).toBeNull()

    const projectCall = pending.find(call => call.action === 'daily/excel/project')
    if (!projectCall) throw new Error('excel project request missing')
    projectCall.resolve(EXCEL_BOOK)
    await flush()
    const enabledButton = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')]
      .find(node => node.textContent === zh('xls2.aiEdit'))
    expect(enabledButton).toBeTruthy()
    expect(enabledButton?.disabled).toBe(false)
  })
})

describe('ppt editor AI edit', () => {
  it('opens the AI edit modal from the AI ribbon and hands the selected element text + instruction to the host', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    await bootOffice('ppt-editor.ts', 'daily/ppt', PPT_DECK, { askAiAgentEdit })

    // 先选中画布上的文本元素，选中元素里的文字才是交给 AI 的选区。
    document.querySelector<HTMLElement>('.pp2-element-text')?.click()
    await flush()

    const aiTab = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('ppt AI tab missing')
    aiTab.click()
    await flush()

    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-btn')]
      .find(node => node.textContent === zh('pp2.aiEdit'))
    expect(editButton).toBeTruthy()
    expect(editButton?.title).toBe(zh('pp2.aiEditHint'))
    editButton!.click()
    await flush()

    const input = document.getElementById('ppt2-ai-edit-input') as HTMLInputElement | null
    expect(input).not.toBeNull()
    expect(document.getElementById('modal-root')?.textContent).toContain('封面标题')

    input!.value = '更有科技感'
    requireButton(zh('common.ok'), document.getElementById('modal-root')!).click()
    await flush()

    expect(askAiAgentEdit).toHaveBeenCalledOnce()
    expect(askAiAgentEdit).toHaveBeenCalledWith({
      kind: 'daily-ppt',
      title: zh('daily.pptTitle'),
      what: 'ppt',
      id: 1,
      instruction: '更有科技感',
      selection: '封面标题',
    })
  })

  it('falls back to the in-page AI assistant when no host is available', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => false)
    const harness = await bootOffice('ppt-editor.ts', 'daily/ppt', PPT_DECK, { askAiAgentEdit })

    const aiTab = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('ppt AI tab missing')
    aiTab.click()
    await flush()
    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-btn')]
      .find(node => node.textContent === zh('pp2.aiEdit'))
    editButton!.click()
    await flush()
    const input = document.getElementById('ppt2-ai-edit-input') as HTMLInputElement
    input.value = '精简文字'
    requireButton(zh('common.ok'), document.getElementById('modal-root')!).click()
    await flush()

    expect(askAiAgentEdit).toHaveBeenCalledOnce()
    expect(harness.toast).toHaveBeenCalledWith(zh('pp2.aiEditLocalFallback'))
    expect(document.querySelector('.pp2-ai')).not.toBeNull()
  })

  it('rejects an empty instruction with a toast', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    const harness = await bootOffice('ppt-editor.ts', 'daily/ppt', PPT_DECK, { askAiAgentEdit })

    const aiTab = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('ppt AI tab missing')
    aiTab.click()
    await flush()
    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-btn')]
      .find(node => node.textContent === zh('pp2.aiEdit'))
    editButton!.click()
    await flush()
    requireButton(zh('common.ok'), document.getElementById('modal-root')!).click()
    await flush()

    expect(harness.toast).toHaveBeenCalledWith(zh('pp2.aiEditNeedInstruction'), 'error')
    expect(askAiAgentEdit).not.toHaveBeenCalled()
    expect(document.getElementById('ppt2-ai-edit-input')).not.toBeNull()
  })

  it('labels the instruction input so assistive tech can name it', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    await bootOffice('ppt-editor.ts', 'daily/ppt', PPT_DECK, { askAiAgentEdit })

    const aiTab = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('ppt AI tab missing')
    aiTab.click()
    await flush()
    requireButtonBySelector('.pp2-ribbon-btn', zh('pp2.aiEdit')).click()
    await flush()

    const input = document.getElementById('ppt2-ai-edit-input') as HTMLInputElement
    expect(input).not.toBeNull()
    expect(accessibleName(input)).toBe(zh('pp2.aiEditInstruction'))
  })

  it('submits the instruction when Enter is pressed in the input', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    await bootOffice('ppt-editor.ts', 'daily/ppt', PPT_DECK, { askAiAgentEdit })

    const aiTab = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('ppt AI tab missing')
    aiTab.click()
    await flush()
    requireButtonBySelector('.pp2-ribbon-btn', zh('pp2.aiEdit')).click()
    await flush()
    const input = document.getElementById('ppt2-ai-edit-input') as HTMLInputElement
    input.value = '简化封面文案'
    pressEnter(input)
    await flush()

    expect(askAiAgentEdit).toHaveBeenCalledOnce()
    expect(askAiAgentEdit).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'daily-ppt', id: 1, instruction: '简化封面文案',
    }))
    expect(document.getElementById('modal-root')?.childElementCount).toBe(0)
  })

  it('warns on Enter with an empty instruction and keeps the modal open', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    const harness = await bootOffice('ppt-editor.ts', 'daily/ppt', PPT_DECK, { askAiAgentEdit })

    const aiTab = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('ppt AI tab missing')
    aiTab.click()
    await flush()
    requireButtonBySelector('.pp2-ribbon-btn', zh('pp2.aiEdit')).click()
    await flush()
    const input = document.getElementById('ppt2-ai-edit-input') as HTMLInputElement
    pressEnter(input)
    await flush()

    expect(harness.toast).toHaveBeenCalledWith(zh('pp2.aiEditNeedInstruction'), 'error')
    expect(askAiAgentEdit).not.toHaveBeenCalled()
    expect(document.getElementById('ppt2-ai-edit-input')).not.toBeNull()
  })

  it('does not let the user AI-edit before the presentation is loaded', async () => {
    const askAiAgentEdit = vi.fn((_input: AiEditInput) => true)
    const dir = panelDir()
    runScript(await readFile(join(dir, 'locales.ts'), 'utf8'))
    runScript(await readFile(join(dir, 'ui-icons.ts'), 'utf8'))
    runScript(await readFile(join(dir, 'ppt-editor.ts'), 'utf8'))
    const harness = createKit({ askAiAgentEdit })
    const pending: Array<{ action: string; resolve: (value: unknown) => void }> = []
    harness.kit.apiGet = vi.fn((action: string) => {
      if (action === 'daily/ppt/projects') return Promise.resolve([{ id: 1, title: '演示', styleName: '', slideCount: 1, updatedAt: '' }])
      if (action === 'daily/ppt/styles') return Promise.resolve([])
      return new Promise<unknown>((resolvePending) => { pending.push({ action, resolve: resolvePending }) })
    })
    const globals = window as unknown as { AwbotdshInsightPptEditor?: { install: (kit: Kit) => EditorHandle } }
    const extension = globals.AwbotdshInsightPptEditor
    if (!extension) throw new Error('panel script did not register: ppt-editor.ts')
    const handle = extension.install(harness.kit)
    harness.mount(handle)
    await flush()

    const row = document.querySelector<HTMLElement>('.tbl a.link')
    if (!row) throw new Error('ppt deck row link missing')
    row.click()
    await flush()

    const editButton = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-btn')]
      .find(node => node.textContent === zh('pp2.aiEdit'))
    if (editButton) expect(editButton.disabled).toBe(true)
    expect(document.getElementById('ppt2-ai-edit-input')).toBeNull()

    const projectCall = pending.find(call => call.action === 'daily/ppt/project')
    if (!projectCall) throw new Error('ppt project request missing')
    projectCall.resolve(PPT_DECK)
    await flush()
    const aiTab = [...document.querySelectorAll<HTMLElement>('.pp2-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('ppt AI ribbon tab missing')
    aiTab.click()
    await flush()
    const enabledButton = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-btn')]
      .find(node => node.textContent === zh('pp2.aiEdit'))
    expect(enabledButton).toBeTruthy()
    expect(enabledButton?.disabled).toBe(false)
  })
})
