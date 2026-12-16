/**
 * 图像能力的 Agent 工具（ARCHITECTURE.md §5.2）：
 * ① 5 个能力各注册一个工具，名字与工具箱 kind 一一对应；
 * ② schema 与编辑器面板同源：参数键就是执行器字段，model 必填且没有默认；
 * ③ 执行只调工具箱服务（与画布同一实现），不复制业务逻辑；
 * ④ 缺模型、缺源图、缺提示词、区域无效都有可操作错误。
 */
import { describe, expect, it, vi } from 'vitest'
import { CreationService } from '../src/service.ts'
import { IMAGE_ABILITY_KINDS, imageAbilityToolName } from '../src/agent/image-abilities.ts'
import { toolboxTools } from '../src/toolbox/agent-tools.ts'
import { EXECUTORS } from '../src/toolbox/registry.ts'
import { agentToolName } from '../src/toolbox/spec.ts'

interface Call {
  readonly projectId: string
  readonly kind: string
  readonly input: Record<string, unknown>
}

/** 只装配 toolboxRunNow；图像工具的全部业务在工具箱里，这里只观察它收到什么。 */
function serviceStub(calls: Call[], result: unknown = { relative: 'toolbox/assets/out.png', warnings: [] }): CreationService {
  const service = Object.create(CreationService.prototype) as CreationService
  Object.assign(service as unknown as Record<string, unknown>, {
    toolboxRunNow: vi.fn(async (projectId: string, kind: string, input: Record<string, unknown>) => {
      calls.push({ projectId, kind, input })
      return result
    }),
  })
  return service
}

const exec = (): never => ({ signal: new AbortController().signal, agent: undefined }) as never

function definitionOf(service: CreationService, name: string) {
  const definition = toolboxTools(service).find(item => item.name === name)
  expect(definition, name).toBeDefined()
  return definition!
}

describe('图像能力工具清单', () => {
  it('5 个能力各注册一次，名字沿用 aipdd_drama_<kind>', () => {
    const definitions = toolboxTools(serviceStub([]))
    const names = definitions.map(definition => definition.name)
    expect(new Set(names).size).toBe(names.length)
    for (const kind of IMAGE_ABILITY_KINDS) {
      expect(names.filter(name => name === imageAbilityToolName(kind))).toHaveLength(1)
      expect(imageAbilityToolName(kind)).toBe(agentToolName(kind))
    }
    expect(IMAGE_ABILITY_KINDS).toEqual([
      'image-generate', 'image-edit', 'image-watermark', 'image-restore', 'image-smart-erase',
    ])
  })

  it('schema 与执行器同源：参数键 = projectId + 执行器字段，model 必填且没有默认', () => {
    const service = serviceStub([])
    for (const kind of IMAGE_ABILITY_KINDS) {
      const schema = definitionOf(service, imageAbilityToolName(kind)).parameters as {
        properties: Record<string, { default?: unknown }>
        required: readonly string[]
      }
      const fields = EXECUTORS[kind]?.fields.map(field => field.key) ?? []
      expect(Object.keys(schema.properties).sort(), kind).toEqual(['projectId', ...fields].sort())
      expect(schema.required, kind).toContain('projectId')
      expect(schema.required, kind).toContain('model')
      expect(schema.properties.model?.default, kind).toBeUndefined()
    }
  })

  it.each([
    ['image-generate', ['prompt']],
    ['image-edit', ['images', 'prompt']],
    ['image-watermark', ['images']],
    ['image-restore', ['images']],
    ['image-smart-erase', ['images']],
  ] as const)('%s 的必填参数', (kind, required) => {
    const schema = definitionOf(serviceStub([]), imageAbilityToolName(kind)).parameters as { required: readonly string[] }
    for (const key of required) expect(schema.required, `${kind}.${key}`).toContain(key)
  })
})

