/**
 * 产物与分组（Library 上下文，只读）。
 *
 * 读规范前缀的 `GET /projects/{id}/artifacts`：Group 是候选组，Artifact 是不可变产物。
 * 行里只有项目相对路径与同源媒体地址；本机存储键、provenance 内部参数与成本不进入 DTO。
 * 未知或缺失字段一律按可空处理，不猜默认值。
 */
import { getJson, isRecord } from '../http.js'
import { toApiError } from './errors.js'
import { API_PATHS } from './paths.js'

/** 一个产物行；可选字段在宿主未提供时省略。 */
export interface ArtifactItem {
  readonly artifactId: string
  readonly kind: string
  readonly groupId?: string
  readonly slot?: string
  /** 是否为所属候选组的主选。 */
  readonly primary: boolean
  readonly version: number
  readonly mime: string
  readonly bytes: number
  /** 项目内相对路径。 */
  readonly relative: string
  /** `/drama-media/...` 或同源地址。 */
  readonly url: string
  readonly width?: number
  readonly height?: number
  readonly durationMs?: number
  readonly createdAt?: string
}

/** 一个候选组：同槽位的产物集合与主选 id。 */
export interface ArtifactGroupSummary {
  readonly groupId: string
  readonly slot: string
  readonly artifactIds: readonly string[]
  readonly primaryArtifactId?: string
}

/** Beat/角色/场景的绑定摘要；只含 id 与可展示地址。 */
export interface ArtifactBindingSummary {
  readonly key: string
  readonly groupId: string
  readonly primaryArtifactId?: string
  readonly relative?: string
  readonly url?: string
}

/** 一页产物视图：分组、槽位索引、未分组行、绑定与扁平分页行。 */
export interface ArtifactLibraryPage {
  readonly projectId: string
  readonly groups: readonly ArtifactGroupSummary[]
  readonly bySlot: Readonly<Record<string, readonly ArtifactItem[]>>
  readonly ungrouped: readonly ArtifactItem[]
  readonly bindings: readonly ArtifactBindingSummary[]
  readonly items: readonly ArtifactItem[]
  readonly nextCursor: string | null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function positive(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN
  return Number.isFinite(number) && number > 0 ? number : undefined
}

function itemOf(value: unknown): ArtifactItem | null {
  if (!isRecord(value)) return null
  const artifactId = text(value.artifactId)
  const relative = text(value.relative)
  if (!artifactId || !relative) return null
  const width = positive(value.width)
  const height = positive(value.height)
  const durationMs = positive(value.durationMs)
  const createdAt = text(value.createdAt)
  const groupId = text(value.groupId)
  const slot = text(value.slot)
  return {
    artifactId,
    kind: text(value.kind),
    ...(groupId ? { groupId } : {}),
    ...(slot ? { slot } : {}),
    primary: value.primary === true,
    version: Math.max(1, Math.trunc(positive(value.version) ?? 1)),
    mime: text(value.mime),
    bytes: positive(value.bytes) ?? 0,
    relative,
    url: text(value.url),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(createdAt ? { createdAt } : {}),
  }
}

function groupOf(value: unknown): ArtifactGroupSummary | null {
  if (!isRecord(value)) return null
  const groupId = text(value.groupId)
  if (!groupId) return null
  const primaryArtifactId = text(value.primaryArtifactId)
  return {
    groupId,
    slot: text(value.slot),
    artifactIds: Array.isArray(value.artifactIds)
      ? value.artifactIds.filter((id): id is string => typeof id === 'string' && id !== '')
      : [],
    ...(primaryArtifactId ? { primaryArtifactId } : {}),
  }
}

function bindingOf(value: unknown): ArtifactBindingSummary | null {
  if (!isRecord(value)) return null
  const key = text(value.key)
  const groupId = text(value.groupId)
  if (!key && !groupId) return null
  const primaryArtifactId = text(value.primaryArtifactId)
  const relative = text(value.relative)
  const url = text(value.url)
  return {
    key,
    groupId,
    ...(primaryArtifactId ? { primaryArtifactId } : {}),
    ...(relative ? { relative } : {}),
    ...(url ? { url } : {}),
  }
}

/**
 * 归一化一页产物视图；`{ data }` 包络与裸对象都接受，畸形条目直接丢弃。
 * @param payload - 响应体。
 * @param projectId - 请求的项目 id；响应缺省时回填。
 */
export function parseArtifactLibrary(payload: unknown, projectId: string): ArtifactLibraryPage {
  const envelope = isRecord(payload) && isRecord(payload.data) ? payload.data : payload
  const raw = isRecord(envelope) ? envelope : {}
  const bySlot: Record<string, ArtifactItem[]> = {}
  if (isRecord(raw.bySlot)) {
    for (const [slot, rows] of Object.entries(raw.bySlot)) {
      bySlot[slot] = (Array.isArray(rows) ? rows : []).map(itemOf).filter((row): row is ArtifactItem => row !== null)
    }
  }
  const nextCursor = text(raw.nextCursor)
  return {
    projectId: text(raw.projectId) || projectId,
    groups: (Array.isArray(raw.groups) ? raw.groups : []).map(groupOf).filter((row): row is ArtifactGroupSummary => row !== null),
    bySlot,
    ungrouped: (Array.isArray(raw.ungrouped) ? raw.ungrouped : []).map(itemOf).filter((row): row is ArtifactItem => row !== null),
    bindings: (Array.isArray(raw.bindings) ? raw.bindings : []).map(bindingOf).filter((row): row is ArtifactBindingSummary => row !== null),
    items: (Array.isArray(raw.items) ? raw.items : []).map(itemOf).filter((row): row is ArtifactItem => row !== null),
    nextCursor: nextCursor || null,
  }
}

/**
 * 读取一页产物/分组视图。
 * @param projectId - 项目 id；空 id 直接返回空页。
 * @param options - 游标分页；非法游标由服务端 400 回答，不在客户端猜。
 * @throws ApiError 资源不可用（含 404 项目不存在）时。
 */
export async function fetchArtifactLibrary(
  projectId: string,
  options: { readonly cursor?: string; readonly limit?: number } = {},
): Promise<ArtifactLibraryPage> {
  const id = projectId.trim()
  if (!id) {
    return { projectId: '', groups: [], bySlot: {}, ungrouped: [], bindings: [], items: [], nextCursor: null }
  }
  const params = new URLSearchParams()
  if (options.cursor) params.set('cursor', options.cursor)
  if (options.limit !== undefined) params.set('limit', String(options.limit))
  const query = params.toString()
  try {
    return parseArtifactLibrary(await getJson<unknown>(API_PATHS.artifacts(id) + (query ? `?${query}` : '')), id)
  } catch (error) {
    throw toApiError(error)
  }
}

/**
 * 候选组的主选产物：先认 `primaryArtifactId`，再认行上的 `primary`，最后取组内首个可展示成员。
 * @param page - 已读取的产物页。
 * @param group - 候选组。
 */
export function primaryArtifactOf(page: ArtifactLibraryPage, group: ArtifactGroupSummary): ArtifactItem | null {
  const rows = [...Object.values(page.bySlot).flat(), ...page.ungrouped, ...page.items]
  const member = (artifactId: string): ArtifactItem | null => rows.find(row => row.artifactId === artifactId) ?? null
  if (group.primaryArtifactId) {
    const primary = member(group.primaryArtifactId)
    if (primary) return primary
  }
  for (const artifactId of group.artifactIds) {
    const row = member(artifactId)
    if (row?.primary) return row
  }
  for (const artifactId of group.artifactIds) {
    const row = member(artifactId)
    if (row) return row
  }
  return null
}
