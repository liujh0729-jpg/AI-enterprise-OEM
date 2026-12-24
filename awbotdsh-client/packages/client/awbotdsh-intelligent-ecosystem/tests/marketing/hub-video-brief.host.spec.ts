import { describe, expect, it } from 'vitest'
import {
  admittedDuration, checkConsent, chooseImageIntent, chooseVideoRoute, classifyAdmissionError,
  COMPOSE_LIMITS, numberReferences, REFERENCE_SLOTS, validateCompose, validateEditRegions,
  validateMediaValue, validatePresenter, validateUpload,
} from '../../src/awb-marketing/hub/hub-video-brief.ts'

describe('视频路线选择', () => {
  it('一个动作一条路线，按优先级判定', () => {
    expect(chooseVideoRoute({ joinClips: true, hasExistingClip: true }).route).toBe('compose')
    expect(chooseVideoRoute({ hasExistingClip: true }).route).toBe('edit')
    expect(chooseVideoRoute({ extendOneClip: true }).route).toBe('extend')
    expect(chooseVideoRoute({ hasLastImage: true }).route).toBe('interpolate')
    expect(chooseVideoRoute({ hasOpeningImage: true }).route).toBe('animate')
    expect(chooseVideoRoute({ hasOrderedReferences: true }).route).toBe('generate_from_references')
    expect(chooseVideoRoute({ promptOnly: true }).route).toBe('enhance_prompt')
    expect(chooseVideoRoute({}).route).toBe('generate')
  })

  it('首尾帧同时出现时请求澄清而不是自行取舍', () => {
    const decision = chooseVideoRoute({ hasOpeningImage: true, hasLastImage: true })
    expect(decision.route).toBe('interpolate')
    expect(decision.clarification).toContain('首帧')
  })

  it('每个路线都声明参考素材槽位', () => {
    for (const route of ['generate', 'animate', 'compose'] as const) expect(REFERENCE_SLOTS[route].note.length).toBeGreaterThan(0)
    expect(REFERENCE_SLOTS.generate_from_references.note).toContain('generate_audio')
  })
})

describe('媒体值', () => {
  it('只接受三种形态', () => {
    expect(validateMediaValue({ type: 'artifact', artifact_id: 'art_1' })).toEqual([])
    expect(validateMediaValue({ type: 'url', url: 'https://cdn.example.com/a.mp4' })).toEqual([])
    expect(validateMediaValue({ type: 'data_uri', data: 'data:image/png;base64,AAAA' })).toEqual([])
    expect(validateMediaValue('C:/local/a.mp4')).toContain('媒体值必须是对象')
    expect(validateMediaValue({ type: 'path', path: 'C:/a.mp4' })[0]).toContain('不接受本地文件路径')
  })

  it('拒绝 http 与非公网地址', () => {
    expect(validateMediaValue({ type: 'url', url: 'http://example.com/a.mp4' })[0]).toContain('https')
    expect(validateMediaValue({ type: 'url', url: 'https://127.0.0.1/a.mp4' })[0]).toContain('内网')
    expect(validateMediaValue({ type: 'url', url: 'https://192.168.1.5/a.mp4' })[0]).toContain('内网')
    expect(validateMediaValue({ type: 'url', url: 'https://172.20.0.2/a.mp4' })[0]).toContain('内网')
  })

  it('data_uri 需要 base64 mime 前缀', () => {
    expect(validateMediaValue({ type: 'data_uri', data: 'AAAA' })[0]).toContain('data:')
  })

  it('参考素材按类编号并保留顺序', () => {
    const numbered = numberReferences([
      { kind: 'image', label: '人像' }, { kind: 'audio', label: '旁白' }, { kind: 'image', label: '场景' },
    ])
    expect(numbered.map(item => item.tag)).toEqual(['@image1', '@audio1', '@image2'])
    expect(numbered.map(item => item.label)).toEqual(['人像', '旁白', '场景'])
  })
})

