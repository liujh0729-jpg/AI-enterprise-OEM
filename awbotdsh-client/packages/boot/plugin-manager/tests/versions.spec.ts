/** Reading `pnpm view` answers about published versions. */
import { expect, it } from 'vitest'
import { newerVersions, publishedVersions, versionFacts } from '../src/versions.ts'

it('reads one version\'s manifest, keeping the asked identity when the answer omits it', () => {
  const bundle = { bundle: { patch: './p.yml' } }
  expect(versionFacts({ name: 'x', version: '1.0.0', engines: { dsh: '>=1' }, peerDependencies: { a: '1' }, deprecated: 'old', dsh: bundle }, 'y', '2.0.0')).toEqual({
    manifest: { name: 'x', version: '1.0.0', engines: { dsh: '>=1' }, peerDependencies: { a: '1' } }, bundle: true, deprecated: 'old',
  })
  expect(versionFacts({ dsh: { bundle: 'no' }, deprecated: '' }, 'y', '2.0.0')).toEqual({ manifest: { name: 'y', version: '2.0.0' }, bundle: false })
  expect(versionFacts('scalar', 'y', '2.0.0')).toEqual({ manifest: { name: 'y', version: '2.0.0' }, bundle: false })
})

it('orders newer semver versions newest first and ignores time and tags that are not objects', () => {
  expect(newerVersions({ versions: ['1.0.0', '1.10.0', '1.2.0', 7], time: 'x', 'dist-tags': [] }, '1.0.0')).toEqual([
    { version: '1.10.0', tags: [], prerelease: false, newer: true },
    { version: '1.2.0', tags: [], prerelease: false, newer: true },
  ])
  expect(() => newerVersions(null, '1.0.0')).toThrow('pnpm view answered no versions')
})

it('keeps every published version, marking which are newer so a rollback can be explained', () => {
  expect(publishedVersions({ versions: ['0.9.0', '1.1.0', '1.0.0'], time: { '1.1.0': '2026-01-02T00:00:00.000Z' }, 'dist-tags': { latest: '1.1.0' } }, '1.0.0')).toEqual([
    { version: '1.1.0', publishedAt: '2026-01-02T00:00:00.000Z', tags: ['latest'], prerelease: false, newer: true },
    { version: '1.0.0', tags: [], prerelease: false, newer: false },
    { version: '0.9.0', tags: [], prerelease: false, newer: false },
  ])
})
