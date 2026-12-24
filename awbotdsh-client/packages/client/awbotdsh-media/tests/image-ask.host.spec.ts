/**
 * 图片问答执行器：
 * ① 每张图片单独调用一次视觉模型，mode 决定 system 与 prompt；
 * ② 多问题按行进入 prompt，结果汇总保存为 txt；
 * ③ 无图或缺问题都有中文报错。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageAskExecutor } from '../src/toolbox/impl/image-ask.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface VisionCall {
  readonly prompt: string
  readonly system?: string
  readonly model?: string
  readonly images: Array<{ name: string; bytes: Buffer }>
}

function runStub(options: { replies?: string[] } = {}): { run: ToolRun; vision: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> } {
  const replies = options.replies ?? ['answer one', 'answer two']
  let index = 0
  const file = (name: string): ToolFile => ({ relative: `toolbox/assets/${name}`, url: '', path: `/workspace/${name}` })
  const vision = vi.fn(async (_input: VisionCall) => {
    const reply = replies[index] ?? `answer ${index + 1}`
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

const imageA = { relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }
const imageB = { relative: 'toolbox/uploads/b.png', name: 'b.png', url: '' }
const twoImages = [imageA, imageB]

describe('image ask executor', () => {
  it('puts every line of the question into the qa prompt', async () => {
    const { run, vision } = runStub()
    await imageAskExecutor.run(
      { images: [twoImages[0]], mode: 'qa', question: '画面里有几个人？\n他们在做什么？' },
      run,
    )
    const call = vision.mock.calls[0]?.[0] as VisionCall
    expect(call.prompt).toContain('画面里有几个人？')
    expect(call.prompt).toContain('他们在做什么？')
    expect(call.system).toContain('图像问答')
  })

  it('uses different system and prompt for ocr and audit', async () => {
    const ocr = runStub()
    await imageAskExecutor.run({ images: [twoImages[0]], mode: 'ocr', question: '只提取标题' }, ocr.run)
    const audit = runStub()
    await imageAskExecutor.run({ images: [twoImages[0]], mode: 'audit', question: '是否有水印' }, audit.run)
    const ocrCall = ocr.vision.mock.calls[0]?.[0] as VisionCall
    const auditCall = audit.vision.mock.calls[0]?.[0] as VisionCall
    expect(ocrCall.system).toContain('OCR')
    expect(ocrCall.prompt).toContain('逐字提取')
    expect(ocrCall.prompt).toContain('只提取标题')
    expect(auditCall.system).toContain('合规审核')
    expect(auditCall.prompt).toContain('是否有水印')
    expect(auditCall.prompt).toContain('需复核')
    expect(ocrCall.system).not.toBe(auditCall.system)
  })

  it('falls back to the default audit checklist when no question is written', async () => {
    const { run, vision } = runStub()
    await imageAskExecutor.run({ images: [twoImages[0]], mode: 'audit' }, run)
    const call = vision.mock.calls[0]?.[0] as VisionCall
    expect(call.prompt).toContain('是否有暴力内容')
    expect(call.prompt).toContain('是否有违法内容')
  })

  it('calls the vision model once per image and returns every answer', async () => {
    const { run, vision } = runStub()
    const result = await imageAskExecutor.run({ images: twoImages, mode: 'qa', question: '这是什么？' }, run) as {
      mode: string
      answers: string[]
      count: number
    }
    expect(vision).toHaveBeenCalledTimes(2)
    expect(vision.mock.calls[0]?.[0]).toMatchObject({ images: [{ name: 'a.png', bytes: Buffer.from('toolbox/uploads/a.png') }] })
    expect(vision.mock.calls[1]?.[0]).toMatchObject({ images: [{ name: 'b.png', bytes: Buffer.from('toolbox/uploads/b.png') }] })
    expect(result).toMatchObject({ mode: 'qa', answers: ['answer one', 'answer two'], count: 2 })
  })

  it('saves the joined answers as a txt file', async () => {
    const { run, save } = runStub()
    const result = await imageAskExecutor.run({ images: twoImages, mode: 'qa', question: '这是什么？' }, run) as { txt_relative: string }
    expect(save).toHaveBeenCalledTimes(1)
    const [name, bytes] = save.mock.calls[0] as [string, Buffer]
    expect(name).toMatch(/^image-ask-\d+\.txt$/)
    expect(bytes.toString('utf8')).toContain('answer one')
    expect(bytes.toString('utf8')).toContain('answer two')
    expect(result.txt_relative).toBe(`toolbox/assets/${name}`)
  })

  it('passes the picked model through and omits it when empty', async () => {
    const picked = runStub()
    await imageAskExecutor.run({ images: [twoImages[0]], mode: 'qa', question: '这是什么？', model: 'host|vision-pro' }, picked.run)
    expect(picked.vision.mock.calls[0]?.[0]).toMatchObject({ model: 'host|vision-pro' })
    const empty = runStub()
    await imageAskExecutor.run({ images: [twoImages[0]], mode: 'qa', question: '这是什么？' }, empty.run)
    expect(empty.vision.mock.calls[0]?.[0]).not.toHaveProperty('model')
  })

  it('refuses without images or without a question', async () => {
    const { run, vision } = runStub()
    await expect(imageAskExecutor.run({ question: '这是什么？' }, run)).rejects.toThrow('请至少上传一张图片')
    await expect(imageAskExecutor.run({ images: [twoImages[0]] }, run)).rejects.toThrow('请填写问题')
    expect(vision).not.toHaveBeenCalled()
  })
})
