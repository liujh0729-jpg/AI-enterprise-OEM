/**
 * 创作域设置：数据根统一在 `$DSH_HOME/awbotdsh-ecosystem/creations/`，首次读取时从旧创作插件
 * （`$DSH_HOME/awbotdsh-media/settings.json`）只读导入一次，旧文件原样保留。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/settings
 */
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dshHome, pluginRoot } from '../settings.ts'
import { writeJsonFile } from '../shared/json-store.ts'

export interface CreationModelSelection {
  provider: string
  model: string
}

/** 生成产物归档目标：影视项目资产库 / 本地数字资产管理 / 云数字资产管理。 */
export interface CreationArtifactSync {
  project: boolean
  local: boolean
  cloud: boolean
}

/**
 * 创作设置：与旧创作插件 `awbotdsh-media` 的 `DramaSettings` 字段一一对应，
 * 从旧 `settings.json` 只读导入时不丢用户配置。
 */
export interface CreationSettings {
  appearance: 'follow' | 'light' | 'dark'
  /** 创作工作区根：项目、产物与素材都在其下。 */
  workspaceDir: string
  /** 剪辑草稿根；空串表示默认 `$DSH_HOME/awbotdsh-aipddcut`。 */
  aipddcutDir: string
  textSelection: CreationModelSelection | null
  /** 分镜自检/修复、单段重写用的可选文本模型；null 表示沿用 textSelection。 */
  repairSelection: CreationModelSelection | null
  /** 视觉模型默认；null 表示从目录回落。 */
  visionSelection: CreationModelSelection | null
  imageModel: string
  videoModel: string
  musicModel: string
  embeddingModel: string
  /** 向量维度；0 表示未配置。 */
  embeddingDimension: number
  enhanceModel: string
  model3dModel: string
  ttsModel: string
  ttsVoice: string
  aspectRatio: string
  videoResolution: '720p' | '1080p'
  /** 3D 导演台默认帧率（24/25/30）。 */
  stageFps: number
  /** 3D 导演台默认时长（秒，1–60）。 */
  stageDurationSeconds: number
  /** 3D 导演台默认焦距（毫米，18–120）。 */
  stageFocalLength: number
  /** 3D 导演台默认画幅（`W:H` 或 `custom:W:H`）。 */
  stageAspectRatio: string
  mediaConcurrency: number
  targetEpisodes: number
  targetBeats: number
  embedUrl: string
  tosEnabled: boolean
  tosRegion: string
  tosBucket: string
  tosEndpoint: string
  tosPrefix: string
  tosPublicBaseUrl: string
  tosUseForVideoFrame: boolean
  /** 资产库外链通道：本地直连或对象存储。 */
  assetChannel: 'local' | 'aliyun' | 'tencent' | 'tos'
  /** 本地直连外链的公开基址。 */
  assetPublicBaseUrl: string
  aliyunOssRegion: string
  aliyunOssBucket: string
  aliyunOssEndpoint: string
  aliyunOssPrefix: string
  tencentCosRegion: string
  tencentCosBucket: string
  tencentCosPrefix: string
  /** 生成产物自动同步到哪些资产库；默认全开。 */
  artifactSync: CreationArtifactSync
}

/** 创作设置文件的 schema 版本；只增不减，高于当前版本的文件拒绝写入以免旧代码覆盖新配置。 */
export const CREATION_SETTINGS_SCHEMA_VERSION = 1

export const ASPECT_RATIOS: readonly string[] = ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9']
export const VIDEO_RESOLUTIONS: readonly string[] = ['720p', '1080p']
export const STAGE_FPS_OPTIONS: readonly number[] = [24, 25, 30]
export const ASSET_CHANNELS: readonly string[] = ['local', 'aliyun', 'tencent', 'tos']

/** 旧创作插件的数据目录名（只读导入源，永不删除）。 */
export const LEGACY_CREATION_DIR = 'awbotdsh-media'

/** 创作域数据根：`$DSH_HOME/awbotdsh-ecosystem/creations`。 */
export function creationRoot(): string {
  return join(pluginRoot(), 'creations')
}

export function creationSettingsFile(): string {
  return join(creationRoot(), 'settings.json')
}

export function creationProjectsDir(): string {
  return join(creationRoot(), 'projects')
}

