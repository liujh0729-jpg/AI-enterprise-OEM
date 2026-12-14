/**
 * 宿主全局状态（`/api/drama/state`）。
 *
 * 只读出本客户端需要的字段，其余不解释；状态接口不可用时由调用方决定
 * 是显式报错还是退回默认值（不静默猜配置）。
 */
import { getJson } from '../http.js'
import { toApiError } from './errors.js'
import { API_PATHS } from './paths.js'
import type { ProjectStatePayload } from './dto.js'

/**
 * 读取宿主状态。
 * @returns 项目、设置与模型默认的原始载荷。
 * @throws ApiError 状态接口不可用或宿主拒绝访问时。
 */
export async function fetchState(): Promise<ProjectStatePayload> {
  try {
    return await getJson<ProjectStatePayload>(API_PATHS.state)
  } catch (error) {
    throw toApiError(error)
  }
}
