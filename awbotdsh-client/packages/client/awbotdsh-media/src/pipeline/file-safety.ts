/**
 * 上传与文件安全：路径白名单解析、跨平台文件名清理、字幕文件完整性检查。
 *
 * 移植自 MoneyPrinterTurbo（MIT）app/utils/file_security.py、app/services/bgm.py
 * 的文件名校验与 app/utils/subtitle_writer.py 的字幕发布检查。
 */
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, basename } from 'node:path'

/**
 * 把用户传入的路径解析到允许目录内。
 * @param baseDir - 允许的根目录。
 * @param unsafePath - 用户传入的路径（文件名、相对或绝对路径，可能含 `..`）。
 * @param options - `requireFile` 默认要求目标存在且是文件。
 * @returns 真实路径（符号链接已解析）。
 * @throws 路径为空、超出目录或文件不存在时抛出。
 */
export function resolvePathWithinDirectory(baseDir: string, unsafePath: string, options: { requireFile?: boolean } = {}): string {
  if (!unsafePath) throw new Error('路径不能为空')
  const baseReal = realpathSync(baseDir)
  const candidate = isAbsolute(unsafePath) ? unsafePath : join(baseReal, unsafePath)
  const resolved = realpathSync(candidate)
  const rel = relative(baseReal, resolved)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error('路径不在允许的目录内')
  if ((options.requireFile ?? true) && !statSync(resolved).isFile()) throw new Error('文件不存在')
  return resolved
}

const WINDOWS_RESERVED = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  ...['COM', 'LPT'].flatMap(prefix => Array.from({ length: 9 }, (_, index) => `${prefix}${index + 1}`)),
  ...['COM', 'LPT'].flatMap(prefix => ['¹', '²', '³'].map(sup => `${prefix}${sup}`)),
])

/**
 * 清理上传文件名：去掉目录、非法字符、控制符与双向文本控制符。
 * @param name - 原始文件名。
 * @param maxLength - 最大长度（不含扩展名部分的截断保护）。
 * @returns 安全文件名；无法得到有效名字时抛出。
 */
export function sanitizeUploadName(name: string, maxLength = 120): string {
  let base = basename(name.replace(/\\/g, '/'))
  // 控制符（C0/C1）、行/段分隔符、双向控制符：都能在日志或界面里伪造换行或反转显示。
  base = Array.from(base).filter((char) => {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || (code >= 0x7F && code <= 0x9F)) return false
    if (code === 0x200E || code === 0x200F || code === 0x2028 || code === 0x2029) return false
    if (code >= 0x202A && code <= 0x202E) return false
    if (code >= 0x2066 && code <= 0x2069) return false
    return true
  }).join('')
  base = base.replace(/[<>:"|?*]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '')
  if (!base) throw new Error('文件名无效：清理后为空')
  const dot = base.lastIndexOf('.')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const ext = dot > 0 ? base.slice(dot) : ''
  const safeStem = WINDOWS_RESERVED.has(stem.toUpperCase()) ? `_${stem}` : stem
  return `${safeStem.slice(0, Math.max(1, maxLength - ext.length))}${ext.slice(0, 16)}`
}

const SRT_TIMESTAMP = /^\s*\d{2,}:[0-5]\d:[0-5]\d,\d{3}\s*-->\s*\d{2,}:[0-5]\d:[0-5]\d,\d{3}(?:\s+.*)?\s*$/u

/**
 * 字幕内容是否至少包含一条完整的时间 cue。
 * 只有序号和文字、没有时间行的 SRT 播放器无法显示，视为写失败而不是合法的空结果。
 */
export function hasSubtitleCue(content: string): boolean {
  return content.split(/\r?\n/).some(line => SRT_TIMESTAMP.test(line))
}

/**
 * 发布前校验：内容带完整 cue 才允许覆盖目标文件。
 * @returns 是否允许写入。
 */
export function canPublishSubtitle(content: string): boolean {
  return hasSubtitleCue(content)
}

/** 扩展名是否在允许集合内（不区分大小写）。 */
export function hasAllowedExtension(name: string, allowed: readonly string[]): boolean {
  const lower = name.toLowerCase()
  return allowed.some(ext => lower.endsWith(ext.toLowerCase()))
}

/** 常用媒体扩展名。 */
export const MEDIA_EXTENSIONS = ['.mp4', '.mov', '.mkv', '.webm', '.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg'] as const

/** 常用背景音乐扩展名。 */
export const BGM_EXTENSIONS = ['.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg'] as const

/**
 * 在目录下生成不冲突的临时路径（不写盘）。
 * @param directory - 目标目录。
 * @param name - 文件名。
 * @param prefix - 临时文件前缀。
 */
export function stagedPath(directory: string, name: string, prefix = '.upload-'): string {
  const safe = sanitizeUploadName(name)
  return resolve(directory, `${prefix}${process.pid}-${Date.now()}-${safe}`)
}
