// @vitest-environment jsdom
// 原型页「设计库」的浏览器级回归：把面板源码转译成浏览器脚本后 eval，
// 用 stub 的 fetch 顶替 /api/intelligent-work/daily/prototype/*，
// 验证条目列表、搜索、详情读取，以及「用模板新建」把模板带进新建对话框。
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runScript = (source: string): void => {
  window.eval(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText)
}

async function flush (): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise(resolve => setTimeout(resolve, 0))
}

function json (data: unknown): { ok: boolean; json: () => Promise<unknown> } {
  return { ok: true, json: async () => data }
}

const panelDir = (): string => {
  const dir = [
    resolve(process.cwd(), 'panel'),
    resolve(process.cwd(), 'packages/client/awbotdsh-intelligent-ecosystem/panel'),
    resolve(process.cwd(), 'awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem/panel'),
  ].find(candidate => existsSync(join(candidate, 'app.ts')))
  if (!dir) throw new Error('panel directory not found')
  return dir
}

const LIBRARIES = {
  systems: [{ id: 'sys-a', name: '晨光系统', category: '商务', description: '浅色商务风', hasTokens: true, hasComponents: false }],
  templates: [
    { id: 'tpl-a', name: '仪表盘模板', description: '数据看板', mode: 'prototype', triggers: [], hasExample: true },
    { id: 'tpl-b', name: '路演演示稿', description: '融资路演', mode: 'deck', triggers: [], hasExample: false },
  ],
  craft: [{ id: 'color', title: '色彩' }],
  skills: [{ id: 'sk-a', name: '落地页技能', description: '做落地页', triggers: [] }],
  prompts: [{ id: 'pr-a', surface: 'image', title: '写实产品图', summary: '产品照', category: '电商', tags: [], aspect: '1:1' }],
}

type Call = { url: string; body: Record<string, unknown> | null }

// 「从示例页新建」后打开的文档：一页一个文本节点，编辑器能正常渲染。
const NEW_DOC = {
  version: 1, id: 'd1', title: '仪表盘模板', revision: 1, createdAt: '', updatedAt: '',
  assets: {},
  pages: [{ id: 'p1', name: 'Page 1', width: 1200, height: 800, background: '#ffffff', nodes: [
    { id: 'n1', type: 'text', x: 40, y: 40, w: 300, h: 40, text: '示例仪表盘' },
  ] }],
}

async function boot (): Promise<Call[]> {
  const dir = panelDir()
  const locales = await readFile(join(dir, 'locales.ts'), 'utf8')
  const daily = await readFile(join(dir, 'daily-views.ts'), 'utf8')
  const prototype = await readFile(join(dir, 'prototype-views.ts'), 'utf8')
  const app = await readFile(join(dir, 'app.ts'), 'utf8')
  const calls: Call[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : ''
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null
    calls.push({ url, body })
    if (url.includes('/daily/state')) return json({ sources: [], enabledSources: [], account: { connected: false }, counts: {} })
    if (url.includes('/daily/account')) return json({ connected: false })
    if (url.includes('/daily/skills') || url.includes('/daily/knowledge-projects')) return json([])
    if (url.includes('/daily/prototype/list')) return json([])
    if (url.includes('/daily/prototype/create-from-template')) return json(NEW_DOC)
    if (url.includes('/daily/prototype/get')) return json(NEW_DOC)
    if (url.includes('/daily/prototype/libraries')) return json(LIBRARIES)
    if (url.includes('/daily/prototype/design-system')) return json({ ...LIBRARIES.systems[0], design: '# 晨光系统', tokens: ':root { --bg: #ffffff; --fg: #14203a; --accent: #2f6fed; --font-body: Inter; }', usage: '' })
    if (url.includes('/daily/prototype/template')) return json({ ...LIBRARIES.templates[0], skill: '# 仪表盘模板说明', example: '<html><body><h1>示例仪表盘</h1></body></html>' })
    if (url.includes('/daily/prototype/craft-rule')) return json({ id: 'color', title: '色彩', content: '## 色彩规则正文' })
    if (url.includes('/daily/prototype/skill')) return json({ id: 'sk-a', name: '落地页技能', content: '## 落地页技能正文' })
    if (url.includes('/daily/prototype/prompt-template')) return json({ ...LIBRARIES.prompts[0], prompt: '一只写实的产品杯子', model: 'm1', source: {} })
    return json({})
  }))
  vi.spyOn(window, 'postMessage').mockImplementation(() => undefined)
  vi.spyOn(window, 'setInterval').mockReturnValue(0 as never)
  window.history.pushState({}, '', '/intelligent-work/daily')
  runScript(locales)
  runScript(daily)
  runScript(prototype)
  runScript(app)
  await flush()
  return calls
}

