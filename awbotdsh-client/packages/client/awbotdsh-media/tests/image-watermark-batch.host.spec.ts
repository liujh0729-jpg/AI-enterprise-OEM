/**
 * 图片批量处理执行器：
 * ① info 从 PNG 文件头读出宽高与格式；
 * ② rename 按前缀 + 递增序号生成新文件名；
 * ③ 没有图片时给出中文错误。
 */
import { describe, expect, it, vi } from 'vitest'
import { imageWatermarkBatchExecutor } from '../src/toolbox/impl/image-watermark-batch.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

/** 只带签名与 IHDR 的最小 PNG 头，足够让尺寸解析成功。 */
function pngHeader(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33)
  bytes.writeUInt32BE(0x89504e47, 0)
  bytes.writeUInt32BE(0x0d0a1a0a, 4)
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'latin1')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

const upload = (name: string): { relative: string; name: string; url: string } =>
  ({ relative: `toolbox/uploads/${name}`, name, url: '' })

function runStub(sources: Record<string, Buffer>): { run: ToolRun; save: ReturnType<typeof vi.fn> } {
  let index = 0
  const file = (name: string): ToolFile => ({ relative: `toolbox/assets/${name}`, url: '', path: `/workspace/${name}` })
  // run.save 返回带序号的产物，便于断言调用顺序。
  const save = vi.fn(async (name: string): Promise<ToolFile> => {
    index += 1
    return file(`${index}-${name}`)
  })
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
    vision: vi.fn(),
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
    read: vi.fn(async (relative: string) => {
      const bytes = sources[relative]
      if (bytes === undefined) throw new Error(`missing source: ${relative}`)
      return bytes
    }),
    absolute: vi.fn((relative: string) => `/workspace/${relative}`),
    frames: vi.fn(),
    fetchMedia: vi.fn(),
    render: vi.fn(),
    ffmpeg: vi.fn(async () => undefined),
    probe: vi.fn(),
    probeStrict: vi.fn(async () => ({ durationSec: 0, width: 0, height: 0 })),
  }
  return { run: stub as ToolRun, save }
}

describe('image watermark batch', () => {
  it('reads width and height from the PNG header in info mode', async () => {
    const { run } = runStub({ 'toolbox/uploads/a.png': pngHeader(640, 480) })
    const result = await imageWatermarkBatchExecutor.run({ images: [upload('a.png')], action: 'info' }, run) as {
      images: Array<{ name: string; bytes: number; width: number | null; height: number | null; format: string }>
      count: number
    }
    expect(result.count).toBe(1)
    expect(result.images[0]).toMatchObject({ name: 'a.png', width: 640, height: 480, format: 'png' })
    expect(result.images[0]?.bytes).toBe(33)
  })

  it('explains the reason when the header cannot be parsed', async () => {
    const { run } = runStub({ 'toolbox/uploads/b.png': Buffer.from('not an image') })
    const result = await imageWatermarkBatchExecutor.run({ images: [upload('b.png')], action: 'info' }, run) as {
      images: Array<{ width: number | null; note?: string }>
    }
    expect(result.images[0]?.width).toBeNull()
    expect(result.images[0]?.note).toContain('无法从文件头读取尺寸')
  })

  it('generates incrementing filenames from the start number in rename mode', async () => {
    const { run, save } = runStub({
      'toolbox/uploads/a.png': pngHeader(10, 20),
      'toolbox/uploads/b.jpg': Buffer.from('second'),
    })
    const result = await imageWatermarkBatchExecutor.run(
      { images: [upload('a.png'), upload('b.jpg')], action: 'rename', prefix: 'shot-', start: 3 },
      run,
    ) as { renamed: Array<{ from: string; to: string; saved: string }>; count: number }
    expect(save).toHaveBeenCalledTimes(2)
    expect(result.renamed.map(entry => entry.to)).toEqual(['shot-3.png', 'shot-4.jpg'])
    expect(result.renamed[0]?.saved).toBe('toolbox/assets/1-shot-3.png')
    expect(result.count).toBe(2)
  })

  it('saves each image under its original name in strip mode', async () => {
    const { run, save } = runStub({ 'toolbox/uploads/a.png': pngHeader(10, 20) })
    const result = await imageWatermarkBatchExecutor.run({ images: [upload('a.png')], action: 'strip' }, run) as {
      note: string
      outputs: Array<{ source: string; saved: string }>
    }
    expect(save).toHaveBeenCalledWith('a.png', expect.anything())
    expect(result.note).toContain('已按原文件另存，不含附加元数据')
    expect(result.outputs[0]?.source).toBe('a.png')
  })

  it('rejects a submission without images', async () => {
    const { run } = runStub({})
    await expect(imageWatermarkBatchExecutor.run({ action: 'info' }, run)).rejects.toThrow('请至少上传一张图片')
  })
})
