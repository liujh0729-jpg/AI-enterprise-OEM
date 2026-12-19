/**
 * 图片局部重绘执行器：
 * ① 源图与蒙版都读成字节后交给 run.image；
 * ② auto 尺寸不下发 size，显式尺寸原样透传；
 * ③ 缺图、缺蒙版、缺描述都有可操作结论。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageInpaintExecutor } from '../src/toolbox/impl/image-inpaint.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

interface ImageCall {
  readonly prompt: string
  readonly model?: string
  readonly size?: string
  readonly images?: Array<{ name: string; bytes: Buffer }>
  readonly mask?: { name: string; bytes: Buffer }
}

const source = { relative: 'toolbox/uploads/a.png', name: 'a.png', url: '' }
const mask = { relative: 'toolbox/uploads/mask.png', name: 'mask.png', url: '' }

function runStub(calls: ImageCall[]): ToolRun {
  const file = (name: string): ToolFile => ({ relative: `toolbox/assets/${name}`, url: '', path: `/workspace/${name}` })
  // 只实现被测路径用到的成员；其余按 unknown 转换，不伪造完整运行环境。
  const stub: Partial<ToolRun> = {
    progress: vi.fn(),
    read: vi.fn(async (relative: string) => Buffer.from(relative.endsWith('mask.png') ? 'mask' : 'source')),
    image: vi.fn(async (input: ImageCall) => {
      calls.push(input)
      return [file('out.png')]
    }),
  }
  return stub as ToolRun
}

describe('image inpaint', () => {
  it('sends the source image and mask to the image gateway', async () => {
    const calls: ImageCall[] = []
    const result = await imageInpaintExecutor.run(
      { images: [source], mask: [mask], prompt: '把天空改成晚霞', size: '1024x1536', model: 'host|seedream-4.0' },
      runStub(calls),
    ) as { prompt: string; images: ToolFile[]; count: number }
    expect(calls).toHaveLength(1)
    const call = calls[0] as ImageCall
    expect(call.images).toEqual([{ name: 'a.png', bytes: Buffer.from('source') }])
    expect(call.mask).toEqual({ name: 'mask.png', bytes: Buffer.from('mask') })
    expect(call.prompt).toContain('把天空改成晚霞')
    expect(call.prompt).toContain('白色区域')
    expect(call.size).toBe('1024x1536')
    expect(call.model).toBe('host|seedream-4.0')
    expect(result.prompt).toBe('把天空改成晚霞')
    expect(result.count).toBe(1)
  })

  it('omits size when auto', async () => {
    const calls: ImageCall[] = []
    await imageInpaintExecutor.run({ images: [source], mask: [mask], prompt: '补全背景' }, runStub(calls))
    expect(calls[0]?.size).toBeUndefined()
  })

  it('requires a mask', async () => {
    await expect(imageInpaintExecutor.run({ images: [source], prompt: '补全背景' }, runStub([])))
      .rejects.toThrow('蒙版')
  })

  it('requires a prompt', async () => {
    await expect(imageInpaintExecutor.run({ images: [source], mask: [mask], prompt: '   ' }, runStub([])))
      .rejects.toThrow('重绘描述')
  })
})
