// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 剪映风格剪辑器回归用例：保存请求带 documentId、新建工程自动 create + save、
 * AI Agent 上下文复选框、「模板」页签切换、zoomFit、fromDraft / loadProject 字段保留、
 * 快捷键监听不重复注册，以及文字片段属性面板（jianying-inspector.js）字段写回。
 * 全部通过真实面板脚本（panel/*.js）在沙箱里运行验证。
 */
const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface PanelRuntime {
  state: { view: string; data: unknown; automation: Record<string, any> }
  render(): void
  api: (path: string, body?: unknown) => Promise<unknown>
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  EditorCore?: Record<string, any>
  EditorUI?: Record<string, any>
  EditorBridge?: { pending?: unknown }
  EditorInspector?: unknown
  JianyingInspector?: unknown
  JianyingExport?: unknown
  JianyingEditOps?: unknown
  prompt?: (message?: string, defaultValue?: string) => string | null
}

type ClipRecord = Record<string, unknown> & { id: string; trackId: string; startUs: number; durationUs: number }

const initialDocument = () => ({
  id: 'vcedit-1',
  name: '7月28日',
  width: 1080,
  height: 1920,
  fps: 30,
  playheadUs: 0,
  tracks: [
    { id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false },
    { id: 'audio-1', kind: 'audio', name: '音频 1', locked: false, muted: false, hidden: false },
    { id: 'text-1', kind: 'text', name: '文字 1', locked: false, muted: false, hidden: false },
  ],
  clips: [
    { id: 'clip-1', trackId: 'video-1', name: '镜头.mp4', path: '/tmp/video.mp4', kind: 'video', startUs: 0, durationUs: 6_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false },
    { id: 'clip-2', trackId: 'audio-1', name: '配音.mp3', path: '/tmp/audio.mp3', kind: 'audio', startUs: 2_000_000, durationUs: 4_000_000, trimStartUs: 0, speed: 1, volume: 0.5, text: '', fadeInUs: 0, fadeOutUs: 0, loudnessNormalize: false, voiceBeautify: false, audioTranslate: false },
  ],
  createdAt: '2026-07-28T08:00:00.000Z',
  updatedAt: '2026-07-28T08:00:00.000Z',
})

interface SavedDoc {
  id?: string
  name?: string
  markers?: Array<Record<string, unknown>>
  inUs?: number
  outUs?: number
  clips: ClipRecord[]
  [key: string]: unknown
}

interface EditorCall {
  action: string
  documentId?: string
  document?: SavedDoc
  [key: string]: unknown
}

interface Booted {
  dp: PanelRuntime
  runtimeWindow: PanelWindow & Record<string, unknown>
  api: ReturnType<typeof vi.fn>
  /** 按顺序记录的全部 /aipddcut/editor 请求参数（不含 path）。 */
  calls: EditorCall[]
  saved: SavedDoc[]
  exports: EditorCall[]
  /** runtimeWindow 上当前注册的监听器。 */
  listeners: Record<string, Array<(event: unknown) => void>>
  /** 当前还挂在 runtimeWindow 上的 keydown 监听数量。 */
  keydownCount: () => number
}

