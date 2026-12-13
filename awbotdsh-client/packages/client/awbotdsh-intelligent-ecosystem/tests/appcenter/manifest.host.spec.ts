import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MAX_PACKAGE_BYTES,
  isAllowedDownloadUrl,
  normalizeSha256,
  validateIndex,
} from '../../src/appcenter/manifest.ts'

const SHA = 'a'.repeat(64)

function app(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    appId: 'app_demo',
    name: '演示小游戏',
    version: '1.0.0',
    runtime: 'G1',
    entry: 'index.html',
    size: 5242880,
    sha256: SHA,
    download: 'https://github.com/owner/repo/releases/download/v1.0.0/demo.zip',
    permissions: { 'p2p.readAssets': true, storage: { quotaBytes: 1048576 } },
    p2pContribution: 'required',
    ...overrides,
  }
}

function index(apps: unknown[] = [app()], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { schema: 1, name: '官方应用中心', updatedAt: '2026-12-13T08:00:00Z', apps, ...extra }
}

/** 只取错误码：合法条目返回空数组，非法条目列出全部错误码。 */
function codesOf(appOverrides: Record<string, unknown>): string[] {
  const result = validateIndex(index([app(appOverrides)]))
  if (result.ok) expect(result.index).not.toBeNull()
  else expect(result.index).toBeNull()
  return result.errors.map(error => error.code)
}

describe('validateIndex', () => {
  it('accepts the documented index and normalizes sha256 and download', () => {
    const result = validateIndex(index([app({ sha256: `sha256:${SHA.toUpperCase()}` })]))
    expect(result.ok).toBe(true)
    expect(result.errors).toEqual([])
    expect(result.index?.schema).toBe(1)
    expect(result.index?.apps).toHaveLength(1)
    expect(result.index?.apps[0]).toMatchObject({
      appId: 'app_demo',
      version: '1.0.0',
      runtime: 'G1',
      size: 5242880,
      sha256: SHA,
      p2pContribution: 'required',
    })
  })

  it('accepts an empty apps array (a source may publish nothing)', () => {
    expect(validateIndex(index([])).ok).toBe(true)
  })

  it('rejects a non-object body and a wrong schema without throwing', () => {
    expect(validateIndex(null).errors.map(error => error.code)).toEqual(['index.not-object'])
    expect(validateIndex([]).errors.map(error => error.code)).toEqual(['index.not-object'])
    expect(validateIndex(index([], { schema: 2 })).errors.map(error => error.code)).toEqual(['schema.unsupported'])
    expect(validateIndex({ apps: [] }).errors.map(error => error.code)).toEqual(['schema.unsupported'])
  })

  it('rejects a missing or non-array apps field', () => {
    expect(validateIndex({ schema: 1 }).errors.map(error => error.code)).toEqual(['apps.missing'])
    expect(validateIndex({ schema: 1, apps: {} }).errors.map(error => error.code)).toEqual(['apps.missing'])
  })

  it('collects every field error instead of stopping at the first one', () => {
    const result = validateIndex(index([app({ appId: 'App Demo', version: 'v1', runtime: 'G9', sha256: 'nope' })]))
    expect(result.ok).toBe(false)
    const codes = result.errors.map(error => error.code)
    expect(codes).toContain('appId.invalid')
    expect(codes).toContain('version.invalid')
    expect(codes).toContain('runtime.invalid')
    expect(codes).toContain('sha256.invalid')
    expect(result.errors.every(error => error.message.length > 0)).toBe(true)
    expect(result.errors.every(error => error.path.startsWith('$.apps[0]'))).toBe(true)
  })

  it('rejects duplicate appIds inside one index', () => {
    expect(validateIndex(index([app(), app()])).errors.map(error => error.code)).toContain('appId.duplicate')
  })

  it('caps community entries at G1 and honours a higher injected ceiling', () => {
    expect(codesOf({ runtime: 'G2' })).toEqual(expect.arrayContaining(['runtime.exceeds-allowed']))
    expect(codesOf({ runtime: 'G3' })).toEqual(expect.arrayContaining(['runtime.exceeds-allowed']))
    const trusted = validateIndex(index([app({
      runtime: 'G2', entry: 'package.json', trusted: true, packageName: '@aipdd/dsh-demo',
    })]), { maxRuntime: 'G2' })
    expect(trusted.ok).toBe(true)
    expect(trusted.index?.apps[0]?.runtime).toBe('G2')
    expect(codesOf({ runtime: 'G0' })).toEqual([])
  })

  it('rejects path traversal, absolute paths and drive letters in entry', () => {
    expect(codesOf({ entry: '../escape.html' })).toEqual(['entry.invalid'])
    expect(codesOf({ entry: '/etc/passwd' })).toEqual(['entry.invalid'])
    expect(codesOf({ entry: 'C:\\windows\\system32\\evil.html' })).toEqual(['entry.invalid'])
    expect(codesOf({ entry: 'a/../../b.html' })).toEqual(['entry.invalid'])
    expect(codesOf({ entry: 'game/index.html' })).toEqual([])
  })

  it('rejects a non-positive or over-limit size', () => {
    expect(codesOf({ size: 0 })).toEqual(['size.invalid'])
    expect(codesOf({ size: -1 })).toEqual(['size.invalid'])
    expect(codesOf({ size: 1.5 })).toEqual(['size.invalid'])
    expect(codesOf({ size: 'big' })).toEqual(['size.invalid'])
    expect(codesOf({ size: DEFAULT_MAX_PACKAGE_BYTES + 1 })).toEqual(['size.too-large'])
    const tightened = validateIndex(index([app({ size: 2048 })]), { maxPackageBytes: 1024 })
    expect(tightened.errors.map(error => error.code)).toEqual(['size.too-large'])
  })

  it('rejects a malformed sha256', () => {
    expect(codesOf({ sha256: 'f'.repeat(63) })).toEqual(['sha256.invalid'])
    expect(codesOf({ sha256: `md5:${SHA}` })).toEqual(['sha256.invalid'])
    expect(codesOf({ sha256: undefined })).toEqual(['sha256.invalid'])
  })

  it('only allows the GitHub download hosts over https', () => {
    expect(codesOf({ download: 'http://github.com/owner/repo/x.zip' })).toEqual(['download.invalid'])
    expect(codesOf({ download: 'https://evil.example.com/x.zip' })).toEqual(['download.invalid'])
    expect(codesOf({ download: 'https://github.com.evil.example.com/x.zip' })).toEqual(['download.invalid'])
    expect(codesOf({ download: 'https://user:pass@github.com/x.zip' })).toEqual(['download.invalid'])
    expect(codesOf({ download: 'https://github.com:8443/x.zip' })).toEqual(['download.invalid'])
    expect(codesOf({ download: 'not a url' })).toEqual(['download.invalid'])
    expect(codesOf({ download: undefined })).toEqual(['download.invalid'])
  })

  it('accepts every allowlisted host, including redirect targets', () => {
    expect(codesOf({ download: 'https://github.com/owner/repo/releases/download/v1/app.zip' })).toEqual([])
    expect(codesOf({ download: 'https://objects.githubusercontent.com/github-production-release-asset/x?token=1' })).toEqual([])
    expect(codesOf({ download: 'https://raw.githubusercontent.com/owner/repo/main/dist/app.zip' })).toEqual([])
  })

  it('requires p2pContribution to be exactly "required"', () => {
    expect(codesOf({ p2pContribution: 'optional' })).toEqual(['p2pContribution.invalid'])
    expect(codesOf({ p2pContribution: undefined })).toEqual(['p2pContribution.invalid'])
    expect(codesOf({ p2pContribution: true })).toEqual(['p2pContribution.invalid'])
  })

  it('requires permissions to be an object and ignores unknown permission keys', () => {
    expect(codesOf({ permissions: ['p2p.readAssets'] })).toEqual(['permissions.invalid'])
    expect(codesOf({ permissions: undefined })).toEqual(['permissions.invalid'])
    expect(codesOf({ permissions: { 'p2p.rooms': { join: true } } })).toEqual([])
  })

  it('validates optional icon, description and changelog fields', () => {
    expect(codesOf({ icon: 'http://images.example.com/a.png' })).toEqual(['icon.invalid'])
    expect(codesOf({ icon: 'https://objects.githubusercontent.com/a.png' })).toEqual([])
    expect(codesOf({ description: 'x'.repeat(501) })).toEqual(['description.invalid'])
    expect(codesOf({ changelog: 42 })).toEqual(['changelog.invalid'])
  })

  it('validates the index-level metadata', () => {
    const result = validateIndex({ schema: 1, apps: [], updatedAt: 'not-a-date', signature: 7 })
    expect(result.errors.map(error => error.code)).toEqual(['updatedAt.invalid', 'signature.invalid'])
  })

  it('rejects an oversized apps array', () => {
    const apps = Array.from({ length: 5001 }, () => ({}))
    expect(validateIndex(index(apps)).errors.map(error => error.code)).toEqual(['apps.too-many'])
  })
})

