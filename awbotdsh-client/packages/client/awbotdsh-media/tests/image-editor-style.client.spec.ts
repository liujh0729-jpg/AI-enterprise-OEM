import { describe, expect, it } from 'vitest'
import { DEFAULT_LAYER_STYLE, hasEnabledStyle } from '../src/client/editor/types.ts'

describe('hasEnabledStyle', () => {
  it('is false without a style or with every effect disabled', () => {
    expect(hasEnabledStyle(undefined)).toBe(false)
    expect(hasEnabledStyle(DEFAULT_LAYER_STYLE)).toBe(false)
  })

  it('detects an enabled effect', () => {
    expect(hasEnabledStyle({
      ...DEFAULT_LAYER_STYLE,
      stroke: { ...DEFAULT_LAYER_STYLE.stroke, enabled: true },
    })).toBe(true)
    expect(hasEnabledStyle({
      ...DEFAULT_LAYER_STYLE,
      outerGlow: { ...DEFAULT_LAYER_STYLE.outerGlow, enabled: true },
    })).toBe(true)
    expect(hasEnabledStyle({
      ...DEFAULT_LAYER_STYLE,
      innerShadow: { ...DEFAULT_LAYER_STYLE.innerShadow, enabled: true },
    })).toBe(true)
    expect(hasEnabledStyle({
      ...DEFAULT_LAYER_STYLE,
      innerGlow: { ...DEFAULT_LAYER_STYLE.innerGlow, enabled: true },
    })).toBe(true)
  })
})
