/**
 * 持久化文档的 schema 版本（架构 §5.4：每个 JSON 文档带 `schemaVersion`，写入原子替换）。
 *
 * 版本只增不减：读取时从文档声明的版本逐级迁移到当前版本（见 `store.ts` / `settings.ts`
 * 的迁移函数），高于当前版本的数据直接拒绝，避免旧插件用默认值覆盖新文档。
 * 没有 `schemaVersion` 的历史文档一律视为版本 0（project 的 `version: 2` 时代、画布的裸坐标表、
 * 节点配置的裸三层表、设置的裸对象）；当前版本 1 与 `contract/project.ts#SCHEMA_VERSION` 对齐。
 * 画布从 2 起在信封里带可选 `edges`（`[[from, to], ...]`）；版本 0/1 没有该字段，
 * 读取时返回 `edges: null`，由面板沿用内置主链默认边。
 */
export const PROJECT_SCHEMA_VERSION = 1
export const CANVAS_SCHEMA_VERSION = 2
export const CONFIGS_SCHEMA_VERSION = 1
export const SETTINGS_SCHEMA_VERSION = 1

export type ProjectSchemaVersion = typeof PROJECT_SCHEMA_VERSION

export interface TextSelection {
  provider: string
  model: string
  reasoningEffort?: unknown
}

export type StageStatus = 'pending' | 'running' | 'done' | 'failed' | 'blocked'

export interface ProjectStages {
  ingest: StageStatus
  episodes: StageStatus
  plan: StageStatus
  prompts: StageStatus
  media: StageStatus
  compose: StageStatus
  export: StageStatus
}

export interface EpisodeStages {
  story: StageStatus
  script: StageStatus
  media: StageStatus
  compose: StageStatus
}

export interface DialogueLine {
  speaker: string
  text: string
}

/**
 * 产物绑定：Beat / 角色 / 场景 对候选组与主选的引用。
 *
 * 只保存 `groupId` 与 `primaryArtifactId`，绝不保存文件路径（docs/ARCHITECTURE.md §4.3）；
 * 产物本身由 `ArtifactStore`/`ArtifactGroup` 提供，`primaryArtifactId` 缺省时取候选组当前主选。
 */
export interface ArtifactBinding {
  groupId: string
  primaryArtifactId?: string
}

/** Beat 的槽位绑定；槽位与契约 `ArtifactSlot` 的前三项目前对应。 */
export interface BeatBindings {
  firstFrame?: ArtifactBinding
  video?: ArtifactBinding
  audio?: ArtifactBinding
}

export interface Beat {
  /**
   * Beat 稳定身份。重排 / 删除 / 批量写回后保持不变，`index` 只表示集内顺序。
   * 旧项目加载时由 store 补齐并回写；程序内新建的 Beat 可以缺省，写盘前补齐。
   */
  beatId?: string
  index: number
  title: string
  scene: string
  characters: string[]
  action: string
  dialogue: DialogueLine[]
  narration: string
  imagePrompt: string
  videoPrompt: string
  durationSec: number
  /**
   * 槽位绑定：只存候选组与主选 id，产物路径由 `ArtifactStore` 解析。
   * `frameFile` / `videoFile` / `audioFile` 继续存在，作为主产物路径的镜像（读旧写新）。
   */
  bindings?: BeatBindings
  frameFile?: string
  videoFile?: string
  audioFile?: string
  /** 首帧实际像素宽度；生成后从文件头回读，旧数据可缺省。 */
  frameWidth?: number
  /** 首帧实际像素高度；生成后从文件头回读，旧数据可缺省。 */
  frameHeight?: number
  /** 视频片段实际像素宽度；生成后由 ffprobe 回读，旧数据可缺省。 */
  videoWidth?: number
  /** 视频片段实际像素高度；生成后由 ffprobe 回读，旧数据可缺省。 */
  videoHeight?: number
}

export interface BibleCharacter {
  name: string
  role: string
  age: string
  appearance: string
  personality: string
}

export interface IngestBible {
  title: string
  logline: string
  genre: string
  setting: string
  characters: BibleCharacter[]
  chapters: Array<{ title: string; summary: string }>
}

export interface ChapterMeta {
  index: number
  title: string
  start: number
  end: number
}

