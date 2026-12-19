/**
 * ffmpeg filtergraph 的文本转义。
 *
 * 一个值进入 filtergraph 前要过两层：
 * 1. 选项层：值内的 `\`、`:`、`'` 需要反斜杠转义；
 * 2. 引号层：值被 `'…'` 包住时，单个 `'` 无法内嵌，必须写成 `'\''`（闭合、字面量、重开）。
 *
 * 路径里的反斜杠先统一成 `/`（Windows 路径以 `/` 分隔同样合法），盘符冒号则必须转义。
 */

/** 引号内仍会被选项解析器当作结构字符的字符（反斜杠已在第一步统一掉）。 */
const OPTION_SPECIALS = /([:[\]])/g

/**
 * 把一段文本转义成可安全放进 `'…'` 内的 filtergraph 选项值。
 * @param value - 原始文本（路径或字幕文字）。
 * @returns 未加外层引号的转义结果。
 */
export function escapeFilterQuoted(value: string): string {
  const normalized = value.split('\\').join('/')
  const optionEscaped = normalized.replace(OPTION_SPECIALS, '\\$1')
  // 引号必须在选项层转义之后处理：先闭合引号，再给一个字面量引号，最后重开。
  return optionEscaped.replace(/'/g, "'\\''")
}

/**
 * 路径作为 filter 选项值（`filename='…'`、`ass=…`、`subtitles=…`）。
 * @param path - 文件路径。
 * @returns 带引号的选项值。
 */
export function quoteFilterPath(path: string): string {
  return `'${escapeFilterQuoted(path)}'`
}
