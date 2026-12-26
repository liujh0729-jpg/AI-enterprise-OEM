// @vitest-environment jsdom
// PPT 编辑器导出（另存到本地）的浏览器级用例：沿用 panel-office-editors 的最小夹具，
// 单独 stub fetch / URL.createObjectURL / HTMLAnchorElement.click，观察 Blob 下载链路与导出前的编辑落盘。
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** 面板源码是 TS 但不含模块值语句：转译成浏览器脚本后再 eval。 */
const runScript = (source: string): void => {
  window.eval(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    .outputText
    .replace(/^export \{\};?[ \t]*\r?\n?/gm, ''))
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

type OfficeRow = Record<string, unknown>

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
}

type OfficeFormNode = HTMLElement & { value?: string; checked?: boolean; selected?: boolean; disabled?: boolean }

function officeTextValue (value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return JSON.stringify(value) ?? ''
}

function setOfficeAttr (node: HTMLElement, key: string, value: unknown): void {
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
  answer: (action: string, value: unknown) => void
  mount: (handle: OfficeEditorHandle) => void
}

function createOfficeKit (): OfficeHarness {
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
  if (!dir) throw new Error('panel directory not found for the PPT export suite')
  return dir
}

const requireButton = (text: string): HTMLButtonElement => {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === text)
  if (!button) throw new Error(`panel button missing: ${text}`)
  return button
}

/** 载入 locales + ppt-editor，装好 kit 后点击「新建」进入编辑器。 */
async function bootPptEditor (fixture: OfficeRow): Promise<OfficeHarness> {
  const dir = panelDir()
  runScript(await readFile(join(dir, 'locales.ts'), 'utf8'))
  runScript(await readFile(join(dir, 'ppt-editor.ts'), 'utf8'))
  const extension = (window as unknown as {
    AwbotdshInsightPptEditor?: { install: (kit: OfficeKit) => OfficeEditorHandle }
  }).AwbotdshInsightPptEditor
  if (!extension) throw new Error('ppt editor script did not register')
  const harness = createOfficeKit()
  harness.mount(extension.install(harness.kit))
  await flush()
  harness.answer('daily/ppt/project/create', fixture)
  harness.answer('daily/ppt/project', fixture)
  requireButton('新建').click()
  await flush()
  return harness
}

/** 一份空白演示：单张封面页，960x540 逻辑画布。 */
const deckFixture = (): OfficeRow => ({
  id: 1,
  title: '演示',
  styleId: 'moyun',
  slides: [{ id: 's1', kind: 'cover', background: '', speakerNotes: '', elements: [] }],
  width: 960,
  height: 540,
})

/** 单页带一个文本元素，用于验证导出前的编辑落盘。 */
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

interface DownloadResponse {
  ok: boolean
  status: number
  headers: { get: (name: string) => string | null }
  blob: () => Promise<Blob>
  text: () => Promise<string>
}

function downloadResponse (options: { ok?: boolean; status?: number; headers?: Record<string, string>; body?: string } = {}): DownloadResponse {
  const headers = Object.fromEntries(Object.entries(options.headers || {}).map(([key, value]) => [key.toLowerCase(), value]))
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    blob: async () => new Blob([options.body ?? 'pptx-bytes']),
    text: async () => options.body ?? '',
  }
}

