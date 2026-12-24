// @vitest-environment jsdom
// PPT 编辑器母版编辑与自定义风格管理的浏览器级用例：沿用 panel-office-editors 的面板夹具，
// 但把 showModal 做成真实渲染（把弹窗内容与操作按钮挂进 #modal-root），才能点到弹窗里的控件。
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

interface ModalAction {
  label: string
  kind?: string
  disabled?: boolean
  onClick?: (close: () => void) => void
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
  showModal: (title: unknown, body: unknown, actions?: ModalAction[] | null) => { close: () => void }
  confirmDialog?: (message: unknown, options?: unknown) => Promise<boolean>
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

/**
 * 与 panel-office-editors 的夹具一致，区别是 showModal 会真正把弹窗内容与操作按钮放进 #modal-root。
 * 按钮标签与 app.ts 的 showModal 相同，点下去会调用 action.onClick(close)。
 */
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
  const showModal = (title: unknown, body: unknown, actions?: ModalAction[] | null): { close: () => void } => {
    const root = document.getElementById('modal-root')
    if (!root) throw new Error('modal root missing')
    root.replaceChildren()
    const modal = document.createElement('div')
    modal.className = 'modal'
    modal.setAttribute('role', 'dialog')
    modal.appendChild(officeElement('h3', null, title))
    if (body instanceof Node) modal.appendChild(body)
    else if (body !== null && body !== undefined) appendOfficeChild(modal, body)
    const close = (): void => { root.replaceChildren() }
    const actionBox = document.createElement('div')
    actionBox.className = 'modal-actions'
    for (const action of actions ?? []) {
      const button = document.createElement('button')
      button.className = 'btn ' + (action.kind || '')
      button.disabled = Boolean(action.disabled)
      button.textContent = action.label
      button.addEventListener('click', () => {
        if (action.onClick) action.onClick(close)
        else close()
      })
      actionBox.appendChild(button)
    }
    modal.appendChild(actionBox)
    root.appendChild(modal)
    return { close }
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
    mount: (next: OfficeEditorHandle) => {
      handle = next
      render()
    },
  }
}

