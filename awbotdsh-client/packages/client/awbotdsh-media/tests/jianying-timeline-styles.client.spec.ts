// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 剪映时间线片段样式：音频 = 音频样式 + 波形柱状图；视频 = 视频样式 + 占位缩略帧条；
 * 图片 = 独立图片样式 + 图片缩略图平铺；文字 = 文字样式。
 * 通过真实面板脚本（panel/editor.js）在沙箱里运行，并锁定 panel/jianying-editor.css 的声明值。
 */
const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')
const stylesheet = readFileSync(resolve(panelDir, 'jianying-editor.css'), 'utf8')

/** 取第一条（非 `:hover` / `.selected` 等变体）声明的规则体。 */
function ruleBody(selector: string): string {
  const pattern = new RegExp('(?:^|\\n)' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}')
  const match = pattern.exec(stylesheet)
  if (match?.[1] === undefined) throw new Error('jianying-editor.css 缺少规则：' + selector)
  return match[1]
}

interface PanelRuntime {
  state: { view: string; data: unknown; automation: Record<string, any> }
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

function clip(overrides: ClipRecord): ClipRecord {
  return {
    trimStartUs: 0, speed: 1, volume: 1, text: '', scale: 100, uniformScale: true,
    positionX: 0, positionY: 0, rotation: 0, opacity: 1, stabilize: false,
    ...overrides,
  }
}

function mixedDocument() {
  return {
    id: 'vcedit-1',
    name: '多类型时间线',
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
      clip({ id: 'clip-v', trackId: 'video-1', name: '镜头.mp4', path: '/tmp/video.mp4', kind: 'video', startUs: 0, durationUs: 3_000_000 }),
      clip({ id: 'clip-i', trackId: 'video-1', name: '封面.png', path: '/tmp/cover.png', kind: 'image', startUs: 3_000_000, durationUs: 3_000_000 }),
      clip({ id: 'clip-a', trackId: 'audio-1', name: '配音.mp3', path: '/tmp/audio.mp3', kind: 'audio', startUs: 0, durationUs: 4_000_000 }),
      clip({ id: 'clip-t', trackId: 'text-1', name: '标题', path: '', kind: 'text', startUs: 0, durationUs: 2_000_000, text: '标题' }),
    ] as ClipRecord[],
    createdAt: '2026-07-28T08:00:00.000Z',
    updatedAt: '2026-07-28T08:00:00.000Z',
  }
}

