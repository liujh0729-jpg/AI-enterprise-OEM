// @vitest-environment jsdom
// Office 三件套里 Excel / PPT 编辑器的浏览器级冒烟：沿用 panel.host.spec.ts 的夹具——
// 面板源码（无模块语句的 IIFE）转译成浏览器脚本后 eval，再用自造的 kit 调 install()。
// 不连真实后端、不打开浏览器，页签与网格是否真的画出来才是本套用例的观察对象。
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

type OfficeRow = Record<string, unknown>

/** 编辑器 install() 交给面板外壳的入口。 */
interface OfficeEditorHandle {
  page: () => unknown
  back: () => boolean
  openFile: (request: { path: string; sessionId: string }) => void
}

interface OfficeTableColumn {
  title: string
  key?: string
  render?: (row: OfficeRow) => unknown
  class?: string
}

/** 面板 kit 的最小可用实现：真实 DOM 节点、本地化文案、可编排的请求与重绘。 */
interface OfficeKit {
  h: (tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]) => HTMLElement
  t: (key: string, vars?: Record<string, unknown>) => string
  api: (action: string, body?: unknown) => Promise<unknown>
  apiGet: (action: string, params?: Record<string, unknown>) => Promise<unknown>
  table: (columns: OfficeTableColumn[], rows: OfficeRow[], emptyText?: string) => HTMLElement
  toast: (message: string, kind?: string) => void
  reportError: (error: unknown) => void
  formatTime: (value: unknown) => string
  render: () => void
  showModal: () => { close: () => void }
  askAiAgent?: (input: { kind: string; title?: string; prompt: string; what?: string; id?: number }) => boolean
}

/** 承载自由属性（value / checked / selected / disabled）的表单节点。 */
type OfficeFormNode = HTMLElement & { value?: string; checked?: boolean; selected?: boolean; disabled?: boolean }

/** 面板把文案、数字与属性值混着传给 h；对象按 JSON 落地，避免掉进 [object Object]。 */
function officeTextValue (value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return JSON.stringify(value) ?? ''
}

function setOfficeAttr (node: HTMLElement, key: string, value: unknown): void {
  // 与 app.ts 的 h 一致：undefined / null / false 一律不落到节点上。
  if (value === undefined || value === null || value === false) return
  const field = node as OfficeFormNode
  if (key === 'class') node.className = officeTextValue(value)
  else if (key === 'text') node.textContent = officeTextValue(value)
  else if (key === 'value') field.value = officeTextValue(value)
  else if (key === 'checked') field.checked = Boolean(value)
  else if (key === 'selected') field.selected = Boolean(value)
  else if (key === 'disabled') field.disabled = Boolean(value)
  else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value as EventListener)
  else node.setAttribute(key, officeTextValue(value))
}

function appendOfficeChild (node: HTMLElement, child: unknown): void {
  if (child === null || child === undefined || child === false) return
  if (Array.isArray(child)) {
    for (const item of child) appendOfficeChild(node, item)
    return
  }
  if (child instanceof Node) {
    node.appendChild(child)
    return
  }
  node.appendChild(document.createTextNode(officeTextValue(child)))
}

function officeElement (tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]): HTMLElement {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs || {})) setOfficeAttr(node, key, value)
  for (const child of children) appendOfficeChild(node, child)
  return node
}

function officeTable (columns: OfficeTableColumn[], rows: OfficeRow[], emptyText?: string): HTMLElement {
  if (rows.length === 0) return officeElement('div', { class: 'table-wrap' }, officeElement('div', { class: 'empty' }, emptyText || ''))
  return officeElement('div', { class: 'table-wrap' },
    officeElement('table', { class: 'tbl' },
      officeElement('thead', null, officeElement('tr', null, columns.map(column => officeElement('th', null, column.title)))),
      officeElement('tbody', null, rows.map(row => officeElement('tr', null, columns.map(column => officeElement(
        'td',
        null,
        column.render ? column.render(row) : row[column.key || ''],
      )))))))
}

