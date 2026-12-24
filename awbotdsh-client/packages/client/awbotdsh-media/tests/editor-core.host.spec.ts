import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  addClip,
  addTrack,
  canSeparateAudio,
  clipAtPlayhead,
  collapseHistory,
  createDocument,
  documentDurationUs,
  duplicateClip,
  findFreeStart,
  fitView,
  moveClip,
  moveClips,
  overlapping,
  planSeparatedClips,
  previewAudioLayers,
  previewClipVolume,
  previewTextLayers,
  previewVisualLayers,
  pxToUs,
  redo,
  removeClip,
  removeTrack,
  renameTrack,
  rippleDelete,
  seek,
  separationClipName,
  separationRoleLabel,
  snapUs,
  splitClip,
  timecode,
  trimClip,
  undo,
  updateClip,
  usToPx,
  zoom,
} from '../panel/editor-core.ts'

/** 在无 window 的沙箱里执行 panel/editor-core.js，拿到浏览器副本的 API（与 jianying-inspector.host.spec.ts 同一方式）。 */
function loadEditorCoreJs(): Record<string, any> {
  const source = readFileSync(resolve(import.meta.dirname, '../panel/editor-core.js'), 'utf8')
  const sandbox: Record<string, any> = { module: { exports: {} }, exports: {}, console, Math, Number, String, Object, Array, Error, isFinite }
  runInNewContext(source, sandbox)
  return sandbox.module.exports
}

const coreJs = loadEditorCoreJs()

function clip(overrides: Record<string, unknown> = {}) {
  return {
    trackId: 'video-1',
    name: '镜头',
    path: '/tmp/a.mp4',
    kind: 'video' as const,
    startUs: 0,
    durationUs: 2_000_000,
    trimStartUs: 0,
    speed: 1,
    volume: 1,
    text: '',
    ...overrides,
  }
}

