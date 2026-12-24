import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PdfService } from '../../src/daily/pdf/service.ts'
import { openPdf } from '../../src/daily/pdf/engine.ts'

let dir = ''
let service: PdfService

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pdf-annotate-'))
  service = new PdfService(join(dir, 'pdf-index.json'))
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('pdf annotations', () => {
  it('writes highlight, note and strikeout annotations onto the page', async () => {
    const doc = await service.createBlank({ name: '批注.pdf' })
    const result = await service.annotate(doc.id, [
      { page: 1, kind: 'highlight', x: 50, y: 700, width: 200, height: 14, text: '重点' },
      { page: 1, kind: 'note', x: 300, y: 600, width: 20, height: 20, text: '待确认' },
      { page: 1, kind: 'strikeout', x: 50, y: 500, width: 120, height: 12 },
    ])
    expect(result.added).toBe(3)
    const { bytes } = await service.bytes(doc.id)
    const document = openPdf(bytes)
    const page = document.pages[0]
    const raw = page ? document.objects.get(page.id)?.raw ?? '' : ''
    const refs = (/\/Annots\s*\[([^\]]*)\]/.exec(raw)?.[1] ?? '').match(/\d+ 0 R/g) ?? []
    expect(refs).toHaveLength(3)
    const bodies = refs.map(ref => document.objects.get(Number(ref.split(' ')[0]))?.raw ?? '')
    expect(bodies.some(body => /\/Subtype \/Highlight/.test(body) && /\/QuadPoints/.test(body))).toBe(true)
    expect(bodies.some(body => /\/Subtype \/Text/.test(body))).toBe(true)
    expect(bodies.some(body => /\/Subtype \/StrikeOut/.test(body))).toBe(true)
    expect(bodies.some(body => /FEFF/.test(body))).toBe(true)
  })

  it('rejects unsupported kinds, empty rectangles and out-of-range pages', async () => {
    const doc = await service.createBlank({ name: '批注.pdf' })
    await expect(service.annotate(doc.id, [{ page: 1, kind: 'underline', x: 0, y: 0, width: 10, height: 10 }])).rejects.toThrow('不支持的注释类型')
    await expect(service.annotate(doc.id, [{ page: 1, kind: 'highlight', x: 0, y: 0, width: 0, height: 10 }])).rejects.toThrow('注释区域不能为空')
    await expect(service.annotate(doc.id, [{ page: 9, kind: 'highlight', x: 0, y: 0, width: 10, height: 10 }])).rejects.toThrow('不存在')
    await expect(service.annotate(doc.id, [{ page: 1, kind: 'note', x: 0, y: 0, width: 10, height: 10 }])).rejects.toThrow('便签注释需要填写文字')
  })
})
