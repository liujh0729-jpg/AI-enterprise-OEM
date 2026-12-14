import { describe, expect, it } from 'vitest'
import { buildPdfFromJpeg } from '../src/client/editor/pdf-export.ts'

describe('buildPdfFromJpeg', () => {
  it('builds a single-page PDF embedding the JPEG', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
    const pdf = buildPdfFromJpeg(jpeg, 640, 480)
    const text = new TextDecoder('latin1').decode(pdf)
    expect(text.startsWith('%PDF-1.4')).toBe(true)
    expect(text).toContain('/MediaBox [0 0 640 480]')
    expect(text).toContain('/Filter /DCTDecode')
    expect(text).toContain('/Length 4')
    expect(text).toContain('xref')
    expect(text).toContain('startxref')
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true)
    expect(pdf.length).toBeGreaterThan(500)
  })

  it('clamps non-positive dimensions', () => {
    const pdf = buildPdfFromJpeg(new Uint8Array(), 0, -4)
    const text = new TextDecoder('latin1').decode(pdf)
    expect(text).toContain('/MediaBox [0 0 1 1]')
    expect(text).toContain('/Length 0')
  })
})
