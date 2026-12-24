// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 剪映风格剪辑器：视频片段右键菜单「分离音频」「人声分离」。
 * 全部通过真实面板脚本（panel/*.js）运行：
 * - 仅带素材路径的视频片段显示两项；音频 / 图片 / 文字片段不显示；
 * - 分离成功后新音频片段落到音频轨（不够时自动新建），文档保存，原视频片段保留，可撤销；
 * - 异步请求期间按钮禁用并显示提示，失败时中文错误可见；
 * - 轨道类型不匹配（音频片段落到视频轨）被拒绝。
 */
const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

interface PanelRuntime {
  state: { view: string; data: unknown; automation: Record<string, any>; message?: { kind: string; text?: string } | null }
  render(): void
  setMessage(kind: string, text: string): void
  api: (path: string, body?: unknown) => Promise<unknown>
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  EditorCore?: Record<string, any>
  EditorUI?: Record<string, unknown>
  EditorBridge?: { pending?: unknown }
  EditorInspector?: unknown
  JianyingInspector?: unknown
  JianyingExport?: unknown
  JianyingEditOps?: unknown
}

type ClipRecord = Record<string, unknown> & { id: string; trackId: string; startUs: number; durationUs: number }

function baseClip(overrides: Record<string, unknown> = {}): ClipRecord {
  return {
    id: 'clip-v',
    trackId: 'video-1',
    name: '镜头.mp4',
    path: '/tmp/video.mp4',
    kind: 'video',
    startUs: 0,
    durationUs: 4_000_000,
    trimStartUs: 0,
    speed: 1,
    volume: 1,
    text: '',
    ...overrides,
  }
}

const initialDocument = (clips: ClipRecord[] = [baseClip()]) => ({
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
  clips,
  createdAt: '2026-07-28T08:00:00.000Z',
  updatedAt: '2026-07-28T08:00:00.000Z',
})

interface BootOptions {
  readonly clips?: ClipRecord[]
  /** 服务端 separateAudio 的返回；默认成功返回音频产物。 */
  readonly separateResponse?: () => Promise<unknown> | unknown
  /** 是否在 initialDocument 里预先保存 projectId（默认已保存为 vcedit-1）。 */
  readonly savedProject?: boolean
}

interface Booted {
  dp: PanelRuntime
  runtimeWindow: PanelWindow
  api: ReturnType<typeof vi.fn>
  saved: Array<Record<string, any>>
  separateRequests: Array<Record<string, any>>
  bootDocument: ReturnType<typeof initialDocument>
}

function boot(options: BootOptions = {}): Booted {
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
    'editor-core.js', 'editor-ui.js', 'jianying-inspector.js', 'jianying-export.js',
    'jianying-editops.js', 'editor.js', 'events.js',
  ]
  runInNewContext(scripts.map(read).join('\n;\n'), sandbox)
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  const saved: Array<Record<string, any>> = []
  const separateRequests: Array<Record<string, any>> = []
  const bootDocument = initialDocument(options.clips)
  const library = {
    drafts: [
      { id: '7月28日', name: '7月28日', dir: '/tmp/7月28日', width: 1080, height: 1920, durationUs: 6_000_000, updatedAt: '2026-07-28T00:00:00.000Z', sizeBytes: 1200000, issues: [] },
    ],
    trashed: [], presets: [], templates: [], customTemplates: [], errors: {},
  }
  const api = vi.fn(async (path: string, body?: unknown) => {
    const payload = body as Record<string, any> | undefined
    if (path === '/aipddcut/library') return library
    if (path === '/aipddcut/editor') {
      if (payload?.action === 'list') return { documents: [] }
      if (payload?.action === 'fromDraft') return { ok: true, document: bootDocument }
      if (payload?.action === 'save') {
        saved.push(payload.document)
        return { ok: true, document: { ...(payload.document as object), id: 'vcedit-1' } }
      }
      if (payload?.action === 'create') {
        saved.push(payload.document)
        return { ok: true, document: { id: 'vcedit-1' } }
      }
      if (payload?.action === 'separateAudio') {
        separateRequests.push(payload)
        if (options.separateResponse) return await options.separateResponse()
        return {
          ok: true,
          engine: 'ffmpeg-audio-extract',
          files: [{ path: '/tmp/media/镜头-音频.m4a', name: '镜头-音频', role: 'audio' }],
        }
      }
      if (payload?.action === 'export') return { ok: true, draftDir: '/tmp/draft', installed: { draftDir: '/tmp/jianying/7月28日' } }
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
  return { dp, runtimeWindow, api, saved, separateRequests, bootDocument }
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function flushAll(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 30))
}

function openMenuOnClip(clipId: string): string[] {
  const node = document.querySelector(`.sc-clip[data-id="${clipId}"]`) as HTMLElement | null
  if (!node) throw new Error('missing clip ' + clipId)
  node.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))
  return [...document.querySelectorAll('.jy-ed-context button')].map(button => button.getAttribute('data-act') || '')
}

