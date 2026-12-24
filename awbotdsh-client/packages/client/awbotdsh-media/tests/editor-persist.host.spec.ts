import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bindRoot } from '../src/tools/aipddcut/paths.js'
import {
  addEditorClip,
  exportEditorDraft,
  listEditorDocuments,
  loadEditorDocument,
  normalizeEditorDocument,
  removeEditorClip,
  saveEditorDocument,
  splitEditorClip,
  updateEditorClip,
} from '../src/tools/aipddcut/editor-persist.js'

let home = ''

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'editor-persist-'))
  process.env.DSH_HOME = home
  bindRoot('')
})

afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('剪辑文档存储与 Agent 工具逻辑', () => {
  it('归一化丢弃非法轨道/片段并保存后可读回', async () => {
    const document = normalizeEditorDocument({
      width: 1920, height: 1080,
      tracks: [
        { id: 'video-1', kind: 'video', name: 'V1' },
        { id: 'bad', kind: 'sticker' },
      ],
      clips: [
        { trackId: 'video-1', kind: 'video', startUs: 0, durationUs: 2_000_000, name: 'A' },
        { trackId: 'missing', kind: 'video', durationUs: 2_000_000 },
        { trackId: 'video-1', kind: 'video', durationUs: 10 },
      ],
    })
    expect(document.tracks).toHaveLength(1)
    expect(document.clips).toHaveLength(1)
    const saved = await saveEditorDocument(document)
    expect(saved.id).toMatch(/^vcedit-/)
    const loaded = await loadEditorDocument(saved.id)
    expect(loaded.width).toBe(1920)
    expect(loaded.clips[0]?.name).toBe('A')
    expect((await listEditorDocuments()).map(row => row.id)).toContain(saved.id)
  })

  it('加/改/切/删片段，并拒绝重叠', async () => {
    const saved = await saveEditorDocument(normalizeEditorDocument({}))
    let document = await loadEditorDocument(saved.id)
    document = addEditorClip(document, { trackId: 'video-1', kind: 'video', durationUs: 4_000_000, name: '镜头' })
    const clipId = document.clips[0]!.id
    expect(() => addEditorClip(document, { trackId: 'video-1', startUs: 1_000_000, durationUs: 2_000_000 })).toThrow(/已有片段/)
    document = updateEditorClip(document, clipId, { speed: 2, volume: 0.5 })
    expect(document.clips[0]?.speed).toBe(2)
    document = splitEditorClip(document, clipId, 2_000_000)
    expect(document.clips).toHaveLength(2)
    document = removeEditorClip(document, document.clips[0]!.id)
    expect(document.clips).toHaveLength(1)
    expect(() => removeEditorClip(document, 'nope')).toThrow(/不存在/)
  })

  it('不存在的文档与越界 id 都明确报错', async () => {
    await expect(loadEditorDocument('missing-doc')).rejects.toThrow(/不存在/)
    expect(() => normalizeEditorDocument({}, '../escape')).toThrow(/id 无效/)
  })

  it('轨道类型校验：addEditorClip / updateEditorClip 拒绝类型不匹配，normalizeEditorDocument 丢弃历史错误片段', async () => {
    const base = normalizeEditorDocument({
      tracks: [
        { id: 'video-1', kind: 'video', name: '视频 1' },
        { id: 'audio-1', kind: 'audio', name: '音频 1' },
        { id: 'text-1', kind: 'text', name: '文字 1' },
      ],
    })
    expect(() => addEditorClip(base, { trackId: 'audio-1', kind: 'video', durationUs: 2_000_000 })).toThrow('视频片段不能放到音频轨道「音频 1」上')
    expect(() => addEditorClip(base, { trackId: 'audio-1', kind: 'image', durationUs: 2_000_000 })).toThrow('图片片段不能放到音频轨道「音频 1」上')
    expect(() => addEditorClip(base, { trackId: 'video-1', kind: 'audio', durationUs: 2_000_000 })).toThrow('音频片段不能放到视频轨道「视频 1」上')
    expect(() => addEditorClip(base, { trackId: 'video-1', kind: 'text', durationUs: 2_000_000 })).toThrow('文字片段不能放到视频轨道「视频 1」上')
    expect(() => addEditorClip(base, { trackId: 'text-1', kind: 'video', durationUs: 2_000_000 })).toThrow('视频片段不能放到文字轨道「文字 1」上')
    // 合法组合仍可添加。
    const withVideo = addEditorClip(base, { trackId: 'video-1', kind: 'video', durationUs: 2_000_000 })
    const videoId = withVideo.clips[0]!.id
    const withAudio = addEditorClip(withVideo, { trackId: 'audio-1', kind: 'audio', durationUs: 2_000_000 })
    const audioId = withAudio.clips[1]!.id
    expect(withAudio.clips.map(item => item.kind)).toEqual(['video', 'audio'])
    // updateEditorClip 换轨到类型不匹配的轨道被拒绝；同类型轨道迁移成功。
    expect(() => updateEditorClip(withAudio, videoId, { trackId: 'audio-1' })).toThrow('视频片段不能放到音频轨道「音频 1」上')
    expect(() => updateEditorClip(withAudio, audioId, { trackId: 'video-1' })).toThrow('音频片段不能放到视频轨道「视频 1」上')
    expect(() => updateEditorClip(withAudio, videoId, { trackId: 'missing' })).toThrow(/不存在/)
    expect(updateEditorClip(withAudio, videoId, { trackId: 'video-1', name: '改名' }).clips[0]?.name).toBe('改名')
    // 历史错误数据：视频片段在音频轨、音频片段在视频轨、文字片段在音频轨，都应在归一化时丢弃。
    const normalized = normalizeEditorDocument({
      tracks: [
        { id: 'video-1', kind: 'video', name: '视频 1' },
        { id: 'audio-1', kind: 'audio', name: '音频 1' },
      ],
      clips: [
        { id: 'bad-video-in-audio', trackId: 'audio-1', kind: 'video', durationUs: 2_000_000 },
        { id: 'bad-audio-in-video', trackId: 'video-1', kind: 'audio', durationUs: 2_000_000 },
        { id: 'bad-text-in-audio', trackId: 'audio-1', kind: 'text', durationUs: 2_000_000 },
        { id: 'ok-video', trackId: 'video-1', kind: 'video', durationUs: 2_000_000 },
        { id: 'ok-image', trackId: 'video-1', kind: 'image', durationUs: 2_000_000, startUs: 2_000_000 },
        { id: 'ok-audio', trackId: 'audio-1', kind: 'audio', durationUs: 2_000_000 },
      ],
    })
    expect(normalized.clips.map(item => item.id)).toEqual(['ok-video', 'ok-image', 'ok-audio'])
  })

  it('剪辑文档导出为剪映草稿：文字层与合法片段写入，坏片段只记警告', async () => {
    const saved = await saveEditorDocument(normalizeEditorDocument({
      width: 1080,
      height: 1920,
      tracks: [
        { id: 'video-1', kind: 'video', name: '视频 1' },
        { id: 'audio-1', kind: 'audio', name: '音频 1' },
        { id: 'text-1', kind: 'text', name: '文字 1' },
      ],
    }))
    let document = await loadEditorDocument(saved.id)
    document = addEditorClip(document, { trackId: 'text-1', kind: 'text', text: '标题字幕', durationUs: 2_000_000, name: '标题' })
    // 指向不存在素材的片段：不阻断其它片段与文字层。
    document = addEditorClip(document, { trackId: 'video-1', kind: 'video', path: join(home, 'missing.mp4'), durationUs: 2_000_000, name: '坏片段' })
    const result = await exportEditorDraft(document, { name: '导出测试', install: false })
    expect(result.draftDir).toContain('导出测试')
    expect(result.warnings.some(warning => warning.includes('坏片段'))).toBe(true)
    expect(result.installError).toBeNull()
  })
})
