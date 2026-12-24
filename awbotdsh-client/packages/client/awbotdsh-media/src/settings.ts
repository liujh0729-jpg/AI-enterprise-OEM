import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { STAGE_DURATION_RANGE, STAGE_FOCAL_RANGE, STAGE_FPS_OPTIONS } from './contract/stage.ts'
import { SETTINGS_SCHEMA_VERSION, VIDEO_RESOLUTIONS, type ArtifactSyncTargets, type DramaSettings, type VideoResolution } from './types.js'

/**
 * 3D 导演台默认值：与 `stage/domain/normalize.ts` 的 DEFAULT_TIMELINE / DEFAULT_CAMERA 对齐，
 * 保证设置缺省时导演台看到的初值与契约默认一致。
 */
const STAGE_DEFAULTS = {
  fps: 24,
  durationSeconds: 15,
  focalLength: 42,
  aspectRatio: '16:9',
} as const

export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function pluginRoot(): string {
  return join(dshHome(), 'awbotdsh-media')
}

export function settingsFile(): string {
  return join(pluginRoot(), 'settings.json')
}

/**
 * 读取 settings.json：保留已知字段，忽略未知字段。
 *
 * 没有版本字段的旧文件按版本 0（裸对象）读取，由 `normalizeSettings` 逐项补默认值完成迁移；
 * `schemaVersion` 高于当前版本时只提示版本较新，仍然按已知字段读取：
 * 设置页必须能打开，未知字段在下次保存时被丢弃（它们本就不属于当前版本）。
 * @param raw - 解析后的 settings.json。
 * @returns 设置正文与本轮读取的提示。
 */
export function settingsBodyOf(raw: unknown): { doc: Record<string, unknown>; warnings: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('settings.json 顶层必须是 JSON 对象')
  const doc = raw as Record<string, unknown>
  const version = doc.schemaVersion
  const warnings: string[] = []
  if (version === undefined) return { doc, warnings }
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    warnings.push(`settings.json 的 schemaVersion 非法（${JSON.stringify(version)}），已按已知字段读取并忽略它；当前最高支持 ${String(SETTINGS_SCHEMA_VERSION)}`)
    return { doc, warnings }
  }
  if (version > SETTINGS_SCHEMA_VERSION) {
    warnings.push(
      `settings.json 的 schemaVersion 为 ${String(version)}，比当前插件支持的 ${String(SETTINGS_SCHEMA_VERSION)} 新：`
      + '已按已知字段读取，未知字段会在下次保存时被丢弃；升级创作插件后可完整使用新配置',
    )
  }
  return { doc, warnings }
}

export function defaultSettings(): DramaSettings {
  return {
    appearance: 'follow',
    workspaceDir: join(pluginRoot(), 'projects'),
    aipddcutDir: '',
    textSelection: null,
    repairSelection: null,
    visionSelection: null,
    musicModel: '',
    embeddingModel: '',
    embeddingDimension: 0,
    enhanceModel: '',
    model3dModel: '',
    aspectRatio: '9:16',
    videoResolution: '720p',
    stageFps: STAGE_DEFAULTS.fps,
    stageDurationSeconds: STAGE_DEFAULTS.durationSeconds,
    stageFocalLength: STAGE_DEFAULTS.focalLength,
    stageAspectRatio: STAGE_DEFAULTS.aspectRatio,
    targetEpisodes: 12,
    targetBeats: 18,
    embedUrl: '',
    imageModel: '',
    videoModel: '',
    ttsModel: '',
    ttsVoice: 'alloy',
    mediaConcurrency: 2,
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

/** Read a stored setting as text; non-scalar JSON values have no text form and read as empty. */
function cleanText(value: unknown, max: number): string {
  const text = typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
  return text.replace(/\s+/g, ' ').trim().slice(0, max)
}

function cleanCount(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.round(parsed)))
}

function cleanRatio(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  return ['9:16', '16:9', '1:1', '4:3', '3:4', '4:5', '21:9'].includes(text) ? text : '9:16'
}

/** 视频分辨率只认两档；缺省或非法时沿用已有配置（默认 720p），不把空值带进生成。 */
function cleanVideoResolution(value: unknown, fallback: VideoResolution): VideoResolution {
  const text = typeof value === 'string' ? value.trim() : ''
  return (VIDEO_RESOLUTIONS as readonly string[]).includes(text) ? text as VideoResolution : fallback
}