/** 旧创作插件的设置文件路径（只读）。 */
export function legacyCreationSettingsFile(): string {
  return join(dshHome(), LEGACY_CREATION_DIR, 'settings.json')
}

export function defaultCreationSettings(): CreationSettings {
  return {
    appearance: 'follow',
    workspaceDir: creationProjectsDir(),
    aipddcutDir: '',
    textSelection: null,
    repairSelection: null,
    visionSelection: null,
    imageModel: '',
    videoModel: '',
    musicModel: '',
    embeddingModel: '',
    embeddingDimension: 0,
    enhanceModel: '',
    model3dModel: '',
    ttsModel: '',
    ttsVoice: 'alloy',
    aspectRatio: '9:16',
    videoResolution: '720p',
    stageFps: 24,
    stageDurationSeconds: 15,
    stageFocalLength: 42,
    stageAspectRatio: '16:9',
    mediaConcurrency: 2,
    targetEpisodes: 12,
    targetBeats: 18,
    embedUrl: '',
    tosEnabled: false,
    tosRegion: 'cn-beijing',
    tosBucket: '',
    tosEndpoint: '',
    tosPrefix: 'drama/',
    tosPublicBaseUrl: '',
    tosUseForVideoFrame: true,
    assetChannel: 'local',
    assetPublicBaseUrl: '',
    aliyunOssRegion: 'cn-hangzhou',
    aliyunOssBucket: '',
    aliyunOssEndpoint: '',
    aliyunOssPrefix: 'drama-assets/',
    tencentCosRegion: 'ap-guangzhou',
    tencentCosBucket: '',
    tencentCosPrefix: 'drama-assets/',
    artifactSync: { project: true, local: true, cloud: true },
  }
}

function textOf(value: unknown, max = 200): string {
  if (typeof value === 'string') return value.trim().slice(0, max)
  if (typeof value === 'number' && Number.isFinite(value)) return String(value).slice(0, max)
  return ''
}