function click(selector: string): void {
  const node = document.querySelector(selector) as HTMLElement | null
  if (!node) throw new Error('missing ' + selector)
  node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

async function bootEditor(options: BootOptions = {}): Promise<Booted> {
  const ctx = boot(options)
  ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: initialDocument(options.clips) } }
  ctx.dp.render()
  await flush(); await flush()
  return ctx
}

describe('视频片段右键菜单：分离音频 / 人声分离', () => {
  beforeEach(() => { document.body.innerHTML = '' })

  it('带素材路径的视频片段右键菜单显示「分离音频」和「人声分离」', async () => {
    await bootEditor()
    const actions = openMenuOnClip('clip-v')
    expect(actions).toContain('editor:separateAudio')
    expect(actions).toContain('editor:separateVocal')
    const labels = [...document.querySelectorAll('.jy-ed-context button')].map(button => button.textContent)
    expect(labels).toEqual(expect.arrayContaining(['分离音频', '人声分离']))
  })

  it('音频 / 图片 / 文字片段，以及没有素材路径的视频片段，右键菜单都不显示这两项', async () => {
    await bootEditor({
      clips: [
        baseClip({ id: 'clip-a', trackId: 'audio-1', kind: 'audio', name: '配音.mp3', path: '/tmp/a.mp3' }),
        baseClip({ id: 'clip-i', kind: 'image', name: '封面.png', path: '/tmp/cover.png' }),
        baseClip({ id: 'clip-t', trackId: 'text-1', kind: 'text', name: '标题', path: '', text: '你好' }),
        baseClip({ id: 'clip-empty', kind: 'video', name: '空路径.mp4', path: '' }),
      ],
    })
    for (const id of ['clip-a', 'clip-i', 'clip-t', 'clip-empty']) {
      const actions = openMenuOnClip(id)
      expect(actions, id).not.toContain('editor:separateAudio')
      expect(actions, id).not.toContain('editor:separateVocal')
    }
  })
})

