import { describe, expect, it } from 'vitest'
import {
  alignOffset,
  layoutText,
  wrapText,
} from '../src/client/editor/text-layout.ts'
import type { TextAlign } from '../src/client/editor/text-layout.ts'

// Every character is exactly 10 units wide, so expectations stay arithmetic.
const measure = (text: string): number => text.length * 10

describe('wrapText', () => {
  it('keeps explicit newlines as separate lines', () => {
    expect(wrapText('a\nbb\nccc', 1000, measure)).toEqual(['a', 'bb', 'ccc'])
  })

  it('wraps English text on spaces', () => {
    expect(wrapText('one two three four', 100, measure)).toEqual(['one two', 'three four'])
  })

  it('breaks a Latin token that alone exceeds maxWidth per character', () => {
    expect(wrapText('ab verylongword', 50, measure)).toEqual(['ab', 'veryl', 'ongwo', 'rd'])
  })

  it('wraps continuous CJK text per character', () => {
    expect(wrapText('一二三四五六', 35, measure)).toEqual(['一二三', '四五六'])
  })

  it('never returns an empty array for non-empty input', () => {
    expect(wrapText('alpha', 10, measure)).toEqual(['a', 'l', 'p', 'h', 'a'])
    for (const input of ['a', ' ', '  ', 'abc\ndef', '一二']) {
      expect(wrapText(input, 20, measure).length).toBeGreaterThan(0)
    }
  })

  it('returns one empty line for empty input', () => {
    expect(wrapText('', 100, measure)).toEqual([''])
  })

  it('returns explicit lines unwrapped when maxWidth is 0', () => {
    expect(wrapText('ab cd\nef', 0, measure)).toEqual(['ab cd', 'ef'])
  })

  it('only breaks at newlines when maxWidth is Infinity', () => {
    expect(wrapText('long words here\nnext', Infinity, measure)).toEqual(['long words here', 'next'])
  })
})

describe('alignOffset', () => {
  it('anchors left lines at zero', () => {
    expect(alignOffset('left', 30, 100)).toBe(0)
  })

  it('centers and right-aligns inside the box', () => {
    expect(alignOffset('center', 30, 100)).toBe(35)
    expect(alignOffset('right', 30, 100)).toBe(70)
  })

  it('clamps to zero when the line is wider than the box', () => {
    expect(alignOffset('center', 120, 100)).toBe(0)
    expect(alignOffset('right', 120, 100)).toBe(0)
    expect(alignOffset('center', 30, 0)).toBe(0)
  })

  it('treats an exactly fitting line as flush', () => {
    expect(alignOffset('center', 100, 100)).toBe(0)
    expect(alignOffset('right', 100, 100)).toBe(0)
  })

  it('maps every alignment to zero in a zero-width box', () => {
    const aligns: TextAlign[] = ['left', 'center', 'right']
    for (const align of aligns) expect(alignOffset(align, 0, 0)).toBe(0)
  })
})

describe('layoutText', () => {
  it('reports dimensions and line positions from a deterministic measure', () => {
    const layout = layoutText('aa\nbbb\nc', {
      maxWidth: 100,
      lineHeight: 12,
      align: 'center',
      measure,
    })
    expect(layout.lines).toEqual([
      { text: 'aa', x: 40, y: 0, width: 20 },
      { text: 'bbb', x: 35, y: 12, width: 30 },
      { text: 'c', x: 45, y: 24, width: 10 },
    ])
    expect(layout.width).toBe(30)
    expect(layout.height).toBe(36)
  })

  it('advances each line by lineHeight and aligns left and right', () => {
    const left = layoutText('aa\nbbb', { maxWidth: 100, lineHeight: 10, align: 'left', measure })
    expect(left.lines.map(line => line.x)).toEqual([0, 0])
    expect(left.lines.map(line => line.y)).toEqual([0, 10])

    const right = layoutText('aa\nbbb', { maxWidth: 100, lineHeight: 10, align: 'right', measure })
    expect(right.lines.map(line => line.x)).toEqual([80, 70])
  })

  it('lays out wrapped text using the widest line as its width', () => {
    const layout = layoutText('one two three four', {
      maxWidth: 100,
      lineHeight: 10,
      align: 'center',
      measure,
    })
    expect(layout.lines.map(line => line.text)).toEqual(['one two', 'three four'])
    expect(layout.lines.map(line => line.x)).toEqual([15, 0])
    expect(layout.width).toBe(100)
    expect(layout.height).toBe(20)
  })

  it('still lays out a single line when maxWidth is 0', () => {
    const layout = layoutText('hello', { maxWidth: 0, lineHeight: 10, align: 'center', measure })
    expect(layout.lines).toEqual([{ text: 'hello', x: 0, y: 0, width: 50 }])
    expect(layout.width).toBe(50)
    expect(layout.height).toBe(10)
  })

  it('still lays out a single line when maxWidth is Infinity', () => {
    const layout = layoutText('hello', { maxWidth: Infinity, lineHeight: 10, align: 'right', measure })
    expect(layout.lines).toEqual([{ text: 'hello', x: 0, y: 0, width: 50 }])
    expect(layout.width).toBe(50)
  })

  it('renders empty text as one empty line of zero width', () => {
    const layout = layoutText('', { maxWidth: 100, lineHeight: 8, align: 'left', measure })
    expect(layout.lines).toEqual([{ text: '', x: 0, y: 0, width: 0 }])
    expect(layout.width).toBe(0)
    expect(layout.height).toBe(8)
  })
})