describe('视频剪辑文档核心', () => {
  it('新文档有三条默认轨道和空历史', () => {
    const document = createDocument()
    expect(document.tracks.map(track => track.kind)).toEqual(['video', 'audio', 'text'])
    expect(document.clips).toEqual([])
    expect(document.undo).toEqual([])
  })

  it('添加/删除/撤销/重做', () => {
    let document = createDocument()
    const added = addClip(document, clip())
    document = added.document
    expect(document.clips).toHaveLength(1)
    expect(document.undo).toHaveLength(1)
    document = removeClip(document, added.clip.id)
    expect(document.clips).toHaveLength(0)
    document = undo(document)
    expect(document.clips).toHaveLength(1)
    document = undo(document)
    expect(document.clips).toHaveLength(0)
    document = redo(document)
    expect(document.clips).toHaveLength(1)
  })

  it('重叠、锁定轨道与非法参数都被拒绝', () => {
    let document = createDocument()
    document = addClip(document, clip()).document
    expect(() => addClip(document, clip({ startUs: 1_000_000 }))).toThrow(/已有片段/)
    expect(overlapping(document, 'video-1', 500_000, 1_000_000)).toHaveLength(1)
    const locked = { ...document, tracks: document.tracks.map(track => (track.id === 'video-1' ? { ...track, locked: true } : track)) }
    expect(() => addClip(locked, clip({ startUs: 5_000_000 }))).toThrow(/已锁定/)
    expect(() => updateClip(document, document.clips[0]!.id, { speed: 20 })).toThrow(/速度范围/)
  })

  it('修改片段与切割', () => {
    let document = addClip(createDocument(), clip()).document
    const id = document.clips[0]!.id
    document = updateClip(document, id, { speed: 2, volume: 0.5 })
    expect(document.clips[0]?.speed).toBe(2)
    document = splitClip(document, id, 1_000_000)
    expect(document.clips).toHaveLength(2)
    expect(document.clips[1]?.startUs).toBe(1_000_000)
    expect(document.clips[1]?.trimStartUs).toBe(2_000_000)
    expect(() => splitClip(document, id, 10)).toThrow(/太近/)
  })

  it('吸附对齐到片段边缘与播放头', () => {
    let document = addClip(createDocument(), clip()).document
    document = seek(document, 3_000_000)
    expect(snapUs(document, 2_030_000, 50_000)).toBe(2_000_000)
    expect(snapUs(document, 3_020_000, 50_000)).toBe(3_000_000)
    expect(snapUs(document, 5_000_000, 50_000)).toBe(5_000_000)
  })

  it('像素与时间互转、缩放锚点不动', () => {
    const view = { pixelsPerSecond: 100, scrollUs: 0 }
    expect(usToPx(view, 1_000_000)).toBe(100)
    expect(pxToUs(view, 250)).toBe(2_500_000)
    const zoomed = zoom(view, 2, 2_000_000)
    expect(zoomed.pixelsPerSecond).toBe(200)
    // 锚点 2 秒处的像素位置缩放前后一致（保持 200px 相对滚动位置）。
    expect(usToPx(zoomed, 2_000_000)).toBe(200)
  })

  it('时间码与总时长、播放头命中', () => {
    expect(timecode(3_723_456_000, true)).toBe('01:02:03.456')
    const document = addClip(createDocument(), clip({ startUs: 1_000_000, durationUs: 2_000_000 })).document
    expect(documentDurationUs(document)).toBe(3_000_000)
    expect(clipAtPlayhead(seek(document, 2_000_000), 'video-1')?.name).toBe('镜头')
    expect(clipAtPlayhead(seek(document, 3_000_000), 'video-1')).toBeUndefined()
  })

  it('跨轨移动、波纹删除与复制', () => {
    let document = createDocument()
    document = addTrack(document, 'video')
    const secondVideo = document.tracks[document.tracks.length - 1]!.id
    document = addClip(document, clip({ startUs: 0, durationUs: 1_000_000 })).document
    document = addClip(document, clip({ startUs: 1_000_000, durationUs: 1_000_000 })).document
    document = addClip(document, clip({ trackId: 'audio-1', kind: 'audio', startUs: 0, durationUs: 1_000_000 })).document
    const [a, b] = document.clips
    // 跨轨：video-1 的 b 移到另一条视频轨的空隙。
    document = moveClip(document, b!.id, secondVideo, 2_000_000)
    expect(document.clips.find(item => item.id === b!.id)?.trackId).toBe(secondVideo)
    // 波纹删除只影响同轨：删 a（video-1 0-1s）后，另一条视频轨的 b 不动。
    const beforeB = document.clips.find(item => item.id === b!.id)!.startUs
    document = rippleDelete(document, a!.id)
    expect(document.clips.find(item => item.id === b!.id)?.startUs).toBe(beforeB)
    // 复制：副本紧接原片段之后（b 此时在 2s，副本落在 3s）。
    const duplicated = duplicateClip(document, b!.id)
    expect(duplicated.clip.startUs).toBe(3_000_000)
    expect(duplicated.document.clips).toHaveLength(document.clips.length + 1)
  })

  it('音频轨只接受音频片段，视频轨只接受视频/图片片段，文字轨只接受文字片段', () => {
    const document = createDocument()
    // 添加
    expect(() => addClip(document, clip({ trackId: 'audio-1', kind: 'video' }))).toThrow(/视频片段不能放到音频轨道/)
    expect(() => addClip(document, clip({ trackId: 'audio-1', kind: 'image', path: '/tmp/a.png' }))).toThrow(/图片片段不能放到音频轨道/)
    expect(() => addClip(document, clip({ trackId: 'video-1', kind: 'audio', path: '/tmp/a.mp3' }))).toThrow(/音频片段不能放到视频轨道/)
    expect(() => addClip(document, clip({ trackId: 'video-1', kind: 'text', path: '', text: '标题' }))).toThrow(/文字片段不能放到视频轨道/)
    expect(() => addClip(document, clip({ trackId: 'text-1', kind: 'video' }))).toThrow(/视频片段不能放到文字轨道/)
    expect(() => addClip(document, clip({ trackId: 'audio-1', kind: 'text', path: '', text: '字幕' }))).toThrow(/文字片段不能放到音频轨道/)
    // 合法组合可以通过
    const withClips = addClip(
      addClip(addClip(document, clip({ trackId: 'video-1', kind: 'video' })).document, clip({ trackId: 'audio-1', kind: 'audio', path: '/tmp/a.mp3' })).document,
      clip({ trackId: 'text-1', kind: 'text', path: '', text: '标题', startUs: 0, durationUs: 1_000_000 }),
    ).document
    const videoClip = withClips.clips.find(item => item.kind === 'video')!
    const audioClip = withClips.clips.find(item => item.kind === 'audio')!
    // 更新：把视频片段改到音频轨被拒绝，其余字段可正常修改
    expect(() => updateClip(withClips, videoClip.id, { trackId: 'audio-1' })).toThrow(/视频片段不能放到音频轨道/)
    expect(updateClip(withClips, videoClip.id, { speed: 2 }).clips.find(item => item.id === videoClip.id)?.speed).toBe(2)
    // 移动：视频片段移到音频轨、音频片段移到视频轨都被拒绝
    expect(() => moveClip(withClips, videoClip.id, 'audio-1', 0)).toThrow(/视频片段不能放到音频轨道/)
    expect(() => moveClip(withClips, audioClip.id, 'video-1', 0)).toThrow(/音频片段不能放到视频轨道/)
    expect(moveClip(withClips, videoClip.id, 'video-1', 1_000_000).clips.find(item => item.id === videoClip.id)?.startUs).toBe(1_000_000)
  })

  it('预览图层忽略轨道类型与片段类型不匹配的历史数据', () => {
    const document = createDocument()
    const legacy = {
      ...document,
      clips: [
        // 历史错误数据：视频片段落在音频轨、音频片段落在视频轨、文字片段落在视频轨
        { id: 'bad-v', trackId: 'audio-1', name: '误入的视频', path: '/tmp/a.mp4', kind: 'video' as const, startUs: 0, durationUs: 2_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '' },
        { id: 'bad-a', trackId: 'video-1', name: '误入的音频', path: '/tmp/a.mp3', kind: 'audio' as const, startUs: 0, durationUs: 2_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '' },
        { id: 'bad-t', trackId: 'video-1', name: '误入的文字', path: '', kind: 'text' as const, startUs: 0, durationUs: 2_000_000, trimStartUs: 0, speed: 1, volume: 1, text: '标题' },
      ],
    }
    expect(previewVisualLayers(legacy)).toEqual([])
    expect(previewAudioLayers(legacy)).toEqual([])
    expect(previewTextLayers(legacy)).toEqual([])
  })

  it('预览画面图层：多条视频轨按 document.clips 顺序叠加，隐藏轨不出现，静音轨仍显示，图片与视频同样入层', () => {
    const base = createDocument()
    const document = {
      ...base,
      tracks: [
        { id: 'video-1', kind: 'video' as const, name: '视频 1', locked: false, muted: false, hidden: false },
        { id: 'video-2', kind: 'video' as const, name: '视频 2', locked: false, muted: false, hidden: false },
        { id: 'video-3', kind: 'video' as const, name: '视频 3', locked: false, muted: false, hidden: false },
        { id: 'audio-1', kind: 'audio' as const, name: '音频 1', locked: false, muted: false, hidden: false },
        { id: 'text-1', kind: 'text' as const, name: '文字 1', locked: false, muted: false, hidden: false },
      ],
      playheadUs: 1_000_000,
      clips: [
        { ...clip({ trackId: 'video-1', id: 'v1', path: '/tmp/v1.mp4', startUs: 0, durationUs: 4_000_000 }), id: 'v1' },
        { ...clip({ trackId: 'video-3', id: 'v3-hidden', path: '/tmp/v3.mp4', startUs: 0, durationUs: 4_000_000 }), id: 'v3-hidden' },
        { ...clip({ trackId: 'video-2', id: 'img2', kind: 'image' as const, path: '/tmp/img.png', startUs: 0, durationUs: 4_000_000 }), id: 'img2' },
        // 播放头不在该片段区间内
        { ...clip({ trackId: 'video-1', id: 'v-late', path: '/tmp/late.mp4', startUs: 5_000_000, durationUs: 2_000_000 }), id: 'v-late' },
      ],
    }
    document.tracks[2] = { ...document.tracks[2]!, hidden: true }
    document.tracks[0] = { ...document.tracks[0]!, muted: true }
    const layers = previewVisualLayers(document as any)
    // 叠层顺序 = document.clips 顺序（底 → 顶）；隐藏轨被排除；静音轨仍显示
    expect(layers.map(entry => entry.clip.id)).toEqual(['v1', 'img2'])
    expect(layers.map(entry => entry.trackIndex)).toEqual([0, 1])
  })

  it('预览声音条目：只取未静音未隐藏的音频轨，视频轨自带声音不入列，多音频轨同时返回并带音量', () => {
    const base = createDocument()
    const document = {
      ...base,
      tracks: [
        { id: 'video-1', kind: 'video' as const, name: '视频 1', locked: false, muted: false, hidden: false },
        { id: 'audio-1', kind: 'audio' as const, name: '音频 1', locked: false, muted: false, hidden: false },
        { id: 'audio-2', kind: 'audio' as const, name: '音频 2', locked: false, muted: false, hidden: false },
        { id: 'audio-3', kind: 'audio' as const, name: '音频 3', locked: false, muted: false, hidden: false },
      ],
      playheadUs: 1_000_000,
      clips: [
        { ...clip({ trackId: 'video-1', id: 'v1', kind: 'video' as const, path: '/tmp/v1.mp4', startUs: 0, durationUs: 4_000_000 }), id: 'v1' },
        { ...clip({ trackId: 'audio-1', id: 'a1', kind: 'audio' as const, path: '/tmp/a1.mp3', volume: 0.5, startUs: 0, durationUs: 4_000_000 }), id: 'a1' },
        { ...clip({ trackId: 'audio-2', id: 'a2', kind: 'audio' as const, path: '/tmp/a2.mp3', volume: 2, startUs: 0, durationUs: 4_000_000 }), id: 'a2' },
        { ...clip({ trackId: 'audio-3', id: 'a3', kind: 'audio' as const, path: '/tmp/a3.mp3', volume: 1, startUs: 0, durationUs: 4_000_000 }), id: 'a3' },
        // 不在播放头处
        { ...clip({ trackId: 'audio-1', id: 'a-late', kind: 'audio' as const, path: '/tmp/late.mp3', startUs: 5_000_000, durationUs: 2_000_000 }), id: 'a-late' },
      ],
    }
    document.tracks[2] = { ...document.tracks[2]!, muted: true }
    document.tracks[3] = { ...document.tracks[3]!, hidden: true }
    const entries = previewAudioLayers(document as any)
    expect(entries.map(entry => entry.clip.id)).toEqual(['a1'])
    expect(entries[0]?.volume).toBe(0.5)

    // 取消静音 / 取消隐藏后三条音频轨同时发声（混音）
    const allAudible = {
      ...document,
      tracks: document.tracks.map(track => ({ ...track, muted: false, hidden: false })),
    }
    expect(previewAudioLayers(allAudible as any).map(entry => [entry.clip.id, entry.volume])).toEqual([['a1', 0.5], ['a2', 2], ['a3', 1]])

    // 静音全部音频轨后没有声音条目
    const allMuted = { ...allAudible, tracks: allAudible.tracks.map(track => track.kind === 'audio' ? { ...track, muted: true } : track) }
    expect(previewAudioLayers(allMuted as any)).toEqual([])
  })

  it('预览文字图层：取未隐藏文字轨上覆盖播放头且有内容的文字片段', () => {
    const base = createDocument()
    const document = {
      ...base,
      playheadUs: 500_000,
      clips: [
        { ...clip({ trackId: 'text-1', id: 't1', kind: 'text' as const, path: '', text: '标题', startUs: 0, durationUs: 2_000_000 }), id: 't1' },
        { ...clip({ trackId: 'text-1', id: 't-empty', kind: 'text' as const, path: '', text: '', startUs: 0, durationUs: 2_000_000 }), id: 't-empty' },
        { ...clip({ trackId: 'text-1', id: 't-late', kind: 'text' as const, path: '', text: '之后', startUs: 3_000_000, durationUs: 2_000_000 }), id: 't-late' },
      ],
    }
    expect(previewTextLayers(document as any).map(entry => entry.clip.id)).toEqual(['t1'])
    const hidden = { ...document, tracks: document.tracks.map(track => track.kind === 'text' ? { ...track, hidden: true } : track) }
    expect(previewTextLayers(hidden as any)).toEqual([])
  })

  it('预览音量：缺省 1，非正/非法 0，上限 2', () => {
    expect(previewClipVolume(undefined)).toBe(1)
    expect(previewClipVolume(null)).toBe(1)
    expect(previewClipVolume(0)).toBe(0)
    expect(previewClipVolume(-1)).toBe(0)
    expect(previewClipVolume(Number.NaN)).toBe(0)
    expect(previewClipVolume(0.5)).toBe(0.5)
    expect(previewClipVolume(2)).toBe(2)
    expect(previewClipVolume(3)).toBe(2)
  })

  it('editor-core.js 浏览器副本的预览函数与 editor-core.ts 输出一致', () => {
    const base = createDocument()
    const document = {
      ...base,
      playheadUs: 2_000_000,
      tracks: [
        { id: 'video-1', kind: 'video' as const, name: '视频 1', locked: false, muted: false, hidden: false },
        { id: 'video-2', kind: 'video' as const, name: '视频 2', locked: false, muted: false, hidden: true },
        { id: 'audio-1', kind: 'audio' as const, name: '音频 1', locked: false, muted: false, hidden: false },
        { id: 'audio-2', kind: 'audio' as const, name: '音频 2', locked: false, muted: true, hidden: false },
        { id: 'audio-3', kind: 'audio' as const, name: '音频 3', locked: false, muted: false, hidden: false },
        { id: 'text-1', kind: 'text' as const, name: '文字 1', locked: false, muted: false, hidden: false },
      ],
      clips: [
        { ...clip({ trackId: 'video-1', path: '/tmp/v1.mp4', startUs: 0, durationUs: 4_000_000 }), id: 'v1' },
        { ...clip({ trackId: 'video-2', path: '/tmp/v2.mp4', startUs: 0, durationUs: 4_000_000 }), id: 'v2' },
        { ...clip({ trackId: 'video-1', kind: 'image' as const, path: '/tmp/i.png', startUs: 0, durationUs: 4_000_000 }), id: 'i1' },
        { ...clip({ trackId: 'audio-1', kind: 'audio' as const, path: '/tmp/a1.mp3', volume: 0.25, startUs: 0, durationUs: 4_000_000 }), id: 'a1' },
        { ...clip({ trackId: 'audio-2', kind: 'audio' as const, path: '/tmp/a2.mp3', volume: 1, startUs: 0, durationUs: 4_000_000 }), id: 'a2' },
        { ...clip({ trackId: 'audio-3', kind: 'audio' as const, path: '/tmp/a3.mp3', volume: 5, startUs: 0, durationUs: 4_000_000 }), id: 'a3' },
        { ...clip({ trackId: 'text-1', kind: 'text' as const, path: '', text: '字幕', startUs: 0, durationUs: 4_000_000 }), id: 't1' },
      ],
    }
    const tsVisual = previewVisualLayers(document as any)
    const jsVisual = coreJs.previewVisualLayers(document)
    expect(jsVisual.map((entry: any) => entry.clip.id)).toEqual(tsVisual.map(entry => entry.clip.id))
    expect(jsVisual.map((entry: any) => entry.trackIndex)).toEqual(tsVisual.map(entry => entry.trackIndex))

    const tsAudio = previewAudioLayers(document as any)
    const jsAudio = coreJs.previewAudioLayers(document)
    expect(jsAudio.map((entry: any) => [entry.clip.id, entry.volume])).toEqual(tsAudio.map(entry => [entry.clip.id, entry.volume]))

    const tsText = previewTextLayers(document as any)
    const jsText = coreJs.previewTextLayers(document)
    expect(jsText.map((entry: any) => entry.clip.id)).toEqual(tsText.map(entry => entry.clip.id))

    for (const value of [undefined, null, 0, -1, 0.5, 1, 2, 3, Number.NaN]) {
      expect(coreJs.previewClipVolume(value)).toBe(previewClipVolume(value))
    }
  })

  it('左右裁剪受素材已裁长度与最短时长约束', () => {
    let document = addClip(createDocument(), clip({ startUs: 5_000_000, durationUs: 4_000_000, trimStartUs: 0 })).document
    const origin = document.clips[0]!
    // 左手柄向左扩：trimStart 已是 0，不能再往左扩。
    document = trimClip(document, origin.id, 'start', -1_000_000, origin)
    expect(document.clips[0]?.startUs).toBe(5_000_000)
    // 左手柄向右缩：起点后移、时长缩短。
    document = trimClip(document, origin.id, 'start', 1_000_000, origin)
    expect(document.clips[0]?.startUs).toBe(6_000_000)
    expect(document.clips[0]?.durationUs).toBe(3_000_000)
    // 右手柄至少保留最短时长。
    const current = document.clips[0]!
    document = trimClip(document, current.id, 'end', -10_000_000, current)
    expect(document.clips[0]?.durationUs).toBe(100_000)
  })

  it('新增轨道追加同类编号', () => {
    const document = addTrack(addTrack(createDocument(), 'video'), 'video')
    const videos = document.tracks.filter(track => track.kind === 'video')
    expect(videos).toHaveLength(3)
    expect(videos[2]?.name).toBe('视频 3')
  })

  it('删除空轨道：非空或最后一条被拒绝', () => {
    let document = addTrack(createDocument(), 'audio')
    const extra = document.tracks[document.tracks.length - 1]!
    document = removeTrack(document, extra.id)
    expect(document.tracks.some(track => track.id === extra.id)).toBe(false)
    const withClip = addClip(document, clip()).document
    expect(() => removeTrack(withClip, 'video-1')).toThrow(/还有片段/)
    const single = { ...document, tracks: document.tracks.slice(0, 1) }
    expect(() => removeTrack(single, single.tracks[0]!.id)).toThrow(/至少保留/)
  })

  it('缩放到全部让整条时间线放进视口', () => {
    const document = addClip(createDocument(), clip({ durationUs: 10_000_000 })).document
    const view = fitView(document, 1000)
    // 10 秒放进 1000px（留白后约 936px）：每秒约 93.6px。
    expect(view.pixelsPerSecond).toBeGreaterThan(80)
    expect(view.pixelsPerSecond).toBeLessThan(100)
    expect(view.scrollUs).toBe(0)
  })

  it('重命名轨道：去空白、截断，空名报错，可撤销', () => {
    const document = renameTrack(createDocument(), 'video-1', '  主镜头轨  ')
    expect(document.tracks[0]?.name).toBe('主镜头轨')
    expect(() => renameTrack(document, 'video-1', '   ')).toThrow(/不能为空/)
    expect(renameTrack(document, 'video-1', '长'.repeat(60)).tracks[0]?.name).toHaveLength(40)
    expect(undo(document).tracks[0]?.name).toBe('视频 1')
  })

  it('成组平移保持相对位置，整体被钳制且冲突时不动', () => {
    let document = createDocument()
    document = addClip(document, clip({ startUs: 0, durationUs: 1_000_000 })).document
    document = addClip(document, clip({ trackId: 'audio-1', kind: 'audio', startUs: 2_000_000, durationUs: 1_000_000 })).document
    const ids = document.clips.map(item => item.id)
    const moved = moveClips(document, ids, 1_000_000)
    expect(moved.clips.map(item => item.startUs)).toEqual([1_000_000, 3_000_000])
    // 向左过多时被钳制到最小起点 0。
    const clamped = moveClips(moved, ids, -5_000_000)
    expect(Math.min(...clamped.clips.map(item => item.startUs))).toBe(0)
    // 放一个挡路的片段，整组不动并报错。
    const blocked = addClip(document, clip({ startUs: 1_000_000, durationUs: 500_000 })).document
    expect(() => moveClips(blocked, ids, 500_000)).toThrow(/挡住去路/)
  })

  it('拖动合并为一次撤销：多帧提交后一次回到起点', () => {
    const origin = addClip(createDocument(), clip({ startUs: 0, durationUs: 2_000_000 })).document
    const id = origin.clips[0]!.id
    let document = origin
    // 模拟拖动中的多帧提交。
    for (const start of [100_000, 200_000, 300_000]) document = updateClip(document, id, { startUs: start })
    expect(document.clips[0]?.startUs).toBe(300_000)
    expect(document.undo.length).toBe(origin.undo.length + 3)
    document = collapseHistory(document, origin)
    expect(document.undo.length).toBe(origin.undo.length + 1)
    expect(undo(document).clips[0]?.startUs).toBe(0)
  })

  it('仅带素材路径的视频片段可以分离音频：音频 / 图片 / 文字 / 空路径都返回 false', () => {
    expect(canSeparateAudio(clip({ kind: 'video', path: '/tmp/a.mp4' }))).toBe(true)
    expect(canSeparateAudio(clip({ kind: 'video', path: '   ' }))).toBe(false)
    expect(canSeparateAudio(clip({ kind: 'video', path: '' }))).toBe(false)
    expect(canSeparateAudio(clip({ kind: 'audio', trackId: 'audio-1', path: '/tmp/a.mp3' }))).toBe(false)
    expect(canSeparateAudio(clip({ kind: 'image', path: '/tmp/a.png' }))).toBe(false)
    expect(canSeparateAudio(clip({ kind: 'text', path: '', text: '你好' }))).toBe(false)
    expect(canSeparateAudio(undefined)).toBe(false)
    expect(canSeparateAudio(null)).toBe(false)
  })

  it('分离角色名与片段名：去掉扩展名并加角色后缀', () => {
    expect(separationRoleLabel('audio')).toBe('音频')
    expect(separationRoleLabel('vocal')).toBe('人声')
    expect(separationRoleLabel('accompaniment')).toBe('伴奏')
    expect(separationClipName('镜头.mp4', 'audio')).toBe('镜头-音频')
    expect(separationClipName('镜头.mov', 'vocal')).toBe('镜头-人声')
    expect(separationClipName('', 'accompaniment')).toBe('视频-伴奏')
  })

  it('分离出来的音频优先与视频同起点放到空闲音频轨；音频轨被占用时自动新建音频轨并保持同起点', () => {
    // audio-1 在 0–4s 被占用，视频也在 0–4s
    const addedVideo = addClip(createDocument(), clip({ kind: 'video', startUs: 0, durationUs: 4_000_000 }))
    let document = addClip(addedVideo.document, clip({ kind: 'audio', trackId: 'audio-1', startUs: 0, durationUs: 4_000_000 })).document
    const videoId = addedVideo.clip.id
    const planned = planSeparatedClips(document, videoId, [
      { path: '/tmp/sep/audio.m4a', name: '镜头-音频', role: 'audio' },
    ])
    // 新建了一条音频轨
    expect(planned.tracks).toHaveLength(1)
    expect(planned.tracks[0]).toMatchObject({ kind: 'audio', name: '音频 2' })
    expect(planned.clips).toHaveLength(1)
    const added = planned.clips[0]!
    expect(added).toMatchObject({
      trackId: planned.tracks[0]!.id,
      kind: 'audio',
      name: '镜头-音频',
      path: '/tmp/sep/audio.m4a',
      startUs: 0,
      durationUs: 4_000_000,
      trimStartUs: 0,
      speed: 1,
      volume: 1,
      text: '',
    })
    // 原视频片段保留
    expect(planned.document.clips.some(item => item.id === videoId)).toBe(true)
    expect(planned.document.clips).toHaveLength(3)
    // 新片段只落在音频轨上
    expect(planned.document.tracks.find(track => track.id === added.trackId)?.kind).toBe('audio')
    // 一次撤销回到分离前
    expect(planned.document.undo).toHaveLength(document.undo.length + 1)
    expect(undo(planned.document).clips).toHaveLength(document.clips.length)
  })

  it('人声分离的两个产物：第一个放到空闲音频轨，第二个冲突时自动新建音频轨', () => {
    const addedVideo = addClip(createDocument(), clip({ kind: 'video', startUs: 1_000_000, durationUs: 3_000_000 }))
    const document = addedVideo.document
    const planned = planSeparatedClips(document, addedVideo.clip.id, [
      { path: '/tmp/sep/vocal.m4a', name: '镜头-人声', role: 'vocal' },
      { path: '/tmp/sep/accomp.m4a', name: '镜头-伴奏', role: 'accompaniment' },
    ])
    expect(planned.clips.map(item => item.name)).toEqual(['镜头-人声', '镜头-伴奏'])
    expect(planned.clips[0]!.trackId).toBe('audio-1')
    expect(planned.clips[0]!.startUs).toBe(1_000_000)
    expect(planned.tracks).toHaveLength(1)
    expect(planned.clips[1]!.trackId).toBe(planned.tracks[0]!.id)
    expect(planned.clips[1]!.startUs).toBe(1_000_000)
    expect(planned.clips.every(item => item.kind === 'audio')).toBe(true)
    expect(planned.clips.every(item => item.durationUs === 3_000_000)).toBe(true)
  })

  it('音频轨有空位时复用已有音频轨，不新建轨道', () => {
    const addedVideo = addClip(createDocument(), clip({ kind: 'video', startUs: 2_000_000, durationUs: 2_000_000 }))
    let document = addClip(addedVideo.document, clip({ kind: 'audio', trackId: 'audio-1', startUs: 0, durationUs: 2_000_000 })).document
    const planned = planSeparatedClips(document, addedVideo.clip.id, [{ path: '/tmp/sep/a.m4a', name: '镜头-音频', role: 'audio' }])
    expect(planned.tracks).toHaveLength(0)
    expect(planned.clips[0]!.trackId).toBe('audio-1')
    expect(planned.clips[0]!.startUs).toBe(2_000_000)
  })

  it('找不到空位或源片段不合法时给出中文错误', () => {
    const addedAudio = addClip(createDocument(), clip({ kind: 'audio', trackId: 'audio-1', path: '/tmp/a.mp3' }))
    const audioDoc = addedAudio.document
    expect(() => planSeparatedClips(audioDoc, 'missing', [{ path: '/tmp/a.m4a', name: 'a' }])).toThrow(/不存在/)
    expect(() => planSeparatedClips(audioDoc, addedAudio.clip.id, [{ path: '/tmp/a.m4a', name: 'a' }])).toThrow(/只有视频片段/)
    const addedVideo = addClip(createDocument(), clip({ kind: 'video' }))
    expect(() => planSeparatedClips(addedVideo.document, addedVideo.clip.id, [])).toThrow(/没有可添加的分离结果/)
    expect(() => planSeparatedClips(addedVideo.document, addedVideo.clip.id, [{ path: '  ', name: 'a' }])).toThrow(/缺少文件路径/)
  })

  it('findFreeStart 按现有找空隙方式步进，找不到时抛中文错误', () => {
    const document = addClip(createDocument(), clip({ kind: 'audio', trackId: 'audio-1', startUs: 0, durationUs: 2_000_000 })).document
    expect(findFreeStart(document, 'audio-1', 0, 2_000_000)).toBe(2_000_000)
    expect(findFreeStart(document, 'audio-1', 5_000_000, 2_000_000)).toBe(5_000_000)
    // 0–120s 连续被占满（60 步都冲突），找不到空位时报错。
    const full = addClip(
      createDocument(),
      clip({ kind: 'audio', trackId: 'audio-1', startUs: 0, durationUs: 120_000_000 }),
    ).document
    expect(() => findFreeStart(full, 'audio-1', 0, 1_000_000)).toThrow(/没有足够的空位/)
  })

  it('editor-core.js 浏览器副本的分离函数与 editor-core.ts 输出一致', () => {
    const js = loadEditorCoreJs()
    const samples: Array<Record<string, unknown>> = [
      { kind: 'video', path: '/tmp/a.mp4' },
      { kind: 'video', path: '' },
      { kind: 'audio', path: '/tmp/a.mp3' },
      { kind: 'image', path: '/tmp/a.png' },
      { kind: 'text', path: '' },
    ]
    for (const sample of samples) {
      expect(js.canSeparateAudio(sample), JSON.stringify(sample)).toBe(canSeparateAudio(sample as any))
    }
    const roles: Array<'audio' | 'vocal' | 'accompaniment'> = ['audio', 'vocal', 'accompaniment']
    for (const role of roles) {
      expect(js.separationRoleLabel(role)).toBe(separationRoleLabel(role))
      expect(js.separationClipName('镜头.mp4', role)).toBe(separationClipName('镜头.mp4', role))
    }
    // 同一份文档（含撤销历史）分别用 TS 与 JS 副本规划，结果结构一致
    const baseAdded = addClip(js.createDocument(), clip({ kind: 'video', startUs: 1_000_000, durationUs: 2_000_000 }))
    const base = baseAdded.document
    const videoId = baseAdded.clip.id
    const files: Array<{ path: string; name: string; role: 'vocal' | 'accompaniment' }> = [
      { path: '/tmp/sep/vocal.m4a', name: '镜头-人声', role: 'vocal' },
      { path: '/tmp/sep/accomp.m4a', name: '镜头-伴奏', role: 'accompaniment' },
    ]
    const tsPlanned = planSeparatedClips(base as any, videoId, files)
    const jsPlanned = js.planSeparatedClips(base, videoId, files)
    expect(jsPlanned.tracks.map((track: any) => ({ kind: track.kind, name: track.name, locked: track.locked })))
      .toEqual(tsPlanned.tracks.map(track => ({ kind: track.kind, name: track.name, locked: track.locked })))
    expect(jsPlanned.clips.map((item: any) => ({ name: item.name, kind: item.kind, startUs: item.startUs, durationUs: item.durationUs, path: item.path })))
      .toEqual(tsPlanned.clips.map(item => ({ name: item.name, kind: item.kind, startUs: item.startUs, durationUs: item.durationUs, path: item.path })))
    expect(jsPlanned.document.tracks.length).toBe(tsPlanned.document.tracks.length)
    expect(jsPlanned.document.clips.length).toBe(tsPlanned.document.clips.length)
    expect(jsPlanned.document.undo.length).toBe(tsPlanned.document.undo.length)
    // 错误分支一致
    const audioAdded = js.addClip(js.createDocument(), clip({ kind: 'audio', trackId: 'audio-1', path: '/tmp/a.mp3' }))
    expect(() => js.planSeparatedClips(audioAdded.document, audioAdded.clip.id, files)).toThrow(/只有视频片段/)
  })
})