/** eval 后的 zh 字典由 locales.ts 挂到 window 上；取不到时回落到 key。 */
function officeDictionary (): Record<string, string> {
  return (window as unknown as { InsightLocales?: { zh?: Record<string, string> } }).InsightLocales?.zh || {}
}

function officeText (key: string, vars?: Record<string, unknown>): string {
  let value = officeDictionary()[key] ?? key
  for (const [name, replacement] of Object.entries(vars || {})) value = value.split('{' + name + '}').join(String(replacement))
  return value
}

interface OfficeHarness {
  kit: OfficeKit
  api: (action: string, body?: unknown) => Promise<unknown>
  apiGet: (action: string, params?: Record<string, unknown>) => Promise<unknown>
  toast: (message: string, kind?: string) => void
  /** 为某个动作排一次应答；用完后回落到 {} / []，让重复取数不至于挂住。 */
  answer: (action: string, value: unknown) => void
  /** 挂上编辑器并画出当前页。 */
  mount: (handle: OfficeEditorHandle) => void
}

function createOfficeKit (extras: Partial<OfficeKit> = {}): OfficeHarness {
  const queued = new Map<string, unknown[]>()
  const dequeue = (action: string, fallback: unknown): Promise<unknown> => {
    const pending = queued.get(action)
    if (pending && pending.length > 0) return Promise.resolve(pending.shift())
    return Promise.resolve(fallback)
  }
  const api = vi.fn((action: string) => dequeue(action, {}))
  const apiGet = vi.fn((action: string) => dequeue(action, []))
  const toast = vi.fn((_message: string, _kind?: string) => undefined)
  let handle: OfficeEditorHandle | null = null
  const render = (): void => {
    const host = document.getElementById('app')
    if (!host) throw new Error('panel host missing')
    host.replaceChildren()
    const page = handle ? handle.page() : null
    if (page instanceof Node) host.appendChild(page)
  }
  const kit: OfficeKit = {
    h: officeElement,
    t: officeText,
    api,
    apiGet,
    table: officeTable,
    toast,
    reportError: vi.fn((_error: unknown) => undefined),
    formatTime: (value: unknown) => officeTextValue(value ?? ''),
    render,
    showModal: () => ({ close: () => undefined }),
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
    mount: (next: OfficeEditorHandle) => {
      handle = next
      render()
    },
  }
}

const panelDir = (): string => {
  const dir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'excel-editor.ts')))
  if (!dir) throw new Error('panel directory not found for the office editor suite')
  return dir
}

type OfficeScript = 'excel-editor.ts' | 'ppt-editor.ts'

const buttonByText = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text)

const requireButton = (text: string): HTMLButtonElement => {
  const button = buttonByText(text)
  if (!button) throw new Error(`panel button missing: ${text}`)
  return button
}

/** 载入 locales + 一个编辑器脚本，装上 kit 画出列表页，并备好「新建」的应答。 */
async function bootOfficeList (
  script: OfficeScript,
  prefix: 'daily/excel' | 'daily/ppt',
  fixture: OfficeRow,
  extras: Partial<OfficeKit> = {},
): Promise<{ harness: OfficeHarness; create: HTMLButtonElement }> {
  const dir = panelDir()
  runScript(await readFile(join(dir, 'locales.ts'), 'utf8'))
  runScript(await readFile(join(dir, script), 'utf8'))
  const globals = window as unknown as {
    AwbotdshInsightExcelEditor?: { install: (kit: OfficeKit) => OfficeEditorHandle }
    AwbotdshInsightPptEditor?: { install: (kit: OfficeKit) => OfficeEditorHandle }
  }
  const extension = script === 'excel-editor.ts' ? globals.AwbotdshInsightExcelEditor : globals.AwbotdshInsightPptEditor
  if (!extension) throw new Error(`panel script did not register: ${script}`)
  const harness = createOfficeKit(extras)
  harness.mount(extension.install(harness.kit))
  await flush()
  // 新建后编辑器按 id 再拉一次文档：create 与 GET 都回同一份。
  harness.answer(prefix + '/project/create', fixture)
  harness.answer(prefix + '/project', fixture)
  return { harness, create: requireButton('新建') }
}

