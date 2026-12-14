/**
 * 项目列表（Project 上下文，只读）。
 *
 * 编辑器保存资产、工具页选择项目都只读项目 id 与标题；其它字段不解释。
 */
import { toApiError } from './errors.js'
import { fetchState } from './state.js'
import { isRecord } from '../http.js'
import type { ProjectOption } from './dto.js'

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 从状态载荷里读项目行，丢弃畸形条目并按 id 去重。
 * @param state - `/api/drama/state` 的响应体。
 * @returns 可选择的项目，保持宿主顺序。
 */
export function parseProjectOptions(state: unknown): ProjectOption[] {
  if (!isRecord(state)) return []
  const rows = Array.isArray(state.projects) ? state.projects : []
  const seen = new Set<string>()
  const options: ProjectOption[] = []
  for (const row of rows) {
    if (!isRecord(row)) continue
    const id = text(row.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    options.push({ id, title: text(row.title) || id })
  }
  return options
}

/**
 * 读取可保存的目标项目。
 * @throws ApiError 状态接口不可用时。
 */
export async function fetchProjectOptions(): Promise<ProjectOption[]> {
  try {
    return parseProjectOptions(await fetchState())
  } catch (error) {
    throw toApiError(error)
  }
}
