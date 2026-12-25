// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface PanelState {
  view: string
  data: unknown
  automation: Record<string, unknown>
  settingsSection: string
  message?: unknown
}

interface PanelRuntime {
  state: PanelState
  render(): void
  renderView(root: HTMLElement, id: string): boolean
  api: (path: string, body?: unknown) => Promise<unknown>
  prompt: (message: string, defaultValue?: string, options?: Record<string, unknown>) => Promise<string | null>
  askAi?: (prompt: string, title?: string) => boolean
  VIEW_EXTENSIONS: Record<string, { render: () => string; mount: ((root: HTMLElement) => void) | null }>
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  EditorCore?: Record<string, unknown>
  EditorUI?: Record<string, unknown>
  EditorBridge?: { pending?: unknown }
  parent?: unknown
}

function boot(options?: { standalone?: boolean }): {
  dp: PanelRuntime
  runtimeWindow: PanelWindow
  posted: unknown[]
} {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const listeners: Record<string, Array<(event: unknown) => void>> = {}
  const posted: unknown[] = []
  const parent = {
    postMessage(data: unknown, targetOrigin?: string) {
      posted.push({ data, targetOrigin })
    },
  }
  const runtimeWindow: PanelWindow & Record<string, unknown> = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      listeners[type] = (listeners[type] || []).concat([listener])
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      listeners[type] = (listeners[type] || []).filter(item => item !== listener)
    },
    postMessage(data: unknown, targetOrigin?: string) {
      posted.push({ data, targetOrigin })
    },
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
  runtimeWindow.parent = options?.standalone ? runtimeWindow : parent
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
    URLSearchParams,
  }
  const scripts = [
    'locales.js', 'core.js', 'canvas.js', 'config.js', 'jianying.js', 'app.js',
    'editor-core.js', 'editor-ui.js', 'jianying-inspector.js', 'jianying-export.js', 'jianying-editops.js', 'editor.js', 'events.js',
  ]
  runInNewContext(scripts.map(read).join('\n;\n'), sandbox)
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  dp.api = vi.fn(async () => ({}))
  return { dp, runtimeWindow, posted }
}

function seed(dp: PanelRuntime): void {
  dp.state.view = 'aipddcut-ai'
  dp.state.data = {
    settings: { workspaceDir: '/tmp/workspace', aipddcutDir: '', aspectRatio: '9:16' },
    projects: [],
    jobs: [],
  }
  dp.state.automation = {
    tab: 'library',
    mode: '',
    templateId: '',
    customTemplateId: '',
    templateType: 'voiceover',
    templateName: '',
    libraryFilter: 'all',
    libraryCategory: '',
    brief: '',
    media: '',
    aspect: '',
    style: 'voiceover',
    duration: '30',
    plan: null,
    automationId: '',
    record: null,
    error: '',
    busy: false,
    libraryErrors: {},
    automations: [],
    automationsLoading: false,
    presetApplyId: '',
    library: {
      drafts: [
        { id: '7月28日', name: '7月28日', dir: '/tmp/drafts/7月28日', width: 1080, height: 1920, durationUs: 6_140_000, trackCount: 2, materialCount: 3, cover: '', updatedAt: '2026-07-28T08:00:00.000Z', sizeBytes: 1_258_291, issues: [] },
        { id: '门店引流', name: '门店引流', dir: '/tmp/drafts/门店引流', width: 1080, height: 1920, durationUs: 15_000_000, trackCount: 3, materialCount: 8, cover: '', updatedAt: '2026-07-20T08:00:00.000Z', sizeBytes: 3_400_000, issues: [] },
      ],
      trashed: [{ id: '旧草稿', name: '旧草稿', deletedAt: '2026-07-29T08:00:00.000Z' }],
      presets: [
        {
          id: 'preset-builtin', name: '开场字卡', description: '开场结构', category: '开场',
          durationUs: 4_000_000, itemCount: 3, placeholderCount: 2,
          placeholders: ['text1', 'image1'], updatedAt: '2026-12-14T00:00:00.000Z', builtin: true,
        },
      ],
      templates: [
        {
          id: 'koubo-three-act', name: '口播三幕', tagline: '开场钩子', description: '口播结构',
          category: '口播', aspect: '9:16', style: 'voiceover', targetDurationSec: 30, accent: '#E33E3E',
          structure: ['开场', '三点', '行动号召'], tips: ['短句'], placeholders: ['主题', '卖点'],
          exampleBrief: '介绍保温杯', source: 'featured',
        },
      ],
      customTemplates: [
        {
          id: 'custom-1', name: '门店口播', type: 'voiceover', style: 'voiceover', aspect: '9:16',
          targetDurationSec: 45, description: '门店引流口播', brief: '介绍门店活动', mediaHint: '',
          source: 'custom', createdAt: '2026-12-14T00:00:00.000Z', updatedAt: '2026-12-14T00:00:00.000Z',
        },
      ],
    },
    jy: { nav: 'home', query: '', showDeleted: false, showSearch: false, loaded: true, loading: false },
  }
}

