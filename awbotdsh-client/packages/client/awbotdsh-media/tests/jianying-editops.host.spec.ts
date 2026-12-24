// @vitest-environment node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { beforeAll, describe, expect, it } from 'vitest'

/**
 * panel/jianying-editops.js 的纯函数行为：在只有 window: {} 的沙箱中加载，
 * 通过 window.JianyingEditOps 调用全部导出。
 */

interface Marker {
  id: string
  timeUs: number
  name: string
  color: string
}

interface Track {
  id: string
  kind: 'video' | 'audio' | 'text'
  name: string
  locked: boolean
  muted: boolean
  hidden: boolean
}

interface Clip {
  id: string
  trackId: string
  name: string
  path: string
  kind: 'video' | 'image' | 'audio' | 'text'
  startUs: number
  durationUs: number
  trimStartUs: number
  speed: number
  volume: number
  text: string
  reversed?: boolean
  freezeFrame?: boolean
  fadeInUs?: number
  fadeOutUs?: number
  fadeInCurve?: string
  fadeOutCurve?: string
  [key: string]: unknown
}

interface EditDoc {
  width: number
  height: number
  fps: number
  tracks: Track[]
  clips: Clip[]
  playheadUs: number
  undo: unknown[]
  redo: unknown[]
  markers?: Marker[]
  inUs?: number
  outUs?: number
}

interface EditOps {
  MARKER_COLORS: string[]
  MARKER_COLOR_HEX: Record<string, string>
  FADE_CURVES: string[]
  listMarkers(doc: EditDoc): Marker[]
  addMarker(doc: EditDoc, timeUs: number, name?: string, color?: string): EditDoc
  updateMarker(doc: EditDoc, markerId: string, patch: { timeUs?: number; name?: string; color?: string }): EditDoc
  removeMarker(doc: EditDoc, markerId: string): EditDoc
  getRange(doc: EditDoc): { inUs: number | null; outUs: number | null }
  setIn(doc: EditDoc, us: number): EditDoc
  setOut(doc: EditDoc, us: number): EditDoc
  clearRange(doc: EditDoc): EditDoc
  closeGapAt(doc: EditDoc, trackId: string, timeUs: number): EditDoc
  closeAllGaps(doc: EditDoc, trackId: string): EditDoc
  toggleReverse(doc: EditDoc, clipId: string): EditDoc
  freezeAtPlayhead(doc: EditDoc, clipId: string, playheadUs: number, holdUs?: number): EditDoc
  evenOutLevels(doc: EditDoc): EditDoc
  editPoints(doc: EditDoc): number[]
  previousEditPoint(doc: EditDoc, us: number): number
  nextEditPoint(doc: EditDoc, us: number): number
  fadeGain(curve: string, progress: number): number
  fadeEnvelope(doc: EditDoc, clipId: string, atUs: number): number
  clipAt(doc: EditDoc, trackId: string, us: number): Clip | null
  gapAt(doc: EditDoc, trackId: string, us: number): { startUs: number; endUs: number } | null
}

const panelDir = resolve(import.meta.dirname, '../panel')
const source = readFileSync(resolve(panelDir, 'jianying-editops.js'), 'utf8')

let ops: EditOps
let runtimeWindow: { JianyingEditOps?: EditOps }

beforeAll(() => {
  runtimeWindow = {}
  runInNewContext(source, { window: runtimeWindow })
  if (runtimeWindow.JianyingEditOps === undefined) throw new Error('jianying-editops.js did not install window.JianyingEditOps')
  ops = runtimeWindow.JianyingEditOps
})

function track(id: string, kind: Track['kind'], locked = false): Track {
  return { id, kind, name: id, locked, muted: false, hidden: false }
}

function clip(overrides: Partial<Clip> = {}): Clip {
  return {
    id: 'clip-1',
    trackId: 'video-1',
    name: '镜头',
    path: '/tmp/a.mp4',
    kind: 'video',
    startUs: 0,
    durationUs: 2_000_000,
    trimStartUs: 0,
    speed: 1,
    volume: 1,
    text: '',
    ...overrides,
  }
}

