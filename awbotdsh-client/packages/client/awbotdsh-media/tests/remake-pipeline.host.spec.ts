import { describe, expect, it } from 'vitest'
import { canvasOf, evenBounds, fitLine, parseSceneTimes, parseShotJson, shotsFromCuts } from '../src/studio/remake/pipeline.ts'

describe('remake pipeline helpers', () => {
  it('parses pts_time lines and ignores other metadata', () => {
    const metadata = [
      'frame:0    pts:0       pts_time:0',
      'frame:45   pts:45000   pts_time:1.5',
      'lavfi.scene_score=0.612',
      'frame:90   pts:90000   pts_time:3.0',
      'frame:x    pts:y       pts_time:nan',
    ].join('\n')
    expect(parseSceneTimes(metadata)).toEqual([0, 1.5, 3])
    expect(parseSceneTimes('')).toEqual([])
  })

  it('turns cuts into full-coverage shot bounds', () => {
    const bounds = shotsFromCuts([1, 1.0004, 0.5, 9.99], 10)
    expect(bounds.map(bound => bound.startSec)).toEqual([0, 1])
    expect(bounds.at(-1)?.endSec).toBe(10)
  })

  it('falls back to even bounds', () => {
    const bounds = evenBounds(8, 4)
    expect(bounds).toHaveLength(4)
    expect(bounds[0]).toEqual({ startSec: 0, endSec: 2 })
    expect(evenBounds(8, 99)).toHaveLength(8)
  })

  it('parses tolerant shot JSON', () => {
    const parsed = parseShotJson('说明 {"title":"T","shots":[{"index":1,"visual":"v","video_prompt":"p"},{"index":9,"prompt":"越界"},{"index":"x"}]} 结束', 3)
    expect(parsed.title).toBe('T')
    expect(parsed.shots).toEqual([{ index: 1, visual: 'v', prompt: 'p' }])
    expect(parseShotJson('不是 JSON', 3)).toEqual({ title: '', shots: [] })
  })

  it('derives even canvas sizes from the aspect ratio', () => {
    expect(canvasOf('9:16')).toEqual({ width: 1080, height: 1920 })
    expect(canvasOf('16:9')).toEqual({ width: 1920, height: 1080 })
    expect(canvasOf('1:1')).toEqual({ width: 1920, height: 1920 })
    const [width, height] = [canvasOf('4:3').width, canvasOf('4:3').height]
    expect(width % 2).toBe(0)
    expect(height % 2).toBe(0)
    expect(canvasOf('bad')).toEqual({ width: 1080, height: 1920 })
  })

  it('bounds dialogue length to the speakable window', () => {
    const long = '这是一句非常非常长的台词内容需要截断处理'.repeat(3)
    expect(fitLine(long, 2).length).toBeLessThanOrEqual(Math.round(2 * 4.2))
    expect(fitLine('短句', 2)).toBe('短句')
  })
})
