import { describe, expect, it } from 'vitest'
import { allowedMask, groupScenes, overlaps, parseSrtCues, sequenceReveals, timeToMs, validateRegions, type RevealRegion } from '../src/pipeline/whiteboard-reveal.js'

const srt = ['1', '00:00:01,000 --> 00:00:03,500', '第一句字幕', '', '2', '00:00:04,000 --> 00:00:08,000', '第二句字幕', ''].join('\n')

const region = (overrides: Partial<RevealRegion> = {}): RevealRegion => ({
  id: 'r1', label: '区域', subtitle: '', sequence: 1, x: 0, y: 0, width: 100, height: 100, protectedRegions: [], ...overrides,
})

describe('SRT 解析与分幕', () => {
  it('解析时间行与多行正文', () => {
    const cues = parseSrtCues(srt)
    expect(cues).toHaveLength(2)
    expect(cues[0]).toMatchObject({ startMs: 1000, endMs: 3500, text: '第一句字幕' })
  })

  it('非法或倒序时间被跳过', () => {
    expect(parseSrtCues('1\n00:00:05,000 --> 00:00:02,000\n倒序\n')).toEqual([])
    expect(parseSrtCues('garbage')).toEqual([])
  })

  it('timeToMs 支持逗点与点号，非法返回 null', () => {
    expect(timeToMs('00:01:02,500')).toBe(62500)
    expect(timeToMs('00:01:02.500')).toBe(62500)
    expect(timeToMs('abc')).toBeNull()
  })

  it('按目标跨度分幕，幕长等于字幕跨度', () => {
    const cues = parseSrtCues(Array.from({ length: 6 }, (_v, index) => `${index + 1}\n00:00:${String(index * 10).padStart(2, '0')},000 --> 00:00:${String(index * 10 + 9).padStart(2, '0')},000\n第 ${index + 1} 条\n`).join('\n'))
    const groups = groupScenes(cues, { targetSec: 20, minSec: 15, maxSec: 25 })
    expect(groups.length).toBeGreaterThan(1)
    expect(groups[0]?.sceneDurationMs).toBe((groups[0]?.endMs ?? 0) - (groups[0]?.startMs ?? 0))
  })
})

describe('区域时序与掩码', () => {
  it('串行排时序，总长不超过幕长并保留收尾停留', () => {
    const regions = [region({ id: 'a', sequence: 2, width: 200, height: 200 }), region({ id: 'b', sequence: 1 })]
    const { timings, holdMs } = sequenceReveals(regions, 9000, { breathMs: 200, holdMs: 500 })
    expect(timings.map(item => item.id)).toEqual(['b', 'a'])
    expect(timings[0]?.startMs).toBe(0)
    expect((timings[1]?.startMs ?? 0)).toBe((timings[0]?.durationMs ?? 0) + 200)
    expect(holdMs).toBeGreaterThanOrEqual(500)
    expect(timings[0]?.inkMs).toBe(Math.round((timings[0]?.durationMs ?? 0) * (2 / 3)))
  })

  it('空区域返回全部时长为停留', () => {
    expect(sequenceReveals([], 3000)).toEqual({ timings: [], holdMs: 3000 })
  })

  it('允许掩码扣除后续区域与保护区', () => {
    const current = region({ id: 'a', sequence: 1, protectedRegions: [{ x: 10, y: 10, width: 5, height: 5 }] })
    const later = region({ id: 'b', sequence: 2, x: 50, y: 50, width: 10, height: 10 })
    const { allow, subtract } = allowedMask(current, [later])
    expect(allow).toEqual({ x: 0, y: 0, width: 100, height: 100 })
    expect(subtract).toHaveLength(2)
  })

    it('不相交的矩形不被扣除', () => {
    const current = region({ id: 'a' })
    const far = region({ id: 'b', x: 500, y: 500, width: 10, height: 10 })
    expect(allowedMask(current, [far]).subtract).toEqual([])
    expect(overlaps({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 })).toBe(true)
    expect(overlaps({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 20, width: 5, height: 5 })).toBe(false)
  })

  it('区域校验：整数坐标、画布内、sequence 连续', () => {
    expect(validateRegions([region(), region({ id: 'r2', sequence: 2 })], { width: 200, height: 200 })).toEqual([])
    const problems = validateRegions([region({ sequence: 3, x: 1.5, width: 500 })], { width: 200, height: 200 })
    expect(problems.some(item => item.includes('sequence'))).toBe(true)
    expect(problems.some(item => item.includes('整数'))).toBe(true)
    expect(problems.some(item => item.includes('超出画布'))).toBe(true)
  })
})
