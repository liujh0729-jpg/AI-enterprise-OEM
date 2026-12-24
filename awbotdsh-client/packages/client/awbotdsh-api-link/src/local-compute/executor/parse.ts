/**
 * 平台任务解析：把平台返回的 JSON 收敛成带类型的 `ComputeTask`。
 *
 * 平台返回属于外部边界，不可信任：字段逐个校验，未知类别直接丢弃。
 */
import type { ComputeTask, TaskKind } from './types.js'

/** 本插件认识的类别；与执行器集合保持一致。 */
export const KNOWN_KINDS: readonly TaskKind[] = ['llm', 'comfyui-image', 'comfyui-video', 'funasr', 'lightx2v-video', 'lightx2v-image', 'aipddcut']

function kindOf(raw: unknown): TaskKind | null {
  return KNOWN_KINDS.find((kind) => kind === raw) ?? null
}

/**
 * 把响应正文解析成 JSON，不抛错。
 * @param text - 原始正文。
 * @returns 解析结果；不是合法 JSON 时原样返回字符串（落盘要保留完整原文）。
 */
export function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/**
 * 解析一条平台任务。
 * @param raw - 平台返回的任意 JSON。
 * @returns 合法任务；缺 id、未知类别或 payload 不是对象时为 null。
 */
export function parseTask(raw: unknown): ComputeTask | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  const id = typeof row.id === 'string' ? row.id.trim() : ''
  const kind = kindOf(row.kind)
  const payload = row.payload
  if (!id || !kind) return null
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  return { id, kind, payload: payload as Record<string, unknown> }
}