const buttonByText = (label: string): HTMLButtonElement => {
  const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent === label)
  if (!button) throw new Error('button missing: ' + label)
  return button
}

/** 从「日常工作」卡片进入原型页。 */
async function openPrototype (): Promise<void> {
  const card = [...document.querySelectorAll<HTMLElement>('.feature-card')].find(node => node.querySelector('h3')?.textContent === '原型设计')
  if (!card) throw new Error('prototype card missing')
  card.querySelector('button')?.click()
  await flush()
}

const libTab = (prefix: string): HTMLButtonElement => {
  const button = [...document.querySelectorAll<HTMLButtonElement>('.proto-lib-tabs button')].find(node => node.textContent?.startsWith(prefix))
  if (!button) throw new Error('library tab missing: ' + prefix)
  return button
}

const libItem = (label: string): HTMLButtonElement => {
  const button = [...document.querySelectorAll<HTMLButtonElement>('.proto-lib-item')].find(node => node.textContent?.includes(label))
  if (!button) throw new Error('library item missing: ' + label)
  return button
}

describe('prototype design library', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    window.history.pushState({}, '', '/intelligent-work')
  })

  it('browses every kind, reads details and carries a template into New', async () => {
    const calls = await boot()
    await openPrototype()
    buttonByText('设计库').click()
    await flush()

    // 五个分类都出现在页签里，并带条目数。
    expect(libTab('设计系统').textContent).toContain('1')
    expect(libTab('页面模板').textContent).toContain('2')
    expect(libTab('设计规则')).toBeTruthy()
    expect(libTab('功能技能')).toBeTruthy()
    expect(libTab('提示词模板')).toBeTruthy()

    // 设计系统详情：DESIGN.md 与 tokens 一起显示，并把颜色 token 渲染成色块（字体类 token 不算）。
    libItem('晨光系统').click()
    await flush()
    expect(document.querySelector('.proto-lib-detail')?.textContent).toContain('# 晨光系统')
    expect(document.querySelectorAll('.proto-lib-swatch')).toHaveLength(3)

    // 搜索过滤。
    const search = document.querySelector('.proto-lib-search') as HTMLInputElement
    search.value = '晨光'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    expect(document.querySelectorAll('.proto-lib-item')).toHaveLength(1)

    // 页面模板：详情可读、示例页面能预览，并能一键带入新建对话框。
    libTab('页面模板').click()
    await flush()
    libItem('仪表盘模板').click()
    await flush()
    expect(document.querySelector('.proto-lib-detail')?.textContent).toContain('仪表盘模板说明')
    expect(document.querySelector('.proto-lib-preview-frame')?.getAttribute('srcdoc')).toContain('示例仪表盘')
    // 列表里的模板带缩略图（iframe），点「从示例页新建」直接走 create-from-template 并打开新文档。
    await vi.waitFor(() => {
      const thumb = document.querySelector('.proto-lib-thumb') as HTMLIFrameElement | null
      expect(thumb?.getAttribute('srcdoc') ?? '').toContain('示例仪表盘')
    })
    buttonByText('从示例页新建').click()
    await flush()
    expect(calls.some(call => call.url.includes('/daily/prototype/create-from-template')
      && call.body?.templateId === 'tpl-a')).toBe(true)

    // 回到列表页再走「用这个模板新建」：模板带进新建对话框。
    ;[...document.querySelectorAll<HTMLButtonElement>('button')].find(node => node.textContent?.indexOf('我的原型设计') !== -1)?.click()
    await flush()
    buttonByText('设计库').click()
    await flush()
    libTab('页面模板').click()
    await flush()
    libItem('仪表盘模板').click()
    await flush()
    buttonByText('用这个模板新建').click()
    await flush()
    expect(document.querySelector('.proto-new')).not.toBeNull()

    // 设计规则走新的 craft-rule 路由，内容能显示。
    libTab('设计规则').click()
    await flush()
    libItem('色彩').click()
    await flush()
    expect(document.querySelector('.proto-lib-detail')?.textContent).toContain('色彩规则正文')

    // 搜索框在输入后不重建：同一个元素、同一焦点，值随输入更新。
    const box = document.querySelector('.proto-lib-search') as HTMLInputElement
    box.focus()
    box.value = '色'
    box.dispatchEvent(new Event('input', { bubbles: true }))
    await flush()
    const again = document.querySelector('.proto-lib-search') as HTMLInputElement
    expect(again).toBe(box)
    expect(document.activeElement).toBe(box)
    expect(again.value).toBe('色')
  }, 20000)
})
