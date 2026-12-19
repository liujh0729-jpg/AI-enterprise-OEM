/**
 * 图片反推提示词执行器：
 * ① 每张图片单独调用一次视觉模型，结果按顺序汇总；
 * ② 汇总文本保存为 txt 并返回相对路径；
 * ③ 无图报错，模型参数原样透传。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageDescribeExecutor } from '../src/toolbox/impl/image-describe.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface VisionCall {
  readonly prompt: string
  readonly system?: string
  readonly model?: string
  readonly images: Array<{ name: string; bytes: Buffer }>
}

function runStub(options: { replies?: string[] } = {}): { run: ToolRun; vision: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> } {
  const replies = options.replies ?? ['first description', 'second description']
  let index = 0
  const file = (name: string): ToolFile => ({ relative: `toolbox/assets/${name}`, url: '', path: `/workspace/${name}` })
  const vision = vi.fn(async (_input: VisionCall) => {
    const reply = replies[index] ?? `description ${index + 1}`
    index += 1
    return reply
  })
  const save = vi.fn(async (name: string) => file(name))
  // 只实现被测路径用到的成员；其余按 unknown 转换，不伪造完整运行环境。
  const stub: Partial<ToolRun> = {
    ctx: {} as ToolRun['ctx'],
    workspaceDir: '/workspace',
    projectId: '__tools__',
    settings: {} as ToolRun['settings'],
    signal: new AbortController().signal,
    progress: vi.fn(),
    log: vi.fn(),
    pickModel: (_kind: string, explicit?: string) => explicit ?? 'host|vision-default',
    resolvedModels: [],
    text: vi.fn(),
    vision,
    image: vi.fn(),
    video: vi.fn(),
    speech: vi.fn(),
    music: vi.fn(),
    transcribe: vi.fn(),
    save,
    saveNamed: vi.fn(),
    writeText: vi.fn(),
    asset: vi.fn(async (name: string) => file(name)),
    publicUrl: vi.fn(),
    download: vi.fn(),
    read: vi.fn(async (relative: string) => Buffer.from(relative)),
    absolute: vi.fn((relative: string) => `/workspace/${relative}`),
    frames: vi.fn(),
    fetchMedia: vi.fn(),
    render: vi.fn(),
    ffmpeg: vi.fn(),
    probe: vi.fn(),
    probeStrict: vi.fn(),
  }
  return { run: stub as ToolRun, vision, save }
}

const twoImages = [
  { relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' },
  { relative: 'toolbox/uploads/b.png', name: 'b.png', url: '' },
]

describe('image describe executor', () => {
  it('calls the vision model once per image and joins results in order', async () => {
    const { run, vision } = runStub()
    const result = await imageDescribeExecutor.run({ images: twoImages }, run) as { prompts: string[]; txt_relative: string; count: number }
    expect(vision).toHaveBeenCalledTimes(2)
    expect(vision.mock.calls[0]?.[0]).toMatchObject({ images: [{ name: 'a.png', bytes: Buffer.from('toolbox/uploads/a.png') }] })
    expect(vision.mock.calls[1]?.[0]).toMatchObject({ images: [{ name: 'b.png', bytes: Buffer.from('toolbox/uploads/b.png') }] })
    expect(result.prompts).toEqual(['first description', 'second description'])
    expect(result.count).toBe(2)
  })

  it('saves the joined prompts as a txt file', async () => {
    const { run, save } = runStub()
    const result = await imageDescribeExecutor.run({ images: twoImages }, run) as { txt_relative: string }
    expect(save).toHaveBeenCalledTimes(1)
    const [name, bytes] = save.mock.calls[0] as [string, Buffer]
    expect(name).toMatch(/^describe-\d+\.txt$/)
    expect(bytes.toString('utf8')).toContain('first description')
    expect(bytes.toString('utf8')).toContain('second description')
    expect(result.txt_relative).toBe(`toolbox/assets/${name}`)
  })

  it('refuses without images', async () => {
    const { run, vision } = runStub()
    await expect(imageDescribeExecutor.run({}, run)).rejects.toThrow('请至少上传一张图片')
    expect(vision).not.toHaveBeenCalled()
  })

  it('passes the picked model through to the vision call', async () => {
    const { run, vision } = runStub()
    await imageDescribeExecutor.run({ images: twoImages, model: 'host|vision-pro' }, run)
    expect(vision.mock.calls[0]?.[0]).toMatchObject({ model: 'host|vision-pro' })
    expect(vision.mock.calls[1]?.[0]).toMatchObject({ model: 'host|vision-pro' })
  })

  it('omits the model when the picker is left empty', async () => {
    const { run, vision } = runStub()
    await imageDescribeExecutor.run({ images: twoImages }, run)
    expect(vision.mock.calls[0]?.[0]).not.toHaveProperty('model')
  })
})
