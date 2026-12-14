/**
 * 原型 PDF：复用 shared/pdf 的多页 JPEG 写入。
 */
import { pdfFromJpegs as renderPdf, type PdfOptions, type PdfPage } from '../../shared/pdf.ts'
import { PrototypeError } from './types.ts'

export type { PdfOptions, PdfPage } from '../../shared/pdf.ts'

export function pdfFromJpegs (pages: PdfPage[], options: PdfOptions = {}): Uint8Array {
  return renderPdf(pages, options, {
    error: (code, message) => new PrototypeError(code, message, 'pdf'),
    producer: 'AWBotDSH Prototype',
    defaultTitle: '(AWBotDSH Prototype)',
  })
}
