/** 配方 → EDL：时间连续排列、可保留间隙、CSV 转义与校验。 */
import { describe, expect, it } from 'vitest'
import { edlClipInputs, edlCsv, recipeToEdl, validateEdl } from '../src/reverse/edl-draft.ts'
import type { Recipe } from '../src/reverse/contract.ts'

const recipe: Recipe = {
  premise: '同款节奏换主题',
  duration: 6,
  shots: [{ start: 0, end: 2 }, { start: 3, end: 5 }, { start: 5, end: 6 }],
  rules: [],
  referenceSpans: {},
}

describe('recipeToEdl', () => {
  it('lays shots back to back by default', () => {
    const entries = recipeToEdl(recipe)
    expect(entries.map(entry => [entry.startMs, entry.endMs])).toEqual([[0, 2000], [2000, 4000], [4000, 5000]])
    expect(entries[1]?.note).toContain('参考 3.00–5.00s')
  })

  it('keeps the reference gaps when asked', () => {
    const entries = recipeToEdl(recipe, { keepGaps: true })
    expect(entries.map(entry => entry.startMs)).toEqual([0, 3000, 5000])
  })

  it('attaches sources by index and drops zero-length shots', () => {
    const entries = recipeToEdl({ ...recipe, shots: [...recipe.shots, { start: 6, end: 6 }] }, { sources: ['a.mp4', 'b.mp4'] })
    expect(entries.map(entry => entry.source)).toEqual(['a.mp4', 'b.mp4', ''])
  })
})

describe('edlCsv', () => {
  it('quotes cells containing commas', () => {
    const entries = recipeToEdl(recipe, { sources: ['a,b.mp4'] })
    expect(edlCsv(entries).split('\n')[0]).toContain('"a,b.mp4"')
  })
})

describe('validateEdl', () => {
  it('names overlaps and empty plans', () => {
    expect(validateEdl([])).toContain('EDL 为空：配方没有可用镜头')
    const overlapping = recipeToEdl(recipe).map((entry, index) => index === 1 ? { ...entry, startMs: 500 } : entry)
    expect(validateEdl(overlapping).join('\n')).toMatch(/重叠/)
  })

  it('treats a missing source as a note, not a failure', () => {
    expect(validateEdl(recipeToEdl(recipe)).every(problem => problem.includes('没有素材'))).toBe(true)
  })
})

describe('edlClipInputs', () => {
  it('keeps only entries with a source', () => {
    const entries = recipeToEdl(recipe, { sources: ['a.mp4'] })
    expect(edlClipInputs(entries)).toEqual([{ path: 'a.mp4', startMs: 0, durationMs: 2000, trimStartMs: 0 }])
  })
})
