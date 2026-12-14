// @vitest-environment jsdom
/**
 * 设置 → 左目录 + 右内容：只有创作、模型、目录、资产（OSS）四个分区。
 * 工作区目录与产物同步归「目录」；模型的分类默认：按分类列出模型，由用户点“设为默认”，
 * 系统不预选默认；文本模型 / 媒体网关状态并入模型页，TOS 配置并入资产（OSS）。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')
const source = ['locales.js', 'core.js', 'app.js'].map(read).join('\n;\n')

const SETTINGS = {
  appearance: 'follow',
  textSelection: null,
  visionSelection: null,
  aspectRatio: '9:16',
  targetEpisodes: 12,
  targetBeats: 18,
  imageModel: '',
  videoModel: '',
  ttsModel: '',
  musicModel: '',
  embeddingModel: '',
  embeddingDimension: 0,
  ttsVoice: 'alloy',
  mediaConcurrency: 2,
  workspaceDir: '/tmp/drama',
}

interface SettingsState {
  data: {
    settings: typeof SETTINGS
    tos: Record<string, unknown>
    media: Record<string, unknown>
    assetChannel: Record<string, unknown>
    defaultSelection: null
    workspaceDir: string
  }
  models: unknown
  view: string
  hostTheme: string
  mediaModels?: unknown
  mediaModelsAt?: number
  settingsSection?: string
  settingsModelTab?: string
}

interface SettingsRuntime {
  api: (path: string, body?: unknown) => Promise<unknown>
  refresh: () => Promise<unknown>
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

interface BootOptions {
  mediaModels?: unknown
  assetChannel?: Record<string, unknown>
  tos?: Record<string, unknown>
  /** 同时装载 events.js：点击保存/测试按钮时记录真实请求体。 */
  withEvents?: boolean
}

/** 实测调用：`{ path, body }`，body 缺省表示没有请求体。 */
type ApiCall = { path: string; body?: unknown }