function boot(): Booted {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const listeners: Record<string, Array<(event: unknown) => void>> = {}
  const runtimeWindow: PanelWindow & Record<string, unknown> = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      listeners[type] = (listeners[type] || []).concat([listener])
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      listeners[type] = (listeners[type] || []).filter(item => item !== listener)
    },
    parent: { postMessage() {} },
    location: window.location,
    localStorage: window.localStorage,
    prompt: () => '',
    confirm: () => true,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    innerWidth: 1440,
    innerHeight: 860,
  } as unknown as PanelWindow & Record<string, unknown>
  const sandbox = {
    window: runtimeWindow,
    document,
    location: window.location,
    localStorage: window.localStorage,
    fetch: vi.fn(async () => ({ ok: true, status: 200, text: async () => '{}' })),
    Promise,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    console,
  }
  const scripts = [
    'locales.js', 'core.js', 'canvas.js', 'config.js', 'jianying.js', 'app.js',
    'editor-core.js', 'editor-ui.js', 'jianying-inspector.js', 'jianying-export.js',
    'jianying-editops.js', 'editor.js', 'events.js',
  ]
  runInNewContext(scripts.map(read).join('\n;\n'), sandbox)
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  const calls: EditorCall[] = []
  const saved: SavedDoc[] = []
  const exports: EditorCall[] = []
  const library = {
    drafts: [
      { id: '7月28日', name: '7月28日', dir: '/tmp/7月28日', width: 1080, height: 1920, durationUs: 6_000_000, updatedAt: '2026-07-28T00:00:00.000Z', sizeBytes: 1200000, issues: [] },
      { id: '门店引流', name: '门店引流', dir: '/tmp/门店引流', width: 1080, height: 1920, durationUs: 9_000_000, updatedAt: '2026-07-20T00:00:00.000Z', sizeBytes: 3400000, issues: [] },
    ],
    trashed: [], presets: [], templates: [], customTemplates: [], errors: {},
  }
  const api = vi.fn(async (path: string, body?: unknown) => {
    if (path === '/aipddcut/library') return library
    if (path === '/aipddcut/editor') {
      const call = body as EditorCall
      calls.push(call)
      if (call.action === 'list') return { documents: [] }
      if (call.action === 'fromDraft') return { ok: true, document: initialDocument() }
      if (call.action === 'save') {
        saved.push(call.document as SavedDoc)
        return { ok: true, document: { ...(call.document as object), id: call.documentId || 'vcedit-1' } }
      }
      if (call.action === 'create') {
        return { ok: true, document: { id: 'vcedit-1' } }
      }
      if (call.action === 'get') return { ok: true, document: initialDocument() }
      if (call.action === 'export') {
        exports.push(call)
        return { ok: true, draftDir: '/tmp/draft', installed: { draftDir: '/tmp/jianying/7月28日' } }
      }
      return { ok: true }
    }
    if (path === '/aipddcut/drafts') return { ok: true, installed: { draftDir: '/tmp/draft' } }
    return {}
  })
  dp.api = api
  dp.state.view = 'aipddcut-ai'
  dp.state.data = { settings: { workspaceDir: '/tmp/workspace', aipddcutDir: '', aspectRatio: '9:16' }, projects: [], jobs: [] }
  dp.state.automation = {
    tab: 'library', mode: '', templateType: 'voiceover', templateName: '', libraryFilter: 'all', libraryCategory: '',
    brief: '', media: '', aspect: '', style: 'voiceover', duration: '30', plan: null, automationId: '', record: null,
    error: '', busy: false, libraryErrors: {}, automations: [], automationsLoading: false, presetApplyId: '',
    library: { drafts: [], trashed: [], presets: [], templates: [], customTemplates: [] },
    jy: { nav: 'editor', query: '', showDeleted: false, showSearch: false, loaded: true, loading: false, view: 'grid' },
  }
  return {
    dp, runtimeWindow, api, calls, saved, exports, listeners,
    keydownCount: () => (listeners.keydown || []).length,
  }
}

function click(selector: string): void {
  const node = document.querySelector(selector) as HTMLElement | null
  if (!node) throw new Error('missing ' + selector)
  node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

function selectClip(id: string): void {
  const node = document.querySelector(`.sc-clip[data-id="${id}"]`) as HTMLElement | null
  if (!node) throw new Error('missing clip ' + id)
  node.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }))
  node.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 100 }))
}

