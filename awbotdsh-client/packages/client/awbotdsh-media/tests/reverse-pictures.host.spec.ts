/** 接触印样与概览图：规划是纯函数，真实渲染只在有 ffmpeg 时跑。 */
import { describe, expect, it } from 'vitest'
import { MAX_OVERVIEW_SAMPLES, planOverviewSamples, planShotSamples } from '../src/reverse/pictures.ts'
import type { Shot } from '../src/reverse/contract.ts'

const shots: Shot[] = [
  { index: 1, start: 0, end: 1, transition: 'start' },
  { index: 2, start: 1, end: 5, transition: 'cut' },
  { index: 3, start: 5, end: 9, transition: 'cut' },
]

describe('planShotSamples', () => {
  it('takes the midpoint for short shots and more tiles for long ones', () => {
    const { samples, skipped } = planShotSamples(shots)
    expect(skipped).toBe(0)
    // 1 秒镜头 1 格；4 秒与 4 秒镜头各 ceil(4/3)=2 格。
    expect(samples).toHaveLength(5)
    expect(samples[0]?.time).toBeCloseTo(0.5, 3)
    const secondShot = samples.filter(sample => sample.label.startsWith('#2'))
    expect(secondShot.map(sample => Number(sample.time.toFixed(2)))).toEqual([2, 4])
  })

  it('reports skipped tiles when over the cap instead of silently dropping them', () => {
    const many = Array.from({ length: 40 }, (_, index) => ({ index: index + 1, start: index, end: index + 1, transition: 'cut' as const }))
    const { samples, skipped } = planShotSamples(many, 10)
    expect(samples).toHaveLength(10)
    expect(skipped).toBe(30)
  })
})

describe('planOverviewSamples', () => {
  it('samples once a second for short videos', () => {
    const { times, step, sparsified } = planOverviewSamples(60)
    expect(times).toHaveLength(60)
    expect(step).toBeCloseTo(1, 5)
    expect(sparsified).toBe(false)
  })

  it('sparsifies a long video to the sample cap and says so', () => {
    const { times, sparsified } = planOverviewSamples(3_600)
    expect(times).toHaveLength(MAX_OVERVIEW_SAMPLES)
    expect(sparsified).toBe(true)
  })
})
