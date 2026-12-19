import { describe, expect, it } from 'vitest'
import { cameraPath, compareSummaryText, frameTime, keyframeList, lumaAt, trackDotsAtFrame } from '../src/client/director/tracking-workspace/overlay-data.ts'
import type { StageReconstruction } from '../src/contract/stage.ts'

function fakeReconstruction(): StageReconstruction {
  return {
    sourceAssetId: 'asset-1' as never,
    video: { assetId: 'asset-1' as never, width: 640, height: 360, fps: 30, durationSeconds: 2 },
    analysis: {
      shotCuts: [],
      keyframes: [2, 0, 2],
      tracks: [
        { frame: 0, trackId: 't0', x: 10, y: 20 },
        { frame: 0, trackId: 't1', x: 30, y: 40 },
        { frame: 1, trackId: 't0', x: 12, y: 22 },
      ],
      intrinsics: { focalLength: 800, principalPoint: [320, 180] },
      cameraSolves: [
        { frame: 1, position: [1, 0, 0], rotation: [0, 0, 0] },
        { frame: 0, position: [0, 0, 0], rotation: [0, 0, 0] },
      ],
      sparsePoints: [],
    },
    actors: [],
    tiers: [],
  }
}

describe('tracking workspace: 界面投影', () => {
  it('指定帧的跟踪点', () => {
    const dots = trackDotsAtFrame(fakeReconstruction(), 0)
    expect(dots).toHaveLength(2)
    expect(dots[0]).toEqual({ trackId: 't0', x: 10, y: 20 })
    expect(trackDotsAtFrame(fakeReconstruction(), 5)).toEqual([])
    expect(trackDotsAtFrame(undefined, 0)).toEqual([])
  })

  it('相机路径按帧排序', () => {
    expect(cameraPath(fakeReconstruction())).toEqual([[0, 0, 0], [1, 0, 0]])
    expect(cameraPath(undefined)).toEqual([])
  })

  it('关键帧去重升序', () => {
    expect(keyframeList(fakeReconstruction())).toEqual([0, 2])
  })

  it('帧时间换算', () => {
    expect(frameTime(30, 30)).toBe(1)
    expect(frameTime(-5, 0)).toBe(0)
  })

  it('取样亮度', () => {
    const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255])
    expect(lumaAt(rgba, 2, 0, 0)).toBeCloseTo(0.2126 * 255, 3)
    expect(lumaAt(rgba, 2, 1, 0)).toBeCloseTo(0.7152 * 255, 3)
    expect(lumaAt(rgba, 2, 9, 9)).toBe(0)
  })

  it('对比摘要文字', () => {
    expect(compareSummaryText(0.1, 0.75)).toBe('MAE 25.5 · IoU 0.750')
    expect(compareSummaryText(0, null)).toBe('MAE 0.0')
  })
})
