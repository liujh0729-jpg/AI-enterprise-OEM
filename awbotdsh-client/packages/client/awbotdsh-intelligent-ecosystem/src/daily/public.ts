/** 日常工作域公共面：只做再导出，供其它域安全复用文档模型与 Markdown 转换。 */
export { markdownFromBlocks } from './word-service.ts'
export type { WordBlock, WordDoc } from './word-types.ts'
export { buildDocx, paragraphsFromMarkdown } from './docx.ts'
export type { DocxParagraph } from './docx.ts'