function selectionOf(value: unknown): CreationModelSelection | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const provider = textOf(row.provider)
  const model = textOf(row.model)
  return provider && model ? { provider, model } : null
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Math.round(Number(value))
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function boolOf(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** 画幅：`W:H` 或 `custom:W:H`，宽高为正数；其它回退 fallback。 */
function stageAspectOf(value: unknown, fallback: string): string {
  const text = textOf(value, 20)
  const match = /^(?:custom:)?(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/u.exec(text)
  if (!match || Number(match[1]) <= 0 || Number(match[2]) <= 0) return fallback
  return text
}

function artifactSyncOf(value: unknown, fallback: CreationArtifactSync): CreationArtifactSync {
  const input = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  return {
    project: boolOf(input.project, fallback.project),
    local: boolOf(input.local, fallback.local),
    cloud: boolOf(input.cloud, fallback.cloud),
  }
}

/** 结构性校验与默认值补齐；未知字段被忽略，非法值回落到 base。 */
export function normalizeCreationSettings(raw: unknown, base: CreationSettings = defaultCreationSettings()): CreationSettings {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const appearance = input.appearance === 'light' || input.appearance === 'dark' || input.appearance === 'follow'
    ? input.appearance
    : base.appearance
  const workspaceDir = textOf(input.workspaceDir, 1000) || base.workspaceDir
  const aspectRatio = textOf(input.aspectRatio)
  const videoResolution = textOf(input.videoResolution)
  const stageFps = Math.round(Number(input.stageFps))
  const assetChannel = textOf(input.assetChannel)
  const embeddingDimension = Math.round(Number(input.embeddingDimension))
  return {
    appearance,
    workspaceDir,
    aipddcutDir: textOf(input.aipddcutDir, 1000),
    textSelection: input.textSelection === undefined ? null : selectionOf(input.textSelection),
    repairSelection: input.repairSelection === undefined
      ? (base.repairSelection ?? null)
      : selectionOf(input.repairSelection),
    visionSelection: input.visionSelection === undefined
      ? (base.visionSelection ?? null)
      : selectionOf(input.visionSelection),
    imageModel: textOf(input.imageModel ?? base.imageModel),
    videoModel: textOf(input.videoModel ?? base.videoModel),
    musicModel: textOf(input.musicModel ?? base.musicModel),
    embeddingModel: textOf(input.embeddingModel ?? base.embeddingModel),
    embeddingDimension: Number.isFinite(embeddingDimension) && embeddingDimension > 0
      ? Math.min(8192, embeddingDimension)
      : base.embeddingDimension,
    enhanceModel: textOf(input.enhanceModel ?? base.enhanceModel),
    model3dModel: textOf(input.model3dModel ?? base.model3dModel),
    ttsModel: textOf(input.ttsModel ?? base.ttsModel),
    ttsVoice: textOf(input.ttsVoice ?? base.ttsVoice) || 'alloy',
    aspectRatio: ASPECT_RATIOS.includes(aspectRatio) ? aspectRatio : base.aspectRatio,
    videoResolution: VIDEO_RESOLUTIONS.includes(videoResolution)
      ? videoResolution as '720p' | '1080p'
      : base.videoResolution,
    stageFps: STAGE_FPS_OPTIONS.includes(stageFps) ? stageFps : base.stageFps,
    stageDurationSeconds: clampInt(input.stageDurationSeconds ?? base.stageDurationSeconds, 1, 60, base.stageDurationSeconds),
    stageFocalLength: clampInt(input.stageFocalLength ?? base.stageFocalLength, 18, 120, base.stageFocalLength),
    stageAspectRatio: stageAspectOf(input.stageAspectRatio ?? base.stageAspectRatio, base.stageAspectRatio),
    mediaConcurrency: clampInt(input.mediaConcurrency ?? base.mediaConcurrency, 1, 8, base.mediaConcurrency),
    targetEpisodes: clampInt(input.targetEpisodes ?? base.targetEpisodes, 1, 200, base.targetEpisodes),
    targetBeats: clampInt(input.targetBeats ?? base.targetBeats, 4, 80, base.targetBeats),
    embedUrl: textOf(input.embedUrl ?? base.embedUrl, 500),
    tosEnabled: boolOf(input.tosEnabled, base.tosEnabled),
    tosRegion: textOf(input.tosRegion ?? base.tosRegion, 80) || 'cn-beijing',
    tosBucket: textOf(input.tosBucket ?? base.tosBucket),
    tosEndpoint: textOf(input.tosEndpoint ?? base.tosEndpoint, 500),
    tosPrefix: textOf(input.tosPrefix ?? base.tosPrefix, 200) || 'drama/',
    tosPublicBaseUrl: textOf(input.tosPublicBaseUrl ?? base.tosPublicBaseUrl, 500),
    tosUseForVideoFrame: boolOf(input.tosUseForVideoFrame, base.tosUseForVideoFrame),
    assetChannel: ASSET_CHANNELS.includes(assetChannel) ? assetChannel as CreationSettings['assetChannel'] : base.assetChannel,
    assetPublicBaseUrl: textOf(input.assetPublicBaseUrl ?? base.assetPublicBaseUrl, 500),
    aliyunOssRegion: textOf(input.aliyunOssRegion ?? base.aliyunOssRegion, 80) || 'cn-hangzhou',
    aliyunOssBucket: textOf(input.aliyunOssBucket ?? base.aliyunOssBucket),
    aliyunOssEndpoint: textOf(input.aliyunOssEndpoint ?? base.aliyunOssEndpoint, 500),
    aliyunOssPrefix: textOf(input.aliyunOssPrefix ?? base.aliyunOssPrefix, 200) || 'drama-assets/',
    tencentCosRegion: textOf(input.tencentCosRegion ?? base.tencentCosRegion, 80) || 'ap-guangzhou',
    tencentCosBucket: textOf(input.tencentCosBucket ?? base.tencentCosBucket),
    tencentCosPrefix: textOf(input.tencentCosPrefix ?? base.tencentCosPrefix, 200) || 'drama-assets/',
    artifactSync: artifactSyncOf(input.artifactSync, base.artifactSync),
  }
}

/**
 * 校验设置文件声明的 `schemaVersion`：缺失按旧版 0，非法或高于当前版本时返回提示文本
 * （读取仍继续，未知字段在保存时丢弃；与旧创作插件 `settingsBodyOf` 语义一致）。
 */
function settingsVersionWarning(doc: Record<string, unknown>, label: string): string {
  const version = doc.schemaVersion
  if (version === undefined) return ''
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    return `${label} 的 schemaVersion 非法（${JSON.stringify(version)}），已按已知字段读取并忽略它；当前最高支持 ${String(CREATION_SETTINGS_SCHEMA_VERSION)}`
  }
  if (version > CREATION_SETTINGS_SCHEMA_VERSION) {
    return `${label} 的 schemaVersion 为 ${String(version)}，比当前插件支持的 ${String(CREATION_SETTINGS_SCHEMA_VERSION)} 新：`
      + '已按已知字段读取，未知字段会在下次保存时被丢弃'
  }
  return ''
}

/** 把设置连同 schemaVersion 原子写入设置文件。 */
async function writeSettingsFile(file: string, settings: CreationSettings): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeJsonFile(file, { schemaVersion: CREATION_SETTINGS_SCHEMA_VERSION, ...settings })
}

