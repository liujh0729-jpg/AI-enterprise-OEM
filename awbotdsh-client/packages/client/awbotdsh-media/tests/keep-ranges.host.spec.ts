import { describe, expect, it } from 'vitest'
import { mergeRanges, parseKeepRanges, splitRange, totalKept } from '../src/pipeline/keep-ranges.js'

const parse = (value: string): number | null => {
  const parts = value.trim().split(':')
  if (parts.length > 3 || parts.some(part => !/^\d+(?:\.\d+)?$/u.test(part))) return null
  return parts.reduce((total, part) => total * 60 + Number(part), 0)
}

describe('多区间裁剪', () => {
  it('解析每行区间，支持时间串、逗号与中文破折号', () => {
    const ranges = parseKeepRanges('00:10-00:40\n1:05~1:30\n2,3\nbad line\n5-4.5', parse)
    expect(ranges).toEqual([
      { start: 2, end: 3 },
      { start: 10, end: 40 },
      { start: 65, end: 90 },
    ])
  })

  it('重叠区间合并', () => {
    expect(mergeRanges([{ start: 5, end: 10 }, { start: 8, end: 12 }, { start: 20, end: 21 }])).toEqual([
      { start: 5, end: 12 },
      { start: 20, end: 21 },
    ])
  })

  it('总时长与均匀切分', () => {
    expect(totalKept([{ start: 0, end: 2.5 }, { start: 10, end: 11 }])).toBe(3.5)
    expect(splitRange(12, 5)).toEqual([{ start: 0, end: 5 }, { start: 5, end: 10 }, { start: 10, end: 12 }])
    expect(splitRange(0, 5)).toEqual([])
    expect(splitRange(10, 0)).toEqual([])
  })
})
