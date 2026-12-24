// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 剪映风格剪辑界面（panel/editor.js + editor-ui.js）在真实面板脚本下的行为：
 * 打开草稿进入剪辑界面、选中片段切换音频/视频属性面板、属性修改写入文档并保存。
 */
const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface PanelRuntime {
  state: { view: string; data: unknown; automation: Record<string, unknown> }
  render(): void
  api: (path: string, body?: unknown) => Promise<unknown>
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  EditorCore?: Record<string, unknown>
  EditorUI?: Record<string, unknown>
  EditorBridge?: { pending?: unknown }
}

const mockDocument = {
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
    { id: 'clip-2', trackId: 'audio-1', name: '配音.mp3', path: '/tmp/audio.mp3', kind: 'audio', startUs: 0, durationUs: 6_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', fadeInUs: 0, fadeOutUs: 0, loudnessNormalize: false, voiceBeautify: false, audioTranslate: false },
  ],
  createdAt: '2026-07-28T08:00:00.000Z',
  updatedAt: '2026-07-28T08:00:00.000Z',
}

interface Booted {
  dp: PanelRuntime
  runtimeWindow: PanelWindow
  api: ReturnType<typeof vi.fn>
  /** 最近一次 /aipddcut/editor save 提交的文档。 */
  lastSaved: () => { clips: Array<Record<string, unknown>>; tracks: Array<Record<string, unknown>> }
}

