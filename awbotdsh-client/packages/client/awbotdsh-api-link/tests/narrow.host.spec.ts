/** 失败回执文本：消息、cause 链与截断堆栈，整体不超过平台存储上限。 */
import { describe, expect, it } from 'vitest'
import { failureDetail, FAILURE_DETAIL_MAX } from '../src/core/json.ts'

describe('failureDetail', () => {
  it('keeps the message and the innermost frames', () => {
    const error = new Error('boom')
    error.stack = 'Error: boom\n    at run (plugin.js:10:3)\n    at call (plugin.js:20:5)'
    const detail = failureDetail(error)
    expect(detail).toContain('boom')
    expect(detail).toContain('plugin.js:10:3')
  })

  it('follows the cause chain', () => {
    const root = new Error('root failure')
    const wrapped = new Error('outer', { cause: root })
    wrapped.stack = 'Error: outer\n    at run (plugin.js:10:3)'
    expect(failureDetail(wrapped)).toContain('← root failure')
  })

  it('reads non-Error throw values', () => {
    expect(failureDetail('plain text')).toBe('plain text')
    expect(failureDetail(undefined)).toBe('undefined')
    expect(failureDetail('')).toBe('执行失败')
  })

  it('bounds long stacks to the platform limit', () => {
    const error = new Error('long')
    const huge = 'x'.repeat(2000)
    error.stack = `Error: long\n    at frame (plugin.js:1:1) ${huge}`
    const detail = failureDetail(error)
    expect(detail.length).toBe(FAILURE_DETAIL_MAX)
    expect(detail.startsWith('long')).toBe(true)
  })
})