function click(selector: string): void {
  const button = document.querySelector(selector) as HTMLElement | null
  if (!button) throw new Error('missing ' + selector)
  button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

function html(): string {
  return document.getElementById('app')?.innerHTML || ''
}

describe('剪映风格草稿管理首页', () => {
  let booted: { dp: PanelRuntime; runtimeWindow: PanelWindow; posted: unknown[] }

  beforeEach(() => {
    booted = boot()
    seed(booted.dp)
  })

  it('默认渲染剪映草稿箱：无剪映 logo、无快捷卡片，保留侧栏导航、开始创作与草稿网格', () => {
    booted.dp.render()
    const body = html()
    expect(body).toContain('class="jy-app"')
    expect(body).toContain('jy-sidebar')
    // 不再渲染剪映 logo 与品牌名
    expect(body).not.toContain('jy-brand')
    expect(body).not.toContain('jy-brand-logo')
    expect(body).not.toContain('jy-brand-name')
    // 不再渲染四张快捷卡片
    expect(body).not.toContain('jy-shortcuts')
    expect(body).not.toContain('jy-shortcut')
    for (const label of ['视频翻译', '图文成片', '智能裁剪', '创作脚本']) expect(body).not.toContain(label)
    for (const label of ['草稿箱', '模板', '开始创作']) expect(body).toContain(label)
    expect(body).not.toContain('>首页<')
    expect(body).toContain('草稿 (2)')
    expect(body).toContain('7月28日')
    expect(body).toContain('1.2M | 00:06')
    expect(body).toContain('门店引流')
    expect(body).toContain('3.2M | 00:15')
    expect(body).toContain('最近删除')
    expect(body).not.toContain('data-tab="create"')
  })

  it('侧栏只保留草稿箱与模板，不再有登录账户、我的云空间、热门活动和底部活动 banner', () => {
    booted.dp.render()
    const body = html()
    const navLabels = [...document.querySelectorAll('.jy-nav .jy-nav-item .jy-nav-label')].map(node => node.textContent)
    expect(navLabels).toEqual(['草稿箱', '模板'])
    for (const label of ['登录账户', '开通会员得 100GB 云空间', '我的云空间', '热门活动']) expect(body).not.toContain(label)
    expect(body).not.toContain('data-jy="account"')
    expect(body).not.toContain('data-nav="cloud"')
    expect(body).not.toContain('data-nav="hot"')
    expect(document.querySelectorAll('.jy-account')).toHaveLength(0)
    // 底部活动 banner（「寻找灵感大神」）已移除，不再渲染，也不再保留对应样式钩子
    expect(document.querySelector('.jy-sidebar .jy-banner')).toBeNull()
    expect(body).not.toContain('寻找灵感大神')
    expect(body).not.toContain('分享创意视频，领现金激励')
    expect(document.querySelectorAll('.jy-back-home')).toHaveLength(0)
  })

  it('顶栏包含返回创作首页、AI Agent 与剪映自动化设置，不再有教程、反馈、窗口按钮；返回按钮回到创作首页', () => {
    booted.dp.render()
    click('[data-jy="nav"][data-nav="templates"]')
    const body = html()
    const back = document.querySelector('.jy-topbar [data-jy="back-creation-home"]')
    expect(back).not.toBeNull()
    expect(back?.textContent).toBe('返回创作首页')
    expect(document.querySelector('.jy-topbar [data-jy="settings"]')).not.toBeNull()
    for (const act of ['tutorial', 'feedback', 'winMin', 'winMax', 'winClose']) {
      expect(document.querySelector('[data-jy="' + act + '"]'), act).toBeNull()
    }
    for (const label of ['教程', '反馈', '最小化', '最大化']) expect(body).not.toContain(label)
    // 非草稿箱子页的侧栏仍有「返回草稿箱」，点击侧栏按钮回到草稿箱
    expect(document.querySelectorAll('.jy-back-home')).toHaveLength(1)
    expect(document.querySelector('.jy-back-home')?.textContent).toBe('返回草稿箱')
    ;(back as HTMLElement).dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    expect(booted.dp.state.view).toBe('home')
    expect(document.querySelector('.jy-app')).toBeNull()
    expect(document.querySelector('[data-jy="nav"][data-nav="home"] .jy-nav-label')).toBeNull()
    // 重新进入剪映首页时，草稿箱导航项仍叫「草稿箱」
    booted.dp.state.view = 'aipddcut-ai'
    booted.dp.render()
    expect(document.querySelector('[data-jy="nav"][data-nav="home"] .jy-nav-label')?.textContent).toBe('草稿箱')
  })

  it('「最近删除」展开可恢复/彻底删除，操作走 /aipddcut/drafts', async () => {
    booted.dp.render()
    click('[data-jy="deleted-toggle"]')
    expect(html()).toContain('旧草稿')
    const api = booted.dp.api as unknown as ReturnType<typeof vi.fn>
    api.mockResolvedValueOnce({ ok: true, draft: { id: '旧草稿', name: '旧草稿' } })
    click('[data-jy="restore"]')
    await vi.waitFor(() => expect(api).toHaveBeenCalledWith('/aipddcut/drafts', { action: 'restore', id: '旧草稿' }))
  })

  it('草稿重命名使用 DP.prompt 模态输入（不再调用原生 window.prompt）', async () => {
    booted.dp.render()
    const nativePrompt = vi.fn(() => '不应调用')
    ;(booted.runtimeWindow as unknown as { prompt: () => string }).prompt = nativePrompt
    const api = booted.dp.api as unknown as ReturnType<typeof vi.fn>
    api.mockResolvedValueOnce({ ok: true })
    click('[data-jy="draft-rename"]')
    expect(nativePrompt).not.toHaveBeenCalled()
    const modal = document.getElementById('dp-prompt-modal')
    expect(modal).not.toBeNull()
    const input = modal?.querySelector('.dp-prompt-input') as HTMLInputElement | null
    expect(input?.value).toBe('7月28日')
    if (!input) throw new Error('missing prompt input')
    input.value = '新名称'
    const confirm = modal?.querySelector('.btn.primary') as HTMLButtonElement
    confirm.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await vi.waitFor(() => expect(api).toHaveBeenCalledWith('/aipddcut/drafts', { action: 'rename', id: '7月28日', name: '新名称' }))
  })

  it('搜索框按名称过滤草稿且不重建输入框', () => {
    booted.dp.render()
    click('[data-jy="search-toggle"]')
    const input = document.querySelector('[data-jy="search-input"]') as HTMLInputElement
    input.value = '门店'
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    const names = [...document.querySelectorAll('.jy-draft-name')].map(node => node.textContent)
    expect(names).toEqual(['门店引流'])
    // 输入框仍在原处，焦点与输入值不丢。
    expect(document.querySelector('[data-jy="search-input"]')).toBe(input)
  })

  it('点击草稿卡片调用 fromDraft 并进入剪辑界面', async () => {
    booted.dp.render()
    const api = booted.dp.api as unknown as ReturnType<typeof vi.fn>
    api.mockImplementationOnce(async (_path: string, body: Record<string, unknown>) => {
      expect(body).toEqual({ action: 'fromDraft', draftId: '7月28日' })
      return {
        ok: true,
        document: {
          id: 'vcedit-1', name: '7月28日', width: 1080, height: 1920, fps: 30, playheadUs: 0,
          tracks: [{ id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false }],
          clips: [],
        },
      }
    })
    click('.jy-draft-cover-btn')
    await vi.waitFor(() => expect(booted.dp.state.automation.jy && (booted.dp.state.automation.jy as Record<string, unknown>).nav).toBe('editor'))
    booted.dp.render()
    expect(html()).toContain('class="jy-ed-root"')
    expect(html()).toContain('id="sc-view-root"')
  })

  it('模板页签在剪映外壳内复用模板库内容，且有且只有一个「创建模板」入口', () => {
    booted.dp.render()
    click('[data-jy="nav"][data-nav="templates"]')
    const body = html()
    expect(body).toContain('jy-subtabs')
    expect(body).toContain('模板库')
    expect(body).toContain('创建模板')
    expect(document.querySelectorAll('[data-act="vc-template-create"]')).toHaveLength(1)
    // 旧库已经渲染了创建模板按钮，不再额外生成重复入口
    expect(document.querySelectorAll('[data-jy="create-template"]')).toHaveLength(0)
    expect(body).toContain('口播三幕')
    expect(body).toContain('门店口播')
  })

  it('模板子页点击「创建模板」进入创建表单（模板名称、主题、类型等字段）', () => {
    booted.dp.render()
    click('[data-jy="nav"][data-nav="templates"]')
    click('[data-act="vc-template-create"]')
    expect(booted.dp.state.automation.mode).toBe('create')
    expect(booted.dp.state.automation.tab).toBe('library')
    const body = html()
    expect(body).toContain('id="vcai-template-name"')
    expect(body).toContain('id="vcai-brief"')
    expect(body).toContain('data-act="vc-template-type" data-type="voiceover"')
    expect(body).toContain('data-act="vc-template-type" data-type="storyboard"')
    expect(body).toContain('data-act="vc-template-type" data-type="montage"')
    expect(body).toContain('data-act="vc-back-library"')
    expect(body).toContain('创建模板')
    // 进入创建表单后模板列表不再显示，避免重复按钮
    expect(document.querySelectorAll('[data-act="vc-template-create"]')).toHaveLength(0)
    // 返回模板库退出创建模式
    click('[data-act="vc-back-library"]')
    expect(booted.dp.state.automation.mode).toBe('')
    expect(html()).toContain('口播三幕')
  })

  it('模板子页点击「使用模板」不再进入旧表单，而是通过 window.parent.postMessage 调用 AI Agent 并携带模板信息', () => {
    booted.dp.render()
    click('[data-jy="nav"][data-nav="templates"]')
    click('[data-act="vc-template-use"][data-template="koubo-three-act"]')
    expect(booted.dp.state.automation.mode).toBe('')
    expect(booted.dp.state.automation.templateId).toBe('')
    expect(html()).not.toContain('id="vcai-brief"')
    const messages = booted.posted.map(item => (item as { data: Record<string, unknown> }).data)
    const ai = messages.find(item => item.type === 'awbotdsh-media:ai-prompt')
    expect(ai).toEqual({
      type: 'awbotdsh-media:ai-prompt',
      prompt: expect.stringContaining('口播三幕'),
      title: 'AI 剪映自动化',
    })
    expect(String(ai?.prompt)).toContain('开场 → 三点 → 行动号召')
    expect(String(ai?.prompt)).toContain('主题、卖点')
    expect(String(ai?.prompt)).toContain('口播模板')
  })

  it('模板子页点击「使用自建模板」同样调用 AI Agent 并带上口播稿', () => {
    booted.dp.render()
    click('[data-jy="nav"][data-nav="templates"]')
    click('[data-act="vc-custom-use"][data-template="custom-1"]')
    const messages = booted.posted.map(item => (item as { data: Record<string, unknown> }).data)
    const ai = messages.find(item => item.type === 'awbotdsh-media:ai-prompt')
    expect(ai).toEqual({
      type: 'awbotdsh-media:ai-prompt',
      prompt: expect.stringContaining('门店口播'),
      title: 'AI 剪映自动化',
    })
    expect(String(ai?.prompt)).toContain('介绍门店活动')
    expect(String(ai?.prompt)).toContain('45 秒')
  })

  it('独立浏览器打开（window.parent === window）点击「使用模板」给出提示而不是抛错', () => {
    const standalone = boot({ standalone: true })
    seed(standalone.dp)
    standalone.dp.render()
    click('[data-jy="nav"][data-nav="templates"]')
    const before = standalone.posted.length
    expect(() => click('[data-act="vc-template-use"][data-template="koubo-three-act"]')).not.toThrow()
    // 独立打开时没有宿主，不会投递任何 AI 提示词消息（面板启动时的 ready 等消息不算）。
    const sent = standalone.posted.slice(before).map(item => (item as { data: Record<string, unknown> }).data)
    expect(sent.some(item => item.type === 'awbotdsh-media:ai-prompt')).toBe(false)
    const message = standalone.dp.state.message as { key?: string } | undefined
    expect(message?.key).toBe('jy.aiNeedHost')
    expect(html()).toContain('jy-toast')
    expect(html()).toContain('当前不在客户端内')
  })

  it('模板子页「刷新」按钮仍走旧模板库刷新（加载模板库）', async () => {
    booted.dp.render()
    click('[data-jy="nav"][data-nav="templates"]')
    const api = booted.dp.api as unknown as ReturnType<typeof vi.fn>
    api.mockResolvedValueOnce({ drafts: [], trashed: [], presets: [], templates: [], customTemplates: [] })
    click('[data-act="vc-library-refresh"]')
    await vi.waitFor(() => expect(api).toHaveBeenCalledWith('/aipddcut/library'))
  })

  it('模板子页的「视频剪辑」子标签进入剪辑界面并准备新文档', () => {
    booted.dp.render()
    click('[data-jy="nav"][data-nav="templates"]')
    // 记录 renderView 挂载前的 bridge 请求（editor.js 的 mount 会消费掉 pending）
    let pendingBeforeMount: unknown = undefined
    const originalRenderView = booted.dp.renderView
    booted.dp.renderView = (root: HTMLElement, id: string): boolean => {
      pendingBeforeMount = booted.runtimeWindow.EditorBridge?.pending
      return originalRenderView.call(booted.dp, root, id)
    }
    click('[data-jy="nav"][data-nav="editor"]')
    expect((booted.dp.state.automation.jy as Record<string, unknown>).nav).toBe('editor')
    expect(pendingBeforeMount).toEqual({ type: 'new' })
    expect(html()).toContain('class="jy-ed-root"')
    expect(html()).toContain('id="sc-view-root"')
  })

  it('草稿箱顶栏有 AI Agent 按钮，点击按 ai-surface 协议请求宿主打开右侧三栏', () => {
    booted.dp.render()
    const button = document.querySelector('.jy-topbar [data-jy="ai-agent"]')
    expect(button).not.toBeNull()
    expect(button?.textContent).toContain('AI Agent')
    const before = booted.posted.length
    click('.jy-topbar [data-jy="ai-agent"]')
    const messages = booted.posted.slice(before).map(item => (item as { data: Record<string, unknown> }).data)
    expect(messages).toContainEqual({ type: 'awbotdsh-ai-surface:open', kind: 'media-aipddcut', title: 'AI 剪映自动化' })
  })

  it('模板、预设、剪映自动化设置与创建模板页都有同一个 AI Agent 按钮，点击都能请求打开三栏', () => {
    booted.dp.render()
    const pages: Array<[string, () => void]> = [
      ['模板库', () => { click('[data-jy="nav"][data-nav="templates"]') }],
      ['预设库', () => { click('[data-jy="nav"][data-nav="presets"]') }],
      ['创建模板表单', () => { click('[data-jy="nav"][data-nav="templates"]'); click('[data-act="vc-template-create"]') }],
      ['剪映自动化设置', () => { click('[data-jy="settings"]') }],
    ]
    for (const [name, open] of pages) {
      open()
      const button = document.querySelector('.jy-topbar [data-jy="ai-agent"]')
      expect(button, name).not.toBeNull()
      expect(button?.textContent, name).toContain('AI Agent')
      const before = booted.posted.length
      button!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      const messages = booted.posted.slice(before).map(item => (item as { data: Record<string, unknown> }).data)
      expect(messages, name).toContainEqual({ type: 'awbotdsh-ai-surface:open', kind: 'media-aipddcut', title: 'AI 剪映自动化' })
    }
  })

  it('独立浏览器打开（window.parent === window）点击 AI Agent 给出提示而不是抛错', () => {
    const standalone = boot({ standalone: true })
    seed(standalone.dp)
    standalone.dp.render()
    const before = standalone.posted.length
    expect(() => { click('.jy-topbar [data-jy="ai-agent"]') }).not.toThrow()
    expect(standalone.posted.length).toBe(before)
    const message = standalone.dp.state.message as { key?: string } | undefined
    expect(message?.key).toBe('jy.aiNeedHost')
    expect(html()).toContain('当前不在客户端内')
  })

  it('在 AI Agent 右栏（?aiSurface=side）打开时按钮保持显示并标记为当前状态', () => {
    window.history.replaceState({}, '', '/?aiSurface=side')
    try {
      booted.dp.render()
      const button = document.querySelector('.jy-topbar [data-jy="ai-agent"]')
      expect(button).not.toBeNull()
      expect(button?.getAttribute('aria-pressed')).toBe('true')
      expect(button?.classList.contains('is-on')).toBe(true)
      expect(button?.getAttribute('title')).toBe('这一页已由右侧的 AI Agent 处理；点按钮可切回')
    } finally {
      window.history.replaceState({}, '', '/')
    }
  })

})