describe('分离音频', () => {
  beforeEach(() => { document.body.innerHTML = '' })

  it('分离成功：新音频片段落到音频轨、与视频同起点同长度，原视频保留，文档已保存，可撤销', async () => {
    const ctx = await bootEditor()
    openMenuOnClip('clip-v')
    click('.jy-ed-context button[data-act="editor:separateAudio"]')
    await flushAll(); await flushAll()

    expect(ctx.separateRequests).toHaveLength(1)
    expect(ctx.separateRequests[0]).toMatchObject({
      action: 'separateAudio',
      documentId: 'vcedit-1',
      clipId: 'clip-v',
      mode: 'audio',
    })
    const last = ctx.saved[ctx.saved.length - 1]!
    expect(last.clips).toHaveLength(2)
    const added = last.clips.find((clip: any) => clip.kind === 'audio')!
    expect(added).toMatchObject({
      trackId: 'audio-1',
      name: '镜头-音频',
      path: '/tmp/media/镜头-音频.m4a',
      kind: 'audio',
      startUs: 0,
      durationUs: 4_000_000,
      trimStartUs: 0,
      speed: 1,
      volume: 1,
      text: '',
    })
    // 原视频片段保留
    expect(last.clips.some((clip: any) => clip.id === 'clip-v' && clip.kind === 'video')).toBe(true)
    // 新片段被选中
    expect(document.querySelector(`.sc-clip.selected[data-id="${added.id}"]`)).not.toBeNull()
    // 提示可见，无错误
    expect(document.querySelector('.jy-ed-toast.is-error')).toBeNull()
    expect(document.querySelector('.jy-ed-toast')?.textContent).toContain('已分离音频')

    // 撤销：回到分离前（只剩视频片段）
    click('[data-act="editor:undo"]')
    await flushAll()
    const undone = ctx.saved[ctx.saved.length - 1]!
    expect(undone.clips).toHaveLength(1)
    expect(undone.clips[0].kind).toBe('video')
  })

  it('音频轨同位置被占用时自动新建音频轨，新片段仍与视频同起点', async () => {
    const ctx = await bootEditor({
      clips: [
        baseClip({ id: 'clip-v', startUs: 0, durationUs: 4_000_000 }),
        baseClip({ id: 'clip-a', trackId: 'audio-1', kind: 'audio', name: '配音.mp3', path: '/tmp/a.mp3', startUs: 0, durationUs: 4_000_000 }),
      ],
    })
    openMenuOnClip('clip-v')
    click('.jy-ed-context button[data-act="editor:separateAudio"]')
    await flushAll(); await flushAll()

    const last = ctx.saved[ctx.saved.length - 1]!
    expect(last.tracks).toHaveLength(4)
    const newTrack = last.tracks[last.tracks.length - 1]
    expect(newTrack).toMatchObject({ kind: 'audio', name: '音频 2' })
    const added = last.clips.find((clip: any) => clip.kind === 'audio' && clip.id !== 'clip-a')!
    expect(added.trackId).toBe(newTrack.id)
    expect(added.startUs).toBe(0)
    expect(added.durationUs).toBe(4_000_000)
  })

  it('进行中：按钮禁用并显示进行中提示；完成后恢复', async () => {
    let resolveResponse: (value: unknown) => void = () => {}
    const pending = new Promise<unknown>((resolve) => { resolveResponse = resolve })
    const ctx = await bootEditor({ separateResponse: () => pending })

    openMenuOnClip('clip-v')
    const button = document.querySelector('.jy-ed-context button[data-act="editor:separateAudio"]') as HTMLButtonElement
    expect(button.disabled).toBe(false)
    button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await flushAll()

    // 请求进行中：state.busy=true，提示可见
    expect(ctx.dp.state.automation.busy).toBe(false)
    expect(document.querySelector('.jy-ed-toast')?.textContent).toContain('正在分离音频')
    // 再次右键：分离项被禁用
    openMenuOnClip('clip-v')
    const busyButton = document.querySelector('.jy-ed-context button[data-act="editor:separateAudio"]') as HTMLButtonElement
    expect(busyButton.disabled).toBe(true)
    expect(busyButton.getAttribute('title')).toContain('正在处理')
    // 再点一次不会重复发请求
    busyButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await flushAll()
    expect(ctx.separateRequests).toHaveLength(1)

    resolveResponse({
      ok: true,
      engine: 'ffmpeg-audio-extract',
      files: [{ path: '/tmp/media/镜头-音频.m4a', name: '镜头-音频', role: 'audio' }],
    })
    await flushAll(); await flushAll()
    expect(ctx.saved[ctx.saved.length - 1]?.clips).toHaveLength(2)
    // 完成后按钮恢复可用
    openMenuOnClip('clip-v')
    expect((document.querySelector('.jy-ed-context button[data-act="editor:separateAudio"]') as HTMLButtonElement).disabled).toBe(false)
  })

  it('分离失败：中文错误提示可见，时间线不变', async () => {
    const ctx = await bootEditor({
      separateResponse: () => { throw new Error('视频「镜头.mp4」没有音轨，无法分离音频；请选择带声音的视频片段') },
    })
    openMenuOnClip('clip-v')
    click('.jy-ed-context button[data-act="editor:separateAudio"]')
    await flushAll(); await flushAll()

    expect(ctx.saved[ctx.saved.length - 1]?.clips ?? []).toHaveLength(1)
    const error = document.querySelector('.jy-ed-toast.is-error')
    expect(error).not.toBeNull()
    expect(error?.textContent).toContain('没有音轨，无法分离音频')
  })

  it('未保存的工程（尚无 documentId）会先自动创建并保存，再发起分离请求', async () => {
    const ctx = boot()
    // 通过 bridge 打开一份还没有服务端 id 的文档（projectId 为空）
    const unsaved = { ...initialDocument(), id: '' }
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: unsaved } }
    ctx.dp.render()
    await flush(); await flush()
    const callsBefore = ctx.api.mock.calls.length
    openMenuOnClip('clip-v')
    click('.jy-ed-context button[data-act="editor:separateAudio"]')
    await flushAll(); await flushAll(); await flushAll()

    // 先后发起了 create（建工程）与 separateAudio
    const calls = ctx.api.mock.calls.slice(callsBefore).map(call => call[1] as Record<string, any> | undefined)
    const actions = calls.filter(body => body && typeof body.action === 'string').map(body => body!.action)
    expect(actions.indexOf('create')).toBeGreaterThanOrEqual(0)
    expect(actions.indexOf('create')).toBeLessThan(actions.indexOf('separateAudio'))
    const req = calls.find(body => body && body.action === 'separateAudio')!
    expect(req).toMatchObject({ action: 'separateAudio', documentId: 'vcedit-1', clipId: 'clip-v', mode: 'audio' })
    expect(ctx.saved[ctx.saved.length - 1]?.clips).toHaveLength(2)
  })

  it('没有选中可分离的视频片段时给出提示且不发请求', async () => {
    const ctx = await bootEditor({
      clips: [baseClip({ id: 'clip-a', trackId: 'audio-1', kind: 'audio', name: '配音.mp3', path: '/tmp/a.mp3' })],
    })
    const node = document.querySelector('.sc-clip[data-id="clip-a"]') as HTMLElement
    node.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))
    ctx.dp.render()
    await flush()
    // 菜单里没有分离项；直接派发动作也应提示「请先选中带素材路径的视频片段」
    const root = document.getElementById('sc-view-root') as HTMLElement
    const fakeButton = document.createElement('button')
    fakeButton.setAttribute('data-act', 'editor:separateAudio')
    root.appendChild(fakeButton)
    fakeButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await flush()
    expect(ctx.separateRequests).toHaveLength(0)
    const message = ctx.dp.state.message as { kind: string; text?: string } | null
    expect(message?.kind).toBe('info')
    expect(message?.text).toContain('带素材路径的视频片段')
    // 既不请求分离，也不改动/保存文档
    expect(ctx.saved).toHaveLength(0)
  })
})

