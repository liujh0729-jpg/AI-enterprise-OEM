import { describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { imageEditExecutor } from '../src/toolbox/impl/image-edit.ts'
import { imageSmartEraseExecutor } from '../src/toolbox/impl/smart-erase.ts'
import type { ToolFile, ToolRun } from '../src/toolbox/run.ts'

const FILES: ToolFile[] = [
  { relative: 'gen/edit-1.png', url: '/drama-media/p/gen/edit-1.png', path: '/tmp/p/gen/edit-1.png', bytes: 12 },
]

const MASK_FIELD = {
  key: 'mask',
  type: 'upload',
  accept: 'image',
  multiple: false,
  maxFiles: 1,
  label: { zh: '蒙版', en: 'Mask' },
  hint: { zh: '可选：白色区域会被修改，黑色区域保留', en: 'Optional: white areas are edited, black areas are kept' },
}

interface FakeRun {
  readonly run: ToolRun
  readonly image: ReturnType<typeof vi.fn>
  readonly read: Mock<(relative: string) => Promise<Buffer>>
  readonly progress: ReturnType<typeof vi.fn>
}

/** Minimal ToolRun: only the members both executors touch, keyed by uploaded path. */
function fakeRun(bodies: Record<string, string>): FakeRun {
  const image = vi.fn(async () => FILES)
  const read = vi.fn(async (relative: string) => {
    const body = bodies[relative]
    if (body === undefined) throw new Error(`unexpected read: ${relative}`)
    return Buffer.from(body)
  })
  const progress = vi.fn()
  return { run: { image, read, progress } as unknown as ToolRun, image, read, progress }
}

function uploaded(relative: string, name: string): { relative: string; name: string; url: string } {
  return { relative, name, url: `/drama-media/p/${relative}` }
}

describe('image-edit mask plumbing', () => {
  it('calls run.image without a mask property when no mask is uploaded', async () => {
    const { run, image, read } = fakeRun({ 'uploads/a.png': 'a' })
    const result = await imageEditExecutor.run({
      images: [uploaded('uploads/a.png', 'a.png')],
      prompt: '把背景换成海边',
      size: '1024x1024',
    }, run)

    expect(image).toHaveBeenCalledTimes(1)
    const [request] = image.mock.calls[0] as [Record<string, unknown>]
    expect('mask' in request).toBe(false)
    expect(request.images).toEqual([{ name: 'a.png', bytes: Buffer.from('a') }])
    expect(read.mock.calls.map(([relative]) => relative)).toEqual(['uploads/a.png'])
    expect(result).toEqual({ prompt: '把背景换成海边', images: FILES, count: FILES.length })
  })

  it('reads the mask upload and forwards its name and bytes', async () => {
    const { run, image, read } = fakeRun({ 'uploads/a.png': 'a', 'uploads/mask.png': 'mask-bytes' })
    await imageEditExecutor.run({
      images: [uploaded('uploads/a.png', 'a.png')],
      mask: uploaded('uploads/mask.png', 'mask.png'),
      prompt: '只改白色区域',
    }, run)

    expect(read.mock.calls.map(([relative]) => relative).sort()).toEqual(['uploads/a.png', 'uploads/mask.png'])
    expect(image).toHaveBeenCalledTimes(1)
    const [request] = image.mock.calls[0] as [{ mask?: { name: string; bytes: Buffer } }]
    expect(request.mask).toEqual({ name: 'mask.png', bytes: Buffer.from('mask-bytes') })
  })

  it('treats an empty mask upload value as absent', async () => {
    const { run, image } = fakeRun({ 'uploads/a.png': 'a' })
    await imageEditExecutor.run({
      images: [uploaded('uploads/a.png', 'a.png')],
      mask: { relative: '', name: '', url: '' },
      prompt: '只改白色区域',
    }, run)

    const [request] = image.mock.calls[0] as [Record<string, unknown>]
    expect('mask' in request).toBe(false)
  })
})

describe('image-smart-erase mask plumbing', () => {
  it('passes the same mask to every per-image call', async () => {
    const { run, image, progress } = fakeRun({
      'uploads/a.png': 'a',
      'uploads/b.png': 'b',
      'uploads/mask.png': 'mask-bytes',
    })
    const result = await imageSmartEraseExecutor.run({
      images: [uploaded('uploads/a.png', 'a.png'), uploaded('uploads/b.png', 'b.png')],
      mask: uploaded('uploads/mask.png', 'mask.png'),
      scope: 'subtitle',
    }, run)

    expect(progress).toHaveBeenCalledTimes(3)
    expect(image).toHaveBeenCalledTimes(2)
    const requests = image.mock.calls.map(([request]) => request as { mask?: { name: string; bytes: Buffer } })
    for (const request of requests) {
      expect(request.mask).toEqual({ name: 'mask.png', bytes: Buffer.from('mask-bytes') })
    }
    expect(result).toEqual({
      scope: 'subtitle',
      prompt: '去除图片中所有字幕、文字、数字与排版文字，保持主体、背景、纹理和光影自然，修复痕迹不可见',
      images: [...FILES, ...FILES],
      count: FILES.length * 2,
    })
  })

  it('keeps the per-image calls mask-free when no mask is uploaded', async () => {
    const { run, image } = fakeRun({ 'uploads/a.png': 'a', 'uploads/b.png': 'b' })
    await imageSmartEraseExecutor.run({
      images: [uploaded('uploads/a.png', 'a.png'), uploaded('uploads/b.png', 'b.png')],
      scope: 'overlay',
    }, run)

    expect(image).toHaveBeenCalledTimes(2)
    for (const [request] of image.mock.calls as Array<[Record<string, unknown>]>) {
      expect('mask' in request).toBe(false)
      expect(Array.isArray(request.images)).toBe(true)
    }
  })
})

describe('mask field declarations', () => {
  it('declares the optional single-image mask upload on both executors', () => {
    for (const executor of [imageEditExecutor, imageSmartEraseExecutor]) {
      expect(executor.fields.find(field => field.key === 'mask')).toEqual(MASK_FIELD)
    }
  })
})
