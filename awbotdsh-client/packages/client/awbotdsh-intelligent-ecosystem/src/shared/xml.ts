/**
 * XML/HTML 文本转义：OOXML、SVG、原型与资源页面共用一份实现。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/shared/xml
 */
const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
}

export function escapeXml (value: string): string {
  return value.replace(/[<>&"']/g, char => ENTITIES[char] ?? char)
}

export function escapeHtml (value: string): string {
  return escapeXml(value)
}
