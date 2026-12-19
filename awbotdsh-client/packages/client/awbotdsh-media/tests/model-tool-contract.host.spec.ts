/**
 * 回归（ARCHITECTURE.md §4.5/§5、docs/CONTRACT.md §2）：
 * ① 四个目录接口共用一份单源目录，旧字段只是投影（一次遍历，能力与渠道一致）；
 * ② 工具结果只回稳定 ID/告警/resolvedModel，去内部路径、settings 与整库；
 * ③ `creation_models` / `creation_tools` 分组别名可调用，旧 `drama_*`/`aipdd_drama_*` 保留；
 * ④ 缺模型时统一报错并指向「设置 → 模型」，不回退目录首项。
 */
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { TOOL_RESULT_FORBIDDEN_KEYS, isToolResult } from '../src/contract/model.js'
import {
  buildModelCatalog,
  mediaLegacyFields,
  modelsLegacyFields,
  resolveDirectoryModel,
  toolboxModels,
} from '../src/models/model-catalog.js'
import { defaultSettings } from '../src/settings.js'
import { CreationService } from '../src/service.js'
import { toolboxTools } from '../src/toolbox/agent-tools.js'
import { missingModelError } from '../src/toolbox/models.js'
import { toToolResult } from '../src/toolbox/result.js'
import { dramaTools } from '../src/tools.js'
import type { DramaSettings } from '../src/types.js'

interface HostModel {
  readonly id: string
  readonly inputModalities?: readonly string[]
}

interface HostOptions {
  readonly models?: Readonly<Record<string, readonly HostModel[]>>
  readonly platformDefaults?: Record<string, string>
  readonly selection?: { readonly provider: string; readonly model: string } | null
}

