import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { baseInfo, computeMachineCodeHash, ensureDeviceIdentity } from '../src/session/identity.js'

/** 每个用例用独立 DSH_HOME，验证身份生成、持久化与文件权限。 */
let home = ''
const previous = process.env.DSH_HOME

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'lc-identity-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previous === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous
  await rm(home, { recursive: true, force: true })
})

describe('设备身份', () => {
  it('同一 salt 产生同一机器码，不同 salt 不同', () => {
    const a = computeMachineCodeHash('salt-a')
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(computeMachineCodeHash('salt-a')).toBe(a)
    expect(computeMachineCodeHash('salt-b')).not.toBe(a)
  })

  it('首次生成并落盘 0600，再次读取保持同一身份', async () => {
    const first = await ensureDeviceIdentity()
    expect(first.nodeId).toMatch(/[0-9a-f-]{36}/)
    expect(first.nodeSecret.split('.')).toHaveLength(2)
    const file = join(home, 'awbotdsh-local-compute', 'device-identity.json')
    const saved = JSON.parse(await readFile(file, 'utf8')) as { nodeId: string }
    expect(saved.nodeId).toBe(first.nodeId)
    if (process.platform !== 'win32') {
      expect((await stat(file)).mode & 0o777).toBe(0o600)
    }
    const second = await ensureDeviceIdentity()
    expect(second).toEqual(first)
  })

  it('身份文件损坏时重新生成', async () => {
    const { writeFile, mkdir } = await import('node:fs/promises')
    const dir = join(home, 'awbotdsh-local-compute')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'device-identity.json'), '{not json')
    const identity = await ensureDeviceIdentity()
    expect(identity.nodeId).toBeTruthy()
  })

  it('基础信息不含用户凭据', () => {
    const info = baseInfo()
    expect(info).toMatchObject({ runtime: 'awbotdsh' })
    expect(info.cpus).toBeGreaterThan(0)
    expect(info.memoryBytes).toBeGreaterThan(0)
    expect(JSON.stringify(info)).not.toMatch(/secret|token|key/i)
  })
})