export interface CharacterCard {
  name: string
  aliases: string[]
  role: string
  age: string
  appearance: string
  personality: string
  facePrompt: string
  portraitPrompt: string
  voiceHint: string
  /** 定妆照绑定（候选组 + 主选）；产物路径由 `ArtifactStore` 解析。 */
  portraitBinding?: ArtifactBinding
  /**
   * 定妆照路径镜像：绑定写入时镜像主产物路径，旧项目只有该字段也能正常读取。
   * 首帧/视频/音频同理，见 `Beat.frameFile`。
   */
  portraitFile?: string
  /** 定妆照实际像素宽度；生成后从文件头回读，旧数据可缺省。 */
  width?: number
  /** 定妆照实际像素高度；生成后从文件头回读，旧数据可缺省。 */
  height?: number
}

export interface SceneCard {
  name: string
  description: string
  imagePrompt: string
  reversePrompt: string
  /** 场景图绑定（候选组 + 主选）；产物路径由 `ArtifactStore` 解析。 */
  imageBinding?: ArtifactBinding
  /** 场景图路径镜像；旧项目只有该字段也能正常读取。 */
  imageFile?: string
  /** 场景图实际像素宽度；生成后从文件头回读，旧数据可缺省。 */
  width?: number
  /** 场景图实际像素高度；生成后从文件头回读，旧数据可缺省。 */
  height?: number
}

export interface PropCard {
  name: string
  description: string
}

/**
 * 白模 / Previz 视频资产：用户从本机导入的参考视频，复制到项目 `white-model/` 目录后按记录引用。
 * 服务端只做导入与列表，不做 3D 渲染；渲染/合成由后续面板或外部工具消费这些文件。
 */
export interface WhiteModelAsset {
  id: string
  name: string
  /** 项目内相对路径（`white-model/<文件名>`），通过 `/drama-media/<projectId>/<file>` 预览。 */
  file: string
  createdAt: string
  /** 导入时的本机绝对路径，便于溯源；文件内容以项目内副本为准。 */
  sourcePath?: string
  note?: string
}

/**
 * 通用节点产物：任一画布节点上报的素材文件，落在项目 `node-assets/<nodeId>/` 下。
 * 只记录项目内相对路径，预览走 `/drama-media/<projectId>/<file>`；不新建第二套存储。
 */
export interface NodeAssetEntry {
  id: string
  /** 上传时的原始文件名（已清洗），仅用于展示。 */
  name: string
  /** 项目内相对路径（`node-assets/<nodeId>/<存储名>`）。 */
  file: string
  bytes: number
  createdAt: string
}

/** Beat 上下文里的一句台词；结构跟随 `DialogueLine`，单独命名便于节点接口引用。 */
export interface BeatContextDialogue {
  speaker: string
  text: string
}

/**
 * 通用节点接口：单个 Beat 的可编辑上下文（镜头上下文节点的最小读模型）。
 * `timeOfDay` / `props` 不属于既有 `Beat` 模型，作为附加键随 beat 一起持久化。
 */
export interface BeatContext {
  projectId: string
  episode: number
  beat: number
  /** Beat 稳定身份；加载时已补齐，读模型里总存在（缺失时为空串）。 */
  beatId: string
  episodeTitle: string
  title: string
  scene: string
  timeOfDay: string
  dialogue: BeatContextDialogue[]
  narration: string
  imagePrompt: string
  videoPrompt: string
  durationSec: number
  characters: string[]
  props: string[]
  /** 槽位绑定（候选组 + 主选）；旧项目为空对象。 */
  bindings: BeatBindings
  /** 主产物路径镜像：仅当 Beat 上存在对应路径时出现。 */
  frameFile?: string
  videoFile?: string
  audioFile?: string
  /** 由项目人物卡派生的身份提示（姓名/角色/外形），只读。 */
  identityHints: string[]
  updatedAt: string
}

/** `beat-context` 更新允许的字段；未出现的键保持原值。 */
export interface BeatContextPatch {
  title?: string
  scene?: string
  timeOfDay?: string
  dialogue?: BeatContextDialogue[] | string
  narration?: string
  imagePrompt?: string
  videoPrompt?: string
  durationSec?: number
  characters?: string[] | string
  props?: string[] | string
  /**
   * 槽位绑定：值为 `{groupId, primaryArtifactId?}` 时写入并镜像主产物路径，
   * 值为 `null` 时清除该槽位（连同路径镜像）。
   */
  bindings?: Partial<Record<'firstFrame' | 'video' | 'audio', ArtifactBinding | null>>
}

export interface EpisodeState {
  index: number
  title: string
  summary: string
  hook: string
  keyEvents: string[]
  story: string
  storyFile?: string
  beats: Beat[]
  scriptFile?: string
  scriptMdFile?: string
  srtFile?: string
  finalFile?: string
  composeFile?: string
  enhancedFile?: string
  stages: EpisodeStages
  createdAt: string
  updatedAt: string
}

