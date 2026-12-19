/**
 * `/api/creation/v1` 资源与命令适配（对应 docs/ARCHITECTURE.md §5.1）。
 *
 * 这一层只做三件事：把 URL 路径段映射成既有 app/service 调用、把服务结果裁成不泄漏
 * 本机绝对路径的 DTO、把失败统一成契约错误包络 `{ error: { code, message, requestId, retryable } }`。
 * 业务逻辑留在 `src/app/*`；旧 `/api/drama` 的 action 分发与响应形状完全不受影响。
 *
 * 只读资源：`GET /projects`、`/projects/{id}`、`/projects/{id}/canvas`、
 * `/projects/{id}/artifacts`、`/projects/{id}/assets`、`/models`、`/jobs/{id}`，以及任务事件流
 * `/jobs/{id}/events`（SSE，见 `job-events.ts`）。
 * 写命令：`POST /projects`、`PATCH|DELETE /projects/{id}`、`PUT /projects/{id}/canvas`、
 * `PUT /projects/{id}/canvas/configs`、`POST /projects/{id}/generation-runs`、
 * `POST /projects/{id}/artifacts/{artifactId}/bind`、`POST /jobs/{id}/cancel|resume`。
 * 写命令支持 `Idempotency-Key`（见 `src/idempotency.ts`）。
 *
 * 失败语义只认结构化信号：契约错误码、主机 errno（ENOENT/ENOTDIR）与显式 404 分支；
 * 不解析 `message` 文案（docs/CONTRACT.md §1）。
 */
import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { JobView } from '@deepseek-ai/dsh-jobs'
import { contractError, errorBody, isContractError, throwContract, type ContractError, type ErrorCode } from '../contract/errors.js'
import {
  CREATION_API_PREFIX,
  IDEMPOTENCY_HEADER,
  normalizePageLimit,
  type ApiErrorCode,
  type CursorPage,
} from '../contract/http.js'
import type { ModelRef } from '../contract/model.js'
import { IdempotencyStore, type IdempotentResponse } from '../app/idempotency.js'
import { jobSummary } from '../jobs-adapters.js'
import { JobEventLog } from '../jobs/event-log.js'
import type { ApiContext } from './http.js'
import { createJobEventHub, scrub } from './job-events.js'

/** 资源段只收与 `sanitizeProjectId` 拒绝集合一致的安全字符；路径片段、控制字符一律当非法 id。 */
const ID_SEGMENT = /^[^<>:"/\\|?*\u0000-\u001f]{1,80}$/

/** 项目文本素材分组（`assetsOf` 的 `text` 二级键，`source` 单列）。 */
const STORY_KINDS: readonly string[] = ['stories', 'subtitles']

/** 项目媒体分组（`assetsOf` 的 `media` 二级键）。 */
const MEDIA_KINDS: readonly string[] = ['portraits', 'scenes', 'frames', 'videos', 'audios', 'finals', 'enhanced', 'compose']

/**
 * 服务层缺失信号的结构化判据：主机 errno、契约 `NOT_FOUND`，以及任务注册表的
 * `JobError.code = 'JOB_NOT_FOUND'`；中文文案不作为判据。
 */
const MISSING_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'NOT_FOUND', 'JOB_NOT_FOUND'])

/** 文本里的 errno 记号（`ENOENT`/`ENOTDIR` 是 POSIX 机器码，不是业务文案）。 */
const MISSING_ERRNO = /\bE(?:NOENT|NOTDIR)\b/u

/** Beat 槽位白名单：与 `BeatBindings` 的三个槽位一致；`slot` 必填且不猜默认值。 */
const BEAT_SLOTS: readonly string[] = ['firstFrame', 'video', 'audio']

/** 槽位白名单的可展示文案；用顿号，避免被路径脱敏规则当成绝对路径。 */
const BEAT_SLOT_HINT = BEAT_SLOTS.join('、')

/** 授权拒绝码；`ApiErrorCode` 在契约 `ErrorCode` 之外显式声明的边界扩展码。 */
const FORBIDDEN: ApiErrorCode = 'FORBIDDEN'

/** 统一成功体：所有 2xx 都是 `{ data }`，客户端只写一种解码。 */
interface CreationSuccess<T> {
  readonly data: T
}

