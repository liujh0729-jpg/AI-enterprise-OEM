import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PdfService } from '../../src/daily/pdf/service.ts'
import { openPdf } from '../../src/daily/pdf/engine.ts'

/** 1×1 透明红点 PNG：足够验证图片嵌入路径。 */
const DOT_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

let dir = ''
let service: PdfService

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pdf-sign-'))
  service = new PdfService(join(dir, 'pdf-index.json'))
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('pdf signing', () => {
  it('places a signature image and writes a caption on the chosen page', async () => {
    const doc = await service.createBlank({ name: '合同.pdf' })
    const result = await service.sign(doc.id, { image: DOT_PNG, page: 1, signer: '张三', reason: '确认盖章', width: 120, height: 40 })
    expect(result.page).toBe(1)
    expect(result.signedBy).toBe('张三')
    const { bytes } = await service.bytes(doc.id)
    const document = openPdf(bytes)
    const page = document.pages[0]
    const raw = page ? document.objects.get(page.id)?.raw ?? '' : ''
    expect(raw).toMatch(/\/XObject\s*<<[^>]*\/SigImg\s+\d+\s+0\s+R/)
    const imageRef = Number(/\/SigImg\s+(\d+)\s+0\s+R/.exec(raw)?.[1] ?? 0)
    const image = document.objects.get(imageRef)?.raw ?? ''
    expect(image).toContain('/Subtype /Image')
    expect(image).toContain('/ColorSpace /DeviceRGB')
  })

  it('rejects a missing image and a page beyond the end', async () => {
    const doc = await service.createBlank({ name: '合同.pdf' })
    await expect(service.sign(doc.id, { image: '' })).rejects.toThrow('签名图片')
    await expect(service.sign(doc.id, { image: DOT_PNG, page: 5 })).rejects.toThrow('不存在')
  })
})
