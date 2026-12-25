// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 面板核心交互行为：DP.prompt 模态输入、DP.openSettings 返回视图记忆、
 * DP.askAi / DP.openAiSide 宿主消息桥、剪辑界面预览 src 转换与顶栏入口，
 * 全部通过真实面板脚本（panel/*.js）在 vm 沙箱里运行验证。
 */
const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface PromptOptions {
  title?: string
  placeholder?: string
  confirmLabel?: string
  cancelLabel?: string
  multiline?: boolean
}

interface PanelState {
  view: string
  data: unknown
  automation: Record<string, unknown>
  settingsSection?: string
  settingsReturnView?: string
  message?: unknown
}

interface PanelRuntime {
  state: PanelState
  render(): void
  api: (path: string, body?: unknown) => Promise<unknown>
  prompt(message: string, defaultValue?: string, options?: PromptOptions): Promise<string | null>
  openSettings(section?: string): void
  askAi(prompt: string, title?: string): boolean
  askAiWithPage(prompt: string, kind?: string, title?: string): boolean
  openAiSide(kind?: string, title?: string): boolean
  pickDirectory?(): Promise<string | null>
  AI_PROMPT_MESSAGE: string
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  EditorCore?: Record<string, unknown>
  EditorUI?: Record<string, unknown>
  EditorBridge?: { pending?: unknown }
  parent?: unknown
}

type ClipRecord = Record<string, unknown> & { id: string; trackId: string; startUs: number; durationUs: number }

/** 构造一份含单个视频片段的剪辑文档。 */
function videoDocument(path: string): Record<string, unknown> {
  const clip: ClipRecord = {
    id: 'clip-1',
    trackId: 'video-1',
    name: '镜头.mp4',
    path,
    kind: 'video',
    startUs: 0,
    durationUs: 6_000_000,
    trimStartUs: 0,
    speed: 1,
    volume: 1,
    text: '',
    scale: 100,
    uniformScale: true,
    positionX: 0,
    positionY: 0,
    rotation: 0,
    opacity: 1,
    stabilize: false,
  }
  return {
    id: 'vcedit-1',
    name: '7月28日',
    width: 1080,
    height: 1920,
    fps: 30,
    playheadUs: 0,
    tracks: [
      { id: 'video-1', kind: 'video', name: '视频 1', locked: false, muted: false, hidden: false },
    ],
    clips: [clip],
    createdAt: '2026-07-28T08:00:00.000Z',
    updatedAt: '2026-07-28T08:00:00.000Z',
  }
}

interface Booted {
  dp: PanelRuntime
  runtimeWindow: PanelWindow & { parent: unknown }
  posted: unknown[]
  listeners: Record<string, Array<(event: unknown) => void>>
}

function boot(options?: { standalone?: boolean }): Booted {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const posted: unknown[] = []
  const listeners: Record<string, Array<(event: unknown) => void>> = {}
  const parent = {
    postMessage(data: unknown, targetOrigin?: string) {
      posted.push({ data, targetOrigin })
    },
  }
  const runtimeWindow = {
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
  } as unknown as PanelWindow & { parent: unknown }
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
  }
  const scripts = [
    'locales.js', 'core.js', 'canvas.js', 'config.js', 'jianying.js', 'app.js',
    'editor-core.js', 'editor-ui.js', 'jianying-inspector.js', 'jianying-export.js', 'jianying-editops.js', 'editor.js', 'events.js',
  ]
  runInNewContext(scripts.map(read).join('\n;\n'), sandbox)
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  // 统一 mock 接口层，避免网络请求。
  const api = vi.fn(async () => ({}))
  dp.api = api
  return { dp, runtimeWindow, posted, listeners }
}

/** 模拟宿主发给面板的 postMessage 事件。 */
function hostMessage(booted: Booted, data: unknown): void {
  const runtimeWindow = booted.runtimeWindow as unknown as { parent: unknown }
  for (const listener of (booted.listeners.message || []).slice()) {
    listener({ origin: window.location.origin, source: runtimeWindow.parent, data })
  }
}

/** 写入剪映首页/剪辑界面需要的最小面板状态。 */
function seed(dp: PanelRuntime, nav: string): void {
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
    library: { drafts: [], trashed: [], presets: [], templates: [], customTemplates: [] },
    jy: { nav, query: '', showDeleted: false, showSearch: false, loaded: true, loading: false, view: 'grid' },
  }
}

