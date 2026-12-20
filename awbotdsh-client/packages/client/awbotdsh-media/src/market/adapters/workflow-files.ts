/**
 * 工作流市场的适配器：本机 ComfyUI 与 Comfy Cloud 两个来源。
 *
 * 本机来源走 ComfyUI 自带的 userdata 接口（无需 Key）：
 *   - `GET /userdata?dir=workflows/&recurse=true&full_info=true` 列出已保存工作流；
 *   - `GET /userdata/{path}` 读取正文。
 * 云端来源走 Comfy Cloud（需要用户自己的 API Key）：
 *   - `GET /api/userdata?dir=workflows/&recurse=true` 列出云端已保存工作流；
 *   - `GET /api/userdata/{path}` 读取正文。
 *
 * 目录里的工作流文件没有标题/分类元数据，这里从文件名与图内容推断：
 * 标题取文件名，媒体类型看节点 class_type。
 */

/** 本机/云端工作流文件的一条记录。 */
export interface WorkflowFile {
  readonly path: string
  readonly title: string
  readonly bytes: number
  readonly modified: string
}

/** 一个已读取的工作流：路径、标题与解析后的图。 */
export interface WorkflowDocument {
  readonly path: string
  readonly title: string
  readonly graph: Record<string, unknown>
}

/** 一个来源的最小接口：列表与读取。 */
export interface MarketSourcePort {
  /** 列出工作流文件；失败时抛出带可行动文案的错误。 */
  list(signal?: AbortSignal): Promise<WorkflowFile[]>
  /** 读取一个工作流的正文；路径必须来自 list。 */
  read(path: string, signal?: AbortSignal): Promise<WorkflowDocument>
}

/** 已保存工作流的目录（ComfyUI 惯例）。 */
export const WORKFLOWS_DIR = 'workflows/'

/** 单文件上限：工作流 JSON 正常远小于 8MB，超限说明不是工作流。 */
export const MAX_WORKFLOW_BYTES = 8 * 1024 * 1024

/** 从路径取标题：去掉目录与 .json 后缀。 */
export function titleOfPath(path: string): string {
  const name = path.split('/').filter(Boolean).at(-1) ?? path
  return name.replace(/\.json$/i, '')
}

/**
 * 从图内容推断媒体类型：出现视频节点算 video，音频算 audio，3D 算 3d，否则 image。
 * @param graph - ComfyUI 图（API 或 UI 格式）。
 */
export function mediaTypeOf(graph: Record<string, unknown>): string {
  const text = JSON.stringify(graph).toLowerCase()
  if (/(savevideo|vhs_video|videocombine|animatediff|svd_)/.test(text)) return 'video'
  if (/(saveaudio|audio|vacodec|musicgen)/.test(text)) return 'audio'
  if (/(savegltf|save3d|meshexport|3d_)/.test(text)) return '3d'
  if (/(cliptextencode|textencode|llm|prompt)/.test(text) && !/(emptylatentimage|ksampler)/.test(text)) return 'llm'
  return 'image'
}

/** 媒体类型的显示名。 */
export function mediaLabel(mediaType: string): string {
  switch (mediaType) {
    case 'video': return '视频'
    case 'audio': return '音频'
    case '3d': return '3D'
    case 'llm': return '文本'
    default: return '图像'
  }
}

/**
 * 把 userdata 的文件清单（full_info 或普通字符串数组两种形态）收窄成记录。
 * @param raw - 上游 JSON。
 */
export function parseFileList(raw: unknown): WorkflowFile[] {
  if (!Array.isArray(raw)) return []
  const rows: WorkflowFile[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      rows.push({ path: item, title: titleOfPath(item), bytes: 0, modified: '' })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const path = typeof row.path === 'string' ? row.path : ''
    if (!path) continue
    const modified = typeof row.modified === 'number' && Number.isFinite(row.modified)
      ? new Date(row.modified * 1000).toISOString()
      : ''
    rows.push({ path, title: titleOfPath(path), bytes: typeof row.size === 'number' ? row.size : 0, modified })
  }
  return rows.filter(row => row.path.toLowerCase().endsWith('.json'))
}
