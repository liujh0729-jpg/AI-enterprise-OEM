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

export interface Beat {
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
  frameFile?: string
  videoFile?: string
  audioFile?: string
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
  portraitFile?: string
}

export interface SceneCard {
  name: string
  description: string
  imagePrompt: string
  reversePrompt: string
  imageFile?: string
}

export interface PropCard {
  name: string
  description: string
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
  version: 2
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
}

export type JobStatus = 'running' | 'done' | 'failed' | 'cancelled'

export interface JobProgress {
  done: number
  total: number
  label: string
}

export interface Job {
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

export interface DramaSettings {
  appearance: DramaAppearance
  workspaceDir: string
  /** 剪辑项目与草稿的存储根；空串按 `$DSH_HOME/awbotdsh-vectcut`。 */
  vectcutDir: string
  textSelection: { provider: string; model: string } | null
  aspectRatio: string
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
