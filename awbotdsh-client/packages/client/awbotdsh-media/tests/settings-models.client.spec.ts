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
  enhanceModel: '',
  model3dModel: '',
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
  node.dispatchEvent(new window.Event('input', { bubbles: true }))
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
      threeD: [{ id: 'hy3d-2.1' }],
    },
  },
}

function modelRoot(dp: SettingsRuntime, tab: string): HTMLElement {
  dp.state.settingsSection = 'models'
  dp.state.settingsModelTab = tab
  return rootOf(dp.renderSettings())
}

describe('设置 → 分区与模型分类', () => {
  it('左侧只有创作、模型、数字资产三个分区', () => {
    const { dp } = boot({ mediaModels: CATALOG })
    const root = rootOf(dp.renderSettings())
    const buttons = [...root.querySelectorAll('.settings-nav button')] as HTMLElement[]
    expect(buttons.map(button => button.textContent)).toEqual(['创作', '模型', '数字资产'])
    expect(buttons.map(button => button.getAttribute('data-section'))).toEqual(['production', 'models', 'assets'])
    expect(root.querySelectorAll('.settings-body > .panel').length).toBe(1)
    expect(root.querySelector('#set-appearance')).not.toBeNull()
    // AI 剪映自动化、目录与同步都并入创作页。
    expect(root.querySelector('#set-aipddcut-dir')).not.toBeNull()
    expect(root.querySelector('#set-workspace')).not.toBeNull()
    expect(root.querySelector('#set-sync-project')).not.toBeNull()
    // 独立网关 / MediaKit / TOS 分区与入口都不再存在。
    expect(root.querySelector('.settings-note')).toBeNull()
    expect(root.querySelector('[data-act="save-mediakit"]')).toBeNull()
    expect(root.querySelector('[data-act="clear-mediakit"]')).toBeNull()
  })

  it('创作分区承载 AI 剪映自动化、工作区目录与产物同步', () => {
    const { dp } = boot({ mediaModels: CATALOG })
    const production = sectionOf(dp, 'production')
    expect(production.querySelector('h2')?.textContent).toBe('影视生产设置')
    expect(production.querySelector('#set-aipddcut-dir')).not.toBeNull()
    expect(production.querySelector('#set-workspace')).not.toBeNull()
    for (const id of ['set-sync-project', 'set-sync-local', 'set-sync-cloud']) {
      expect(production.querySelector(`#${id}`), id).not.toBeNull()
    }
  })

  it('模型页不再展示文本与媒体网关的只读状态块', () => {
    const { dp } = boot({ mediaModels: CATALOG })
    ;(dp.state.data.settings as Record<string, unknown>).textSelection = { provider: 'DeepSeek', model: 'V4' }
    const models = modelRoot(dp, 'image')
    expect(models.textContent).not.toContain('文本与媒体网关')
    expect(models.textContent).not.toContain('网关归属')
    expect(models.textContent).not.toContain('数据目录')
    expect(models.textContent).not.toContain('火山 AI MediaKit 请在')
    // 不再是独立的「模型与媒体网关」分区。
    expect(models.textContent).not.toContain('模型与媒体网关')
    expect(models.querySelector('[data-act="save-mediakit"]')).toBeNull()
  })

  it('资产面板只留 IPv6 直连与数字资产管理两个默认勾选的开关，不再渲染对象存储表单', () => {
    const { dp } = boot({ mediaModels: CATALOG, withEvents: true })
    dp.state.settingsSection = 'assets'
    const app = document.getElementById('app') as HTMLElement
    app.innerHTML = dp.renderSettings()
    expect(app.querySelector('h2')?.textContent).toBe('数字资产')
    // 两个开关默认都勾选。
    const ipv6 = app.querySelector('#set-asset-ipv6') as HTMLInputElement
    const platform = app.querySelector('#set-asset-platform') as HTMLInputElement
    expect(ipv6.checked).toBe(true)
    expect(platform.checked).toBe(true)
    // IPv6 地址字段随勾选显示，placeholder 保留。
    const field = app.querySelector('[data-asset-ipv6-field]') as HTMLElement
    expect(field.hidden).toBe(false)
    expect((app.querySelector('#set-asset-public') as HTMLInputElement).placeholder).toBe('http://[240e::1]:3080')
    // 对象存储的桶与密钥表单整体不再渲染。
    for (const id of ['set-asset-channel', 'set-aliyun-bucket', 'set-tencent-bucket', 'set-tos-bucket']) {
      expect(app.querySelector(`#${id}`), id).toBeNull()
    }
    expect(app.querySelector('[data-asset-tos]')).toBeNull()
    expect(app.querySelector('[data-act="save-tos"]')).toBeNull()
    expect(app.querySelector('[data-act="test-tos"]')).toBeNull()
    expect(app.querySelector('[data-act="clear-tos"]')).toBeNull()
    // 保存与测试按钮保留。
    expect(app.querySelector('[data-act="save-asset-channel"]')).not.toBeNull()
    expect(app.querySelector('[data-act="test-asset-channel"]')).not.toBeNull()
  })

  it('取消 IPv6 隐藏地址输入；只勾数字资产时保存地址为空；都不勾禁用保存', () => {
    const { dp, calls } = boot({ mediaModels: CATALOG, assetChannel: { ready: true, channel: 'platform' }, withEvents: true })
    dp.state.settingsSection = 'assets'
    const app = document.getElementById('app') as HTMLElement
    app.innerHTML = dp.renderSettings()
    // 保存会触发重绘，每次操作前重新取节点。
    const toggle = (id: string, checked: boolean): void => {
      const box = app.querySelector('#' + id) as HTMLInputElement
      box.checked = checked
      box.dispatchEvent(new window.Event('change', { bubbles: true }))
    }
    const field = (): HTMLElement => app.querySelector('[data-asset-ipv6-field]') as HTMLElement
    const save = (): HTMLButtonElement => app.querySelector('[data-act="save-asset-channel"]') as HTMLButtonElement

    // 取消 IPv6：只切显隐，不重绘。
    toggle('set-asset-ipv6', false)
    expect(field().hidden).toBe(true)
    expect(save().disabled).toBe(false)
    setValue(app, 'set-asset-public', 'http://[240e::1]:3080')
    click(app, 'save-asset-channel')
    expect(calls).toEqual([{ path: '/asset-channel', body: { assetChannel: 'local', assetPublicBaseUrl: '' } }])

    // 只勾 IPv6：提交本地地址。
    calls.length = 0
    toggle('set-asset-ipv6', true)
    expect(field().hidden).toBe(false)
    click(app, 'save-asset-channel')
    expect(calls).toEqual([{ path: '/asset-channel', body: { assetChannel: 'local', assetPublicBaseUrl: 'http://[240e::1]:3080' } }])

    // 两项都勾：仍然是本地通道 + IPv6 地址（数字资产优先由宿主判定）。
    calls.length = 0
    click(app, 'save-asset-channel')
    expect(calls).toEqual([{ path: '/asset-channel', body: { assetChannel: 'local', assetPublicBaseUrl: 'http://[240e::1]:3080' } }])

    // 都不勾：保存禁用并提示至少选一项。
    toggle('set-asset-ipv6', false)
    toggle('set-asset-platform', false)
    expect(save().disabled).toBe(true)
    const none = app.querySelector('[data-asset-none]') as HTMLElement
    expect(none.hidden).toBe(false)
    expect(none.textContent).toContain('至少选择一项')
    calls.length = 0
    save().click()
    expect(calls).toEqual([])
  })

  it('数字资产未配置好云端资产来源时在开关旁给出提示与去配置指引', () => {
    const { dp } = boot({
      mediaModels: CATALOG,
      assetChannel: { channel: 'local', ready: false, detail: '本地直连缺少公开地址' },
    })
    const app = sectionOf(dp, 'assets')
    const hint = app.querySelector('[data-asset-platform-hint]')
    expect(hint).not.toBeNull()
    expect(hint?.textContent).toContain('设置 → 应用设置 → 数字资产')
    // 状态行显示未就绪详情。
    expect(app.querySelector('[data-asset-status]')?.textContent).toContain('未就绪')
    expect(app.querySelector('[data-asset-status]')?.textContent).toContain('本地直连缺少公开地址')

    // 已就绪时：显示当前来源，不再出现去配置提示。
    dp.state.data.assetChannel = { channel: 'platform', ready: true }
    const ready = sectionOf(dp, 'assets')
    expect(ready.querySelector('[data-asset-platform-hint]')).toBeNull()
    expect(ready.querySelector('[data-asset-status]')?.textContent).toContain('AWBotDSH 数字资产管理')
  })

  it('旧分区 id 归到新分区，不会停在不存在的页签', () => {
    const { dp } = boot({ mediaModels: CATALOG })
    expect(sectionOf(dp, 'tos').querySelector('#set-asset-ipv6')).not.toBeNull()
    expect(sectionOf(dp, 'assetChannel').querySelector('#set-asset-platform')).not.toBeNull()
    expect(sectionOf(dp, 'gateway').querySelectorAll('.model-tabs button').length).toBe(11)
    expect(sectionOf(dp, 'mediakit').querySelectorAll('.model-tabs button').length).toBe(11)
    // directory 归到创作页，剪辑草稿目录与工作区字段一起出现。
    const directory = sectionOf(dp, 'directory')
    expect(directory.querySelector('#set-workspace')).not.toBeNull()
    expect(directory.querySelector('#set-aipddcut-dir')).not.toBeNull()
    expect(directory.querySelector('#set-appearance')).not.toBeNull()
  })

  it('按分类列出模型：图片、视频、音频、音乐、文本、视觉、分镜修复、向量、超清、3D 模型、其它，由用户自己设默认', () => {
    const { dp } = boot({ mediaModels: CATALOG })
    const image = modelRoot(dp, 'image')
    expect(image.querySelectorAll('.model-tabs button').length).toBe(11)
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
    // 字幕识别归音频分类展示，不单独设页签。
    expect(audio.textContent).toContain('ap-asr-1')
    expect(audio.querySelectorAll('.model-tabs button').length).toBe(11)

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

    const threeD = modelRoot(dp, 'threeD')
    expect(threeD.textContent).toContain('3D 模型')
    expect(threeD.textContent).toContain('hy3d-2.1')
    expect(threeD.querySelector('[data-act="set-default-model"]')?.getAttribute('data-category')).toBe('threeD')

    const other = modelRoot(dp, 'other')
    // 「其它」只展示，不设默认：字幕识别已归音频分类，不再出现在这里。
    expect(other.querySelector('[data-act="set-default-model"]')).toBeNull()
    expect(other.textContent).toContain('不设默认')
  })

  it('3D 模型分类：设为默认保存 model3dModel，恢复继承清空该字段', () => {
    const { dp, calls } = boot({ mediaModels: CATALOG, withEvents: true })
    ;(dp.state.data as Record<string, unknown>).modelDefaults = {
      threeD: { model: 'hy3d-2.1', provider: '', value: 'hy3d-2.1', source: 'platform', inheritable: true },
    }
    dp.state.settingsSection = 'models'
    dp.state.settingsModelTab = 'threeD'
    const app = document.getElementById('app') as HTMLElement
    app.innerHTML = dp.renderSettings()

    const tab = [...app.querySelectorAll('.model-tabs button')].find(node => node.getAttribute('data-tab') === 'threeD')
    expect(tab?.textContent).toContain('3D 模型')
    expect(app.textContent).toContain('hy3d-2.1')
    const setDefault = app.querySelector('[data-act="set-default-model"]') as HTMLButtonElement | null
    expect(setDefault?.getAttribute('data-category')).toBe('threeD')
    expect(setDefault?.getAttribute('data-model')).toBe('hy3d-2.1')

    setDefault!.click()
    expect(calls.find(call => call.path === '/settings')).toEqual({ path: '/settings', body: { model3dModel: 'hy3d-2.1' } })

    // 有创作默认时提供恢复继承按钮，点击后只清空 model3dModel。
    calls.length = 0
    dp.state.data.settings.model3dModel = 'hy3d-2.1'
    app.innerHTML = dp.renderSettings()
    const restore = app.querySelector('[data-act="restore-inherit-model"]') as HTMLButtonElement | null
    expect(restore?.getAttribute('data-category')).toBe('threeD')
    restore!.click()
    expect(calls.find(call => call.path === '/settings')).toEqual({ path: '/settings', body: { model3dModel: '' } })
  })

  it('文本页签只列聊天模型，不混入图像、视频、音频、向量等模型', () => {
    const { dp } = boot({ mediaModels: CATALOG })
    dp.state.models = {
      providers: [{
        id: 'mixed', name: 'Mixed', models: [
          { id: 'deepseek-chat-9', name: 'Chat 9' },
          { id: 'qwen-vl-max', name: 'Qwen VL' },
          { id: 'dall-e-3', name: 'DALL-E' },
          { id: 'sora-2', name: 'Sora' },
          { id: 'tts-1', name: 'TTS' },
          { id: 'text-embedding-3-large', name: 'Embedding' },
        ],
      }],
    }
    const text = modelRoot(dp, 'text')
    expect(text.textContent).toContain('Chat 9')
    expect(text.textContent).not.toContain('dall-e-3')
    expect(text.textContent).not.toContain('sora-2')
    expect(text.textContent).not.toContain('tts-1')
    expect(text.textContent).not.toContain('text-embedding-3-large')
    const vision = modelRoot(dp, 'vision')
    expect(vision.textContent).toContain('Qwen VL')
    expect(vision.textContent).not.toContain('dall-e-3')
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

  it('保存与测试仍走原接口，测试结果回到状态行', async () => {
    const { dp, calls } = boot({ mediaModels: CATALOG, withEvents: true })
    dp.state.settingsSection = 'assets'
    document.getElementById('app')!.innerHTML = dp.renderSettings()
    const page = document.getElementById('app') as unknown as HTMLElement

    setValue(page, 'set-asset-public', 'http://[240e::1]:3080')
    click(page, 'save-asset-channel')
    expect(calls).toEqual([{
      path: '/asset-channel',
      body: { assetChannel: 'local', assetPublicBaseUrl: 'http://[240e::1]:3080' },
    }])

    // 测试按钮仍打原接口，结果写回资产区状态行而不是弹窗。
    calls.length = 0
    // oxlint-disable-next-line typescript/no-misused-promises -- 被测代码等待的是 api 返回的 Promise，桩必须返回 Promise
    ;(dp.api as unknown as ReturnType<typeof vi.fn>).mockImplementation((path: string, body?: unknown) => {
      calls.push(body === undefined ? { path } : { path, body })
      return Promise.resolve({ ok: true, channel: 'platform', url: 'https://cdn.example.com/a.png' })
    })
    click(page, 'test-asset-channel')
    expect(calls).toEqual([{ path: '/asset-channel-test', body: {} }])
    await Promise.resolve()
    await Promise.resolve()
    const testLine = page.querySelector('[data-asset-test]')
    expect(testLine?.textContent).toContain('platform')
    expect(testLine?.textContent).toContain('https://cdn.example.com/a.png')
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
