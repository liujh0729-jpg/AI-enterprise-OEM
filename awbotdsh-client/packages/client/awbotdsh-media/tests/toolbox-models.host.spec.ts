/**
 * 工具箱模型目录只来自宿主「模型设置」（ctx.llm 的 provider/model 目录）：
 * 各能力按目录里的模型归类，单个 provider 失败不影响其他 provider，
 * 没有对应能力的模型时返回引导用户去设置模型的错误，不请求任何媒体网关，
 * 且错误文案不暴露 aipdd.work / aiworkin.com 这类硬编码域名。
 */
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import { toolboxModels } from '../src/models/model-catalog.js'

interface HostModel {
  readonly id: string
  readonly name?: string
}

interface FakeOptions {
  readonly providers?: readonly { readonly id: string; readonly name?: string }[]
  readonly models?: Readonly<Record<string, readonly HostModel[]>>
  /** Providers whose listModels rejects. */
  readonly failing?: readonly string[]
  /** Providers listed by listProviders, whose directory throws. */
  readonly providersError?: Error
  readonly selection?: { readonly provider: string; readonly model: string } | null
  readonly gateway?: GatewayStub
}

interface GatewayStub {
  readonly api: { readonly listModels: Mock; readonly chooseModel: Mock }
  readonly compute: { readonly resolveSource: Mock; readonly listModels: Mock }
}

/** Host context stub: llm provider catalog, default selection, and optional media gateway. */
function fakeContext(options: FakeOptions = {}): { ctx: Context; listModels: Mock } {
  const providers = options.providers ?? Object.keys(options.models ?? {}).map(id => ({ id, name: id }))
  const listModels = vi.fn(async (provider: string) => {
    if (options.failing?.includes(provider)) throw new Error(`目录读取失败：${provider}`)
    return (options.models?.[provider] ?? []).map(model => ({ provider, name: model.name ?? model.id, ...model }))
  })
  const gateway = options.gateway
  const ctx = {
    llm: {
      listProviders: () => {
        if (options.providersError !== undefined) throw options.providersError
        return providers
      },
      listModels,
    },
    agentDefaultModel: {
      currentSelection: () => options.selection ?? { provider: 'host', model: 'deepseek-v4' },
    },
    get: (name: string) => (name === 'aipddMedia' ? gateway : undefined),
  }
  return { ctx: ctx as never, listModels }
}

/** Media gateway stub: records directory calls and fails the capability defaults. */
function fakeGateway(options: { readonly models?: readonly { id: string; kind: string }[]; readonly listError?: Error } = {}): GatewayStub {
  return {
    api: {
      listModels: vi.fn(async () => {
        if (options.listError !== undefined) throw options.listError
        return (options.models ?? [{ id: 'ap-seedream-5.0-pro', kind: 'image' }]).map(model => ({ ...model, endpoints: [] }))
      }),
      chooseModel: vi.fn(async () => { throw new Error('没有可自动选择的能力模型') }),
    },
    compute: {
      resolveSource: vi.fn(async () => { throw new Error('未配置算力源') }),
      listModels: vi.fn(async () => []),
    },
  }
}

/** Ids may carry a `provider|` prefix, so match the model id as a suffix. */
function hasModel(list: readonly { readonly id: string }[], model: string): boolean {
  return list.some(option => option.id === model || option.id.endsWith(`|${model}`))
}

const HARDCODED_DOMAIN = /aipdd\.work|aiworkin\.com/u

