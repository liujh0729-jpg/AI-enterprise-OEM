import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { legacyWorldDir, worldDataDir } from '../../src/world/session.ts'

const saved = {
  DSH_HOME: process.env.DSH_HOME,
  APPDATA: process.env.APPDATA,
  AWBOT_SMALL_WORLD_DATA_DIR: process.env.AWBOT_SMALL_WORLD_DATA_DIR,
}

let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ec-world-paths-'))
  process.env.DSH_HOME = join(root, 'dsh')
  process.env.APPDATA = join(root, 'appdata')
  delete process.env.AWBOT_SMALL_WORLD_DATA_DIR
})
afterEach(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) Reflect.deleteProperty(process.env, key)
    else process.env[key] = value
  }
  await rm(root, { recursive: true, force: true })
})

describe('世界数据目录', () => {
  it('默认落在生态根，旧目录指向小世界原位置', () => {
    expect(worldDataDir()).toBe(join(root, 'dsh', 'awbotdsh-ecosystem', 'world'))
    expect(legacyWorldDir()).toBe(join(root, 'appdata', 'AWBotDSH', 'data', 'plugins', 'xiaoshijie'))
  })

  it('显式覆盖时旧目录提示为空', () => {
    process.env.AWBOT_SMALL_WORLD_DATA_DIR = join(root, 'custom-world')
    expect(worldDataDir()).toBe(join(root, 'custom-world'))
    expect(legacyWorldDir()).toBeNull()
  })
})
