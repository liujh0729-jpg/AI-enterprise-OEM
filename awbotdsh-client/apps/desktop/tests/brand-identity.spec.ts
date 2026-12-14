/**
 * AWBotDSH application identity and shipped plugin provisioning.
 *
 * Two product guarantees are pinned here, both independent of the client build
 * profile and of code signing:
 *
 * - The packaging identity is AWBotDSH. `appId` comes from the packaging
 *   environment only, `productName` is a constant, and the packaged manifest
 *   never gains a `name`/`productName` override, so Electron's userData
 *   directory stays the directory earlier releases used. Identity drift there
 *   is what makes an upgraded install look logged out: settings, cookies, and
 *   the desktop session live under userData, while the platform login itself
 *   lives in `$DSH_HOME/awbotdsh-link/link.json`.
 * - Every Web/Desktop profile carries the AWBotDSH default plugin set. The
 *   sidebar brand and the platform login row are the `@aipdd/dsh-awbotdsh-api-link`
 *   client plugin's; a profile without it falls back to the generic local-build
 *   label. Provisioning a new profile and upgrading an older one both add the
 *   plugin, remove retired package names, and leave the user's own patch layer
 *   (platform bindings and model configuration) untouched.
 */
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_PROFILE_BUNDLES, DEFAULT_PROFILE_PLUGINS, initProfile } from '@deepseek-ai/dsh-app-boot'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'

const BRAND_PLUGIN = '@aipdd/dsh-awbotdsh-api-link'
const RETIRED_BRAND_PLUGIN = '@aipdd/dsh-awbotdsh-link'

/** The profile manifest fields these provisioning assertions read. */
interface ProfileManifest {
  dsh: { profile: { bundles: string[] } }
  dependencies: Record<string, string>
}
const roots: string[] = []

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-identity-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Read the packaging product name; the published config type narrows it away, Electron still consumes it. */
function productNameOf(config: object): unknown {
  return Reflect.get(config, 'productName')
}

/** Packaging environment shared by every Desktop target; unsigned builds add only signing switches. */
const packagingEnvironment = {
  DSH_DESKTOP_APP_ID: 'com.awbotdsh.desktop',
  DSH_DESKTOP_UNSIGNED: '1',
} as const

describe('desktop application identity', () => {
  it('keeps the AWBotDSH product name and packaging appId across client build profiles', async () => {
    const { createElectronBuilderConfig } = await import('../scripts/electron-builder-config.mjs')
    const local = createElectronBuilderConfig({
      ...packagingEnvironment,
      DSH_CLIENT_BUILD_PROFILE: 'local',
      DSH_CLIENT_VERSION: '1.8.4',
      DSH_CLIENT_COMMIT_HASH: '0123456',
    }, 'darwin', 'arm64')
    const official = createElectronBuilderConfig({
      ...packagingEnvironment,
      DSH_CLIENT_BUILD_PROFILE: 'official',
      DSH_CLIENT_VERSION: '1.8.4',
      DSH_CLIENT_COMMIT_HASH: '0123456',
    }, 'darwin', 'arm64')

    for (const config of [local, official]) {
      expect(productNameOf(config)).toBe('AWBotDSH')
      expect(config.appId).toBe('com.awbotdsh.desktop')
      expect(config.protocols).toEqual([{ name: 'AWBotDSH', schemes: ['dsh'] }])
    }
    expect(local.appId).toBe(official.appId)
    expect(productNameOf(local)).toBe(productNameOf(official))
  })

  it('never injects an application-name override that would move userData', async () => {
    const { createElectronBuilderConfig } = await import('../scripts/electron-builder-config.mjs')
    const config = createElectronBuilderConfig({ ...packagingEnvironment }, 'darwin', 'arm64')
    expect(Object.hasOwn(config.extraMetadata, 'name')).toBe(false)
    expect(Object.hasOwn(config.extraMetadata, 'productName')).toBe(false)
    // Electron derives the default userData directory from `productName`, else
    // `name`; the shipped manifest fixes `name`, so every release resolves the
    // same directory as long as neither field changes.
    const manifest: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect(manifest).toMatchObject({ name: '@deepseek-ai/dsh-desktop' })
    expect(Object.hasOwn(manifest as object, 'productName')).toBe(false)
  })
})

describe('shipped AWBotDSH plugin provisioning', () => {
  it('gives every new Web/Desktop profile the AWBotDSH brand plugin', () => {
    const root = workspace()
    const profile = join(root, 'profiles', 'desktop')
    initProfile(profile, PROFILE_TEMPLATES.web?.bundles ?? [])

    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as ProfileManifest
    expect(manifest.dsh.profile.bundles).toContain(BRAND_PLUGIN)
    expect(manifest.dependencies[BRAND_PLUGIN]).toBe(DEFAULT_PROFILE_PLUGINS[BRAND_PLUGIN])
    for (const bundle of DEFAULT_PROFILE_BUNDLES) expect(manifest.dsh.profile.bundles).toContain(bundle)
  })

  it('upgrades an older profile without dropping the user patch layer', () => {
    const root = workspace()
    const profile = join(root, 'profiles', 'desktop')
    mkdirSync(profile, { recursive: true })
    writeFileSync(join(profile, 'package.json'), JSON.stringify({
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: { [RETIRED_BRAND_PLUGIN]: '0.1.0', [BRAND_PLUGIN]: '0.2.5' },
      dsh: {
        profile: {
          bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', RETIRED_BRAND_PLUGIN, BRAND_PLUGIN],
        },
      },
    }))
    const userPatch = [
      '- id: llm-pi-ai',
      '  name: "@deepseek-ai/dsh-llm-pi-ai"',
      '  config:',
      '    providers:',
      '      aipdd:',
      '        apiKeyEnv: AIPDD_API_KEY',
      '',
    ].join('\n')
    writeFileSync(join(profile, 'cordis.patch.yml'), userPatch)

    initProfile(profile, PROFILE_TEMPLATES.web?.bundles ?? [])

    const manifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')) as ProfileManifest
    expect(manifest.dsh.profile.bundles).toContain(BRAND_PLUGIN)
    expect(manifest.dsh.profile.bundles).not.toContain(RETIRED_BRAND_PLUGIN)
    expect(manifest.dependencies[BRAND_PLUGIN]).toBe(DEFAULT_PROFILE_PLUGINS[BRAND_PLUGIN])
    expect(manifest.dependencies).not.toHaveProperty(RETIRED_BRAND_PLUGIN)
    // Existing configuration wins: the login binding and model settings stay.
    expect(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')).toBe(userPatch)
    expect(existsSync(join(profile, 'pnpm-workspace.yaml'))).toBe(true)
  })
})
