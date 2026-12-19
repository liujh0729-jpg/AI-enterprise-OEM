import { describe, expect, it } from 'vitest'
import {
  BUILTIN_EFFECTS, TRANSITIONS, clampTransitionDuration, effectById, effectIsActive, normalizeEffectParams, transitionWeights,
} from '../src/studio/effects/effects.ts'

describe('effects', () => {
  it('registers every builtin with unique ids and valid ranges', () => {
    const ids = BUILTIN_EFFECTS.map(effect => effect.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const effect of BUILTIN_EFFECTS) {
      for (const param of effect.params) {
        expect(param.min).toBeLessThan(param.max)
        expect(param.default).toBeGreaterThanOrEqual(param.min)
        expect(param.default).toBeLessThanOrEqual(param.max)
      }
    }
    expect(effectById('blur')?.name).toBe('模糊')
  })

  it('clamps, defaults and drops unknown params', () => {
    const definition = effectById('chroma-key')
    if (!definition) throw new Error('missing')
    expect(normalizeEffectParams(definition, { similarity: 9, smoothness: 'x', nope: 1 })).toEqual({ similarity: 1, smoothness: 0.1 })
    expect(normalizeEffectParams(definition, {})).toEqual({ similarity: 0.4, smoothness: 0.1 })
  })

  it('detects whether an effect is active', () => {
    const definition = effectById('brightness')
    if (!definition) throw new Error('missing')
    expect(effectIsActive(definition, { amount: 0 })).toBe(false)
    expect(effectIsActive(definition, { amount: 0.2 })).toBe(true)
  })
})

describe('transitions', () => {
  it('crossfades linearly with weights summing to one', () => {
    const weights = transitionWeights('crossfade', 0.25)
    expect(weights.a).toBeCloseTo(0.75)
    expect(weights.b).toBeCloseTo(0.25)
    expect(weights.a + weights.b).toBeCloseTo(1)
  })

  it('dips to black at the midpoint', () => {
    expect(transitionWeights('dip-to-black', 0.5)).toEqual({ a: 0, b: 0, veil: 1, veilColor: 'black' })
    const early = transitionWeights('dip-to-white', 0.25)
    expect(early.a).toBeCloseTo(0.5)
    expect(early.b).toBe(0)
    expect(early.veilColor).toBe('white')
  })

  it('hard-cuts wipes at the midpoint', () => {
    expect(transitionWeights('wipe-left', 0.49).a).toBe(1)
    expect(transitionWeights('wipe-left', 0.51).b).toBe(1)
  })

  it('clamps durations and progress', () => {
    expect(transitionWeights('crossfade', -1).a).toBe(1)
    expect(transitionWeights('crossfade', 5).b).toBe(1)
    expect(clampTransitionDuration(3, 4, 10)).toBe(2)
    expect(clampTransitionDuration(1, 4, 10)).toBe(1)
    expect(clampTransitionDuration(-1, 4, 10)).toBe(0)
    expect(TRANSITIONS).toHaveLength(7)
  })
})
