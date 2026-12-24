// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 剪映风格剪辑器整合功能：标记、入出点、切刀工具、关闭空隙、倒放、定格帧、
 * 音量均衡、导出弹窗、属性面板模块（jianying-inspector.js）与顶栏菜单，
 * 全部通过真实面板脚本（panel/*.js）运行验证。
 */
const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface PanelRuntime {
  state: { view: string; data: unknown; automation: Record<string, any>; settingsReturnView?: string }
  render(): void
  setMessage(kind: string, text: string): void
  api: (path: string, body?: unknown) => Promise<unknown>
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  EditorCore?: Record<string, unknown>
  EditorUI?: Record<string, unknown>
  EditorBridge?: { pending?: unknown }
  EditorInspector?: unknown
  JianyingInspector?: unknown
  JianyingExport?: unknown
  JianyingEditOps?: unknown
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
  ] as ClipRecord[],
  createdAt: '2026-07-28T08:00:00.000Z',
  updatedAt: '2026-07-28T08:00:00.000Z',
})

interface Booted {
  dp: PanelRuntime
  runtimeWindow: PanelWindow
  api: ReturnType<typeof vi.fn>
  saved: Array<{ clips: ClipRecord[]; markers?: Array<Record<string, unknown>>; inUs?: number; outUs?: number }>
  exports: Array<Record<string, unknown>>
  /** runtimeWindow 上注册的监听器（用于派发 keydown 等事件）。 */
  listeners: Record<string, Array<(event: unknown) => void>>
  /** 面板通过 window.parent.postMessage 发给宿主的消息。 */
  parentMessages: Array<Record<string, unknown>>
}

function boot(options?: { emptyLibrary?: boolean }): Booted {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const listeners: Record<string, Array<(event: unknown) => void>> = {}
  const parentMessages: Array<Record<string, unknown>> = []
  const runtimeWindow: PanelWindow & Record<string, unknown> = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      listeners[type] = (listeners[type] || []).concat([listener])
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      listeners[type] = (listeners[type] || []).filter(item => item !== listener)
    },
    parent: { postMessage(message: Record<string, unknown>) { parentMessages.push(message) } },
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
  const saved: Booted['saved'] = []
  const exports: Booted['exports'] = []
  const library = {
    drafts: options?.emptyLibrary === true
      ? []
      : [
          { id: '7月28日', name: '7月28日', dir: '/tmp/7月28日', width: 1080, height: 1920, durationUs: 6_000_000, updatedAt: '2026-07-28T00:00:00.000Z', sizeBytes: 1200000, issues: [] },
          { id: '门店引流', name: '门店引流', dir: '/tmp/门店引流', width: 1080, height: 1920, durationUs: 9_000_000, updatedAt: '2026-07-20T00:00:00.000Z', sizeBytes: 3400000, issues: [] },
        ],
    trashed: [], presets: [], templates: [], customTemplates: [], errors: {},
  }
  const api = vi.fn(async (path: string, body?: unknown) => {
    const payload = body as Record<string, any> | undefined
    if (path === '/aipddcut/library') return library
    if (path === '/aipddcut/editor') {
      if (payload?.action === 'list') return { documents: [] }
      if (payload?.action === 'fromDraft') return { ok: true, document: initialDocument() }
      if (payload?.action === 'save') {
        saved.push(payload.document as Booted['saved'][number])
        return { ok: true, document: { ...(payload.document as object), id: 'vcedit-1' } }
      }
      if (payload?.action === 'create') {
        saved.push(payload.document as Booted['saved'][number])
        return { ok: true, document: { id: 'vcedit-1' } }
      }
      if (payload?.action === 'export') {
        exports.push(payload)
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
  return { dp, runtimeWindow, api, saved, exports, listeners, parentMessages }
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
  // pointerdown 会触发重绘替换片段节点；与真实浏览器一致，pointerup 落在新节点上。
  const current = document.querySelector(`.sc-clip[data-id="${id}"]`) as HTMLElement | null
  ;(current ?? node).dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 100 }))
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

/** 向剪辑视图根节点派发指针事件（onPointerDown/Move/Up 都挂在 root 上）。 */
function pointerRoot(type: string, x: number, y: number): void {
  const root = document.getElementById('sc-view-root') as HTMLElement | null
  if (!root) throw new Error('missing #sc-view-root')
  root.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }))
}

