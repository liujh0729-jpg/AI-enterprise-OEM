/**
 * 浏览器侧调用的 HTTP 路径，唯一事实来源。
 *
 * 宿主目前只在 `/api/drama` 上提供兼容适配器（见 src/api/http.ts 与
 * src/contract/http.ts 的 `LEGACY_DRAMA_API_PREFIX`）；规范前缀
 * `/api/creation/v1` 已开放只读任务资源（`/jobs/{id}` 与 SSE `/jobs/{id}/events`）
 * 与只读产物资源（`/projects/{id}/artifacts`），这些从 `CREATION_ROUTES` 取，
 * 页面与编辑器不得再手写路径字面量。
 *
 * TODO(contract): 其余资源迁移后把本文件的构造器整体换成
 * `src/contract/http.ts#CREATION_ROUTES`，并删掉这里的旧路径。
 */
import { CREATION_ROUTES } from '../../contract/http.js'

/** 旧兼容适配器前缀；新增接口不得落到这里（ARCHITECTURE.md §5.1）。 */
export const LEGACY_PREFIX = '/api/drama'

/** 宿主媒体文件的同源前缀。 */
export const MEDIA_PREFIX = '/drama-media'

const TOOLS = `${LEGACY_PREFIX}/tools`

function query(params: Readonly<Record<string, string>>): string {
  const pairs = Object.entries(params).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
  return `?${pairs.join('&')}`
}

export const API_PATHS = {
  /** 宿主全局状态（项目、设置、模型默认）。 */
  state: `${LEGACY_PREFIX}/state`,
  /** 用户设置（工作区目录）。 */
  settings: `${LEGACY_PREFIX}/settings`,
  /** 宿主模型目录（渠道 + 默认选择）。 */
  models: `${LEGACY_PREFIX}/models`,
  /** 规范前缀的任务摘要（`GET /jobs/{id}`，轮询兜底读它）。 */
  job: (jobId: string) => CREATION_ROUTES.job(jobId),
  /** 规范前缀的任务事件流（SSE，`GET /jobs/{id}/events`）。 */
  jobEvents: (jobId: string) => CREATION_ROUTES.jobEvents(jobId),
  tools: {
    catalog: `${TOOLS}/catalog`,
    models: `${TOOLS}/models`,
    submit: `${TOOLS}/submit`,
    cancel: `${TOOLS}/cancel`,
    upload: (projectId: string) => `${TOOLS}/upload${query({ projectId })}`,
    task: (taskId: string) => `${TOOLS}/task${query({ id: taskId })}`,
    tasks: (projectId: string) => `${TOOLS}/tasks${query({ projectId })}`,
    promptAssist: `${TOOLS}/prompt-assist`,
  },
  assets: (projectId: string) => `${LEGACY_PREFIX}/assets${query({ id: projectId })}`,
  /** 规范前缀的产物/分组只读视图（`GET /projects/{id}/artifacts`）。 */
  artifacts: (projectId: string) => CREATION_ROUTES.projectArtifacts(projectId),
  stage: {
    list: (projectId: string) => `${LEGACY_PREFIX}/stage-list${query({ id: projectId })}`,
    get: (projectId: string, stageId: string) => `${LEGACY_PREFIX}/stage${query({ id: projectId, stageId })}`,
    create: `${LEGACY_PREFIX}/stage-create`,
    save: `${LEGACY_PREFIX}/stage-save`,
    remove: `${LEGACY_PREFIX}/stage-delete`,
    export: `${LEGACY_PREFIX}/stage-export`,
    blender: `${LEGACY_PREFIX}/stage-blender`,
    importBlend: `${LEGACY_PREFIX}/stage-import-blend`,
    generate3d: `${LEGACY_PREFIX}/stage-generate3d`,
  },
  /** 3D 服装设计：内置引擎状态、版型模板、款式文档、布料模拟与导出接口。 */
  garment: {
    env: `${LEGACY_PREFIX}/garment-env`,
    list: (projectId: string) => `${LEGACY_PREFIX}/garment-list${query({ id: projectId })}`,
    get: (projectId: string, garmentId: string) => `${LEGACY_PREFIX}/garment${query({ id: projectId, garmentId })}`,
    templates: `${LEGACY_PREFIX}/garment-templates`,
    model3dCatalog: `${LEGACY_PREFIX}/model3d-catalog`,
    generate3d: `${LEGACY_PREFIX}/garment-generate3d`,
    importModel: `${LEGACY_PREFIX}/garment-import-model`,
    create: `${LEGACY_PREFIX}/garment-create`,
    save: `${LEGACY_PREFIX}/garment-save`,
    remove: `${LEGACY_PREFIX}/garment-delete`,
    export: `${LEGACY_PREFIX}/garment-export`,
    simulate: `${LEGACY_PREFIX}/garment-simulate`,
  },
  assetUpload: (projectId: string, folderId = '') => {
    const params: Record<string, string> = { projectId }
    const folder = folderId.trim()
    if (folder) params.folder = folder
    return `${LEGACY_PREFIX}/asset-upload${query(params)}`
  },
} as const

/** 项目内媒体的同源 URL；`relative` 允许 `\` 分隔与前置 `/`。 */
export function mediaPath(projectId: string, relative: string): string {
  const path = relative.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  return `${MEDIA_PREFIX}/${encodeURIComponent(projectId.trim())}/${path}`
}
