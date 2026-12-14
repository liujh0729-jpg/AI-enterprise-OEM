import { defineTool } from '@deepseek-ai/dsh-tools'
import { recordOf, strOf } from '../core/json.js'
import type { AipddModel } from './gateway.js'
import { imageResults, saveGeneratedBase64, taskIdOf, taskStatusOf } from './result.js'

export const tool = defineTool
export { abortReason, strOf } from '../core/json.js'

export const output = {
  schema: { type: 'string' } as const,
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

export function json(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

/** Alias of the kernel `recordOf`: the tool layer reads untyped args through it. */
export const object = recordOf

/** Read a JSON array; every non-array becomes empty. */
export function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function numberOr(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function waitOf(value: unknown, fallback: number): number {
  return Math.max(0, Math.round(value === undefined ? fallback : numberOr(value, fallback)))
}

/** 上游应答里已带下一步操作的失败（授权、额度）：调用方按原文展示，不要再叠一句泛化建议。 */
export class AipddGuidanceError extends Error {}

/**
 * 授权类失败（401/403）的可读原因：网关只回 `Authentication required`，这里换成用户能照做的步骤。
 * @param label - 通道名：`AIPDD` 或算力源标签。
 * @param path - 失败的请求路径。
 * @param status - HTTP 状态码，401 或 403。
 * @param detail - 上游原文摘要，可为空串。
 * @returns 指明设置入口与动作的错误文本。
 */
export function authFailureMessage(label: string, path: string, status: number, detail: string): string {
  const reason = status === 403
    ? 'Key 有效但没有这项能力的权限，或对应额度未开通'
    : 'Key 已失效、填写不完整，或与站点不匹配'
  const where = label === 'AIPDD'
    ? '「应用设置 → API 与平台连接」或「基础设置 → API 聚合设置」重新填写并测试 AIPDD API Key'
    : `「应用设置 → API 与平台连接」检查 ${label} 的 Key 与接口地址`
  const envNote = label === 'AIPDD' ? '（Key 若来自环境变量 AIPDD_API_KEY，请一并核对该值）' : ''
  return `${label} ${path} 未通过授权（HTTP ${status}）：${reason}。请到${where}${envNote}后重试`
    + (detail ? `。上游说明：${detail}` : '')
}

export async function responseError(response: Response, path: string): Promise<Error> {
  const text = await response.text().catch(() => '')
  let detail = text.trim().slice(0, 400)
  try {
    const parsed = object(JSON.parse(text))
    detail = (strOf(object(parsed.error).message) || strOf(parsed.message) || strOf(parsed.error) || detail).slice(0, 400)
  } catch {
    /* non-JSON upstream error body keeps its text */
  }
  if (response.status === 401 || response.status === 403) {
    return new AipddGuidanceError(authFailureMessage('AIPDD', path, response.status, detail))
  }
  return new Error(`AIPDD ${path} 失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`)
}

export function audioExtension(format: string): string {
  const normalized = format.trim().toLowerCase()
  return ['mp3', 'wav', 'opus', 'aac', 'flac', 'pcm'].includes(normalized) ? normalized : 'mp3'
}

export function contentTypeExtension(contentType: string): string {
  if (contentType.includes('wav')) return 'wav'
  if (contentType.includes('ogg')) return 'ogg'
  if (contentType.includes('opus')) return 'opus'
  if (contentType.includes('aac')) return 'aac'
  if (contentType.includes('flac')) return 'flac'
  return 'mp3'
}

/** Copy a Buffer/Uint8Array view into an ArrayBuffer suitable for Blob parts. */
export function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

export function groupedModels(models: readonly AipddModel[]): Record<string, string[]> {
  const groups: Record<string, string[]> = {}
  for (const model of models) {
    groups[model.kind] = [...(groups[model.kind] ?? []), model.id]
  }
  return groups
}

export interface GeneratedImage {
  readonly url?: string
  readonly path?: string
}

export async function materializeImages(body: unknown): Promise<GeneratedImage[]> {
  const images: GeneratedImage[] = []
  for (const image of imageResults(body)) {
    if (image.url !== undefined) images.push({ url: image.url })
    else if (image.b64 !== undefined) images.push({ path: await saveGeneratedBase64(image.b64, 'png') })
  }
  return images
}

export function taskHint(value: unknown): { taskId?: string; status?: string } {
  const taskId = taskIdOf(value)
  const status = taskStatusOf(value)
  return { ...(taskId === undefined ? {} : { taskId }), ...(status ? { status } : {}) }
}
