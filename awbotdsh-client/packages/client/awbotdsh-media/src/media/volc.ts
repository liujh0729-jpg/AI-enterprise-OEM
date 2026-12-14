import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { MediaStatus } from '../types.js'
import { optionalMediaGateway, requireMediaGateway } from './gateway.js'

export async function probeVolc(ctx: Context): Promise<MediaStatus> {
  const api = optionalMediaGateway(ctx)?.volc
  if (!api) {
    return {
      available: false,
      backend: '火山 AI MediaKit',
      detail: '媒体网关未接入：成片画质增强需要安装并启用 AIPDD 多模态插件；音视频项目与本地后端不受影响。',
    }
  }
  try {
    const ok = await api.hasVolcKey(ctx)
    return {
      available: ok,
      backend: '火山 AI MediaKit',
      detail: ok
        ? `已绑定 MediaKit 凭据，可用于成片画质增强（${api.VOLC_MEDIAKIT_DEFAULT_BASE_URL}）。`
        : '未绑定 MediaKit 凭据：到「设置 → 模型 → 第三方模型提供商」添加「火山引擎 AI MediaKit」并填写 API Key 后即可增强成片（旧环境变量 VOLCENGINE_MEDIAKIT_API_KEY / VOLCENGINE_API_KEY 仍有效）。',
    }
  } catch (error) {
    return { available: false, backend: '火山 AI MediaKit', detail: error instanceof Error ? error.message : String(error) }
  }
}

export interface EnhanceRequest {
  inputPath: string
  destWithoutExt: string
  signal: AbortSignal
  resolution?: string
  scene?: string
  toolVersion?: string
  /** 用户选择的超清模型；空表示标准增强。 */
  model?: string
  waitMs?: number
}

/** 网关 JSON 字段可能是任意值；只把字符串与数字当作文本，其余一律视为空，避免 `[object Object]`。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

/** 把本机成片交给火山 MediaKit 增强，产物下载回本地项目目录。 */
export async function enhanceVideoFile(ctx: Context, request: EnhanceRequest): Promise<string> {
  const api = requireMediaGateway(ctx).volc
  const prepared = await api.uploadVolcVideo(ctx, request.inputPath, request.signal)
  const generative = request.model === 'enhance-video-generative'
  const body: Record<string, unknown> = {
    video_url: prepared.videoUrl,
    scene: request.scene || 'short_series',
  }
  if (!generative) body.tool_version = request.toolVersion || 'standard'
  if (request.resolution) body.resolution = request.resolution
  const submitted = await api.volcJson(ctx, generative ? api.VOLC_ENDPOINTS.enhanceVideoGenerative : api.VOLC_ENDPOINTS.enhanceVideo, {
    json: body,
    signal: request.signal,
    timeoutMs: 120_000,
  })
  const taskId = asText(submitted.task_id || '')
  if (!taskId) throw new Error('火山 MediaKit 没有返回 task_id')
  const polled = await api.pollVolcTask(ctx, taskId, request.signal, request.waitMs ?? 20 * 60 * 1000)
  const url = polled.videoUrl
  if (!url) throw new Error(`火山 MediaKit 任务 ${taskId} 完成但没有产物地址（状态 ${polled.status}）`)
  const response = await fetch(url, { signal: request.signal })
  if (!response.ok) throw new Error(`下载增强成片失败（HTTP ${response.status}）`)
  const dest = request.destWithoutExt + '.mp4'
  await mkdir(dirname(dest), { recursive: true })
  await writeFile(dest, Buffer.from(await response.arrayBuffer()))
  return dest
}