describe('剪映风格剪辑器整合功能', () => {
  let ctx: Booted

  beforeEach(async () => {
    ctx = boot()
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: initialDocument() } }
    ctx.dp.render()
    await flush()
    await flush()
  })

  it('加载了剪映属性/导出/编辑能力模块并渲染编辑器', () => {
    expect(ctx.runtimeWindow.JianyingInspector).toBeDefined()
    expect(ctx.runtimeWindow.JianyingExport).toBeDefined()
    expect(ctx.runtimeWindow.JianyingEditOps).toBeDefined()
    expect(document.querySelector('.sc-app.jy-ed')).not.toBeNull()
    expect(document.querySelector('.sc-timeline-wrap')).not.toBeNull()
    expect(document.querySelectorAll('.sc-clip')).toHaveLength(2)
    expect(document.querySelector('.jy-ed-tip')).not.toBeNull()
  })

  it('标记：添加、打开编辑弹层、改名、换色、删除都生效并保存', async () => {
    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:addMarker"]')
    await flush(); await flush()
    expect(document.querySelectorAll('.jy-ed-marker')).toHaveLength(1)
    expect(ctx.saved[ctx.saved.length - 1]?.markers).toHaveLength(1)

    click('.jy-ed-marker')
    expect(document.querySelector('.jy-ed-marker-pop')).not.toBeNull()
    const nameInput = document.querySelector('.jy-ed-marker-name') as HTMLInputElement
    expect(nameInput).not.toBeNull()
    nameInput.value = '高潮'
    nameInput.dispatchEvent(new window.Event('change', { bubbles: true }))
    await flush(); await flush()
    expect(ctx.saved[ctx.saved.length - 1]?.markers?.[0]).toMatchObject({ name: '高潮', color: 'yellow' })

    click('.jy-ed-marker')
    click('.jy-ed-marker-color[data-color="red"]')
    await flush(); await flush()
    expect(ctx.saved[ctx.saved.length - 1]?.markers?.[0]).toMatchObject({ name: '高潮', color: 'red' })

    click('[data-act="editor:removeMarker"]')
    await flush(); await flush()
    expect(document.querySelectorAll('.jy-ed-marker')).toHaveLength(0)
    expect(ctx.saved[ctx.saved.length - 1]?.markers ?? []).toHaveLength(0)
  })

  it('入出点：设置入点/出点后出现括号与范围外遮罩，清除后消失', async () => {
    // 播放头在 0：入点设为 0，再把播放头移到 2s 设出点。
    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:setIn"]')
    await flush(); await flush()
    expect(document.querySelector('.jy-ed-inout.is-in')).not.toBeNull()

    // 用标尺点击把播放头移到 2s（在当前缩放 154px/s 下为 308px）。
    const ruler = document.querySelector('.sc-ruler') as HTMLElement
    vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1200, height: 30, right: 1200, bottom: 30, x: 0, y: 0, toJSON() {} })
    ruler.dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 308, clientY: 10 }))
    expect(document.querySelector('[data-jy-time="current"]')?.textContent).not.toBe('00:00:00:00')

    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:setOut"]')
    await flush(); await flush()
    expect(document.querySelector('.jy-ed-inout.is-out')).not.toBeNull()
    expect(document.querySelector('.jy-ed-range-mask')).not.toBeNull()
    expect(ctx.saved[ctx.saved.length - 1]?.inUs).toBe(0)
    expect(ctx.saved[ctx.saved.length - 1]?.outUs).toBeGreaterThan(0)

    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:clearInOut"]')
    await flush(); await flush()
    expect(document.querySelector('.jy-ed-inout')).toBeNull()
    expect(document.querySelector('.jy-ed-range-mask')).toBeNull()
  })

  it('切刀工具：开启后点击轨道把片段切开，且不进入拖拽', async () => {
    click('[data-act="editor:toggleCut"]')
    expect(document.querySelector('[data-act="editor:toggleCut"]')?.classList.contains('is-on')).toBe(true)
    const lane = document.querySelector('.sc-track[data-track-id="video-1"] .sc-track-lane') as HTMLElement
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1200, height: 56, right: 1200, bottom: 56, x: 0, y: 0, toJSON() {} })
    // 在 3s 处（154px/s → 462px）切一刀。
    lane.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 462, clientY: 28 }))
    await flush(); await flush()
    const videoClips = [...document.querySelectorAll('.sc-track[data-track-id="video-1"] .sc-clip')]
    expect(videoClips).toHaveLength(2)
    expect(videoClips[0]?.getAttribute('data-id')).toBe('clip-1')
    click('[data-act="editor:toggleCut"]')
    expect(document.querySelector('[data-act="editor:toggleCut"]')?.classList.contains('is-on')).toBe(false)
  })

  it('关闭全部空隙：音频片段前移对齐到 0', async () => {
    // 初始文档里 clip-2 起点是 2s，前面有 2s 空隙。
    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:closeAllGaps"]')
    await flush(); await flush()
    const audio = ctx.saved[ctx.saved.length - 1]?.clips.find(clip => clip.id === 'clip-2')
    expect(audio?.startUs).toBe(0)
  })

  it('倒放与定格帧写回文档并在时间线显示', async () => {
    selectClip('clip-1')
    // 右键 clip-1 → 倒放
    const clipNode = document.querySelector('.sc-clip[data-id="clip-1"]') as HTMLElement
    clipNode.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))
    click('.jy-ed-context button[data-act="editor:reverseClip"]')
    await flush(); await flush()
    expect(ctx.saved[ctx.saved.length - 1]?.clips.find(clip => clip.id === 'clip-1')?.reversed).toBe(true)
    expect(document.querySelector('.sc-clip[data-id="clip-1"]')?.classList.contains('is-reversed')).toBe(true)

    // 播放头移到 3s：点击标尺。
    const ruler = document.querySelector('.sc-ruler') as HTMLElement
    vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1200, height: 30, right: 1200, bottom: 30, x: 0, y: 0, toJSON() {} })
    ruler.dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 462, clientY: 10 }))
    await flush()
    click('.jy-ed-toolbar button[data-act="editor:freeze"]')
    await flush(); await flush()
    const clips = ctx.saved[ctx.saved.length - 1]?.clips ?? []
    expect(clips.length).toBeGreaterThan(2)
    expect(clips.some(clip => clip.freezeFrame === true)).toBe(true)
  })

  it('均衡音频电平把音量统一为 1', async () => {
    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:evenOutLevels"]')
    await flush(); await flush()
    const clips = ctx.saved[ctx.saved.length - 1]?.clips ?? []
    expect(clips.every(clip => clip.volume === 1)).toBe(true)
  })

  it('属性面板模块整合：视频有曝光/混合模式/防抖，音频有淡入曲线/均衡器预设并生效', async () => {
    selectClip('clip-1')
    // 曝光在「调节」页签里，画面页有混合模式与防抖。
    expect(document.querySelectorAll('select[data-act="editor:setClipBlend"] option')).toHaveLength(18)
    expect(document.querySelector('input[data-field="stabilize"]')).not.toBeNull()
    click('.jy-ed-insp-tab[data-tab="adjust"]')
    expect(document.querySelector('input[data-field="exposure"]')).not.toBeNull()

    selectClip('clip-2')
    expect(document.querySelectorAll('select[data-act="editor:setClipCurve"]')).toHaveLength(2)
    expect(document.querySelectorAll('.jy-ed-eq-preset')).toHaveLength(5)
    expect(document.querySelector('input[data-field="eqBass"]')).not.toBeNull()

    click('.jy-ed-eq-preset[data-preset="clearerVoice"]')
    await flush(); await flush()
    const audio = ctx.saved[ctx.saved.length - 1]?.clips.find(clip => clip.id === 'clip-2')
    expect(audio?.eqBass).toBe(-2)
    expect(audio?.eqMid).toBe(1.5)
    expect(audio?.eqTreble).toBe(2.5)
    expect(audio?.eqCutRumble).toBe(true)
  })

  it('导出弹窗：打开、选项联动、确认提交 export 请求、取消关闭', async () => {
    click('.jy-ed-export')
    expect(document.querySelector('.jy-ex-dialog')).not.toBeNull()
    const summaryBefore = document.querySelector('.jy-ex-summary')?.textContent || ''

    const resolution = document.querySelector('select[data-ex-field="resolution"]') as HTMLSelectElement
    expect(resolution).not.toBeNull()
    resolution.value = '1080'
    resolution.dispatchEvent(new window.Event('change', { bubbles: true }))
    const summaryAfter = document.querySelector('.jy-ex-summary')?.textContent || ''
    expect(summaryAfter).not.toBe(summaryBefore)

    click('[data-act="editor:confirmExport"]')
    await vi.waitFor(() => expect(ctx.exports).toHaveLength(1))
    expect(ctx.exports[0]).toMatchObject({ action: 'export', documentId: 'vcedit-1', install: true })
    expect(ctx.exports[0]?.width).toBeGreaterThan(0)
    expect(document.querySelector('.jy-ex-dialog')).toBeNull()

    click('.jy-ed-export')
    expect(document.querySelector('.jy-ex-dialog')).not.toBeNull()
    click('[data-act="editor:closeExport"]')
    expect(document.querySelector('.jy-ex-dialog')).toBeNull()
  })

  it('顶栏菜单包含标记、入出点、关闭空隙与均衡电平入口', () => {
    click('.jy-ed-menubtn')
    const actions = [...document.querySelectorAll('.jy-ed-menu-pop button')].map(node => node.getAttribute('data-act'))
    expect(actions).toEqual(expect.arrayContaining([
      'editor:addMarker',
      'editor:setIn',
      'editor:setOut',
      'editor:clearInOut',
      'editor:closeAllGaps',
      'editor:evenOutLevels',
      'editor:openExport',
      'editor:toggleAgent',
    ]))
    expect(document.querySelectorAll('.jy-ed-menu-pop button').length).toBeGreaterThanOrEqual(17)
  })

  it('播放列表弹层：点击列表项跳转到对应片段并收起', async () => {
    click('[data-act="editor:togglePlaylist"]')
    const items = [...document.querySelectorAll('.jy-ed-playlist-item')]
    expect(items.length).toBe(2)
    ;(items[1] as HTMLElement).click()
    await flush()
    expect(document.querySelector('.jy-ed-playlist')).toBeNull()
    expect(document.querySelector('[data-jy-time="current"]')?.textContent).not.toBe('00:00:00:00')
  })

  it('空白轨道右键菜单提供关闭空隙与添加标记', () => {
    const lane = document.querySelector('.sc-track[data-track-id="video-1"] .sc-track-lane') as HTMLElement
    lane.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 500, clientY: 500 }))
    const actions = [...document.querySelectorAll('.jy-ed-context button')].map(node => node.getAttribute('data-act'))
    expect(actions).toContain('editor:closeAllGaps')
    expect(actions).toContain('editor:addMarker')
  })

  it('工具条波纹删除与复制按钮可用：同轨后续片段前移，复制会新增片段并选中副本', async () => {
    // 先用切刀把视频片段切成两段（3s 处），再对左段波纹删除：同轨右段应前移。
    click('[data-act="editor:toggleCut"]')
    const lane = document.querySelector('.sc-track[data-track-id="video-1"] .sc-track-lane') as HTMLElement
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1200, height: 56, right: 1200, bottom: 56, x: 0, y: 0, toJSON() {} })
    lane.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 462, clientY: 28 }))
    await flush(); await flush()
    click('[data-act="editor:toggleCut"]')
    let clips = ctx.saved[ctx.saved.length - 1]?.clips ?? []
    const right = clips.filter(item => item.trackId === 'video-1').sort((a, b) => a.startUs - b.startUs)[1]
    expect(right).toBeTruthy()
    const rightId = right!.id
    const rightStart = right!.startUs

    selectClip('clip-1')
    click('.jy-ed-toolbar button[data-act="editor:ripple"]')
    await flush(); await flush()
    clips = ctx.saved[ctx.saved.length - 1]?.clips ?? []
    expect(clips.some(item => item.id === 'clip-1')).toBe(false)
    expect(clips.find(item => item.id === rightId)?.startUs).toBe(rightStart - 3_000_000)

    // 复制选中片段：片段数 +1，且副本被选中。
    const before = clips.length
    selectClip(rightId)
    click('.jy-ed-toolbar button[data-act="editor:duplicate"]')
    await flush(); await flush()
    clips = ctx.saved[ctx.saved.length - 1]?.clips ?? []
    expect(clips.length).toBe(before + 1)
    const selectedNode = document.querySelector('.sc-clip.selected')
    expect(selectedNode).not.toBeNull()
    expect(clips.some(item => item.id === selectedNode?.getAttribute('data-id'))).toBe(true)
  })

  it('顶栏菜单里的新增视频轨 / 新增音频轨 / AI 润色有对应处理且点击后菜单收起', async () => {
    const tracksBefore = ctx.saved[ctx.saved.length - 1]?.clips.length ?? 2
    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:addTrackVideo"]')
    await flush(); await flush()
    expect(document.querySelector('.jy-ed-menu-pop')).toBeNull()
    expect(document.querySelectorAll('.sc-track')).toHaveLength(4)
    expect(ctx.saved[ctx.saved.length - 1]?.clips.length).toBe(tracksBefore)

    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:addTrackAudio"]')
    await flush(); await flush()
    expect(document.querySelector('.jy-ed-menu-pop')).toBeNull()
    expect(document.querySelectorAll('.sc-track')).toHaveLength(5)

    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:aiPolish"]')
    await flush(); await flush(); await flush()
    expect(document.querySelector('.jy-ed-menu-pop')).toBeNull()
    expect(document.querySelector('.sc-app.jy-ed')).not.toBeNull()
  })

  it('工具条循环按钮：存在且点击切换 is-on 与循环状态', async () => {
    const loopButton = document.querySelector('.jy-ed-toolbar button[data-act="editor:toggleLoop"]') as HTMLElement | null
    expect(loopButton).not.toBeNull()
    expect(loopButton?.classList.contains('is-on')).toBe(false)
    loopButton!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await flush()
    expect(document.querySelector('.jy-ed-toolbar button[data-act="editor:toggleLoop"]')?.classList.contains('is-on')).toBe(true)
    click('.jy-ed-toolbar button[data-act="editor:toggleLoop"]')
    await flush()
    expect(document.querySelector('.jy-ed-toolbar button[data-act="editor:toggleLoop"]')?.classList.contains('is-on')).toBe(false)
  })

  it('右键菜单按 Escape 关闭', async () => {
    selectClip('clip-1')
    const clipNode = document.querySelector('.sc-clip[data-id="clip-1"]') as HTMLElement
    clipNode.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))
    expect(document.querySelector('.jy-ed-context')).not.toBeNull()
    for (const listener of (ctx.listeners.keydown || []).slice()) {
      listener({ key: 'Escape', target: document.body, preventDefault() {} })
    }
    await flush()
    expect(document.querySelector('.jy-ed-context')).toBeNull()
  })

  it('剪辑界面顶栏：不含剪映 logo 与 VIP，含回到创作首页、设置与 AI Agent 图标', () => {
    const topbar = document.querySelector('.jy-ed-topbar')
    expect(topbar).not.toBeNull()
    expect(document.querySelector('.jy-ed-brand')).toBeNull()
    expect(document.querySelector('.jy-ed-brand-logo')).toBeNull()
    expect(document.querySelector('.jy-ed-vip')).toBeNull()
    expect(document.querySelector('.jy-vip-badge')).toBeNull()
    expect(topbar?.textContent).not.toContain('VIP')
    expect(document.body.textContent).not.toContain('VIP')
    const back = document.querySelector('.jy-ed-topbar-right [data-act="editor:backHome"]')
    expect(back).not.toBeNull()
    expect(back?.getAttribute('title')).toBe('回到创作首页')
    expect(document.querySelector('.jy-ed-topbar-right [data-act="editor:openSettings"]')).not.toBeNull()
    expect(document.querySelector('.jy-ed-topbar-right [data-act="editor:openAiAgent"]')).not.toBeNull()
  })

  it('顶栏「回到创作首页」回到剪映首页（nav=home）', async () => {
    click('.jy-ed-topbar-right [data-act="editor:backHome"]')
    await flush()
    expect(ctx.dp.state.automation.jy?.nav).toBe('home')
    expect(document.querySelector('.jy-app[data-jy-nav="home"]')).not.toBeNull()
  })

  it('顶栏 AI Agent 图标通过 ai-surface 协议请求打开右栏三栏', async () => {
    click('.jy-ed-topbar-right [data-act="editor:openAiAgent"]')
    await flush()
    const messages = ctx.parentMessages.filter(message => message.type === 'awbotdsh-ai-surface:open')
    expect(messages.length).toBeGreaterThanOrEqual(1)
    expect(messages[messages.length - 1]).toMatchObject({ type: 'awbotdsh-ai-surface:open', kind: 'media-aipddcut' })
    expect(document.querySelector('.sc-app.jy-ed')).not.toBeNull()
  })

  it('顶栏设置按钮打开剪映外壳内的「剪映自动化设置」子页，含剪辑草稿目录与默认画幅', async () => {
    click('.jy-ed-topbar-right [data-act="editor:openSettings"]')
    await flush()
    expect(ctx.dp.state.automation.jy?.nav).toBe('settings')
    expect(document.querySelector('.jy-app[data-jy-nav="settings"]')).not.toBeNull()
    expect(document.querySelector('#jy-set-aipddcut-dir')).not.toBeNull()
    expect(document.querySelector('#jy-set-aspect')).not.toBeNull()
    // 子页里「打开更多创作设置」进入统一设置页并记住来源视图
    click('[data-jy="open-creation-settings"]')
    await flush()
    expect(ctx.dp.state.view).toBe('settings')
    expect(ctx.dp.state.settingsReturnView).toBe('aipddcut-ai')
    const backButton = document.querySelector('[data-act="nav"][data-view="home"]') as HTMLElement | null
    expect(backButton).not.toBeNull()
    backButton!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await flush()
    expect(ctx.dp.state.view).toBe('aipddcut-ai')
  })

  it('播放按钮切换播放态并在重绘后保持（不会被 unmount 重置）', async () => {
    const before = document.querySelector('[data-act="editor:togglePlay"]')?.getAttribute('title')
    expect(before).toBe('播放')
    click('[data-act="editor:togglePlay"]')
    expect(document.querySelector('[data-act="editor:togglePlay"]')?.getAttribute('title')).toBe('暂停')
    // 播放中播放头会前进（tick 推进）
    const t0 = document.querySelector('[data-jy-time="current"]')?.textContent
    await new Promise(resolve => setTimeout(resolve, 250))
    expect(document.querySelector('[data-act="editor:togglePlay"]')?.getAttribute('title')).toBe('暂停')
    expect(document.querySelector('[data-jy-time="current"]')?.textContent).not.toBe(t0)
    click('[data-act="editor:togglePlay"]')
    expect(document.querySelector('[data-act="editor:togglePlay"]')?.getAttribute('title')).toBe('播放')
  })

  it('图片片段在预览里用 <img> 显示，而不是 <video>', async () => {
    const doc = initialDocument()
    doc.clips = [{ id: 'clip-img', trackId: 'video-1', name: '封面.png', path: '/tmp/cover.png', kind: 'image', startUs: 0, durationUs: 3_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false }]
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: doc } }
    ctx.dp.render()
    await flush(); await flush()
    expect(document.querySelector('#sc-preview-image')).not.toBeNull()
    expect((document.querySelector('#sc-preview-image') as HTMLImageElement).src).toContain('cover.png')
    expect(document.querySelector('#sc-preview-video')).toBeNull()
  })

  it('文字片段叠加在视频预览之上', async () => {
    const doc = initialDocument()
    doc.clips = [
      { id: 'clip-1', trackId: 'video-1', name: '镜头.mp4', path: '/tmp/video.mp4', kind: 'video', startUs: 0, durationUs: 6_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false },
      { id: 'clip-t', trackId: 'text-1', name: '文字', path: '', kind: 'text', startUs: 0, durationUs: 4_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '你好世界', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, color: '#ff0000', outlineColor: '#000000', outlineWidth: 6, fontSize: 60, bold: true },
    ] as ClipRecord[]
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: doc } }
    ctx.dp.render()
    await flush(); await flush()
    expect(document.querySelector('#sc-preview-video')).not.toBeNull()
    const overlay = document.querySelector('.jy-ed-monitor .sc-preview-text')
    expect(overlay).not.toBeNull()
    expect(overlay?.textContent).toBe('你好世界')
    expect((overlay as HTMLElement).getAttribute('style')).toContain('color:#ff0000')
  })

  it('导入素材弹窗：粘贴本机路径（每行一个）后进入左侧素材列表，不直接落到时间线；点击素材卡片才加入时间线', async () => {
    const clipsBefore = ctx.saved.length
    click('[data-act="editor:importMedia"]')
    expect(document.querySelector('#dp-import-modal')).not.toBeNull()
    const paths = document.querySelector('#dp-import-paths') as HTMLTextAreaElement | null
    expect(paths).not.toBeNull()
    paths!.value = 'C:\\media\\a.mp4\nC:\\media\\b.mp3'
    const ok = document.querySelector('#dp-import-modal .actions .btn.primary') as HTMLButtonElement | null
    expect(ok).not.toBeNull()
    ok!.click()
    await flush(); await flush()
    expect(document.querySelector('#dp-import-modal')).toBeNull()
    // 导入后只出现在左侧媒体列表里，不会自动加入时间线
    expect(ctx.saved.length).toBe(clipsBefore)
    const names = [...document.querySelectorAll('.jy-ed-media-card .jy-ed-media-name')].map(node => node.textContent)
    expect(names).toEqual(expect.arrayContaining(['a.mp4', 'b.mp3']))
    expect(document.querySelectorAll('.sc-clip')).toHaveLength(2)
    // 点击导入的素材卡片才加入时间线：视频进视频轨、音频进音频轨
    click('.jy-ed-media-card[data-act="editor:addMedia"][data-id="import-1"]')
    await flush(); await flush()
    click('.jy-ed-media-card[data-act="editor:addMedia"][data-id="import-2"]')
    await flush(); await flush()
    const saved = ctx.saved[ctx.saved.length - 1]?.clips ?? []
    expect(saved.some(clip => clip.name === 'a.mp4' && clip.kind === 'video')).toBe(true)
    expect(saved.some(clip => clip.name === 'b.mp3' && clip.kind === 'audio')).toBe(true)
  })

  it('播放器比例：16:9 / 4:3 / 自定义 21:9 都严格按比例渲染，非法自定义输入被拒绝', async () => {
    const ratioOfMonitor = () => {
      const el = document.querySelector('.jy-ed-monitor') as HTMLElement
      return { style: el.getAttribute('style') || '', status: el.getAttribute('data-preview-ratio') }
    }
    // 默认 9:16 文档画幅
    expect(ratioOfMonitor().style).toContain('aspect-ratio:1080 / 1920')
    click('[data-act="editor:toggleRatio"]')
    click('.jy-ed-ratio-pop button[data-ratio="16:9"]')
    await flush()
    expect(ratioOfMonitor().style).toContain('aspect-ratio:16 / 9')
    expect(ratioOfMonitor().style).toContain('--jy-preview-ratio:1.777778')
    click('[data-act="editor:toggleRatio"]')
    click('.jy-ed-ratio-pop button[data-ratio="4:3"]')
    await flush()
    expect(ratioOfMonitor().style).toContain('aspect-ratio:4 / 3')
    expect(ratioOfMonitor().style).toContain('--jy-preview-ratio:1.333333')
    // 自定义比例：弹出输入框，输入 21:9
    click('[data-act="editor:toggleRatio"]')
    click('.jy-ed-ratio-pop button[data-ratio="custom"]')
    expect(document.querySelector('#dp-prompt-modal .dp-prompt-input')).not.toBeNull()
    const input = document.querySelector('#dp-prompt-modal .dp-prompt-input') as HTMLInputElement
    input.value = '21:9'
    click('#dp-prompt-modal .actions .btn.primary')
    await flush(); await flush()
    expect(ratioOfMonitor().status).toBe('21:9')
    expect(ratioOfMonitor().style).toContain('aspect-ratio:21 / 9')
    expect(ratioOfMonitor().style).toContain('--jy-preview-ratio:2.333333')
    // 非法输入被拒绝，保持 21:9
    click('[data-act="editor:toggleRatio"]')
    click('.jy-ed-ratio-pop button[data-ratio="custom"]')
    const bad = document.querySelector('#dp-prompt-modal .dp-prompt-input') as HTMLInputElement
    bad.value = 'abc'
    click('#dp-prompt-modal .actions .btn.primary')
    await flush(); await flush()
    expect(ratioOfMonitor().status).toBe('21:9')
  })

  it('「原始比例」跟随当前素材的真实宽高比（视频 videoWidth/videoHeight），而不是固定等于文档画幅 / 16:9', async () => {
    const ratioOfMonitor = () => {
      const el = document.querySelector('.jy-ed-monitor') as HTMLElement
      return { style: el.getAttribute('style') || '', status: el.getAttribute('data-preview-ratio') }
    }
    // 元数据未就绪时回退文档画幅（1080×1920）
    expect(ratioOfMonitor().status).toBe('original')
    expect(ratioOfMonitor().style).toContain('aspect-ratio:1080 / 1920')
    // 视频元数据就绪后（720×1280），原始比例跟随素材真实大小，而不是固定文档画幅
    const video = document.querySelector('#sc-preview-video') as HTMLVideoElement
    expect(video).not.toBeNull()
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 720 })
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1280 })
    video.dispatchEvent(new window.Event('loadedmetadata'))
    expect(ratioOfMonitor().status).toBe('original')
    expect(ratioOfMonitor().style).toMatch(/aspect-ratio:\s*720 \/ 1280/)
    expect(ratioOfMonitor().style).toMatch(/--jy-preview-ratio:\s*0\.562500/)
    // 切到 16:9 再切回原始比例，恢复素材原始比例
    click('[data-act="editor:toggleRatio"]')
    click('.jy-ed-ratio-pop button[data-ratio="16:9"]')
    await flush()
    expect(ratioOfMonitor().status).toBe('16:9')
    expect(ratioOfMonitor().style).toContain('aspect-ratio:16 / 9')
    click('[data-act="editor:toggleRatio"]')
    click('.jy-ed-ratio-pop button[data-ratio="original"]')
    await flush()
    expect(ratioOfMonitor().status).toBe('original')
    expect(ratioOfMonitor().style).toMatch(/aspect-ratio:\s*720 \/ 1280/)
  })

  it('图片素材的「原始比例」跟随图片 naturalWidth / naturalHeight', async () => {
    const doc = initialDocument()
    doc.clips = [{ id: 'clip-img', trackId: 'video-1', name: '封面.png', path: '/tmp/cover.png', kind: 'image', startUs: 0, durationUs: 3_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false }]
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: doc } }
    ctx.dp.render()
    await flush(); await flush()
    const image = document.querySelector('#sc-preview-image') as HTMLImageElement
    expect(image).not.toBeNull()
    Object.defineProperty(image, 'naturalWidth', { configurable: true, value: 1080 })
    Object.defineProperty(image, 'naturalHeight', { configurable: true, value: 1350 })
    image.dispatchEvent(new window.Event('load'))
    const monitor = document.querySelector('.jy-ed-monitor') as HTMLElement
    expect(monitor.getAttribute('data-preview-ratio')).toBe('original')
    expect(monitor.getAttribute('style') || '').toMatch(/aspect-ratio:\s*1080 \/ 1350/)
    expect(monitor.getAttribute('style') || '').toMatch(/--jy-preview-ratio:\s*0\.800000/)
  })

  it('切换 / 打开新文档时预览比例重置回「原始比例」，不沿用上一个文档选过的比例', async () => {
    const ratioOfMonitor = () => (document.querySelector('.jy-ed-monitor') as HTMLElement).getAttribute('data-preview-ratio')
    click('[data-act="editor:toggleRatio"]')
    click('.jy-ed-ratio-pop button[data-ratio="16:9"]')
    await flush()
    expect(ratioOfMonitor()).toBe('16:9')
    // 打开另一份文档（1080×1920）
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: initialDocument() } }
    ctx.dp.render()
    await flush(); await flush()
    expect(ratioOfMonitor()).toBe('original')
    // 新建工程同样重置为原始比例
    click('[data-act="editor:toggleRatio"]')
    click('.jy-ed-ratio-pop button[data-ratio="4:3"]')
    await flush()
    expect(ratioOfMonitor()).toBe('4:3')
    click('.jy-ed-menubtn')
    click('.jy-ed-menu-pop button[data-act="editor:newProject"]')
    await flush()
    click('#dp-confirm-modal .actions .btn.danger')
    await flush(); await flush()
    expect(ratioOfMonitor()).toBe('original')
  })

  it('播放器全屏按钮把播放器铺满界面（is-fullscreen），再点或按 Esc 退出', async () => {
    click('[data-act="editor:fullscreen"]')
    expect(document.querySelector('.jy-ed-panel-player')?.classList.contains('is-fullscreen')).toBe(true)
    expect(document.querySelector('[data-act="editor:fullscreen"]')?.getAttribute('title')).toBe('退出全屏')
    // Esc 退出
    for (const listener of (ctx.listeners.keydown || []).slice()) {
      listener({ key: 'Escape', target: document.body, preventDefault() {} })
    }
    await flush()
    expect(document.querySelector('.jy-ed-panel-player')?.classList.contains('is-fullscreen')).toBe(false)
    // 再点按钮进入后，再点按钮退出
    click('[data-act="editor:fullscreen"]')
    click('[data-act="editor:fullscreen"]')
    expect(document.querySelector('.jy-ed-panel-player')?.classList.contains('is-fullscreen')).toBe(false)
  })

  it('播放器预览里可以直接拖动并缩放元素：选中视频片段后拖角点放大、拖内部移动位置并保存', async () => {
    selectClip('clip-1')
    const layer = document.querySelector('.jy-ed-preview-layer.is-media') as HTMLElement | null
    expect(layer).not.toBeNull()
    expect(layer!.classList.contains('is-selected')).toBe(true)
    expect(layer!.querySelectorAll('.jy-ed-transform-handle')).toHaveLength(4)
    // jsdom 没有真实布局：每次重绘后重新给预览与图层提供固定尺寸
    const layerRect = () => ({ left: 0, top: 0, width: 180, height: 320, right: 180, bottom: 320, x: 0, y: 0, toJSON() {} })
    const mockRects = () => {
      const monitor = document.querySelector('.jy-ed-monitor') as HTMLElement
      vi.spyOn(monitor, 'getBoundingClientRect').mockReturnValue(layerRect())
      const currentLayer = document.querySelector('.jy-ed-preview-layer.is-media') as HTMLElement
      vi.spyOn(currentLayer, 'getBoundingClientRect').mockReturnValue(layerRect())
      return currentLayer
    }
    const dragLayer = mockRects()
    // 拖右下角：初始距中心约 hypot(90,160)=183.6；拖到 (225,400) 距中心约 hypot(135,240)=275.4 → scale ≈ 150
    const corner = dragLayer.querySelector('.jy-ed-transform-handle.is-se') as HTMLElement
    corner.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 180, clientY: 320 }))
    pointerRoot('pointermove', 225, 400)
    pointerRoot('pointerup', 225, 400)
    await flush(); await flush()
    const afterScale = ctx.saved[ctx.saved.length - 1]?.clips?.find(clip => clip.id === 'clip-1')
    expect(afterScale?.scale).toBeGreaterThan(100)
    // 拖内部移动位置：从 (90,160) 拖到 (126,180) → positionX = 36/180*100 = 20，positionY = 20/320*100 = 6.25 → 6.3
    const currentLayer = mockRects()
    currentLayer.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 90, clientY: 160 }))
    pointerRoot('pointermove', 126, 180)
    pointerRoot('pointerup', 126, 180)
    await flush(); await flush()
    const afterMove = ctx.saved[ctx.saved.length - 1]?.clips?.find(clip => clip.id === 'clip-1')
    expect(afterMove?.positionX).toBe(20)
    expect(afterMove?.positionY).toBe(6.3)
  })

  it('点击未选中的预览元素会选中它', async () => {
    selectClip('clip-1')
    // 选中音频片段，使视频层变为未选中
    selectClip('clip-2')
    expect(document.querySelector('.jy-ed-preview-layer.is-media.is-selected')).toBeNull()
    const monitor = document.querySelector('.jy-ed-monitor') as HTMLElement
    vi.spyOn(monitor, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 180, height: 320, right: 180, bottom: 320, x: 0, y: 0, toJSON() {} })
    const layer = document.querySelector('.jy-ed-preview-layer.is-media') as HTMLElement
    layer.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 }))
    expect(document.querySelector('.jy-ed-preview-layer.is-media.is-selected')).not.toBeNull()
  })

  it('从左侧素材拖到时间线轨道下方会新建轨道并放入片段；拖到已有轨道不新建轨道', async () => {
    // 先导入一个素材到左侧列表
    click('[data-act="editor:importMedia"]')
    const paths = document.querySelector('#dp-import-paths') as HTMLTextAreaElement
    paths.value = 'C:\\media\\extra.mp4'
    click('#dp-import-modal .actions .btn.primary')
    await flush(); await flush()
    const card = document.querySelector('.jy-ed-media-card[data-media-source="import"]') as HTMLElement
    expect(card).not.toBeNull()
    expect(card.getAttribute('draggable')).toBe('true')
    const fire = (el: Element, type: string, dataTransfer: unknown, clientX?: number, clientY?: number) => {
      const event = new window.Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
      if (clientX !== undefined) Object.defineProperty(event, 'clientX', { value: clientX })
      if (clientY !== undefined) Object.defineProperty(event, 'clientY', { value: clientY })
      el.dispatchEvent(event)
    }
    const drop = (target: Element, clientX: number, clientY: number) => {
      // 每次拖放后界面会整页重绘，素材卡片节点被替换，必须重新查询当前 DOM 里的卡片。
      const currentCard = document.querySelector('.jy-ed-media-card[data-media-source="import"]') as HTMLElement
      expect(currentCard).not.toBeNull()
      const dataTransfer = { effectAllowed: '', dropEffect: '', setData() {}, getData: () => '' }
      fire(currentCard, 'dragstart', dataTransfer)
      fire(target, 'dragover', dataTransfer, clientX, clientY)
      fire(target, 'drop', dataTransfer, clientX, clientY)
      fire(currentCard, 'dragend', dataTransfer)
    }
    const tracksBefore = document.querySelectorAll('.sc-track').length
    // 轨道下方（.jy-ed-lanes 底部）→ 新建轨道
    const lanes = document.querySelector('.jy-ed-lanes') as HTMLElement
    drop(lanes, 400, 400)
    await flush(); await flush()
    expect(document.querySelectorAll('.sc-track')).toHaveLength(tracksBefore + 1)
    const createdTrack = [...document.querySelectorAll('.sc-track')].pop() as HTMLElement
    expect(createdTrack.getAttribute('data-track-id')).toMatch(/^video-2/)
    expect(createdTrack.querySelector('.sc-clip')?.textContent).toContain('extra.mp4')
    // 视频素材拖到音频轨（类型不匹配）→ 不硬塞进音频轨，改为新建视频轨
    const lanesBefore = document.querySelectorAll('.sc-track').length
    const audioLane = document.querySelector('.sc-track[data-track-id="audio-1"] .sc-track-lane') as HTMLElement
    vi.spyOn(audioLane, 'getBoundingClientRect').mockReturnValue({ left: 170, top: 0, width: 1200, height: 56, right: 1370, bottom: 56, x: 170, y: 0, toJSON() {} })
    drop(audioLane, 700, 20)
    await flush(); await flush()
    expect(document.querySelectorAll('.sc-track')).toHaveLength(lanesBefore + 1)
    expect(document.querySelectorAll('.sc-track[data-track-id="audio-1"] .sc-clip')).toHaveLength(1)
  })

  it('音频素材可以拖到已有音频轨，不新建轨道', async () => {
    click('[data-act="editor:importMedia"]')
    const paths = document.querySelector('#dp-import-paths') as HTMLTextAreaElement
    paths.value = 'C:\media\voice.mp3'
    click('#dp-import-modal .actions .btn.primary')
    await flush(); await flush()
    const audioLane = document.querySelector('.sc-track[data-track-id="audio-1"] .sc-track-lane') as HTMLElement
    vi.spyOn(audioLane, 'getBoundingClientRect').mockReturnValue({ left: 170, top: 0, width: 1200, height: 56, right: 1370, bottom: 56, x: 170, y: 0, toJSON() {} })
    const tracksBefore = document.querySelectorAll('.sc-track').length
    const currentCard = document.querySelector('.jy-ed-media-card[data-media-source="import"]') as HTMLElement
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData() {}, getData: () => '' }
    const fire = (el: Element, type: string, clientX?: number, clientY?: number) => {
      const event = new window.Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
      if (clientX !== undefined) Object.defineProperty(event, 'clientX', { value: clientX })
      if (clientY !== undefined) Object.defineProperty(event, 'clientY', { value: clientY })
      el.dispatchEvent(event)
    }
    fire(currentCard, 'dragstart')
    fire(audioLane, 'dragover', 700, 20)
    fire(audioLane, 'drop', 700, 20)
    fire(currentCard, 'dragend')
    await flush(); await flush()
    expect(document.querySelectorAll('.sc-track')).toHaveLength(tracksBefore)
    expect(document.querySelectorAll('.sc-track[data-track-id="audio-1"] .sc-clip')).toHaveLength(2)
    expect(document.querySelectorAll('.sc-track[data-track-id="audio-1"] .sc-clip.is-audio')).toHaveLength(2)
  })

  it('标尺拖动播放头：每次重绘后仍跟随鼠标位置（不会因旧标尺节点 rect 为 0 而偏移）', async () => {
    const ruler = document.querySelector('.sc-ruler') as HTMLElement
    const rect = { left: 200, top: 0, width: 1200, height: 30, right: 1400, bottom: 30, x: 200, y: 0, toJSON() {} }
    vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue(rect)
    ruler.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 250, clientY: 10 }))
    const currentRuler = () => document.querySelector('.sc-ruler') as HTMLElement
    vi.spyOn(currentRuler(), 'getBoundingClientRect').mockReturnValue(rect)
    const move = (x: number) => {
      const target = currentRuler()
      vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(rect)
      target.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, clientX: x, clientY: 10 }))
    }
    // 鼠标相对标尺 left=250-200=50px → 默认 154px/s → 约 0.3247s
    move(250)
    const t1 = document.querySelector('[data-jy-time="current"]')?.textContent
    move(450)
    const t2 = document.querySelector('[data-jy-time="current"]')?.textContent
    move(600)
    const t3 = document.querySelector('[data-jy-time="current"]')?.textContent
    // 200px 与 150px 的位移都应按 154px/s 换算推进（t3 - t2 约 0.97s，而不是从头开始）
    expect(t2).not.toBe(t1)
    expect(t3).not.toBe(t2)
    const span = (document.querySelector('.sc-playhead') as HTMLElement).style.left
    // 鼠标 600，标尺 left=200 → 相对标尺 400px
    expect(Math.abs(parseFloat(span) - 400)).toBeLessThan(1)
  })

  it('拖片段右边缘裁剪长度：durationUs 缩短并保存', async () => {
    const before = document.querySelector('.sc-clip[data-id="clip-1"]')?.getAttribute('title')
    expect(before).toContain('00:00:06.000')
    const handle = document.querySelector('.sc-clip[data-id="clip-1"] .sc-clip-handle.right') as HTMLElement
    expect(handle).not.toBeNull()
    handle.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 400, clientY: 100 }))
    pointerRoot('pointermove', 400 - 77, 100)
    pointerRoot('pointerup', 400 - 77, 100)
    await flush(); await flush()
    const saved = ctx.saved[ctx.saved.length - 1]?.clips?.find(clip => clip.id === 'clip-1')
    expect(saved?.durationUs).toBeLessThan(6_000_000)
    expect(saved?.durationUs).toBeGreaterThan(4_900_000)
    expect(document.querySelector('.sc-clip[data-id="clip-1"]')?.getAttribute('title')).not.toBe(before)
  })

  it('播放中直接调用 DP.setMessage 的整页重绘不会打断播放', async () => {
    click('[data-act="editor:togglePlay"]')
    expect(document.querySelector('[data-act="editor:togglePlay"]')?.getAttribute('title')).toBe('暂停')
    const before = document.querySelector('[data-jy-time="current"]')?.textContent
    ctx.dp.setMessage('info', '一条测试消息')
    expect(document.querySelector('[data-act="editor:togglePlay"]')?.getAttribute('title')).toBe('暂停')
    await new Promise(resolve => setTimeout(resolve, 250))
    expect(document.querySelector('[data-jy-time="current"]')?.textContent).not.toBe(before)
    expect(document.querySelector('[data-act="editor:togglePlay"]')?.getAttribute('title')).toBe('暂停')
    expect(document.querySelector('.jy-toast')?.textContent).toBe('一条测试消息')
    click('[data-act="editor:togglePlay"]')
    expect(document.querySelector('[data-act="editor:togglePlay"]')?.getAttribute('title')).toBe('播放')
  })

  it('播放从视频片段跨到图片片段时，预览自动切换为 <img>', async () => {
    const doc = initialDocument()
    doc.clips = [
      { id: 'clip-v', trackId: 'video-1', name: 'v.mp4', path: '/tmp/v.mp4', kind: 'video', startUs: 0, durationUs: 2_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false },
      { id: 'clip-i', trackId: 'video-1', name: 'i.jpg', path: '/tmp/i.jpg', kind: 'image', startUs: 2_000_000, durationUs: 4_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false },
    ]
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: doc } }
    ctx.dp.render()
    await flush(); await flush()
    expect(document.querySelector('#sc-preview-video')).not.toBeNull()
    expect(document.querySelector('#sc-preview-image')).toBeNull()
    // 播放头移到 1.8s（视频片段尾部），播放 500ms 后进入图片片段
    const ruler = document.querySelector('.sc-ruler') as HTMLElement
    const rect = { left: 0, top: 0, width: 1200, height: 30, right: 1200, bottom: 30, x: 0, y: 0, toJSON() {} }
    vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue(rect)
    ruler.dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 154 * 1.8, clientY: 10 }))
    await flush()
    expect(document.querySelector('[data-jy-time="current"]')?.textContent).not.toBe('00:00:00:00')
    click('[data-act="editor:togglePlay"]')
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(document.querySelector('#sc-preview-image')).not.toBeNull()
    expect(document.querySelector('#sc-preview-video')).toBeNull()
    click('[data-act="editor:togglePlay"]')
  })

  it('裁剪时与同轨相邻片段重叠：拖动过程中即时显示错误提示且不改变片段', async () => {
    const doc = initialDocument()
    doc.clips = [
      { id: 'clip-v', trackId: 'video-1', name: 'v.mp4', path: '/tmp/v.mp4', kind: 'video', startUs: 0, durationUs: 2_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false },
      { id: 'clip-i', trackId: 'video-1', name: 'i.jpg', path: '/tmp/i.jpg', kind: 'image', startUs: 2_000_000, durationUs: 4_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false },
    ]
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: doc } }
    ctx.dp.render()
    await flush(); await flush()
    const handle = document.querySelector('.sc-clip[data-id="clip-v"] .sc-clip-handle.right') as HTMLElement
    handle.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 400, clientY: 100 }))
    pointerRoot('pointermove', 440, 100)
    const tip = document.querySelector('.sc-drag-tip')
    expect(tip).not.toBeNull()
    expect(tip?.classList.contains('is-error')).toBe(true)
    expect(tip?.textContent).toContain('已有片段')
    pointerRoot('pointerup', 440, 100)
    await flush(); await flush()
    expect(document.querySelector('.sc-clip[data-id="clip-v"]')?.getAttribute('title')).toContain('00:00:02.000')
  })

  it('视频素材拖到音频轨会新建视频轨，不把视频片段塞进音频轨', async () => {
    click('[data-act="editor:importMedia"]')
    const paths = document.querySelector('#dp-import-paths') as HTMLTextAreaElement
    paths.value = 'C:\\media\\v-only.mp4'
    click('#dp-import-modal .actions .btn.primary')
    await flush(); await flush()
    const audioLane = document.querySelector('.sc-track[data-track-id="audio-1"] .sc-track-lane') as HTMLElement
    vi.spyOn(audioLane, 'getBoundingClientRect').mockReturnValue({ left: 170, top: 0, width: 1200, height: 56, right: 1370, bottom: 56, x: 170, y: 0, toJSON() {} })
    const tracksBefore = document.querySelectorAll('.sc-track').length
    const card = document.querySelector('.jy-ed-media-card[data-media-source="import"]') as HTMLElement
    const dataTransfer = { effectAllowed: '', dropEffect: '', setData() {}, getData: () => '' }
    const fire = (el: Element, type: string, clientX?: number, clientY?: number) => {
      const event = new window.Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
      if (clientX !== undefined) Object.defineProperty(event, 'clientX', { value: clientX })
      if (clientY !== undefined) Object.defineProperty(event, 'clientY', { value: clientY })
      el.dispatchEvent(event)
    }
    fire(card, 'dragstart')
    fire(audioLane, 'dragover', 600, 20)
    fire(audioLane, 'drop', 600, 20)
    fire(card, 'dragend')
    await flush(); await flush()
    expect(document.querySelectorAll('.sc-track')).toHaveLength(tracksBefore + 1)
    const created = [...document.querySelectorAll('.sc-track')].pop() as HTMLElement
    expect(created.getAttribute('data-track-id')).toMatch(/^video-2/)
    expect(created.querySelector('.sc-clip')?.textContent).toContain('v-only.mp4')
    expect(document.querySelectorAll('.sc-track[data-track-id="audio-1"] .sc-clip')).toHaveLength(1)
  })

  it('时间线上音频 / 视频 / 图片片段分别显示波形、占位帧条与图片缩略图，class 与 data-kind 各自独立', async () => {
    const doc = initialDocument()
    doc.clips = [
      { id: 'clip-v', trackId: 'video-1', name: '镜头.mp4', path: '/tmp/video.mp4', kind: 'video', startUs: 0, durationUs: 2_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false },
      { id: 'clip-i', trackId: 'video-1', name: '封面.png', path: '/tmp/cover.png', kind: 'image', startUs: 2_000_000, durationUs: 2_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false },
      { id: 'clip-a', trackId: 'audio-1', name: '配音.mp3', path: '/tmp/audio.mp3', kind: 'audio', startUs: 0, durationUs: 4_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', fadeInUs: 0, fadeOutUs: 0, loudnessNormalize: false, voiceBeautify: false, audioTranslate: false },
    ] as ClipRecord[]
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: doc } }
    ctx.dp.render()
    await flush(); await flush()

    const video = document.querySelector('.sc-clip[data-id="clip-v"]') as HTMLElement
    const image = document.querySelector('.sc-clip[data-id="clip-i"]') as HTMLElement
    const audio = document.querySelector('.sc-clip[data-id="clip-a"]') as HTMLElement
    expect(video.classList.contains('is-video')).toBe(true)
    expect(video.querySelector('.jy-ed-thumbs-video')).not.toBeNull()
    expect(video.querySelector('img')).toBeNull()

    expect(image.classList.contains('is-image')).toBe(true)
    expect(image.classList.contains('is-video')).toBe(false)
    expect(image.querySelector('.jy-ed-thumbs-image')).not.toBeNull()
    expect(image.querySelector('img')?.getAttribute('src')).toBe('/api/drama/aipddcut/editor/media?path=' + encodeURIComponent('/tmp/cover.png'))

    expect(audio.classList.contains('is-audio')).toBe(true)
    const bars = audio.querySelectorAll('.jy-ed-wave i')
    expect(bars.length).toBeGreaterThan(8)
    expect(audio.querySelector('.jy-ed-thumbs')).toBeNull()
    expect(video.getAttribute('data-kind')).toBe('video')
    expect(image.getAttribute('data-kind')).toBe('image')
    expect(audio.getAttribute('data-kind')).toBe('audio')
  })

})

