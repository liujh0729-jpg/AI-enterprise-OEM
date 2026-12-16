/**
 * 原始运行日志落盘：把 Ollama / ComfyUI 的完整原始响应写进数据目录，
 * 供闭源证据签名 sidecar 自行读取、提取原生指标并计算摘要。
 *
 * - 每次任务一个子目录：`$DSH_HOME/awbotdsh-local-compute/logs/raw/<assignmentId>/`，
 *   assignmentId 先做安全文件名清洗（只留字母数字、`.`、`_`、`-`），防止路径穿越。
 * - 每个服务一个 JSONL 文件（`ollama.jsonl` / `comfyui.jsonl`），每行
 *   `{ at, request, response }`，只记录原始 JSON，不做解释。
 * - 单文件有大小上限，超限后轮转一份 `.1`，避免无限增长。
 */
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { dataRoot } from '../runtime/diagnose.js'

/** 可记录原始日志的本地服务。 */
export type RawLogService = 'ollama' | 'comfyui'

/** 单文件上限：8 MB，超过后轮转。 */
export const RAW_LOG_MAX_BYTES = 8 * 1024 * 1024

/** 单行上限：超长的响应截断前先拒绝，避免一行吃掉整个上限。 */
const MAX_LINE_BYTES = 1024 * 1024

/** 任务号上限：目录名不能任意长。 */
const MAX_ID_LENGTH = 128

/**
 * 把 assignmentId 清洗成安全文件名。
 * @param raw - 平台下发的任务分配号（不可信）。
 * @returns 只含 `[A-Za-z0-9._-]` 的名字；为空、全是 `.` 或超长时回退为固定占位名。
 */
export function safeAssignmentDir(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, MAX_ID_LENGTH)
  if (!cleaned || /^\.+$/.test(cleaned)) return 'unknown-assignment'
  return cleaned
}

/**
 * 一次任务的原始日志目录（已清洗任务号）。
 * @param assignmentId - 任务分配号。
 * @returns 绝对目录路径。
 */
export function rawLogDir(assignmentId: string): string {
  return join(dataRoot(), 'logs', 'raw', safeAssignmentDir(assignmentId))
}

/**
 * 一个服务的原始日志文件路径。
 * @param assignmentId - 任务分配号。
 * @param service - 本地服务名。
 * @returns 绝对文件路径。
 */
export function rawLogFile(assignmentId: string, service: RawLogService): string {
  return join(rawLogDir(assignmentId), `${service}.jsonl`)
}

/**
 * 追加一行原始日志（超限先轮转）。
 * @param assignmentId - 任务分配号。
 * @param service - 本地服务名。
 * @param entry - 原始请求与响应（任意 JSON，按原样序列化）。
 * @returns 实际写入的文件路径；单行超长时抛错（调用方应截断后重试）。
 */
export async function appendRawLog(
  assignmentId: string,
  service: RawLogService,
  entry: { request: unknown; response: unknown },
): Promise<string> {
  const dir = rawLogDir(assignmentId)
  const file = rawLogFile(assignmentId, service)
  const line = `${JSON.stringify({ at: new Date().toISOString(), request: entry.request ?? null, response: entry.response ?? null })}\n`
  const bytes = Buffer.byteLength(line, 'utf8')
  if (bytes > MAX_LINE_BYTES) throw new Error(`原始日志单行超长（${bytes} 字节），请截断响应后再记录`)
  await mkdir(dir, { recursive: true })
  let size = 0
  try {
    size = (await stat(file)).size
  } catch (error) {
    // 首次写入：文件还不存在（ENOENT），大小按 0 处理。
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (size + bytes > RAW_LOG_MAX_BYTES) await rename(file, `${file}.1`)
  await appendFile(file, line, 'utf8')
  return file
}