export interface ProjectState {
  /** 兼容字段：仍写 `version: 2`，供只认旧版本的读取器识别。 */
  version: 2
  /** 持久化 schema 版本；旧文档由 loadProject 迁移补齐并回写。 */
  schemaVersion: ProjectSchemaVersion
  /**
   * 乐观并发版本：每次成功写入递增；保存时与磁盘比较，落后即拒绝（避免 load→改→save 覆盖他人修改）。
   * 程序内构造的项目可以缺省，第一次写盘时补 1。
   */
  revision?: number
  id: string
  title: string
  createdAt: string
  updatedAt: string
  sourceFile: string
  sourceChars: number
  style: {
    aspectRatio: string
    targetEpisodes: number
    targetBeats: number
    genre: string
    tone: string
  }
  stages: ProjectStages
  bible: IngestBible | null
  chapters: ChapterMeta[]
  characters: CharacterCard[]
  scenes: SceneCard[]
  props: PropCard[]
  episodes: EpisodeState[]
  /**
   * Canvas layout revision. Version 3 stores only nodes the user added explicitly;
   * earlier versions persisted an auto-generated full layout and are cleared on load.
   */
  canvasLayoutVersion?: number
  /** Per-project prompt preset overrides keyed by preset key; defaults live in prompt-presets.ts. */
  prompts?: Record<string, string>
  /** 白模 / Previz 视频资产；旧项目缺省时由 loadProject 补空数组。 */
  whiteModels?: WhiteModelAsset[]
}

export type JobStatus = 'running' | 'done' | 'failed' | 'cancelled'

export interface JobProgress {
  done: number
  total: number
  label: string
}

/**
 * 宿主任务兼容记录（迁移期只读）。
 */
export interface CreationJob {
  id: string
  projectId: string
  type: string
  status: JobStatus
  createdAt: string
  updatedAt: string
  progress: JobProgress
  error?: string
  result?: unknown
  log: string[]
}

/**
 * 旧名别名：新代码使用 {@link CreationJob}；仅为兼容既有持久化文档保留。
 * @deprecated 旧名，新代码使用 CreationJob；仅为兼容既有持久化文档保留。
 */
export type Job = CreationJob

export type DramaAppearance = 'follow' | 'light' | 'dark'

/** 生成产物归档目标：影视项目资产库 / 本地数字资产管理 / 云数字资产管理。 */
export interface ArtifactSyncTargets {
  project: boolean
  local: boolean
  cloud: boolean
}

export type ArtifactSyncState = 'done' | 'skipped' | 'failed'

/** 单个产物在各目标的同步结果；messages 给出失败原因，界面原样展示。 */
export interface ArtifactSyncOutcome {
  project: ArtifactSyncState
  local: ArtifactSyncState
  cloud: ArtifactSyncState
  messages: string[]
}

/** 视频分辨率档位：只有两档，管道按显式值提交，不做跨供应商换算。 */
export type VideoResolution = '720p' | '1080p'

export const VIDEO_RESOLUTIONS: ReadonlyArray<VideoResolution> = ['720p', '1080p']

/** 视频分辨率创作默认：用户可见的显式 720p，不是管道里的隐式兜底。 */
export const DEFAULT_VIDEO_RESOLUTION: VideoResolution = '720p'

/**
 * 创作设置（持久化形状）。
 *
 * 仍是应用层与用例的设置输入形状；对外名称见 {@link CreationSettings}。
 */
