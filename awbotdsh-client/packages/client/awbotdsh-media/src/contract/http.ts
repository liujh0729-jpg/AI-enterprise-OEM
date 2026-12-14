/**
 * HTTP 契约常量与通用形状（对应 ARCHITECTURE.md §5.1）。
 *
 * 前缀固定为 /api/creation/v1；资源 + 命令，不设单一 action 开关。
 * 错误体沿用 `./errors.js` 的词表，本文件只做 HTTP 层别名与包络，不另立同义码。
 */
import { ERROR_CODES, type ErrorCode } from './errors.js'
import { formatModelRef, type ModelRef } from './model.js'

export const CREATION_API_PREFIX = '/api/creation/v1'

/** 旧接口仅存在于边界适配层，不得新增。 */
export const LEGACY_DRAMA_API_PREFIX = '/api/drama'

/** 写命令的幂等头；重复提交返回同一 Job。 */
export const IDEMPOTENCY_HEADER = 'Idempotency-Key'

function segment(value: string): string {
  return encodeURIComponent(value)
}

export const CREATION_ROUTES = {
  projects: `${CREATION_API_PREFIX}/projects`,
  project: (projectId: string) => `${CREATION_API_PREFIX}/projects/${segment(projectId)}`,
  projectSource: (projectId: string) => `${CREATION_API_PREFIX}/projects/${segment(projectId)}/source`,
  projectEpisodes: (projectId: string) => `${CREATION_API_PREFIX}/projects/${segment(projectId)}/episodes`,
  projectBeats: (projectId: string) => `${CREATION_API_PREFIX}/projects/${segment(projectId)}/beats`,
  projectCanvas: (projectId: string) => `${CREATION_API_PREFIX}/projects/${segment(projectId)}/canvas`,
  projectCanvasConfigs: (projectId: string) => `${CREATION_API_PREFIX}/projects/${segment(projectId)}/canvas/configs`,
  projectGenerationRuns: (projectId: string) => `${CREATION_API_PREFIX}/projects/${segment(projectId)}/generation-runs`,
  projectArtifacts: (projectId: string) => `${CREATION_API_PREFIX}/projects/${segment(projectId)}/artifacts`,
  projectArtifactBind: (projectId: string, artifactId: string) =>
    `${CREATION_API_PREFIX}/projects/${segment(projectId)}/artifacts/${segment(artifactId)}/bind`,
  projectAssets: (projectId: string) => `${CREATION_API_PREFIX}/projects/${segment(projectId)}/assets`,
  jobs: `${CREATION_API_PREFIX}/jobs`,
  job: (jobId: string) => `${CREATION_API_PREFIX}/jobs/${segment(jobId)}`,
  /** SSE。 */
  jobEvents: (jobId: string) => `${CREATION_API_PREFIX}/jobs/${segment(jobId)}/events`,
  jobCancel: (jobId: string) => `${CREATION_API_PREFIX}/jobs/${segment(jobId)}/cancel`,
  jobResume: (jobId: string) => `${CREATION_API_PREFIX}/jobs/${segment(jobId)}/resume`,
  models: `${CREATION_API_PREFIX}/models`,
  modelCapabilities: (ref: ModelRef) =>
    `${CREATION_API_PREFIX}/models/${segment(formatModelRef(ref))}/capabilities`,
  settings: `${CREATION_API_PREFIX}/settings`,
} as const

/** 生成命令只返回 jobId；其余返回稳定 ID 字段。 */
export interface JobSubmitted {
  jobId: string
}

export const DEFAULT_PAGE_LIMIT = 50
export const MAX_PAGE_LIMIT = 200

/** 游标分页：列表不返回无界数组。 */
export interface CursorQuery {
  cursor?: string
  limit?: number
}

export interface CursorPage<T> {
  items: T[]
  /** null 表示没有下一页。 */
  nextCursor: string | null
}

export function normalizePageLimit(value?: number): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_PAGE_LIMIT
  const limit = Math.trunc(value)
  if (limit < 1) return 1
  return Math.min(limit, MAX_PAGE_LIMIT)
}

/**
 * `/api/creation/v1` 错误的唯一词表：`src/contract/errors.ts#ErrorCode` 的 UPPER 码，
 * 外加只在 HTTP 边界出现的扩展码 `FORBIDDEN`（宿主所有者准入失败，403）。
 *
 * 不再维护小写同义词表；调用方按 `code` 分支、按 `retryable` 决定重试，
 * 不得解析 `message` 文案判断语义（含 404）。
 */
export const BOUNDARY_ERROR_CODES = ['FORBIDDEN'] as const

export type BoundaryErrorCode = (typeof BOUNDARY_ERROR_CODES)[number]

export type ApiErrorCode = ErrorCode | BoundaryErrorCode

const API_ERROR_CODES: ReadonlySet<string> = new Set<string>([...ERROR_CODES, ...BOUNDARY_ERROR_CODES])

/** 判断一个值是否是本契约词表内的错误码（区分大小写）。 */
export function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === 'string' && API_ERROR_CODES.has(value)
}

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode
    message: string
    requestId: string
    retryable: boolean
    details?: unknown
  }
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null) return false
  const body = value as Record<string, unknown>
  if (typeof body.error !== 'object' || body.error === null) return false
  const error = body.error as Record<string, unknown>
  return isApiErrorCode(error.code)
    && typeof error.message === 'string'
    && typeof error.requestId === 'string'
    && typeof error.retryable === 'boolean'
}

/** 幂等键由「项目 + 步骤 + 输入哈希」组成，由调用方计算。 */
export type IdempotencyKey = string
