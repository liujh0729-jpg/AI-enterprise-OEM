/**
 * 创作设置与全局模型默认分层：
 * ① 全局默认来自「设置 → 模型」的 `awbotdshModelDefaults` 分类默认，其次平台「模型设置」，
 *    文本再优先宿主默认模型选择；
 * ② 创作设置留空时继承全局，写入后使用插件自己的值，两者互不写回；
 * ③ 恢复继承只清创作字段，解析回到全局层。
 */
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { creationDefaultOf, globalDefaultOf, hostModelDefaults, modelChoiceOf } from '../src/toolbox/models.js'
import { toolboxModels } from '../src/models/model-catalog.js'
import { defaultSettings } from '../src/settings.js'
import { repairSelectionOf, type DramaSettings } from '../src/types.js'

interface HostOptions {
  readonly models?: Readonly<Record<string, readonly { readonly id: string }[]>>
  readonly platformDefaults?: Record<string, string>
  readonly modelDefaults?: Record<string, { provider: string; model: string } | null>
  readonly selection?: { readonly provider: string; readonly model: string } | null
}

/** Host context stub: model directory, agent default selection, platform and category defaults. */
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
    get: (name: string) => {
      if (name === 'awbotdshPlatformModel') return { defaults: () => options.platformDefaults ?? {} }
      if (name === 'awbotdshModelDefaults') return { get: (kind: string) => options.modelDefaults?.[kind] ?? null }
      return undefined
    },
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

  it('音乐、修复、向量、超清没有平台默认，但有分类默认时可继承；宿主默认不可读时文本仍可继承', () => {
    const defaults = hostModelDefaults(fakeContext({ platformDefaults: { image: 'seedream-4.0' }, selection: null }))
    for (const kind of ['music', 'embedding', 'enhance', 'repair'] as const) {
      expect(defaults[kind]).toEqual({ model: '', provider: '', value: '', source: '', inheritable: false })
    }
    // 文本默认选择不可读时，平台/分类默认仍可作为文本默认。
    expect(defaults.text).toEqual({ model: '', provider: '', value: '', source: '', inheritable: true })
    expect(defaults.image.model).toBe('seedream-4.0')

    const withOwn = hostModelDefaults(fakeContext({
      selection: null,
      modelDefaults: {
        music: { provider: '', model: 'ap-music-1' },
        embedding: { provider: '', model: 'ap-embedding-1' },
        enhance: { provider: '', model: 'ap-super-res-4k' },
        repair: { provider: 'deepseek-official', model: 'deepseek-v4' },
        asr: { provider: '', model: 'ap-asr-1' },
      },
    }))
    for (const kind of ['music', 'embedding', 'enhance', 'asr'] as const) {
      expect(withOwn[kind]).toMatchObject({ source: 'model-defaults', inheritable: true })
    }
    // 修复是带渠道的文本类：值保留 `provider|model`，能对上面板的行。
    expect(withOwn.repair).toEqual({
      model: 'deepseek-v4',
      provider: 'deepseek-official',
      value: 'deepseek-official|deepseek-v4',
      source: 'model-defaults',
      inheritable: true,
    })
  })

  it('分类默认先于平台默认，服务缺失或返回空串时按无默认处理', () => {
    const both = fakeContext({
      platformDefaults: { image: 'platform-image', video: 'platform-video' },
      modelDefaults: { image: { provider: '', model: 'own-image' }, video: { provider: '', model: '' } },
    })
    expect(globalDefaultOf(both, 'image')).toBe('own-image')
    // 空串仍表示继承：分类默认没值就落回平台默认。
    expect(globalDefaultOf(both, 'video')).toBe('platform-video')

    const withoutService = fakeContext({ platformDefaults: { image: 'platform-image' } })
    expect(globalDefaultOf(withoutService, 'image')).toBe('platform-image')
    expect(globalDefaultOf(withoutService, 'music')).toBe('')
    expect(hostModelDefaults(withoutService).music.inheritable).toBe(false)

    // 服务未安装时不抛错，repair 也没有全局键值。
    expect(repairSelectionOf(settingsWith({}), { provider: 'host', model: 'main' }, globalDefaultOf(withoutService, 'repair'))).toEqual({ provider: 'host', model: 'main' })
  })

  it('修复选择：创作默认 → 分类默认 → 主文本模型', () => {
    const main = { provider: 'host', model: 'main' }
    expect(repairSelectionOf(settingsWith({ repairSelection: { provider: 'own', model: 'repair' } }), main, 'global|repair')).toEqual({ provider: 'own', model: 'repair' })
    expect(repairSelectionOf(settingsWith({}), main, 'global|repair')).toEqual({ provider: 'global', model: 'repair' })
    expect(repairSelectionOf(settingsWith({}), main, 'bare-repair')).toEqual({ provider: 'host', model: 'bare-repair' })
    expect(repairSelectionOf(settingsWith({}), main, '')).toEqual(main)
    // 恢复继承（清空 repairSelection）后回到全局层。
    expect(repairSelectionOf(settingsWith({ repairSelection: null }), main, 'global|repair')).toEqual({ provider: 'global', model: 'repair' })
  })

  it('模型解析顺序：显式 → 创作默认 → 全局默认，三层都没有时返回 undefined', () => {
    expect(modelChoiceOf(settingsWith({ imageModel: 'own-image' }), 'image', 'explicit', 'global-image')).toEqual({ model: 'explicit', source: 'explicit' })
    expect(modelChoiceOf(settingsWith({ imageModel: 'own-image' }), 'image', '', 'global-image')).toEqual({ model: 'own-image', source: 'creation' })
    expect(modelChoiceOf(settingsWith({}), 'image', '', 'global-image')).toEqual({ model: 'global-image', source: 'global' })
    expect(modelChoiceOf(settingsWith({}), 'image', '', '')).toBeUndefined()
    expect(modelChoiceOf(settingsWith({ repairSelection: { provider: 'p', model: 'own-repair' } }), 'repair', '', 'global|repair')).toEqual({ model: 'p|own-repair', source: 'creation' })
    expect(modelChoiceOf(settingsWith({ repairSelection: null }), 'repair', '', 'global|repair')).toEqual({ model: 'global|repair', source: 'global' })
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

  it('3D 模型（threeD）的分类默认可继承，创作字段 model3dModel 读取并优先', async () => {
    // 平台默认不覆盖 threeD：空设置时 global 为空且不可继承。
    const empty = hostModelDefaults(fakeContext({ platformDefaults: { threeD: 'platform-3d' } }))
    expect(empty.threeD).toEqual({ model: '', provider: '', value: '', source: '', inheritable: false })
    expect(creationDefaultOf(settingsWith({}), 'threeD')).toBe('')

    // 分类模型默认（设置 → 模型 → 3D 模型）进入全局层。
    const ctx = fakeContext({
      models: { host: [{ id: 'hy3d-2.1' }, { id: 'tripo-v2' }] },
      modelDefaults: { threeD: { provider: '', model: 'hy3d-2.1' } },
    })
    const inherited = hostModelDefaults(ctx)
    expect(inherited.threeD).toEqual({
      model: 'hy3d-2.1',
      provider: '',
      value: 'hy3d-2.1',
      source: 'model-defaults',
      inheritable: true,
    })
    expect(globalDefaultOf(ctx, 'threeD')).toBe('hy3d-2.1')

    // 创作设置 model3dModel 覆盖全局默认。
    expect(creationDefaultOf(settingsWith({ model3dModel: ' tripo-v2 ' }), 'threeD')).toBe('tripo-v2')
    expect(modelChoiceOf(settingsWith({ model3dModel: 'tripo-v2' }), 'threeD', '', 'hy3d-2.1')).toEqual({ model: 'tripo-v2', source: 'creation' })
    expect(modelChoiceOf(settingsWith({}), 'threeD', '', 'hy3d-2.1')).toEqual({ model: 'hy3d-2.1', source: 'global' })
    expect(modelChoiceOf(settingsWith({}), 'threeD', '', '')).toBeUndefined()

    // 工具页预选：分类默认会预选，创作默认优先于它。
    const toolboxInherited = await toolboxModels(ctx, settingsWith({}))
    expect(toolboxInherited.defaults.threeD).toBe('hy3d-2.1')
    const toolboxOwn = await toolboxModels(ctx, settingsWith({ model3dModel: 'tripo-v2' }))
    expect(toolboxOwn.defaults.threeD).toBe('tripo-v2')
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

  it('分类默认（awbotdshModelDefaults）也可预选，创作默认仍优先', async () => {
    const models = { host: [{ id: 'ap-music-1' }, { id: 'ap-music-2' }] }
    const inherited = await toolboxModels(fakeContext({ models, modelDefaults: { music: { provider: '', model: 'ap-music-1' } } }), settingsWith({}))
    expect(inherited.defaults.music).toBe('ap-music-1')

    const own = await toolboxModels(
      fakeContext({ models, modelDefaults: { music: { provider: '', model: 'ap-music-1' } } }),
      settingsWith({ musicModel: 'ap-music-2' }),
    )
    expect(own.defaults.music).toBe('ap-music-2')
  })

  it('modelDefaults 含修复分类、不含只展示的「其它」，空串表示继承', async () => {
    const ctx = fakeContext({ models: { host: [{ id: 'deepseek-v4' }] }, selection: null })
    const catalog = await toolboxModels(ctx, settingsWith({}))
    const global = catalog.modelDefaults.global as Record<string, unknown>
    expect(Object.keys(global)).toContain('repair')
    expect(Object.keys(global)).not.toContain('other')
    expect(catalog.modelDefaults.creation.repair).toBe('')
    // 恢复继承后创作默认回到空串，解析落到全局层。
    const restored = await toolboxModels(
      fakeContext({ models: { host: [{ id: 'deepseek-v4' }] }, modelDefaults: { repair: { provider: 'p', model: 'r' } } }),
      settingsWith({ repairSelection: null }),
    )
    expect(restored.modelDefaults.creation.repair).toBe('')
    expect(restored.modelDefaults.global.repair).toMatchObject({ model: 'r', provider: 'p', value: 'p|r' })
  })
})