function boot(options: BootOptions = {}) {
  document.body.innerHTML = '<div id="app"></div><div id="config-layer"></div>'
  const runtimeWindow: PanelWindow = {
    addEventListener() {},
    parent: { postMessage() {} },
    location: window.location,
  }
  const sandbox = {
    window: runtimeWindow,
    document,
    location: window.location,
    localStorage: window.localStorage,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    Date,
    console,
  }
  runInNewContext(source, sandbox)
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  const calls: ApiCall[] = []
  dp.refresh = vi.fn(async () => ({}))
  dp.api = options.withEvents
    ? vi.fn(async (path: string, body?: unknown) => {
      calls.push(body === undefined ? { path } : { path, body })
      return {}
    })
    : vi.fn(() => new Promise(() => { /* 测试里不等待目录请求 */ }))
  if (options.withEvents) runInNewContext(read('events.js'), { ...sandbox })
  dp.state.data = {
    settings: { ...SETTINGS },
    tos: options.tos ?? {},
    media: { available: true, detail: '' },
    assetChannel: options.assetChannel ?? {},
    defaultSelection: null,
    workspaceDir: '/tmp/drama',
  }
  dp.state.models = { providers: [{ id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-v4', name: 'V4' }] }] }
  dp.state.view = 'settings'
  dp.state.settingsSection = 'production'
  dp.state.settingsModelTab = 'image'
  if (options.mediaModels !== undefined) {
    dp.state.mediaModels = options.mediaModels
    dp.state.mediaModelsAt = Date.now()
  }
  return { dp, calls }
}

function rootOf(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  return root
}

function sectionOf(dp: SettingsRuntime, id: string): HTMLElement {
  dp.state.settingsSection = id
  return rootOf(dp.renderSettings())
}

function click(root: HTMLElement, act: string): void {
  const button = root.querySelector('[data-act="' + act + '"]')
  if (!button) throw new Error('missing [data-act="' + act + '"]')
  ;(button as HTMLElement).click()
}

function setValue(root: HTMLElement, id: string, value: string): void {
  const node = root.querySelector('#' + id) as HTMLInputElement | HTMLSelectElement | null
  if (!node) throw new Error('missing #' + id)
  node.value = value
}

const CATALOG = {
  media: {
    groups: {
      image: [{ id: 'ap-seedream-5.0-pro' }, { id: 'ap-seedream-4.0' }],
      video: [{ id: 'ap-minimax-h3' }, { id: 'ap-seedance-1.0' }],
      audio: [{ id: 'ap-indextts-2' }],
      music: [{ id: 'ap-music-1' }],
      asr: [{ id: 'ap-asr-1' }],
      vision: [{ id: 'ap-vision-1' }],
      embedding: [{ id: 'ap-embedding-1' }],
      enhance: [{ id: 'ap-super-res-4k' }],
    },
  },
}

function modelRoot(dp: SettingsRuntime, tab: string): HTMLElement {
  dp.state.settingsSection = 'models'
  dp.state.settingsModelTab = tab
  return rootOf(dp.renderSettings())
}

describe('设置 → 分区与模型分类', () => {
  it('左侧只有创作、模型、目录、资产（OSS）四个分区', () => {
    const { dp } = boot({ mediaModels: CATALOG })
    const root = rootOf(dp.renderSettings())
    const buttons = [...root.querySelectorAll('.settings-nav button')] as HTMLElement[]
    expect(buttons.map(button => button.textContent)).toEqual(['创作', '模型', '目录', '资产（OSS）'])
    expect(buttons.map(button => button.getAttribute('data-section'))).toEqual(['production', 'models', 'directory', 'assets'])
    expect(root.querySelectorAll('.settings-body > .panel').length).toBe(1)
    expect(root.querySelector('#set-appearance')).not.toBeNull()
    // 目录与同步是独立分区，不再并进创作页。
    expect(root.querySelector('#set-workspace')).toBeNull()
    expect(root.querySelector('#set-sync-project')).toBeNull()
    // 独立网关 / MediaKit / TOS 分区与入口都不再存在。
    expect(root.querySelector('.settings-note')).toBeNull()
    expect(root.querySelector('[data-act="save-mediakit"]')).toBeNull()
    expect(root.querySelector('[data-act="clear-mediakit"]')).toBeNull()
  })

  it('目录分区承载工作区目录与产物同步，独立于创作页', () => {
    const { dp } = boot({ mediaModels: CATALOG })
    const directory = sectionOf(dp, 'directory')
    expect(directory.querySelector('h2')?.textContent).toBe('目录')
    expect(directory.querySelector('#set-workspace')).not.toBeNull()
    for (const id of ['set-sync-project', 'set-sync-local', 'set-sync-cloud']) {
      expect(directory.querySelector(`#${id}`), id).not.toBeNull()
    }
  })

  it('模型页包含文本模型与媒体网关的只读状态，并提供 MediaKit 的设置入口说明', () => {
    const { dp } = boot({ mediaModels: CATALOG })
    ;(dp.state.data.settings as Record<string, unknown>).textSelection = { provider: 'DeepSeek', model: 'V4' }
    const models = modelRoot(dp, 'image')
    expect(models.textContent).toContain('文本与媒体网关')
    expect(models.textContent).toContain('DeepSeek / V4')
    expect(models.textContent).toContain('媒体网关')
    expect(models.textContent).toContain('已接入')
    expect(models.textContent).toContain('火山 AI MediaKit 请在「设置 → 模型 → 第三方模型提供商 → 火山引擎 AI MediaKit」中选择添加')
    // 不再是独立的「模型与媒体网关」分区。
    expect(models.textContent).not.toContain('模型与媒体网关')
    expect(models.querySelector('[data-act="save-mediakit"]')).toBeNull()
  })

  it('资产（OSS）面板合并本地/Aliyun/Tencent/TOS，切到 TOS 时才显示 TOS 字段', () => {
    const { dp } = boot({ mediaModels: CATALOG, tos: { hasAccessKey: true, hasSecretKey: false }, withEvents: true })
    dp.state.settingsSection = 'assets'
    const app = document.getElementById('app') as HTMLElement
    app.innerHTML = dp.renderSettings()
    expect(app.querySelector('h2')?.textContent).toBe('资产（OSS）')
    expect(app.querySelector('#set-asset-channel')).not.toBeNull()
    expect(app.querySelector('#set-asset-public')).not.toBeNull()
    expect(app.querySelector('#set-aliyun-bucket')).not.toBeNull()
    expect(app.querySelector('#set-tencent-bucket')).not.toBeNull()
    const tosBox = app.querySelector('[data-asset-tos]') as HTMLElement
    expect(tosBox).not.toBeNull()
    // 默认本地通道：TOS 字段在 DOM 里但收起。
    expect(tosBox.hidden).toBe(true)
    expect(tosBox.querySelector('#set-tos-bucket')).not.toBeNull()
    expect(tosBox.querySelector('[data-act="save-tos"]')).not.toBeNull()
    expect(tosBox.querySelector('[data-act="test-tos"]')).not.toBeNull()
    expect(tosBox.querySelector('[data-act="clear-tos"]')).not.toBeNull()

    // 选到 TOS 通道：整页重绘后 TOS 字段展开，敏感字段只显示已保存/未保存。
    dp.state.data.assetChannel = { channel: 'tos' }
    app.innerHTML = dp.renderSettings()
    const visible = app.querySelector('[data-asset-tos]') as HTMLElement
    expect(visible.hidden).toBe(false)
    expect((visible.querySelector('#set-tos-ak') as HTMLInputElement).placeholder).toBe('已保存（留空不改）')
    expect((visible.querySelector('#set-tos-sk') as HTMLInputElement).placeholder).toBe('未保存')
    // 通道选择切换时只切显隐，不重绘。
    const select = app.querySelector('#set-asset-channel') as HTMLSelectElement
    select.value = 'local'
    select.dispatchEvent(new window.Event('change', { bubbles: true }))
    expect(visible.hidden).toBe(true)
  })

  it('旧分区 id 归到新分区，不会停在不存在的页签', () => {
    const { dp } = boot({ mediaModels: CATALOG })
    expect(sectionOf(dp, 'tos').querySelector('#set-asset-channel')).not.toBeNull()
    expect(sectionOf(dp, 'assetChannel').querySelector('#set-asset-channel')).not.toBeNull()
    expect(sectionOf(dp, 'gateway').querySelectorAll('.model-tabs button').length).toBe(9)
    expect(sectionOf(dp, 'mediakit').querySelectorAll('.model-tabs button').length).toBe(9)
    // directory 已是独立分区，不再归到创作页。
    const directory = sectionOf(dp, 'directory')
    expect(directory.querySelector('#set-workspace')).not.toBeNull()
    expect(directory.querySelector('#set-appearance')).toBeNull()
  })

  it('按分类列出模型：图片、视频、音频、音乐、文本、视觉、向量、超清、其它，由用户自己设默认', () => {
    const { dp } = boot({ mediaModels: CATALOG })
    const image = modelRoot(dp, 'image')
    expect(image.querySelectorAll('.model-tabs button').length).toBe(9)
    const rows = Array.from(image.querySelectorAll('.model-row')) as HTMLElement[]
    expect(rows.length).toBe(2)
    expect(rows[0]?.textContent).toContain('ap-seedream-5.0-pro')
    // 系统不预选：未选择时没有默认徽章，只给“设为默认”。
    expect(image.querySelectorAll('.model-badge').length).toBe(0)
    expect(rows[0]?.querySelector('[data-act="set-default-model"]')).not.toBeNull()
    expect(rows[0]?.querySelector('[data-act="set-default-model"]')?.getAttribute('data-category')).toBe('image')

    const video = modelRoot(dp, 'video')
    expect(video.querySelectorAll('.model-row').length).toBe(2)
    expect(video.textContent).toContain('ap-minimax-h3')

    const audio = modelRoot(dp, 'audio')
    expect(audio.textContent).toContain('ap-indextts-2')

    const music = modelRoot(dp, 'music')
    expect(music.textContent).toContain('ap-music-1')

    const text = modelRoot(dp, 'text')
    expect(text.textContent).toContain('V4')
    expect(text.textContent).toContain('DeepSeek')

    const vision = modelRoot(dp, 'vision')
    // DSH 目录没有视觉模型时回退到媒体目录的 vision 分组。
    expect(vision.textContent).toContain('ap-vision-1')

    const embedding = modelRoot(dp, 'embedding')
    expect(embedding.textContent).toContain('ap-embedding-1')
    expect(embedding.querySelector('#set-embedding-dimension')).not.toBeNull()

    const enhance = modelRoot(dp, 'enhance')
    // 超清只来自宿主目录；不在代码里内置 MediaKit 模型，也不参与默认选择。
    expect(enhance.textContent).toContain('ap-super-res-4k')
    expect(enhance.textContent).not.toContain('enhance-video-generative')
    // 所有分类同一规则：系统不预置默认，用户点“设为默认”才保存。
    expect(enhance.querySelectorAll('.model-badge').length).toBe(0)
    expect(enhance.querySelector('[data-act="set-default-model"]')?.getAttribute('data-category')).toBe('enhance')

    const other = modelRoot(dp, 'other')
    expect(other.textContent).toContain('ap-asr-1')
    expect(other.querySelector('[data-act="set-default-model"]')).toBeNull()
    expect(other.textContent).toContain('不设默认')
  })

  it('用户选过的默认显示徽章；目录外的历史值保留为当前值', () => {
    const { dp } = boot({ mediaModels: { media: { groups: { image: [{ id: 'ap-seedream-4.0' }] } } } })
    dp.state.data.settings.imageModel = 'ap-legacy'
    const root = modelRoot(dp, 'image')
    const rows = Array.from(root.querySelectorAll('.model-row')) as HTMLElement[]
    expect(rows[0]?.textContent).toContain('ap-legacy')
    expect(rows[0]?.textContent).toContain('当前值')
    expect(root.querySelectorAll('.model-badge').length).toBe(1)
  })

  it('目录为空时给出空态，而不是伪造默认', () => {
    const { dp } = boot({ mediaModels: { media: { groups: {} }, error: '未绑定 AIPDD Key' } })
    const root = modelRoot(dp, 'image')
    expect(root.textContent).toContain('模型目录未提供该分类的模型')
    expect(root.querySelectorAll('.model-row').length).toBe(0)
    expect(root.querySelectorAll('.model-badge').length).toBe(0)

    const enhance = modelRoot(dp, 'enhance')
    expect(enhance.textContent).toContain('还没有配置超清')
    expect(enhance.querySelectorAll('.model-row').length).toBe(0)
  })

  it('保存与测试仍走原接口，请求体字段不变', () => {
    const { dp, calls } = boot({ mediaModels: CATALOG, withEvents: true })
    dp.state.settingsSection = 'assets'
    document.getElementById('app')!.innerHTML = dp.renderSettings()
    const page = document.getElementById('app') as unknown as HTMLElement

    setValue(page, 'set-asset-channel', 'tos')
    setValue(page, 'set-asset-public', 'http://[240e::1]:3080')
    setValue(page, 'set-aliyun-region', 'cn-shanghai')
    setValue(page, 'set-aliyun-bucket', 'ali-bucket')
    setValue(page, 'set-aliyun-endpoint', 'https://oss.example.com')
    setValue(page, 'set-aliyun-prefix', 'ali/')
    setValue(page, 'set-aliyun-ak', 'ali-ak')
    setValue(page, 'set-aliyun-sk', 'ali-sk')
    setValue(page, 'set-aliyun-token', 'ali-token')
    setValue(page, 'set-tencent-region', 'ap-shanghai')
    setValue(page, 'set-tencent-bucket', 'cos-bucket')
    setValue(page, 'set-tencent-prefix', 'cos/')
    setValue(page, 'set-tencent-id', 'cos-id')
    setValue(page, 'set-tencent-key', 'cos-key')
    setValue(page, 'set-tencent-token', 'cos-token')
    click(page, 'save-asset-channel')
    expect(calls).toEqual([{
      path: '/asset-channel',
      body: {
        assetChannel: 'tos',
        assetPublicBaseUrl: 'http://[240e::1]:3080',
        aliyunOssRegion: 'cn-shanghai',
        aliyunOssBucket: 'ali-bucket',
        aliyunOssEndpoint: 'https://oss.example.com',
        aliyunOssPrefix: 'ali/',
        aliyunAccessKeyId: 'ali-ak',
        aliyunAccessKeySecret: 'ali-sk',
        aliyunSecurityToken: 'ali-token',
        tencentCosRegion: 'ap-shanghai',
        tencentCosBucket: 'cos-bucket',
        tencentCosPrefix: 'cos/',
        tencentSecretId: 'cos-id',
        tencentSecretKey: 'cos-key',
        tencentSessionToken: 'cos-token',
      },
    }])

    calls.length = 0
    setValue(page, 'set-tos-enabled', '1')
    setValue(page, 'set-tos-region', 'cn-shanghai')
    setValue(page, 'set-tos-bucket', 'tos-bucket')
    setValue(page, 'set-tos-endpoint', 'https://tos.example.com')
    setValue(page, 'set-tos-prefix', 'tos/')
    setValue(page, 'set-tos-public', 'https://cdn.example.com')
    setValue(page, 'set-tos-frame', '0')
    setValue(page, 'set-tos-ak', 'tos-ak')
    setValue(page, 'set-tos-sk', 'tos-sk')
    setValue(page, 'set-tos-token', 'tos-token')
    click(page, 'save-tos')
    expect(calls).toEqual([{
      path: '/tos',
      body: {
        tosEnabled: true,
        tosRegion: 'cn-shanghai',
        tosBucket: 'tos-bucket',
        tosEndpoint: 'https://tos.example.com',
        tosPrefix: 'tos/',
        tosPublicBaseUrl: 'https://cdn.example.com',
        tosUseForVideoFrame: false,
        accessKeyId: 'tos-ak',
        secretAccessKey: 'tos-sk',
        sessionToken: 'tos-token',
      },
    }])

    calls.length = 0
    click(page, 'test-asset-channel')
    click(page, 'test-tos')
    expect(calls).toEqual([
      { path: '/asset-channel-test', body: {} },
      { path: '/tos-test', body: {} },
    ])
  })

  it('外观主题由插件设置三态控制，跟随客户端时取宿主主题', () => {
    const { dp } = boot({ mediaModels: CATALOG })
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
    const { dp } = boot()
    dp.renderSettings()
    expect(dp.api).toHaveBeenCalledWith('/media-models')
  })
})