function click(selector: string): void {
  const node = document.querySelector(selector) as HTMLElement | null
  if (!node) throw new Error('missing ' + selector)
  node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

describe('DP.prompt 模态输入弹窗', () => {
  let dp: PanelRuntime

  beforeEach(() => {
    dp = boot().dp
  })

  it('基本输入：输入框带默认值，确认后解析为输入文本并移除弹窗', async () => {
    const pending = dp.prompt('请输入草稿名称', '默认名字', { title: '重命名' })
    const modal = document.getElementById('dp-prompt-modal')
    expect(modal).not.toBeNull()
    expect(modal?.classList.contains('modal-mask')).toBe(true)
    expect(modal?.querySelector('.modal.dp-prompt-dialog')).not.toBeNull()
    const input = modal?.querySelector('.dp-prompt-input') as HTMLInputElement | null
    expect(input).not.toBeNull()
    expect(input?.tagName).toBe('INPUT')
    expect(input?.value).toBe('默认名字')
    expect(modal?.querySelector('.actions .btn.primary')).not.toBeNull()
    input!.value = '新名字'
    const confirm = modal?.querySelector('.actions .btn.primary') as HTMLElement
    confirm.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    expect(await pending).toBe('新名字')
    expect(document.getElementById('dp-prompt-modal')).toBeNull()
  })

  it('取消按钮：点击非 primary 按钮解析为 null 并移除弹窗', async () => {
    const pending = dp.prompt('请输入草稿名称', '默认名字')
    const cancel = document.querySelector('#dp-prompt-modal .actions .btn:not(.primary)') as HTMLElement | null
    expect(cancel).not.toBeNull()
    cancel!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    expect(await pending).toBeNull()
    expect(document.getElementById('dp-prompt-modal')).toBeNull()
  })

  it('Escape 键：解析为 null 并移除弹窗', async () => {
    const pending = dp.prompt('请输入草稿名称', '默认名字')
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }))
    expect(await pending).toBeNull()
    expect(document.getElementById('dp-prompt-modal')).toBeNull()
  })

  it('multiline 选项：输入控件渲染为 textarea', async () => {
    const pending = dp.prompt('请输入多行文本', '第一行', { multiline: true })
    const input = document.querySelector('#dp-prompt-modal .dp-prompt-input')
    expect(input).not.toBeNull()
    expect(input?.tagName).toBe('TEXTAREA')
    ;(input as HTMLTextAreaElement).value = '第一行\n第二行'
    click('#dp-prompt-modal .actions .btn.primary')
    expect(await pending).toBe('第一行\n第二行')
  })

  it('点击遮罩背景（target 为 mask 本身）：解析为 null 并移除弹窗', async () => {
    const pending = dp.prompt('请输入草稿名称', '默认名字')
    const mask = document.getElementById('dp-prompt-modal') as HTMLElement
    mask.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    expect(await pending).toBeNull()
    expect(document.getElementById('dp-prompt-modal')).toBeNull()
  })

  it('点击弹窗内部不会关闭弹窗，确认仍可正常工作', async () => {
    const pending = dp.prompt('请输入草稿名称', '默认名字')
    const dialog = document.querySelector('#dp-prompt-modal .modal.dp-prompt-dialog') as HTMLElement
    dialog.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    expect(document.getElementById('dp-prompt-modal')).not.toBeNull()
    click('#dp-prompt-modal .actions .btn.primary')
    expect(await pending).toBe('默认名字')
  })
})

describe('DP.openSettings 记忆返回视图', () => {
  let dp: PanelRuntime

  beforeEach(() => {
    dp = boot().dp
    seed(dp, 'home')
  })

  it('从 aipddcut-ai 打开设置：切到 settings 并记录返回视图与分区', () => {
    dp.state.view = 'aipddcut-ai'
    dp.openSettings('production')
    expect(dp.state.view).toBe('settings')
    expect(dp.state.settingsReturnView).toBe('aipddcut-ai')
    expect(dp.state.settingsSection).toBe('production')
  })

  it('已在 settings 下再次调用不会覆盖 settingsReturnView，只切换分区', () => {
    dp.state.view = 'aipddcut-ai'
    dp.openSettings('production')
    expect(dp.state.settingsReturnView).toBe('aipddcut-ai')
    dp.openSettings('assets')
    expect(dp.state.view).toBe('settings')
    expect(dp.state.settingsReturnView).toBe('aipddcut-ai')
    expect(dp.state.settingsSection).toBe('assets')
  })
})

