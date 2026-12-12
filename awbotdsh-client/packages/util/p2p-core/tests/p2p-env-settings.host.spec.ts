import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  defaultP2PEnvSettings,
  loadP2PEnvSettings,
  normalizeP2PEnvSettings,
  p2pEnvSettingsFile,
  saveP2PEnvSettings,
} from '../src/index.ts'

const previousHome = process.env.DSH_HOME
let root: string | null = null

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  if (root) await rm(root, { recursive: true, force: true })
  root = null
})

async function useTempHome(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), 'p2p-env-'))
  process.env.DSH_HOME = root
}

describe('环境级 P2P 配置', () => {
  it('默认值完整且与常量一致', () => {
    const defaults = defaultP2PEnvSettings()
    expect(defaults.controlUrl).toBe('http://127.0.0.1:47654')
    expect(defaults.peerPort).toBe(47654)
    expect(defaults.bootstrap).toEqual([])
  })

  it('非法值回落到旧值，合法值被保留', () => {
    const base = defaultP2PEnvSettings()
    const normalized = normalizeP2PEnvSettings({
      controlUrl: 'not a url',
      peerPort: 70000,
      peerBind: '10.0.0.1',
      bootstrap: 'https://a.example, https://b.example, bad',
      diskBytes: 1024,
    }, base)
    expect(normalized.controlUrl).toBe(base.controlUrl)
    expect(normalized.peerPort).toBe(65535)
    expect(normalized.peerBind).toBe(base.peerBind)
    expect(normalized.bootstrap).toEqual(['https://a.example', 'https://b.example'])
    expect(normalized.diskBytes).toBe(128 * 1024 * 1024)
  })

  it('写入后可从共享文件读回，且只合并给定键', async () => {
    await useTempHome()
    expect(p2pEnvSettingsFile()).toBe(join(root as string, 'awbotdsh-p2p', 'settings.json'))
    await saveP2PEnvSettings({ peerPort: 50001, bootstrap: ['https://seed.example'] })
    const saved = await saveP2PEnvSettings({ contributeBack: true })
    expect(saved.peerPort).toBe(50001)
    expect(saved.bootstrap).toEqual(['https://seed.example'])
    expect(saved.contributeBack).toBe(true)
    expect((await loadP2PEnvSettings()).peerPort).toBe(50001)
  })

  it('文件缺失时返回默认配置', async () => {
    await useTempHome()
    expect(await loadP2PEnvSettings()).toEqual(defaultP2PEnvSettings())
  })
})
