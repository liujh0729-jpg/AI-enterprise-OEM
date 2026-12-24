// @vitest-environment jsdom
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const nodeRequire = createRequire(import.meta.url)
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 知识库面板交互回归：
 * 1. 点击知识内容能通过 GET /api/kb/entry 打开详情（此前路由缺失返回「接口不存在」）。
 * 2. 导入知识库可选择知识类型；选择「项目」时必须选择具体项目，并把 type/project 传给 import/start。
 * 3. 新建知识选择「项目」时必须选择具体项目；也可输入名称先建项目。
 */

interface Captured { url: string; method: string; body: Record<string, unknown> | null }

const projects: string[] = []
const calls: Captured[] = []
const entryRow = {
  id: 'entry-1', title: '报价口径', type: 'method', project: '', tags: ['公司'],
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  archived: false, verification: '手工录入', sourceSession: 'manual', sourceTitle: '手动新增',
  sourceSeqs: [], file: 'cards/报价口径-entry-1.md',
  excerpt: '标准版报价口径', body: '',
}
const entryDetail = {
  ...entryRow, body: '# 报价口径\n\n标准版 12 万。',
}
const kbState = {
  security: { registered: [] },
  settings: { root: '/tmp/kb', mode: 'export', autoQueue: false },
  recall: { mode: 'off', options: { mode: 'off', characters: 600, count: 6, threshold: 0.2, acknowledged: true, smartRewrite: false, blockedEntries: [], blockedProjects: [] }, warning: '', records: [] },
  imports: [],
  metadataJob: { status: 'idle', error: '' },
  projects,
  entries: [entryRow],
  tools: [],
  jobs: [],
  pending: {},
  warnings: [],
  stats: { cards: 1, notes: 0, tools: 0, available: 0, pending: 0, runs: 0 },
  aiAvailable: false,
}

function jsonResponse (data: unknown, ok = true): { ok: boolean; status: number; json: () => Promise<unknown> } {
  return { ok, status: ok ? 200 : 400, json: async () => data }
}

function stubFetch (): void {
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: { method?: string; body?: string }) => {
    const url = String(input)
    const method = init?.method || 'GET'
    const body = init?.body ? JSON.parse(init.body) as Record<string, unknown> : null
    calls.push({ url, method, body })
    if (url.startsWith('/api/kb-online/status')) return jsonResponse({ connected: false })
    if (url.startsWith('/api/kb/graph-activity')) return jsonResponse({ events: [], cursor: 0, generation: 'g' })
    if (url.startsWith('/api/kb/graph-page')) return jsonResponse({ nodes: [], edges: [], clusters: [], truncated: false, total: 0 })
    if (url.startsWith('/api/kb/state')) return jsonResponse(kbState)
    if (url.startsWith('/api/kb/sessions')) return jsonResponse([])
    if (url.startsWith('/api/kb/entry?id=')) return jsonResponse(entryDetail)
    if (url.startsWith('/api/kb/related')) return jsonResponse({ tools: [], knowledge: [] })
    if (url.startsWith('/api/kb/imports')) return jsonResponse([])
    if (url.startsWith('/api/kb/entry/create')) return jsonResponse({ ...entryDetail, id: 'entry-new' })
    if (url.startsWith('/api/kb/project/create')) {
      const name = String(body?.name || '')
      if (!projects.includes(name)) projects.push(name)
      return jsonResponse({ name, created: true })
    }
    if (url.startsWith('/api/kb/import/start')) return jsonResponse({ id: 'job-1', status: 'queued', stage: '排队', progress: { done: 0, total: 0 }, entryIds: [], duplicates: 0, conflicts: 0, skipped: [] })
    if (url.startsWith('/api/kb/recall')) return jsonResponse({ items: [], offset: 0, total: 0 })
    return jsonResponse({ error: '接口不存在' }, false)
  }))
}

async function flush (): Promise<void> {
  for (let index = 0; index < 30; index += 1) await new Promise(resolveFn => setTimeout(resolveFn, 0))
}

