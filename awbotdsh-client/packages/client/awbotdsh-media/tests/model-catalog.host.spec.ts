/**
 * 能力目录只聚合宿主模型目录与平台/默认模型服务里的事实：
 * 每条模型带渠道名与 badge，能力来自 id 归类或宿主声明的输入模态；
 * 尺寸/分辨率/质量只是目录默许（source=default），不声称任何模型声明。
 */
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import {
  buildModelCatalog,
  imageSizeOptions,
  modelResolutionOptions,
  qualityOptions,
  type CatalogOption,
} from '../src/models/model-catalog.js'
import { defaultSettings } from '../src/settings.js'

interface FakeModel {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly inputModalities?: readonly string[]
  readonly badge?: unknown
}

interface FakeOptions {
  readonly providers?: readonly { readonly id: string; readonly name?: string }[]
  readonly models?: Readonly<Record<string, readonly FakeModel[]>>
  readonly failing?: readonly string[]
  readonly selection?: { readonly provider: string; readonly model: string } | null
  readonly platformDefaults?: Record<string, string>
  readonly providersError?: Error
}

/** Host context stub: provider directory, default selection and platform defaults. */
function fakeContext(options: FakeOptions = {}): Context {
  const models = options.models ?? {}
  const providers = options.providers ?? Object.keys(models).map(id => ({ id, name: id }))
  const ctx = {
    llm: {
      listProviders: () => {
        if (options.providersError !== undefined) throw options.providersError
        return providers
      },
      listModels: async (provider: string) => {
        if (options.failing?.includes(provider)) throw new Error(`目录读取失败：${provider}`)
        return models[provider] ?? []
      },
    },
    agentDefaultModel: {
      currentSelection: () => options.selection ?? { provider: 'host', model: 'deepseek-v4' },
    },
    get: (name: string) => (name === 'awbotdshPlatformModel' ? { defaults: () => options.platformDefaults ?? {} } : undefined),
  }
  return ctx as never
}

const HARDCODED_DOMAIN = /aipdd\.work|aiworkin\.com/u

function ids(options: readonly CatalogOption[]): string[] {
  return options.map(option => option.id)
}

