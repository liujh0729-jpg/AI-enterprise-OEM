import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { clientPackageArtifactCommands, postBundleCommands } from './build-client-package-artifacts.ts'

const root = resolve(import.meta.dirname, '..')

describe('client package post-bundle artifacts', () => {
  it('extracts only the commands after tsdown', () => {
    expect(postBundleCommands('tsdown')).toEqual([])
    expect(postBundleCommands('tsdown --config-loader native')).toEqual([])
    expect(postBundleCommands('tsdown && node scripts/copy-vendor.mjs && node scripts/check-bundle-loads.mjs'))
      .toEqual(['node scripts/copy-vendor.mjs', 'node scripts/check-bundle-loads.mjs'])
  })

  it('discovers every generator that ships runtime files in the client plugins', () => {
    const commands = clientPackageArtifactCommands(root)
    const commandsOf = (packageName: string) => commands
      .filter(entry => entry.packageName === packageName)
      .map(entry => entry.command)
    expect(commandsOf('@aipdd/dsh-awbotdsh-api-link')).toEqual([
      'node scripts/copy-vendor.mjs',
      'node scripts/check-bundle-loads.mjs',
    ])
    expect(commandsOf('@aipdd/dsh-awbotdsh-intelligent-ecosystem')).toEqual(expect.arrayContaining([
      'node --import tsx/esm scripts/build-panel.ts',
      'node --import tsx/esm scripts/build-knowledge-panel.ts',
      'node --import tsx/esm scripts/build-mcp-worker.ts',
    ]))
  })

  it('reads bundle scripts from a fixture workspace and ignores plain tsdown packages', () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'dsh-client-artifacts-'))
    try {
      mkdirSync(join(fixtureRoot, 'packages', 'client', 'alpha'), { recursive: true })
      mkdirSync(join(fixtureRoot, 'packages', 'client', 'beta'), { recursive: true })
      writeFileSync(join(fixtureRoot, 'packages', 'client', 'alpha', 'package.json'), JSON.stringify({
        name: '@test/alpha', scripts: { bundle: 'tsdown && node build.mjs' },
      }))
      writeFileSync(join(fixtureRoot, 'packages', 'client', 'beta', 'package.json'), JSON.stringify({
        name: '@test/beta', scripts: { bundle: 'tsdown' },
      }))
      expect(clientPackageArtifactCommands(fixtureRoot)).toEqual([{
        packageName: '@test/alpha',
        packageDir: join(fixtureRoot, 'packages', 'client', 'alpha'),
        command: 'node build.mjs',
      }])
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true })
    }
  })
})