/** 一张空工作簿：单张 Sheet1，没有行列与合并区。 */
const workbookFixture = (): OfficeRow => ({
  id: 1,
  title: '工作簿',
  sheets: [{ id: 's1', name: 'Sheet1', rows: [], merges: [] }],
  activeSheet: 's1',
  revision: 0,
})

/** 一份空白演示：单张封面页，960x540 逻辑画布。 */
const deckFixture = (): OfficeRow => ({
  id: 1,
  title: '演示',
  styleId: 'moyun',
  slides: [{ id: 's1', kind: 'cover', background: '', speakerNotes: '', elements: [] }],
  width: 960,
  height: 540,
})

/** 单页带一个文本元素，用于验证画布内联编辑。 */
const deckWithTextFixture = (text: string): OfficeRow => ({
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
      text,
      style: { fontFamily: 'inherit', fontSize: 24, bold: false, italic: false, underline: false, align: 'left', color: '#111111' },
    }],
  }],
  width: 960,
  height: 540,
})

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

describe('excel editor panel', () => {
  it('draws the workbook grid after creating a blank workbook from the list page', async () => {
    const { harness, create } = await bootOfficeList('excel-editor.ts', 'daily/excel', workbookFixture())
    expect(create.textContent).toContain('新建')
    const openLabel = [...document.querySelectorAll<HTMLElement>('label')].find(node => node.textContent === '打开')
    expect(openLabel?.querySelector('input[type="file"]')?.getAttribute('accept')).toContain('.xlsx')
    expect(document.querySelector('.xls2-grid')).toBeNull()

    create.click()
    await flush()

    expect(harness.api).toHaveBeenCalledWith('daily/excel/project/create', { title: '' })
    expect(document.querySelector('table.xls2-grid')).not.toBeNull()
    expect([...document.querySelectorAll<HTMLElement>('.xls2-tab')].map(node => node.textContent)).toEqual(['Sheet1'])
    // 空表的网格仍有 A1 与行号列头，说明渲染走的是真实行列而不是空壳。
    expect(document.querySelector('.xls2-cell[data-ref="A1"]')).not.toBeNull()
  })

  it('keeps the grid rendered when the name box is used to jump to a reference', async () => {
    const { create } = await bootOfficeList('excel-editor.ts', 'daily/excel', workbookFixture())
    create.click()
    await flush()

    const nameBox = document.querySelector<HTMLInputElement>('.xls2-name-box')
    if (!nameBox) throw new Error('name box missing')
    nameBox.value = 'B2'
    nameBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()

    expect(document.querySelector('.xls2-grid')).not.toBeNull()
    // 名称框按新选区重绘成 B2：D.cell 已更新且整条重绘路径没有中断。
    expect(document.querySelector<HTMLInputElement>('.xls2-name-box')?.value).toBe('B2')
    // 选区变了但网格仍是最初的空表：没有凭空冒出 B2 这一格。
    expect(document.querySelector('.xls2-cell[data-ref="B2"]')).toBeNull()
  })

  it('rejects an unparsable name box reference with a localized toast', async () => {
    const { harness, create } = await bootOfficeList('excel-editor.ts', 'daily/excel', workbookFixture())
    create.click()
    await flush()

    const nameBox = document.querySelector<HTMLInputElement>('.xls2-name-box')
    if (!nameBox) throw new Error('name box missing')
    nameBox.value = 'ZZZ'
    nameBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()

    expect(harness.toast).toHaveBeenCalledWith('无效的单元格引用', 'error')
  })

  it('enters a cell editor on typing after selecting a cell and saves on Enter', async () => {
    const sheet = {
      id: 's1',
      name: 'Sheet1',
      rows: Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => ({ value: null }))),
      merges: [],
    }
    const fixture = { ...workbookFixture(), sheets: [sheet] }
    const { harness, create } = await bootOfficeList('excel-editor.ts', 'daily/excel', fixture)
    create.click()
    await flush()

    const cell = document.querySelector<HTMLElement>('.xls2-cell[data-ref="B2"]')
    if (!cell) throw new Error('B2 cell missing')
    cell.click()
    await flush()
    const grid = document.querySelector<HTMLElement>('#xls2-grid')
    if (!grid) throw new Error('grid missing')
    expect(document.activeElement).toBe(grid)
    grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }))
    await flush()

    const input = document.querySelector<HTMLInputElement>('.xls2-cell-input')
    if (!input) throw new Error('cell input missing after typing')
    expect(input.value).toBe('a')
    input.value = 'hello'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    harness.answer('daily/excel/project/cell', fixture)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flush()
    expect(harness.api).toHaveBeenCalledWith('daily/excel/project/cell', expect.objectContaining({
      id: 1,
      cell: 'B2',
      value: 'hello',
    }))
  })

  it('enters edit on the second click of a selected cell and copies through the fill handle drag', async () => {
    const sheet = {
      id: 's1',
      name: 'Sheet1',
      rows: Array.from({ length: 5 }, () => Array.from({ length: 5 }, () => ({ value: null }))),
      merges: [],
    }
    const fixture = { ...workbookFixture(), sheets: [sheet] }
    const { harness, create } = await bootOfficeList('excel-editor.ts', 'daily/excel', fixture)
    create.click()
    await flush()

    // 第一次点击选中；第二次点击同一格立即进入编辑态。
    document.querySelector<HTMLElement>('.xls2-cell[data-ref="B2"]')?.click()
    await flush()
    expect(document.querySelector('.xls2-cell-input')).toBeNull()
    document.querySelector<HTMLElement>('.xls2-cell[data-ref="B2"]')?.click()
    await flush()
    const input = document.querySelector<HTMLInputElement>('.xls2-cell-input')
    if (!input) throw new Error('second click did not open the cell editor')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()

    // 拖拽选中格右下角填充柄到 B4：发起复制填充请求。
    document.querySelector<HTMLElement>('.xls2-cell[data-ref="B2"]')?.click()
    await flush()
    const handle = document.querySelector<HTMLElement>('.xls2-fill-handle')
    if (!handle) throw new Error('fill handle missing on the selected cell')
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    document.querySelector<HTMLElement>('.xls2-cell[data-ref="B4"]')?.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }))
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await flush()

    expect(harness.api).toHaveBeenCalledWith('daily/excel/project/copy', expect.objectContaining({
      id: 1,
      sheet: 'Sheet1',
      source: 'B2',
      target: 'B2:B4',
    }))
  })

  it('downloads xlsx and csv through fetch + blob anchor instead of window.open', async () => {
    const { create } = await bootOfficeList('excel-editor.ts', 'daily/excel', workbookFixture())
    create.click()
    await flush()

    const clicked: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this.download)
    })
    const createObjectURL = vi.fn(() => 'blob:mock')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true })
    const response = {
      ok: true,
      status: 200,
      headers: { get: () => `attachment; filename*=UTF-8''${encodeURIComponent('工作簿.xlsx')}` },
      blob: async () => new Blob(['xlsx-bytes']),
    }
    const fetchMock = vi.fn(async () => response)
    vi.stubGlobal('fetch', fetchMock)

    try {
      const xlsx = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')].find(node => node.title === '导出 XLSX')
      if (!xlsx) throw new Error('xlsx export button missing')
      xlsx.click()
      await flush()
      expect(fetchMock).toHaveBeenCalledWith('/api/intelligent-work/daily/download?what=excel&id=1&format=xlsx')
      expect(createObjectURL).toHaveBeenCalledTimes(1)
      expect(clicked).toEqual(['工作簿.xlsx'])

      const csv = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')].find(node => node.title === '导出 CSV')
      if (!csv) throw new Error('csv export button missing')
      csv.click()
      await flush()
      expect(fetchMock).toHaveBeenLastCalledWith('/api/intelligent-work/daily/download?what=excel&id=1&format=csv&sheet=Sheet1')
      expect(clicked).toEqual(['工作簿.xlsx', '工作簿.xlsx'])
    } finally {
      Reflect.deleteProperty(URL, 'createObjectURL')
      Reflect.deleteProperty(URL, 'revokeObjectURL')
    }
  })
})

