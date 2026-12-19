/**
 * 老照片上色/修复执行器：
 * ① 模式决定提示词包含上色、修复还是两者；
 * ② 色调只进入上色部分；
 * ③ 多张图每张单独调用一次；缺图直接报错。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageColorizeExecutor } from '../src/toolbox/impl/image-colorize.ts'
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
      return [file(`colorized-${index}.png`)]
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
    ffmpeg: vi.fn(),
    probe: vi.fn(),
    probeStrict: vi.fn(),
  }
  return stub as ToolRun
}

const upload = { relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }

describe('image colorize', () => {
  it('uses a colorize prompt by default and adds the restore part in both mode', async () => {
    const colorizeCalls: ImageCall[] = []
    await imageColorizeExecutor.run({ images: [upload] }, runStub(colorizeCalls))
    const bothCalls: ImageCall[] = []
    await imageColorizeExecutor.run({ images: [upload], mode: 'both' }, runStub(bothCalls))
    expect(colorizeCalls).toHaveLength(1)
    expect(bothCalls).toHaveLength(1)
    expect(colorizeCalls[0]!.prompt).toContain('上色')
    expect(colorizeCalls[0]!.prompt).not.toContain('修复划痕')
    expect(bothCalls[0]!.prompt).toContain('上色')
    expect(bothCalls[0]!.prompt).toContain('修复划痕')
    expect(bothCalls[0]!.prompt.length).toBeGreaterThan(colorizeCalls[0]!.prompt.length)
  })

  it('puts the palette tone into the prompt and ignores it when restoring', async () => {
    const warmCalls: ImageCall[] = []
    await imageColorizeExecutor.run({ images: [upload], palette: 'warm' }, runStub(warmCalls))
    const naturalCalls: ImageCall[] = []
    await imageColorizeExecutor.run({ images: [upload], palette: 'natural' }, runStub(naturalCalls))
    expect(warmCalls[0]!.prompt).toContain('暖调')
    expect(naturalCalls[0]!.prompt).not.toContain('暖调')
    expect(naturalCalls[0]!.prompt).toContain('自然')

    const restoreCalls: ImageCall[] = []
    await imageColorizeExecutor.run({ images: [upload], mode: 'restore', palette: 'vivid' }, runStub(restoreCalls))
    expect(restoreCalls[0]!.prompt).not.toContain('鲜艳')
    expect(restoreCalls[0]!.prompt).toContain('修复划痕')
  })

  it('calls the model once per image and counts every output', async () => {
    const calls: ImageCall[] = []
    const result = await imageColorizeExecutor.run(
      { images: [upload, { relative: 'toolbox/uploads/b.png', name: 'b.png', url: '' }], mode: 'colorize', palette: 'cool' },
      runStub(calls),
    ) as { mode: string; palette: string; images: ToolFile[]; count: number }
    expect(calls).toHaveLength(2)
    expect(calls.every(call => call.images.length === 1)).toBe(true)
    expect(result.mode).toBe('colorize')
    expect(result.palette).toBe('cool')
    expect(result.count).toBe(2)
    expect(result.images).toHaveLength(2)
  })

  it('appends the extra instruction to the prompt', async () => {
    const calls: ImageCall[] = []
    await imageColorizeExecutor.run({ images: [upload], prompt: '军装为深绿色' }, runStub(calls))
    expect(calls[0]!.prompt).toContain('军装为深绿色')
  })

  it('requires at least one image', async () => {
    await expect(imageColorizeExecutor.run({}, runStub([]))).rejects.toThrow('请至少上传一张图片')
  })
})
