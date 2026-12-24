/**
 * 表情编辑执行器：
 * ① 表情名进入提示词，自定义时用补充指令；
 * ② 年龄感选项进入提示词，保持时不写年龄描述；
 * ③ 自定义缺补充指令、无图都有可操作的中文结论；
 * ④ 多图时每张单独调用一次图像模型。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageExpressionExecutor } from '../src/toolbox/impl/image-expression.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface ImageCall {
  readonly prompt: string
  readonly model?: string
  readonly images: Array<{ name: string; bytes: Buffer }>
}

function runStub(calls: ImageCall[]): ToolRun {
  let index = 0
  const file = (name: string): ToolFile => ({ relative: `toolbox/assets/${name}`, url: '', path: `/workspace/${name}` })
  // 只实现被测路径用到的成员；其余按 unknown 转换，不伪造完整运行环境。
  const stub: Partial<ToolRun> = {
    ctx: {} as ToolRun['ctx'],
    workspaceDir: '/workspace',
    projectId: '__tools__',
    settings: {} as ToolRun['settings'],
    signal: new AbortController().signal,
    progress: vi.fn(),
    log: vi.fn(),
    pickModel: (_kind: string, explicit?: string) => explicit ?? 'host|seedream-4.0',
    resolvedModels: [],
    text: vi.fn(),
    vision: vi.fn(),
    image: vi.fn(async (input: ImageCall) => {
      calls.push(input)
      index += 1
      return [file(`expression-${index}.png`)]
    }),
    video: vi.fn(),
    speech: vi.fn(),
    music: vi.fn(),
    transcribe: vi.fn(),
    save: vi.fn(),
    saveNamed: vi.fn(),
    writeText: vi.fn(),
    asset: vi.fn(async (name: string) => file(name)),
    publicUrl: vi.fn(),
    download: vi.fn(),
    read: vi.fn(async () => Buffer.from('source')),
    absolute: vi.fn((relative: string) => `/workspace/${relative}`),
    frames: vi.fn(),
    fetchMedia: vi.fn(),
    render: vi.fn(),
    ffmpeg: vi.fn(async () => undefined),
    probe: vi.fn(),
    probeStrict: vi.fn(async () => ({ durationSec: 0, width: 800, height: 600 })),
  }
  return stub as ToolRun
}

const source = { relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }

describe('image expression', () => {
  it('puts the expression name into the prompt', async () => {
    const calls: ImageCall[] = []
    await imageExpressionExecutor.run({ images: [source], expression: 'surprised' }, runStub(calls))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.prompt).toContain('惊讶')
  })

  it('describes the age adjustment in the prompt', async () => {
    const calls: ImageCall[] = []
    await imageExpressionExecutor.run({ images: [source], age: 'younger' }, runStub(calls))
    expect(calls[0]!.prompt).toContain('降低年龄感')
    await imageExpressionExecutor.run({ images: [source], age: 'keep' }, runStub(calls))
    expect(calls[1]!.prompt).not.toContain('年龄感')
  })

  it('requires extra instructions for the custom expression', async () => {
    await expect(
      imageExpressionExecutor.run({ images: [source], expression: 'custom' }, runStub([])),
    ).rejects.toThrow('自定义')
    const calls: ImageCall[] = []
    await imageExpressionExecutor.run({ images: [source], expression: 'custom', prompt: '抿嘴浅笑' }, runStub(calls))
    expect(calls[0]!.prompt).toContain('抿嘴浅笑')
  })

  it('calls the model once per image', async () => {
    const calls: ImageCall[] = []
    const result = await imageExpressionExecutor.run(
      { images: [source, { ...source, relative: 'toolbox/uploads/b.png', name: 'b.png' }], expression: 'laugh' },
      runStub(calls),
    ) as { expression: string; age: string; images: ToolFile[]; count: number }
    expect(calls).toHaveLength(2)
    expect(calls.every(call => call.images.length === 1)).toBe(true)
    expect(result.expression).toBe('laugh')
    expect(result.age).toBe('keep')
    expect(result.count).toBe(2)
  })

  it('requires at least one image', async () => {
    await expect(imageExpressionExecutor.run({}, runStub([]))).rejects.toThrow('请至少上传一张人像图片')
  })
})
