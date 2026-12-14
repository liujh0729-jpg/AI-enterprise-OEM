/**
 * 创作设置与全局模型默认分两层：
 * ① 全局默认来自宿主默认模型选择与平台「模型设置」（只有文本/视觉/图片/视频/语音）；
 * ② 创作设置留空时继承全局，写入后使用插件自己的值，两者互不写回。
 */
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { creationDefaultOf, hostModelDefaults } from '../src/toolbox/models.js'
import { toolboxModels } from '../src/models/model-catalog.js'
import { defaultSettings } from '../src/settings.js'
import type { DramaSettings } from '../src/types.js'

interface HostOptions {
  readonly models?: Readonly<Record<string, readonly { readonly id: string }[]>>
  readonly platformDefaults?: Record<string, string>
  readonly selection?: { readonly provider: string; readonly model: string } | null
}

/** Host context stub: model directory, agent default selection, platform defaults. */
function fakeContext(options: HostOptions = {}): Context {
  const models = options.models ?? {}
  const selection = options.selection === undefined ? { provider: 'deepseek-official', model: 'deepseek-v4' } : options.selection
  const ctx = {
    llm: {
      listProviders: () => Object.keys(models).map(id => ({ id, name: id })),
      listModels: async (provider: string) => models[provider] ?? [],
    },
    agentDefaultModel: {
      currentSelection: () => {
        if (selection === null) throw new Error('默认模型服务未接入')
        return selection
      },
    },
    get: (name: string) => (name === 'awbotdshPlatformModel' ? { defaults: () => options.platformDefaults ?? {} } : undefined),
  }
  return ctx as never
}

function settingsWith(patch: Partial<DramaSettings>): DramaSettings {
  return { ...defaultSettings(), ...patch }
}

describe('全局分类模型默认可读来源', () => {
  it('文本取宿主默认选择，媒体分类取平台模型设置', () => {
    const defaults = hostModelDefaults(fakeContext({
      platformDefaults: { text: 'platform-text', vision: 'gpt-4o', image: 'seedream-4.0', video: 'seedance-1.0', audio: 'tts-1' },
    }))
    // 文本以宿主「设置 → 模型」的选择为准，带渠道且能对上行值。
    expect(defaults.text).toEqual({
      model: 'deepseek-v4',
      provider: 'deepseek-official',
      value: 'deepseek-official|deepseek-v4',
      source: 'agent-default',
      inheritable: true,
    })
    expect(defaults.image).toMatchObject({ model: 'seedream-4.0', source: 'platform', inheritable: true })
    expect(defaults.video.model).toBe('seedance-1.0')
    expect(defaults.audio.model).toBe('tts-1')
    expect(defaults.vision.model).toBe('gpt-4o')
  })

  it('音乐、向量、超清没有全局来源；宿主默认不可读时文本也无法继承', () => {
    const defaults = hostModelDefaults(fakeContext({ platformDefaults: { image: 'seedream-4.0' }, selection: null }))
    for (const kind of ['music', 'embedding', 'enhance'] as const) {
      expect(defaults[kind]).toEqual({ model: '', provider: '', value: '', source: '', inheritable: false })
    }
    expect(defaults.text).toEqual({ model: '', provider: '', value: '', source: '', inheritable: true })
    expect(defaults.image.model).toBe('seedream-4.0')
  })

  it('创作设置没有默认时创建侧读到空串，写入后读到插件值', () => {
    const empty = settingsWith({})
    expect(creationDefaultOf(empty, 'image')).toBe('')
    expect(creationDefaultOf(empty, 'text')).toBe('')
    expect(creationDefaultOf(empty, 'vision')).toBe('')

    const own = settingsWith({
      imageModel: 'ap-seedream-4.0',
      textSelection: { provider: 'deepseek-official', model: 'deepseek-v4' },
      visionSelection: { provider: 'deepseek-official', model: 'deepseek-vl' },
      enhanceModel: 'ap-super-res-4k',
    })
    expect(creationDefaultOf(own, 'image')).toBe('ap-seedream-4.0')
    expect(creationDefaultOf(own, 'text')).toBe('deepseek-official|deepseek-v4')
    expect(creationDefaultOf(own, 'vision')).toBe('deepseek-vl')
    expect(creationDefaultOf(own, 'enhance')).toBe('ap-super-res-4k')
  })
})

describe('工具模型预选的两层优先级', () => {
  it('创作默认先于平台默认', async () => {
    const ctx = fakeContext({
      models: { host: [{ id: 'seedream-4.0' }, { id: 'seedream-5.0-pro' }] },
      platformDefaults: { image: 'seedream-5.0-pro' },
    })
    const catalog = await toolboxModels(ctx, settingsWith({ imageModel: 'seedream-4.0' }))
    expect(catalog.defaults.image).toBe('seedream-4.0')
    // 文本没有创作默认时仍跟随宿主默认选择。
    expect(catalog.defaults.text).toBe('deepseek-official|deepseek-v4')
  })

  it('创作默认为空时只按平台默认，不预选目录首项', async () => {
    const models = { host: [{ id: 'seedream-4.0' }, { id: 'seedream-5.0-pro' }] }
    const withPlatform = await toolboxModels(fakeContext({ models, platformDefaults: { image: 'seedream-5.0-pro' } }), settingsWith({}))
    expect(withPlatform.defaults.image).toBe('seedream-5.0-pro')

    const withoutPlatform = await toolboxModels(fakeContext({ models }), settingsWith({}))
    expect(withoutPlatform.defaults.image).toBeUndefined()
  })

  it('创作默认不在目录里时不预选它，回退平台默认', async () => {
    const ctx = fakeContext({
      models: { host: [{ id: 'seedream-4.0' }, { id: 'seedream-5.0-pro' }] },
      platformDefaults: { image: 'seedream-5.0-pro' },
    })
    const catalog = await toolboxModels(ctx, settingsWith({ imageModel: 'ap-missing' }))
    expect(catalog.defaults.image).toBe('seedream-5.0-pro')
  })

  it('不传创作设置且没有平台默认时不预选', async () => {
    const ctx = fakeContext({ models: { host: [{ id: 'seedream-4.0' }, { id: 'seedream-5.0-pro' }] } })
    const catalog = await toolboxModels(ctx)
    expect(catalog.defaults.image).toBeUndefined()
  })
})
