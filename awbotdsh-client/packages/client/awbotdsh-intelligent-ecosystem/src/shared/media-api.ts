/**
 * `awbotdsh-api-link` 的 `awbotdshMediaApi` 服务面在本插件里共用的结构类型。
 *
 * 字段与 api-link 的 `MediaApiHostService`（`src/index.ts`）及 `ImageGenerateInput` /
 * `ImageEditInput` / `ImageBridgeResult`（`src/media-api/image-bridge.ts`）结构一致；本插件只声明
 * 自己用到的部分，图片能力全部可选（接口能力插件未安装或未启用时字段缺失，调用方给出可行动错误）。
 * 各业务模块（社媒采集、营销、趋势、原型、创作、知识库）统一从这里取类型，不再各自复制一份同形接口。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/shared/media-api
 */

/** 文生图入参（与 api-link 的 `ImageGenerateInput` 一致，但 `prompt` 必填）。 */
export interface MediaImageInput {
  prompt: string
  model?: string
  size?: string
  count?: number
}

/** 图生图 / 局部重绘入参（与 api-link 的 `ImageEditInput` 一致），`images` 必填。 */
export interface MediaImageEditInput {
  images: string[]
  prompt: string
  maskPath?: string
  model?: string
  size?: string
  count?: number
}

/** 图片生成结果（与 api-link 的 `ImageBridgeResult` 一致）。 */
export interface MediaImageResult {
  model: string
  images: Array<{ url?: string; path?: string }>
  taskId?: string
}

/** 媒体接口状态（与 api-link 的 `MediaApiStatus` 一致，只取本插件读取的字段）。 */
export interface MediaApiStatusBridge {
  enabled?: boolean
  resolved?: string | null
  channels?: Array<{ available?: boolean }>
}

/** 媒体接口调用面：`tool` / `platform` / `operation` / `args` / `billing` / `signal`。 */
export interface MediaApiCallBridge {
  call(
    tool: string,
    platform: unknown,
    operation: unknown,
    args: Record<string, unknown>,
    billing: unknown,
    signal: AbortSignal,
  ): Promise<unknown>
}

/** 图片生成 / 编辑桥：接口能力插件未提供时字段缺失。 */
export interface MediaApiImageBridge {
  imageGenerate?(input: MediaImageInput, signal: AbortSignal): Promise<MediaImageResult>
  imageEdit?(input: MediaImageEditInput, signal: AbortSignal): Promise<MediaImageResult>
}

/**
 * 接口能力插件的调用面：`call`，可选的 `status` 与图片生成 / 编辑桥。
 * 只需要其中一部分的模块按需取用（结构类型，不需要重复声明）。
 */
export interface MediaApiBridge extends MediaApiCallBridge, MediaApiImageBridge {
  status?(refresh?: boolean): Promise<MediaApiStatusBridge>
}
