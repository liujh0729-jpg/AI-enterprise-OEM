// @vitest-environment jsdom
/**
 * 音视频设置的模型字段必须是下拉选择。
 *
 * 模型取值来自媒体网关目录（`/media-models` 的 image/video/audio 分组），
 * 自由文本会引入拼写不一致的模型 id；自动档是空值，历史自定义值即使不在目录里
 * 也要保留为当前选项，不能悄悄丢掉。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const source = ['locales.js', 'core.js', 'app.js']
  .map(file => readFileSync(resolve(panelDir, file), 'utf8'))
  .join('\n;\n')

const SETTINGS = {
  textSelection: null,
  aspectRatio: '9:16',
  targetEpisodes: 12,
  targetBeats: 18,
  imageModel: 'ap-seedream-5.0-pro',
  videoModel: 'ap-minimax-h3',
  ttsModel: '',
  ttsVoice: 'alloy',
  mediaConcurrency: 2,
  workspaceDir: '/tmp/drama',
}

interface SettingsData {
  settings: Record<string, unknown>
  tos: Record<string, unknown>
  media: Record<string, unknown>
  mediakit: unknown
  defaultSelection: null
  workspaceDir: string
}

interface SettingsState {
  data: SettingsData
  models: unknown
  view: string
  hostTheme: string
  mediaModels?: unknown
  mediaModelsAt?: number
  settingsSection?: string
}

/** The subset of the panel runtime this spec drives. */
interface SettingsRuntime {
  api: (path: string, body?: unknown) => Promise<unknown>
  state: SettingsState
  renderSettings(): string
  applyTheme(): void
}

interface PanelWindow {
  DramaPanel?: SettingsRuntime
  addEventListener(type: string, listener: (event: MessageEvent) => void): void
  parent: { postMessage(data: unknown, origin: string): void }
  location: Location
}

