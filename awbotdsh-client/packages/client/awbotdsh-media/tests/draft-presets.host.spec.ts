import { describe, expect, it } from 'vitest'
import { gradeToClipPreset, textAnimationToDraft, transitionToDraft } from '../src/studio/presets/draft-presets.ts'

describe('draft presets', () => {
  it('maps exposure to opacity keyframes and vignette to a feathered mask', () => {
    const result = gradeToClipPreset({ exposure: 0.2, vignette: 0.4 }, 3000)
    expect(result.patch.keyframes).toEqual([{ atMs: 0, opacity: 1 }, { atMs: 3000, opacity: 1 }])
    expect(result.patch.mask).toMatchObject({ shape: 'circle', feather: 0.4 })
    expect(result.unsupported).toEqual([])
  })

  it('reports what the draft format cannot express', () => {
    const result = gradeToClipPreset({ curves: [{ x: 0, y: 0 }], hsl: { hueShift: 0, saturationScale: 1, lightnessDelta: 0 } }, 1000)
    expect(result.unsupported).toHaveLength(2)
    expect(result.patch).toEqual({})
  })

  it('clamps exposure opacity into a visible range', () => {
    expect(gradeToClipPreset({ exposure: 5 }, 1000).patch.keyframes?.[0]?.opacity).toBe(1)
    expect(gradeToClipPreset({ exposure: -5 }, 1000).patch.keyframes?.[0]?.opacity).toBe(0.2)
  })

  it('maps transition kinds to draft transitions', () => {
    expect(transitionToDraft('crossfade', 0.5)).toEqual({ type: 'dissolve', durationMs: 500 })
    expect(transitionToDraft('dip-to-black', 0.3)).toEqual({ type: 'fade', durationMs: 300 })
    expect(transitionToDraft('wipe-left', 0.2)).toEqual({ type: 'wipe', durationMs: 200 })
    expect(transitionToDraft('nope', 0.2)).toBeUndefined()
    expect(transitionToDraft('crossfade', 0)?.durationMs).toBe(100)
  })

  it('maps text animations and returns undefined for unknown ones', () => {
    const mapped = textAnimationToDraft('typewriter', 600)
    expect(mapped?.in?.resourceId).toBe('text-typewriter-in')
    expect(mapped?.out?.resourceId).toBe('text-fade-out')
    expect(textAnimationToDraft('unknown', 600)).toBeUndefined()
  })
})