/** 一个可读素材条目；`url` 走既有 `/drama-media` 路由，不暴露项目目录。 */
interface AssetResource {
  readonly kind: string
  readonly relative: string
  readonly url: string
}

/** 一条宿主模型记录，`ref` 用契约的 `ModelRef` 形状。 */
interface ModelResource {
  readonly ref: ModelRef
  readonly id: string
  readonly name: string
  readonly channel: string
  readonly capabilities: readonly string[]
  /** 宿主声明的输入模态；未声明时缺省。 */
  readonly inputModalities?: readonly string[]
  /** 上下文容量与输出上限；宿主未声明时缺省。 */
  readonly contextWindow?: number
  readonly maxTokens?: number
}

/**
 * 一个产物分组（`ArtifactGroup`）：槽位、成员与主选。
 * 主选缺省时整字段省略，调用方按“组当前主选”处理。
 */
interface ArtifactGroupResource {
  readonly groupId: string
  readonly slot: string
  readonly artifactIds: readonly string[]
  readonly primaryArtifactId?: string
}

/**
 * 一个产物（`Artifact`）：媒体元数据 + 项目相对路径与同源 URL。
 * 本机存储键、provenance 内部参数与成本不进入只读 DTO。
 */
interface ArtifactResource {
  readonly artifactId: string
  readonly kind: string
  readonly groupId?: string
  readonly slot?: string
  readonly primary: boolean
  readonly version: number
  readonly mime: string
  readonly bytes: number
  readonly relative: string
  readonly url: string
  readonly width?: number
  readonly height?: number
  readonly durationMs?: number
  readonly createdAt?: string
}

/** 产物视图：分组、按槽位的成员、未分组行与绑定摘要。 */
interface ArtifactViewResource {
  readonly projectId: string
  readonly groups: readonly ArtifactGroupResource[]
  readonly bySlot: Readonly<Record<string, readonly ArtifactResource[]>>
  readonly ungrouped: readonly ArtifactResource[]
  readonly bindings: readonly Readonly<Record<string, unknown>>[]
  readonly items: readonly ArtifactResource[]
  readonly nextCursor: string | null
}

interface Page {
  readonly offset: number
  readonly limit: number
}

type Send = (data: unknown) => void
type ErrorDetails = Readonly<Record<string, unknown>>
type Fail = (status: number, code: ApiErrorCode, message: string, details?: ErrorDetails) => void

/** 取请求标识：优先回显调用方的 `x-request-id`，否则现生成一个。 */
function requestIdOf(req: IncomingMessage): string {
  const raw = req.headers['x-request-id']
  const value = typeof raw === 'string' ? raw.trim() : ''
  return value ? value.slice(0, 128) : randomUUID()
}

/**
 * 缺失判定只看结构化信号：错误对象上的 `code`/`errno`（ENOENT/ENOTDIR/NOT_FOUND/JOB_NOT_FOUND），
 * 或错误文本里出现的 POSIX errno 记号。业务文案（例如「不存在」）不参与判定。
 */
function isMissing(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    const row = error as Record<string, unknown>
    for (const key of ['code', 'errno']) {
      const value = row[key]
      if (typeof value === 'string' && MISSING_CODES.has(value)) return true
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return MISSING_ERRNO.test(message)
}

/** 分集 / beat 序号：契约要求显式正整数，缺字段不隐式补默认值。 */
function requireIndex(value: unknown, label: string, requestId: string): number {
  const parsed = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() ? Number(value) : Number.NaN)
  if (!Number.isInteger(parsed) || parsed < 1) {
    throwContract({ code: 'INVALID_REQUEST', message: `${label} 必须是正整数`, requestId })
  }
  return parsed
}

/** 游标是列表偏移的非负整数；`limit` 复用契约的默认值与上限。 */
function pageOf(url: URL, requestId: string): Page {
  const rawLimit = url.searchParams.get('limit')
  const limit = normalizePageLimit(rawLimit === null ? undefined : Number(rawLimit))
  const rawCursor = url.searchParams.get('cursor')
  if (rawCursor === null) return { offset: 0, limit }
  const offset = Number(rawCursor)
  if (!Number.isInteger(offset) || offset < 0) {
    throwContract({ code: 'INVALID_REQUEST', message: 'cursor 必须是非负整数偏移', requestId })
  }
  return { offset, limit }
}

