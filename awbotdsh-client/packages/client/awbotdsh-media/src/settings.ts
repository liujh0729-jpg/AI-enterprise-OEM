import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { ArtifactSyncTargets, DramaSettings } from './types.js'

export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function pluginRoot(): string {
  return join(dshHome(), 'awbotdsh-media')
}

export function settingsFile(): string {
  return join(pluginRoot(), 'settings.json')
}

export function defaultSettings(): DramaSettings {
  return {
    appearance: 'follow',
    workspaceDir: join(pluginRoot(), 'projects'),
    vectcutDir: '',
    textSelection: null,
    aspectRatio: '9:16',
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


export function normalizeSettings(raw: unknown, base: DramaSettings = defaultSettings()): DramaSettings {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const selection = input.textSelection && typeof input.textSelection === 'object'
    ? input.textSelection as Record<string, unknown>
    : null
  const provider = cleanText(selection?.provider, 200)
  const model = cleanText(selection?.model, 200)
  const workspace = (typeof input.workspaceDir === 'string' && input.workspaceDir ? input.workspaceDir : base.workspaceDir).trim()
  const drafts = (typeof input.vectcutDir === 'string' ? input.vectcutDir : base.vectcutDir).trim()
  return {
    appearance: input.appearance === 'light' || input.appearance === 'dark' || input.appearance === 'follow' ? input.appearance : base.appearance,
    workspaceDir: workspace || base.workspaceDir,
    vectcutDir: drafts,
    textSelection: provider && model ? { provider, model } : null,
    aspectRatio: cleanRatio(input.aspectRatio ?? base.aspectRatio),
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
    typeof input[key] === 'boolean' ? input[key] as boolean : fallback[key]
  return { project: pick('project'), local: pick('local'), cloud: pick('cloud') }
}

export async function loadSettings(): Promise<DramaSettings> {
  try {
    const raw: unknown = JSON.parse(await readFile(settingsFile(), 'utf8'))
    return normalizeSettings(raw)
  } catch {
    return defaultSettings()
  }
}

export async function saveSettings(next: DramaSettings): Promise<DramaSettings> {
  const clean = normalizeSettings(next)
  await mkdir(dirname(settingsFile()), { recursive: true })
  await writeFile(settingsFile(), JSON.stringify(clean, null, 2) + '\n', { mode: 0o600 })
  return clean
}