describe('ppt editor panel', () => {
  it('draws the slide strip and a 16:9 canvas after creating a blank deck', async () => {
    const { harness, create } = await bootOfficeList('ppt-editor.ts', 'daily/ppt', deckFixture())
    expect(create.textContent).toContain('新建')
    const openLabel = [...document.querySelectorAll<HTMLElement>('label')].find(node => node.textContent === '打开')
    expect(openLabel?.querySelector('input[type="file"]')?.getAttribute('accept')).toContain('.pptx')
    expect(document.querySelector('.pp2-strip')).toBeNull()

    create.click()
    await flush()

    expect(harness.api).toHaveBeenCalledWith('daily/ppt/project/create', {})
    expect(document.querySelectorAll('.pp2-strip-thumb').length).toBe(1)
    const canvas = document.querySelector<HTMLElement>('.pp2-canvas')
    if (!canvas) throw new Error('deck canvas missing')
    // 画布按 960 宽的逻辑尺寸封顶；16:9 由面板样式表给出（jsdom 不装载样式）。
    expect(canvas.getAttribute('style')).toContain('max-width:960px')
    const css = await readFile(join(panelDir(), 'panel.css'), 'utf8')
    expect(css).toMatch(/\.pp2-canvas\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/)
  })

  it('draws the outline list when the outline tab is clicked', async () => {
    const { create } = await bootOfficeList('ppt-editor.ts', 'daily/ppt', deckFixture())
    create.click()
    await flush()
    expect(document.querySelector('.pp2-outline-list')).toBeNull()

    const outlineTab = [...document.querySelectorAll<HTMLButtonElement>('.pp2-strip-tab')]
      .find(node => node.textContent === '大纲')
    if (!outlineTab) throw new Error('outline tab missing')
    outlineTab.click()
    await flush()

    const items = [...document.querySelectorAll<HTMLElement>('.pp2-outline-item')]
    expect(items.map(node => node.textContent)).toEqual(['1. （空白页）'])
    expect(document.querySelector('.pp2-outline-list')).not.toBeNull()
  })

  it('enters inline text editing on a click of a selected text element and commits on Ctrl+Enter', async () => {
    const { harness, create } = await bootOfficeList('ppt-editor.ts', 'daily/ppt', deckWithTextFixture('31'))
    create.click()
    await flush()

    const textElement = (): HTMLElement => {
      const node = document.querySelector<HTMLElement>('.pp2-element-text')
      if (!node) throw new Error('text element missing')
      return node
    }

    // 第一次点击只选中；节点会重绘，所以重新查询后再点一次才进入编辑。
    textElement().click()
    await flush()
    expect(document.querySelector('.pp2-element-selected')).not.toBeNull()
    expect(document.querySelector('.pp2-element-edit')).toBeNull()

    textElement().click()
    await flush()
    const editor = document.querySelector<HTMLTextAreaElement>('.pp2-element-edit')
    if (!editor) throw new Error('inline text editor missing')
    expect(editor.value).toBe('31')
    expect(document.activeElement).toBe(editor)

    // 点击编辑框自身不应冒泡到画布而清掉选区 / 退出编辑。
    editor.click()
    await flush()
    expect(document.querySelector('.pp2-element-edit')).toBe(editor)

    editor.value = '32'
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    harness.answer('daily/ppt/slide/update', deckWithTextFixture('32'))
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))
    await flush()

    expect(harness.api).toHaveBeenCalledWith('daily/ppt/slide/update', expect.objectContaining({
      id: 1,
      slideId: 's1',
      updateElements: [{ id: 't1', text: '32' }],
    }))
    expect(document.querySelector('.pp2-element-edit')).toBeNull()
    expect(document.querySelector('.pp2-element-text')?.textContent).toBe('32')
  })

  it('reverts inline text editing on Escape without saving', async () => {
    const { harness, create } = await bootOfficeList('ppt-editor.ts', 'daily/ppt', deckWithTextFixture('31'))
    create.click()
    await flush()

    document.querySelector<HTMLElement>('.pp2-element-text')?.click()
    await flush()
    document.querySelector<HTMLElement>('.pp2-element-text')?.click()
    await flush()

    const editor = document.querySelector<HTMLTextAreaElement>('.pp2-element-edit')
    if (!editor) throw new Error('inline text editor missing')
    editor.value = '99'
    editor.dispatchEvent(new Event('input', { bubbles: true }))
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flush()

    expect(harness.api).not.toHaveBeenCalledWith('daily/ppt/slide/update', expect.anything())
    expect(document.querySelector('.pp2-element-edit')).toBeNull()
    expect(document.querySelector('.pp2-element-text')?.textContent).toBe('31')
  })
})

