// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * AI 剪映剪辑工作区预览播放器遵循轨道设置：
 * - 轨道 muted 静音、hidden 隐藏生效；
 * - 多条视频轨按导出叠层顺序叠加；视频轨自带声音在预览里始终静音（与导出只混音频轨一致）；
 * - 音频轨片段在播放时真正发声，随播放头起止、切换片段、seek、暂停、循环播放保持同步；
 * - 多音频轨同时播放（混音），尊重片段 volume；
 * - 暂停 / 拖动播放头 / 停止播放 / 离开剪辑界面时清理全部预览媒体元素，不残留幽灵声音。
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
  JianyingInspector?: unknown
  JianyingExport?: unknown
  JianyingEditOps?: unknown
}

type ClipRecord = Record<string, unknown> & { id: string; trackId: string; startUs: number; durationUs: number }
type TrackRecord = { id: string; kind: 'video' | 'audio' | 'text'; name: string; locked: boolean; muted: boolean; hidden: boolean }

function track(id: string, kind: TrackRecord['kind'], extra: Partial<TrackRecord> = {}): TrackRecord {
  return { id, kind, name: id, locked: false, muted: false, hidden: false, ...extra }
}

function videoClip(id: string, trackId: string, extra: Partial<ClipRecord> = {}): ClipRecord {
  return {
    id, trackId, name: id + '.mp4', path: '/tmp/' + id + '.mp4', kind: 'video',
    startUs: 0, durationUs: 6_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '',
    scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false,
    ...extra,
  }
}

function audioClip(id: string, trackId: string, extra: Partial<ClipRecord> = {}): ClipRecord {
  return {
    id, trackId, name: id + '.mp3', path: '/tmp/' + id + '.mp3', kind: 'audio',
    startUs: 0, durationUs: 6_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '',
    fadeInUs: 0, fadeOutUs: 0, loudnessNormalize: false, voiceBeautify: false, audioTranslate: false,
    ...extra,
  }
}

function textClip(id: string, trackId: string, text: string, extra: Partial<ClipRecord> = {}): ClipRecord {
  return {
    id, trackId, name: text, path: '', kind: 'text',
    startUs: 0, durationUs: 6_000_000, trimStartUs: 0, speed: 1, volume: 1, text,
    scale: 100, uniformScale: true, positionX: 0, positionY: 0, rotation: 0, opacity: 1,
    ...extra,
  }
}

function makeDocument(tracks: TrackRecord[], clips: ClipRecord[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'vcedit-1', name: '7月28日', width: 1080, height: 1920, fps: 30, playheadUs: 0,
    tracks, clips,
    createdAt: '2026-07-28T08:00:00.000Z', updatedAt: '2026-07-28T08:00:00.000Z',
    ...extra,
  }
}

/**
 * 预览里的媒体元素（editor.js 创建的 <audio> 不挂进 DOM）。
 * jsdom 不实现媒体播放，这里在 HTMLMediaElement 原型上记录 play / pause 调用，
 * 再按 tagName 区分 <audio> 与 <video>。
 */
let played: HTMLMediaElement[] = []
let paused: HTMLMediaElement[] = []

function playedAudios(): HTMLAudioElement[] {
  return played.filter((element): element is HTMLAudioElement => element.tagName === 'AUDIO')
}

function pausedAudios(): HTMLAudioElement[] {
  return paused.filter((element): element is HTMLAudioElement => element.tagName === 'AUDIO')
}

/** 最新一次发声的指定片段 <audio>（同一片段被静音/取消静音后会重新创建元素）。 */
function latestAudio(id: string): HTMLAudioElement | undefined {
  return [...playedAudios()].reverse().find(element => element.getAttribute('data-clip-id') === id)
}

function installMediaSpies(): void {
  played = []
  paused = []
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    played.push(this)
    return Promise.resolve()
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    paused.push(this)
  })
}

interface Booted {
  dp: PanelRuntime
  runtimeWindow: PanelWindow & Record<string, unknown>
  listeners: Record<string, Array<(event: unknown) => void>>
}

