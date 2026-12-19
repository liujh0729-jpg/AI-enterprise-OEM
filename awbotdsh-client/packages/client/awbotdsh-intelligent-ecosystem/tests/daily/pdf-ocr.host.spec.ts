import { describe, expect, it } from 'vitest'
import { createTesseractEngine, ocrPagesToTextLines, ocrPdfPages, type OcrEngine } from '../../src/daily/pdf/ocr.ts'
import { linesOfPage, readTextSpans } from '../../src/daily/pdf/text.ts'
import { pdfFromTextLines } from '../../src/shared/pdf.ts'

const profile = { error: (code: string, message: string) => Object.assign(new Error(message), { code }), producer: 'test', defaultTitle: 'test' }

/** 测试用引擎：把图片字节当文本返回，避免依赖本机 Tesseract。 */
const fake: OcrEngine = {
  name: 'fake',
  languages: async () => ['chi_sim', 'eng'],
  recognize: async (image, options) => ({
    lines: [`识别 ${Buffer.from(image).toString('utf8')}`, `语言 ${options?.language ?? '默认'}`],
    confidence: 91,
  }),
}

describe('ocr engine contract', () => {
  it('turns recognized pages into a searchable text layer', async () => {
    const recognized = await fake.recognize(new Uint8Array(Buffer.from('scanned page')), { language: 'eng' })
    expect(recognized.confidence).toBe(91)
    expect(recognized.lines[1]).toBe('语言 eng')
    const lines = ocrPagesToTextLines([{ lines: ['Invoice 2026', 'Total 120'] }])
    const pdf = pdfFromTextLines(lines, {}, profile)
    const spans = await readTextSpans(pdf)
    expect(linesOfPage(spans[0]!)).toEqual(['Invoice 2026', 'Total 120'])
  })

  it('reports installed tesseract languages without throwing when unavailable', async () => {
    const engine = createTesseractEngine('definitely-not-installed-ocr')
    expect(await engine.languages()).toEqual([])
    await expect(engine.recognize(new Uint8Array([1, 2, 3]))).rejects.toThrow(/没有找到 OCR 引擎/)
  })

  it('rejects empty images', async () => {
    await expect(createTesseractEngine().recognize(new Uint8Array())).rejects.toThrow('OCR 输入图片为空')
  })
})

describe('ocr pdf pages', () => {
  const render = async (page: number): Promise<Uint8Array> => new Uint8Array(Buffer.from(`page-${page}`))

  it('recognizes selected pages and summarizes lines and confidence', async () => {
    const result = await ocrPdfPages(fake, [3, 1, 3], 5, render, { language: 'eng' })
    expect(result).toMatchObject({ engine: 'fake', language: 'eng', lines: 4 })
    expect(result.pages.map(item => item.page)).toEqual([1, 3])
    expect(result.confidence).toBe(91)
    expect(result.pages[0]?.lines[0]).toBe('识别 page-1')
  })

  it('recognizes every page when none is selected', async () => {
    const result = await ocrPdfPages(fake, [], 2, render)
    expect(result.pages.map(item => item.page)).toEqual([1, 2])
  })

  it('rejects invalid ranges, empty renders and failing engines', async () => {
    await expect(ocrPdfPages(fake, [9], 2, render)).rejects.toThrow('页码无效')
    await expect(ocrPdfPages(fake, [1], 2, async () => new Uint8Array())).rejects.toThrow('没有渲染出图像')
    const broken: OcrEngine = { ...fake, recognize: async () => { throw new Error('语言包缺失') } }
    await expect(ocrPdfPages(broken, [1], 1, render)).rejects.toThrow('语言包缺失')
  })
})
