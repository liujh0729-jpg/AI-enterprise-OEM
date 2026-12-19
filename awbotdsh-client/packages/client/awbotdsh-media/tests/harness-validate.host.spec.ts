/** 参数校验器：错误写明字段、期望与实际值，路径不得逃出根目录。 */
import { describe, expect, it } from 'vitest'
import { finiteNumber, insideRoot, jsonObject, nonEmptyString, oneOf } from '../src/harness/validate.ts'
import { HarnessError } from '../src/harness/output.ts'

describe('validate', () => {
  it('accepts finite numbers inside bounds and rejects the rest by name', () => {
    expect(finiteNumber('2.5', 'opacity', { min: 0, max: 3 })).toBe(2.5)
    expect(() => finiteNumber('abc', 'opacity')).toThrow(/opacity: 必须是有限数值/)
    expect(() => finiteNumber(7, 'volume', { max: 5 })).toThrow(/volume: 不得大于 5/)
    expect(() => finiteNumber(undefined, 'seconds')).toThrow(/必填/)
  })

  it('trims non-empty strings and applies patterns', () => {
    expect(nonEmptyString('  hi  ', 'name')).toBe('hi')
    expect(() => nonEmptyString('   ', 'name')).toThrow(HarnessError)
    expect(() => nonEmptyString('bad name', 'name', { pattern: /^[a-z-]+$/, patternHint: '只能是小写字母和连字符' })).toThrow(/只能是小写字母和连字符/)
  })

  it('narrows enums', () => {
    expect(oneOf('up', ['up', 'down'] as const, 'direction')).toBe('up')
    expect(() => oneOf('left', ['up', 'down'] as const, 'direction')).toThrow(/direction: 只能是 up \/ down/)
  })

  it('rejects absolute paths and .. escapes but normalizes safe ones', () => {
    expect(insideRoot('a/b/c.json', 'E:/root', 'path')).toBe('E:/root/a/b/c.json')
    expect(insideRoot('a/./b', 'E:/root', 'path')).toBe('E:/root/a/b')
    expect(insideRoot('a/../b', 'E:/root', 'path')).toBe('E:/root/b')
    expect(() => insideRoot('../secret', 'E:/root', 'path')).toThrow(/越出允许的根目录/)
    expect(() => insideRoot('C:/Windows/system32', 'E:/root', 'path')).toThrow(/必须是相对路径/)
  })

  it('accepts objects or JSON object strings', () => {
    expect(jsonObject('{"a":1}', 'settings')).toEqual({ a: 1 })
    expect(jsonObject(undefined, 'settings')).toEqual({})
    expect(() => jsonObject('[1,2]', 'settings')).toThrow(/必须是对象/)
    expect(() => jsonObject('{bad', 'settings')).toThrow(/不是合法 JSON/)
  })
})