function boot(): Booted {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer" class="dp-config"></div>'
  const listeners: Record<string, Array<(event: unknown) => void>> = {}
  const runtimeWindow = {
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
  }
  const panelWindow: PanelWindow & Record<string, unknown> = runtimeWindow
  const sandbox = {
    window: panelWindow,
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
  const dp = panelWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  const library = { drafts: [], trashed: [], presets: [], templates: [], customTemplates: [], errors: {} }
  dp.api = vi.fn(async (path: string, body?: unknown) => {
    const payload = body as { action?: string; document?: object } | undefined
    if (path === '/aipddcut/library') return library
    if (path === '/aipddcut/editor') {
      if (payload?.action === 'list') return { documents: [] }
      if (payload?.action === 'save' || payload?.action === 'create') return { ok: true, document: { ...payload.document, id: 'vcedit-1' } }
      return { ok: true }
    }
    return {}
  })
  dp.state.view = 'aipddcut-ai'
  dp.state.data = { settings: { workspaceDir: '/tmp/workspace', aipddcutDir: '', aspectRatio: '9:16' }, projects: [], jobs: [] }
  dp.state.automation = {
    tab: 'library', mode: '', templateType: 'voiceover', templateName: '', libraryFilter: 'all', libraryCategory: '',
    brief: '', media: '', aspect: '', style: 'voiceover', duration: '30', plan: null, automationId: '', record: null,
    error: '', busy: false, libraryErrors: {}, automations: [], automationsLoading: false, presetApplyId: '',
    library: { drafts: [], trashed: [], presets: [], templates: [], customTemplates: [] },
    jy: { nav: 'editor', query: '', showDeleted: false, showSearch: false, loaded: true, loading: false, view: 'grid' },
  }
  return { dp, runtimeWindow: panelWindow, listeners }
}

function click(selector: string): void {
  const node = document.querySelector(selector) as HTMLElement | null
  if (!node) throw new Error('missing ' + selector)
  node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

/** 点击标尺把播放头定位到指定秒数（默认缩放 154px/s）。 */
function seekToSeconds(seconds: number): void {
  const ruler = document.querySelector('.sc-ruler') as HTMLElement | null
  if (!ruler) throw new Error('missing .sc-ruler')
  vi.spyOn(ruler, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 4000, height: 30, right: 4000, bottom: 30, x: 0, y: 0, toJSON() {} })
  ruler.dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 154 * seconds, clientY: 10 }))
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function layers(): HTMLElement[] {
  return [...document.querySelectorAll('.jy-ed-monitor .jy-ed-preview-layer.is-media')] as HTMLElement[]
}

function layerIds(): string[] {
  return layers().map(node => node.getAttribute('data-preview-clip') || '')
}

