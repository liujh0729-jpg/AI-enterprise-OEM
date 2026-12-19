/**
 * 全能格式转换的输入输出类型：界面线程与转换引擎共用。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/daily/convert/types
 */

/** 单个转换结果的产物。 */
export interface ConvertOutput {
  name: string
  mime: string
  base64: string
}

/** 一条转换结果：失败时 ok=false 并带可行动的错误文案。 */
export interface ConvertResult {
  ok: boolean
  from: string
  to: string
  engine: string
  outputs: ConvertOutput[]
  error?: string
}

/** 媒体（音视频）转换请求：交给本机 ffmpeg 执行器。 */
export interface MediaJob {
  kind: 'media'
  name: string
  from: string
  to: string
  base64: string
}

/** 文档 / 表格 / 图片等内置转换请求。 */
export interface FileJob {
  kind: 'file'
  name: string
  from: string
  to: string
  base64: string
}

export type ConvertJob = FileJob | MediaJob

/** 内置引擎能处理的转换对（小写、无点的扩展名）；未列出的一律走 ffmpeg。 */
export const BUILTIN_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['txt', 'md'], ['txt', 'html'], ['txt', 'docx'], ['txt', 'xlsx'], ['txt', 'json'], ['txt', 'csv'], ['txt', 'pdf'], ['txt', 'tsv'], ['txt', 'jsonl'],
  ['md', 'html'], ['md', 'txt'], ['md', 'docx'], ['md', 'json'], ['md', 'pdf'],
  ['html', 'txt'], ['html', 'md'], ['html', 'pdf'], ['html', 'docx'], ['html', 'xlsx'],
  ['json', 'txt'], ['json', 'md'], ['json', 'csv'], ['json', 'xlsx'], ['json', 'html'],
  ['csv', 'json'], ['csv', 'md'], ['csv', 'html'], ['csv', 'txt'], ['csv', 'xlsx'], ['csv', 'docx'], ['csv', 'pdf'],
  ['docx', 'txt'], ['docx', 'md'], ['docx', 'html'], ['docx', 'json'], ['docx', 'csv'], ['docx', 'pdf'],
  ['xlsx', 'csv'], ['xlsx', 'md'], ['xlsx', 'html'], ['xlsx', 'json'], ['xlsx', 'txt'], ['xlsx', 'docx'], ['xlsx', 'pdf'],
  ['pdf', 'txt'], ['pdf', 'md'], ['pdf', 'html'], ['pdf', 'docx'], ['pdf', 'xlsx'], ['pdf', 'csv'], ['pdf', 'json'], ['pdf', 'tsv'], ['pdf', 'jsonl'],
]

const PAIR_KEYS = new Set(BUILTIN_PAIRS.map(([from, to]) => `${from}:${to}`))

/** 该转换对是否由内置引擎处理。 */
export function isBuiltinPair (from: string, to: string): boolean {
  return PAIR_KEYS.has(`${from}:${to}`)
}

/** 规整扩展名：去点、转小写；没有扩展名时按 txt 处理。 */
export function normalizeExt (value: string): string {
  const bare = value.replace(/^\./, '').toLowerCase()
  return /^[a-z0-9]{1,10}$/.test(bare) ? bare : 'txt'
}

/** 由文件名取扩展名。 */
export function extOf (name: string): string {
  const match = /\.([A-Za-z0-9]{1,10})$/.exec(name.trim())
  return match ? normalizeExt(match[1] as string) : 'txt'
}

/** 去掉扩展名的主干名。 */
export function stemOf (name: string): string {
  return name.replace(/\.[A-Za-z0-9]{1,10}$/, '').trim() || 'file'
}
