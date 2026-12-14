import { describe, expect, it } from 'vitest'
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
    expect(settings.textSelection).toBeNull()
    expect(settings.visionSelection).toBeNull()
  })

  it('保存用户选择的分类默认', () => {
    const settings = normalizeSettings({
      textSelection: { provider: 'deepseek-official', model: 'deepseek-v4' },
      visionSelection: { provider: 'deepseek-official', model: 'deepseek-v4-vision' },
      imageModel: 'ap-seedream-5.0-pro',
      videoModel: 'ap-minimax-h3',
      ttsModel: 'ap-indextts-2',
      musicModel: 'ap-music-1',
      embeddingModel: 'ap-embedding-1',
      embeddingDimension: 1024,
      enhanceModel: 'ap-super-res-4k',
    })
    expect(settings.textSelection).toEqual({ provider: 'deepseek-official', model: 'deepseek-v4' })
    expect(settings.visionSelection).toEqual({ provider: 'deepseek-official', model: 'deepseek-v4-vision' })
    expect(settings.imageModel).toBe('ap-seedream-5.0-pro')
    expect(settings.videoModel).toBe('ap-minimax-h3')
    expect(settings.ttsModel).toBe('ap-indextts-2')
    expect(settings.musicModel).toBe('ap-music-1')
    expect(settings.embeddingModel).toBe('ap-embedding-1')
    expect(settings.embeddingDimension).toBe(1024)
    expect(settings.enhanceModel).toBe('ap-super-res-4k')
  })

  it('非法向量维度与未知超清模型回退，视觉默认允许空 provider', () => {
    const fallback = normalizeSettings({ embeddingDimension: -1 })
    expect(fallback.embeddingDimension).toBe(0)

    const vision = normalizeSettings({ visionSelection: { provider: '', model: 'ap-vision-1' } })
    expect(vision.visionSelection).toEqual({ provider: '', model: 'ap-vision-1' })
  })
})
