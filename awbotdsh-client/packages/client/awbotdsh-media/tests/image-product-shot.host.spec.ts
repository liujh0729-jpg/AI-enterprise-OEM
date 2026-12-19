/**
 * 商品图生成执行器：
 * ① 布景决定提示词的布景与灯光描述，默认影棚；
 * ② 商品图与背景参考图一起作为参考图，最多 4 张；
 * ③ 缺商品图、自定义布景缺补充指令时报中文错误。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageProductShotExecutor } from '../src/toolbox/impl/image-product-shot.ts'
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
      return [file(`shot-${index}.png`)]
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

describe('image product shot', () => {
  it('defaults to the studio scene with seamless white background and soft even lighting', async () => {
    const calls: ImageCall[] = []
    const result = await imageProductShotExecutor.run(
      { images: [upload('goods.png')] },
      runStub(calls),
    ) as { scene: string; images: ToolFile[]; count: number }
    expect(calls).toHaveLength(1)
    expect(calls[0]!.prompt).toContain('纯白无缝背景')
    expect(calls[0]!.prompt).toContain('柔和均匀的布光')
    expect(calls[0]!.prompt).toContain('轻微自然的投影')
    expect(calls[0]!.prompt).toContain('不虚构商品上没有的特征')
    expect(result.scene).toBe('studio')
    expect(result.count).toBe(1)
  })

  it('uses the user instructions for the custom scene', async () => {
    const calls: ImageCall[] = []
    await imageProductShotExecutor.run(
      { images: [upload('goods.png')], scene: 'custom', prompt: '放在木质桌面上，暖光' },
      runStub(calls),
    )
    expect(calls[0]!.prompt).toContain('放在木质桌面上，暖光')
    expect(calls[0]!.prompt).not.toContain('纯白无缝背景')
  })

  it('requires instructions when the scene is custom', async () => {
    await expect(imageProductShotExecutor.run({ images: [upload('goods.png')], scene: 'custom' }, runStub([])))
      .rejects.toThrow('补充指令')
  })

  it('requires at least one goods image', async () => {
    await expect(imageProductShotExecutor.run({}, runStub([]))).rejects.toThrow('请至少上传一张商品图')
  })

  it('passes at most four reference images, the background included', async () => {
    const calls: ImageCall[] = []
    await imageProductShotExecutor.run(
      {
        images: [upload('a.png'), upload('b.png'), upload('c.png'), upload('d.png')],
        background: upload('bg.png'),
      },
      runStub(calls),
    )
    expect(calls[0]!.images.map(image => image.name)).toEqual(['a.png', 'b.png', 'c.png', 'd.png'])
    expect(calls[0]!.prompt).toContain('背景参考图中的背景')
    const withRoom: ImageCall[] = []
    await imageProductShotExecutor.run(
      { images: [upload('a.png'), upload('b.png')], background: upload('bg.png') },
      runStub(withRoom),
    )
    expect(withRoom[0]!.images.map(image => image.name)).toEqual(['a.png', 'b.png', 'bg.png'])
  })
})