export interface LegacyCreationImport {
  imported: boolean
  from: string
  to: string
  reason?: string
}

/**
 * 首次启动时从旧创作插件的 settings.json 只读导入设置，改写为新数据根下的设置文件。
 * 旧文件不删除也不修改；新文件已存在时直接跳过。
 * @returns 是否导入、来源路径与原因。
 */
export async function migrateLegacyCreationSettings(): Promise<LegacyCreationImport> {
  const from = legacyCreationSettingsFile()
  const to = creationSettingsFile()
  try {
    await readFile(to, 'utf8')
    return { imported: false, from, to, reason: 'already-exists' }
  } catch { /* 新设置文件不存在：继续尝试导入。 */ }
  let raw: string
  try {
    raw = await readFile(from, 'utf8')
  } catch {
    return { imported: false, from, to, reason: 'no-legacy' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { imported: false, from, to, reason: 'invalid-legacy-json' }
  }
  const normalized = normalizeCreationSettings(parsed)
  await writeSettingsFile(to, normalized)
  return { imported: true, from, to }
}

export interface LoadedCreationSettings {
  settings: CreationSettings
  warnings: string[]
  importedFromLegacy: boolean
  /** 现有设置文件损坏（无法解析）：读取按默认值，但保存会拒绝以免覆盖原文件。 */
  corrupt?: boolean
}

/** 读取设置：不存在则先尝试从旧插件导入，再退回默认值并落盘；损坏时给提示而不覆盖。 */
export async function loadCreationSettings(): Promise<LoadedCreationSettings> {
  const file = creationSettingsFile()
  const warnings: string[] = []
  let importedFromLegacy = false
  let raw: string | null = null
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    const legacy = await migrateLegacyCreationSettings()
    importedFromLegacy = legacy.imported
    if (legacy.reason === 'invalid-legacy-json') {
      warnings.push(`旧创作设置文件不是合法 JSON，已忽略：${legacy.from}`)
    }
    if (legacy.imported) {
      try {
        raw = await readFile(file, 'utf8')
      } catch {
        raw = null
      }
    }
  }
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('顶层必须是 JSON 对象')
      }
      const versionWarning = settingsVersionWarning(parsed as Record<string, unknown>, '创作设置文件')
      if (versionWarning) warnings.push(versionWarning)
      return { settings: normalizeCreationSettings(parsed), warnings, importedFromLegacy, corrupt: false }
    } catch {
      warnings.push(`创作设置文件损坏，已按默认值读取（未覆盖原文件）：${file}`)
      return { settings: defaultCreationSettings(), warnings, importedFromLegacy, corrupt: true }
    }
  }
  const defaults = defaultCreationSettings()
  await writeSettingsFile(file, defaults)
  return { settings: defaults, warnings, importedFromLegacy, corrupt: false }
}

/** 合并补丁并保存；只接受已知字段，非法值回落当前值。 */
export async function saveCreationSettings(patch: unknown): Promise<CreationSettings> {
  const loaded = await loadCreationSettings()
  if (loaded.corrupt === true) {
    throw new Error(`创作设置文件损坏，已拒绝保存以免覆盖原文件：${creationSettingsFile()}。请先修复或删除该文件后重试`)
  }
  const current = loaded.settings
  const input = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch as Record<string, unknown> : {}
  const merged: Record<string, unknown> = { ...current }
  for (const key of Object.keys(current)) {
    if (key in input) merged[key] = input[key]
  }
  const next = normalizeCreationSettings(merged, current)
  await writeSettingsFile(creationSettingsFile(), next)
  return next
}
