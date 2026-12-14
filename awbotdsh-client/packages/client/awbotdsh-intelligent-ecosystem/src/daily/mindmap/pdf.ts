/**
 * 导图 PDF：复用 shared/pdf 的单页 JPEG 写入。
 */
import { pdfFromJpegs, type PdfOptions } from '../../shared/pdf.ts'
import { MindMapError } from './types.ts'

export type { PdfOptions } from '../../shared/pdf.ts'

export function pdfFromJpeg (
  jpeg: Uint8Array,
  imageWidth: number,
  imageHeight: number,
  options: PdfOptions = {},
): Uint8Array {
  return pdfFromJpegs([{ jpeg, width: imageWidth, height: imageHeight }], options, {
    error: (code, message) => new MindMapError(code, message, 'pdf'),
    producer: 'AWBotDSH Mind Map',
    defaultTitle: '(Mind Map)',
  })
}
