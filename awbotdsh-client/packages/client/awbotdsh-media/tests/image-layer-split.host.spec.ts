/**
 * 图层拆分执行器：
 * ① 每个主体单独调用一次图像模型，结果按顺序登记为独立图层；
 * ② 每层附带白底预览；预览失败不影响图层本身；
 * ③ 缺图、缺对象、层数越界都有可操作结论。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageLayerSplitExecutor } from '../src/toolbox/impl/image-layer-split.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface ImageCall {
  readonly prompt: string
  readonly model?: string
  readonly images: Array<{ name: string; bytes: Buffer }>
}

function runStub(calls: ImageCall[], options: { previewFails?: boolean } = {}): ToolRun {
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
      return [file(`part-${index}.png`)]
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
    ffmpeg: options.previewFails ? vi.fn(async () => { throw new Error('ffmpeg missing') }) : vi.fn(async () => undefined),
    probe: vi.fn(),
    probeStrict: vi.fn(async () => ({ durationSec: 0, width: 800, height: 600 })),
  }
  return stub as ToolRun
}

describe('image layer split', () => {
  it('runs one model call per subject and returns one layer each', async () => {
    const calls: ImageCall[] = []
    const result = await imageLayerSplitExecutor.run(
      { images: [{ relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }], mode: 'objects', elements: '人物, 天空, 建筑', layers: 2 },
      runStub(calls),
    ) as { layers: Array<{ name: string; image: ToolFile; preview?: ToolFile }>; count: number; source: { width: number; height: number } }
    // layers=2 是上限：只拆前两个对象。
    expect(calls).toHaveLength(2)
    expect(calls[0]!.prompt).toContain('人物')
    expect(calls[0]!.prompt).toContain('800x600')
    expect(calls[1]!.prompt).toContain('天空')
    expect(result.count).toBe(2)
    expect(result.source).toEqual({ width: 800, height: 600 })
    expect(result.layers.map(layer => layer.name)).toEqual(['object-1', 'object-2'])
    expect(result.layers.every(layer => layer.preview !== undefined)).toBe(true)
  })

  it('keeps the layer when the preview render fails', async () => {
    const result = await imageLayerSplitExecutor.run(
      { images: [{ relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }] },
      runStub([], { previewFails: true }),
    ) as { layers: Array<{ preview?: ToolFile }> }
    expect(result.layers).toHaveLength(1)
    expect(result.layers[0]!.preview).toBeUndefined()
  })

  it('requires an image and objects for the objects mode', async () => {
    await expect(imageLayerSplitExecutor.run({}, runStub([]))).rejects.toThrow('请至少上传一张图片')
    await expect(imageLayerSplitExecutor.run(
      { images: [{ relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }], mode: 'objects' },
      runStub([]),
    )).rejects.toThrow('elements')
  })
})