describe('capability catalog aggregation', () => {
  it('lists every provider model with provider, channel, badge and host-sourced capacities', async () => {
    const ctx = fakeContext({
      providers: [{ id: 'openai', name: 'OpenAI 官方' }, { id: 'volc', name: '火山方舟' }],
      models: {
        openai: [
          { id: 'gpt-4o', name: 'GPT-4o', description: '多模态', badge: { text: { en: 'New', 'zh-CN': '新' }, tone: 'info' } },
        ],
        volc: [{ id: 'seedream-4.0', name: 'Seedream 4.0' }],
      },
    })
    const catalog = await buildModelCatalog(ctx)

    const vision = catalog.models.find(model => model.modelId === 'gpt-4o')
    expect(vision).toMatchObject({
      id: 'openai|gpt-4o',
      provider: 'openai',
      channel: 'OpenAI 官方',
      name: 'GPT-4o',
      description: '多模态',
      source: 'host',
      capabilities: ['vision'],
      capabilityBasis: ['model-id'],
      badge: { text: '新', tone: 'info' },
    })
    const image = catalog.models.find(model => model.modelId === 'seedream-4.0')
    expect(image).toMatchObject({ id: 'volc|seedream-4.0', channel: '火山方舟', capabilities: ['image'], source: 'host' })
    expect(image?.badge).toBeUndefined()

    expect(catalog.channels).toEqual([
      { id: 'openai', name: 'OpenAI 官方', modelCount: 1 },
      { id: 'volc', name: '火山方舟', modelCount: 1 },
    ])
    const imageGroup = catalog.categories.find(group => group.kind === 'image')
    expect(imageGroup?.modelIds).toEqual(['volc|seedream-4.0'])
  })

  it('uses only declared input modalities for a model id it cannot classify', async () => {
    const ctx = fakeContext({
      models: {
        host: [
          { id: 'mystery-1', inputModalities: ['text', 'image'] },
          { id: 'mystery-2' },
        ],
      },
    })
    const catalog = await buildModelCatalog(ctx)

    const withImage = catalog.models.find(model => model.modelId === 'mystery-1')
    expect(withImage?.capabilities).toEqual(['vision'])
    expect(withImage?.capabilityBasis).toEqual(['input-modalities'])
    expect(withImage?.inputModalities).toEqual(['text', 'image'])

    const unknown = catalog.models.find(model => model.modelId === 'mystery-2')
    expect(unknown?.capabilities).toEqual([])
    expect(unknown?.capabilityBasis).toEqual([])
  })

  it('keeps the other providers when one provider directory fails', async () => {
    const ctx = fakeContext({
      providers: [{ id: 'broken', name: 'Broken' }, { id: 'good', name: 'Good' }],
      models: { broken: [{ id: 'seedream-4.0' }], good: [{ id: 'seedance-1.0' }] },
      failing: ['broken'],
    })
    const catalog = await buildModelCatalog(ctx)

    expect(catalog.channels).toEqual([
      { id: 'broken', name: 'Broken', modelCount: 0 },
      { id: 'good', name: 'Good', modelCount: 1 },
    ])
    expect(catalog.models.map(model => model.modelId)).toEqual(['seedance-1.0'])
  })

  it('reports an actionable error without naming a gateway domain when the directory is empty', async () => {
    const empty = await buildModelCatalog(fakeContext({ models: {} }))
    expect(empty.error ?? '').toContain('设置 → 模型')
    expect(empty.error ?? '').not.toMatch(HARDCODED_DOMAIN)

    const broken = await buildModelCatalog(fakeContext({ providersError: new Error('模型设置不可用 https://aipdd.work') }))
    expect(broken.error ?? '').toContain('设置 → 模型')
    expect(broken.error ?? '').not.toMatch(HARDCODED_DOMAIN)
  })
})

describe('catalog defaults', () => {
  it('marks size, resolution and quality suggestions as catalog defaults', () => {
    expect(ids(imageSizeOptions())).toEqual(['0.5K', '1K', '2K', '4K'])
    expect(ids(modelResolutionOptions('video'))).toEqual(['480p', '720p', '1080p'])
    expect(ids(qualityOptions())).toEqual(['standard', 'high'])
    for (const option of [...imageSizeOptions(), ...modelResolutionOptions('video'), ...qualityOptions()]) {
      expect(option.source).toBe('default')
    }
  })

  it('exposes creation and global defaults separately and never claims model declarations', async () => {
    const settings = { ...defaultSettings(), imageModel: 'seedream-4.0', videoModel: '' }
    const ctx = fakeContext({
      models: { host: [{ id: 'seedream-4.0' }, { id: 'deepseek-v4' }] },
      platformDefaults: { image: 'flux-pro', video: 'seedance-1.0' },
      selection: { provider: 'host', model: 'deepseek-v4' },
    })
    const catalog = await buildModelCatalog(ctx, settings)

    expect(catalog.defaults.creation.image).toBe('seedream-4.0')
    expect(catalog.defaults.creation.video).toBe('')
    expect(catalog.defaults.global.image).toMatchObject({ model: 'flux-pro', source: 'platform' })
    expect(catalog.defaults.global.text).toMatchObject({ provider: 'host', model: 'deepseek-v4', source: 'agent-default' })
    expect(catalog.optionSource).toBe('default')
    expect(catalog.resolutionOptions.image.map(option => option.source)).toEqual(['default', 'default', 'default', 'default'])
    // 建议项只有 id/label/source，不携带任何“模型支持”字样。
    for (const option of catalog.resolutionOptions.video) {
      expect(Object.keys(option).sort()).toEqual(['id', 'label', 'source'])
    }
  })
})
