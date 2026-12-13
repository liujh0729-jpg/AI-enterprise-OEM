// 身份/数据目录改名回归：旧 `awbotdsh-intelligent-work` 数据一次性并入 `awbotdsh-ecosystem`，
// 与生态迁移器写同一个根，且绝不覆盖新目录里已有的文件。
import { existsSync, mkdtempSync, realpathSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrateEcosystem } from '../../src/core/migrate/ecosystem-migration.ts'
import { loadSettings, migrateLegacyDataDir, pluginRoot, settingsFile } from '../../src/settings.ts'

let base = ''
let root = ''
let home = ''
let previousHome: string | undefined

beforeEach(async () => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'ecosystem-data-dir-')))
  root = join(base, 'root')
  home = join(root, 'dsh-home')
  await mkdir(home, { recursive: true })
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(base, { recursive: true, force: true })
})

describe('生态数据目录改名', () => {
  it('把旧 awbotdsh-intelligent-work/settings.json 一次性并入新目录，并能被初始化读到', async () => {
    const previous = join(home, 'awbotdsh-intelligent-work')
    const stored = { appearance: 'dark', maxItemsPerRun: 6, parserSelection: { provider: 'deepseek', model: 'chat' } }
    await mkdir(join(previous, 'reports'), { recursive: true })
    await writeFile(join(previous, 'settings.json'), JSON.stringify(stored), 'utf8')
    await writeFile(join(previous, 'reports', 'r1.json'), '{"id":1}', 'utf8')
    expect(pluginRoot()).toBe(join(home, 'awbotdsh-ecosystem'))

    const report = migrateLegacyDataDir()

    expect(report.errors).toEqual([])
    expect(report.conflicts).toEqual([])
    expect(report.target).toBe(join(home, 'awbotdsh-ecosystem'))
    expect(settingsFile()).toBe(join(home, 'awbotdsh-ecosystem', 'settings.json'))
    expect(existsSync(settingsFile())).toBe(true)
    expect(JSON.parse(await readFile(settingsFile(), 'utf8'))).toEqual(stored)
    expect(await readFile(join(home, 'awbotdsh-ecosystem', 'reports', 'r1.json'), 'utf8')).toBe('{"id":1}')
    // 初始化路径读到的是迁移后的设置，而不是默认值。
    expect(await loadSettings()).toMatchObject({
      appearance: 'dark',
      maxItemsPerRun: 6,
      parserSelection: { provider: 'deepseek', model: 'chat' },
    })
    // 旧目录可能被独立插件继续使用：合并只读源，不删除、不改写。
    expect(existsSync(join(previous, 'settings.json'))).toBe(true)
    expect(report.sources.find(source => source.path === previous)?.status).toBe('merged')
  })

  it('新目录已有同名文件时不覆盖，并留下可诊断的冲突', async () => {
    const previous = join(home, 'awbotdsh-intelligent-work')
    const next = join(home, 'awbotdsh-ecosystem')
    await mkdir(previous, { recursive: true })
    await writeFile(join(previous, 'settings.json'), JSON.stringify({ maxItemsPerRun: 9 }), 'utf8')
    await mkdir(next, { recursive: true })
    const current = JSON.stringify({ maxItemsPerRun: 2 })
    await writeFile(join(next, 'settings.json'), current, 'utf8')

    const report = migrateLegacyDataDir()

    expect(await readFile(join(next, 'settings.json'), 'utf8')).toBe(current)
    expect(await loadSettings()).toMatchObject({ maxItemsPerRun: 2 })
    expect(report.conflicts).toEqual([
      expect.objectContaining({
        source: join(previous, 'settings.json'),
        target: join(next, 'settings.json'),
        reason: 'content-differs',
      }),
    ])
    expect(report.sources.find(source => source.path === previous)?.status).toBe('partial')
  })

  it('重跑幂等：同内容不再复制、不报冲突', async () => {
    const previous = join(home, 'awbotdsh-intelligent-work')
    await mkdir(previous, { recursive: true })
    await writeFile(join(previous, 'settings.json'), JSON.stringify({ maxItemsPerRun: 4 }), 'utf8')
    expect(migrateLegacyDataDir().sources.find(source => source.path === previous)?.copied).toBe(1)

    const again = migrateLegacyDataDir()

    expect(again.errors).toEqual([])
    expect(again.conflicts).toEqual([])
    expect(again.sources.find(source => source.path === previous)).toMatchObject({ status: 'merged', copied: 0, kept: 1 })
  })

  it('生态迁移器与 pluginRoot() 写同一个根', async () => {
    const report = await migrateEcosystem({
      root,
      dshHome: home,
      legacyWorldDir: join(root, 'no-legacy-world'),
      stamp: 'test-run',
    })

    expect(report.errors).toEqual([])
    expect(report.sources[0]?.target).toBe(pluginRoot())
    expect(existsSync(join(pluginRoot(), 'world'))).toBe(true)
    expect(dirname(pluginRoot())).toBe(home)
  })
})