function createDoc(input: { tracks?: Track[]; clips?: Clip[]; markers?: Marker[] } = {}): EditDoc {
  const document: EditDoc = {
    width: 1080,
    height: 1920,
    fps: 30,
    tracks: input.tracks ?? [track('video-1', 'video'), track('audio-1', 'audio'), track('text-1', 'text')],
    clips: input.clips ?? [],
    playheadUs: 0,
    undo: [],
    redo: [],
  }
  if (input.markers !== undefined) document.markers = input.markers
  return document
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  Object.freeze(value)
  for (const key of Object.keys(value as Record<string, unknown>)) deepFreeze((value as Record<string, unknown>)[key])
  return value
}

function snapshot(value: unknown): string {
  return JSON.stringify(value)
}

function durationOf(doc: EditDoc): number {
  return doc.clips.reduce((end, item) => Math.max(end, item.startUs + item.durationUs), 0)
}

describe('jianying-editops 模块装配', () => {
  it('挂在 window.JianyingEditOps 上并导出全部接口与常量', () => {
    const names = [
      'MARKER_COLORS', 'MARKER_COLOR_HEX', 'FADE_CURVES',
      'listMarkers', 'addMarker', 'updateMarker', 'removeMarker',
      'getRange', 'setIn', 'setOut', 'clearRange',
      'closeGapAt', 'closeAllGaps',
      'toggleReverse', 'freezeAtPlayhead', 'evenOutLevels',
      'editPoints', 'previousEditPoint', 'nextEditPoint',
      'fadeGain', 'fadeEnvelope',
      'clipAt', 'gapAt',
    ]
    for (const name of names) expect(ops, name).toHaveProperty(name)
    expect(ops.MARKER_COLORS).toEqual(['white', 'yellow', 'green', 'blue', 'purple', 'red'])
    expect(ops.MARKER_COLOR_HEX).toEqual({
      white: '#EDEDEA',
      yellow: '#F2B33D',
      green: '#6CC08B',
      blue: '#5B9BF0',
      purple: '#B07CF0',
      red: '#F0503C',
    })
    expect(ops.FADE_CURVES).toEqual(['linear', 'easeIn', 'easeOut', 'smooth'])
  })
})

