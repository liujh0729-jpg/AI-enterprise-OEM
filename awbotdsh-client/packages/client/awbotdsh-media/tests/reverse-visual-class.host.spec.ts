/** 画面制作方式判定：只由证据给分，无证据时如实说无法判定。 */
import { describe, expect, it } from 'vitest'
import { classifyShot } from '../src/reverse/visual-class.ts'

describe('classifyShot', () => {
  it('calls a frozen frame a static hold', () => {
    const verdict = classifyShot({ unchangedRatio: 0.92 })
    expect(verdict.visualClass).toBe('static_hold')
    expect(verdict.confidence).toBeGreaterThan(0)
  })

  it('calls a whole-frame rigid pan a still-motion push and names the numbers', () => {
    const verdict = classifyShot({ unchangedRatio: 0.4, inlierRatio: 0.98, residualPx: 0.2 })
    expect(verdict.visualClass).toBe('still_motion')
    expect(verdict.evidence.join(' ')).toMatch(/inlierRatio=0\.98/)
  })

  it('calls flat few-colour frames code-rendered', () => {
    const verdict = classifyShot({ flatShare: 0.45, colorCount: 30 })
    expect(verdict.visualClass).toBe('code_render')
    expect(verdict.route).toMatch(/Canvas/)
  })

  it('trusts sensor noise over repeats for live action', () => {
    const verdict = classifyShot({ noiseSigma: 2.4, temporalNoise: 1.3, repeatFrameRatio: 0.02 })
    expect(verdict.visualClass).toBe('live_action')
  })

  it('routes gameplay HUD to screen capture', () => {
    expect(classifyShot({ seen: ['hud', 'gameplay'] }).visualClass).toBe('screen_capture')
  })

  it('keeps animation classes marked unknown until someone looks', () => {
    const verdict = classifyShot({ flatShare: 0.1 })
    expect(verdict.unknown.some(item => item.includes('尚未看图'))).toBe(true)
  })

  it('never claims certainty: confidence stays below one', () => {
    expect(classifyShot({ unchangedRatio: 0.99 }).confidence).toBeLessThanOrEqual(0.95)
  })

  it('says it cannot judge when there is no signal at all', () => {
    const verdict = classifyShot({})
    expect(verdict.confidence).toBe(0)
    expect(verdict.unknown).toContain('没有足够信号判定画面制作方式')
  })
})
