import { describe, expect, it } from 'vitest'
import { isHttpTarballSpec, isMirroredPlugin, shouldUseP2PFallback } from '../src/p2p-fallback.ts'

describe('P2P plugin fallback decision', () => {
  it('recognizes HTTP tarballs and ignores other specs', () => {
    expect(isHttpTarballSpec('https://example.test/a-1.0.0.tgz')).toBe(true)
    expect(isHttpTarballSpec('https://example.test/a-1.0.0.tgz?download=1')).toBe(true)
    expect(isHttpTarballSpec('https://example.test/a.git')).toBe(false)
    expect(isHttpTarballSpec('a@1.0.0')).toBe(false)
    expect(isMirroredPlugin('@aipdd/dsh-example')).toBe(true)
    expect(isMirroredPlugin('acme/dsh-example')).toBe(false)
  })

  it('retries only source-host failures with a published digest', () => {
    const name = '@aipdd/dsh-example'
    const spec = 'https://example.test/a-1.0.0.tgz'
    expect(shouldUseP2PFallback({ name, spec, expectedSha256: 'a'.repeat(64), kind: 'network' })).toBe(true)
    expect(shouldUseP2PFallback({ name, spec, expectedSha256: 'a'.repeat(64), kind: 'timeout' })).toBe(true)
    expect(shouldUseP2PFallback({ name, spec, expectedSha256: 'a'.repeat(64), kind: 'not-found' })).toBe(true)
    expect(shouldUseP2PFallback({ name, spec, expectedSha256: 'a'.repeat(64), timedOut: true })).toBe(true)
  })

  it('does not retry package failures or run without a digest', () => {
    const name = '@aipdd/dsh-example'
    const spec = 'https://example.test/a-1.0.0.tgz'
    for (const kind of ['build-blocked', 'permission', 'integrity', 'no-matching-version'] as const) {
      expect(shouldUseP2PFallback({ name, spec, expectedSha256: 'a'.repeat(64), kind })).toBe(false)
    }
    expect(shouldUseP2PFallback({ name, spec, kind: 'network' })).toBe(false)
    expect(shouldUseP2PFallback({ name, spec: 'a@1.0.0', expectedSha256: 'a'.repeat(64), kind: 'network' })).toBe(false)
    expect(shouldUseP2PFallback({ name: 'acme/x', spec, expectedSha256: 'a'.repeat(64), kind: 'network' })).toBe(false)
  })
})