describe('DP.askAi / DP.openAiSide 宿主消息桥', () => {
  it('有宿主时 askAi 发送 AI 提示词消息并返回 true', () => {
    const booted = boot()
    const dp = booted.dp
    expect(dp.AI_PROMPT_MESSAGE).toBe('awbotdsh-media:ai-prompt')
    expect(dp.askAi('你好', '标题')).toBe(true)
    const messages = booted.posted.map(item => (item as { data: Record<string, unknown> }).data)
    expect(messages).toContainEqual({ type: 'awbotdsh-media:ai-prompt', prompt: '你好', title: '标题' })
  })

  it('空提示（纯空白）返回 false 且不发送消息', () => {
    const booted = boot()
    const dp = booted.dp
    const before = booted.posted.length
    expect(dp.askAi('   ')).toBe(false)
    expect(booted.posted.length).toBe(before)
  })

  it('openAiSide 发送打开 AI 右栏消息并返回 true', () => {
    const booted = boot()
    const dp = booted.dp
    expect(dp.openAiSide('media-aipddcut', 'AI Agent')).toBe(true)
    const messages = booted.posted.map(item => (item as { data: Record<string, unknown> }).data)
    expect(messages).toContainEqual({ type: 'awbotdsh-ai-surface:open', kind: 'media-aipddcut', title: 'AI Agent' })
  })

  it('askAiWithPage 先请求打开 AI 右栏再发送提示词，空提示不发送', () => {
    const booted = boot()
    const dp = booted.dp
    const before = booted.posted.length
    expect(dp.askAiWithPage('帮我剪辑', 'media-aipddcut', 'AI 剪映')).toBe(true)
    const messages = booted.posted.slice(before).map(item => (item as { data: Record<string, unknown> }).data)
    expect(messages).toEqual([
      { type: 'awbotdsh-ai-surface:open', kind: 'media-aipddcut', title: 'AI 剪映' },
      { type: 'awbotdsh-media:ai-prompt', prompt: '帮我剪辑', title: 'AI 剪映' },
    ])
    const after = booted.posted.length
    expect(dp.askAiWithPage('  ', 'media-aipddcut', 'AI 剪映')).toBe(false)
    expect(booted.posted.length).toBe(after)
  })

  it('独立打开（window.parent === window）时 askAi 返回 false 且不发送消息', () => {
    const booted = boot({ standalone: true })
    const dp = booted.dp
    const before = booted.posted.length
    expect(dp.askAi('你好', '标题')).toBe(false)
    expect(booted.posted.length).toBe(before)
  })
})

