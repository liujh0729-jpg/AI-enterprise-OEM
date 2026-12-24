/**
 * 模型对比执行器：
 * ① 同一提示词分别交给模型 A、B，各调一次图像模型；
 * ② 评判视觉模型同时收到两张结果图，解析出 winner 与分数；
 * ③ A、B 相同或缺提示词都有中文报错。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageCompareExecutor } from '../src/toolbox/impl/image-compare.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface ImageCall {
  readonly prompt: string
  readonly model?: string
  readonly images?: Array<{ name: string; bytes: Buffer }>
}

interface VisionCall {
  readonly prompt: string
  readonly model?: string
  readonly images: Array<{ name: string; bytes: Buffer }>
}

function runStub(options: { judgeReply?: string } = {}): {
  run: ToolRun
  image: ReturnType<typeof vi.fn>
  vision: ReturnType<typeof vi.fn>
} {
  let index = 0
  const file = (name: string): ToolFile => ({ relative: `toolbox/assets/${name}`, url: '', path: `/workspace/${name}` })
  const image = vi.fn(async (_input: ImageCall) => {
    index += 1
    return [file(`result-${index}.png`)]
  })
  const vision = vi.fn(async (_input: VisionCall) => options.judgeReply ?? '{"winner":"B","scoreA":6,"scoreB":9,"reasons":["B 细节更完整","A 有伪影"]}')
  // 只实现被测路径用到的成员；其余按 unknown 转换，不伪造完整运行环境。
  const stub: Partial<ToolRun> = {
    ctx: {} as ToolRun['ctx'],
    workspaceDir: '/workspace',
    projectId: '__tools__',
    settings: {} as ToolRun['settings'],
    signal: new AbortController().signal,
    progress: vi.fn(),
    log: vi.fn(),
    pickModel: (_kind: string, explicit?: string) => explicit ?? 'host|default',
    resolvedModels: [],
    text: vi.fn(),
    vision,
    image,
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
    read: vi.fn(async (relative: string) => Buffer.from(relative)),
    absolute: vi.fn((relative: string) => `/workspace/${relative}`),
    frames: vi.fn(),
    fetchMedia: vi.fn(),
    render: vi.fn(),
    ffmpeg: vi.fn(),
    probe: vi.fn(),
    probeStrict: vi.fn(),
  }
  return { run: stub as ToolRun, image, vision }
}

describe('image compare executor', () => {
  it('calls the image model once per side with its own model id', async () => {
    const { run, image } = runStub()
    await imageCompareExecutor.run({ prompt: '一只橘猫', modelA: 'host|model-a', modelB: 'host|model-b' }, run)
    expect(image).toHaveBeenCalledTimes(2)
    expect(image.mock.calls[0]?.[0]).toMatchObject({ prompt: '一只橘猫', model: 'host|model-a' })
    expect(image.mock.calls[1]?.[0]).toMatchObject({ prompt: '一只橘猫', model: 'host|model-b' })
  })

  it('sends both results to the judge and parses its verdict', async () => {
    const { run, vision } = runStub()
    const result = await imageCompareExecutor.run(
      { prompt: '一只橘猫', modelA: 'host|model-a', modelB: 'host|model-b', judge: 'host|judge-vl' },
      run,
    ) as { verdict: { winner: string; scoreA: number; scoreB: number; reasons: string[] }; modelA: string; modelB: string }
    const call = vision.mock.calls[0]?.[0] as VisionCall
    // 两张结果图按 A、B 顺序交给评判模型。
    expect(call.images.map(item => item.name)).toEqual(['A-result-1.png', 'B-result-2.png'])
    expect(call.model).toBe('host|judge-vl')
    expect(call.prompt).toContain('贴合提示词')
    expect(result.verdict).toEqual({ winner: 'B', scoreA: 6, scoreB: 9, reasons: ['B 细节更完整', 'A 有伪影'] })
    expect(result.modelA).toBe('host|model-a')
    expect(result.modelB).toBe('host|model-b')
  })

  it('keeps the raw judge reply when it is not JSON', async () => {
    const { run } = runStub({ judgeReply: 'A 更好一些，因为有更清晰的光影。' })
    const result = await imageCompareExecutor.run({ prompt: '一只橘猫', modelA: 'host|a', modelB: 'host|b' }, run) as {
      verdict: { winner: string; reasons: string[] }
    }
    expect(result.verdict.winner).toBe('unknown')
    expect(result.verdict.reasons).toEqual(['A 更好一些，因为有更清晰的光影。'])
  })

  it('refuses when both sides pick the same model', async () => {
    const { run, image } = runStub()
    await expect(imageCompareExecutor.run({ prompt: '一只橘猫', modelA: 'host|same', modelB: 'host|same' }, run))
      .rejects.toThrow('模型 A 与模型 B 相同')
    expect(image).not.toHaveBeenCalled()
  })

  it('refuses without a prompt', async () => {
    const { run, image } = runStub()
    await expect(imageCompareExecutor.run({ modelA: 'host|a', modelB: 'host|b' }, run)).rejects.toThrow('请填写提示词')
    expect(image).not.toHaveBeenCalled()
  })

  it('passes the reference image to both image calls', async () => {
    const { run, image } = runStub()
    await imageCompareExecutor.run(
      { prompt: '改成水彩', images: [{ relative: 'toolbox/uploads/ref.png', name: 'ref.png', url: '' }], modelA: 'host|a', modelB: 'host|b' },
      run,
    )
    expect(image.mock.calls[0]?.[0]).toMatchObject({ images: [{ name: 'ref.png', bytes: Buffer.from('toolbox/uploads/ref.png') }] })
    expect(image.mock.calls[1]?.[0]).toMatchObject({ images: [{ name: 'ref.png', bytes: Buffer.from('toolbox/uploads/ref.png') }] })
  })
})