describe('图像能力工具执行', () => {
  it('文生图把提示词、模型与尺寸交给工具箱 image-generate', async () => {
    const calls: Call[] = []
    const output = await definitionOf(serviceStub(calls), 'aipdd_drama_image_generate')
      .execute({ projectId: 'prj-a', prompt: '雨夜霓虹街道', model: 'host|seedream-4.0', size: '1024x1024' }, exec())
    expect(calls).toEqual([{
      projectId: 'prj-a',
      kind: 'image-generate',
      input: { prompt: '雨夜霓虹街道', model: 'host|seedream-4.0', size: '1024x1024' },
    }])
    const parsed = JSON.parse(output as string) as Record<string, unknown>
    expect(parsed.artifactIds).toEqual(['toolbox/assets/out.png'])
    expect(JSON.stringify(parsed)).not.toMatch(/[A-Za-z]:[\\/]/u)
  })

  it('图生图把源图与蒙版相对路径映射成工具箱的 upload 输入', async () => {
    const calls: Call[] = []
    await definitionOf(serviceStub(calls), 'aipdd_drama_image_edit').execute({
      projectId: 'prj-a',
      images: ['toolbox/uploads/a.png', 'toolbox/uploads/b.png'],
      mask: 'toolbox/uploads/mask.png',
      prompt: '只改白色区域',
      model: 'host|seedream-4.0',
    }, exec())
    expect(calls[0]?.kind).toBe('image-edit')
    expect(calls[0]?.input).toEqual({
      model: 'host|seedream-4.0',
      prompt: '只改白色区域',
      images: [
        { relative: 'toolbox/uploads/a.png', name: 'a.png' },
        { relative: 'toolbox/uploads/b.png', name: 'b.png' },
      ],
      mask: { relative: 'toolbox/uploads/mask.png', name: 'mask.png' },
    })
  })

  it('去水印把归一化区域原样交给工具箱，并保留去除范围', async () => {
    const calls: Call[] = []
    await definitionOf(serviceStub(calls), 'aipdd_drama_image_watermark').execute({
      projectId: 'prj-a',
      images: ['toolbox/uploads/a.png'],
      target: 'all',
      box: '0.7,0.85,0.25,0.12',
      model: 'host|seedream-4.0',
    }, exec())
    expect(calls[0]?.input).toMatchObject({ target: 'all', box: '0.7,0.85,0.25,0.12' })
  })

  it('修复与智能消除透传侧重、尺寸与清理范围', async () => {
    const calls: Call[] = []
    const service = serviceStub(calls)
    await definitionOf(service, 'aipdd_drama_image_restore').execute({
      projectId: 'prj-a', images: ['toolbox/uploads/a.png'], strength: 'face', scale: '2048x2048', model: 'host|seedream-4.0',
    }, exec())
    await definitionOf(service, 'aipdd_drama_image_smart_erase').execute({
      projectId: 'prj-a', images: ['toolbox/uploads/a.png'], mask: 'toolbox/uploads/mask.png', scope: 'subtitle', model: 'host|seedream-4.0',
    }, exec())
    expect(calls.map(call => call.kind)).toEqual(['image-restore', 'image-smart-erase'])
    expect(calls[0]?.input).toMatchObject({ strength: 'face', scale: '2048x2048' })
    expect(calls[1]?.input).toMatchObject({ scope: 'subtitle', mask: { relative: 'toolbox/uploads/mask.png', name: 'mask.png' } })
  })

  it('缺模型时给出可操作错误且不提交任务', async () => {
    const calls: Call[] = []
    const service = serviceStub(calls)
    for (const kind of IMAGE_ABILITY_KINDS) {
      const args = kind === 'image-generate'
        ? { projectId: 'prj-a', prompt: 'p', model: ' ' }
        : { projectId: 'prj-a', images: ['toolbox/uploads/a.png'], prompt: 'p', model: '' }
      await expect(definitionOf(service, imageAbilityToolName(kind)).execute(args, exec()), kind)
        .rejects.toThrow(/缺少图像模型.*设置 → 模型/u)
    }
    expect(calls).toEqual([])
  })

  it('schema 先拒绝完全省略的 model：必填且没有默认', async () => {
    await expect(definitionOf(serviceStub([]), 'aipdd_drama_image_generate')
      .execute({ projectId: 'prj-a', prompt: 'p' }, exec())).rejects.toThrow(/missing required property "model"/u)
  })

  it('缺源图、缺提示词与无效区域都给出可操作错误', async () => {
    const calls: Call[] = []
    const service = serviceStub(calls)
    await expect(definitionOf(service, 'aipdd_drama_image_edit').execute({ projectId: 'prj-a', model: 'm', prompt: 'p', images: [] }, exec()))
      .rejects.toThrow(/缺少源图/u)
    await expect(definitionOf(service, 'aipdd_drama_image_generate').execute({ projectId: 'prj-a', model: 'm', prompt: '  ' }, exec()))
      .rejects.toThrow(/缺少提示词/u)
    await expect(definitionOf(service, 'aipdd_drama_image_edit').execute({ projectId: 'prj-a', model: 'm', images: ['a.png'], prompt: '' }, exec()))
      .rejects.toThrow(/缺少提示词/u)
    await expect(definitionOf(service, 'aipdd_drama_image_watermark').execute({
      projectId: 'prj-a', model: 'm', images: ['a.png'], box: '0.7,0.85,0,0.12',
    }, exec())).rejects.toThrow(/区域无效/u)
    expect(calls).toEqual([])
  })

  it('没有项目时拒绝，不落到默认项目', async () => {
    const calls: Call[] = []
    await expect(definitionOf(serviceStub(calls), 'aipdd_drama_image_generate')
      .execute({ prompt: 'p', model: 'm', projectId: ' ' }, exec())).rejects.toThrow(/缺少 projectId/u)
    expect(calls).toEqual([])
  })
})