describe('左侧媒体面板空态', () => {
  it('没有导入素材也没有草稿素材时，空态文案为「还没有导入的素材，点击导入添加」', async () => {
    const emptyCtx = boot({ emptyLibrary: true })
    emptyCtx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: initialDocument() } }
    emptyCtx.dp.render()
    await flush(); await flush()
    const empty = [...document.querySelectorAll('.jy-ed-media-empty')].map(node => node.textContent)
    expect(empty).toEqual(['还没有导入的素材，点击导入添加'])
  })
})

describe('音频轨道不显示/不容纳视频片段', () => {
  let ctx: Booted

  beforeEach(async () => {
    ctx = boot()
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: initialDocument() } }
    ctx.dp.render()
    await flush()
    await flush()
  })

  it('把视频片段从视频轨拖到音频轨：被拒绝、保持原轨、错误提示可见', async () => {
    // 指针落在音频轨上（stub elementFromPoint 返回音频轨的元素，closest('.sc-track') 得到 audio-1）。
    const audioTrack = document.querySelector('.sc-track[data-track-id="audio-1"]') as HTMLElement
    expect(audioTrack).not.toBeNull()
    const audioLane = audioTrack.querySelector('.sc-track-lane') as HTMLElement
    vi.spyOn(audioTrack, 'closest').mockImplementation((selector: string) => (selector === '.sc-track' ? audioTrack : null))
    document.elementFromPoint = (() => audioLane) as typeof document.elementFromPoint

    const clipBefore = document.querySelector('.sc-clip[data-id="clip-1"]') as HTMLElement
    expect(clipBefore.closest('.sc-track')?.getAttribute('data-track-id')).toBe('video-1')
    clipBefore.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }))
    pointerRoot('pointermove', 400, 100)

    const tip = document.querySelector('.sc-drag-tip')
    expect(tip).not.toBeNull()
    expect(tip?.classList.contains('is-error')).toBe(true)
    expect(tip?.textContent).toContain('不能放到音频轨道')
    expect(tip?.textContent).toContain('视频片段')

    pointerRoot('pointerup', 400, 100)
    await flush(); await flush()
    // 片段仍在视频轨；音频轨只有原来的音频片段，没有视频片段。
    expect(document.querySelector('.sc-track[data-track-id="video-1"] .sc-clip[data-id="clip-1"]')).not.toBeNull()
    expect(document.querySelectorAll('.sc-track[data-track-id="audio-1"] .sc-clip')).toHaveLength(1)
    expect(document.querySelectorAll('.sc-track[data-track-id="audio-1"] .sc-clip.is-video')).toHaveLength(0)
    expect(document.querySelectorAll('.sc-track[data-track-id="audio-1"] .jy-ed-thumbs')).toHaveLength(0)
  })

  it('把音频片段从音频轨拖到视频轨：同样被拒绝并保持原轨', async () => {
    const videoTrack = document.querySelector('.sc-track[data-track-id="video-1"]') as HTMLElement
    const videoLane = videoTrack.querySelector('.sc-track-lane') as HTMLElement
    vi.spyOn(videoTrack, 'closest').mockImplementation((selector: string) => (selector === '.sc-track' ? videoTrack : null))
    document.elementFromPoint = (() => videoLane) as typeof document.elementFromPoint

    const audioClip = document.querySelector('.sc-clip[data-id="clip-2"]') as HTMLElement
    audioClip.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 500, clientY: 100 }))
    pointerRoot('pointermove', 800, 100)

    const tip = document.querySelector('.sc-drag-tip')
    expect(tip).not.toBeNull()
    expect(tip?.classList.contains('is-error')).toBe(true)
    expect(tip?.textContent).toContain('不能放到视频轨道')
    expect(tip?.textContent).toContain('音频片段')

    pointerRoot('pointerup', 800, 100)
    await flush(); await flush()
    expect(document.querySelector('.sc-track[data-track-id="audio-1"] .sc-clip[data-id="clip-2"]')).not.toBeNull()
    expect(document.querySelectorAll('.sc-track[data-track-id="video-1"] .sc-clip')).toHaveLength(1)
    expect(document.querySelectorAll('.sc-track[data-track-id="video-1"] .sc-clip.is-audio')).toHaveLength(0)
  })

  it('旧文档里音频轨已存有视频/图片片段：音频轨按音频样式显示，不出现视频样式、缩略图或图片', async () => {
    const legacy = initialDocument()
    legacy.clips = [
      { id: 'clip-1', trackId: 'video-1', name: '镜头.mp4', path: '/tmp/video.mp4', kind: 'video', startUs: 0, durationUs: 6_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false },
      // 历史错误数据：视频片段和图片片段落在音频轨
      { id: 'clip-bad-video', trackId: 'audio-1', name: '误入视频.mp4', path: '/tmp/bad.mp4', kind: 'video', startUs: 0, durationUs: 2_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '' },
      { id: 'clip-bad-image', trackId: 'audio-1', name: '误入图片.png', path: '/tmp/bad.png', kind: 'image', startUs: 2_000_000, durationUs: 2_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '' },
    ] as ClipRecord[]
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: legacy } }
    ctx.dp.render()
    await flush(); await flush()

    const audioLane = document.querySelector('.sc-track[data-track-id="audio-1"]')!
    const badVideo = audioLane.querySelector('.sc-clip[data-id="clip-bad-video"]') as HTMLElement
    const badImage = audioLane.querySelector('.sc-clip[data-id="clip-bad-image"]') as HTMLElement
    expect(badVideo).not.toBeNull()
    expect(badImage).not.toBeNull()
    for (const node of [badVideo, badImage]) {
      expect(node.classList.contains('is-audio')).toBe(true)
      expect(node.classList.contains('is-video')).toBe(false)
      expect(node.classList.contains('is-image')).toBe(false)
      expect(node.getAttribute('data-kind')).toBe('audio')
      expect(node.querySelector('.jy-ed-thumbs')).toBeNull()
      expect(node.querySelector('.jy-ed-thumbs-video')).toBeNull()
      expect(node.querySelector('img')).toBeNull()
      expect(node.querySelector('.jy-ed-wave')).not.toBeNull()
    }
    expect(audioLane.querySelectorAll('.sc-clip.is-video')).toHaveLength(0)
    expect(audioLane.querySelectorAll('.jy-ed-thumbs')).toHaveLength(0)
    // 视频轨自己的视频片段仍按视频样式显示。
    const goodVideo = document.querySelector('.sc-track[data-track-id="video-1"] .sc-clip[data-id="clip-1"]') as HTMLElement
    expect(goodVideo.classList.contains('is-video')).toBe(true)
    expect(goodVideo.querySelector('.jy-ed-thumbs-video')).not.toBeNull()
  })
})