/** 列表一律有界：切一页，`nextCursor` 为下一页偏移，`null` 表示结束。 */
function paginate<T>(items: readonly T[], page: Page): CursorPage<T> {
  const slice = items.slice(page.offset, page.offset + page.limit)
  const next = page.offset + slice.length
  return { items: slice, nextCursor: next < items.length ? String(next) : null }
}

/** 校验路径段里的资源 id；形状不合法抛 INVALID_ID（400）。 */
function requireId(raw: string, requestId: string): string {
  if (!ID_SEGMENT.test(raw)) {
    throwContract({ code: 'INVALID_ID', message: '资源 id 不合法', requestId })
  }
  return raw
}

/** 项目内文件 → 既有媒体路由的相对地址；逐段编码，不拼本机路径。 */
function mediaUrl(projectId: string, relative: string): string {
  const encoded = relative.split('/').map(segment => encodeURIComponent(segment)).join('/')
  return `/drama-media/${encodeURIComponent(projectId)}/${encoded}`
}

function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 服务的分组字段是自由结构：非数组一律当空，数组里只留对象行。 */
function rowsOf(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter(isRow) : []
}

/**
 * `assetsOf` 的完整响应含项目根目录与每个条目的绝对路径，只供本机面板使用；
 * v1 只保留 `kind`/`relative`/`url`，路径字段整体丢弃。
 */
function flattenAssets(projectId: string, assets: Record<string, unknown>): AssetResource[] {
  const text = isRow(assets.text) ? assets.text : {}
  const media = isRow(assets.media) ? assets.media : {}
  const items: AssetResource[] = []
  const push = (kind: string, value: unknown): void => {
    for (const row of rowsOf(value)) {
      const relative = typeof row.relative === 'string' ? row.relative : ''
      if (relative) items.push({ kind, relative, url: mediaUrl(projectId, relative) })
    }
  }
  // 单文件分组（源文、每集的剧本与 Markdown）在服务响应里是对象，按单行数组处理。
  push('source', [text.source])
  for (const kind of STORY_KINDS) push(kind, text[kind])
  for (const row of rowsOf(text.scripts)) {
    push('script', [row.script])
    push('markdown', [row.markdown])
  }
  for (const kind of MEDIA_KINDS) push(kind, media[kind])
  return items
}

/** 契约错误码 → HTTP 状态；状态冲突用 409，其余按请求侧问题处理。 */
function statusFor(code: ErrorCode): number {
  if (code === 'NOT_FOUND') return 404
  if (code === 'CONFLICT' || code === 'IDEMPOTENCY_CONFLICT') return 409
  return 400
}

/**
 * 失败分类：契约错误用它自己的码；结构化「缺失」信号映射 404；其余按请求侧问题给 400
 * （与旧 `/api/drama` 一律 400 的行为一致，不引入 500 语义变化）。
 * 响应错误文本一律经 `scrub` 脱敏，不得出现本机绝对路径。
 */
function classify(error: unknown): { status: number; code: ApiErrorCode; message: string; details?: ErrorDetails } {
  if (isContractError(error)) {
    return {
      status: statusFor(error.code),
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    }
  }
  const message = error instanceof Error ? error.message : String(error)
  return isMissing(error)
    ? { status: 404, code: 'NOT_FOUND', message }
    : { status: 400, code: 'INVALID_REQUEST', message }
}

/** `GET /projects`：游标分页的项目摘要列表。 */
async function readProjects(api: ApiContext, url: URL, requestId: string, read: Send): Promise<void> {
  // 先校验分页参数：非法游标不应先触发一次项目扫描。
  const page = pageOf(url, requestId)
  read(paginate(await api.service.projects(), page))
}

/** `GET /projects/{id}`：摘要 + 画布坐标 + 节点配置 + 该项目任务；不返回原始文档与宿主探测结果。 */
async function readProject(api: ApiContext, projectId: string, read: Send): Promise<void> {
  const detail = await api.service.projectDetail(projectId)
  read({ project: detail.project, canvas: detail.canvas, configs: detail.configs, jobs: detail.jobs })
}

/** `GET /projects/{id}/canvas`：既有画布读取结果（`{ projectId, positions }`）原样返回。 */
async function readCanvas(api: ApiContext, projectId: string, read: Send): Promise<void> {
  read(await api.service.canvasOf(projectId))
}