/** 导演台帧率只认 24/25/30；缺省或非法时回退默认。 */
function cleanStageFps(value: unknown): number {
  const parsed = Number(value)
  return (STAGE_FPS_OPTIONS as readonly number[]).includes(parsed) ? parsed : STAGE_DEFAULTS.fps
}

/** 导演台时长：取整并钳在 1–60 秒；非数字回退默认。 */
function cleanStageDuration(value: unknown): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return STAGE_DEFAULTS.durationSeconds
  return Math.min(STAGE_DURATION_RANGE.max, Math.max(STAGE_DURATION_RANGE.min, Math.round(parsed)))
}

/** 导演台焦距：钳在 18–120 mm；非数字回退默认。 */
function cleanStageFocal(value: unknown): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return STAGE_DEFAULTS.focalLength
  return Math.min(STAGE_FOCAL_RANGE.max, Math.max(STAGE_FOCAL_RANGE.min, Math.round(parsed)))
}

/** 画幅：`W:H` 或 `custom:W:H`，宽高为正数；其它回退默认。 */
function cleanStageAspect(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  const match = /^(?:custom:)?(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/u.exec(text)
  if (!match || Number(match[1]) <= 0 || Number(match[2]) <= 0) return STAGE_DEFAULTS.aspectRatio
  return text.slice(0, 20)
}


export function normalizeSettings(raw: unknown, base: DramaSettings = defaultSettings()): DramaSettings {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const selection = input.textSelection && typeof input.textSelection === 'object'
    ? input.textSelection as Record<string, unknown>
    : null
  const provider = cleanText(selection?.provider, 200)
  const model = cleanText(selection?.model, 200)
  const repair = input.repairSelection && typeof input.repairSelection === 'object'
    ? input.repairSelection as Record<string, unknown>
    : null
  const repairProvider = cleanText(repair?.provider, 200)
  const repairModel = cleanText(repair?.model, 200)
  const vision = input.visionSelection && typeof input.visionSelection === 'object'
    ? input.visionSelection as Record<string, unknown>
    : null
  const visionProvider = cleanText(vision?.provider, 200)
  const visionModel = cleanText(vision?.model, 200)
  const workspace = (typeof input.workspaceDir === 'string' && input.workspaceDir ? input.workspaceDir : base.workspaceDir).trim()
  const drafts = (typeof input.aipddcutDir === 'string' ? input.aipddcutDir : base.aipddcutDir).trim()
  const dimension = Number(input.embeddingDimension)
  return {
    appearance: input.appearance === 'light' || input.appearance === 'dark' || input.appearance === 'follow' ? input.appearance : base.appearance,
    workspaceDir: workspace || base.workspaceDir,
    aipddcutDir: drafts,
    textSelection: provider && model ? { provider, model } : null,
    repairSelection: repairProvider && repairModel ? { provider: repairProvider, model: repairModel } : null,
    visionSelection: visionModel ? { provider: visionProvider, model: visionModel } : null,
    musicModel: cleanText(input.musicModel ?? base.musicModel, 200),
    embeddingModel: cleanText(input.embeddingModel ?? base.embeddingModel, 200),
    embeddingDimension: Number.isFinite(dimension) && dimension > 0 ? Math.min(8192, Math.round(dimension)) : base.embeddingDimension,
    enhanceModel: cleanText(input.enhanceModel ?? base.enhanceModel, 200),
    model3dModel: cleanText(input.model3dModel ?? base.model3dModel, 200),
    aspectRatio: cleanRatio(input.aspectRatio ?? base.aspectRatio),
    videoResolution: cleanVideoResolution(input.videoResolution, base.videoResolution),
    stageFps: cleanStageFps(input.stageFps ?? base.stageFps),
    stageDurationSeconds: cleanStageDuration(input.stageDurationSeconds ?? base.stageDurationSeconds),
    stageFocalLength: cleanStageFocal(input.stageFocalLength ?? base.stageFocalLength),
    stageAspectRatio: cleanStageAspect(input.stageAspectRatio ?? base.stageAspectRatio),
    targetEpisodes: cleanCount(input.targetEpisodes, 1, 200, base.targetEpisodes),
    targetBeats: cleanCount(input.targetBeats, 4, 80, base.targetBeats),
    embedUrl: cleanText(input.embedUrl ?? base.embedUrl, 500),
    imageModel: cleanText(input.imageModel ?? base.imageModel, 200),
    videoModel: cleanText(input.videoModel ?? base.videoModel, 200),
    ttsModel: cleanText(input.ttsModel ?? base.ttsModel, 200),
    ttsVoice: cleanText(input.ttsVoice ?? base.ttsVoice, 100) || 'alloy',
    mediaConcurrency: cleanCount(input.mediaConcurrency, 1, 8, base.mediaConcurrency),
    tosEnabled: input.tosEnabled === true,
    tosRegion: cleanText(input.tosRegion ?? base.tosRegion, 80) || 'cn-beijing',
    tosBucket: cleanText(input.tosBucket ?? base.tosBucket, 200),
    tosEndpoint: cleanText(input.tosEndpoint ?? base.tosEndpoint, 500),
    tosPrefix: cleanText(input.tosPrefix ?? base.tosPrefix, 200) || 'drama/',
    tosPublicBaseUrl: cleanText(input.tosPublicBaseUrl ?? base.tosPublicBaseUrl, 500),
    tosUseForVideoFrame: input.tosUseForVideoFrame !== false,
    assetChannel: input.assetChannel === 'aliyun' || input.assetChannel === 'tencent' || input.assetChannel === 'tos' ? input.assetChannel : 'local',
    assetPublicBaseUrl: cleanText(input.assetPublicBaseUrl ?? base.assetPublicBaseUrl, 500),
    aliyunOssRegion: cleanText(input.aliyunOssRegion ?? base.aliyunOssRegion, 80) || 'cn-hangzhou',
    aliyunOssBucket: cleanText(input.aliyunOssBucket ?? base.aliyunOssBucket, 200),
    aliyunOssEndpoint: cleanText(input.aliyunOssEndpoint ?? base.aliyunOssEndpoint, 500),
    aliyunOssPrefix: cleanText(input.aliyunOssPrefix ?? base.aliyunOssPrefix, 200) || 'drama-assets/',
    tencentCosRegion: cleanText(input.tencentCosRegion ?? base.tencentCosRegion, 80) || 'ap-guangzhou',
    tencentCosBucket: cleanText(input.tencentCosBucket ?? base.tencentCosBucket, 200),
    tencentCosPrefix: cleanText(input.tencentCosPrefix ?? base.tencentCosPrefix, 200) || 'drama-assets/',
    artifactSync: cleanArtifactSync(input.artifactSync, base.artifactSync),
  }
}

/** 同步目标只认显式布尔值；缺省或非法时沿用已有配置，避免一次坏请求把所有目标关掉。 */
export function cleanArtifactSync(value: unknown, fallback: ArtifactSyncTargets): ArtifactSyncTargets {
  const input = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const pick = (key: keyof ArtifactSyncTargets): boolean =>
    typeof input[key] === 'boolean' ? input[key] : fallback[key]
  return { project: pick('project'), local: pick('local'), cloud: pick('cloud') }
}

/**
 * 读取设置并做增量迁移。
 *
 * 文件缺失或 JSON 损坏时按默认值启动（插件初始化不能因此失败）；版本字段非法或
 * 高于当前版本时也照常读取已知字段，只在 `warnings` 里说明，保证设置页始终能打开。
 * @returns 规范化后的设置与读取提示。
 */
export async function loadSettingsReport(): Promise<{ settings: DramaSettings; warnings: string[] }> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(settingsFile(), 'utf8'))
  } catch {
    return { settings: defaultSettings(), warnings: [] }
  }
  const { doc, warnings } = settingsBodyOf(raw)
  return { settings: normalizeSettings(doc), warnings }
}

/** 只取设置值；需要展示版本提示的调用方用 `loadSettingsReport`。 */
export async function loadSettings(): Promise<DramaSettings> {
  return (await loadSettingsReport()).settings
}

/** 原子写入设置（临时文件 + 替换），并显式写入 `schemaVersion`。 */
export async function saveSettings(next: DramaSettings): Promise<DramaSettings> {
  const clean = normalizeSettings(next)
  const file = settingsFile()
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  await writeFile(temp, JSON.stringify({ schemaVersion: SETTINGS_SCHEMA_VERSION, ...clean }, null, 2) + '\n', { mode: 0o600 })
  try {
    await rename(temp, file)
  } catch {
    await rm(file, { force: true })
    await rename(temp, file)
  }
  return clean
}
