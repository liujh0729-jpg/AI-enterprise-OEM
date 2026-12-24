import type { DetectedEditor } from './editor.js'
import type {
  AutomationStyle,
  AutomationTemplateMedia,
  EditorId,
  SaveDraftResult,
  TemplateCaptionStyle,
  TemplateTitleStyle,
  AIPDDCutProfile,
} from './types.js'

/** 风格枚举的唯一出处是 aipddcut-types；这里保留导出，避免改动既有 import。 */
export type { AutomationStyle }

/**
 * 一键自动化预设：把「镜头数、时长、风格、建议素材」固化下来，
 * 让不同角色选一个模板就能得到结构稳定的可编辑草稿。
 */
export interface AutomationTemplate {
  readonly id: string
  readonly name: string
  readonly tagline: string
  readonly description: string
  /** 建议镜头数（分镜段数）。 */
  readonly shotCount: number
  readonly targetDurationSec: number
  readonly style: AutomationStyle
  readonly aspect: string
  /** 建议素材类型；空数组表示纯文字也能成片。 */
  readonly mediaKinds: readonly AutomationTemplateMedia[]
  /** 面向用户的素材建议文案。 */
  readonly mediaHint: string
  readonly accent: string
  readonly captionStyle: TemplateCaptionStyle
  readonly titleStyle: TemplateTitleStyle
  readonly structure: readonly string[]
  readonly tips: readonly string[]
  /** 高质量示例分镜 JSON（可选）：只示范结构与粒度，拼进规划提示词。 */
  readonly examplePlan?: string
}

export interface AutomationInput {
  readonly title: string
  readonly brief: string
  readonly aspect: string
  readonly targetDurationSec: number
  readonly style: AutomationStyle
  readonly mediaPaths: string[]
  readonly profile: AIPDDCutProfile
  readonly editor: 'auto' | EditorId
  readonly overwrite: boolean
  readonly generatePreview: boolean
  readonly openEditor: boolean
  readonly templateId: string
  readonly install: boolean
  /** 文本模型（`provider|model` 或 model）；空串表示跟随创作/全局默认。 */
  readonly model: string
}

export interface AutomationSegment {
  index: number
  kind: 'visual' | 'text'
  narration: string
  caption: string
  durationMs: number
  assetPath: string
  assetKind: 'video' | 'image' | ''
  /** 从素材第几毫秒开始取（素材截取）。 */
  sourceStartMs?: number
  /** 变速倍率；缺省 1。 */
  speed?: number
  /** 音量 0-2；缺省 1。 */
  volume?: number
  /** 与下一段之间的转场。 */
  transition?: { type: 'dissolve' | 'fade' | 'wipe' | 'slide'; durationMs: number }
  /** 关键帧（时间相对段起点）。 */
  keyframes?: Array<{ atMs: number; scale?: number; x?: number; y?: number; opacity?: number }>
  /** 重点词在 caption 中的字符下标，供逐字高亮字幕使用。 */
  emphasis?: number[]
}

export interface AutomationPlan {
  readonly schemaVersion: 1
  readonly title: string
  readonly aspect: string
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly profile: AIPDDCutProfile
  readonly style: AutomationStyle
  readonly totalDurationMs: number
  readonly segments: AutomationSegment[]
  readonly audioPath: string
  readonly warnings: string[]
  readonly model?: { provider: string; model: string }
  readonly template?: { id: string; name: string }
}

export interface AutomationProgress {
  readonly done: number
  readonly total: number
  readonly label: string
}

export interface AutomationRecord {
  readonly id: string
  /**
   * 执行本次自动化的后台任务 id（宿主 jobs 服务）。
   * 服务端在任务启动后写入并持久化；取消接口据此停止 job，记录的终态也由它派生；
   * 旧记录或内联执行时为空。
   */
  jobId?: string
  /** 本次使用的模板 id（模板预设或精选模板）；未选择模板时为空字符串。 */
  templateId?: string
  /** 成片标题：优先入参标题，其次模型规划标题，方便最近记录列表直接展示。 */
  title?: string
  /** 预览视频的实测宽度（px）；尚未渲染预览时缺省。 */
  previewWidth?: number
  /** 预览视频的实测高度（px）；尚未渲染预览时缺省。 */
  previewHeight?: number
  /** 预览视频的实测时长（秒）；尚未渲染预览时缺省。 */
  previewDurationSec?: number
  /** 当前阶段的中文名，供记录列表与断点恢复直接展示。 */
  phaseLabel?: string
  /**
   * 终态只从关联的后台 job 派生（见 aipddcut-job-state.ts：job 是单一真相）；
   * 运行中由生产者推进阶段，字段名与取值保持不变，panel 读取无需改动。
   */
  status: 'running' | 'done' | 'failed' | 'cancelled'
  /** 同上：终态阶段跟随 job，运行中阶段由生产者推进。 */
  phase: 'planning' | 'assembling' | 'preview' | 'launching' | 'done' | 'failed' | 'cancelled'
  readonly createdAt: string
  updatedAt: string
  readonly input: AutomationInput
  plan: AutomationPlan | null
  progress: AutomationProgress
  projectId: string
  draftDir: string
  installed: SaveDraftResult['installed']
  installError: string
  previewPath: string
  editorLaunch: DetectedEditor | null
  warnings: string[]
  error: string
  log: string[]
}
