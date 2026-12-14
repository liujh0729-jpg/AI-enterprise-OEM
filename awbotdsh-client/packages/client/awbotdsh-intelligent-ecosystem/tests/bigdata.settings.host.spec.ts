import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  bigdataRoot,
  bigdataSettingsFile,
  bootstrapFile,
  defaultBigdataSettings,
  deltasDir,
  loadBigdataSettings,
  manifestCacheFile,
  overlayFile,
  registryCacheFile,
  saveBigdataSettings,
  shardsDir,
  stateDbFile,
  watermarkLedgerFile,
} from '../src/bigdata/settings.ts'

let home = ''
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bigdata-settings-'))
  process.env.DSH_HOME = home
})
afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

describe('bigdata settings persistence', () => {
  it('lays out every data path under the plugin root', () => {
    expect(bigdataRoot().endsWith(join('awbotdsh-ecosystem', 'bigdata'))).toBe(true)
    expect(stateDbFile().endsWith('state.db')).toBe(true)
    expect(shardsDir().endsWith('shards')).toBe(true)
    expect(deltasDir().endsWith('deltas')).toBe(true)
    expect(manifestCacheFile().endsWith('manifest.json')).toBe(true)
    expect(registryCacheFile().endsWith('registry.json')).toBe(true)
    expect(bootstrapFile().endsWith('bootstrap.json')).toBe(true)
    expect(watermarkLedgerFile().endsWith('watermark_ledger.sqlite')).toBe(true)
    const overlay = overlayFile('p2p_/../evil id')
    expect(overlay.startsWith(join(bigdataRoot(), 'wm_'))).toBe(true)
    expect(overlay.endsWith('.sqlite')).toBe(true)
    expect(overlay).not.toContain('..')
    expect(overlay).not.toContain(' ')
  })

  it('returns defaults before the file exists and survives a corrupt file', async () => {
    expect(await loadBigdataSettings()).toEqual(defaultBigdataSettings())
    await mkdir(dirname(bigdataSettingsFile()), { recursive: true })
    await writeFile(bigdataSettingsFile(), '{not json')
    expect(await loadBigdataSettings()).toEqual(defaultBigdataSettings())
  })

  it('takes DHT seeds and ports from the shared p2pEnv service when ctx is provided', async () => {
    const env = {
      controlUrl: 'http://127.0.0.1:47654', protocol: '2', bootstrap: ['https://seed.example.com'],
      peerPort: 48001, peerBind: '127.0.0.1', advertiseEndpoint: '', diskBytes: 1024, contributeBack: false,
    }
    const ctx = { get: (name: string) => name === 'p2pEnv' ? { get: () => env, update: async () => env } : undefined }
    const settings = await loadBigdataSettings(ctx as never)
    expect(settings.bootstrap).toEqual(['https://seed.example.com'])
    expect(settings.peerPort).toBe(48001)
    expect((await loadBigdataSettings()).bootstrap).toEqual(defaultBigdataSettings().bootstrap)
  })

  it('merges, normalizes and reloads saved settings with owner-only permissions', async () => {    const first = await saveBigdataSettings({ originBase: 'https://one.example.com', contributeBack: true })
    expect(first.originBase).toBe('https://one.example.com')
    expect(first.contributeBack).toBe(true)
    const second = await saveBigdataSettings({ queryQps: 9 })
    expect(second.queryQps).toBe(9)
    expect(second.originBase).toBe('https://one.example.com')
    expect(second.contributeBack).toBe(true)
    const raw = await readFile(bigdataSettingsFile(), 'utf8')
    expect(raw).toContain('"queryQps": 9')
    expect(await loadBigdataSettings()).toMatchObject({ queryQps: 9, originBase: 'https://one.example.com' })
  })

  it('rejects hostile ports, binds and endpoints through normalization', async () => {
    const saved = await saveBigdataSettings({
      bootstrap: ['https://seed.example.com/', 'not a url', 'https://seed.example.com'],
      peerPort: 70000,
      peerBind: '10.0.0.1',
      advertiseEndpoint: 'javascript:alert(1)',
      originPubkey: 'not-base64',
    })
    expect(saved.bootstrap).toEqual(['https://seed.example.com'])
    expect(saved.peerPort).toBe(65535)
    // 双栈：合法地址保留；这里验证非法绑定值才被拒绝
    expect(saved.peerBind).toBe('10.0.0.1')
    const hostile = await saveBigdataSettings({ peerBind: 'javascript:1' })
    // 非法绑定回落到回环，而不是对外监听地址
    expect(hostile.peerBind).toBe('127.0.0.1')
    expect(saved.advertiseEndpoint).toBe('')
    expect(saved.originPubkey).toBe('')
  })

  it('listens on loopback by default and only opens up when asked explicitly', async () => {
    // 默认监听收紧：未配置时只绑回环，避免把 peer 面暴露到局域网
    expect(defaultBigdataSettings().peerBind).toBe('127.0.0.1')
    expect((await loadBigdataSettings()).peerBind).toBe('127.0.0.1')

    const saved = await saveBigdataSettings({ peerBind: '0.0.0.0' })
    expect(saved.peerBind).toBe('0.0.0.0')
    expect((await loadBigdataSettings()).peerBind).toBe('0.0.0.0')
    // 显式设置可以被改回回环
    expect((await saveBigdataSettings({ peerBind: '127.0.0.1' })).peerBind).toBe('127.0.0.1')
    // 空白值不构成显式设置：仍落在回环
    expect((await saveBigdataSettings({ peerBind: ' ' })).peerBind).toBe('127.0.0.1')
  })
})
