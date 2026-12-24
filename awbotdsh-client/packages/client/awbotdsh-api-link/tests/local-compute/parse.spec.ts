import { describe, expect, it } from 'vitest'
import { parseTask } from '../../src/local-compute/executor/parse.js'

describe('平台任务解析', () => {
  it('接受已知类别与对象 payload', () => {
    expect(parseTask({ id: 't1', kind: 'llm', payload: { prompt: 'hi' } })).toEqual({
      id: 't1', kind: 'llm', payload: { prompt: 'hi' },
    })
  })

  it('拒绝未知类别、缺 id 与非对象 payload', () => {
    expect(parseTask({ id: 't1', kind: 'unknown', payload: {} })).toBeNull()
    expect(parseTask({ kind: 'llm', payload: {} })).toBeNull()
    expect(parseTask({ id: 't1', kind: 'llm', payload: 'text' })).toBeNull()
    expect(parseTask(null)).toBeNull()
  })
})
