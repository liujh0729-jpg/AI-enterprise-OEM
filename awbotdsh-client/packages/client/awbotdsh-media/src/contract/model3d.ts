/**
 * 3D 生成（图片 → 3D 模型）契约：DSH 模型网关的「3D」分类与生成结果形状。
 *
 * 只含类型与常量，不含运行时逻辑。宿主服务（`src/models/model3d.ts`、
 * `src/app/garment-service.ts`、`src/app/stage-service.ts`）与浏览器端
 * （`src/client/api/garment.ts`、`src/client/api/stage.ts`）都从这里取形状。
 *
 * 模型选择遵循 DSH 模型网关：调用方显式指定 → 创作设置 → 「设置 → 模型 → 3D」
 * 分类默认 → 平台默认 → 明确报错（见 ARCHITECTURE.md §4.2）。
 */

/** 3D 分类的模型 id 归类正则（宿主与面板共用同一份规则文本）。 */
export const MODEL_3D_ID_PATTERN = '3d|hy3d|hunyuan3d|tripo|meshy|trellis|rodin|sf3d|stable[-_ ]?fast[-_ ]?3d'

/** 支持的 3D 生成输入图片类型。 */
export const MODEL_3D_IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp'] as const

/** 3D 生成输入图片大小上限（字节，10MB）。 */
export const MODEL_3D_MAX_IMAGE_BYTES = 10 * 1024 * 1024

/** 3D 生成返回的模型格式。 */
export type Model3dFormat = 'glb' | 'gltf' | 'obj' | 'stl' | 'fbx'

/** 图片 → 3D 生成请求。 */
export interface Generate3dInput {
  /** 目标项目 id。 */
  readonly projectId: string
  /** 上传图片：data URL（`data:image/png;base64,...`）或裸 base64。 */
  readonly imageBase64: string
  /** 图片 MIME；图片内容是 data URL 时省略。 */
  readonly mime?: string
  /** 可选文字补充（如「一件连衣裙」「一把椅子」）。 */
  readonly prompt?: string
  /** 可选显式模型 id（DSH 模型网关里的模型 id）；省略用设置里的默认。 */
  readonly model?: string
}

/** 实际使用的模型引用（来自 DSH 模型网关）。 */
export interface Model3dRef {
  readonly provider: string
  readonly model: string
}

/** 生成的 3D 模型产物。 */
export interface Model3dArtifact {
  /** 相对项目根的文件路径，如 `stage/models/img3d-xxx.glb`。 */
  readonly file: string
  /** 同源预览地址 `/drama-media/<projectId>/<file>`。 */
  readonly url: string
  readonly format: Model3dFormat
  readonly bytes: number
}

/** 图片 → 3D 生成结果。 */
export interface Generate3dResult {
  readonly ok: boolean
  readonly model: Model3dRef
  readonly artifact?: Model3dArtifact
  /** 模型返回的原始文本（截断）；失败时便于排错。 */
  readonly text?: string
  readonly error?: string
}

/** 一个 3D 模型的可用选项（DSH 模型网关模型目录 + 默认）。 */
export interface Model3dOption {
  readonly id: string
  readonly label: string
  /** 模型所属 provider 路由 id。 */
  readonly provider: string
  /** 该选项是否来自「3D」分类默认。 */
  readonly isDefault: boolean
}

/** 3D 生成可用模型清单（导演台与服装工作台的下拉）。 */
export interface Model3dCatalog {
  /** 当前生效的默认模型（分类默认优先，其次创作设置）；未配置时缺省。 */
  readonly defaultModel?: Model3dRef
  /** 内置的常见 3D 模型 id 建议（用户可在模型网关里用这些 id）。 */
  readonly options: readonly Model3dOption[]
}
