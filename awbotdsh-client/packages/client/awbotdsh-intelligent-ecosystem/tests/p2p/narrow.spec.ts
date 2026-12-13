import { describe, expect, it } from 'vitest'
import { strOf, text } from '../../src/p2p/narrow.ts'

/**
 * P2P 自带的取值助手必须与知识中心旧实现逐字同义：
 * 期望值直接写死旧实现的返回结果，任何语义漂移都会在这里失败。
 */
describe('strOf: 旧实现的取值口径', () => {
  const cases: Array<[unknown, string]> = [
    [null, ''],
    [undefined, ''],
    ['', ''],
    ['abc', 'abc'],
    ['0', '0'],
    ['  ', '  '],
    [1, '1'],
    [-1, '-1'],
    [0, ''], // 假值先返回空串
    [-0, ''],
    [Number.NaN, ''],
    [Number.POSITIVE_INFINITY, 'Infinity'],
    [Number.NEGATIVE_INFINITY, '-Infinity'],
    [true, 'true'],
    [false, ''], // 假值先返回空串
    [{}, ''],
    [{ worldId: 'w1' }, ''],
    [[], ''],
    [['a'], ''],
    [new Map([['a', 1]]), ''],
    [(): void => {}, ''],
  ]

  for (const [input, expected] of cases) {
    it(`${String(input)} -> ${JSON.stringify(expected)}`, () => {
      expect(strOf(input)).toBe(expected)
    })
  }

  it('number/boolean 走 String()，对象与数组不产出 [object Object]', () => {
    expect(strOf(42)).toBe(String(42))
    expect(strOf(true)).toBe(String(true))
    expect(strOf({ a: 1 })).toBe('')
    expect(strOf([1, 2])).toBe('')
    expect(strOf([1, 2])).not.toContain('object')
  })
})

describe('text: 旧实现的取值口径', () => {
  const cases: Array<[unknown, string, string?]> = [
    [null, ''],
    [undefined, ''],
    ['', ''],
    ['abc', 'abc'],
    ['0', '0'],
    [0, '0'], // 与 strOf 不同：数字 0 有文本
    [-1, '-1'],
    [42, '42'],
    [Number.NaN, ''],
    [Number.POSITIVE_INFINITY, ''],
    [true, 'true'],
    [false, 'false'], // 与 strOf 不同：布尔 false 有文本
    [{}, ''],
    [{ a: 1 }, ''],
    [[], ''],
    [['a'], ''],
    [new Map([['a', 1]]), ''],
    [(): void => {}, ''],
  ]

  for (const [input, expected, fallback] of cases) {
    it(`${String(input)} -> ${JSON.stringify(expected)}`, () => {
      expect(text(input, fallback)).toBe(expected)
      if (fallback === undefined) expect(text(input)).toBe(expected)
    })
  }

  it('非标量走显式 fallback', () => {
    expect(text(undefined, 'x')).toBe('x')
    expect(text(null, 'x')).toBe('x')
    expect(text({ a: 1 }, 'x')).toBe('x')
    expect(text([1], 'x')).toBe('x')
    expect(text(Number.NaN, 'x')).toBe('x')
    expect(text(Number.POSITIVE_INFINITY, 'x')).toBe('x')
    // 可读成标量文本时 fallback 不生效
    expect(text('a', 'x')).toBe('a')
    expect(text(0, 'x')).toBe('0')
    expect(text(false, 'x')).toBe('false')
  })
})