/** `GET /projects/{id}/assets`：去掉本机路径后的有界素材清单。 */
async function readAssets(api: ApiContext, projectId: string, url: URL, requestId: string, read: Send): Promise<void> {
  const page = pageOf(url, requestId)
  read({ projectId, ...paginate(flattenAssets(projectId, await api.service.assetsOf(projectId)), page) })
}

/** 分组行只保留契约字段；未知或畸形字段按可空处理。 */
function artifactGroupOf(value: unknown): ArtifactGroupResource | null {
  if (!isRow(value)) return null
  const groupId = typeof value.groupId === 'string' ? value.groupId : ''
  if (!groupId) return null
  return {
    groupId,
    slot: typeof value.slot === 'string' ? value.slot : '',
    artifactIds: Array.isArray(value.artifactIds) ? value.artifactIds.filter((id): id is string => typeof id === 'string') : [],
    ...(typeof value.primaryArtifactId === 'string' && value.primaryArtifactId ? { primaryArtifactId: value.primaryArtifactId } : {}),
  }
}

/** 产物行：缺相对路径的行不可展示，直接丢弃；可选字段缺省即省略。 */
function artifactOf(projectId: string, value: unknown): ArtifactResource | null {
  if (!isRow(value)) return null
  const artifactId = typeof value.artifactId === 'string' ? value.artifactId : ''
  const relative = typeof value.relative === 'string' ? value.relative : ''
  if (!artifactId || !relative) return null
  return {
    artifactId,
    kind: typeof value.kind === 'string' ? value.kind : '',
    ...(typeof value.groupId === 'string' && value.groupId ? { groupId: value.groupId } : {}),
    ...(typeof value.slot === 'string' && value.slot ? { slot: value.slot } : {}),
    primary: value.primary === true,
    version: Math.max(1, Math.trunc(Number(value.version)) || 1),
    mime: typeof value.mime === 'string' ? value.mime : '',
    bytes: Number(value.bytes) || 0,
    relative,
    url: typeof value.url === 'string' && value.url ? value.url : mediaUrl(projectId, relative),
    ...(Number(value.width) > 0 ? { width: Number(value.width) } : {}),
    ...(Number(value.height) > 0 ? { height: Number(value.height) } : {}),
    ...(Number(value.durationMs) > 0 ? { durationMs: Number(value.durationMs) } : {}),
    ...(typeof value.createdAt === 'string' && value.createdAt ? { createdAt: value.createdAt } : {}),
  }
}

/**
 * `GET /projects/{id}/artifacts`：Artifact/Group 只读视图。
 *
 * 行内只有项目相对路径与同源媒体地址；分页覆盖 `items`（已按创建时间倒序的扁平行），
 * 分组与槽位索引随每页返回，便于 UI 直接从 Group 主选展示。
 */
async function readArtifacts(api: ApiContext, projectId: string, url: URL, requestId: string, read: Send): Promise<void> {
  const page = pageOf(url, requestId)
  // 专用读入口只在服务层提供时使用；旧装配退回既有素材视图里的 `artifacts` 分组，
  // 前端始终只读 v1，不再自己解析 `/api/drama/assets` 的 media 分组。
  const source: unknown = typeof api.service.artifactsOf === 'function'
    ? await api.service.artifactsOf(projectId)
    : (await api.service.assetsOf(projectId)).artifacts
  const view = isRow(source) ? source : {}
  const groups = (Array.isArray(view.groups) ? view.groups : [])
    .map(artifactGroupOf)
    .filter((row): row is ArtifactGroupResource => row !== null)
  const bySlotRaw = isRow(view.bySlot) ? view.bySlot : {}
  const bySlot: Record<string, ArtifactResource[]> = {}
  for (const [slot, rows] of Object.entries(bySlotRaw)) {
    bySlot[slot] = (Array.isArray(rows) ? rows : [])
      .map(row => artifactOf(projectId, row))
      .filter((row): row is ArtifactResource => row !== null)
  }
  const ungrouped = (Array.isArray(view.ungrouped) ? view.ungrouped : [])
    .map(row => artifactOf(projectId, row))
    .filter((row): row is ArtifactResource => row !== null)
  const seen = new Set<string>()
  const items: ArtifactResource[] = []
  for (const row of [...Object.values(bySlot).flat(), ...ungrouped]) {
    if (seen.has(row.artifactId)) continue
    seen.add(row.artifactId)
    items.push(row)
  }
  items.sort((left, right) => (right.createdAt ?? '').localeCompare(left.createdAt ?? ''))
  const bindings = (Array.isArray(view.bindings) ? view.bindings : []).filter(isRow).map(row => ({
    key: typeof row.key === 'string' ? row.key : '',
    groupId: typeof row.groupId === 'string' ? row.groupId : '',
    ...(typeof row.primaryArtifactId === 'string' && row.primaryArtifactId ? { primaryArtifactId: row.primaryArtifactId } : {}),
    ...(typeof row.relative === 'string' && row.relative ? { relative: row.relative } : {}),
    ...(typeof row.url === 'string' && row.url ? { url: row.url } : {}),
  }))
  const pageResult = paginate(items, page)
  const result: ArtifactViewResource = {
    projectId,
    groups,
    bySlot,
    ungrouped,
    bindings,
    items: pageResult.items,
    nextCursor: pageResult.nextCursor,
  }
  read(result)
}

