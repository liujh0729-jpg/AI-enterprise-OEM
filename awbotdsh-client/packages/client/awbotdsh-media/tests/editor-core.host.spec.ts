import { describe, expect, it } from 'vitest'
import {
  addClip,
  addTrack,
  clipAtPlayhead,
  collapseHistory,
  createDocument,
  documentDurationUs,
  duplicateClip,
  fitView,
  moveClip,
  moveClips,
  overlapping,
  pxToUs,
  redo,
  removeClip,
  removeTrack,
  renameTrack,
  rippleDelete,
  seek,
  snapUs,
  splitClip,
  timecode,
  trimClip,
  undo,
  updateClip,
  usToPx,
  zoom,
} from '../panel/editor-core.ts'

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
    document = addClip(document, clip({ startUs: 0, durationUs: 1_000_000 })).document
    document = addClip(document, clip({ startUs: 1_000_000, durationUs: 1_000_000 })).document
    document = addClip(document, clip({ trackId: 'audio-1', startUs: 0, durationUs: 1_000_000 })).document
    const [a, b] = document.clips
    // 跨轨：video-1 的 b 移到 audio-1 的空隙。
    document = moveClip(document, b!.id, 'audio-1', 2_000_000)
    expect(document.clips.find(item => item.id === b!.id)?.trackId).toBe('audio-1')
    // 波纹删除只影响同轨：删 a（video-1 0-1s）后，audio-1 的 b 不动。
    const beforeB = document.clips.find(item => item.id === b!.id)!.startUs
    document = rippleDelete(document, a!.id)
    expect(document.clips.find(item => item.id === b!.id)?.startUs).toBe(beforeB)
    // 复制：副本紧接原片段之后（b 此时在 2s，副本落在 3s）。
    const duplicated = duplicateClip(document, b!.id)
    expect(duplicated.clip.startUs).toBe(3_000_000)
    expect(duplicated.document.clips).toHaveLength(document.clips.length + 1)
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
    document = addClip(document, clip({ trackId: 'audio-1', startUs: 2_000_000, durationUs: 1_000_000 })).document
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
})
