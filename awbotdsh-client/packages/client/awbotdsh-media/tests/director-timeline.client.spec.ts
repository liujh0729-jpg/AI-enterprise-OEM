import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  fitRange, frameToX, hitKeyframe, keysInRect, panBy, rectContainsPoint,
  rectFromPoints, tickStep, visibleTicks, xToFrame, xToFrameSnapped, zoomAt, type TimeView,
} from '../src/client/director/timeline/frame-mapping.ts'
import { Playhead } from '../src/client/director/timeline/Playhead.tsx'
import { DopeSheet } from '../src/client/director/timeline/DopeSheet.tsx'
import { CurveEditor } from '../src/client/director/timeline/CurveEditor.tsx'
import { SequencerEditor } from '../src/client/director/timeline/SequencerEditor.tsx'
import { NlaEditor } from '../src/client/director/timeline/NlaEditor.tsx'
import { MarkerEditor } from '../src/client/director/timeline/MarkerEditor.tsx'
import type { StageFCurve, StageNlaTrack, StageStrip } from '../src/contract/stage.ts'

const render = (element: Parameters<typeof renderToStaticMarkup>[0]): string => renderToStaticMarkup(element)
const VIEW: TimeView = { zoom: 10, scroll: 0 }

describe('timeline: 帧映射', () => {
  it('帧与像素互转', () => {
    expect(frameToX(VIEW, 5)).toBe(50)
    expect(xToFrame(VIEW, 50)).toBe(5)
    expect(xToFrameSnapped({ zoom: 3, scroll: 0 }, 7)).toBe(2)
  })

  it('缩放锚定光标下的帧', () => {
    const before = xToFrame(VIEW, 120)
    const zoomed = zoomAt(VIEW, 120, 2)
    expect(xToFrame(zoomed, 120)).toBeCloseTo(before, 6)
    expect(zoomed.zoom).toBe(20)
  })

  it('平移不越过第 0 帧', () => {
    expect(panBy(VIEW, -100)).toEqual({ zoom: 10, scroll: 10 })
    expect(panBy(VIEW, 100)).toEqual({ zoom: 10, scroll: 0 })
  })

  it('适配范围', () => {
    const fitted = fitRange(300, 10, 40)
    expect(fitted.zoom).toBe(10)
    expect(fitted.scroll).toBe(10)
  })

  it('框选命中', () => {
    const rect = rectFromPoints(20, 30, 5, 10)
    expect(rect).toEqual({ x0: 5, y0: 10, x1: 20, y1: 30 })
    expect(rectContainsPoint(rect, 10, 20)).toBe(true)
    expect(rectContainsPoint(rect, 30, 20)).toBe(false)
    const keys = [{ frame: 1, y: 15 }, { frame: 2, y: 15 }, { frame: 9, y: 15 }]
    // 第 2 帧 x=20 恰在矩形右边界上（含边界）。
    expect(keysInRect(rect, VIEW, keys)).toEqual([1, 2])
    expect(hitKeyframe(rect, VIEW, 1, 15)).toBe(true)
  })

  it('刻度步长随缩放变化且可整除', () => {
    const dense = tickStep({ zoom: 100, scroll: 0 }, 24, 40)
    expect(dense.stepFrames).toBe(1)
    const sparse = tickStep({ zoom: 2, scroll: 0 }, 24, 40)
    expect(sparse.stepFrames).toBeGreaterThanOrEqual(20)
    const ticks = visibleTicks({ zoom: 4, scroll: 0 }, 80, sparse.stepFrames)
    expect(ticks.length).toBeGreaterThanOrEqual(2)
    expect(ticks[0]).toBe(0)
  })
})

describe('timeline: 组件静态渲染', () => {
  const base = { frame: 2, maxFrame: 60, onSeek: () => undefined }

  it('播放头', () => {
    const html = render(createElement(Playhead, { ...base, fps: 24, playing: false, loop: true, onPlay: () => undefined, onLoop: () => undefined }))
    expect(html).toContain('2 / 60')
  })

  it('Dope Sheet', () => {
    const html = render(createElement(DopeSheet, { ...base, fps: 24, rows: [{ objectId: 'cam', label: '相机', keys: [{ frame: 0 }, { frame: 12 }] }] }))
    expect(html).toContain('相机')
  })

  it('曲线编辑器绘制关键点', () => {
    const curve: StageFCurve = {
      dataPath: 'location[0]',
      extrapolation: 'constant',
      keypoints: [
        { frame: 0, value: 0, interpolation: 'bezier', handleRight: { frame: 4, value: 1 } },
        { frame: 10, value: 2, interpolation: 'linear' },
      ],
    }
    const html = render(createElement(CurveEditor, { curves: [curve], frame: 2, maxFrame: 60, onSeek: () => undefined }))
    expect(html).toContain('location[0]')
    expect(html).toContain('<path')
  })

  it('序列器按通道画片段', () => {
    const strip: StageStrip = { id: 's1', type: 'video', channel: 0, startFrame: 0, endFrame: 30, offset: 0, opacity: 1, blendMode: 'replace' }
    const html = render(createElement(SequencerEditor, { strips: [strip], frame: 0, maxFrame: 60, onSeek: () => undefined }))
    expect(html).toContain('通道 0')
    expect(html).toContain('video')
  })

  it('NLA 轨道与开关', () => {
    const track: StageNlaTrack = { id: 't1', name: 'Walk', muted: false, solo: true, strips: [{ id: 'n1', actionId: 'a1', startFrame: 0, endFrame: 20, offset: 0, influence: 1 }] }
    const html = render(createElement(NlaEditor, { tracks: [track], frame: 0, onSeek: () => undefined }))
    expect(html).toContain('Walk')
    expect(html).toContain('a1')
  })

  it('标记列表', () => {
    const html = render(createElement(MarkerEditor, { markers: [{ frame: 5, name: '切点' }], frame: 0, onSeek: () => undefined }))
    expect(html).toContain('切点')
  })
})