export interface DramaSettings {
  appearance: DramaAppearance
  workspaceDir: string
  /** 剪辑项目与草稿的存储根；空串按 `$DSH_HOME/awbotdsh-aipddcut`。 */
  aipddcutDir: string
  textSelection: { provider: string; model: string } | null
  /** 分镜自检/修复、单段重写用的可选文本模型；null 表示沿用 textSelection。 */
  repairSelection: { provider: string; model: string } | null
  /** Vision-capable text model default; empty means fall back to the catalog. */
  visionSelection: { provider: string; model: string } | null
  /** Image-to-video/audio/music defaults beyond the image/video/TTS slots. */
  musicModel: string
  /** Embedding model default used by knowledge/retrieval features. */
  embeddingModel: string
  /** Embedding dimension; 0 means not configured. */
  embeddingDimension: number
  /** Super-resolution model chosen by the user; empty means no default. */
  enhanceModel: string
  /** 3D 生成模型（图片 → 3D）默认；空串表示继承「设置 → 模型 → 3D 模型」的分类默认。 */
  model3dModel: string
  aspectRatio: string
  /**
   * 视频分辨率默认（720p / 1080p），一键生产与未在节点里选分辨率的生成都用这个显式值。
   *
   * 管道不再代选档位：这里没有“未设置”，默认就是用户可见的 720p。
   */
  videoResolution: VideoResolution
  /** 3D 导演台默认帧率（24/25/30）；新建导演台与新建镜头的时间轴初值。 */
  stageFps: number
  /** 3D 导演台默认时长（秒，1–60）。 */
  stageDurationSeconds: number
  /** 3D 导演台默认焦距（毫米，18–120）。 */
  stageFocalLength: number
  /** 3D 导演台默认画幅（`W:H` 或 `custom:W:H`）。 */
  stageAspectRatio: string
  targetEpisodes: number
  targetBeats: number
  embedUrl: string
  imageModel: string
  videoModel: string
  ttsModel: string
  ttsVoice: string
  mediaConcurrency: number
  tosEnabled: boolean
  tosRegion: string
  tosBucket: string
  tosEndpoint: string
  tosPrefix: string
  tosPublicBaseUrl: string
  tosUseForVideoFrame: boolean
  /** 资产库外链通道：本地直连或对象存储。 */
  assetChannel: 'local' | 'aliyun' | 'tencent' | 'tos'
  /** 本地直连外链的公开基址，例如 http://[240e::1]:3080。 */
  assetPublicBaseUrl: string
  aliyunOssRegion: string
  aliyunOssBucket: string
  aliyunOssEndpoint: string
  aliyunOssPrefix: string
  tencentCosRegion: string
  tencentCosBucket: string
  tencentCosPrefix: string
  /** 生成产物自动同步到哪些资产库；默认全开，用户可逐项关闭。 */
  artifactSync: ArtifactSyncTargets
}

/** 内部主名：DramaSettings 的创作设置别名；新代码优先使用本名。 */
export type CreationSettings = DramaSettings

export interface MediaStatus {
  available: boolean
  backend: string
  detail: string
}

export interface CanvasPosition {
  x: number
  y: number
}

export type CanvasLayout = Record<string, CanvasPosition>

/** 画布连线：`[from, to]` 两个节点 id；持久化顺序即用户连线顺序。 */
export type CanvasEdge = readonly [string, string]

/** 边上限：超出部分在写入时丢弃，避免一条异常请求把文档撑爆。 */
export const CANVAS_EDGE_LIMIT = 200

export const PROJECT_STAGES: ReadonlyArray<keyof ProjectStages> = [
  'ingest',
  'episodes',
  'plan',
  'prompts',
  'media',
  'compose',
  'export',
]

export const EPISODE_STAGES: ReadonlyArray<keyof EpisodeStages> = ['story', 'script', 'media', 'compose']

export function defaultProjectStages(): ProjectStages {
  return {
    ingest: 'pending',
    episodes: 'pending',
    plan: 'pending',
    prompts: 'pending',
    media: 'pending',
    compose: 'pending',
    export: 'pending',
  }
}

export function defaultEpisodeStages(): EpisodeStages {
  return { story: 'pending', script: 'pending', media: 'pending', compose: 'pending' }
}

export function selectionOf(settings: DramaSettings, fallback: TextSelection | undefined): TextSelection | null {
  if (settings.textSelection?.provider && settings.textSelection.model) {
    return { provider: settings.textSelection.provider, model: settings.textSelection.model }
  }
  if (fallback && fallback.provider && fallback.model) {
    return {
      provider: fallback.provider,
      model: fallback.model,
      ...(fallback.reasoningEffort === undefined ? {} : { reasoningEffort: fallback.reasoningEffort }),
    }
  }
  return null
}

/**
 * 修复/重写步骤的模型：优先创作设置里的 repairSelection，
 * 其次是宿主/全局分类默认（`awbotdshModelDefaults` 的 repair，先于平台默认），
 * 最后回落到主文本模型选择。
 * @param settings - 创作设置。
 * @param main - 已解析的主文本模型选择。
 * @param global - 该分类的全局默认提交值；缺省表示没有全局默认。
 * @returns 修复步骤使用的模型选择。
 */
export function repairSelectionOf(settings: DramaSettings, main: TextSelection, global?: string): TextSelection {
  const repair = settings.repairSelection
  if (repair?.provider && repair.model) return { provider: repair.provider, model: repair.model }
  const inherited = (global ?? '').trim()
  if (inherited) {
    const bar = inherited.indexOf('|')
    if (bar > 0 && bar < inherited.length - 1) return { provider: inherited.slice(0, bar), model: inherited.slice(bar + 1) }
    return { provider: main.provider, model: inherited }
  }
  return main
}
