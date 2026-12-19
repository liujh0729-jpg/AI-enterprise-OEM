import { describe, expect, it } from 'vitest'
import { EASING_NAMES, cubicBezier, easing, interpolate } from '../src/studio/motion/easing.ts'
import { assKaraoke, highlightedWords, textAnimationFrames, wordSpans } from '../src/studio/motion/text-animation.ts'
import { clampVariable, normalizeVariables, resolveVariables } from '../src/studio/motion/variables.ts'

describe('easing library', () => {
  it('pins endpoints for every named curve', () => {
    for (const name of EASING_NAMES) {
      const curve = easing(name)
      expect(curve(0), name).toBeCloseTo(0, 5)
      expect(curve(1), name).toBeCloseTo(1, 5)
    }
  })

  it('solves cubic-bezier like CSS ease-in-out', () => {
    const curve = cubicBezier(0.42, 0, 0.58, 1)
    expect(curve(0.5)).toBeCloseTo(0.5, 2)
    expect(curve(0.25)).toBeLessThan(0.25)
    expect(curve(0.75)).toBeGreaterThan(0.75)
  })

  it('is monotonic for standard curves and clamps input', () => {
    const curve = easing('quad-out')
    let previous = 0
    for (let step = 1; step <= 10; step += 1) {
      const value = curve(step / 10)
      expect(value).toBeGreaterThanOrEqual(previous)
      previous = value
    }
    expect(curve(-2)).toBe(0)
    expect(curve(3)).toBe(1)
  })

  it('interpolates with a curve and falls back to linear', () => {
    expect(interpolate(0, 10, 0.5)).toBeCloseTo(5)
    expect(interpolate(10, 0, 0.5, easing('quad-in'))).toBeCloseTo(10 - 10 * 0.25)
    expect(easing('nope')(0.5)).toBe(0.5)
  })
})

describe('text animation', () => {
  it('fades in and slides from an offset', () => {
    expect(textAnimationFrames('fade', 0, 1, 4).opacity).toBe(0)
    expect(textAnimationFrames('fade', 1, 1, 4)).toEqual({ opacity: 1, offsetX: 0, offsetY: 0, scale: 1, blur: 0 })
    expect(textAnimationFrames('slide-up', 0, 1, 4).offsetY).toBeGreaterThan(0)
    expect(textAnimationFrames('slide-up', 1, 1, 4).offsetY).toBeCloseTo(0)
  })

  it('hides typewriter text at zero and pops past 1 mid-way', () => {
    expect(textAnimationFrames('typewriter', 0, 1, 6).opacity).toBe(0)
    expect(textAnimationFrames('typewriter', 0.5, 1, 6).opacity).toBe(1)
    expect(textAnimationFrames('pop', 0.6, 1, 3).scale).toBeGreaterThan(1)
  })

  it('settles glitch jitter by the end', () => {
    expect(textAnimationFrames('glitch', 1, 1, 3).offsetX).toBeCloseTo(0)
  })
})

describe('karaoke words', () => {
  const spans = wordSpans([
    { text: '你好', startSec: 0, endSec: 0.5 },
    { text: '世界', startSec: 0.5, endSec: 1 },
    { text: ' ', startSec: 1, endSec: 1.2 },
    { text: '过短', startSec: 0.9, endSec: 0.91 },
  ])

  it('skips empty words and keeps spans ordered', () => {
    expect(spans.map(span => span.text)).toEqual(['你好', '世界', '过短'])
    for (let index = 1; index < spans.length; index += 1) {
      expect(spans[index]?.startSec).toBeGreaterThanOrEqual(spans[index - 1]?.endSec ?? 0)
    }
  })

  it('counts highlighted words at a time', () => {
    // 第一个词从 0 秒开始：0 秒时它已进入高亮。
    expect(highlightedWords(spans, 0)).toBe(1)
    expect(highlightedWords(spans, 0.6)).toBe(2)
    expect(highlightedWords(spans, 99)).toBe(3)
  })

  it('builds ASS karaoke tags', () => {
    expect(assKaraoke(spans.slice(0, 2))).toBe('{\\k50}你好{\\k50}世界')
  })
})

describe('motion variables', () => {
  const declarations = normalizeVariables([
    { id: 'speed', label: '速度', type: 'number', defaultValue: 2, min: 0, max: 10 },
    { id: 'tint', type: 'color', defaultValue: '#ff0000' },
    { id: 'bad', type: 'unknown' },
  ])

  it('normalizes declarations', () => {
    expect(declarations.map(variable => [variable.id, variable.type])).toEqual([['speed', 'number'], ['tint', 'color'], ['bad', 'text']])
  })

  it('resolves bindings with a depth limit', () => {
    expect(resolveVariables(declarations, { speed: { controlId: 'tint' } }).speed).toBe('#ff0000')
    // 自引用不会死循环。
    expect(resolveVariables(declarations, { speed: { controlId: 'speed' } })).toEqual({ tint: '#ff0000', bad: '' })
  })

  it('clamps numeric ranges', () => {
    const speed = declarations[0]
    if (!speed) throw new Error('missing')
    expect(clampVariable(speed, 99)).toBe(10)
    expect(clampVariable(speed, -1)).toBe(0)
  })
})
