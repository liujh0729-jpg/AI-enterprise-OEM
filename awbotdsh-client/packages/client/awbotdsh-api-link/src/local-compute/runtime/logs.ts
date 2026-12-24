/**
 * 本地日志：把本插件相关的日志记录写进数据目录里的轮转文件，供面板查看。
 *
 * - 只记录本插件命名空间的日志，不截取其他插件的输出。
 * - 单文件有上限，超限后轮转一份 `.1`，避免无限增长。
 * - 读取只返回尾部若干行，防止一次把大文件读进界面。
 */
import { appendFile, mkdir, readFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { dataRoot } from './diagnose.js'

/** 本插件的日志命名空间前缀（保留旧 id 以兼容历史日志，同时接受合并后的包名）。 */
export const LOG_NAMESPACE_PREFIX = 'awbotdsh-local-compute'
export const LOG_NAMESPACE_PREFIXES: readonly string[] = ['awbotdsh-local-compute', 'awbotdsh-api-link']

/** 单文件上限 2 MB，超过后轮转。 */
const MAX_BYTES = 2 * 1024 * 1024

/** 日志目录与文件路径。 */
export function logFile(): string {
  return join(dataRoot(), 'logs', 'local-compute.log')
}

/**
 * 格式化并追加一行日志；超过上限时先轮转。
 * @param line - 已格式化的日志文本。
 */
export async function appendLog(line: string): Promise<void> {
  const file = logFile()
  await mkdir(join(dataRoot(), 'logs'), { recursive: true })
  let size = 0
  try {
    size = (await stat(file)).size
  } catch (error) {
    // 首次写入：文件还不存在（ENOENT），大小按 0 处理。
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (size > MAX_BYTES) await rename(file, `${file}.1`)
  await appendFile(file, `${line}\n`, 'utf8')
}

/**
 * 读取日志尾部。
 * @param maxLines - 最多返回的行数（默认 200）。
 * @returns 最近的行；文件不存在时为空数组。
 */
export async function readLogTail(maxLines = 200): Promise<string[]> {
  try {
    const text = await readFile(logFile(), 'utf8')
    const lines = text.split('\n').filter(Boolean)
    return lines.slice(-Math.max(1, Math.min(maxLines, 2_000)))
  } catch {
    return []
  }
}
