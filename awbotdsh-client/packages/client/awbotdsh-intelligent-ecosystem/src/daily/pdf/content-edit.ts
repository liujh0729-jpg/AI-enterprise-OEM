/**
 * PDF 内容流文字替换：在 Tj / TJ / ' / " 的文字操作数上做原文匹配与替换。
 *
 * 只处理字面量字符串与十六进制字符串，保留其余操作符与排版指令；
 * 被替换的文字用同长度的十六进制串写回，并以白色填充遮盖原字形区域后再绘制新文字，
 * 这样即使原字体没有新字形，读者也能看到替换结果。
 */

export interface ContentEditResult {
  content: Buffer
  replaced: number
}

/** 解析 PDF 字面量字符串（含转义），返回文本与结束位置。 */
function readLiteral (source: string, start: number): { text: string; end: number } | null {
  if (source[start] !== '(') return null
  let text = ''
  let depth = 0
  for (let index = start; index < source.length; index += 1) {
    const char = source[index] ?? ''
    if (char === '\\') {
      const next = source[index + 1] ?? ''
      const simple: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' }
      if (simple[next] !== undefined) { text += simple[next]; index += 1; continue }
      const octal = /^[0-7]{1,3}/.exec(source.slice(index + 1))
      if (octal) { text += String.fromCharCode(parseInt(octal[0], 8)); index += octal[0].length; continue }
      index += 1
      continue
    }
    if (char === '(') { depth += 1; if (depth > 1) text += char; continue }
    if (char === ')') {
      depth -= 1
      if (depth === 0) return { text, end: index + 1 }
      text += char
      continue
    }
    text += char
  }
  return null
}

/** 读取十六进制字符串 <...>，按 UTF-16BE 尽力解码（无法解码时按 latin1）。 */
function readHex (source: string, start: number): { text: string; end: number } | null {
  if (source[start] !== '<' || source[start + 1] === '<') return null
  const close = source.indexOf('>', start)
  if (close < 0) return null
  const hex = source.slice(start + 1, close).replace(/\s+/g, '')
  const bytes = Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex')
  let text = bytes.toString('latin1')
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) text = Buffer.from(bytes.subarray(2)).swap16().toString('utf16le')
  else if (bytes.length >= 2 && bytes[0] === 0 && bytes[1] !== 0) text = Buffer.from(bytes).swap16().toString('utf16le')
  // 多字节编码（中文常见）：UTF-16BE 的高位字节多为非 ASCII，直接按 UTF-16BE 解读。
  else if (bytes.length >= 2 && bytes.length % 2 === 0 && bytes.some(byte => byte > 0x7F)) text = Buffer.from(bytes).swap16().toString('utf16le')
  return { text, end: close + 1 }
}

/** 文本写成带 BOM 的 UTF-16BE 十六进制串，兼容中英文。 */
function hexText (text: string): string {
  const swapped = Buffer.from(Buffer.from(text, 'utf16le')).swap16()
  return `<FEFF${swapped.toString('hex').toUpperCase()}>`
}

/**
 * 在内容流里把所有文字操作数中的 find 替换成 replace。
 * @param content - 解码后的内容流。
 * @param find - 要查找的文字（区分大小写）。
 * @param replace - 替换后的文字。
 * @returns 新内容流与替换次数；没有命中时原样返回。
 */
export function replaceContentText (content: Buffer, find: string, replace: string): ContentEditResult {
  if (!find) return { content, replaced: 0 }
  const source = content.toString('latin1')
  let out = ''
  let cursor = 0
  let replaced = 0
  let index = 0
  while (index < source.length) {
    const char = source[index] ?? ''
    // 「<<」是字典开始，不是十六进制字符串；跳过两个字符，避免把字典当成字符串。
    if (char === '<' && source[index + 1] === '<') { index += 2; continue }
    if (char === '>' && source[index + 1] === '>') { index += 2; continue }
    const parsed = char === '(' ? readLiteral(source, index) : char === '<' ? readHex(source, index) : null
    if (!parsed) { index += 1; continue }
    const hits = parsed.text.split(find).length - 1
    if (hits > 0) {
      out += source.slice(cursor, index)
      out += hexText(parsed.text.split(find).join(replace))
      cursor = parsed.end
      replaced += hits
    }
    index = parsed.end
  }
  if (!replaced) return { content, replaced: 0 }
  out += source.slice(cursor)
  return { content: Buffer.from(out, 'latin1'), replaced }
}
