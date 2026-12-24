// @vitest-environment jsdom
/**
 * 创作设置 → 模型的分类默认分两层：创作自己的覆盖写在插件设置里，
 * 留空时按分类继承全局（宿主/平台）默认；恢复继承只清插件字段，不写全局。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const panelDir = resolve(import.meta.dirname, '../panel')
const read = (file: string): string => readFileSync(resolve(panelDir, file), 'utf8')

/** One category's inherit state as the host reports it under /state. */
interface ModelDefault {
  model: string
  provider: string
  value: string
  source: string
  inheritable: boolean
}

const EMPTY_DEFAULT: ModelDefault = { model: '', provider: '', value: '', source: '', inheritable: false }

const SETTINGS = {
  textSelection: null as { provider: string; model: string } | null,
  visionSelection: null as { provider: string; model: string } | null,
  repairSelection: null as { provider: string; model: string } | null,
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

interface PanelState {
  data: Record<string, unknown>
  models: unknown
  view: string
  hostTheme: string
  mediaModels: unknown
  mediaModelsAt: number
  settingsSection: string
  settingsModelTab: string
}

interface PanelRuntime {
  state: PanelState
  api: (path: string, body?: unknown) => Promise<unknown>
  render(): void
  refresh(): Promise<unknown>
}

interface PanelWindow {
  DramaPanel?: PanelRuntime
  addEventListener(type: string, listener: (event: MessageEvent) => void): void
  parent: { postMessage(data: unknown, origin: string): void }
  location: Location
}

const CATALOG = {
  media: {
    groups: {
      image: [{ id: 'ap-seedream-5.0-pro' }, { id: 'ap-seedream-4.0' }],
      music: [{ id: 'ap-music-1' }],
      threeD: [{ id: 'hy3d-2.1' }, { id: 'tripo-v2' }],
    },
  },
}

/** Boot the real panel scripts in load order, then install the event delegates. */
function boot(modelDefaults: Partial<Record<string, ModelDefault>> = {}, settings: Partial<typeof SETTINGS> = {}) {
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
    console,
  }
  runInNewContext([read('locales.js'), read('core.js'), read('app.js')].join('\n;\n'), sandbox)
  const dp = runtimeWindow.DramaPanel
  if (dp === undefined) throw new Error('panel scripts did not install window.DramaPanel')
  const calls: Array<{ path: string; body?: unknown }> = []
  dp.refresh = vi.fn(async () => ({}))
  dp.api = vi.fn(async (path: string, body?: unknown) => {
    calls.push(body === undefined ? { path } : { path, body })
    return {}
  })
  runInNewContext(read('events.js'), { ...sandbox })
  dp.state.view = 'settings'
  dp.state.hostTheme = 'dark'
  dp.state.settingsSection = 'models'
  dp.state.mediaModels = CATALOG
  dp.state.mediaModelsAt = Date.now()
  dp.state.models = { providers: [{ id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-v4', name: 'V4' }] }] }
  dp.state.data = {
    settings: { ...SETTINGS, ...settings },
    tos: {},
    media: { available: true, detail: '' },
    mediakit: { configured: false, masked: '', source: '' },
    assetChannel: {},
    workspaceDir: '/tmp/drama',
    defaultSelection: null,
    modelDefaults,
  }
  return { dp, calls }
}

describe('创作设置的分类默认继承全局', () => {
  it('创作字段为空时提示继承全局默认，并标出全局默认行', () => {
    const { dp } = boot({
      image: { model: 'ap-seedream-4.0', provider: '', value: 'ap-seedream-4.0', source: 'platform', inheritable: true },
    })
    dp.state.settingsModelTab = 'image'
    dp.render()
    const text = document.body.textContent ?? ''
    expect(text).toContain('未设置创作默认，继承全局默认：ap-seedream-4.0')
    expect(text).toContain('全局默认')
    // 继承不是插件预置默认：不出现“默认”徽章，也不出现恢复按钮。
    expect(document.querySelector('.model-badge.is-inherited')).not.toBeNull()
    expect(document.querySelector('[data-act="restore-inherit-model"]')).toBeNull()
    expect([...document.querySelectorAll('.model-row.is-default')].length).toBe(0)
  })

  it('文本类继承宿主默认时带渠道名', () => {
    const { dp } = boot({
      text: {
        model: 'deepseek-v4',
        provider: 'deepseek-official',
        value: 'deepseek-official|deepseek-v4',
        source: 'agent-default',
        inheritable: true,
      },
    })
    dp.state.settingsModelTab = 'text'
    dp.render()
    expect(document.body.textContent).toContain('deepseek-official / deepseek-v4')
  })

  it('创作设置有自己的默认时优先使用它，并可恢复继承', () => {
    const { dp } = boot(
      { image: { model: 'ap-seedream-4.0', provider: '', value: 'ap-seedream-4.0', source: 'platform', inheritable: true } },
      { imageModel: 'ap-seedream-5.0-pro' },
    )
    dp.state.settingsModelTab = 'image'
    dp.render()
    expect(document.body.textContent).toContain('创作默认：ap-seedream-5.0-pro')
    expect(document.body.textContent).not.toContain('继承全局默认')
    expect(document.querySelector('[data-act="restore-inherit-model"]')).not.toBeNull()
  })

  it('恢复继承只清除插件字段，不修改全局默认', () => {
    const { dp, calls } = boot({}, { imageModel: 'ap-seedream-5.0-pro' })
    dp.state.settingsModelTab = 'image'
    dp.render()
    const button = document.querySelector('[data-act="restore-inherit-model"]') as HTMLButtonElement | null
    expect(button?.getAttribute('data-category')).toBe('image')
    button?.click()
    expect(calls.find(call => call.path === '/settings')).toEqual({ path: '/settings', body: { imageModel: '' } })
    expect(calls.some(call => JSON.stringify(call.body ?? '').includes('platformDefaults'))).toBe(false)
  })

  it('设为默认只写插件设置，不改动全局', () => {
    const { dp, calls } = boot()
    dp.state.settingsModelTab = 'image'
    dp.render()
    const button = document.querySelector('[data-act="set-default-model"]') as HTMLButtonElement | null
    expect(button?.getAttribute('data-category')).toBe('image')
    button?.click()
    expect(calls.find(call => call.path === '/settings')).toEqual({ path: '/settings', body: { imageModel: 'ap-seedream-5.0-pro' } })
  })

  it('全局也没有该分类默认、以及该分类没有全局来源时给出不同提示', () => {
    const { dp } = boot({
      image: { model: '', provider: '', value: '', source: '', inheritable: true },
      music: EMPTY_DEFAULT,
    })
    dp.state.settingsModelTab = 'image'
    dp.render()
    expect(document.body.textContent).toContain('全局也没有该分类默认')

    dp.state.settingsModelTab = 'music'
    dp.render()
    expect(document.body.textContent).toContain('全局不提供该分类默认')
  })

  it('视觉分类恢复继承清空 visionSelection', () => {
    const { dp, calls } = boot({}, { visionSelection: { provider: 'deepseek-official', model: 'deepseek-vl' } })
    dp.state.settingsModelTab = 'vision'
    dp.render()
    const button = document.querySelector('[data-act="restore-inherit-model"]') as HTMLButtonElement | null
    button?.click()
    expect(calls.find(call => call.path === '/settings')).toEqual({ path: '/settings', body: { visionSelection: null } })
  })

  it('修复/音乐/向量/超清分类的全局默认可继承，恢复继承只清创作字段', () => {
    const { dp, calls } = boot({
      repair: { model: 'deepseek-v4', provider: 'deepseek-official', value: 'deepseek-official|deepseek-v4', source: 'model-defaults', inheritable: true },
      music: { model: 'ap-music-1', provider: '', value: 'ap-music-1', source: 'model-defaults', inheritable: true },
    }, {
      repairSelection: { provider: 'deepseek-official', model: 'deepseek-v4' },
      musicModel: 'ap-music-2',
    })
    dp.state.settingsModelTab = 'repair'
    dp.render()
    // 创作默认存在时优先显示它，并可恢复继承。
    expect(document.body.textContent).toContain('创作默认')
    ;(document.querySelector('[data-act="restore-inherit-model"]') as HTMLButtonElement).click()
    expect(calls.find(call => call.path === '/settings')).toEqual({ path: '/settings', body: { repairSelection: null } })

    // `dp.state.data` 是宽泛的记录；这里只需检查设置里的 repairSelection 字段。
    const settings = dp.state.data.settings as typeof SETTINGS
    settings.repairSelection = null
    dp.render()
    // 恢复后回到继承：显示全局默认及其来源行。
    expect(document.body.textContent).toContain('继承全局默认：deepseek-official / deepseek-v4')

    calls.length = 0
    dp.state.settingsModelTab = 'music'
    dp.render()
    ;(document.querySelector('[data-act="restore-inherit-model"]') as HTMLButtonElement).click()
    expect(calls.find(call => call.path === '/settings')).toEqual({ path: '/settings', body: { musicModel: '' } })
  })

  it('3D 模型（threeD）继承分类默认，设为默认写 model3dModel，恢复继承清空该字段', () => {
    const { dp, calls } = boot({
      threeD: { model: 'hy3d-2.1', provider: '', value: 'hy3d-2.1', source: 'model-defaults', inheritable: true },
    })
    dp.state.settingsModelTab = 'threeD'
    dp.render()

    // 创作未设置时显示继承全局默认，并标出全局默认行。
    const inheritText = document.body.textContent ?? ''
    expect(inheritText).toContain('未设置创作默认，继承全局默认：hy3d-2.1')
    expect(document.querySelector('.model-badge.is-inherited')).not.toBeNull()
    expect(document.querySelector('[data-act="restore-inherit-model"]')).toBeNull()

    // 设为默认只写插件设置 model3dModel。
    const setDefault = document.querySelector('[data-act="set-default-model"]') as HTMLButtonElement | null
    expect(setDefault?.getAttribute('data-category')).toBe('threeD')
    expect(setDefault?.getAttribute('data-model')).toBe('hy3d-2.1')
    setDefault?.click()
    expect(calls.find(call => call.path === '/settings')).toEqual({ path: '/settings', body: { model3dModel: 'hy3d-2.1' } })

    // 创作设置有自己的默认时优先，并可恢复继承（只清 model3dModel，不改全局）。
    calls.length = 0
    const settings = dp.state.data.settings as typeof SETTINGS
    settings.model3dModel = 'tripo-v2'
    dp.render()
    expect(document.body.textContent).toContain('创作默认：tripo-v2')
    expect(document.body.textContent).not.toContain('继承全局默认')
    const restore = document.querySelector('[data-act="restore-inherit-model"]') as HTMLButtonElement | null
    expect(restore?.getAttribute('data-category')).toBe('threeD')
    restore?.click()
    expect(calls.find(call => call.path === '/settings')).toEqual({ path: '/settings', body: { model3dModel: '' } })
    expect(calls.some(call => JSON.stringify(call.body ?? '').includes('platformDefaults'))).toBe(false)
  })
})