/** `GET /models`：宿主模型目录，`ref` 用 `ModelRef`；目录不可用时带 `warning` 而不报错。 */
async function readModels(api: ApiContext, url: URL, requestId: string, read: Send): Promise<void> {
  const page = pageOf(url, requestId)
  const catalog = await api.service.capabilityCatalog()
  const items: ModelResource[] = catalog.models.map(model => ({
    ref: { provider: model.provider, model: model.modelId },
    id: model.id,
    name: model.name,
    channel: model.channel,
    capabilities: [...model.capabilities],
    ...(model.inputModalities.length ? { inputModalities: [...model.inputModalities] } : {}),
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
  }))
  const pageResult = paginate(items, page)
  read(catalog.error === undefined ? pageResult : { ...pageResult, warning: catalog.error })
}

/** `GET /jobs/{id}`：任务摘要；任务注册表未加载或 id 未知都按 404 明确回答。 */
function readJob(api: ApiContext, jobId: string, read: Send, fail: Fail): void {
  const job = api.service.status(undefined, jobId).job
  if (job === null || job === undefined) { fail(404, 'NOT_FOUND', `任务 ${jobId} 不存在`); return }
  const row = job as JobView & { cost?: unknown; steps?: unknown }
  const summary = jobSummary(row)
  read({
    ...summary,
    detail: scrub(String(summary.detail)),
    // Step 检查点与成本汇总由服务层汇总；没有检查点的旧任务不带这两个字段。
    ...(row.steps === undefined ? {} : { steps: row.steps }),
    ...(row.cost === undefined ? {} : { cost: row.cost }),
  })
}

/** 读一个请求头；数组形式视为未提供（与 requestId 规则一致）。 */
function headerText(req: IncomingMessage, name: string): string {
  const raw = req.headers[name.toLowerCase()]
  return typeof raw === 'string' ? raw.trim() : ''
}

/** 幂等键形状：非空、无空白、至多 200 字符；非法键明确 400，不静默忽略。 */
function idempotencyKeyOf(req: IncomingMessage, requestId: string): string {
  const key = headerText(req, IDEMPOTENCY_HEADER)
  if (!key) return ''
  if (key.length > 200 || /\s/u.test(key)) {
    throwContract({ code: 'INVALID_REQUEST', message: 'Idempotency-Key 必须是不超过 200 字符的无空白字符串', requestId })
  }
  return key
}

/** 写命令路径白名单：已知路径但方法不符时答 405，未知路径才是 404。 */
function isKnownPath(path: string): boolean {
  const parts = path.split('/')
  if (parts[0] === 'projects') {
    if (parts.length === 1 || parts.length === 2) return true
    if (parts.length === 3) return parts[2] === 'canvas' || parts[2] === 'assets' || parts[2] === 'generation-runs'
    if (parts.length === 4) {
      return (parts[2] === 'canvas' && parts[3] === 'configs') || parts[2] === 'generation-runs'
    }
    return parts.length === 5 && parts[2] === 'artifacts' && parts[4] === 'bind'
  }
  if (parts[0] === 'models') return parts.length === 1
  if (parts[0] === 'jobs' && parts.length >= 2) {
    if (parts.length === 2) return true
    if (parts.length === 3) return parts[2] === 'events' || parts[2] === 'cancel' || parts[2] === 'resume'
  }
  return false
}

