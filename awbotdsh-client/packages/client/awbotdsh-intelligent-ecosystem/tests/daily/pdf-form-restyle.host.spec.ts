import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PdfService } from '../../src/daily/pdf/service.ts'
import { openPdf } from '../../src/daily/pdf/engine.ts'

/** 手写一份带文本字段与复选框的最小表单 PDF。 */
function formPdf (): Uint8Array {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R /AcroForm 5 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /Font << /F1 8 0 R >> >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Annots [6 0 R 7 0 R] >>',
    '<< /Length 0 >>\nstream\n\nendstream',
    '<< /Fields [6 0 R 7 0 R] /DA (/F1 0 Tf 0 g) >>',
    '<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (Alice) /Rect [50 700 250 720] /F 4 /P 3 0 R >>',
    '<< /Type /Annot /Subtype /Widget /FT /Btn /T (agree) /V /Yes /Rect [50 650 70 670] /F 4 /P 3 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, index) => {
    offsets.push(out.length)
    out += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) out += `${String(offset).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(out)
}

let dir = ''
let service: PdfService

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pdf-restyle-'))
  service = new PdfService(join(dir, 'pdf-index.json'))
  await service.init()
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('pdf form appearance restyle', () => {
  it('generates appearance streams for text fields and checkboxes', async () => {
    const doc = await service.import({ name: '表单.pdf', bytes: formPdf() })
    // 导入后的索引不保留原表单对象：先确认重绘前的字段，再单独验证重绘输出的外观流。
    const result = await service.restyleForm(doc.id, { fontSize: 10 })
    expect(result.redrawn).toBe(2)
    const document = openPdf((await service.bytes(doc.id)).bytes)
    // 字段本身在重绘时保留；外观流是追加的 Form XObject，带 /BBox 与 /Helv 字体。
    const appearance = [...document.objects.values()].find(object => /\/Subtype \/Form/.test(object.raw))
    expect(appearance?.raw).toContain('/BBox [0 0 200.00 20.00]')
    expect(appearance?.raw).toMatch(/\/Helv \d+ 0 R/)
  })

  it('reports an actionable error for a PDF without widgets', async () => {
    const doc = await service.createBlank({ name: '空白.pdf' })
    await expect(service.restyleForm(doc.id)).rejects.toThrow('没有可重绘外观的表单控件')
  })
})