function boot(options: { mediaModels?: unknown; mediakit?: unknown } = {}): SettingsRuntime {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div>'
  const runtimeWindow: PanelWindow = {
    addEventListener() {},
    parent: { postMessage() {} },
    location: window.location,
  }
  runInNewContext(source, {
    window: runtimeWindow,
    document,
    location: window.location,
    setTimeout,
    clearTimeout,
    Date,
  })
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  dp.api = vi.fn(() => new Promise(() => { /* 测试里不等待目录请求 */ }))
  dp.state.data = {
    settings: { ...SETTINGS },
    tos: {},
    media: { available: true, detail: '' },
    mediakit: options.mediakit ?? { configured: false, masked: '', source: '' },
    defaultSelection: null,
    workspaceDir: '/tmp/drama',
  }
  dp.state.models = { providers: [{ id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-v4', name: 'V4' }] }] }
  dp.state.view = 'settings'
  if (options.mediaModels !== undefined) {
    dp.state.mediaModels = options.mediaModels
    dp.state.mediaModelsAt = Date.now()
  }
  return dp
}

function rootOf(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  return root
}

const valuesOf = (select: HTMLSelectElement): string[] => Array.from(select.options).map(option => option.value)

const CATALOG = {
  media: {
    groups: {
      image: [{ id: 'ap-seedream-5.0-pro' }, { id: 'ap-seedream-4.0' }],
      video: [{ id: 'ap-minimax-h3' }, { id: 'ap-seedance-1.0' }],
      audio: [{ id: 'ap-indextts-2' }],
    },
  },
}

describe('音视频设置的模型选择', () => {
  it('图片、视频、语音与文本模型都是下拉，取值来自网关目录', () => {
    const dp = boot({ mediaModels: CATALOG })
    const root = rootOf(dp.renderSettings())

    for (const id of ['set-image-model', 'set-video-model', 'set-tts-model']) {
      const select = root.querySelector(`#${id}`) as HTMLSelectElement
      expect(select, id).not.toBeNull()
      expect(select.tagName).toBe('SELECT')
    }
    expect((root.querySelector('#set-model') as HTMLSelectElement).tagName).toBe('SELECT')
    expect(root.querySelector('input#set-image-model')).toBeNull()
    expect(root.querySelector('input#set-video-model')).toBeNull()
    expect(root.querySelector('input#set-tts-model')).toBeNull()

    const image = root.querySelector('#set-image-model') as HTMLSelectElement
    expect(valuesOf(image)).toEqual(['', 'ap-seedream-5.0-pro', 'ap-seedream-4.0'])
    expect(image.value).toBe('ap-seedream-5.0-pro')
    const video = root.querySelector('#set-video-model') as HTMLSelectElement
    expect(valuesOf(video)).toEqual(['', 'ap-minimax-h3', 'ap-seedance-1.0'])
    expect(video.value).toBe('ap-minimax-h3')
    const speech = root.querySelector('#set-tts-model') as HTMLSelectElement
    expect(valuesOf(speech)).toEqual(['', 'ap-indextts-2'])
    expect(speech.value).toBe('')
  })

  it('目录里没有历史自定义值时保留为当前选项', () => {
    const dp = boot({ mediaModels: { media: { groups: { image: [{ id: 'ap-seedream-4.0' }] } } } })
    const root = rootOf(dp.renderSettings())
    const image = root.querySelector('#set-image-model') as HTMLSelectElement
    expect(Array.from(image.options).map(option => option.value)).toContain('ap-seedream-5.0-pro')
    expect(image.value).toBe('ap-seedream-5.0-pro')
  })

  it('目录为空或读取失败时仍给下拉，并说明模型从哪里来', () => {
    const dp = boot({ mediaModels: { media: { groups: {} }, error: '未绑定 AIPDD Key' } })
    const root = rootOf(dp.renderSettings())
    expect((root.querySelector('#set-image-model') as HTMLSelectElement).tagName).toBe('SELECT')
    expect(valuesOf(root.querySelector('#set-image-model') as HTMLSelectElement)[0]).toBe('')
    expect(root.textContent).toContain('模型目录来自「设置 → 模型」')
  })

  it('成片增强的 MediaKit Key 在设置页独立管理', () => {
    const dp = boot({ mediaModels: CATALOG, mediakit: { configured: true, masked: 'volc****5678', source: '本机凭据库' } })
    dp.state.settingsSection = 'mediakit'
    const root = rootOf(dp.renderSettings())
    const input = root.querySelector('#set-mediakit-key') as HTMLInputElement
    expect(input).not.toBeNull()
    expect(input.type).toBe('password')
    expect(root.textContent).toContain('已配置：volc****5678')
    expect(root.querySelector('[data-act="save-mediakit"]')).not.toBeNull()
    expect(root.querySelector('[data-act="clear-mediakit"]')).not.toBeNull()
  })

  it('未配置 MediaKit 时不显示清除按钮，并给出独立配置说明', () => {
    const dp = boot({ mediaModels: CATALOG })
    dp.state.settingsSection = 'mediakit'
    const root = rootOf(dp.renderSettings())
    expect(root.querySelector('[data-act="clear-mediakit"]')).toBeNull()
    expect(root.textContent).toContain('火山 MediaKit')
    expect(root.textContent).toContain('未配置')
  })

  it('左侧目录切换卡片，右侧只渲染当前卡片的设置', () => {
    const dp = boot({ mediaModels: CATALOG })
    const root = rootOf(dp.renderSettings())
    expect(root.querySelectorAll('.settings-nav button').length).toBe(6)
    expect(root.querySelectorAll('.settings-body > .panel').length).toBe(1)
    expect(root.querySelector('#set-appearance')).not.toBeNull()
    expect(root.querySelector('#set-mediakit-key')).toBeNull()

    dp.state.settingsSection = 'tos'
    const tos = rootOf(dp.renderSettings())
    expect(tos.querySelector('#set-tos-bucket')).not.toBeNull()
    expect(tos.querySelector('#set-appearance')).toBeNull()

    dp.state.settingsSection = 'gateway'
    const gateway = rootOf(dp.renderSettings())
    expect(gateway.querySelector('.settings-note')?.textContent).toBe('该功能无需设置')
    expect(gateway.querySelector('.settings-body .panel')).not.toBeNull()
  })

  it('外观主题由插件设置三态控制，跟随客户端时取宿主主题', () => {
    const dp = boot({ mediaModels: CATALOG })
    const select = rootOf(dp.renderSettings()).querySelector('#set-appearance') as HTMLSelectElement
    expect(select).not.toBeNull()
    expect([...select.options].map(option => option.value)).toEqual(['follow', 'light', 'dark'])

    dp.state.hostTheme = 'dark'
    dp.state.data.settings.appearance = 'light'
    dp.applyTheme()
    expect(document.documentElement.dataset.theme).toBe('light')
    dp.state.data.settings.appearance = 'follow'
    dp.applyTheme()
    expect(document.documentElement.dataset.theme).toBe('dark')
    dp.state.hostTheme = 'light'
    dp.applyTheme()
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('第一次进设置页会触发一次目录读取', () => {
    const dp = boot()
    dp.renderSettings()
    expect(dp.api).toHaveBeenCalledWith('/media-models')
  })
})
