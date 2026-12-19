/**
 * 证件照执行器：
 * ① 规格 → 精确像素尺寸（未知按一寸），自定义保持原图尺寸；
 * ② 背景色语义进入提示词，keep 保留原背景；
 * ③ 每张图单独调用一次图像模型，size 为目标尺寸；
 * ④ 无图时报可操作的中文错误。
 */
import { describe, expect, it, vi } from 'vitest'
import { idPhotoSize, imageIdPhotoExecutor } from '../src/toolbox/impl/image-id-photo.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface ImageCall {
  readonly prompt: string
  readonly model?: string
  readonly size?: string
  readonly images: Array<{ name: string; bytes: Buffer }>
}

function runStub(calls: ImageCall[], options: { width?: number; height?: number } = {}): ToolRun {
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
      return [file(`id-photo-${index}.png`)]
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
    probeStrict: vi.fn(async () => ({ durationSec: 0, width: options.width ?? 800, height: options.height ?? 600 })),
  }
  return stub as ToolRun
}

const source = { relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }

describe('id photo size', () => {
  it('maps every spec to its exact pixel size', () => {
    expect(idPhotoSize('1inch')).toEqual({ width: 295, height: 413 })
    expect(idPhotoSize('2inch')).toEqual({ width: 413, height: 579 })
    expect(idPhotoSize('small2')).toEqual({ width: 413, height: 531 })
    expect(idPhotoSize('big1')).toEqual({ width: 390, height: 567 })
    expect(idPhotoSize('passport')).toEqual({ width: 390, height: 567 })
    expect(idPhotoSize('visa')).toEqual({ width: 600, height: 600 })
  })

  it('falls back to the one-inch size for unknown specs', () => {
    expect(idPhotoSize('unknown')).toEqual({ width: 295, height: 413 })
    expect(idPhotoSize('')).toEqual({ width: 295, height: 413 })
  })
})

describe('image id photo', () => {
  it('puts the background colour into the prompt', async () => {
    const calls: ImageCall[] = []
    await imageIdPhotoExecutor.run({ images: [source], spec: '1inch', bg: 'blue' }, runStub(calls))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.prompt).toContain('蓝色')
    expect(calls[0]!.prompt).toContain('去掉原背景')
  })

  it('keeps the original background when asked', async () => {
    const calls: ImageCall[] = []
    await imageIdPhotoExecutor.run({ images: [source], bg: 'keep' }, runStub(calls))
    expect(calls[0]!.prompt).toContain('保留原背景')
    expect(calls[0]!.prompt).not.toContain('去掉原背景')
  })

  it('appends the extra instruction', async () => {
    const calls: ImageCall[] = []
    await imageIdPhotoExecutor.run({ images: [source], prompt: '穿深色正装' }, runStub(calls))
    expect(calls[0]!.prompt).toContain('穿深色正装')
  })

  it('calls the model once per image at the target size', async () => {
    const calls: ImageCall[] = []
    const result = await imageIdPhotoExecutor.run(
      { images: [source, { ...source, relative: 'toolbox/uploads/b.png', name: 'b.png' }], spec: '2inch', bg: 'red' },
      runStub(calls),
    ) as { spec: string; bg: string; images: ToolFile[]; count: number }
    expect(calls).toHaveLength(2)
    expect(calls[0]!.size).toBe('413x579')
    expect(calls[1]!.size).toBe('413x579')
    expect(calls.every(call => call.images.length === 1)).toBe(true)
    expect(result.spec).toBe('2inch')
    expect(result.bg).toBe('red')
    expect(result.count).toBe(2)
  })

  it('keeps the source size for the custom spec', async () => {
    const calls: ImageCall[] = []
    await imageIdPhotoExecutor.run({ images: [source], spec: 'custom' }, runStub(calls, { width: 1000, height: 1400 }))
    expect(calls[0]!.size).toBe('1000x1400')
  })

  it('requires at least one image', async () => {
    await expect(imageIdPhotoExecutor.run({}, runStub([]))).rejects.toThrow('请至少上传一张图片')
  })
})