/** Host catalog covering every picker capability, with ids the media heuristics recognise. */
const CATALOG: Readonly<Record<string, readonly HostModel[]>> = {
  host: [
    { id: 'deepseek-v4', name: 'DeepSeek V4' },
    { id: 'seedream-4.0', name: 'Seedream 4.0' },
    { id: 'seedance-1.0', name: 'Seedance 1.0' },
    { id: 'tts-1', name: 'TTS 1' },
    { id: 'suno-v3', name: 'Suno V3' },
    { id: 'whisper-large-v3', name: 'Whisper Large V3' },
    { id: 'gpt-4o', name: 'GPT-4o' },
    // 名字无法归类的自建模型：宿主目录里的模型默认是聊天模型，应留在文本列表。
    { id: 'my-private-model', name: 'My Private Model' },
  ],
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('toolbox model catalog from the host settings', () => {
  it('classifies every capability from the host catalog without any network request', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const gateway = fakeGateway()
    const { ctx } = fakeContext({ models: CATALOG, gateway })
    const catalog = await toolboxModels(ctx)

    expect(hasModel(catalog.image, 'seedream-4.0')).toBe(true)
    expect(hasModel(catalog.video, 'seedance-1.0')).toBe(true)
    expect(hasModel(catalog.audio, 'tts-1')).toBe(true)
    expect(hasModel(catalog.music, 'suno-v3')).toBe(true)
    expect(hasModel(catalog.asr, 'whisper-large-v3')).toBe(true)
    expect(hasModel(catalog.vision, 'gpt-4o')).toBe(true)
    expect(hasModel(catalog.text, 'deepseek-v4')).toBe(true)

    // 一个模型只归入一个能力列表。
    expect(hasModel(catalog.image, 'seedance-1.0')).toBe(false)
    expect(hasModel(catalog.audio, 'suno-v3')).toBe(false)
    expect(hasModel(catalog.vision, 'seedream-4.0')).toBe(false)

    // 文本列表只收文本/视觉模型：媒体模型绝不能出现在「文案模型」的选择里。
    for (const mediaId of ['seedream-4.0', 'seedance-1.0', 'tts-1', 'suno-v3', 'whisper-large-v3']) {
      expect(hasModel(catalog.text, mediaId), mediaId).toBe(false)
    }
    // 名字无法归类的模型仍按聊天模型保留，不能从所有列表里消失。
    expect(hasModel(catalog.text, 'my-private-model')).toBe(true)

    expect(catalog.defaultText).toEqual({ provider: 'host', model: 'deepseek-v4' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('keeps the other providers when one provider directory fails', async () => {
    const gateway = fakeGateway()
    const { ctx, listModels } = fakeContext({
      providers: [{ id: 'broken', name: 'Broken' }, { id: 'good', name: 'Good' }],
      models: { broken: [{ id: 'seedream-4.0' }], good: [{ id: 'seedance-1.0', name: 'Seedance One' }] },
      failing: ['broken'],
      gateway,
    })
    const catalog = await toolboxModels(ctx)

    expect(listModels).toHaveBeenCalledWith('broken')
    expect(listModels).toHaveBeenCalledWith('good')
    // 失败 provider 的模型不进入任何列表，正常 provider 的模型仍在（不按能力归类断言，归类见上一条）。
    const every = [
      ...catalog.text, ...catalog.image, ...catalog.video, ...catalog.audio,
      ...catalog.music, ...catalog.asr, ...catalog.vision,
    ]
    expect(hasModel(every, 'seedance-1.0')).toBe(true)
    expect(hasModel(every, 'seedream-4.0')).toBe(false)
  })

  it('guides the user to configure a model instead of using a media gateway', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const gateway = fakeGateway({ models: [{ id: 'ap-seedream-5.0-pro', kind: 'image' }] })
    const { ctx } = fakeContext({ models: { host: [{ id: 'deepseek-v4' }] }, gateway })
    const catalog = await toolboxModels(ctx)

    expect(gateway.api.listModels).not.toHaveBeenCalled()
    expect(catalog.image).toEqual([])
    expect(catalog.error ?? '').toContain('设置 → 模型')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('never asks the media gateway once the host catalog has media models', async () => {
    const gateway = fakeGateway()
    const { ctx } = fakeContext({ models: { host: [{ id: 'seedream-4.0' }] }, gateway })
    await toolboxModels(ctx)
    expect(gateway.api.listModels).not.toHaveBeenCalled()
    expect(gateway.api.chooseModel).not.toHaveBeenCalled()
  })

  it('never puts a hardcoded gateway domain into error text', async () => {
    const noGateway = await toolboxModels(fakeContext({ models: { host: [{ id: 'deepseek-v4' }] } }).ctx)
    expect(noGateway.error ?? '').not.toMatch(HARDCODED_DOMAIN)

    const failing = fakeGateway({ listError: new Error('媒体目录读取失败') })
    const failed = await toolboxModels(fakeContext({ models: { host: [{ id: 'deepseek-v4' }] }, gateway: failing }).ctx)
    expect(failed.error ?? '').not.toMatch(HARDCODED_DOMAIN)

    const hostBroken = await toolboxModels(fakeContext({ providersError: new Error('模型设置不可用') }).ctx)
    expect(hostBroken.error ?? '').not.toMatch(HARDCODED_DOMAIN)
  })
})