function boot(): Booted {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const runtimeWindow: PanelWindow & Record<string, unknown> = {
    addEventListener() {},
    removeEventListener() {},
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
    'editor-core.js', 'editor-ui.js', 'jianying-inspector.js', 'jianying-export.js', 'jianying-editops.js', 'editor.js', 'events.js',
  ]
  runInNewContext(scripts.map(read).join('\n;\n'), sandbox)
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  const library = {
    drafts: [
      { id: '7月28日', name: '7月28日', dir: '/tmp/7月28日', width: 1080, height: 1920, durationUs: 6_000_000, updatedAt: '2026-07-28T00:00:00.000Z', sizeBytes: 1200000, issues: [] },
      { id: '门店引流', name: '门店引流', dir: '/tmp/门店引流', width: 1080, height: 1920, durationUs: 9_000_000, updatedAt: '2026-07-20T00:00:00.000Z', sizeBytes: 3400000, issues: [] },
    ],
    trashed: [{ id: '旧草稿', name: '旧草稿', deletedAt: '2026-07-29T00:00:00.000Z' }],
    presets: [], templates: [], customTemplates: [], errors: {},
  }
  const api = vi.fn(async (path: string, body?: unknown) => {
    const payload = body as Record<string, any> | undefined
    if (path === '/aipddcut/library') return library
    if (path === '/aipddcut/editor') {
      if (payload && payload.action === 'list') return { documents: [] }
      if (payload && payload.action === 'fromDraft') return { ok: true, document: mockDocument }
      if (payload && payload.action === 'save') return { ok: true, document: { ...(payload.document as object), id: 'vcedit-1' } }
      if (payload && payload.action === 'create') return { ok: true, document: { id: 'vcedit-1' } }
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
    jy: { nav: 'editor', query: '', showDeleted: false, showSearch: false, loaded: true, loading: false },
  }
  const lastSaved = () => {
    const calls = api.mock.calls.filter(call => call[0] === '/aipddcut/editor' && (call[1] as { action?: string } | undefined)?.action === 'save')
    const last = calls[calls.length - 1]
    if (!last) throw new Error('no save call yet')
    return (last[1] as { document: { clips: Array<Record<string, unknown>>; tracks: Array<Record<string, unknown>> } }).document
  }
  return { dp, runtimeWindow, api, lastSaved }
}

function html(): string {
  return document.getElementById('app')?.innerHTML || ''
}

function click(selector: string): void {
  const node = document.querySelector(selector) as HTMLElement | null
  if (!node) throw new Error('missing ' + selector)
  node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

function pointer(type: string, selector: string): void {
  const node = document.querySelector(selector) as HTMLElement | null
  if (!node) throw new Error('missing ' + selector)
  node.dispatchEvent(new window.MouseEvent(type, { bubbles: true, clientX: 100, clientY: 100 }))
}

function setValue(selector: string, value: string): void {
  const node = document.querySelector(selector) as HTMLInputElement | null
  if (!node) throw new Error('missing ' + selector)
  node.value = value
  node.dispatchEvent(new window.Event('change', { bubbles: true }))
}

function selectClip(id: string): void {
  pointer('pointerdown', `.sc-clip[data-id="${id}"]`)
  pointer('pointerup', `.sc-clip[data-id="${id}"]`)
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

describe('剪映风格剪辑界面面板', () => {
  let ctx: Booted

  beforeEach(async () => {
    ctx = boot()
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: mockDocument } }
    ctx.dp.render()
    // 等 mount 里 loadLibrary 拉完素材库并重绘。
    await flush()
    await flush()
  })

  it('打开草稿后渲染剪映风格剪辑界面：顶栏、左侧 2 个可用页签、播放器、属性面板与时间线', () => {
    const body = html()
    expect(body).toContain('class="sc-app jy-ed"')
    expect(body).toContain('导出')
    expect(document.querySelectorAll('.jy-ed-left-tab')).toHaveLength(2)
    expect(document.querySelector('.jy-ed-player-title')?.textContent).toBe('播放器')
    expect(document.querySelectorAll('.sc-clip')).toHaveLength(2)
    expect(document.querySelector('.jy-ed-tip')?.textContent).toContain('快让AI帮你识别')
    expect(document.querySelector('[data-act="editor:togglePlay"]')).not.toBeNull()
    expect(body).toContain('00:00:00:00')
    expect(document.querySelector('.sc-inspector.jy-ed-inspector')?.textContent).toContain('在时间线上选中一个片段来调整它的属性')
  })

  it('左侧素材面板列出草稿素材并可搜索过滤（不重建输入框）', () => {
    expect([...document.querySelectorAll('.jy-ed-media-name')].map(node => node.textContent)).toEqual(['7月28日', '门店引流'])
    const input = document.querySelector('.jy-ed-search-input') as HTMLInputElement
    expect(input).not.toBeNull()
    input.value = '门店'
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    expect([...document.querySelectorAll('.jy-ed-media-name')].map(node => node.textContent)).toEqual(['门店引流'])
    expect(document.querySelector('.jy-ed-search-input')).toBe(input)
  })

  it('选中视频片段显示画面/音频/变速/调节四个真实页签与位置大小控件', () => {
    selectClip('clip-1')
    const tabs = [...document.querySelectorAll('.jy-ed-insp-tab')].map(node => node.textContent)
    expect(tabs).toEqual(['画面', '音频', '变速', '调节'])
    expect(document.querySelectorAll('.jy-ed-subtab')).toHaveLength(0)
    const labels = [...document.querySelectorAll('.jy-ed-row-label')].map(node => node.textContent)
    expect(labels).toEqual(expect.arrayContaining(['缩放', '等比缩放', '位置', '旋转', '不透明度']))
    expect(document.querySelector('.jy-ed-switch input')).not.toBeNull()
    expect(document.querySelector('[data-act="editor:alignClip"]')).not.toBeNull()
    expect(document.querySelector('input[data-field="stabilize"]')).not.toBeNull()
    // 「调节」页签展示真实调色滑杆
    click('.jy-ed-insp-tab[data-tab="adjust"]')
    for (const key of ['exposure', 'contrast', 'saturation', 'temperature', 'tint']) {
      expect(document.querySelector('input[data-field="' + key + '"]')).not.toBeNull()
    }
  })

  it('修改缩放/旋转写回文档并保存', async () => {
    selectClip('clip-1')
    setValue('input[data-field="scale"].jy-ed-num', '150')
    setValue('input[data-field="rotation"].jy-ed-num', '90')
    await flush()
    await flush()
    const clip = ctx.lastSaved().clips.find(item => item.id === 'clip-1')
    expect(clip?.scale).toBe(150)
    expect(clip?.rotation).toBe(90)
  })

  it('选中音频片段显示基础/变速页签与音量/淡入/淡出/响度统一/人声美化/音频翻译', () => {
    selectClip('clip-2')
    expect([...document.querySelectorAll('.jy-ed-insp-tab')].map(node => node.textContent)).toEqual(['基础', '变速'])
    const labels = [...document.querySelectorAll('.jy-ed-row-label')].map(node => node.textContent)
    expect(labels).toEqual(expect.arrayContaining(['音量', '淡入时长', '淡出时长', '美化强度']))
    expect(document.querySelector('input[data-field="loudnessNormalize"]')).not.toBeNull()
    expect(document.querySelector('input[data-field="voiceBeautify"]')).not.toBeNull()
    expect(document.querySelector('input[data-field="audioTranslate"]')).not.toBeNull()
    const volume = document.querySelector('input[data-field="volume"].jy-ed-num') as HTMLInputElement
    expect(volume.value).toBe('0.0')
    expect(document.querySelector('.jy-ed-num-suffix')?.textContent).toBe('dB')
  })

  it('音量按 dB 显示并换算回线性值写入文档，淡入按秒换算回微秒', async () => {
    selectClip('clip-2')
    setValue('input[data-field="volume"].jy-ed-num', '-6')
    setValue('input[data-field="fadeInUs"].jy-ed-num', '1.5')
    await flush()
    await flush()
    const clip = ctx.lastSaved().clips.find(item => item.id === 'clip-2')
    expect(clip?.volume).toBeCloseTo(0.501187, 4)
    expect(clip?.fadeInUs).toBe(1_500_000)
  })

  it('勾选响度统一写入布尔字段', async () => {
    selectClip('clip-2')
    const loudness = document.querySelector('input[data-field="loudnessNormalize"]') as HTMLInputElement
    loudness.checked = true
    loudness.dispatchEvent(new window.Event('change', { bubbles: true }))
    await flush()
    await flush()
    expect(ctx.lastSaved().clips.find(item => item.id === 'clip-2')?.loudnessNormalize).toBe(true)
  })

  it('右侧面板的按钮与滑杆不会清掉当前选中片段', async () => {
    selectClip('clip-1')
    click('.jy-ed-rotate-btn')
    await flush()
    await flush()
    expect(document.querySelector('.sc-clip[data-id="clip-1"]')?.classList.contains('selected')).toBe(true)
    expect(ctx.lastSaved().clips.find(item => item.id === 'clip-1')?.rotation).toBe(90)
  })

  it('点删除需要确认，确认后把草稿移入最近删除并刷新首页', async () => {
    // 模拟从首页进入：首次渲染首页时自动拉取草稿库。
    const jy = (ctx.dp.state.automation as { jy: { loaded: boolean } }).jy
    jy.loaded = false
    click('[data-act="editor:winClose"]')
    await vi.waitFor(() => expect(document.querySelectorAll('.jy-draft-card')).toHaveLength(2))
    const auto = ctx.dp.state.automation as { library: { drafts: unknown[]; trashed: unknown[] } }
    ctx.api.mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/aipddcut/drafts' && (body as { action?: string } | undefined)?.action === 'trash') {
        auto.library.drafts = []
        auto.library.trashed = [{ id: '7月28日', name: '7月28日', deletedAt: '2026-07-29T00:00:00.000Z' }]
        return { ok: true }
      }
      if (path === '/aipddcut/library') return { drafts: auto.library.drafts, trashed: auto.library.trashed, presets: [], templates: [], customTemplates: [], errors: {} }
      return {}
    })
    click('.jy-draft-card [data-jy="draft-delete"]')
    expect(document.querySelector('#dp-confirm-modal')).not.toBeNull()
    ;(document.querySelector('#dp-confirm-modal .btn.danger') as HTMLElement).click()
    await vi.waitFor(() => expect(ctx.api).toHaveBeenCalledWith('/aipddcut/drafts', { action: 'trash', id: '7月28日' }))
    await vi.waitFor(() => expect(document.querySelectorAll('.jy-draft-card')).toHaveLength(0))
    click('[data-jy="deleted-toggle"]')
    expect(document.querySelector('.jy-deleted-item')?.textContent).toContain('7月28日')
  })

  it('左侧素材卡片按类型区分样式：草稿不是音频波形、不可拖进时间线，导入的视频/音频分别用视频/波形占位', async () => {
    // 打开导入弹窗，粘贴一个视频和一个音频路径
    click('[data-act="editor:importMedia"]')
    const paths = document.querySelector('#dp-import-paths') as HTMLTextAreaElement
    paths.value = 'C:\\media\\a.mp4\nC:\\media\\b.mp3'
    click('#dp-import-modal .actions .btn.primary')
    await flush()
    await flush()
    const cardBy = (selector: string) => document.querySelector(selector) as HTMLElement | null
    const draftCard = cardBy('.jy-ed-media-card[data-media-source="draft"]')
    expect(draftCard).not.toBeNull()
    // 草稿：不再用蓝色波形，徽标为草稿，且不可拖拽
    expect(draftCard!.querySelector('.jy-ed-media-wave')).toBeNull()
    expect(draftCard!.querySelector('.jy-ed-media-draft')).not.toBeNull()
    expect(draftCard!.querySelector('.jy-ed-media-kind')?.textContent).toBe('草稿')
    expect(draftCard!.getAttribute('draggable')).toBe('false')
    // 导入的视频和音频：视频用视频占位，音频才用波形占位
    const importCards = [...document.querySelectorAll('.jy-ed-media-card[data-media-source="import"]')]
    const videoCard = importCards.find(node => node.getAttribute('data-kind') === 'video')
    const audioCard = importCards.find(node => node.getAttribute('data-kind') === 'audio')
    expect(videoCard?.querySelector('.jy-ed-media-video')).not.toBeNull()
    expect(videoCard?.querySelector('.jy-ed-media-wave')).toBeNull()
    expect(audioCard?.querySelector('.jy-ed-media-wave')).not.toBeNull()
    expect(videoCard?.getAttribute('draggable')).toBe('true')
    expect(audioCard?.getAttribute('draggable')).toBe('true')
  })

  it('点击草稿卡片是打开草稿工程（fromDraft），不会把草稿当成视频片段插入时间线', async () => {
    const savesBefore = ctx.api.mock.calls.filter(call => call[0] === '/aipddcut/editor' && (call[1] as { action?: string } | undefined)?.action === 'save').length
    const clipsBefore = document.querySelectorAll('.sc-clip').length
    click('.jy-ed-media-card[data-media-source="draft"]')
    // 当前时间线已有片段：先弹确认框，确认后才读取草稿工程
    expect(document.querySelector('#dp-confirm-modal')).not.toBeNull()
    expect(ctx.api).not.toHaveBeenCalledWith('/aipddcut/editor', { action: 'fromDraft', draftId: '7月28日' })
    ;(document.querySelector('#dp-confirm-modal .actions .btn.danger') as HTMLElement).click()
    await vi.waitFor(() => expect(ctx.api).toHaveBeenCalledWith('/aipddcut/editor', {
      action: 'fromDraft',
      draftId: '7月28日',
    }))
    await flush()
    await flush()
    const savesAfter = ctx.api.mock.calls.filter(call => call[0] === '/aipddcut/editor' && (call[1] as { action?: string } | undefined)?.action === 'save').length
    expect(savesAfter).toBe(savesBefore)
    expect(document.querySelectorAll('.sc-clip')).toHaveLength(clipsBefore)
  })

  /** 暂停按钮真实点击链路：按下与松开之间插一个 100ms 的播放 tick，按钮里的 <svg> 必须是同一节点。 */
  it('播放中点击播放按钮可以暂停（tick 不会替换按钮内的 svg 节点导致 click 丢失）', async () => {
    const button = () => document.querySelector('[data-act="editor:togglePlay"]') as HTMLElement
    click('[data-act="editor:togglePlay"]')
    expect(button().getAttribute('title')).toBe('暂停')
    const svg = button().querySelector('svg')
    expect(svg).not.toBeNull()
    // 等至少一个 tick（100ms）后再松开
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(button().querySelector('svg')).toBe(svg)
    button().dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    expect(button().getAttribute('title')).toBe('播放')
  })
})