let bundleDir = ''
let panelCode = ''

// jsdom 环境的 TextEncoder 与 Node 不是同一 realm，esbuild 无法在 jsdom 测试进程内初始化；
// 因此在子 Node 进程里先打包面板脚本，再在 jsdom 里用 window.eval 执行真实源码。
beforeAll(() => {
  // 包目录：vitest 的 cwd 是仓库根，esbuild 安装在插件包自身的 node_modules 下。
  const packageDir = resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem')
  bundleDir = mkdtempSync(join(tmpdir(), 'kb-panel-bundle-'))
  const outfile = join(bundleDir, 'panel.js')
  const script = `import { build } from ${JSON.stringify(pathToFileURL(nodeRequire.resolve('esbuild', { paths: [packageDir] })).href)};
await build({
  entryPoints: [${JSON.stringify(join(packageDir, 'src/knowledge/panel/panel.ts'))}],
  outfile: ${JSON.stringify(outfile)},
  bundle: true, format: 'iife', target: 'es2022', platform: 'browser', logLevel: 'silent',
});`
  execFileSync(process.execPath, ['--input-type=module', '-e', script], { stdio: 'inherit', cwd: packageDir })
  panelCode = readFileSync(outfile, 'utf8')
}, 60_000)

afterAll(() => {
  if (bundleDir) rmSync(bundleDir, { recursive: true, force: true })
})

