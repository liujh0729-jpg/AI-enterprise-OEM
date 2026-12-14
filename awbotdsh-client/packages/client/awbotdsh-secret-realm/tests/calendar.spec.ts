import { describe, expect, it } from 'vitest'
import { DAYS_PER_YEAR, EPOCH_MS, dailyEnergy, dayNumber, seasonOf, skyOf } from '../src/realm/calendar.ts'

describe('灵历', () => {
  it('从纪元日算第 1 日', () => {
    expect(dayNumber(EPOCH_MS)).toBe(1)
    expect(dayNumber(EPOCH_MS + 24 * 60 * 60 * 1000)).toBe(2)
  })

  it('四季按 28 天轮转', () => {
    expect(seasonOf(1)).toBe('春')
    expect(seasonOf(29)).toBe('夏')
    expect(seasonOf(57)).toBe('秋')
    expect(seasonOf(85)).toBe('冬')
    expect(seasonOf(DAYS_PER_YEAR + 1)).toBe('春')
  })

  it('周末多 1 点灵息', () => {
    expect(dailyEnergy(1)).toBe(3)
    expect(dailyEnergy(6)).toBe(4)
    expect(dailyEnergy(7)).toBe(4)
  })

  it('同一天同名洞府得到相同天象', () => {
    expect(skyOf(17, 42)).toEqual(skyOf(17, 42))
    expect(skyOf(17, 42)).not.toEqual(skyOf(18, 42))
  })
})
