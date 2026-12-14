import { describe, expect, it } from 'vitest'
import {
  fitFontSize,
  lineHeightFor,
  paragraphLineHeight,
  splitParagraphs,
  trackingWidth,
} from '../src/client/editor/text-typography.ts'

// One fixed-width glyph: width grows with the size, height is the size itself.
const measure = (text: string, size: number): { width: number; height: number } => ({
  width: text.length * size * 0.5,
  height: size,
})

describe('lineHeightFor', () => {
  it('adds leading to the font size', () => {
    expect(lineHeightFor(16, 4)).toBe(20)
    expect(lineHeightFor(16, 0)).toBe(16)
  })

  it('clamps non-positive totals to zero', () => {
    expect(lineHeightFor(16, -16)).toBe(0)
    expect(lineHeightFor(10, -20)).toBe(0)
    expect(lineHeightFor(0, 0)).toBe(0)
  })

  it('clamps non-finite totals to zero', () => {
    expect(lineHeightFor(Number.NaN, 4)).toBe(0)
    expect(lineHeightFor(16, Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('trackingWidth', () => {
  it('adds tracking once per character', () => {
    expect(trackingWidth(100, 5, 2)).toBe(110)
    expect(trackingWidth(100, 5, 0)).toBe(100)
  })

  it('ignores non-positive character counts', () => {
    expect(trackingWidth(100, 0, 2)).toBe(100)
    expect(trackingWidth(100, -3, 2)).toBe(100)
  })

  it('lets negative tracking tighten, clamped at zero', () => {
    expect(trackingWidth(100, 5, -2)).toBe(90)
    expect(trackingWidth(10, 5, -4)).toBe(0)
  })

  it('treats a non-finite character count as zero and a non-finite width as zero', () => {
    expect(trackingWidth(100, Number.NaN, 2)).toBe(100)
    expect(trackingWidth(Number.NaN, 5, 2)).toBe(0)
  })
})

describe('splitParagraphs', () => {
  it('splits on LF and keeps empty paragraphs', () => {
    expect(splitParagraphs('a\nb')).toEqual(['a', 'b'])
    expect(splitParagraphs('a\n\nb')).toEqual(['a', '', 'b'])
  })

  it('normalizes CRLF and lone CR line endings', () => {
    expect(splitParagraphs('a\r\nb\r\nc')).toEqual(['a', 'b', 'c'])
    expect(splitParagraphs('a\rb')).toEqual(['a', 'b'])
  })

  it('returns one empty paragraph for empty text', () => {
    expect(splitParagraphs('')).toEqual([''])
    expect(splitParagraphs('\n')).toEqual(['', ''])
  })
})

describe('paragraphLineHeight', () => {
  it('multiplies the line advance and adds space after once', () => {
    expect(paragraphLineHeight(3, 10, 4, 6)).toBe(48)
    expect(paragraphLineHeight(1, 16, 4, 8)).toBe(28)
    expect(paragraphLineHeight(2, 10, 0, 0)).toBe(20)
  })

  it('returns zero for a paragraph without lines', () => {
    expect(paragraphLineHeight(0, 10, 4, 6)).toBe(0)
    expect(paragraphLineHeight(-2, 10, 4, 6)).toBe(0)
    expect(paragraphLineHeight(Number.NaN, 10, 4, 6)).toBe(0)
  })

  it('clamps negative space after to zero', () => {
    expect(paragraphLineHeight(2, 10, 0, -5)).toBe(20)
    expect(paragraphLineHeight(2, 10, -40, 6)).toBe(6)
  })
})

describe('fitFontSize', () => {
  it('returns the maximum when the text fits there', () => {
    expect(fitFontSize('abcd', 1000, 1000, 'sans-serif', measure)).toBe(200)
  })

  it('honors a custom maximum', () => {
    expect(fitFontSize('abcd', 1000, 1000, 'sans-serif', measure, 6, 40)).toBe(40)
  })

  it('finds the largest size that fits the width', () => {
    // 4 glyphs at half-size each: width is 2x the size, so 100px caps at 50.
    expect(fitFontSize('abcd', 100, 1000, 'sans-serif', measure)).toBe(50)
  })

  it('finds the largest size that fits the height', () => {
    expect(fitFontSize('abcd', 1000, 24, 'sans-serif', measure)).toBe(24)
  })

  it('returns the clamped minimum when no size fits', () => {
    expect(fitFontSize('abcd', 1, 1, 'sans-serif', measure)).toBe(6)
    expect(fitFontSize('abcd', 1, 1, 'sans-serif', measure, 7.2, 200)).toBe(8)
  })

  it('returns the clamped minimum for a degenerate box or range', () => {
    expect(fitFontSize('abcd', 0, 1000, 'sans-serif', measure)).toBe(6)
    expect(fitFontSize('abcd', 1000, 0, 'sans-serif', measure)).toBe(6)
    expect(fitFontSize('abcd', 1000, 1000, 'sans-serif', measure, 50, 10)).toBe(50)
  })

  it('rounds fractional bounds to whole pixels', () => {
    expect(fitFontSize('', 1000, 1000, 'sans-serif', measure, 7.2, 30.9)).toBe(30)
  })

  it('searches by halving rather than scanning every size', () => {
    const sizes: number[] = []
    const recording = (text: string, size: number): { width: number; height: number } => {
      sizes.push(size)
      return measure(text, size)
    }
    const result = fitFontSize('abcd', 100, 1000, 'sans-serif', recording, 6, 200)
    expect(result).toBe(50)
    expect(sizes.length).toBeLessThan(10)
    expect(sizes).toContain(50)
    for (const size of sizes) {
      expect(size).toBeGreaterThanOrEqual(6)
      expect(size).toBeLessThanOrEqual(200)
    }
  })

  it('reports a size whose next step overflows the box', () => {
    const result = fitFontSize('abcd', 100, 1000, 'sans-serif', measure)
    expect(measure('abcd', result).width).toBeLessThanOrEqual(100)
    expect(measure('abcd', result + 1).width).toBeGreaterThan(100)
  })
})