describe('合成与口播', () => {
  it('校验片段数、画布、字幕与旁白时长', () => {
    const issues = validateCompose({
      clips: [{ durationSec: 3 }, { durationSec: 4 }], canvas: '9:16',
      subtitles: [{ start: 0, end: 2, text: '好' }, { start: 3, end: 2, text: 'x'.repeat(81) }],
      narrationSec: 10, music: { source: 'bgm', volume: 0 },
    })
    const joined = issues.join('|')
    expect(joined).toContain('结束时间必须晚于开始时间')
    expect(joined).toContain('超过 80 字')
    expect(joined).toContain('长于片段总时长')
    expect(joined).toContain('配乐音量')
  })

  it('合法合成无问题，画布白名单固定', () => {
    expect(validateCompose({ clips: [{ durationSec: 5 }], canvas: '16:9' })).toEqual([])
    expect(validateCompose({ clips: [], canvas: '4:3' }).join('|')).toContain('画布只支持')
    expect(COMPOSE_LIMITS.maxSubtitles).toBe(200)
  })

  it('准入时长是不小于语音秒数的最小整数', () => {
    expect(admittedDuration(8.01)).toBe(9)
    expect(admittedDuration(8)).toBe(8)
    expect(admittedDuration(0)).toBe(1)
  })

  it('口播准备：人像、时长、画幅、音轨与参考顺序', () => {
    const issues = validatePresenter({
      portraitMime: 'image/webp', portraitBytes: 1, speechSeconds: 6.4, duration: 6,
      aspectRatio: 'adaptive', generateAudio: false,
      references: [{ kind: 'audio', label: '旁白' }, { kind: 'image', label: '人像' }],
    })
    const joined = issues.join('|')
    expect(joined).toContain('PNG / JPEG')
    expect(joined).toContain('建议 7')
    expect(joined).toContain('显式指定')
    expect(joined).toContain('generate_audio')
    expect(joined).toContain('第一位必须是人像图')
    expect(joined).toContain('第二位必须是旁白音频')
    expect(validatePresenter({
      portraitMime: 'image/png', portraitBytes: 100, speechSeconds: 6.4, duration: 7,
      aspectRatio: '3:4', generateAudio: true,
      references: [{ kind: 'image', label: '人像' }, { kind: 'audio', label: '旁白' }],
    })).toEqual([])
  })
})

describe('错误分类与边界', () => {
  it('区分不可重试与可重试', () => {
    expect(classifyAdmissionError('unsupported_option', ['unsupported_duration'])).toMatchObject({ retryable: false })
    expect(classifyAdmissionError('unsupported_option', ['unsupported_duration']).hint).toContain('时长')
    expect(classifyAdmissionError('no_eligible_model').retryable).toBe(false)
    expect(classifyAdmissionError('model_unavailable').retryable).toBe(true)
    expect(classifyAdmissionError('invalid_request').category).toBe('请求格式错误')
    expect(classifyAdmissionError('weird').hint).toContain('不猜测原因')
  })

  it('图片意图按有无底图/参考图判定', () => {
    expect(chooseImageIntent({ hasBaseImage: true, hasReferences: true })).toBe('edit')
    expect(chooseImageIntent({ hasReferences: true })).toBe('transform')
    expect(chooseImageIntent({})).toBe('generate')
  })

  it('编辑区域必须在图内且每图最多两个', () => {
    const issues = validateEditRegions([
      { imageIndex: 0, x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
      { imageIndex: 0, x: 0.6, y: 0.1, width: 0.5, height: 0.2 },
      { imageIndex: 0, x: 0.9, y: 0.9, width: 0.2, height: 0.2 },
    ])
    expect(issues.join('|')).toContain('右边超出图片')
    expect(issues.join('|')).toContain('最多 2 个编辑区域')
    expect(validateEditRegions([{ imageIndex: 0, x: -0.1, y: 0, width: 0.2, height: 0.2 }]).join('|')).toContain('0-1 之间')
  })

  it('上传边界：普通文件、大小、MIME', () => {
    expect(validateUpload({ name: 'a.mp4', bytes: 1024, mime: 'video/mp4', regularFile: true })).toEqual([])
    const issues = validateUpload({ name: ' ', bytes: 0, mime: 'mp4', regularFile: false })
    expect(issues).toHaveLength(4)
    expect(validateUpload({ name: 'a.mp4', bytes: 101 * 1024 * 1024, mime: 'video/mp4', regularFile: true })[0]).toContain('100MB')
  })

  it('克隆声音与保存人像必须有明确同意与主体', () => {
    expect(checkConsent('voice_clone', false)).toHaveLength(1)
    expect(checkConsent('voice_clone', true)).toHaveLength(1)
    expect(checkConsent('voice_clone', true, 'self')).toEqual([])
    expect(checkConsent('avatar_save', true, 'authorized_other')).toEqual([])
  })
})