describe('剪辑界面预览 src 与顶栏入口', () => {
  it('本机绝对路径的片段通过媒体接口代理预览，http 链接原样使用', async () => {
    const booted = boot()
    const dp = booted.dp
    seed(dp, 'editor')
    const localPath = 'C:\\media\\a.mp4'
    booted.runtimeWindow.EditorBridge = { pending: { type: 'open', document: videoDocument(localPath) } }
    dp.render()
    await flush()
    const video = document.querySelector('#sc-preview-video')
    expect(video).not.toBeNull()
    expect(video?.getAttribute('src')).toBe('/api/drama/aipddcut/editor/media?path=' + encodeURIComponent(localPath))

    const remotePath = 'https://example.com/a.mp4'
    booted.runtimeWindow.EditorBridge = { pending: { type: 'open', document: videoDocument(remotePath) } }
    dp.render()
    await flush()
    const remoteVideo = document.querySelector('#sc-preview-video')
    expect(remoteVideo).not.toBeNull()
    expect(remoteVideo?.getAttribute('src')).toBe(remotePath)
  })

  it('顶栏设置按钮进入剪映外壳内的设置子页，并可从子页进入统一创作设置页', async () => {
    const booted = boot()
    const dp = booted.dp
    seed(dp, 'editor')
    booted.runtimeWindow.EditorBridge = { pending: { type: 'open', document: videoDocument('C:\\media\\a.mp4') } }
    dp.render()
    await flush()
    expect(document.querySelector('.jy-ed-topbar-right [data-act="editor:openSettings"]')).not.toBeNull()
    click('.jy-ed-topbar-right [data-act="editor:openSettings"]')
    await flush()
    expect((dp.state.automation.jy as Record<string, unknown>).nav).toBe('settings')
    expect(document.querySelector('.jy-app[data-jy-nav="settings"]')).not.toBeNull()
    expect(document.querySelector('#jy-set-aipddcut-dir')).not.toBeNull()
    expect(document.querySelector('#jy-set-aspect')).not.toBeNull()
    // 子页里「更多创作设置」调用 DP.openSettings，进入统一设置页并记录返回视图
    click('[data-jy="open-creation-settings"]')
    await flush()
    expect(dp.state.view).toBe('settings')
    expect(dp.state.settingsReturnView).toBe('aipddcut-ai')
    expect(dp.state.settingsSection).toBe('production')
  })

  it('顶栏「回到创作首页」回到剪映首页（nav=home）', async () => {
    const booted = boot()
    const dp = booted.dp
    seed(dp, 'editor')
    booted.runtimeWindow.EditorBridge = { pending: { type: 'open', document: videoDocument('C:\\media\\a.mp4') } }
    dp.render()
    await flush()
    expect(document.querySelector('.jy-ed-topbar-right [data-act="editor:backHome"]')).not.toBeNull()
    click('.jy-ed-topbar-right [data-act="editor:backHome"]')
    await flush()
    expect((dp.state.automation.jy as Record<string, unknown>).nav).toBe('home')
  })

  it('剪辑草稿目录：点击「文件夹选择」向宿主请求目录，宿主回传后回填输入框（也可手动输入）', async () => {
    const booted = boot()
    const dp = booted.dp
    seed(dp, 'settings')
    dp.render()
    await flush()
    const input = document.querySelector('#jy-set-aipddcut-dir') as HTMLInputElement | null
    expect(input).not.toBeNull()
    expect(document.querySelector('[data-jy="pick-aipddcut-dir"]')?.textContent).toBe('文件夹选择')
    // 手动输入路径
    input!.value = 'D:/manual/drafts'
    expect(input!.value).toBe('D:/manual/drafts')
    // 点击按钮：面板向宿主发送 pick-directory 请求
    const before = booted.posted.length
    click('[data-jy="pick-aipddcut-dir"]')
    const sent = booted.posted.slice(before).map(item => (item as { data: Record<string, unknown> }).data)
    expect(sent).toContainEqual({ type: 'awbotdsh-media:pick-directory' })
    // 宿主回传选中的目录，输入框被回填
    hostMessage(booted, { type: 'awbotdsh-media:picked-directory', path: 'E:/picked/drafts' })
    await flush()
    expect((document.querySelector('#jy-set-aipddcut-dir') as HTMLInputElement).value).toBe('E:/picked/drafts')
    // 取消（空串）时不覆盖已有输入
    click('[data-jy="pick-aipddcut-dir"]')
    hostMessage(booted, { type: 'awbotdsh-media:picked-directory', path: '' })
    await flush()
    expect((document.querySelector('#jy-set-aipddcut-dir') as HTMLInputElement).value).toBe('E:/picked/drafts')
  })

  it('统一设置页的剪辑草稿目录也有「文件夹选择」按钮，选择后回填输入框', async () => {
    const booted = boot()
    const dp = booted.dp
    seed(dp, 'home')
    dp.state.view = 'settings'
    dp.render()
    await flush()
    const input = document.querySelector('#set-aipddcut-dir') as HTMLInputElement | null
    expect(input).not.toBeNull()
    const pick = document.querySelector('[data-act="pick-aipddcut-dir"]') as HTMLElement | null
    expect(pick).not.toBeNull()
    expect(pick?.textContent).toBe('文件夹选择')
    pick!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    const sent = booted.posted.map(item => (item as { data: Record<string, unknown> }).data)
    expect(sent).toContainEqual({ type: 'awbotdsh-media:pick-directory' })
    hostMessage(booted, { type: 'awbotdsh-media:picked-directory', path: 'E:/unified/drafts' })
    await flush()
    expect((document.querySelector('#set-aipddcut-dir') as HTMLInputElement).value).toBe('E:/unified/drafts')
  })

  it('独立浏览器打开（没有宿主）时 pickDirectory 返回 null，不影响手动输入', async () => {
    const booted = boot({ standalone: true })
    await expect(booted.dp.pickDirectory?.()).resolves.toBeNull()
  })

  it('顶栏 AI Agent 按钮通过 ai-surface 协议请求打开右栏三栏', async () => {
    const booted = boot()
    const dp = booted.dp
    seed(dp, 'editor')
    booted.runtimeWindow.EditorBridge = { pending: { type: 'open', document: videoDocument('C:\\media\\a.mp4') } }
    dp.render()
    await flush()
    const aiButton = document.querySelector('.jy-ed-topbar-right [data-act="editor:openAiAgent"]')
    expect(aiButton).not.toBeNull()
    // 剪辑界面顶栏的 AI Agent 按钮同时显示图标与文字标签，与其他页面的入口一致
    expect(aiButton?.textContent).toContain('AI Agent')
    click('.jy-ed-topbar-right [data-act="editor:openAiAgent"]')
    await flush()
    const messages = booted.posted.map(item => (item as { data: Record<string, unknown> }).data)
    expect(messages).toContainEqual(expect.objectContaining({ type: 'awbotdsh-ai-surface:open', kind: 'media-aipddcut' }))
  })
})