const panelDir = (): string => {
  const dir = [resolve(process.cwd(), 'panel'), resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel')]
    .find(candidate => existsSync(join(candidate, 'ppt-editor.ts')))
  if (!dir) throw new Error('panel directory not found for the ppt master suite')
  return dir
}

const buttonByText = (text: string, scope: ParentNode = document): HTMLButtonElement | undefined =>
  [...scope.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text)

const requireButton = (text: string): HTMLButtonElement => {
  const button = buttonByText(text)
  if (!button) throw new Error(`panel button missing: ${text}`)
  return button
}

const ribbonTab = (label: string): HTMLButtonElement => {
  const tab = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-tab')].find(node => node.textContent === label)
  if (!tab) throw new Error(`ribbon tab missing: ${label}`)
  return tab
}

const ribbonButton = (title: string): HTMLButtonElement => {
  const button = [...document.querySelectorAll<HTMLButtonElement>('.pp2-ribbon-btn')].find(node => node.title === title)
  if (!button) throw new Error(`ribbon button missing: ${title}`)
  return button
}

/** 一份演示：默认 1 页封面，可选母版与风格。 */
const deckFixture = (overrides: OfficeRow = {}): OfficeRow => ({
  id: 1,
  title: '演示',
  styleId: 'moyun',
  slides: [{ id: 's1', kind: 'cover', background: '', speakerNotes: '', elements: [] }],
  width: 960,
  height: 540,
  ...overrides,
})

const STYLES_FIXTURE: OfficeRow[] = [
  {
    id: 'custom-demo', name: '模板',
    colors: { background: '#FFFFFF', text: '#111111', accent: '#AA0000', primary: '#112233', secondary: '#445566' },
    fonts: { heading: 'Georgia', body: 'Microsoft YaHei' },
  },
  {
    id: 'moyun', name: '墨韵',
    colors: { background: '#F7F3EA', text: '#1A1A1A', accent: '#B23A2B', primary: '#2B2B2B', secondary: '#8A7F6D' },
    fonts: { heading: 'Noto Serif SC', body: 'Noto Sans SC' },
  },
  {
    id: 'swiss-minimal', name: '瑞士极简',
    colors: { background: '#FFFFFF', text: '#111111', accent: '#E0322B', primary: '#111111', secondary: '#555555' },
    fonts: { heading: 'Arial', body: 'Arial' },
  },
]

/**
 * 载入 locales + PPT 编辑器，装上 kit 画出列表页，并在点「新建」后打开 fixture 演示。
 * styles 通过 GET daily/ppt/styles 排一次应答，供母版弹窗取当前风格配色。
 */
async function bootDeck (
  fixture: OfficeRow,
  options: { styles?: OfficeRow[]; extras?: Partial<OfficeKit> } = {},
): Promise<OfficeHarness> {
  const dir = panelDir()
  runScript(await readFile(join(dir, 'locales.ts'), 'utf8'))
  runScript(await readFile(join(dir, 'ppt-editor.ts'), 'utf8'))
  const globals = window as unknown as {
    AwbotdshInsightPptEditor?: { install: (kit: OfficeKit) => OfficeEditorHandle }
  }
  const extension = globals.AwbotdshInsightPptEditor
  if (!extension) throw new Error('panel script did not register: ppt-editor.ts')
  const harness = createOfficeKit(options.extras)
  const handle = extension.install(harness.kit)
  // 列表页首帧会立刻拉取 styles，因此应答必须排在 mount 之前。
  harness.answer('daily/ppt/styles', options.styles ?? STYLES_FIXTURE)
  harness.mount(handle)
  await flush()
  harness.answer('daily/ppt/project/create', fixture)
  harness.answer('daily/ppt/project', fixture)
  requireButton('新建').click()
  await flush()
  return harness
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

describe('PPT master overlay on the canvas', () => {
  it('renders the master logo and footer on the canvas', async () => {
    await bootDeck(deckFixture({
      master: {
        background: '#101820', logoText: 'ACME', footer: '2026 年度汇报',
        showFooter: true, accentColor: '#AA0000',
      },
    }))

    const logo = document.querySelector<HTMLElement>('.pp2-canvas .pp2-master-logo')
    const footer = document.querySelector<HTMLElement>('.pp2-canvas .pp2-master-footer')
    expect(logo?.textContent).toBe('ACME')
    expect(logo?.className).toContain('pp2-master-overlay')
    // styleColors() 把母版配色叠加到当前风格上：标识取强调色、画布背景取母版背景。
    expect(logo?.getAttribute('style')).toContain('color:#AA0000')
    expect(document.querySelector<HTMLElement>('.pp2-canvas')?.getAttribute('style')).toContain('background:#101820')
    expect(footer?.textContent).toBe('2026 年度汇报')
    expect(footer?.className).toContain('pp2-master-overlay')
  })

  it('hides the footer overlay when showFooter is false', async () => {
    await bootDeck(deckFixture({
      master: { logoText: 'ACME', footer: '2026 年度汇报', showFooter: false },
    }))

    expect(document.querySelector('.pp2-canvas .pp2-master-logo')?.textContent).toBe('ACME')
    expect(document.querySelector('.pp2-canvas .pp2-master-footer')).toBeNull()
  })
})

describe('PPT master dialog', () => {
  it('opens from the Design ribbon tab and saves the edited primary color', async () => {
    const harness = await bootDeck(deckFixture())
    expect(document.querySelector('#modal-root .modal')).toBeNull()

    ribbonTab('设计').click()
    await flush()
    const masterButton = ribbonButton('母版')
    expect(masterButton.textContent).toBe('母版')
    expect(masterButton.className).toContain('pp2-ribbon-btn')
    masterButton.click()
    await flush()

    const modal = document.querySelector('#modal-root .modal')
    expect(modal).not.toBeNull()
    expect(modal?.querySelector('h3')?.textContent).toBe('编辑母版')
    // 弹窗里的风格填充与恢复默认按钮在正文里，取消 / 保存在弹窗操作区。
    expect(buttonByText('用当前风格填充', modal ?? document)?.tagName).toBe('BUTTON')
    expect(buttonByText('恢复默认母版', modal ?? document)?.tagName).toBe('BUTTON')
    expect(buttonByText('取消', modal ?? document)?.className).toContain('btn')
    expect(buttonByText('保存', modal ?? document)?.className).toContain('primary')
    // 默认值来自当前风格（moyun）的配色与字体。
    // 颜色输入的 value 会被浏览器规范成小写。
    const primary = modal?.querySelector<HTMLInputElement>('input[aria-label="主色"]')
    if (!primary) throw new Error('primary color input missing')
    expect(primary.value).toBe('#2b2b2b')
    expect(modal?.querySelector<HTMLInputElement>('input[aria-label="默认背景色"]')?.value).toBe('#f7f3ea')
    expect(modal?.querySelector<HTMLInputElement>('input[aria-label="辅色"]')?.value).toBe('#8a7f6d')
    expect(modal?.querySelector<HTMLInputElement>('input[aria-label="强调色"]')?.value).toBe('#b23a2b')
    expect(modal?.querySelector<HTMLInputElement>('input[aria-label="正文色"]')?.value).toBe('#1a1a1a')
    expect(modal?.querySelector<HTMLInputElement>('input[aria-label="标题字体"]')?.value).toBe('Noto Serif SC')
    expect(modal?.querySelector<HTMLInputElement>('input[aria-label="正文字体"]')?.value).toBe('Noto Sans SC')

    primary.value = '#123456'
    harness.answer('daily/ppt/master', deckFixture({
      master: { primaryColor: '#123456', logoText: 'ACME', footer: '页脚文字', showFooter: true },
    }))
    const save = buttonByText('保存', document.querySelector('#modal-root') ?? document)
    if (!save) throw new Error('modal save button missing')
    save.click()
    await flush()

    expect(harness.api).toHaveBeenCalledWith('daily/ppt/master', expect.objectContaining({
      id: 1,
      primaryColor: '#123456',
    }))
    const saveCall = vi.mocked(harness.api).mock.calls.find(call => call[0] === 'daily/ppt/master')
    const payload = saveCall?.[1] as Record<string, unknown>
    expect(payload).toEqual({
      id: 1,
      background: '#f7f3ea',
      primaryColor: '#123456',
      secondaryColor: '#8a7f6d',
      accentColor: '#b23a2b',
      textColor: '#1a1a1a',
      headingFont: 'Noto Serif SC',
      bodyFont: 'Noto Sans SC',
      footer: '',
      logoText: '',
      showFooter: true,
    })
    // 弹窗关闭，返回的演示已经更新画布：母版标识与页脚出现。
    expect(document.querySelector('#modal-root .modal')).toBeNull()
    expect(document.querySelector('.pp2-canvas .pp2-master-logo')?.textContent).toBe('ACME')
    expect(document.querySelector('.pp2-canvas .pp2-master-footer')?.textContent).toBe('页脚文字')
    expect(harness.toast).toHaveBeenCalledWith('母版已保存', 'ok')
  })

  it('resets the master with empty values from the "恢复默认母版" button', async () => {
    const harness = await bootDeck(deckFixture({
      master: {
        background: '#FFFFFF', primaryColor: '#112233', secondaryColor: '#445566', accentColor: '#AA0000',
        textColor: '#111111', headingFont: 'Georgia', bodyFont: 'Microsoft YaHei', footer: '旧页脚', logoText: '旧标识',
      },
    }))

    ribbonTab('设计').click()
    await flush()
    ribbonButton('母版').click()
    await flush()
    const reset = buttonByText('恢复默认母版', document.querySelector('#modal-root') ?? document)
    if (!reset) throw new Error('master reset button missing')
    harness.answer('daily/ppt/master', deckFixture())
    reset.click()
    await flush()

    expect(harness.api).toHaveBeenCalledWith('daily/ppt/master', {
      id: 1,
      background: '',
      accentColor: '',
      primaryColor: '',
      secondaryColor: '',
      textColor: '',
      headingFont: '',
      bodyFont: '',
      footer: '',
      logoText: '',
    })
    expect(document.querySelector('.pp2-canvas .pp2-master-logo')).toBeNull()
    expect(document.querySelector('.pp2-canvas .pp2-master-footer')).toBeNull()
    expect(harness.toast).toHaveBeenCalledWith('母版已保存', 'ok')
  })
})

describe('PPT custom style removal', () => {
  it('shows "删除风格" for a custom style and removes it with a fallback style', async () => {
    const harness = await bootDeck(deckFixture({ styleId: 'custom-demo' }), { styles: STYLES_FIXTURE })
    const confirmMock = vi.spyOn(window, 'confirm').mockReturnValue(true)

    const remove = buttonByText('删除风格')
    if (!remove) throw new Error('style remove button missing')
    expect(remove.className).toContain('danger')
    expect(remove.title).toBe('删除这个导入的风格并切回默认风格？')

    harness.answer('daily/ppt/style/remove', { ok: true })
    harness.answer('daily/ppt/styles', [STYLES_FIXTURE[1], STYLES_FIXTURE[2]])
    harness.answer('daily/ppt/project/update', deckFixture({ styleId: 'swiss-minimal' }))
    remove.click()
    await flush()
    await flush()

    expect(confirmMock).toHaveBeenCalledWith('删除这个导入的风格并切回默认风格？')
    expect(harness.api).toHaveBeenCalledWith('daily/ppt/style/remove', { id: 'custom-demo' })
    expect(harness.api).toHaveBeenCalledWith('daily/ppt/project/update', { id: 1, styleId: 'swiss-minimal' })
    expect(harness.toast).toHaveBeenCalledWith('已删除风格', 'ok')
    // 切换后是内置风格，删除按钮消失，风格下拉同步为新风格。
    expect(buttonByText('删除风格')).toBeUndefined()
    expect(document.querySelector<HTMLSelectElement>('.pp2-style-select')?.value).toBe('swiss-minimal')
  })

  it('does not show "删除风格" for a built-in style', async () => {
    await bootDeck(deckFixture({ styleId: 'moyun' }), { styles: STYLES_FIXTURE })
    expect(buttonByText('删除风格')).toBeUndefined()
    expect(document.querySelector('.pp2-style-import')).not.toBeNull()
  })
})
