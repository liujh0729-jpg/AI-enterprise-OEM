/**
 * 草图转成品执行器：
 * ① finish 决定提示词里的质感描述，默认写实；
 * ② 第一张草图定结构，全部图片按顺序交给图像模型；
 * ③ 缺草图、缺补充指令时报中文错误。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageSketchToImageExecutor } from '../src/toolbox/impl/image-sketch-to-image.ts'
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
      return [file(`sketch-${index}.png`)]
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
    read: vi.fn(async (relative: string) => Buffer.from(relative)),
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

const upload = (name: string): { relative: string; name: string; url: string } =>
  ({ relative: `toolbox/uploads/${name}`, name, url: '' })

describe('image sketch to image', () => {
  it('defaults to the realistic finish with real light and material', async () => {
    const calls: ImageCall[] = []
    const result = await imageSketchToImageExecutor.run(
      { images: [upload('sketch.png')], prompt: '现代客厅' },
      runStub(calls),
    ) as { finish: string; images: ToolFile[]; count: number }
    expect(calls).toHaveLength(1)
    expect(calls[0]!.prompt).toContain('真实的光影与材质')
    expect(calls[0]!.prompt).toContain('现代客厅')
    expect(calls[0]!.prompt).toContain('结构与布局')
    expect(result.finish).toBe('realistic')
    expect(result.count).toBe(1)
  })

  it('puts the finish material description into the prompt', async () => {
    const floorplan: ImageCall[] = []
    await imageSketchToImageExecutor.run(
      { images: [upload('sketch.png')], finish: 'floorplan', prompt: '两室一厅' },
      runStub(floorplan),
    )
    expect(floorplan[0]!.prompt).toContain('建筑平面图的配色与标注')
    expect(floorplan[0]!.prompt).not.toContain('真实的光影与材质')

    const ui: ImageCall[] = []
    await imageSketchToImageExecutor.run(
      { images: [upload('sketch.png')], finish: 'ui', prompt: '设置页' },
      runStub(ui),
    )
    expect(ui[0]!.prompt).toContain('UI 组件')
    expect(ui[0]!.prompt).toContain('排版')
  })

  it('passes every sketch, at most four, in order', async () => {
    const calls: ImageCall[] = []
    await imageSketchToImageExecutor.run(
      { images: [upload('a.png'), upload('b.png'), upload('c.png'), upload('d.png'), upload('e.png')], prompt: '人物' },
      runStub(calls),
    )
    expect(calls[0]!.images.map(image => image.name)).toEqual(['a.png', 'b.png', 'c.png', 'd.png'])
  })

  it('requires extra instructions', async () => {
    await expect(imageSketchToImageExecutor.run({ images: [upload('sketch.png')] }, runStub([])))
      .rejects.toThrow('补充指令')
  })

  it('requires at least one sketch', async () => {
    await expect(imageSketchToImageExecutor.run({ prompt: '现代客厅' }, runStub([])))
      .rejects.toThrow('请至少上传一张草图')
  })
})
