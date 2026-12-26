import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  creationProjectsDir, creationRoot, creationSettingsFile, defaultCreationSettings,
  loadCreationSettings, migrateLegacyCreationSettings, normalizeCreationSettings, saveCreationSettings,
} from '../../src/creations/settings.ts'
import { CreationService } from '../../src/creations/service.ts'

let tempRoot = ''
let previousHome: string | undefined

beforeEach(() => {
  previousHome = process.env.DSH_HOME
  tempRoot = mkdtempSync(join(tmpdir(), 'awb-creation-'))
  process.env.DSH_HOME = tempRoot
})

afterEach(() => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  rmSync(tempRoot, { recursive: true, force: true })
})

function writeLegacySettings(content: string): string {
  const dir = join(tempRoot, 'awbotdsh-media')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'settings.json')
  writeFileSync(file, content, 'utf8')
  return file
}

describe('creation settings', () => {
  it('writes defaults under the ecosystem data root on first load', async () => {
    const loaded = await loadCreationSettings()
    expect(loaded.importedFromLegacy).toBe(false)
    expect(loaded.warnings).toEqual([])
    expect(creationRoot()).toBe(join(tempRoot, 'awbotdsh-ecosystem', 'creations'))
    expect(creationSettingsFile()).toBe(join(creationRoot(), 'settings.json'))
    expect(creationProjectsDir()).toBe(join(creationRoot(), 'projects'))
    expect(loaded.settings.workspaceDir).toBe(creationProjectsDir())
    expect(loaded.settings.aspectRatio).toBe('9:16')
    expect(loaded.settings.videoResolution).toBe('720p')
    expect(loaded.settings.mediaConcurrency).toBe(2)
    expect(JSON.parse(readFileSync(creationSettingsFile(), 'utf8'))).toMatchObject({ aspectRatio: '9:16', targetEpisodes: 12 })
  })

  it('imports legacy awbotdsh-media settings once without touching the legacy file', async () => {
    const legacyContent = JSON.stringify({
      imageModel: 'gpt-image-1',
      aspectRatio: '16:9',
      videoResolution: '1080p',
      targetEpisodes: 24,
      targetBeats: 30,
      textSelection: { provider: 'p', model: 'm' },
      mediaConcurrency: 4,
      unknownField: 'ignored',
    })
    const legacyFile = writeLegacySettings(legacyContent)
    const loaded = await loadCreationSettings()
    expect(loaded.importedFromLegacy).toBe(true)
    expect(loaded.settings.imageModel).toBe('gpt-image-1')
    expect(loaded.settings.aspectRatio).toBe('16:9')
    expect(loaded.settings.videoResolution).toBe('1080p')
    expect(loaded.settings.targetEpisodes).toBe(24)
    expect(loaded.settings.targetBeats).toBe(30)
    expect(loaded.settings.textSelection).toEqual({ provider: 'p', model: 'm' })
    expect(loaded.settings.mediaConcurrency).toBe(4)
    // 新文件已写入，旧文件原样保留。
    expect(JSON.parse(readFileSync(creationSettingsFile(), 'utf8'))).toMatchObject({ imageModel: 'gpt-image-1' })
    expect(readFileSync(legacyFile, 'utf8')).toBe(legacyContent)
    // 再读一次不再导入，直接读新文件。
    const again = await loadCreationSettings()
    expect(again.importedFromLegacy).toBe(false)
    expect(again.settings.imageModel).toBe('gpt-image-1')
    // migrate 在目标已存在时跳过。
    expect((await migrateLegacyCreationSettings()).imported).toBe(false)
  })

  it('writes schemaVersion and warns (without overwriting) when the saved file is corrupt', async () => {
    const defaults = await loadCreationSettings()
    expect(defaults.settings.aspectRatio).toBe('9:16')
    expect(JSON.parse(readFileSync(creationSettingsFile(), 'utf8'))).toMatchObject({ schemaVersion: 1 })
    writeFileSync(creationSettingsFile(), '{ broken', 'utf8')
    const corrupt = await loadCreationSettings()
    expect(corrupt.settings.aspectRatio).toBe('9:16')
    expect(corrupt.warnings.some(line => line.includes('创作设置文件损坏'))).toBe(true)
    await expect(saveCreationSettings({ aspectRatio: '16:9' })).rejects.toThrow('创作设置文件损坏')
    // 损坏文件原样保留。
    expect(readFileSync(creationSettingsFile(), 'utf8')).toBe('{ broken')
    // 修复后恢复正常读写。
    writeFileSync(creationSettingsFile(), JSON.stringify({ schemaVersion: 99, aspectRatio: '16:9' }), 'utf8')
    const future = await loadCreationSettings()
    expect(future.settings.aspectRatio).toBe('16:9')
    expect(future.warnings.some(line => line.includes('schemaVersion 为 99'))).toBe(true)
  })

  it('warns on invalid legacy JSON and still writes defaults', async () => {
    const legacyFile = writeLegacySettings('{ not json')
    const loaded = await loadCreationSettings()
    expect(loaded.importedFromLegacy).toBe(false)
    expect(loaded.warnings.some(line => line.includes('不是合法 JSON'))).toBe(true)
    expect(readFileSync(legacyFile, 'utf8')).toBe('{ not json')
    expect(JSON.parse(readFileSync(creationSettingsFile(), 'utf8'))).toMatchObject({ aspectRatio: '9:16' })
  })

  it('keeps the full legacy awbotdsh-media settings fields on import', async () => {
    const legacyContent = JSON.stringify({
      appearance: 'dark', workspaceDir: 'D:/work/projects', aipddcutDir: 'D:/work/cut',
      textSelection: { provider: 'p', model: 'm' },
      repairSelection: { provider: 'rp', model: 'rm' },
      visionSelection: { provider: 'vp', model: 'vm' },
      imageModel: 'img', videoModel: 'vid', musicModel: 'mus', embeddingModel: 'emb', embeddingDimension: 1024,
      enhanceModel: 'enh', model3dModel: 'm3d', ttsModel: 'tts', ttsVoice: 'nova',
      aspectRatio: '4:3', videoResolution: '1080p',
      stageFps: 30, stageDurationSeconds: 30, stageFocalLength: 60, stageAspectRatio: 'custom:2:1',
      mediaConcurrency: 4, targetEpisodes: 24, targetBeats: 40, embedUrl: 'http://localhost:8080',
      tosEnabled: true, tosRegion: 'cn-shanghai', tosBucket: 'bucket', tosEndpoint: 'https://tos',
      tosPrefix: 'p/', tosPublicBaseUrl: 'https://cdn', tosUseForVideoFrame: false,
      assetChannel: 'aliyun', assetPublicBaseUrl: 'http://[240e::1]:3080',
      aliyunOssRegion: 'cn-beijing', aliyunOssBucket: 'oss-b', aliyunOssEndpoint: 'https://oss',
      aliyunOssPrefix: 'oss-p/', tencentCosRegion: 'ap-shanghai', tencentCosBucket: 'cos-b',
      tencentCosPrefix: 'cos-p/', artifactSync: { project: true, local: false, cloud: true },
      schemaVersion: 1,
    })
    writeLegacySettings(legacyContent)
    const loaded = await loadCreationSettings()
    expect(loaded.importedFromLegacy).toBe(true)
    expect(loaded.settings).toMatchObject({
      appearance: 'dark', workspaceDir: 'D:/work/projects', aipddcutDir: 'D:/work/cut',
      repairSelection: { provider: 'rp', model: 'rm' },
      visionSelection: { provider: 'vp', model: 'vm' },
      embeddingDimension: 1024,
      stageFps: 30, stageDurationSeconds: 30, stageFocalLength: 60, stageAspectRatio: 'custom:2:1',
      embedUrl: 'http://localhost:8080',
      tosEnabled: true, tosRegion: 'cn-shanghai', tosBucket: 'bucket', tosEndpoint: 'https://tos',
      tosPrefix: 'p/', tosPublicBaseUrl: 'https://cdn', tosUseForVideoFrame: false,
      assetChannel: 'aliyun', assetPublicBaseUrl: 'http://[240e::1]:3080',
      aliyunOssRegion: 'cn-beijing', aliyunOssBucket: 'oss-b', aliyunOssEndpoint: 'https://oss',
      aliyunOssPrefix: 'oss-p/', tencentCosRegion: 'ap-shanghai', tencentCosBucket: 'cos-b',
      tencentCosPrefix: 'cos-p/', artifactSync: { project: true, local: false, cloud: true },
    })
    // 保存部分字段后，未提交的旧字段保持不变。
    const saved = await saveCreationSettings({ aspectRatio: '16:9' })
    expect(saved.aspectRatio).toBe('16:9')
    expect(saved.stageFps).toBe(30)
    expect(saved.artifactSync).toEqual({ project: true, local: false, cloud: true })
  })

  it('normalizes and clamps invalid values', () => {
    const base = defaultCreationSettings()
    const next = normalizeCreationSettings({
      appearance: 'neon',
      aspectRatio: '2:1',
      videoResolution: '4k',
      mediaConcurrency: 99,
      targetEpisodes: 0,
      targetBeats: 999,
      textSelection: { provider: '', model: 'x' },
      workspaceDir: '   ',
    }, base)
    expect(next.appearance).toBe(base.appearance)
    expect(next.aspectRatio).toBe(base.aspectRatio)
    expect(next.videoResolution).toBe(base.videoResolution)
    expect(next.mediaConcurrency).toBe(8)
    expect(next.targetEpisodes).toBe(1)
    expect(next.targetBeats).toBe(80)
    expect(next.textSelection).toBeNull()
    expect(next.workspaceDir).toBe(base.workspaceDir)

    const invalidExtended = normalizeCreationSettings({
      stageFps: 99, stageDurationSeconds: 999, stageFocalLength: 1, stageAspectRatio: 'bad',
      assetChannel: 'ftp', artifactSync: { project: 'yes', local: false }, embeddingDimension: -5,
    }, base)
    expect(invalidExtended.stageFps).toBe(base.stageFps)
    expect(invalidExtended.stageDurationSeconds).toBe(60)
    expect(invalidExtended.stageFocalLength).toBe(18)
    expect(invalidExtended.stageAspectRatio).toBe(base.stageAspectRatio)
    expect(invalidExtended.assetChannel).toBe(base.assetChannel)
    expect(invalidExtended.artifactSync).toEqual({ project: true, local: false, cloud: true })
    expect(invalidExtended.embeddingDimension).toBe(base.embeddingDimension)
  })

  it('persists saved patches and reads them back', async () => {
    const saved = await saveCreationSettings({ aspectRatio: '4:3', imageModel: 'img-model', targetBeats: 20 })
    expect(saved.aspectRatio).toBe('4:3')
    expect(saved.imageModel).toBe('img-model')
    expect(saved.targetBeats).toBe(20)
    // 未传的字段保持不变。
    expect(saved.videoResolution).toBe('720p')
    const loaded = await loadCreationSettings()
    expect(loaded.settings).toMatchObject({ aspectRatio: '4:3', imageModel: 'img-model', targetBeats: 20 })
  })

  it('exposes status through CreationService', async () => {
    const service = await CreationService.create()
    const status = service.status()
    expect(status.root).toBe(creationRoot())
    expect(status.settingsFile).toBe(creationSettingsFile())
    expect(status.projectsDir).toBe(creationProjectsDir())
    expect(status.settings.aspectRatio).toBe('9:16')
    const updated = await service.saveSettings({ ttsVoice: 'nova' })
    expect(updated.ttsVoice).toBe('nova')
    expect(service.settings().ttsVoice).toBe('nova')
    expect(service.importedFromLegacy()).toBe(false)
  })
})