describe('标记（Marker）', () => {
  it('缺省返回空数组，添加时默认空名与 yellow 色，id 为 mk-<序号> 且不与已有 id 重复', () => {
    const base = createDoc()
    expect(ops.listMarkers(base)).toEqual([])
    const added = ops.addMarker(base, 3_000_000)
    expect(added.markers).toHaveLength(1)
    const marker = added.markers![0]!
    expect(marker.id).toMatch(/^mk-\d+$/)
    expect(marker.timeUs).toBe(3_000_000)
    expect(marker.name).toBe('')
    expect(marker.color).toBe('yellow')
    // 与已有 id 冲突时跳过：手动放一个等于下一次可能生成的 id 的标记。
    const taken = createDoc()
    taken.markers = [{ id: 'mk-1', timeUs: 0, name: '已有', color: 'red' }, { id: 'mk-2', timeUs: 0, name: '已有2', color: 'blue' }]
    const next = ops.addMarker(taken, 1_000_000, '新标记', 'green')
    const ids = next.markers!.map(item => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(next.markers![2]!).toEqual({ id: next.markers![2]!.id, timeUs: 1_000_000, name: '新标记', color: 'green' })
  })

  it('只接受六种颜色，非法颜色回退为 yellow；负时间钳制到 0', () => {
    let document = createDoc()
    for (const color of ['white', 'yellow', 'green', 'blue', 'purple', 'red']) {
      document = ops.addMarker(document, 1_000_000, color, color)
    }
    expect(document.markers!.map(item => item.color)).toEqual(['white', 'yellow', 'green', 'blue', 'purple', 'red'])
    const fallback = ops.addMarker(createDoc(), 500_000, '坏颜色', 'magenta')
    expect(fallback.markers![0]!.color).toBe('yellow')
    const negative = ops.addMarker(createDoc(), -1_000_000)
    expect(negative.markers![0]!.timeUs).toBe(0)
  })

  it('listMarkers 按 timeUs 升序返回且不修改文档', () => {
    let document = createDoc()
    document = ops.addMarker(document, 5_000_000, '后')
    document = ops.addMarker(document, 1_000_000, '前')
    document = ops.addMarker(document, 3_000_000, '中')
    const before = snapshot(document)
    const listed = ops.listMarkers(document)
    expect(listed.map(item => item.name)).toEqual(['前', '中', '后'])
    expect(listed.map(item => item.timeUs)).toEqual([1_000_000, 3_000_000, 5_000_000])
    expect(snapshot(document)).toBe(before)
  })

  it('updateMarker 修改时间/名称/颜色，不存在时抛错，非法颜色抛错', () => {
    let document = ops.addMarker(createDoc(), 1_000_000, '原名', 'blue')
    const id = document.markers![0]!.id
    const before = snapshot(document)
    const updated = ops.updateMarker(document, id, { timeUs: 4_000_000, name: '改名', color: 'red' })
    expect(updated.markers![0]).toEqual({ id, timeUs: 4_000_000, name: '改名', color: 'red' })
    expect(snapshot(document)).toBe(before)
    expect(() => ops.updateMarker(document, 'mk-missing', { name: 'x' })).toThrow('标记 mk-missing 不存在')
    expect(() => ops.updateMarker(document, id, { color: 'magenta' })).toThrow(/颜色/)
    expect(() => ops.updateMarker(document, id, { color: 'magenta' })).toThrow(/不支持/)
  })

  it('removeMarker 删除标记，不存在则原样返回', () => {
    let document = ops.addMarker(createDoc(), 1_000_000, 'a')
    document = ops.addMarker(document, 2_000_000, 'b')
    const firstId = document.markers![0]!.id
    const before = snapshot(document)
    const removed = ops.removeMarker(document, firstId)
    expect(removed.markers!.map(item => item.name)).toEqual(['b'])
    expect(snapshot(document)).toBe(before)
    expect(ops.removeMarker(document, 'mk-none')).toBe(document)
  })
})

describe('入出点（In/Out）', () => {
  it('设置、读取与清除入出点', () => {
    const base = createDoc()
    expect(ops.getRange(base)).toEqual({ inUs: null, outUs: null })
    let document = ops.setIn(base, 1_000_000)
    expect(ops.getRange(document)).toEqual({ inUs: 1_000_000, outUs: null })
    document = ops.setOut(document, 5_000_000)
    expect(ops.getRange(document)).toEqual({ inUs: 1_000_000, outUs: 5_000_000 })
    const cleared = ops.clearRange(document)
    expect(ops.getRange(cleared)).toEqual({ inUs: null, outUs: null })
    // 入参未被修改
    expect(base.inUs).toBeUndefined()
    expect(base.outUs).toBeUndefined()
  })

  it('入点不早于 0，且必须早于出点', () => {
    expect(ops.getRange(ops.setIn(createDoc(), -500_000)).inUs).toBe(0)
    expect(ops.getRange(ops.setOut(createDoc(), -500_000)).outUs).toBe(0)
    const ranged = ops.setOut(ops.setIn(createDoc(), 1_000_000), 2_000_000)
    expect(() => ops.setIn(ranged, 2_000_000)).toThrow('入点必须早于出点')
    expect(() => ops.setIn(ranged, 3_000_000)).toThrow('入点必须早于出点')
    expect(() => ops.setOut(ranged, 1_000_000)).toThrow('入点必须早于出点')
    expect(() => ops.setOut(ranged, 500_000)).toThrow('入点必须早于出点')
    // 合法的反向调整顺序：先改出点再改入点
    const widened = ops.setOut(ranged, 4_000_000)
    expect(ops.getRange(ops.setIn(widened, 3_000_000))).toEqual({ inUs: 3_000_000, outUs: 4_000_000 })
  })
})

describe('关闭空隙（Close gaps）', () => {
  it('closeGapAt 关闭间隙并把右侧片段整体左移，其他轨道不受影响', () => {
    const document = createDoc({
      clips: [
        clip({ id: 'clip-1', trackId: 'video-1', startUs: 0, durationUs: 1_000_000 }),
        clip({ id: 'clip-2', trackId: 'video-1', startUs: 2_000_000, durationUs: 1_000_000 }),
        clip({ id: 'clip-3', trackId: 'audio-1', startUs: 2_000_000, durationUs: 1_000_000 }),
      ],
    })
    const before = snapshot(document)
    const closed = ops.closeGapAt(document, 'video-1', 1_500_000)
    const video = closed.clips.filter(item => item.trackId === 'video-1').sort((a, b) => a.startUs - b.startUs)
    expect(video.map(item => item.startUs)).toEqual([0, 1_000_000])
    expect(video.map(item => item.durationUs)).toEqual([1_000_000, 1_000_000])
    const audio = closed.clips.filter(item => item.trackId === 'audio-1')
    expect(audio.map(item => item.startUs)).toEqual([2_000_000])
    expect(snapshot(document)).toBe(before)
  })

  it('closeGapAt 在片段内、末尾空隙或轨道不存在时原样返回', () => {
    const document = createDoc({
      clips: [
        clip({ id: 'clip-1', trackId: 'video-1', startUs: 0, durationUs: 1_000_000 }),
        clip({ id: 'clip-2', trackId: 'video-1', startUs: 2_000_000, durationUs: 1_000_000 }),
      ],
    })
    expect(ops.closeGapAt(document, 'video-1', 500_000)).toBe(document)
    expect(ops.closeGapAt(document, 'video-1', 3_500_000)).toBe(document)
    expect(ops.closeGapAt(document, 'no-track', 1_500_000)).toBe(document)
  })

  it('closeGapAt 关闭片头空隙（左侧无片段时起点为 0）', () => {
    const document = createDoc({
      clips: [
        clip({ id: 'clip-1', trackId: 'video-1', startUs: 2_000_000, durationUs: 1_000_000 }),
        clip({ id: 'clip-2', trackId: 'video-1', startUs: 4_000_000, durationUs: 1_000_000 }),
      ],
    })
    const closed = ops.closeGapAt(document, 'video-1', 500_000)
    const video = closed.clips.filter(item => item.trackId === 'video-1').sort((a, b) => a.startUs - b.startUs)
    expect(video.map(item => item.startUs)).toEqual([0, 2_000_000])
  })

  it('closeAllGaps 把轨道片段紧排到 0，保持顺序、时长与其他轨道不变', () => {
    const document = createDoc({
      clips: [
        clip({ id: 'clip-1', trackId: 'video-1', startUs: 5_000_000, durationUs: 1_000_000 }),
        clip({ id: 'clip-2', trackId: 'video-1', startUs: 8_000_000, durationUs: 2_000_000 }),
        clip({ id: 'clip-3', trackId: 'video-1', startUs: 12_000_000, durationUs: 500_000 }),
        clip({ id: 'clip-4', trackId: 'audio-1', startUs: 8_000_000, durationUs: 1_000_000 }),
      ],
    })
    const before = snapshot(document)
    const closed = ops.closeAllGaps(document, 'video-1')
    const video = closed.clips.filter(item => item.trackId === 'video-1').sort((a, b) => a.startUs - b.startUs)
    expect(video.map(item => item.id)).toEqual(['clip-1', 'clip-2', 'clip-3'])
    expect(video.map(item => item.startUs)).toEqual([0, 1_000_000, 3_000_000])
    expect(video.map(item => item.durationUs)).toEqual([1_000_000, 2_000_000, 500_000])
    expect(closed.clips.filter(item => item.trackId === 'audio-1').map(item => item.startUs)).toEqual([8_000_000])
    expect(snapshot(document)).toBe(before)
    // 已紧排时原样返回
    expect(ops.closeAllGaps(closed, 'video-1')).toBe(closed)
    // 轨道不存在 / 空轨道原样返回
    expect(ops.closeAllGaps(document, 'no-track')).toBe(document)
    expect(ops.closeAllGaps(document, 'text-1')).toBe(document)
  })
})

describe('倒放与定格帧', () => {
  it('toggleReverse 切换 reversed 并保留其他字段；轨道锁定或片段不存在抛错', () => {
    const document = createDoc({ clips: [clip({ id: 'clip-1', scale: 150, opacity: 0.5 })] })
    const before = snapshot(document)
    const on = ops.toggleReverse(document, 'clip-1')
    expect(on.clips[0]!.reversed).toBe(true)
    expect(on.clips[0]!.scale).toBe(150)
    expect(on.clips[0]!.opacity).toBe(0.5)
    expect(snapshot(document)).toBe(before)
    const off = ops.toggleReverse(on, 'clip-1')
    expect(off.clips[0]!.reversed).toBe(false)
    expect(() => ops.toggleReverse(document, 'clip-missing')).toThrow(/不存在/)
    const locked = createDoc({ tracks: [track('video-1', 'video', true)], clips: [clip({ id: 'clip-1' })] })
    expect(() => ops.toggleReverse(locked, 'clip-1')).toThrow(/已锁定/)
  })

  it('freezeAtPlayhead 在播放头处切开并插入定格段，后续同轨片段顺延', () => {
    const document = createDoc({
      clips: [
        clip({ id: 'clip-1', trackId: 'video-1', startUs: 0, durationUs: 4_000_000 }),
        clip({ id: 'clip-2', trackId: 'video-1', startUs: 4_000_000, durationUs: 2_000_000 }),
        clip({ id: 'clip-3', trackId: 'audio-1', startUs: 4_000_000, durationUs: 2_000_000 }),
      ],
    })
    const before = snapshot(document)
    expect(durationOf(document)).toBe(6_000_000)
    const frozen = ops.freezeAtPlayhead(document, 'clip-1', 2_000_000, 500_000)
    const video = frozen.clips.filter(item => item.trackId === 'video-1').sort((a, b) => a.startUs - b.startUs)
    expect(video).toHaveLength(4)
    expect(video.map(item => [item.startUs, item.durationUs])).toEqual([
      [0, 2_000_000],
      [2_000_000, 500_000],
      [2_500_000, 2_000_000],
      [4_500_000, 2_000_000],
    ])
    expect(video[1]!.freezeFrame).toBe(true)
    expect(video[0]!.freezeFrame).toBeUndefined()
    expect(video[2]!.freezeFrame).toBeUndefined()
    expect(video[2]!.trimStartUs).toBe(2_000_000)
    expect(video[3]!.id).toBe('clip-2')
    // 总时长顺延 holdUs
    expect(durationOf(frozen)).toBe(6_500_000)
    // 其他轨道不动
    expect(frozen.clips.find(item => item.id === 'clip-3')!.startUs).toBe(4_000_000)
    // 新 id 与已有 id 不重复
    const ids = frozen.clips.map(item => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(video[1]!.id).toMatch(/^clip-\d+$/)
    expect(video[2]!.id).toMatch(/^clip-\d+$/)
    expect(['clip-1', 'clip-2', 'clip-3']).not.toContain(video[1]!.id)
    // 入参未被修改
    expect(snapshot(document)).toBe(before)
  })

  it('freezeAtPlayhead 默认保持 1 秒并保留 reversed', () => {
    const document = createDoc({
      clips: [clip({ id: 'clip-1', startUs: 0, durationUs: 4_000_000, reversed: true })],
    })
    const frozen = ops.freezeAtPlayhead(document, 'clip-1', 2_000_000)
    const video = frozen.clips.filter(item => item.trackId === 'video-1').sort((a, b) => a.startUs - b.startUs)
    expect(video.map(item => item.durationUs)).toEqual([2_000_000, 1_000_000, 2_000_000])
    expect(video[1]!.freezeFrame).toBe(true)
    expect(video[1]!.reversed).toBe(true)
    expect(video[2]!.startUs).toBe(3_000_000)
    expect(durationOf(frozen)).toBe(5_000_000)
  })

  it('freezeAtPlayhead 校验切割点离边缘至少 100000 微秒、片段/轨道/时长合法', () => {
    const document = createDoc({
      clips: [clip({ id: 'clip-1', startUs: 1_000_000, durationUs: 2_000_000 })],
    })
    expect(() => ops.freezeAtPlayhead(document, 'clip-1', 1_000_000)).toThrow('切割点离片段边缘太近')
    expect(() => ops.freezeAtPlayhead(document, 'clip-1', 1_050_000)).toThrow('切割点离片段边缘太近')
    expect(() => ops.freezeAtPlayhead(document, 'clip-1', 2_950_000)).toThrow('切割点离片段边缘太近')
    expect(() => ops.freezeAtPlayhead(document, 'clip-1', 3_000_000)).toThrow('切割点离片段边缘太近')
    expect(() => ops.freezeAtPlayhead(document, 'clip-1', 0)).toThrow('切割点离片段边缘太近')
    expect(() => ops.freezeAtPlayhead(document, 'clip-1', 2_000_000, 50_000)).toThrow(/定格/)
    expect(() => ops.freezeAtPlayhead(document, 'clip-missing', 2_000_000)).toThrow(/不存在/)
    const locked = createDoc({
      tracks: [track('video-1', 'video', true)],
      clips: [clip({ id: 'clip-1', startUs: 0, durationUs: 2_000_000 })],
    })
    expect(() => ops.freezeAtPlayhead(locked, 'clip-1', 1_000_000)).toThrow(/已锁定/)
    // 恰好留 100000 微秒可以通过
    const ok = ops.freezeAtPlayhead(document, 'clip-1', 1_100_000, 100_000)
    expect(ok.clips.filter(item => item.trackId === 'video-1')).toHaveLength(3)
    expect(durationOf(ok)).toBe(3_100_000)
  })

  it('evenOutLevels 把所有音频/视频片段音量统一为 1，其他字段与文字片段不变', () => {
    const document = createDoc({
      clips: [
        clip({ id: 'clip-1', kind: 'video', volume: 0.5 }),
        clip({ id: 'clip-2', kind: 'audio', trackId: 'audio-1', volume: 1.5 }),
        clip({ id: 'clip-3', kind: 'text', trackId: 'text-1', volume: 0.2, text: '字幕' }),
        clip({ id: 'clip-4', kind: 'video', trackId: 'video-1', startUs: 3_000_000, volume: 0.8 }),
      ],
    })
    const before = snapshot(document)
    const leveled = ops.evenOutLevels(document)
    expect(leveled.clips.map(item => item.volume)).toEqual([1, 1, 0.2, 1])
    expect(leveled.clips[2]!.text).toBe('字幕')
    expect(snapshot(document)).toBe(before)
  })

  it('evenOutLevels 在所有音频/视频片段音量已相同时原样返回', () => {
    const allOne = createDoc({
      clips: [
        clip({ id: 'clip-1', kind: 'video', volume: 1 }),
        clip({ id: 'clip-2', kind: 'audio', trackId: 'audio-1', volume: 1 }),
      ],
    })
    expect(ops.evenOutLevels(allOne)).toBe(allOne)
    const allSame = createDoc({
      clips: [
        clip({ id: 'clip-1', kind: 'video', volume: 0.7 }),
        clip({ id: 'clip-2', kind: 'audio', trackId: 'audio-1', volume: 0.7 }),
      ],
    })
    expect(ops.evenOutLevels(allSame)).toBe(allSame)
    const onlyText = createDoc({ clips: [clip({ id: 'clip-1', kind: 'text', trackId: 'text-1', volume: 0.3 })] })
    expect(ops.evenOutLevels(onlyText)).toBe(onlyText)
    expect(ops.evenOutLevels(createDoc())).toEqual(createDoc())
  })
})

describe('剪辑点跳转', () => {
  const document = createDoc({
    clips: [
      clip({ id: 'clip-1', trackId: 'video-1', startUs: 0, durationUs: 2_000_000 }),
      clip({ id: 'clip-2', trackId: 'audio-1', startUs: 1_000_000, durationUs: 1_000_000 }),
      clip({ id: 'clip-3', trackId: 'video-1', startUs: 4_000_000, durationUs: 1_000_000 }),
    ],
  })

  it('editPoints 返回所有起止时间去重升序数组并含 0', () => {
    expect(ops.editPoints(document)).toEqual([0, 1_000_000, 2_000_000, 4_000_000, 5_000_000])
    expect(ops.editPoints(createDoc())).toEqual([0])
  })

  it('previousEditPoint 取严格小于 us 的最大剪辑点，没有返回 0', () => {
    expect(ops.previousEditPoint(document, 0)).toBe(0)
    expect(ops.previousEditPoint(document, 500_000)).toBe(0)
    expect(ops.previousEditPoint(document, 1_000_000)).toBe(0)
    expect(ops.previousEditPoint(document, 1_500_000)).toBe(1_000_000)
    expect(ops.previousEditPoint(document, 5_000_000)).toBe(4_000_000)
    expect(ops.previousEditPoint(document, 9_000_000)).toBe(5_000_000)
    expect(ops.previousEditPoint(createDoc(), 1_000_000)).toBe(0)
  })

  it('nextEditPoint 取严格大于 us 的最小剪辑点，没有返回文档总时长', () => {
    expect(ops.nextEditPoint(document, 0)).toBe(1_000_000)
    expect(ops.nextEditPoint(document, 500_000)).toBe(1_000_000)
    expect(ops.nextEditPoint(document, 1_000_000)).toBe(2_000_000)
    expect(ops.nextEditPoint(document, 4_500_000)).toBe(5_000_000)
    expect(ops.nextEditPoint(document, 5_000_000)).toBe(5_000_000)
    expect(ops.nextEditPoint(document, 9_000_000)).toBe(5_000_000)
    expect(ops.nextEditPoint(createDoc(), 0)).toBe(0)
  })
})

describe('淡入淡出增益与包络', () => {
  it('四种曲线在 0 / 0.5 / 1 处取值正确，越界先 clamp，未知曲线按 linear', () => {
    expect(ops.fadeGain('linear', 0)).toBe(0)
    expect(ops.fadeGain('linear', 0.5)).toBe(0.5)
    expect(ops.fadeGain('linear', 1)).toBe(1)
    expect(ops.fadeGain('easeIn', 0)).toBe(0)
    expect(ops.fadeGain('easeIn', 0.5)).toBe(0.125)
    expect(ops.fadeGain('easeIn', 1)).toBe(1)
    expect(ops.fadeGain('easeOut', 0)).toBe(0)
    expect(ops.fadeGain('easeOut', 0.5)).toBe(0.875)
    expect(ops.fadeGain('easeOut', 1)).toBe(1)
    expect(ops.fadeGain('smooth', 0)).toBe(0)
    expect(ops.fadeGain('smooth', 0.5)).toBe(0.5)
    expect(ops.fadeGain('smooth', 1)).toBe(1)
    expect(ops.fadeGain('easeIn', -1)).toBe(0)
    expect(ops.fadeGain('easeOut', -1)).toBe(0)
    expect(ops.fadeGain('easeOut', 2)).toBe(1)
    expect(ops.fadeGain('unknown', 0.25)).toBe(0.25)
    expect(ops.fadeGain('unknown', 1.5)).toBe(1)
  })

  it('fadeEnvelope 取淡入与淡出的较小值，片段外返回 1', () => {
    const document = createDoc({
      clips: [
        clip({
          id: 'clip-1',
          startUs: 1_000_000,
          durationUs: 4_000_000,
          fadeInUs: 1_000_000,
          fadeInCurve: 'linear',
          fadeOutUs: 2_000_000,
          fadeOutCurve: 'easeOut',
        }),
        clip({ id: 'clip-2', trackId: 'audio-1', startUs: 0, durationUs: 2_000_000, fadeInUs: 0, fadeOutUs: 0 }),
      ],
    })
    expect(ops.fadeEnvelope(document, 'clip-1', 0)).toBe(1)
    expect(ops.fadeEnvelope(document, 'clip-1', 1_000_000)).toBe(0)
    expect(ops.fadeEnvelope(document, 'clip-1', 1_500_000)).toBe(0.5)
    expect(ops.fadeEnvelope(document, 'clip-1', 2_000_000)).toBe(1)
    expect(ops.fadeEnvelope(document, 'clip-1', 3_000_000)).toBe(1)
    expect(ops.fadeEnvelope(document, 'clip-1', 4_000_000)).toBe(0.875)
    expect(ops.fadeEnvelope(document, 'clip-1', 5_000_000)).toBe(0)
    expect(ops.fadeEnvelope(document, 'clip-1', 6_000_000)).toBe(1)
    expect(ops.fadeEnvelope(document, 'clip-2', 1_000_000)).toBe(1)
    expect(ops.fadeEnvelope(document, 'missing', 1_000_000)).toBe(1)
  })

  it('fadeEnvelope 在淡入淡出重叠时取 Math.min(inGain, outGain)', () => {
    const document = createDoc({
      clips: [
        clip({
          id: 'clip-1',
          startUs: 0,
          durationUs: 2_000_000,
          fadeInUs: 2_000_000,
          fadeInCurve: 'easeIn',
          fadeOutUs: 2_000_000,
          fadeOutCurve: 'easeOut',
        }),
      ],
    })
    // 1/4 处：inGain = 0.25³ = 0.015625，outGain = easeOut(0.75) = 1 - 0.25³ = 0.984375
    expect(ops.fadeEnvelope(document, 'clip-1', 500_000)).toBeCloseTo(0.015625, 10)
    // 3/4 处：inGain = 0.75³ = 0.421875，outGain = easeOut(0.25) = 1 - 0.75³ = 0.578125
    expect(ops.fadeEnvelope(document, 'clip-1', 1_500_000)).toBeCloseTo(0.421875, 10)
    // 中点：两侧相等
    expect(ops.fadeEnvelope(document, 'clip-1', 1_000_000)).toBeCloseTo(0.125, 10)
  })
})

describe('草稿体检辅助', () => {
  const document = createDoc({
    clips: [
      clip({ id: 'clip-1', trackId: 'video-1', startUs: 1_000_000, durationUs: 1_000_000 }),
      clip({ id: 'clip-2', trackId: 'video-1', startUs: 4_000_000, durationUs: 1_000_000 }),
      clip({ id: 'clip-3', trackId: 'audio-1', startUs: 7_000_000, durationUs: 1_000_000 }),
    ],
  })

  it('clipAt 返回 us 处片段（半开区间），否则 null', () => {
    expect(ops.clipAt(document, 'video-1', 1_000_000)?.id).toBe('clip-1')
    expect(ops.clipAt(document, 'video-1', 1_500_000)?.id).toBe('clip-1')
    expect(ops.clipAt(document, 'video-1', 2_000_000)).toBeNull()
    expect(ops.clipAt(document, 'video-1', 500_000)).toBeNull()
    expect(ops.clipAt(document, 'video-1', 4_500_000)?.id).toBe('clip-2')
    expect(ops.clipAt(document, 'no-track', 1_500_000)).toBeNull()
  })

  it('gapAt 返回 us 所在空隙范围，片段内或超出文档范围返回 null', () => {
    // 片头空隙（左侧无片段时起点为 0）
    expect(ops.gapAt(document, 'video-1', 500_000)).toEqual({ startUs: 0, endUs: 1_000_000 })
    // 片段之间空隙
    expect(ops.gapAt(document, 'video-1', 2_500_000)).toEqual({ startUs: 2_000_000, endUs: 4_000_000 })
    // 空隙右边界紧挨下一个片段
    expect(ops.gapAt(document, 'video-1', 3_999_999)).toEqual({ startUs: 2_000_000, endUs: 4_000_000 })
    // 片段内
    expect(ops.gapAt(document, 'video-1', 1_000_000)).toBeNull()
    expect(ops.gapAt(document, 'video-1', 4_500_000)).toBeNull()
    // 片段结束后：文档总时长由其他轨道（audio-1 到 8s）决定，属于空隙
    expect(ops.gapAt(document, 'video-1', 5_000_000)).toEqual({ startUs: 5_000_000, endUs: 8_000_000 })
    expect(ops.gapAt(document, 'video-1', 7_500_000)).toEqual({ startUs: 5_000_000, endUs: 8_000_000 })
    // 文档末尾之外不再算空隙
    expect(ops.gapAt(document, 'video-1', 8_000_000)).toBeNull()
    // 未知轨道：整段都是空隙
    expect(ops.gapAt(document, 'no-track', 1_500_000)).toEqual({ startUs: 0, endUs: 8_000_000 })
  })
})

describe('不可变性（不修改入参）', () => {
  it('所有写操作在冻结的输入文档上都能运行且原文档保持不变', () => {
    const original = createDoc({
      tracks: [track('video-1', 'video'), track('audio-1', 'audio'), track('text-1', 'text')],
      clips: [
        clip({ id: 'clip-1', trackId: 'video-1', startUs: 0, durationUs: 2_000_000, volume: 0.5 }),
        clip({ id: 'clip-2', trackId: 'video-1', startUs: 3_000_000, durationUs: 2_000_000, volume: 1.5 }),
        clip({ id: 'clip-3', trackId: 'audio-1', startUs: 1_000_000, durationUs: 1_000_000, volume: 0.8 }),
      ],
      markers: [{ id: 'mk-1', timeUs: 2_000_000, name: '已有', color: 'blue' }],
    })
    const before = snapshot(original)
    deepFreeze(original)

    let document = ops.addMarker(original, 1_000_000, '新标记', 'green')
    document = ops.updateMarker(document, 'mk-1', { name: '改名', color: 'red', timeUs: 500_000 })
    document = ops.removeMarker(document, 'mk-2')
    document = ops.setIn(document, 100_000)
    document = ops.setOut(document, 4_000_000)
    document = ops.closeGapAt(document, 'video-1', 2_500_000)
    document = ops.toggleReverse(document, 'clip-1')
    document = ops.freezeAtPlayhead(document, 'clip-2', 3_500_000, 500_000)
    document = ops.evenOutLevels(document)
    // 查询类函数也不修改入参
    ops.listMarkers(original)
    ops.getRange(original)
    ops.editPoints(original)
    ops.previousEditPoint(original, 1_500_000)
    ops.nextEditPoint(original, 1_500_000)
    ops.fadeEnvelope(original, 'clip-1', 1_000_000)
    ops.clipAt(original, 'video-1', 1_000_000)
    ops.gapAt(original, 'video-1', 2_500_000)
    expect(snapshot(document)).not.toBe(before)
    expect(ops.getRange(ops.clearRange(document))).toEqual({ inUs: null, outUs: null })
    // 冻结的原始文档被任何写操作修改都会在严格模式下抛错，走到这里说明未被改动
    expect(snapshot(original)).toBe(before)
  })
})