describe('download URL helpers', () => {
  it('normalizes sha256 prefixes', () => {
    expect(normalizeSha256(`sha256:${SHA.toUpperCase()}`)).toBe(SHA)
    expect(normalizeSha256(SHA)).toBe(SHA)
    expect(normalizeSha256(`sha256:${SHA}g`)).toBeNull()
    expect(normalizeSha256(7)).toBeNull()
  })

  it('rejects non-https, private hosts and unsupported ports', () => {
    expect(isAllowedDownloadUrl('https://github.com/a.zip')).toBe(true)
    expect(isAllowedDownloadUrl('http://github.com/a.zip')).toBe(false)
    expect(isAllowedDownloadUrl('https://127.0.0.1/a.zip')).toBe(false)
    expect(isAllowedDownloadUrl('https://localhost/a.zip')).toBe(false)
    expect(isAllowedDownloadUrl('https://raw.githubusercontent.com:8443/a.zip')).toBe(false)
    expect(isAllowedDownloadUrl(undefined)).toBe(false)
  })

  it('honours an injected host allowlist', () => {
    expect(isAllowedDownloadUrl('https://cdn.example.com/a.zip', ['cdn.example.com'])).toBe(true)
    expect(isAllowedDownloadUrl('https://github.com/a.zip', ['cdn.example.com'])).toBe(false)
  })
})

describe('validateIndex: G2 native plugins', () => {
  const g2 = app({
    runtime: 'G2',
    entry: 'package.json',
    packageName: '@aipdd/dsh-awbotdsh-secret-realm',
    trusted: true,
  })

  it('accepts a trusted G2 entry only when the source allows G2', () => {
    const result = validateIndex(index([g2]), { maxRuntime: 'G2' })
    expect(result.ok).toBe(true)
    expect(result.index?.apps[0]).toMatchObject({ runtime: 'G2', packageName: '@aipdd/dsh-awbotdsh-secret-realm', trusted: true })
  })

  it('rejects G2 without trust/packageName', () => {
    const result = validateIndex(index([app({ runtime: 'G2', entry: 'package.json' })]), { maxRuntime: 'G2' })
    const codes = result.errors.map(error => error.code)
    expect(codes).toContain('trusted.required')
    expect(codes).toContain('packageName.invalid')
  })

  it('keeps the community source cap at G1', () => {
    const codes = validateIndex(index([g2])).errors.map(error => error.code)
    expect(codes).toContain('runtime.exceeds-allowed')
  })
})