const clickedLinks: Array<{ href: string | null; download: string; display: string }> = []
/** 每次 createObjectURL 返回唯一地址：上一用例遗留的真实定时器回收旧地址时不会污染当前用例的断言。 */
let blobSeq = 0
let createObjectURL: ReturnType<typeof vi.fn>
let revokeObjectURL: ReturnType<typeof vi.fn>

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  clickedLinks.length = 0
  createObjectURL = vi.fn(() => `blob:mock-ppt-download-${++blobSeq}`)
  revokeObjectURL = vi.fn()
  ;(URL as unknown as { createObjectURL: unknown }).createObjectURL = createObjectURL
  ;(URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = revokeObjectURL
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clickedLinks.push({ href: this.getAttribute('href'), download: this.download, display: this.style.display })
  })
  vi.stubGlobal('fetch', vi.fn(async () => downloadResponse()))
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
  vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ppt editor local export', () => {
  it('saves a PPTX locally through fetch + blob + hidden anchor using the Content-Disposition filename', async () => {
    const fetchMock = vi.fn(async () => downloadResponse({
      headers: { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('季度汇报.pptx')}` },
      body: 'pptx-bytes',
    }))
    vi.stubGlobal('fetch', fetchMock)
    await bootPptEditor(deckFixture())

    requireButton('导出 PPTX').click()
    await flush()

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/intelligent-work/daily/download?what=ppt&id=1&format=pptx',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(createObjectURL.mock.calls[0]?.[0]).toBeInstanceOf(Blob)
    expect(clickedLinks).toHaveLength(1)
    const createdUrl = createObjectURL.mock.results[0]?.value as string
    expect(clickedLinks[0]).toMatchObject({ href: createdUrl, download: '季度汇报.pptx', display: 'none' })
    // 临时 <a> 点击后已移除，不残留在文档里。
    expect(document.querySelectorAll('a[download]').length).toBe(0)
    expect(requireButton('导出 PPTX').disabled).toBe(false)
  })

  it('falls back to the deck title + .md when Content-Disposition is absent', async () => {
    const fetchMock = vi.fn(async () => downloadResponse({ body: '# 演示' }))
    vi.stubGlobal('fetch', fetchMock)
    await bootPptEditor({ ...deckFixture(), title: '年度/总结' })

    requireButton('导出 Markdown').click()
    await flush()

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/intelligent-work/daily/download?what=ppt&id=1&format=markdown',
      expect.objectContaining({ credentials: 'same-origin' }),
    )
    expect(clickedLinks).toHaveLength(1)
    expect(clickedLinks[0]?.download).toBe('年度_总结.md')
  })

  it('revokes the object URL after the temporary anchor was clicked', async () => {
    await bootPptEditor(deckFixture())
    vi.useFakeTimers()
    try {
      requireButton('导出 PPTX').click()
      for (let index = 0; index < 30; index += 1) await Promise.resolve()
      expect(clickedLinks).toHaveLength(1)
      const created = createObjectURL.mock.results[0]?.value as string
      expect(revokeObjectURL).not.toHaveBeenCalledWith(created)
      vi.advanceTimersByTime(1000)
      expect(revokeObjectURL).toHaveBeenCalledWith(created)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a localized error toast and saves nothing when the download request fails', async () => {
    const fetchMock = vi.fn(async () => downloadResponse({ ok: false, status: 400, body: JSON.stringify({ error: '演示不存在' }) }))
    vi.stubGlobal('fetch', fetchMock)
    const harness = await bootPptEditor(deckFixture())

    requireButton('导出 PPTX').click()
    await flush()

    expect(createObjectURL).not.toHaveBeenCalled()
    expect(clickedLinks).toHaveLength(0)
    expect(harness.toast).toHaveBeenCalledWith('操作失败：演示不存在', 'error')
    expect(document.querySelector('.notice.error')?.textContent).toContain('演示不存在')
    expect(requireButton('导出 PPTX').disabled).toBe(false)
  })

  it('commits an in-progress inline edit before requesting the exported file', async () => {
    const fetchMock = vi.fn(async () => downloadResponse({
      headers: { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('演示.pptx')}` },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const harness = await bootPptEditor(deckWithTextFixture('31'))

    document.querySelector<HTMLElement>('.pp2-element-text')?.click()
    await flush()
    document.querySelector<HTMLElement>('.pp2-element-text')?.click()
    await flush()
    const editor = document.querySelector<HTMLTextAreaElement>('.pp2-element-edit')
    if (!editor) throw new Error('inline text editor missing')
    editor.value = '32'
    editor.dispatchEvent(new Event('input', { bubbles: true }))

    // 保存请求挂起：导出必须等这次保存完成，再请求下载。
    let release: (value: unknown) => void = () => undefined
    const gate = new Promise<unknown>(resolveGate => { release = resolveGate })
    harness.answer('daily/ppt/slide/update', gate)

    requireButton('导出 PPTX').click()
    await flush()

    expect(harness.api).toHaveBeenCalledWith('daily/ppt/slide/update', expect.objectContaining({
      id: 1,
      slideId: 's1',
      updateElements: [{ id: 't1', text: '32' }],
    }))
    expect(fetchMock).not.toHaveBeenCalled()

    release(deckWithTextFixture('32'))
    await flush()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(clickedLinks).toHaveLength(1)
    expect(clickedLinks[0]?.download).toBe('演示.pptx')
  })

  it('flushes a pending nudge save (debounced arrow-key move) before exporting', async () => {
    const fetchMock = vi.fn(async () => downloadResponse())
    vi.stubGlobal('fetch', fetchMock)
    const harness = await bootPptEditor(deckWithTextFixture('31'))
    harness.answer('daily/ppt/slide/update', deckWithTextFixture('31'))

    document.querySelector<HTMLElement>('.pp2-element-text')?.click()
    await flush()
    const canvas = document.querySelector<HTMLElement>('.pp2-canvas')
    if (!canvas) throw new Error('deck canvas missing')
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    // 400ms 防抖尚未触发就直接导出。
    requireButton('导出 PPTX').click()
    await flush()

    expect(harness.api).toHaveBeenCalledWith('daily/ppt/slide/update', expect.objectContaining({
      id: 1,
      slideId: 's1',
      updateElements: [{ id: 't1', x: 101 }],
    }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