/** Host context stub; records every provider traversal so single-source is observable. */
function fakeContext(options: HostOptions = {}, calls: string[] = []): Context {
  const models = options.models ?? {}
  const selection = options.selection === undefined ? { provider: 'deepseek-official', model: 'deepseek-v4' } : options.selection
  const ctx = {
    llm: {
      listProviders: () => Object.keys(models).map(id => ({ id, name: id })),
      listModels: async (provider: string) => {
        calls.push(provider)
        return models[provider] ?? []
      },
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

const exec = (): never => ({ signal: new AbortController().signal }) as never

/** `creation_models` / `drama_models` 的输出形状：只带契约模型引用。 */
interface ModelsOutput {
  readonly choice?: { readonly model: string; readonly source: string }
  readonly resolvedModel?: { readonly provider: string; readonly model: string }
}

/** `creation_tools` 的列表输出。 */
interface ToolsListing {
  readonly tools: ReadonlyArray<{ readonly tool: string; readonly context: string }>
}

/** `creation_tools` 的 describe 输出。 */
interface ToolDescription {
  readonly tool?: string
  readonly modelRequired?: boolean
  readonly fields: ReadonlyArray<{ readonly key: string }>
}

/**
 * 工具输出是 JSON 文本；`JSON.parse` 返回 `any`，这里先收窄成 `unknown`，调用点再断言线上形状。
 * @param text - 工具 `execute` 返回的 JSON 文本。
 * @returns 解析结果，未做任何形状承诺。
 */
function parseJson(text: string): unknown {
  const value: unknown = JSON.parse(text)
  return value
}

/** Toolbox kinds cover every capability the fake directory advertises. */
const HOST_MODELS: Readonly<Record<string, readonly HostModel[]>> = {
  host: [
    { id: 'deepseek-v4' },
    { id: 'seedream-4.0' },
    { id: 'seedance-1.0' },
    { id: 'suno-v3' },
    { id: 'mystery-vl', inputModalities: ['text', 'image'] },
  ],
}

describe('目录单源：四个接口投影同一份宿主目录', () => {
  it('traverses the host directory once per build and derives legacy fields from the same records', async () => {
    const calls: string[] = []
    const catalog = await buildModelCatalog(fakeContext({ models: HOST_MODELS }, calls), settingsWith({}))
    const toolbox = await toolboxModels(fakeContext({ models: HOST_MODELS }, calls), settingsWith({}))

    // 每个构建只遍历一次宿主目录；没有接口各自再读一遍。
    expect(calls).toEqual(['host', 'host'])

    const models = modelsLegacyFields(catalog, null)
    expect(models.providers.map(provider => provider.id)).toEqual(catalog.channels.map(channel => channel.id))
    expect(models.providers[0]?.models.map(model => `host|${model.id}`))
      .toEqual(catalog.models.filter(entry => entry.provider === 'host').map(entry => entry.id))
    expect(models.defaultSelection).toEqual(catalog.textSelection)

    const media = mediaLegacyFields(catalog, null)
    expect(media.media.groups.image?.map(option => option.id)).toEqual(catalog.pickers.image.map(option => option.id))
    // 文本模型同样分组：面板的文本模型下拉从这里取列表。
    expect(media.media.groups.text?.map(option => option.id)).toEqual(catalog.textModels.map(option => option.id))
    expect(media.text).toEqual(catalog.textSelection)

    // 工具页与能力目录看到同一份 picker：渠道来自宿主，依据带 basis。
    expect(toolbox.image.map(option => option.id)).toEqual(catalog.pickers.image.map(option => option.id))
    for (const option of catalog.pickers.image) {
      expect(option.channel).toBe('host')
      expect(option.basis).toBe('model-id')
    }
    expect(catalog.models.find(entry => entry.modelId === 'seedream-4.0')?.ref)
      .toEqual({ provider: 'host', model: 'seedream-4.0' })
  })

  it('bases a declared-modality capability on input-modalities, not on the id', async () => {
    const catalog = await buildModelCatalog(fakeContext({ models: HOST_MODELS }), settingsWith({}))
    const vision = catalog.pickers.vision.find(option => option.id === 'mystery-vl')
    expect(vision?.basis).toBe('input-modalities')
    // 没有任何依据的模型不进入能力列表，也不会落到“第一个分类”。
    const unknown = catalog.models.find(entry => entry.modelId === 'mystery-vl')
    expect(unknown?.capabilities).toEqual(['vision'])
    expect(unknown?.capabilityBasis).toEqual(['input-modalities'])
  })

  it('a host declaration that omits image input overrides a vision-looking id', async () => {
    const catalog = await buildModelCatalog(
      fakeContext({ models: { host: [{ id: 'mystery-vl', inputModalities: ['text'] }] } }),
      settingsWith({}),
    )
    // 名字像视觉模型，但宿主声明只收文本：不得进入视觉列表，仍留在文本列表。
    expect(catalog.pickers.vision.find(option => option.id === 'mystery-vl')).toBeUndefined()
    expect(catalog.textModels.some(option => option.id === 'host|mystery-vl')).toBe(true)
  })
})

describe('工具结果只回稳定 ID、告警与实际模型', () => {
  it('drops internal paths, settings and run internals while keeping artifact ids', () => {
    const outcome = toToolResult({
      value: {
        images: [{
          relative: 'assets/image-1.png',
          url: '/drama-media/project/assets/image-1.png',
          path: 'C:\\Users\\me\\app\\projects\\project\\assets\\image-1.png',
          bytes: 10,
        }],
        settings: { apiKey: 'sk-secret' },
        workspaceDir: '/Users/me/.dsh/awbotdsh-media',
        warnings: ['参考图已缩放到 1280 宽'],
        resolvedModels: ['seedream-4.0'],
      },
      localModel: 'image-generate',
    })

    expect(isToolResult(outcome)).toBe(true)
    expect(outcome.artifactIds).toEqual(['assets/image-1.png'])
    expect(outcome.warnings).toEqual(['参考图已缩放到 1280 宽'])
    expect(outcome.resolvedModel).toEqual({ provider: 'aipdd', model: 'seedream-4.0' })

    const serialized = JSON.stringify(outcome)
    for (const key of TOOL_RESULT_FORBIDDEN_KEYS) expect(serialized).not.toContain(`"${key}"`)
    expect(serialized).not.toContain('settings')
    expect(serialized).not.toContain('sk-secret')
    expect(serialized).not.toContain('C:\\\\')
    expect(serialized).not.toContain('/Users/me')
  })

  it('marks a pure local run without pretending a media model was used', () => {
    const outcome = toToolResult({ value: { relative: 'ep001/clip.mp4' }, localModel: 'ffmpeg' })
    expect(outcome.resolvedModel).toEqual({ provider: 'local', model: 'ffmpeg' })
    expect(outcome.artifactIds).toEqual(['ep001/clip.mp4'])
  })
})

describe('creation_models / creation_tools 分组别名', () => {
  it('keeps the alias callable and never returns the settings snapshot', async () => {
    const catalog = await buildModelCatalog(fakeContext({ models: HOST_MODELS }), settingsWith({ imageModel: 'seedream-4.0' }))
    const service = Object.create(CreationService.prototype) as CreationService
    service.capabilityCatalog = async () => catalog
    service.mediaModels = async () => ({ text: null, media: { groups: {} }, selected: { apiKey: 'sk-secret' } })

    const tools = dramaTools(service)
    const models = tools.find(definition => definition.name === 'creation_models')
    expect(models).toBeDefined()
    const output = parseJson(await models?.execute({ kind: 'image' }, exec()) as string) as ModelsOutput
    // 创作默认先于全局默认，结果只带契约模型引用。
    expect(output.choice).toEqual({ model: 'seedream-4.0', source: 'creation' })
    expect(output.resolvedModel).toEqual({ provider: 'host', model: 'seedream-4.0' })
    expect(JSON.stringify(output)).not.toContain('sk-secret')
    expect(output).not.toHaveProperty('selected')

    // 旧 drama_models 保留，但同样不再回设置快照。
    const legacy = tools.find(definition => definition.name === 'drama_models')
    const legacyOutput = parseJson(await legacy?.execute({}, exec()) as string) as ModelsOutput
    expect(legacyOutput).not.toHaveProperty('selected')
    expect(JSON.stringify(legacyOutput)).not.toContain('sk-secret')
  })

  it('lists the toolbox under creation_tools and still exposes the aipdd_drama_* names', async () => {
    const service = Object.create(CreationService.prototype) as CreationService
    const tools = toolboxTools(service)
    const alias = tools.find(definition => definition.name === 'creation_tools')
    expect(alias).toBeDefined()
    const listed = parseJson(await alias?.execute({ action: 'list' }, exec()) as string) as ToolsListing
    const names = listed.tools.map(entry => entry.tool)
    expect(names).toContain('aipdd_drama_image_generate')
    expect(listed.tools.every(entry => entry.context === 'creation_tools')).toBe(true)

    const describeText = await alias?.execute({ action: 'describe', kind: 'image-generate' }, exec()) as string
    const described = parseJson(describeText) as ToolDescription
    expect(described.tool).toBe('aipdd_drama_image_generate')
    expect(described.modelRequired).toBe(true)
    expect(described.fields.map(field => field.key)).toContain('prompt')
  })
})

describe('缺模型时统一报错，不回退目录首项', () => {
  it('throws the shared guidance even when the directory lists the capability', async () => {
    const catalog = await buildModelCatalog(
      fakeContext({ models: { host: [{ id: 'seedance-1.0' }] } }),
      settingsWith({ videoModel: '' }),
    )
    expect(catalog.pickers.video.map(option => option.id)).toEqual(['seedance-1.0'])
    expect(() => resolveDirectoryModel(catalog, 'video')).toThrow(missingModelError('video'))
    expect(() => resolveDirectoryModel(catalog, 'video')).toThrow(/设置 → 模型/u)
  })

  it('hands the same error to the alias tool', async () => {
    const catalog = await buildModelCatalog(fakeContext({ models: { host: [{ id: 'deepseek-v4' }] } }), settingsWith({}))
    const service = Object.create(CreationService.prototype) as CreationService
    service.capabilityCatalog = async () => catalog
    const models = dramaTools(service).find(definition => definition.name === 'creation_models')
    await expect(models?.execute({ kind: 'video' }, exec())).rejects.toThrow(/设置 → 模型/u)
  })
})