describe('office UI enhancements', () => {
  it('shows Excel check issues, AI change details and format dialog entry points', async () => {
    const { harness, create } = await bootOfficeList('excel-editor.ts', 'daily/excel', workbookFixture())
    create.click()
    await flush()
    expect([...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')].some(node => node.textContent === '单元格格式')).toBe(true)
    expect([...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')].some(node => node.textContent === '查找替换')).toBe(true)
    harness.answer('daily/excel/project/check', {
      issues: [{ id: 'E1', code: 'EXCEL_FORMULA_ERROR', level: 'error', path: '工作表「Sheet1」A1', message: '公式错误示例', sheet: 'Sheet1', cell: 'A1' }],
      counts: { error: 1, warning: 0, info: 0 },
    })
    const check = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')].find(node => node.textContent === '检查工作簿')
    if (!check) throw new Error('excel check button missing')
    check.click()
    await flush()
    expect(harness.api).toHaveBeenCalledWith('daily/excel/project/check', { id: 1 })
    expect(document.querySelector('.office-check-box')?.textContent).toContain('公式错误示例')
  })

  it('shows PPT layout issues and auto-fix controls in the AI panel', async () => {
    const { harness, create } = await bootOfficeList('ppt-editor.ts', 'daily/ppt', deckWithTextFixture('31'))
    create.click()
    await flush()
    harness.answer('daily/ppt/check', {
      issues: [{ id: 'W1', code: 'PPT_FONT_TOO_SMALL', level: 'warning', path: '第 1 页 · 文本', message: '字号偏小示例', slideId: 's1', elementId: 't1' }],
      counts: { error: 0, warning: 1, info: 0 },
    })
    const check = [...document.querySelectorAll<HTMLButtonElement>('.pp2-element-toolbar .btn')].find(node => node.textContent?.includes('检查版式'))
    if (!check) throw new Error('ppt check button missing')
    check.click()
    await flush()
    expect(harness.api).toHaveBeenCalledWith('daily/ppt/check', { id: 1 })
    expect(document.querySelector('.office-check-box')?.textContent).toContain('字号偏小示例')
  })
})

describe('AI buttons hand the document to the host agent', () => {
  it('labels the Excel AI button with "AI" and asks the host agent with the workbook id', async () => {
    type AskInput = { kind: string; title?: string; prompt: string; what?: string; id?: number }
    const askAiAgent = vi.fn((_input: AskInput) => true)
    const { create } = await bootOfficeList('excel-editor.ts', 'daily/excel', workbookFixture(), { askAiAgent })
    create.click()
    await flush()
    const aiTab = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('excel AI tab missing')
    aiTab.click()
    await flush()
    const aiButton = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')].find(node => node.textContent === 'AI')
    if (!aiButton) throw new Error('excel AI ribbon button missing')
    aiButton.click()
    await flush()
    expect(askAiAgent).toHaveBeenCalledOnce()
    const input = askAiAgent.mock.calls[0]?.[0]
    expect(input).toMatchObject({ kind: 'daily-excel', what: 'excel', id: 1 })
    expect(input?.prompt).toContain('工作簿')
  })

  it('labels the PPT AI button with "AI" and asks the host agent with the deck id', async () => {
    type AskInput = { kind: string; title?: string; prompt: string; what?: string; id?: number }
    const askAiAgent = vi.fn((_input: AskInput) => true)
    const { create } = await bootOfficeList('ppt-editor.ts', 'daily/ppt', deckFixture(), { askAiAgent })
    create.click()
    await flush()
    const aiTab = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('ppt AI tab missing')
    aiTab.click()
    await flush()
    const aiButton = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-btn')].find(node => node.textContent === 'AI')
    if (!aiButton) throw new Error('ppt AI ribbon button missing')
    aiButton.click()
    await flush()
    expect(askAiAgent).toHaveBeenCalledOnce()
    const input = askAiAgent.mock.calls[0]?.[0]
    expect(input).toMatchObject({ kind: 'daily-ppt', what: 'ppt', id: 1 })
    expect(input?.prompt).toContain('演示')
  })

  it('falls back to the in-page AI panel when no host is available', async () => {
    const askAiAgent = vi.fn(() => false)
    const { create } = await bootOfficeList('excel-editor.ts', 'daily/excel', workbookFixture(), { askAiAgent })
    create.click()
    await flush()
    const aiTab = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-tab')].find(node => node.textContent === 'AI')
    if (!aiTab) throw new Error('excel AI tab missing')
    aiTab.click()
    await flush()
    const aiButton = [...document.querySelectorAll<HTMLButtonElement>('.xls2-ribbon-btn')].find(node => node.textContent === 'AI')
    if (!aiButton) throw new Error('excel AI ribbon button missing')
    aiButton.click()
    await flush()
    expect(askAiAgent).toHaveBeenCalledOnce()
    expect(document.querySelector('.xls2-ai')).not.toBeNull()
  })
})

describe('PPT style import from a slide deck', () => {
  it('shows an import-style entry next to the style picker and posts the pptx to the host', async () => {
    const { harness, create } = await bootOfficeList('ppt-editor.ts', 'daily/ppt', deckFixture())
    create.click()
    await flush()

    const importLabel = [...document.querySelectorAll<HTMLElement>('label')].find(node => node.textContent === '导入风格')
    if (!importLabel) throw new Error('style import entry missing')
    const input = importLabel.querySelector<HTMLInputElement>('input[type="file"]')
    if (!input) throw new Error('style import file input missing')
    expect(input.getAttribute('accept')).toBe('.pptx,.ppt')

    harness.answer('daily/ppt/style/import', {
      style: { id: 'custom-demo', name: '模板', colors: {}, fonts: {} },
    })
    harness.answer('daily/ppt/styles', [
      { id: 'custom-demo', name: '模板', colors: { background: '#FFFFFF', text: '#111111', accent: '#AA0000', primary: '#112233', secondary: '#445566' }, fonts: { heading: 'Georgia', body: 'Microsoft YaHei' } },
      { id: 'swiss-minimal', name: '瑞士极简', colors: { background: '#FFFFFF', text: '#111111', accent: '#E0322B', primary: '#111111', secondary: '#555555' }, fonts: { heading: 'Arial', body: 'Arial' } },
    ])
    harness.answer('daily/ppt/project/update', {
      ...deckFixture(), styleId: 'custom-demo',
    })
    const file = new File(['fake-pptx-bytes'], '模板.pptx', { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    input.dispatchEvent(new Event('change'))
    for (let index = 0; index < 5; index += 1) await flush()

    const apiMock = vi.mocked(harness.api)
    const importCall = apiMock.mock.calls.find(call => call[0] === 'daily/ppt/style/import')?.[1] as Record<string, unknown> | undefined
    expect(importCall).toMatchObject({ name: '模板', filename: '模板.pptx' })
    expect(typeof importCall?.base64).toBe('string')
    expect(typeof importCall?.base64 === 'string' ? importCall.base64.length : 0).toBeGreaterThan(0)
    expect(harness.api).toHaveBeenCalledWith('daily/ppt/project/update', { id: 1, styleId: 'custom-demo' })
    const select = document.querySelector<HTMLSelectElement>('.pp2-style-select')
    expect([...select?.options ?? []].map(option => option.value)).toEqual(['custom-demo', 'swiss-minimal'])
    expect(select?.value).toBe('custom-demo')
  })
})