describe('剪辑预览遵循轨道设置', () => {
  let ctx: Booted

  async function open(document_: Record<string, unknown>): Promise<void> {
    ctx = boot()
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: document_ } }
    ctx.dp.render()
    await flush(); await flush()
  }

  beforeEach(() => {
    installMediaSpies()
  })

  afterEach(() => {
    // 测试失败时也要停掉播放计时器，避免残留的 tick 污染下一个用例。
    const playButton = document.querySelector('[data-act="editor:togglePlay"]') as HTMLElement | null
    if (playButton && playButton.getAttribute('title') === '暂停') {
      playButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    }
    vi.restoreAllMocks()
  })

  it('多视频轨按导出叠层顺序叠加：后加入的片段盖在上面，顶层视频元素带 #sc-preview-video', async () => {
    await open(makeDocument(
      [track('video-1', 'video'), track('video-2', 'video')],
      [videoClip('v1', 'video-1'), videoClip('v2', 'video-2')],
    ))
    expect(layerIds()).toEqual(['v1', 'v2'])
    const videos = [...document.querySelectorAll('.jy-ed-monitor .jy-ed-preview-layer.is-media video')] as HTMLVideoElement[]
    expect(videos).toHaveLength(2)
    // 底层不带 id，最顶层视频带 id
    expect(videos[0]!.id).toBe('')
    expect(videos[1]!.id).toBe('sc-preview-video')
    // jsdom 里 muted 属性不反射到 .muted property，检查 HTML 属性；播放时还会强制 muted = true
    expect(videos.every(video => video.hasAttribute('muted'))).toBe(true)
    expect(document.querySelector('.jy-ed-monitor')?.getAttribute('data-preview-clip')).toBe('v2')
    expect(document.querySelector('.jy-ed-monitor')?.getAttribute('data-preview-kind')).toBe('video')
  })

  it('隐藏视频轨：该轨画面立即从预览消失；全部隐藏时回到空画面', async () => {
    await open(makeDocument(
      [track('video-1', 'video'), track('video-2', 'video')],
      [videoClip('v1', 'video-1'), videoClip('v2', 'video-2')],
    ))
    click('.sc-track[data-track-id="video-1"] button[data-act="editor:hideTrack"]')
    await flush()
    expect(layerIds()).toEqual(['v2'])
    expect(document.querySelector('#sc-preview-video')).not.toBeNull()
    expect(document.querySelector('.jy-ed-monitor')?.getAttribute('data-preview-clip')).toBe('v2')

    click('.sc-track[data-track-id="video-2"] button[data-act="editor:hideTrack"]')
    await flush()
    expect(layerIds()).toEqual([])
    expect(document.querySelector('.sc-preview-empty')).not.toBeNull()
    expect(document.querySelector('.jy-ed-monitor')?.getAttribute('data-preview-clip')).toBe('')
  })

  it('播放多层视频时每一层都按播放头同步播放且全部静音；播放中隐藏顶层视频轨后画面与播放跟随新的图层集合', async () => {
    await open(makeDocument(
      [track('video-1', 'video'), track('video-2', 'video')],
      [videoClip('v1', 'video-1'), videoClip('v2', 'video-2')],
    ))
    click('[data-act="editor:togglePlay"]')
    await wait(150)
    const videos = [...document.querySelectorAll('.jy-ed-monitor video')] as HTMLVideoElement[]
    expect(videos).toHaveLength(2)
    expect(videos.every(video => video.muted)).toBe(true)
    expect(videos.every(video => played.includes(video))).toBe(true)
    // 第二个片段在时间线上被同步定位到当前播放头偏移
    expect(videos.every(video => video.currentTime > 0)).toBe(true)

    // 播放中隐藏顶层视频轨：画面只剩 v1，v2 元素被移除
    click('.sc-track[data-track-id="video-2"] button[data-act="editor:hideTrack"]')
    await wait(150)
    expect(layerIds()).toEqual(['v1'])
    expect(document.querySelector('.jy-ed-monitor')?.getAttribute('data-preview-clip')).toBe('v1')
    expect((document.querySelector('#sc-preview-video') as HTMLVideoElement).muted).toBe(true)
    click('[data-act="editor:togglePlay"]')
  })

  it('静音视频轨只影响声音不影响画面：图层仍在，且视频始终静音、不创建音频元素', async () => {
    await open(makeDocument(
      [track('video-1', 'video'), track('video-2', 'video')],
      [videoClip('v1', 'video-1'), videoClip('v2', 'video-2')],
    ))
    click('.sc-track[data-track-id="video-1"] button[data-act="editor:muteTrack"]')
    await flush()
    expect(layerIds()).toEqual(['v1', 'v2'])
    expect(document.querySelector('.jy-ed-monitor')?.getAttribute('data-preview-clip')).toBe('v2')

    click('[data-act="editor:togglePlay"]')
    await wait(150)
    // 导出只混音频轨、忽略视频轨声音：预览播放视频轨时不会创建 / 播放任何 <audio>
    expect(playedAudios()).toHaveLength(0)
    const videos = [...document.querySelectorAll('.jy-ed-monitor video')] as HTMLVideoElement[]
    expect(videos.length).toBe(2)
    expect(videos.every(video => video.muted)).toBe(true)
    expect(played.some(element => element.tagName === 'VIDEO')).toBe(true)
    click('[data-act="editor:togglePlay"]')
  })

  it('音频轨在播放时创建 <audio> 并发声，多音频轨同时播放（混音），遵循片段 volume 并钳制到 0..1', async () => {
    await open(makeDocument(
      [track('video-1', 'video'), track('audio-1', 'audio'), track('audio-2', 'audio')],
      [videoClip('v1', 'video-1'), audioClip('a1', 'audio-1', { volume: 0.5 }), audioClip('a2', 'audio-2', { volume: 2 })],
    ))
    expect(playedAudios()).toHaveLength(0)
    click('[data-act="editor:togglePlay"]')
    await wait(150)
    // 播放中每次 tick 都会 play 同一批元素，按元素去重
    expect(new Set(playedAudios()).size).toBe(2)
    const a1 = latestAudio('a1')
    const a2 = latestAudio('a2')
    expect(a1).toBeDefined()
    expect(a2).toBeDefined()
    expect(a1!.getAttribute('src')).toBe('/api/drama/aipddcut/editor/media?path=' + encodeURIComponent('/tmp/a1.mp3'))
    expect(a2!.getAttribute('src')).toBe('/api/drama/aipddcut/editor/media?path=' + encodeURIComponent('/tmp/a2.mp3'))
    expect(a1!.volume).toBe(0.5)
    // 片段音量 2 超过 <audio>.volume 上限，按 1 播放
    expect(a2!.volume).toBe(1)
    expect(played).toContain(a1)
    expect(played).toContain(a2)
    click('[data-act="editor:togglePlay"]')
  })

  it('静音 / 隐藏音频轨立即停掉该轨声音，取消后恢复播放', async () => {
    await open(makeDocument(
      [track('video-1', 'video'), track('audio-1', 'audio')],
      [videoClip('v1', 'video-1'), audioClip('a1', 'audio-1')],
    ))
    click('[data-act="editor:togglePlay"]')
    await wait(150)
    const first = latestAudio('a1')
    expect(first).toBeDefined()
    expect(playedAudios()).toContain(first)

    // 播放中静音音频轨：该轨音频被暂停并移除源
    click('.sc-track[data-track-id="audio-1"] button[data-act="editor:muteTrack"]')
    await flush()
    expect(pausedAudios()).toContain(first)
    expect(first!.getAttribute('src')).toBeNull()
    // 只观察音频元素的播放 / 暂停（视频层的 tick 不受影响）
    const audioPlayedCountAfterMute = playedAudios().length
    const audioPausedCountAfterMute = pausedAudios().length
    await wait(250)
    // 静音期间 tick 不再重新播放该轨
    expect(playedAudios().length).toBe(audioPlayedCountAfterMute)
    expect(pausedAudios().length).toBe(audioPausedCountAfterMute)

    // 取消静音：重新创建并播放
    click('.sc-track[data-track-id="audio-1"] button[data-act="editor:muteTrack"]')
    await wait(150)
    const second = latestAudio('a1')
    expect(second).toBeDefined()
    expect(playedAudios()).toContain(second)
    expect(second!.getAttribute('src')).toBe('/api/drama/aipddcut/editor/media?path=' + encodeURIComponent('/tmp/a1.mp3'))

    // 隐藏音频轨同样停止声音
    click('.sc-track[data-track-id="audio-1"] button[data-act="editor:hideTrack"]')
    await flush()
    expect(pausedAudios()).toContain(second)
    expect(second!.getAttribute('src')).toBeNull()
    click('[data-act="editor:togglePlay"]')
  })

  it('片段音量 <= 0 时不发声', async () => {
    await open(makeDocument(
      [track('audio-1', 'audio'), track('audio-2', 'audio')],
      [audioClip('a1', 'audio-1', { volume: 0 }), audioClip('a2', 'audio-2', { volume: -1 })],
    ))
    click('[data-act="editor:togglePlay"]')
    await wait(150)
    expect(playedAudios()).toHaveLength(0)
    click('[data-act="editor:togglePlay"]')
  })

  it('音频片段随播放头起止：播放头进入片段才开始发声，越过片段结束即停', async () => {
    await open(makeDocument(
      [track('video-1', 'video'), track('audio-1', 'audio')],
      [videoClip('v1', 'video-1'), audioClip('a1', 'audio-1', { startUs: 2_000_000, durationUs: 1_000_000 })],
    ))
    // 播放头在 0：不在音频区间，播放不发出音频
    click('[data-act="editor:togglePlay"]')
    await wait(150)
    expect(playedAudios()).toHaveLength(0)
    click('[data-act="editor:togglePlay"]')
    await flush()

    // 定位到音频片段尾部（2.9s）再播放：先发声，越过 3s 后停止
    seekToSeconds(2.9)
    await flush()
    click('[data-act="editor:togglePlay"]')
    await wait(50)
    const audio = latestAudio('a1')
    expect(audio).toBeDefined()
    expect(playedAudios()).toContain(audio)
    await wait(450)
    expect(pausedAudios()).toContain(audio)
    expect(audio!.getAttribute('src')).toBeNull()
    click('[data-act="editor:togglePlay"]')
  })

  it('暂停、拖动播放头（暂停态）、离开剪辑界面都会暂停并清理全部预览媒体', async () => {
    await open(makeDocument(
      [track('video-1', 'video'), track('audio-1', 'audio')],
      [videoClip('v1', 'video-1'), audioClip('a1', 'audio-1')],
    ))
    click('[data-act="editor:togglePlay"]')
    await wait(150)
    const first = latestAudio('a1')!
    expect(first).toBeDefined()

    // 暂停
    click('[data-act="editor:togglePlay"]')
    await flush()
    expect(pausedAudios()).toContain(first)
    expect(first.getAttribute('src')).toBeNull()
    const playedAfterPause = playedAudios().length

    // 暂停态拖动播放头 / 点击标尺：不产生也不会残留音频
    seekToSeconds(1)
    await flush()
    expect(playedAudios().length).toBe(playedAfterPause)
    expect(playedAudios().every(element => element.getAttribute('src') === null)).toBe(true)

    // 再次播放后离开剪辑界面（回到首页）：音频被暂停并清理，计时器停止
    click('[data-act="editor:togglePlay"]')
    await wait(150)
    const second = latestAudio('a1')!
    expect(second.getAttribute('src')).not.toBeNull()
    click('.jy-ed-topbar-right [data-act="editor:backHome"]')
    await flush()
    expect(pausedAudios()).toContain(second)
    expect(second.getAttribute('src')).toBeNull()
    const playedAfterLeave = played.length
    await wait(250)
    expect(played.length).toBe(playedAfterLeave)
  })

  it('循环播放回到开头时，音频元素重新对齐到片段起点', async () => {
    await open(makeDocument(
      [track('video-1', 'video'), track('audio-1', 'audio')],
      [videoClip('v1', 'video-1', { durationUs: 1_000_000 }), audioClip('a1', 'audio-1', { durationUs: 1_000_000 })],
    ))
    click('[data-act="editor:toggleLoop"]')
    await flush()
    seekToSeconds(0.95)
    await flush()
    click('[data-act="editor:togglePlay"]')
    await wait(350)
    const audio = latestAudio('a1')
    expect(audio).toBeDefined()
    expect(audio!.getAttribute('src')).not.toBeNull()
    // 循环回到 0 后 currentTime 被校正回片段起点附近
    expect(audio!.currentTime).toBeLessThan(0.5)
    click('[data-act="editor:togglePlay"]')
  })

  it('隐藏文字轨后文字叠加层消失，取消隐藏后恢复', async () => {
    await open(makeDocument(
      [track('video-1', 'video'), track('text-1', 'text')],
      [videoClip('v1', 'video-1'), textClip('t1', 'text-1', '你好世界')],
    ))
    expect(document.querySelector('.jy-ed-monitor .sc-preview-text')?.textContent).toBe('你好世界')
    click('.sc-track[data-track-id="text-1"] button[data-act="editor:hideTrack"]')
    await flush()
    expect(document.querySelector('.jy-ed-monitor .sc-preview-text')).toBeNull()
    expect(document.querySelector('.jy-ed-monitor')?.getAttribute('data-preview-text')).toBe('')
    click('.sc-track[data-track-id="text-1"] button[data-act="editor:hideTrack"]')
    await flush()
    expect(document.querySelector('.jy-ed-monitor .sc-preview-text')?.textContent).toBe('你好世界')
  })
})
