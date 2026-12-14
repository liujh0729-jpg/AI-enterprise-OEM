import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultSettings, loadSettings, normalizeSettings, pluginRoot } from '../../src/awb-marketing/settings.ts'

describe('marketing appearance', () => {
  it('defaults to follow and accepts only known values', () => {
    expect(defaultSettings().appearance).toBe('follow')
    expect(normalizeSettings({ appearance: 'light' }).appearance).toBe('light')
    expect(normalizeSettings({ appearance: 'dark' }).appearance).toBe('dark')
    expect(normalizeSettings({ appearance: 'purple' }).appearance).toBe('follow')
    expect(normalizeSettings({}).appearance).toBe('follow')
  })
})

describe('marketing data root', () => {
  let home = ''
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'marketing-root-'))
    process.env.DSH_HOME = home
  })
  afterEach(async () => {
    delete process.env.DSH_HOME
    await rm(home, { recursive: true, force: true })
  })

  it('merges the legacy awbotdsh-marketing directory once', async () => {
    const legacy = join(home, 'awbotdsh-marketing')
    await mkdir(legacy, { recursive: true })
    await writeFile(join(legacy, 'settings.json'), JSON.stringify({ appearance: 'dark' }))
    const root = pluginRoot()
    expect(root).toBe(join(home, 'awbotdsh-ecosystem', 'marketing'))
    expect(JSON.parse(await readFile(join(root, 'settings.json'), 'utf8'))).toMatchObject({ appearance: 'dark' })
    expect((await loadSettings()).appearance).toBe('dark')
  })
})