/**
 * 注册 `/api/creation/v1` 前缀路由。
 * @param api - 与 `/api/drama` 共用的 HTTP 上下文；只新增一条前缀路由，旧前缀不受影响。
 */
export function registerCreationV1Routes(api: ApiContext): void {
  // 事件日志与 hub 的所有者就是这次注册：同进程的所有订阅者共享一条序列与一个轮询器。
  // Step 检查点日志与 SSE 共用同一份 JobEventLog（由服务层持有），避免两个实例
  // 各自缓存导致事件 id 冲突；单测桩没有该入口时退回自建实例。
  const jobLog = typeof api.service.jobEventLog === 'function' ? api.service.jobEventLog() : new JobEventLog()
  const jobEvents = createJobEventHub({ read: api.service, log: jobLog })
  // 幂等记录目录默认 `$DSH_HOME/awbotdsh-media/idempotency`，与注册周期同寿命。
  const idempotency = new IdempotencyStore()
  api.route({
    kind: 'prefix',
    path: CREATION_API_PREFIX,
    auth: 'required',
    handler: async (req, res, peer) => {
      const requestId = requestIdOf(req)

      const fail: Fail = (status, code, message, details): void => {
        // `ApiErrorCode` 是契约词表（ErrorCode）加一个边界扩展码 FORBIDDEN；
        // contractError 的入参只收 ErrorCode，这里显式收窄后交给统一构造器。
        const error: ContractError = contractError({
          code: code as ErrorCode,
          message: scrub(message),
          requestId,
          ...(details === undefined ? {} : { details }),
        })
        api.send(res, status, errorBody(error))
      }

      try {
        // 与 `/drama`、`/drama-media` 同一条准入规则：只认宿主所有者。
        if (!api.host.isOwner(peer)) { fail(403, FORBIDDEN, '仅宿主所有者可访问创作资源'); return }
        const method = (req.method || 'GET').toUpperCase()

        const url = new URL(req.url || '/', 'http://local')
        const segments = url.pathname
          .slice(CREATION_API_PREFIX.length)
          .split('/')
          .filter(Boolean)
          .map(decodeURIComponent)
        const path = segments.join('/')
        const read: Send = (data): void => {
          const body: CreationSuccess<unknown> = { data }
          api.send(res, 200, body)
        }

        if (method === 'GET' || method === 'HEAD') {
          if (path === 'projects') { await readProjects(api, url, requestId, read); return }
          if (path === 'models') { await readModels(api, url, requestId, read); return }
          if (path.startsWith('projects/')) {
            const remainder = path.slice('projects/'.length)
            const slash = remainder.indexOf('/')
            const projectId = requireId(slash === -1 ? remainder : remainder.slice(0, slash), requestId)
            const sub = slash === -1 ? '' : remainder.slice(slash + 1)
            if (sub === '') { await readProject(api, projectId, read); return }
            if (sub === 'canvas') { await readCanvas(api, projectId, read); return }
            if (sub === 'artifacts') { await readArtifacts(api, projectId, url, requestId, read); return }
            if (sub === 'assets') { await readAssets(api, projectId, url, requestId, read); return }
            fail(404, 'NOT_FOUND', '接口不存在')
            return
          }
          if (path.startsWith('jobs/')) {
            const remainder = path.slice('jobs/'.length)
            const slash = remainder.indexOf('/')
            const jobId = requireId(slash === -1 ? remainder : remainder.slice(0, slash), requestId)
            const sub = slash === -1 ? '' : remainder.slice(slash + 1)
            if (sub === '') { readJob(api, jobId, read, fail); return }
            if (sub === 'events') {
              if (method !== 'GET') { fail(405, 'INVALID_REQUEST', '任务事件流只接受 GET'); return }
              // Last-Event-ID 认 header（EventSource 自动重连）或 query（首次带 id 续传）。
              const headerId = req.headers['last-event-id']
              const lastEventId = url.searchParams.get('lastEventId')
                ?? (typeof headerId === 'string' ? headerId : null)
              // 事件流自己接管响应：未知任务不写任何头，由这里补 404 契约错误。
              if (!jobEvents.stream({ jobId, req, res, requestId, lastEventId })) {
                fail(404, 'NOT_FOUND', `任务 ${jobId} 不存在`)
              }
              return
            }
            fail(404, 'NOT_FOUND', '接口不存在')
            return
          }
          fail(404, 'NOT_FOUND', '接口不存在')
          return
        }

        if (method !== 'POST' && method !== 'PATCH' && method !== 'PUT' && method !== 'DELETE') {
          fail(405, 'INVALID_REQUEST', '不支持的方法')
          return
        }
        if (!isKnownPath(path)) {
          fail(404, 'NOT_FOUND', '接口不存在')
          return
        }

        /** 写命令统一出口：成功响应 `{ data }`，带键时先查/存幂等记录。 */
        const write = async (
          execute: () => Promise<Record<string, unknown>>,
          jobIdOf?: (data: Record<string, unknown>) => string | undefined,
        ): Promise<void> => {
          const key = idempotencyKeyOf(req, requestId)
          const run = async (): Promise<IdempotentResponse> => {
            const data = await execute()
            const jobId = jobIdOf?.(data)
            const body: CreationSuccess<unknown> = { data }
            return { status: 200, body, ...(jobId ? { jobId } : {}) }
          }
          if (!key) {
            const result = await run()
            api.send(res, result.status, result.body)
            return
          }
          const stored = await idempotency.run({ key, method, path, execute: run })
          api.send(res, stored.status, stored.body)
        }

        if (path === 'projects' && method === 'POST') {
          const body = await api.readBody(req)
          await write(async () => {
            const project = await api.service.create(body)
            return { projectId: project.id, project }
          }, data => typeof data.projectId === 'string' && data.projectId ? data.projectId : undefined)
          return
        }

        if (path.startsWith('projects/')) {
          const remainder = path.slice('projects/'.length)
          const parts = remainder.split('/')
          const projectId = requireId(parts[0] ?? '', requestId)
          const slot = parts[1] ?? ''
          if (slot === '') {
            if (method === 'PATCH') {
              const body = await api.readBody(req)
              await write(() => api.service.saveStyleOf(projectId, body))
              return
            }
            if (method === 'DELETE') {
              // 破坏性操作必须显式确认：`?confirm=true` 或请求体 `{ "confirm": true }`；
              // 缺失或为其它值一律 409，不替调用方补 true（旧 `/api/drama` 行为不变）。
              const body = await api.readBody(req)
              const confirmed = body.confirm === true || url.searchParams.get('confirm') === 'true'
              if (!confirmed) {
                throwContract({
                  code: 'CONFLICT',
                  message: '删除项目需要显式确认：传 ?confirm=true 或请求体 { "confirm": true }',
                  requestId,
                  details: { reason: 'confirmation_required' },
                })
              }
              await write(async () => api.service.deleteProject(projectId, true))
              return
            }
            fail(405, 'INVALID_REQUEST', '该资源不支持此方法')
            return
          }
          if (slot === 'canvas' && parts.length === 2 && method === 'PUT') {
            const body = await api.readBody(req)
            // 不带 edges 的调用保持原有三参签名：只保存位置时服务端保留已有连线。
            await write(async () => (body.edges === undefined
              ? api.service.saveCanvasOf(projectId, body.positions, body.layoutVersion)
              : api.service.saveCanvasOf(projectId, body.positions, body.layoutVersion, body.edges)))
            return
          }
          if (slot === 'canvas' && parts[2] === 'configs' && parts.length === 3 && method === 'PUT') {
            const body = await api.readBody(req)
            await write(async () => api.service.saveConfigsOf(projectId, body.configs))
            return
          }
          if (slot === 'generation-runs' && parts.length === 2 && method === 'POST') {
            const body = await api.readBody(req)
            if (typeof body.projectId === 'string' && body.projectId.trim() && body.projectId.trim() !== projectId) {
              throwContract({ code: 'INVALID_REQUEST', message: 'projectId 与路径不一致', requestId })
            }
            const through = typeof body.through === 'string' ? body.through : 'text'
            if (through !== 'text' && through !== 'media' && through !== 'final') {
              throwContract({ code: 'INVALID_REQUEST', message: 'through 只能是 text / media / final', requestId })
            }
            // oxlint-disable-next-line typescript/require-await -- write 契约要求返回 Promise，同步实现由 async 包装
            await write(async () => {
              const job = api.service.startRun(projectId, {
                through,
                ...(body.force === true ? { force: true } : {}),
                ...(Number(body.targetEpisodes) ? { targetEpisodes: Number(body.targetEpisodes) } : {}),
                ...(Number(body.targetBeats) ? { targetBeats: Number(body.targetBeats) } : {}),
              })
              // startRun 返回 Record<string, unknown>：只有字符串 id 才算任务号，其余按空处理。
              return { jobId: typeof job.id === 'string' ? job.id : '' }
            }, data => typeof data.jobId === 'string' && data.jobId ? data.jobId : undefined)
            return
          }
          if (slot === 'artifacts' && parts.length === 4 && parts[3] === 'bind' && method === 'POST') {
            // 绑定契约：路径给 projectId + artifactId，请求体给 groupId + episode + beat + slot。
            // 四个字段都必填，缺一个就 400；不从其余 body 字段推断（例如不猜 slot、不改文案）。
            const artifactId = requireId(parts[2] ?? '', requestId)
            const body = await api.readBody(req)
            const groupId = typeof body.groupId === 'string' ? body.groupId.trim() : ''
            if (!groupId) throwContract({ code: 'INVALID_REQUEST', message: '请提供 groupId', requestId })
            const bindSlot = typeof body.slot === 'string' ? body.slot.trim() : ''
            if (!BEAT_SLOTS.includes(bindSlot)) {
              throwContract({
                code: 'INVALID_REQUEST',
                message: `slot 必须是 ${BEAT_SLOT_HINT}`,
                requestId,
              })
            }
            const episode = requireIndex(body.episode, 'episode', requestId)
            const beat = requireIndex(body.beat, 'beat', requestId)
            // 路径里的 artifactId 是主产物唯一事实；body 重复且不一致时明确拒绝，不静默取其一。
            if (body.primaryArtifactId !== undefined && body.primaryArtifactId !== artifactId) {
              throwContract({
                code: 'INVALID_REQUEST',
                message: 'primaryArtifactId 与路径 artifactId 不一致',
                requestId,
              })
            }
            await write(async () => {
              const result = await api.service.saveBeatContextOf(projectId, {
                episode,
                beat,
                bindings: { [bindSlot]: { groupId, primaryArtifactId: artifactId } },
              })
              return { projectId, artifactId, slot: bindSlot, beatContext: result.beatContext }
            })
            return
          }
          fail(405, 'INVALID_REQUEST', '该资源不支持此方法')
          return
        }

        if (path.startsWith('jobs/')) {
          const remainder = path.slice('jobs/'.length)
          const parts = remainder.split('/')
          const jobId = requireId(parts[0] ?? '', requestId)
          const action = parts[1] ?? ''
          if (action === 'cancel' && parts.length === 2 && method === 'POST') {
            // 未知任务在这里显式 404，不依赖服务层文案分类。
            const current = api.service.status(undefined, jobId).job
            if (current === null || current === undefined) {
              fail(404, 'NOT_FOUND', `任务 ${jobId} 不存在`)
              return
            }
            // oxlint-disable-next-line typescript/require-await -- write 契约要求返回 Promise，同步实现由 async 包装
            await write(async () => {
              const result = api.service.cancelJob(jobId)
              return { jobId, job: result.job }
            }, () => jobId)
            return
          }
          if (action === 'resume' && parts.length === 2 && method === 'POST') {
            // 断点恢复：服务层按 Step 检查点只重跑失败且可重试的 Step；
            // 无可恢复 Step（未登记检查点、全部成功、只有不可重试失败、已取消）
            // 由服务层抛 CONFLICT 409 + details.reason，不重启整条链路（docs/CONTRACT.md §1.3）。
            const current = api.service.status(undefined, jobId).job
            if (current === null || current === undefined) {
              fail(404, 'NOT_FOUND', `任务 ${jobId} 不存在`)
              return
            }
            // oxlint-disable-next-line typescript/require-await -- write 契约要求返回 Promise，同步实现由 async 包装
            await write(async () => api.service.resumeJob(jobId), () => jobId)
            return
          }
          fail(405, 'INVALID_REQUEST', '该资源不支持此方法')
          return
        }

        fail(405, 'INVALID_REQUEST', '该资源不支持此方法')
      } catch (error) {
        if (res.headersSent) {
          res.destroy()
          return
        }
        const failure = classify(error)
        fail(failure.status, failure.code, failure.message, failure.details)
      }
    },
  })
}