function setInputValue(selector: string, value: string): void {
  const node = document.querySelector(selector) as HTMLInputElement | null
  if (!node) throw new Error('missing ' + selector)
  node.value = value
  node.dispatchEvent(new window.Event('change', { bubbles: true }))
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

/** 填写并确认 DP.prompt 弹窗（替代原生 prompt）。 */
function submitPrompt(value: string): void {
  const input = document.querySelector('#dp-prompt-modal .dp-prompt-input') as HTMLInputElement | HTMLTextAreaElement | null
  if (!input) throw new Error('missing DP.prompt input')
  input.value = value
  const ok = document.querySelector('#dp-prompt-modal .actions .btn.primary') as HTMLButtonElement | null
  if (!ok) throw new Error('missing DP.prompt confirm button')
  ok.click()
}

async function settle(): Promise<void> {
  await flush()
  await flush()
  await flush()
}

describe('剪映风格剪辑器回归用例', () => {
  let ctx: Booted

  beforeEach(async () => {
    ctx = boot()
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: initialDocument() } }
    ctx.dp.render()
    await settle()
  })

  it('保存请求带 documentId：修改视频片段缩放后调用 save 并带上 vcedit-1', async () => {
    selectClip('clip-1')
    const scaleInput = document.querySelector('input[data-field="scale"].jy-ed-num') as HTMLInputElement | null
    expect(scaleInput).not.toBeNull()
    expect(scaleInput!.value).toBe('100')
    setInputValue('input[data-field="scale"].jy-ed-num', '150')
    await settle()
    expect(ctx.dp.api).toHaveBeenCalledWith('/aipddcut/editor', {
      action: 'save',
      documentId: 'vcedit-1',
      document: expect.any(Object),
    })
    expect(ctx.saved).toHaveLength(1)
    expect(ctx.saved[0]?.clips.find(clip => clip.id === 'clip-1')?.scale).toBe(150)
    expect(ctx.calls.filter(call => call.action === 'save')[0]?.documentId).toBe('vcedit-1')
  })

  it('新建工程流程：{type:"new"} 打开空白文档，添加文字后先 create 再 save 且 save 带新 documentId', async () => {
    const fresh = boot()
    fresh.api.mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/aipddcut/library') return { drafts: [], trashed: [], presets: [], templates: [], customTemplates: [], errors: {} }
      if (path === '/aipddcut/editor') {
        const call = body as EditorCall
        fresh.calls.push(call)
        if (call.action === 'list') return { documents: [] }
        if (call.action === 'create') return { ok: true, document: { id: 'vcedit-new-1' } }
        if (call.action === 'save') {
          fresh.saved.push(call.document as SavedDoc)
          return { ok: true, document: { id: 'vcedit-new-1' } }
        }
        return { ok: true }
      }
      return {}
    })
    fresh.runtimeWindow.EditorBridge = { pending: { type: 'new' } }
    fresh.dp.render()
    await settle()
    // 空白文档：0 个片段、0 个文字片段、空文档提示
    expect(document.querySelectorAll('.sc-clip')).toHaveLength(0)
    expect(document.querySelector('.jy-ed-topbar-center')?.textContent).toContain('未命名工程')
    expect(document.querySelector('.jy-ed-insp-empty')).not.toBeNull()
    // 通过顶栏菜单添加文字：点击后弹出自定义输入框，填写「文字」并确认。
    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:addText"]')
    expect(document.querySelector('#dp-prompt-modal')).not.toBeNull()
    submitPrompt('文字')
    await settle()
    const actions = fresh.calls.map(call => call.action)
    expect(actions.indexOf('create')).toBeGreaterThanOrEqual(0)
    expect(actions.indexOf('save')).toBeGreaterThanOrEqual(0)
    expect(actions.indexOf('create')).toBeLessThan(actions.indexOf('save'))
    expect(fresh.calls.find(call => call.action === 'create')?.documentId).toBeUndefined()
    expect(fresh.calls.find(call => call.action === 'save')?.documentId).toBe('vcedit-new-1')
    expect(fresh.saved).toHaveLength(1)
    expect(fresh.saved[0]?.clips).toHaveLength(1)
    expect(fresh.saved[0]?.clips[0]).toMatchObject({ kind: 'text', text: '文字', name: '文字', trackId: 'text-1' })
    expect(document.querySelectorAll('.sc-clip')).toHaveLength(1)
  })

  it('agentContext 复选框：点击后 checked 从 true 变为 false 且不抛错、面板仍正常渲染', async () => {
    click('[data-act="editor:toggleAgent"]')
    expect(document.querySelector('.sc-agent')).not.toBeNull()
    const checkbox = document.querySelector('.sc-agent input[data-act="editor:agentContext"]') as HTMLInputElement | null
    expect(checkbox).not.toBeNull()
    expect(checkbox!.type).toBe('checkbox')
    expect(checkbox!.checked).toBe(true)
    // jsdom 中点击 checkbox 会先切换 checked 再触发 click，editor.js 的 onClick 读取 button.checked
    expect(() => {
      checkbox!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    }).not.toThrow()
    await settle()
    expect(document.querySelector('.sc-agent')).not.toBeNull()
    const after = document.querySelector('.sc-agent input[data-act="editor:agentContext"]') as HTMLInputElement | null
    expect(after).not.toBeNull()
    expect(after!.checked).toBe(false)
    // 再点一次切回 true
    after!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await settle()
    const again = document.querySelector('.sc-agent input[data-act="editor:agentContext"]') as HTMLInputElement | null
    expect(again!.checked).toBe(true)
    // 面板错误提示不应出现
    expect(document.querySelector('.sc-error.jy-ed-toast')).toBeNull()
  })

  it('左侧「模板」页签不抛错并把首页切回模板库（nav=templates，出现 .jy-subtabs）', async () => {
    ctx.dp.state.automation.library = { drafts: [], trashed: [], presets: [], templates: [], customTemplates: [] }
    expect(ctx.dp.state.automation.jy.nav).toBe('editor')
    expect(document.querySelector('.jy-ed-left-tab[data-tab="template"]')).not.toBeNull()
    expect(() => click('.jy-ed-left-tab[data-tab="template"]')).not.toThrow()
    await settle()
    expect(ctx.dp.state.automation.jy.nav).toBe('templates')
    expect(ctx.dp.state.automation.tab).toBe('library')
    ctx.dp.render()
    await settle()
    expect(document.querySelector('.jy-subtabs')).not.toBeNull()
    expect(document.querySelector('.jy-app')?.getAttribute('data-jy-nav')).toBe('templates')
    expect(document.querySelector('.sc-app.jy-ed')).toBeNull()
  })

  it('zoomFit 按钮：按时间线宽度计算并写回缩放滑杆（154 → 计算结果）', async () => {
    const sliderBefore = document.querySelector('input.jy-ed-zoom') as HTMLInputElement | null
    expect(sliderBefore).not.toBeNull()
    expect(sliderBefore!.value).toBe('154')
    // 之前从没有任何编辑请求
    expect(ctx.calls.filter(call => call.action === 'save' || call.action === 'create')).toHaveLength(0)
    const wrap = document.querySelector('.sc-timeline-wrap') as HTMLElement | null
    expect(wrap).not.toBeNull()
    Object.defineProperty(wrap!, 'clientWidth', { value: 1088, configurable: true })
    // 文档时长 6s（clip-1 0→6s）：fitView 传入宽度 1088-168=920，usable=920-64=856
    // pixelsPerSecond = (856 / 6_000_000) * 1_000_000 = 142.66666666666666，滑杆取整为 143
    click('.sc-toolbar button[data-act="editor:zoomFit"]')
    await settle()
    const sliderAfter = document.querySelector('input.jy-ed-zoom') as HTMLInputElement | null
    expect(sliderAfter).not.toBeNull()
    const expected = (856 / 6_000_000) * 1_000_000
    expect(ctx.runtimeWindow.EditorCore!.fitView({ clips: [{ startUs: 0, durationUs: 6_000_000 }] }, 920)).toEqual({ pixelsPerSecond: expected, scrollUs: 0 })
    expect(sliderAfter!.value).toBe(String(Math.round(expected)))
    expect(sliderAfter!.value).toBe('143')
    expect(sliderAfter!.value).not.toBe('154')
    // 缩放视图变化不触发保存
    expect(ctx.calls.filter(call => call.action === 'save' || call.action === 'create')).toHaveLength(0)
  })

  it('fromDraft 打开保留 name/markers/inUs/outUs 并随保存提交', async () => {
    const doc = {
      ...initialDocument(),
      name: '我的项目',
      markers: [{ id: 'mk-1', timeUs: 1000000, name: '标记A', color: 'red' }],
      inUs: 500000,
      outUs: 3000000,
    }
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: doc } }
    ctx.dp.render()
    await settle()
    expect(document.querySelector('.jy-ed-topbar-center')?.textContent).toContain('我的项目')
    expect(document.querySelectorAll('.jy-ed-marker')).toHaveLength(1)
    expect(document.querySelector('.jy-ed-marker')?.getAttribute('data-id')).toBe('mk-1')
    expect(document.querySelector('.jy-ed-marker')?.getAttribute('title')).toBe('标记A')
    expect(document.querySelector('.jy-ed-inout.is-in')).not.toBeNull()
    expect(document.querySelector('.jy-ed-inout.is-out')).not.toBeNull()
    // 入点 0.5s × 154px/s = 77px，出点 3s × 154px/s = 462px
    expect((document.querySelector('.jy-ed-inout.is-in') as HTMLElement).style.left).toBe('77px')
    expect((document.querySelector('.jy-ed-inout.is-out') as HTMLElement).style.left).toBe('462px')

    // 任意编辑一次：选中视频片段并修改缩放，等待异步保存
    selectClip('clip-1')
    setInputValue('input[data-field="scale"].jy-ed-num', '150')
    await settle()
    expect(ctx.saved).toHaveLength(1)
    const saved = ctx.saved[0]!
    expect(saved.name).toBe('我的项目')
    expect(saved.markers).toHaveLength(1)
    expect(saved.markers?.[0]).toEqual({ id: 'mk-1', timeUs: 1000000, name: '标记A', color: 'red' })
    expect(saved.inUs).toBe(500000)
    expect(saved.outUs).toBe(3000000)
    expect(saved.clips.find(clip => clip.id === 'clip-1')?.scale).toBe(150)
  })

  it('loadProject：从顶栏项目列表切换工程并保留 name/markers/inUs/outUs', async () => {
    const savedProject = {
      ...initialDocument(),
      id: 'proj-2',
      name: '保存的项目',
      markers: [{ id: 'mk-2', timeUs: 2000000, name: '标记B', color: 'blue' }],
      inUs: 400000,
      outUs: 2500000,
    }
    // 视图已挂载时 loadLibrary 不会重新拉列表；新建一个会话，在首次 mount 前配置好 list 返回。
    const fresh = boot()
    fresh.api.mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/aipddcut/library') return { drafts: [], trashed: [], presets: [], templates: [], customTemplates: [], errors: {} }
      if (path === '/aipddcut/editor') {
        const call = body as EditorCall
        fresh.calls.push(call)
        if (call.action === 'list') return { documents: [{ id: 'proj-2', clips: 2, durationUs: 2_000_000 }] }
        if (call.action === 'get') return { ok: true, document: savedProject }
        if (call.action === 'save') return { ok: true, document: { ...call.document, id: call.documentId } }
        return { ok: true }
      }
      return {}
    })
    fresh.runtimeWindow.EditorBridge = { pending: { type: 'open', document: initialDocument() } }
    fresh.dp.render()
    await settle()
    expect(fresh.calls.filter(call => call.action === 'list')).toHaveLength(1)
    expect(document.querySelector('.jy-ed-topbar-center')?.textContent).toContain('7月28日')
    click('.jy-ed-menubtn')
    const item = document.querySelector('.jy-ed-menu-pop button[data-act="editor:loadProject"]') as HTMLElement | null
    expect(item).not.toBeNull()
    expect(item!.getAttribute('data-id')).toBe('proj-2')
    expect(item!.textContent).toContain('proj-2')
    click('.jy-ed-menu-pop button[data-act="editor:loadProject"]')
    await settle()
    expect(fresh.dp.api).toHaveBeenCalledWith('/aipddcut/editor', { action: 'get', documentId: 'proj-2' })
    expect(document.querySelector('.jy-ed-topbar-center')?.textContent).toContain('保存的项目')
    expect(document.querySelectorAll('.jy-ed-marker')).toHaveLength(1)
    expect(document.querySelector('.jy-ed-marker')?.getAttribute('title')).toBe('标记B')
    expect(document.querySelector('.jy-ed-inout.is-in')).not.toBeNull()
    expect(document.querySelector('.jy-ed-inout.is-out')).not.toBeNull()
    expect((document.querySelector('.jy-ed-inout.is-in') as HTMLElement).style.left).toBe('61.6px')
    expect((document.querySelector('.jy-ed-inout.is-out') as HTMLElement).style.left).toBe('385px')
    expect(document.querySelectorAll('.sc-clip')).toHaveLength(2)
  })

  it('快捷键监听不重复注册：多次 dp.render() 后 keydown 监听最多 1 个且只执行一次动作', async () => {
    ctx.dp.render()
    ctx.dp.render()
    ctx.dp.render()
    await settle()
    expect(ctx.keydownCount()).toBeLessThanOrEqual(1)
    expect(ctx.keydownCount()).toBe(1)
    // 派发一次 c（切刀模式开关）：只切换一次，is-on 为 true；若重复注册会被切回 false
    expect(document.querySelector('[data-act="editor:toggleCut"]')?.classList.contains('is-on')).toBe(false)
    const listeners = (ctx.listeners.keydown || []).slice()
    expect(listeners).toHaveLength(1)
    const event = { key: 'c', code: 'KeyC', target: document.body, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {} }
    listeners[0]!(event)
    await settle()
    expect(document.querySelector('[data-act="editor:toggleCut"]')?.classList.contains('is-on')).toBe(true)
    // 再次派发一次关闭；若有多份监听器，两次切换会相互抵消为 true
    listeners[0]!(event)
    await settle()
    expect(document.querySelector('[data-act="editor:toggleCut"]')?.classList.contains('is-on')).toBe(false)
  })

  it('文字片段属性面板（jianying-inspector.js）：字号 120、取消加粗、颜色 #ff0000 写回文档并保存', async () => {
    // 在文字轨加一个文字片段：通过自定义输入框输入「标题」
    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:addText"]')
    expect(document.querySelector('#dp-prompt-modal')).not.toBeNull()
    submitPrompt('标题')
    await settle()
    const textClips = [...document.querySelectorAll('.sc-clip.is-text')]
    expect(textClips).toHaveLength(1)
    const textId = textClips[0]!.getAttribute('data-id')!
    expect(textId).toMatch(/^clip-/)
    // 选中文字片段
    const clipNode = document.querySelector(`.sc-clip[data-id="${textId}"]`) as HTMLElement
    clipNode.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }))
    clipNode.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 100 }))
    await settle()
    expect(document.querySelector('.jy-ed-insp-tab[data-tab="text"]')).not.toBeNull()
    // 字号初始值 60（默认）
    const fontSize = document.querySelector('input[data-field="fontSize"].jy-ed-num') as HTMLInputElement | null
    expect(fontSize).not.toBeNull()
    expect(fontSize!.value).toBe('60')
    setInputValue('input[data-field="fontSize"].jy-ed-num', '120')
    await settle()
    // 加粗复选框：初始 false，点击后应为 false（toggleRow 初始未勾选，点击变成 true）
    const bold = document.querySelector('input[type="checkbox"][data-act="editor:setClipFlag"][data-field="bold"]') as HTMLInputElement | null
    expect(bold).not.toBeNull()
    expect(bold!.checked).toBe(false)
    bold!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await settle()
    const boldAfter = document.querySelector('input[type="checkbox"][data-act="editor:setClipFlag"][data-field="bold"]') as HTMLInputElement | null
    expect(boldAfter).not.toBeNull()
    expect(boldAfter!.checked).toBe(true)
    // 颜色
    const color = document.querySelector('input.jy-ed-color[data-field="color"]') as HTMLInputElement | null
    expect(color).not.toBeNull()
    expect(color!.getAttribute('data-act')).toBe('editor:setClipColor')
    color!.value = '#ff0000'
    color!.dispatchEvent(new window.Event('change', { bubbles: true }))
    await settle()
    expect(ctx.saved.length).toBeGreaterThanOrEqual(3)
    const last = ctx.saved[ctx.saved.length - 1]!
    const savedText = last.clips.find(clip => clip.id === textId)!
    expect(savedText.fontSize).toBe(120)
    expect(savedText.color).toBe('#ff0000')
    expect(savedText.bold).toBe(true)
    expect(last.clips.find(clip => clip.id === textId)?.text).toBe('标题')
    // 每次提交都带 documentId 'vcedit-1'
    expect(ctx.calls.filter(call => call.action === 'save').every(call => call.documentId === 'vcedit-1')).toBe(true)
  })

  it('空轨道的「＋ 添加素材」按轨道类型添加导入素材：音频轨只加音频，视频轨只加视频/图片，绝不把视频塞进音频轨', async () => {
    // 打开一个只有图片片段、音频轨与视频轨都为空轨道的文档，让两轨都出现「＋ 添加素材」按钮
    const emptyTracksDoc = initialDocument()
    emptyTracksDoc.clips = [] as never
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: emptyTracksDoc } }
    ctx.dp.render()
    await settle()
    expect(document.querySelectorAll('.sc-clip')).toHaveLength(0)
    expect(document.querySelector('.sc-lane-add[data-track="audio-1"]')).not.toBeNull()
    expect(document.querySelector('.sc-lane-add[data-track="video-1"]')).not.toBeNull()

    // 导入一个视频和一个音频（只进左侧素材列表，不落到时间线）
    click('[data-act="editor:importMedia"]')
    const paths = document.querySelector('#dp-import-paths') as HTMLTextAreaElement | null
    expect(paths).not.toBeNull()
    paths!.value = 'C:\\media\\a.mp4\nC:\\media\\b.mp3'
    click('#dp-import-modal .actions .btn.primary')
    await settle()
    expect(document.querySelectorAll('.sc-clip')).toHaveLength(0)

    // 音频轨的「＋」：只应加 b.mp3（音频），trackId 为 audio-1
    const audioAdd = document.querySelector('.sc-lane-add[data-track="audio-1"]') as HTMLElement | null
    expect(audioAdd).not.toBeNull()
    audioAdd!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await settle()
    let last = ctx.saved[ctx.saved.length - 1]!
    expect(last.clips).toHaveLength(1)
    expect(last.clips[0]).toMatchObject({ name: 'b.mp3', kind: 'audio', trackId: 'audio-1' })

    // 视频轨的「＋」：只应加 a.mp4（视频），trackId 为 video-1
    const videoAdd = document.querySelector('.sc-lane-add[data-track="video-1"]') as HTMLElement | null
    expect(videoAdd).not.toBeNull()
    videoAdd!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await settle()
    last = ctx.saved[ctx.saved.length - 1]!
    expect(last.clips).toHaveLength(2)
    expect(last.clips.find(clip => clip.trackId === 'video-1')).toMatchObject({ name: 'a.mp4', kind: 'video' })
    // 音频轨上只有音频片段
    expect(last.clips.filter(clip => clip.trackId === 'audio-1').every(clip => clip.kind === 'audio')).toBe(true)
  })

  it('没有匹配轨道类型的导入素材时给出可操作提示，不会把视频塞进音频轨', async () => {
    const emptyTracksDoc = initialDocument()
    emptyTracksDoc.clips = [] as never
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: emptyTracksDoc } }
    ctx.dp.render()
    await settle()
    // 只导入一个视频
    click('[data-act="editor:importMedia"]')
    const paths = document.querySelector('#dp-import-paths') as HTMLTextAreaElement | null
    paths!.value = 'C:\\media\\a.mp4'
    click('#dp-import-modal .actions .btn.primary')
    await settle()
    const savedBefore = ctx.saved.length
    const audioAdd = document.querySelector('.sc-lane-add[data-track="audio-1"]') as HTMLElement | null
    expect(audioAdd).not.toBeNull()
    audioAdd!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await settle()
    // 没有新增保存（没有把视频加到音频轨）
    expect(ctx.saved.length).toBe(savedBefore)
    const errorNode = document.querySelector('.jy-ed-toast.is-error')
    expect(errorNode?.textContent).toContain('还没有可放到该轨道的导入素材')
  })
})