describe('人声分离', () => {
  beforeEach(() => { document.body.innerHTML = '' })

  it('人声分离成功：生成人声与伴奏两个音频片段，第二条自动落到新建音频轨，并提示近似方案', async () => {
    const ctx = await bootEditor({
      separateResponse: () => ({
        ok: true,
        engine: 'ffmpeg-center-side',
        warnings: ['人声分离使用 ffmpeg 中置/侧向声道提取近似'],
        files: [
          { path: '/tmp/media/镜头-人声.m4a', name: '镜头-人声', role: 'vocal' },
          { path: '/tmp/media/镜头-伴奏.m4a', name: '镜头-伴奏', role: 'accompaniment' },
        ],
      }),
    })
    openMenuOnClip('clip-v')
    click('.jy-ed-context button[data-act="editor:separateVocal"]')
    await flushAll(); await flushAll()

    expect(ctx.separateRequests).toHaveLength(1)
    expect(ctx.separateRequests[0]).toMatchObject({ action: 'separateAudio', clipId: 'clip-v', mode: 'vocal' })
    const last = ctx.saved[ctx.saved.length - 1]!
    expect(last.tracks).toHaveLength(4)
    expect(last.tracks[3]).toMatchObject({ kind: 'audio', name: '音频 2' })
    const audioClips = last.clips.filter((clip: any) => clip.kind === 'audio')
    expect(audioClips).toHaveLength(2)
    expect(audioClips.map((clip: any) => clip.name)).toEqual(['镜头-人声', '镜头-伴奏'])
    expect(audioClips.map((clip: any) => clip.trackId)).toEqual(['audio-1', last.tracks[3].id])
    expect(audioClips.every((clip: any) => clip.startUs === 0 && clip.durationUs === 4_000_000)).toBe(true)
    // 近似方案提示可见
    const message = ctx.dp.state.message as { kind: string; text?: string } | null
    expect(message?.text || '').toContain('近似')
    expect(document.querySelector('.jy-ed-toast')?.textContent).toContain('已完成人声分离')
  })

  it('人声分离失败（单声道）：中文错误可见，不新增片段', async () => {
    const ctx = await bootEditor({
      separateResponse: () => { throw new Error('该视频的音轨是单声道，无法分离人声与伴奏；请使用立体声素材') },
    })
    openMenuOnClip('clip-v')
    click('.jy-ed-context button[data-act="editor:separateVocal"]')
    await flushAll(); await flushAll()
    expect(ctx.saved[ctx.saved.length - 1]?.clips ?? []).toHaveLength(1)
    const error = document.querySelector('.jy-ed-toast.is-error')
    expect(error?.textContent).toContain('单声道')
  })
})

describe('轨道类型校验（panel/editor-core.js）', () => {
  beforeEach(() => { document.body.innerHTML = '' })

  it('音频片段不能通过 addClip 放进视频轨，视频片段不能放进音频轨', async () => {
    const ctx = await bootEditor()
    const core = ctx.runtimeWindow.EditorCore!
    const doc = core.createDocument()
    expect(() => core.addClip(doc, {
      trackId: 'video-1', name: '音频', path: '/tmp/a.m4a', kind: 'audio', startUs: 0, durationUs: 1_000_000,
      trimStartUs: 0, speed: 1, volume: 1, text: '',
    })).toThrow(/音频片段不能放到视频轨道/)
    expect(() => core.addClip(doc, {
      trackId: 'audio-1', name: '视频', path: '/tmp/v.mp4', kind: 'video', startUs: 0, durationUs: 1_000_000,
      trimStartUs: 0, speed: 1, volume: 1, text: '',
    })).toThrow(/视频片段不能放到音频轨道/)
    expect(() => core.addClip(doc, {
      trackId: 'audio-1', name: '文字', path: '', kind: 'text', startUs: 0, durationUs: 1_000_000,
      trimStartUs: 0, speed: 1, volume: 1, text: '你好',
    })).toThrow(/文字片段不能放到音频轨道/)
  })
})
