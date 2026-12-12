import { describe, expect, it } from 'vitest'
import { maskKey } from '../../src/supply/key.ts'

const KEY = `sk-${'a'.repeat(48)}`

describe('key masking', () => {
  it('never exposes the full key', () => {
    expect(maskKey(KEY)).toBe('sk-****aaaa')
    expect(maskKey(KEY)).not.toContain('a'.repeat(20))
    expect(maskKey('sk-1')).toBe('sk-****')
  })
})
