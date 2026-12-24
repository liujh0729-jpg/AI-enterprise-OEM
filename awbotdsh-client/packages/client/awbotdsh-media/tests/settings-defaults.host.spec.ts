import { describe, expect, it } from 'vitest'
import { STAGE_DURATION_RANGE, STAGE_FOCAL_RANGE, STAGE_FPS_OPTIONS } from '../src/contract/stage.ts'
import { defaultSettings, normalizeSettings } from '../src/settings.ts'

describe('视频分辨率创作默认', () => {
  it('默认就是用户可见的 720p，只接受两档', () => {
    expect(defaultSettings().videoResolution).toBe('720p')
    expect(normalizeSettings({}).videoResolution).toBe('720p')
    expect(normalizeSettings({ videoResolution: '1080p' }).videoResolution).toBe('1080p')
    expect(normalizeSettings({ videoResolution: '4k' }).videoResolution).toBe('720p')
    expect(normalizeSettings({ videoResolution: '' }).videoResolution).toBe('720p')
  })
})

describe('分类模型默认', () => {
  it('不预置任何默认模型', () => {
    const settings = normalizeSettings({})
    expect(settings.imageModel).toBe('')
    expect(settings.videoModel).toBe('')
    expect(settings.ttsModel).toBe('')
    expect(settings.musicModel).toBe('')
    expect(settings.embeddingModel).toBe('')
    expect(settings.embeddingDimension).toBe(0)
    expect(settings.enhanceModel).toBe('')
    expect(settings.model3dModel).toBe('')
    expect(settings.textSelection).toBeNull()
    expect(settings.visionSelection).toBeNull()
    expect(settings.repairSelection).toBeNull()
  })

  it('保存用户选择的分类默认', () => {
    const settings = normalizeSettings({
      textSelection: { provider: 'deepseek-official', model: 'deepseek-v4' },
      visionSelection: { provider: 'deepseek-official', model: 'deepseek-v4-vision' },
      repairSelection: { provider: 'deepseek-official', model: 'deepseek-v4' },
      imageModel: 'ap-seedream-5.0-pro',
      videoModel: 'ap-minimax-h3',
      ttsModel: 'ap-indextts-2',
      musicModel: 'ap-music-1',
      embeddingModel: 'ap-embedding-1',
      embeddingDimension: 1024,
      enhanceModel: 'ap-super-res-4k',
      model3dModel: 'hy3d-2.1',
    })
    expect(settings.textSelection).toEqual({ provider: 'deepseek-official', model: 'deepseek-v4' })
    expect(settings.visionSelection).toEqual({ provider: 'deepseek-official', model: 'deepseek-v4-vision' })
    expect(settings.repairSelection).toEqual({ provider: 'deepseek-official', model: 'deepseek-v4' })
    expect(settings.imageModel).toBe('ap-seedream-5.0-pro')
    expect(settings.videoModel).toBe('ap-minimax-h3')
    expect(settings.ttsModel).toBe('ap-indextts-2')
    expect(settings.musicModel).toBe('ap-music-1')
    expect(settings.embeddingModel).toBe('ap-embedding-1')
    expect(settings.embeddingDimension).toBe(1024)
    expect(settings.enhanceModel).toBe('ap-super-res-4k')
    expect(settings.model3dModel).toBe('hy3d-2.1')
  })

  it('3D 模型默认 model3dModel 留空表示继承分类默认，非法值回退为空串', () => {
    expect(defaultSettings().model3dModel).toBe('')
    expect(normalizeSettings({ model3dModel: '' }).model3dModel).toBe('')
    expect(normalizeSettings({ model3dModel: '  hy3d-2.1  ' }).model3dModel).toBe('hy3d-2.1')
    expect(normalizeSettings({ model3dModel: { bad: true } }).model3dModel).toBe('')
    // 超长值截断到 200 字符。
    expect(normalizeSettings({ model3dModel: 'x'.repeat(300) }).model3dModel).toHaveLength(200)
  })

  it('修复选择缺 provider 或 model 时按未设置（继承全局）保存', () => {
    expect(normalizeSettings({ repairSelection: { provider: '', model: 'deepseek-v4' } }).repairSelection).toBeNull()
    expect(normalizeSettings({ repairSelection: { provider: 'p', model: '' } }).repairSelection).toBeNull()
    expect(normalizeSettings({ repairSelection: null }).repairSelection).toBeNull()
  })

  it('非法向量维度与未知超清模型回退，视觉默认允许空 provider', () => {
    const fallback = normalizeSettings({ embeddingDimension: -1 })
    expect(fallback.embeddingDimension).toBe(0)

    const vision = normalizeSettings({ visionSelection: { provider: '', model: 'ap-vision-1' } })
    expect(vision.visionSelection).toEqual({ provider: '', model: 'ap-vision-1' })
  })
})

describe('3D 导演台默认设置', () => {
  it('默认值与契约范围一致', () => {
    const settings = defaultSettings()
    expect(STAGE_FPS_OPTIONS).toContain(settings.stageFps)
    expect(settings.stageDurationSeconds).toBeGreaterThanOrEqual(STAGE_DURATION_RANGE.min)
    expect(settings.stageDurationSeconds).toBeLessThanOrEqual(STAGE_DURATION_RANGE.max)
    expect(settings.stageFocalLength).toBeGreaterThanOrEqual(STAGE_FOCAL_RANGE.min)
    expect(settings.stageFocalLength).toBeLessThanOrEqual(STAGE_FOCAL_RANGE.max)
    expect(settings.stageAspectRatio).toMatch(/^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/u)
    expect(normalizeSettings({})).toEqual(settings)
  })

  it('接受合法值', () => {
    const settings = normalizeSettings({
      stageFps: 30,
      stageDurationSeconds: 8,
      stageFocalLength: 85,
      stageAspectRatio: '9:16',
    })
    expect(settings.stageFps).toBe(30)
    expect(settings.stageDurationSeconds).toBe(8)
    expect(settings.stageFocalLength).toBe(85)
    expect(settings.stageAspectRatio).toBe('9:16')
    expect(normalizeSettings({ stageAspectRatio: 'custom:2.35:1' }).stageAspectRatio).toBe('custom:2.35:1')
  })

  it('非法值逐项回退默认，越界值钳制到契约范围', () => {
    const fallback = defaultSettings()
    const illegal = normalizeSettings({
      stageFps: 29,
      stageDurationSeconds: 'abc',
      stageFocalLength: 'abc',
      stageAspectRatio: 'wide',
    })
    expect(illegal.stageFps).toBe(fallback.stageFps)
    expect(illegal.stageDurationSeconds).toBe(fallback.stageDurationSeconds)
    expect(illegal.stageFocalLength).toBe(fallback.stageFocalLength)
    expect(illegal.stageAspectRatio).toBe(fallback.stageAspectRatio)

    const clamped = normalizeSettings({
      stageDurationSeconds: 0,
      stageFocalLength: 500,
      stageAspectRatio: '0:9',
    })
    expect(clamped.stageDurationSeconds).toBe(STAGE_DURATION_RANGE.min)
    expect(clamped.stageFocalLength).toBe(STAGE_FOCAL_RANGE.max)
    expect(clamped.stageAspectRatio).toBe(fallback.stageAspectRatio)
  })
})
