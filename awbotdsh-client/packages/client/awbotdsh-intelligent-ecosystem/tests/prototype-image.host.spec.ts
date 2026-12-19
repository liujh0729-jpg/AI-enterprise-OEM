import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PrototypeService, type PrototypeServiceOptions } from '../src/daily/prototype/service.ts'

const roots: string[] = []

async function service (media?: PrototypeServiceOptions['media']): Promise<PrototypeService> {
  const root = await mkdtemp(join(tmpdir(), 'awbotdsh-proto-image-'))
  roots.push(root)
  const svc = new PrototypeService({ root, ...(media ? { media } : {}) })
  await svc.init()
  return svc
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])

describe('prototype image generation', () => {
  it('stores the generated image as an asset and adds an image node', async () => {
    const root = await mkdtemp(join(tmpdir(), 'awbotdsh-proto-src-'))
    roots.push(root)
    const file = join(root, 'shot.png')
    await writeFile(file, png)
    const seen: unknown[] = []
    const svc = await service({
      imageGenerate: async (input: unknown) => {
        seen.push(input)
        return { model: 'test-model', images: [{ path: file }] }
      },
    })
    const doc = await svc.create({ title: 'Img' })
    const result = await svc.generateImage(doc.id, { prompt: '一个登录页', x: 12, y: 34 })
    expect(result.model).toBe('test-model')
    expect(result.asset).toMatch(/^[a-f0-9]{64}\.png$/u)
    expect(result.nodeId).toBeTruthy()
    expect((seen[0] as { prompt: string }).prompt).toBe('一个登录页')
    const next = await svc.get(doc.id)
    const node = next.pages[0]?.nodes.find(item => item.type === 'image')
    expect(node?.assetId).toBe(result.asset)
    expect(node?.x).toBe(12)
    expect(next.assets[result.asset]).toBeTruthy()
  })

  it('reports an actionable error without the media bridge', async () => {
    const svc = await service()
    const doc = await svc.create({ title: 'NoBridge' })
    await expect(svc.generateImage(doc.id, { prompt: 'x' })).rejects.toMatchObject({ code: 'media_unavailable' })
  })

  it('rejects an empty prompt', async () => {
    const svc = await service({ imageGenerate: async () => ({ model: 'm', images: [] }) })
    const doc = await svc.create({ title: 'Empty' })
    await expect(svc.generateImage(doc.id, { prompt: '   ' })).rejects.toMatchObject({ code: 'empty_prompt' })
  })
})
