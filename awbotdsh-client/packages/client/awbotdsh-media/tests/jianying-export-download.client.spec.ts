// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 导出确认后的浏览器自动下载：
 * panel/editor.js 的 confirmExport 在 /aipddcut/editor（action:'export'）返回
 * rendered.file / rendered.format 时，创建并点击 <a download>，下载地址指向
 * /api/drama/aipddcut/editor/export?documentId=<projectId>&file=<encodeURIComponent>；
 * 无 rendered 时不触发下载；请求体携带与弹窗复选框一致的 rangeOnly。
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
  EditorBridge?: { pending?: unknown }
}

type ClipRecord = Record<string, unknown> & { id: string; trackId: string; startUs: number; durationUs: number }

const initialDocument = (extra: Record<string, unknown> = {}) => ({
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
  ...extra,
})

const defaultExportResult = () => ({
  ok: true,
  draftDir: '/tmp/draft',
  installed: { draftDir: '/tmp/jianying/7月28日' },
})

interface BootOptions {
  documentOverrides?: Record<string, unknown>
  exportResult?: () => Record<string, unknown>
}

interface Booted {
  dp: PanelRuntime
  runtimeWindow: PanelWindow
  api: ReturnType<typeof vi.fn>
  saved: ClipRecord[]
  exports: Array<Record<string, unknown>>
}

function boot(options: BootOptions = {}): Booted {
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
  const saved: ClipRecord[] = []
  const exports: Array<Record<string, unknown>> = []
  const doc = initialDocument(options.documentOverrides || {})
  const exportResult = options.exportResult || defaultExportResult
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
      if (payload?.action === 'fromDraft') return { ok: true, document: doc }
      if (payload?.action === 'save') {
        saved.push(payload.document as ClipRecord)
        return { ok: true, document: { ...(payload.document as object), id: 'vcedit-1' } }
      }
      if (payload?.action === 'create') {
        saved.push(payload.document as ClipRecord)
        return { ok: true, document: { id: 'vcedit-1' } }
      }
      if (payload?.action === 'export') {
        exports.push(payload)
        return exportResult()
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
  return { dp, runtimeWindow, api, saved, exports }
}

function click(selector: string): void {
  const node = document.querySelector(selector) as HTMLElement | null
  if (!node) throw new Error('missing ' + selector)
  node.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
}

function flush(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

interface ClickedAnchor {
  href: string
  hrefAttr: string
  download: string
  inBody: boolean
}

function spyAnchorClicks(): { clicked: ClickedAnchor[]; restore(): void } {
  const clicked: ClickedAnchor[] = []
  const spy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({
      href: this.href,
      hrefAttr: this.getAttribute('href') || '',
      download: this.download,
      inBody: document.body.contains(this),
    })
  })
  return { clicked, restore: () => spy.mockRestore() }
}

async function bootEditor(options: BootOptions = {}): Promise<Booted> {
  const ctx = boot(options)
  ctx.runtimeWindow.EditorBridge = { pending: { type: 'open', document: initialDocument(options.documentOverrides || {}) } }
  ctx.dp.render()
  await flush()
  await flush()
  return ctx
}

describe('导出确认后的自动下载', () => {
  let ctx: Booted

  beforeEach(async () => {
    ctx = await bootEditor()
  })

  it('export 返回 rendered 时创建并点击 <a download>，点击后从 document.body 移除', async () => {
    ctx = await bootEditor({
      exportResult: () => ({
        ...defaultExportResult(),
        rendered: { format: 'mp4', file: 'C:\\\\tmp\\\\exports\\\\vcedit-1\\\\我的成片.mp4' },
      }),
    })
    const anchors = spyAnchorClicks()
    try {
      click('.jy-ed-export')
      expect(document.querySelector('.jy-ex-dialog')).not.toBeNull()
      click('[data-act="editor:confirmExport"]')
      await vi.waitFor(() => expect(anchors.clicked).toHaveLength(1))

      expect(ctx.exports).toHaveLength(1)
      expect(ctx.exports[0]).toMatchObject({ action: 'export', documentId: 'vcedit-1', install: true })

      const clicked = anchors.clicked[0]!
      expect(clicked.inBody).toBe(true)
      expect(clicked.hrefAttr.startsWith('/api/drama/aipddcut/editor/export?documentId=')).toBe(true)
      expect(clicked.hrefAttr).toContain('documentId=vcedit-1')
      expect(clicked.hrefAttr).toContain('file=' + encodeURIComponent('我的成片.mp4'))
      expect(clicked.href).toContain(clicked.hrefAttr)
      expect(clicked.download).toBe('我的成片.mp4')
      expect(document.body.querySelectorAll('a[download]')).toHaveLength(0)
    } finally {
      anchors.restore()
    }
  })

  it('export 返回没有 rendered 字段时不点击任何 <a>', async () => {
    const anchors = spyAnchorClicks()
    try {
      click('.jy-ed-export')
      expect(document.querySelector('.jy-ex-dialog')).not.toBeNull()
      click('[data-act="editor:confirmExport"]')
      await vi.waitFor(() => expect(ctx.exports).toHaveLength(1))
      await flush()
      await flush()
      expect(anchors.clicked).toHaveLength(0)
      expect(document.body.querySelectorAll('a[download]')).toHaveLength(0)
    } finally {
      anchors.restore()
    }
  })

  it('请求体携带 rangeOnly，并与弹窗「只导出入出点范围」勾选框一致', async () => {
    ctx = await bootEditor({ documentOverrides: { inUs: 1_000_000, outUs: 4_000_000 } })
    const anchors = spyAnchorClicks()
    try {
      click('.jy-ed-export')
      const rangeOnly = document.querySelector('input[data-ex-field="rangeOnly"]') as HTMLInputElement | null
      expect(rangeOnly).not.toBeNull()
      expect(rangeOnly!.disabled).toBe(false)
      expect(rangeOnly!.checked).toBe(false)

      click('[data-act="editor:confirmExport"]')
      await vi.waitFor(() => expect(ctx.exports).toHaveLength(1))
      expect('rangeOnly' in ctx.exports[0]!).toBe(true)
      expect(ctx.exports[0]?.rangeOnly).toBe(false)
      await flush()

      click('.jy-ed-export')
      const rangeOnlyAgain = document.querySelector('input[data-ex-field="rangeOnly"]') as HTMLInputElement | null
      expect(rangeOnlyAgain).not.toBeNull()
      expect(rangeOnlyAgain!.disabled).toBe(false)
      rangeOnlyAgain!.checked = true
      rangeOnlyAgain!.dispatchEvent(new window.Event('change', { bubbles: true }))

      click('[data-act="editor:confirmExport"]')
      await vi.waitFor(() => expect(ctx.exports).toHaveLength(2))
      expect('rangeOnly' in ctx.exports[1]!).toBe(true)
      expect(ctx.exports[1]?.rangeOnly).toBe(true)
    } finally {
      anchors.restore()
    }
  })
})
