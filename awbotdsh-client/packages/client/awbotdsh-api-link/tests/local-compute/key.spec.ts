import { describe, expect, it } from 'vitest'
import { maskKey } from '../../src/local-compute/session/key.js'

describe('Key 掩码', () => {
  it('保留首尾，隐藏中段', () => {
    expect(maskKey('sk-1234567890abcd')).toBe('sk-****abcd')
  })

  it('短 Key 全部隐藏', () => {
    expect(maskKey('sk-1234')).toBe('sk-****')
  })
})