async function loadPanel (): Promise<void> {
  const dialog = document.querySelector<HTMLDialogElement>('#modal')
  if (dialog && !('showModal' in dialog)) {
    ;(dialog as HTMLDialogElement & { showModal: () => void }).showModal = function () { this.setAttribute('open', '') }
    ;(dialog as HTMLDialogElement & { close: () => void }).close = function () { this.removeAttribute('open') }
  }
  if (typeof (window as Window & { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
    ;(window as Window & { ResizeObserver?: unknown }).ResizeObserver = class { observe (): void {} unobserve (): void {} disconnect (): void {} }
  }
  window.eval(panelCode)
  await flush()
}

function clickButton (label: string, root: ParentNode = document): void {
  const button = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(node => (node.textContent || '').includes(label))
  if (!button) throw new Error('button not found: ' + label)
  button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

function setSelect (selector: string, value: string): void {
  const select = document.querySelector<HTMLSelectElement>(selector)
  if (!select) throw new Error('select not found: ' + selector)
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

async function submitForm (selector: string): Promise<void> {
  const form = document.querySelector<HTMLFormElement>(selector)
  if (!form) throw new Error('form not found: ' + selector)
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  await flush()
}

beforeEach(() => {
  projects.splice(0)
  calls.splice(0)
  document.head.innerHTML = '<meta name="kb-token" content="test-token">'
  document.body.innerHTML = '<div id="app"></div><div id="toast"></div><dialog id="modal"></dialog>'
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('知识库面板：查看知识、导入类型与项目、新建知识项目', () => {
  it('点击知识内容打开详情弹窗，不再提示接口不存在', async () => {
    stubFetch()
    await loadPanel()
    const entryButton = document.querySelector<HTMLButtonElement>('button.entry')
    expect(entryButton).not.toBeNull()
    entryButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flush()
    expect(calls.some(call => call.url.startsWith('/api/kb/entry?id=entry-1'))).toBe(true)
    const dialog = document.querySelector('#modal')!
    expect(dialog.textContent).toContain('报价口径')
    expect(dialog.textContent).toContain('标准版 12 万')
    expect(document.querySelector('#toast')?.textContent || '').not.toContain('接口不存在')
  }, 25_000)

  it('导入知识库：选择类型与项目并提交，项目类型未选项目时被拦截', async () => {
    projects.push('项目A')
    stubFetch()
    await loadPanel()
    clickButton('导入知识库')
    await flush()
    const dialog = document.querySelector('#modal')!
    expect(dialog.querySelector('#wx-import-type')).not.toBeNull()
    // 选择「项目」后项目下拉显示，且必须选具体项目。
    setSelect('#wx-import-type', 'project')
    await flush()
    expect(dialog.querySelector<HTMLElement>('#wx-import-project')?.hidden).toBe(false)
    // 不选项目直接触发文件选择：通过文件 input 提交一个文件，应当被拦截并提示，不调用 import/start。
    const file = new File(['# 内容'], 'note.md', { type: 'text/markdown' })
    const originalCreate = document.createElement.bind(document)
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = originalCreate(tag)
      if (tag === 'input') {
        const input = el as HTMLInputElement
        const originalClick = input.click.bind(input)
        input.click = () => {
          Object.defineProperty(input, 'files', { value: [file], configurable: true })
          input.dispatchEvent(new Event('change'))
          void originalClick
        }
      }
      return el
    }) as typeof document.createElement)
    clickButton('选择文件 / ZIP', dialog)
    await flush()
    createSpy.mockRestore()
    expect(calls.some(call => call.url.startsWith('/api/kb/import/start'))).toBe(false)
    expect(document.querySelector('#toast')?.textContent || '').toContain('请选择具体项目')
    // 选中项目后再导入：提交 type=project 与所选项目。
    setSelect('#wx-import-project-select', '项目A')
    const createSpy2 = vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      const el = originalCreate(tag)
      if (tag === 'input') {
        const input = el as HTMLInputElement
        input.click = () => {
          Object.defineProperty(input, 'files', { value: [file], configurable: true })
          input.dispatchEvent(new Event('change'))
        }
      }
      return el
    }) as typeof document.createElement)
    clickButton('选择文件 / ZIP', dialog)
    await flush()
    createSpy2.mockRestore()
    const started = calls.find(call => call.url.startsWith('/api/kb/import/start'))
    expect(started).toBeTruthy()
    expect(started!.body?.type).toBe('project')
    expect(started!.body?.project).toBe('项目A')
    expect(Array.isArray(started!.body?.files)).toBe(true)
  }, 25_000)

  it('新建知识：选择「项目」时必须选择具体项目；其它类型可不选项目', async () => {
    projects.push('项目A')
    stubFetch()
    await loadPanel()
    clickButton('新建知识')
    await flush()
    const dialog = document.querySelector('#modal')!
    expect(dialog.querySelector('#entry-type')).not.toBeNull()
    expect(dialog.querySelector('#entry-project')).not.toBeNull()
    setSelect('#entry-type', 'project')
    await flush()
    // 项目类型且未选项目 → 拦截，不调用 entry/create。
    ;(dialog.querySelector<HTMLInputElement>('input[name="title"]')!).value = '测试标题'
    await submitForm('#entry-form')
    expect(calls.some(call => call.url.startsWith('/api/kb/entry/create'))).toBe(false)
    expect(document.querySelector('#toast')?.textContent || '').toContain('请选择具体项目')
    // 选项目后提交成功。
    setSelect('#entry-project', '项目A')
    ;(dialog.querySelector<HTMLInputElement>('input[name="title"]')!).value = '测试标题'
    await submitForm('#entry-form')
    const created = calls.find(call => call.url.startsWith('/api/kb/entry/create'))
    expect(created).toBeTruthy()
    expect(created!.body?.type).toBe('project')
    expect(created!.body?.project).toBe('项目A')
  }, 25_000)

  it('新建知识：会话笔记类型可以未分组直接保存', async () => {
    projects.push('项目A')
    stubFetch()
    await loadPanel()
    clickButton('新建知识')
    await flush()
    const dialog = document.querySelector('#modal')!
    ;(dialog.querySelector<HTMLInputElement>('input[name="title"]')!).value = '笔记标题'
    await submitForm('#entry-form')
    const created = calls.find(call => call.url.startsWith('/api/kb/entry/create'))
    expect(created).toBeTruthy()
    expect(created!.body?.type).toBe('note')
    expect(created!.body?.project).toBe('')
  }, 25_000)
})