interface Booted {
  dp: PanelRuntime
  runtimeWindow: PanelWindow & Record<string, unknown>
  saved: Array<{ clips: ClipRecord[] }>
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
    'editor-core.js', 'editor-ui.js', 'jianying-inspector.js', 'jianying-export.js',
    'jianying-editops.js', 'editor.js', 'events.js',
  ]
  runInNewContext(scripts.map(read).join('\n;\n'), sandbox)
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  const saved: Array<{ clips: ClipRecord[] }> = []
  const api = vi.fn(async (path: string, body?: unknown) => {
    const payload = body as Record<string, any> | undefined
    if (path === '/aipddcut/library') return { drafts: [], trashed: [], presets: [], templates: [], customTemplates: [], errors: {} }
    if (path === '/aipddcut/editor') {
      if (payload?.action === 'list') return { documents: [] }
      if (payload?.action === 'fromDraft') return { ok: true, document: mixedDocument() }
      if (payload?.action === 'save') {
        saved.push(payload.document as { clips: ClipRecord[] })
        return { ok: true, document: { ...(payload.document as object), id: 'vcedit-1' } }
      }
      if (payload?.action === 'create') return { ok: true, document: { id: 'vcedit-1' } }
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
  return { dp, runtimeWindow, saved }
}

function click(selector: string): void {
  const node = document.querySelector(selector) as HTMLElement | null
  if (!node) throw new Error('missing ' + selector)
  node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function clipNode(id: string): HTMLElement {
  const node = document.querySelector(`.sc-clip[data-id="${id}"]`) as HTMLElement | null
  if (!node) throw new Error('missing clip ' + id)
  return node
}

describe('时间线片段按素材类型显示不同样式', () => {
  let ctx: Booted

  beforeEach(async () => {
    ctx = boot()
    ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: mixedDocument() } }
    ctx.dp.render()
    await flush()
    await flush()
  })

  it('四类片段各有独立的 class 与 data-kind，图片不再与视频共用 is-video', () => {
    const video = clipNode('clip-v')
    const image = clipNode('clip-i')
    const audio = clipNode('clip-a')
    const text = clipNode('clip-t')

    expect(video.classList.contains('is-video')).toBe(true)
    expect(video.classList.contains('is-image')).toBe(false)
    expect(video.getAttribute('data-kind')).toBe('video')

    expect(image.classList.contains('is-image')).toBe(true)
    expect(image.classList.contains('is-video')).toBe(false)
    expect(image.classList.contains('is-audio')).toBe(false)
    expect(image.getAttribute('data-kind')).toBe('image')

    expect(audio.classList.contains('is-audio')).toBe(true)
    expect(audio.classList.contains('is-image')).toBe(false)
    expect(audio.getAttribute('data-kind')).toBe('audio')

    expect(text.classList.contains('is-text')).toBe(true)
    expect(text.getAttribute('data-kind')).toBe('text')
  })

  it('音频片段：音频样式 + 铺满片段宽度的波形柱状图，柱高有起伏且确定性不变', () => {
    const audio = clipNode('clip-a')
    const wave = audio.querySelector('.jy-ed-wave') as HTMLElement | null
    expect(wave).not.toBeNull()
    expect(wave!.getAttribute('aria-hidden')).toBe('true')
    const bars = [...wave!.querySelectorAll('i')]
    // 4 秒音频 → 4 * 24 = 96 根柱子
    expect(bars).toHaveLength(96)
    const heights = bars.map(bar => (bar as HTMLElement).style.height)
    expect(heights.every(height => /^\d+%$/.test(height))).toBe(true)
    expect(new Set(heights).size).toBeGreaterThan(5)
    expect(Math.min(...heights.map(height => Number.parseFloat(height)))).toBeGreaterThanOrEqual(18)
    expect(Math.max(...heights.map(height => Number.parseFloat(height)))).toBeLessThanOrEqual(100)
    // 同一片段再次渲染，柱高完全一致（不随每次渲染抖动）
    ctx.dp.render()
    const again = [...clipNode('clip-a').querySelectorAll('.jy-ed-wave i')].map(bar => (bar as HTMLElement).style.height)
    expect(again).toEqual(heights)
    // 音频片段内部不应有视频/图片缩略图条
    expect(audio.querySelector('.jy-ed-thumbs')).toBeNull()
  })

  it('视频片段：视频样式 + 占位缩略帧条（不是图片缩略图）', () => {
    const video = clipNode('clip-v')
    const thumbs = video.querySelector('.jy-ed-thumbs') as HTMLElement | null
    expect(thumbs).not.toBeNull()
    expect(thumbs!.classList.contains('jy-ed-thumbs-video')).toBe(true)
    expect(thumbs!.querySelectorAll('i').length).toBe(13)
    expect(thumbs!.querySelectorAll('img')).toHaveLength(0)
    expect(video.querySelector('.jy-ed-wave')).toBeNull()
  })

  it('图片片段：独立图片样式 + 用 previewSrc 平铺的图片缩略图', () => {
    const image = clipNode('clip-i')
    const thumbs = image.querySelector('.jy-ed-thumbs') as HTMLElement | null
    expect(thumbs).not.toBeNull()
    expect(thumbs!.classList.contains('jy-ed-thumbs-image')).toBe(true)
    const frames = [...thumbs!.querySelectorAll('.jy-ed-img-frame')]
    expect(frames.length).toBeGreaterThanOrEqual(1)
    const expectedSrc = '/api/drama/aipddcut/editor/media?path=' + encodeURIComponent('/tmp/cover.png')
    for (const frame of frames) {
      const img = frame.querySelector('img') as HTMLImageElement | null
      expect(img).not.toBeNull()
      expect(img!.getAttribute('src')).toBe(expectedSrc)
      expect(img!.getAttribute('loading')).toBe('lazy')
    }
    expect(image.querySelector('.jy-ed-wave')).toBeNull()
  })

  it('文字片段：保持文字样式，内部没有波形或缩略图', () => {
    const text = clipNode('clip-t')
    expect(text.querySelector('.jy-ed-wave')).toBeNull()
    expect(text.querySelector('.jy-ed-thumbs')).toBeNull()
    expect(text.querySelector('.sc-clip-label')?.textContent).toContain('标题')
  })

  it('选中态：每类片段选中时都保留自己的类型 class 与内部结构，并切换选中背景色', () => {
    const select = (id: string) => {
      const node = clipNode(id)
      node.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }))
      const current = document.querySelector(`.sc-clip[data-id="${id}"]`) as HTMLElement
      current.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 100 }))
    }
    // 未选中态使用常态配色
    expect(clipNode('clip-v').getAttribute('style')).toContain('background:#1d5f6b')
    expect(clipNode('clip-i').getAttribute('style')).toContain('background:#3d2f5c')
    expect(clipNode('clip-a').getAttribute('style')).toContain('background:#0e3058')
    expect(clipNode('clip-t').getAttribute('style')).toContain('background:#6d5a2e')

    select('clip-v')
    const video = clipNode('clip-v')
    expect(video.classList.contains('is-video')).toBe(true)
    expect(video.classList.contains('selected')).toBe(true)
    expect(video.querySelector('.jy-ed-thumbs-video')).not.toBeNull()
    expect(video.getAttribute('style')).toContain('background:#267786')

    select('clip-i')
    const image = clipNode('clip-i')
    expect(image.classList.contains('is-image')).toBe(true)
    expect(image.classList.contains('selected')).toBe(true)
    expect(image.querySelector('.jy-ed-thumbs-image')).not.toBeNull()
    expect(image.getAttribute('style')).toContain('background:#54407d')

    select('clip-a')
    const audio = clipNode('clip-a')
    expect(audio.classList.contains('is-audio')).toBe(true)
    expect(audio.classList.contains('selected')).toBe(true)
    expect(audio.querySelector('.jy-ed-wave')).not.toBeNull()
    expect(audio.getAttribute('style')).toContain('background:#123f70')

    select('clip-t')
    const text = clipNode('clip-t')
    expect(text.classList.contains('is-text')).toBe(true)
    expect(text.classList.contains('selected')).toBe(true)
    expect(text.getAttribute('style')).toContain('background:#82703c')
  })

  it('切割片段后：左右两段都保留原类型样式，图片切完仍是图片缩略图', async () => {
    click('[data-act="editor:toggleCut"]')
    const lane = document.querySelector('.sc-track[data-track-id="video-1"] .sc-track-lane') as HTMLElement
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1200, height: 56, right: 1200, bottom: 56, x: 0, y: 0, toJSON() {} })
    // 在 4.5s（154px/s → 693px）切开图片片段（3s~6s）
    lane.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 693, clientY: 28 }))
    await flush(); await flush()
    const images = [...document.querySelectorAll('.sc-clip.is-image')]
    expect(images).toHaveLength(2)
    for (const node of images) {
      expect(node.getAttribute('data-kind')).toBe('image')
      expect(node.querySelector('.jy-ed-thumbs-image')).not.toBeNull()
      expect(node.querySelector('.jy-ed-thumbs-video')).toBeNull()
      expect(node.querySelector('img')?.getAttribute('src')).toBe('/api/drama/aipddcut/editor/media?path=' + encodeURIComponent('/tmp/cover.png'))
    }
    expect(document.querySelectorAll('.sc-clip.is-video')).toHaveLength(1)
    expect(document.querySelectorAll('.sc-clip.is-audio')).toHaveLength(1)
    expect(document.querySelectorAll('.sc-clip.is-audio .jy-ed-wave')).toHaveLength(1)
  })

  it('复制片段后：副本保留原类型 class 与内部结构', async () => {
    const select = (id: string) => {
      const node = clipNode(id)
      node.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }))
      const current = document.querySelector(`.sc-clip[data-id="${id}"]`) as HTMLElement
      current.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 100 }))
    }
    select('clip-i')
    click('.jy-ed-toolbar button[data-act="editor:duplicate"]')
    await flush(); await flush()
    expect(document.querySelectorAll('.sc-clip.is-image')).toHaveLength(2)
    const copies = [...document.querySelectorAll('.sc-clip.is-image')].filter(node => node.getAttribute('data-id') !== 'clip-i')
    expect(copies).toHaveLength(1)
    expect(copies[0]!.querySelector('.jy-ed-thumbs-image')).not.toBeNull()
    expect(copies[0]!.querySelectorAll('img').length).toBeGreaterThanOrEqual(1)
    expect(document.querySelectorAll('.sc-clip.is-video')).toHaveLength(1)
  })

  it('移动片段后：位置变化但类型 class 与内部结构不丢', async () => {
    const leftBefore = Number.parseFloat(clipNode('clip-i').style.left)
    const rootOf = () => document.getElementById('sc-view-root') as HTMLElement | null
    expect(rootOf()).not.toBeNull()
    // jsdom 没有实现 elementFromPoint（editor.js 的 trackIdAt 用它判断指针所在轨道）。
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => null })
    clipNode('clip-i').dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 500, clientY: 100 }))
    rootOf()!.dispatchEvent(new window.MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 800, clientY: 100 }))
    rootOf()!.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, cancelable: true, clientX: 800, clientY: 100 }))
    await flush(); await flush()
    const moved = clipNode('clip-i')
    expect(Number.parseFloat(moved.style.left)).toBeGreaterThan(leftBefore)
    expect(moved.classList.contains('is-image')).toBe(true)
    expect(moved.querySelector('.jy-ed-thumbs-image')).not.toBeNull()
    expect(moved.querySelector('img')?.getAttribute('src')).toBe('/api/drama/aipddcut/editor/media?path=' + encodeURIComponent('/tmp/cover.png'))
  })

  it('倒放/定格标记与名称、时长标签仍然正常显示，不覆盖类型样式 class', async () => {
    const node = clipNode('clip-i')
    node.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, clientX: 300, clientY: 300 }))
    click('.jy-ed-context button[data-act="editor:reverseClip"]')
    await flush(); await flush()
    const reversed = clipNode('clip-i')
    expect(reversed.classList.contains('is-image')).toBe(true)
    expect(reversed.classList.contains('is-reversed')).toBe(true)
    expect(reversed.querySelector('.sc-clip-label')?.textContent).toContain('⇄')
    expect(reversed.querySelector('.sc-clip-label')?.textContent).toContain('封面.png')
    // 时长标签（3 秒，宽度 462px > 96px）仍然显示
    expect(reversed.querySelector('.sc-clip-label')?.textContent).toContain('00:00:03:00')
    expect(reversed.querySelector('.jy-ed-thumbs-image')).not.toBeNull()
  })

  it('CSS：音频 / 视频 / 图片 / 文字四类样式与波形、缩略图规则齐备且配色各自独立', () => {
    const audio = ruleBody('.jy-ed-clip.is-audio')
    const video = ruleBody('.jy-ed-clip.is-video')
    const image = ruleBody('.jy-ed-clip.is-image')
    const text = ruleBody('.jy-ed-clip.is-text')
    expect(audio).toContain('background: #0e3058')
    expect(video).toContain('background: #1d5f6b')
    expect(image).toContain('background: #3d2f5c')
    expect(text).toContain('background: #6d5a2e')
    // 选中 / 悬停态各自区分
    expect(stylesheet).toContain('.jy-ed-clip.is-image.selected, .jy-ed-clip.is-image:hover { background: #54407d; }')
    expect(stylesheet).toContain('.jy-ed-clip.is-video.selected, .jy-ed-clip.is-video:hover { background: #267786; }')
    expect(stylesheet).toContain('.jy-ed-clip.is-audio.selected, .jy-ed-clip.is-audio:hover { background: #123f70; }')
    expect(stylesheet).toContain('.jy-ed-clip.is-text.selected, .jy-ed-clip.is-text:hover { background: #82703c; }')

    // 波形：柱状图用 flex 铺满宽度、底边/中线对齐、天蓝柱
    const wave = ruleBody('.jy-ed-wave')
    expect(wave).toContain('display: flex')
    expect(wave).toContain('gap: 1px')
    expect(wave).toContain('left: 0')
    expect(wave).toContain('right: 0')
    expect(ruleBody('.jy-ed-wave i')).toContain('flex: 1 1 0')
    expect(ruleBody('.jy-ed-wave i')).toContain('background: #3aa8d8')
    expect(ruleBody('.jy-ed-wave i')).toContain('min-width: 1px')

    // 缩略图条：视频占位帧格 vs 图片真实缩略图
    expect(ruleBody('.jy-ed-thumbs')).toContain('display: flex')
    expect(ruleBody('.jy-ed-thumbs')).toContain('overflow: hidden')
    expect(ruleBody('.jy-ed-thumbs i')).toContain('flex: 1 1 0')
    expect(ruleBody('.jy-ed-img-frame')).toContain('flex: 1 1 0')
    expect(ruleBody('.jy-ed-img-frame img')).toContain('object-fit: cover')
  })
})
