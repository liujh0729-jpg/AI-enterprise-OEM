import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * 接单前置条件：没有证据签名 sidecar 时，即使 Key 与运行时都具备，
 * 也必须在注册设备之前被拒绝，并给出可读原因。
 */
let home = ''
const previous = process.env.DSH_HOME
const originalFetch = globalThis.fetch

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'lc-gate-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previous === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous
  globalThis.fetch = originalFetch
  await rm(home, { recursive: true, force: true })
})

/** 最小宿主：凭据返回一个 Key，不提供 subprocess（本用例在启动 sidecar 之前就应被拒绝）。 */
function fakeContext(): { get: (name: string) => unknown; logger: Record<string, () => void> } {
  return {
    get: (name: string) => {
      if (name === 'credentials') {
        return {
          resolve: async () => ({ value: 'sk-test', source: 'file' }),
          describe: async () => ({ configured: true }),
        }
      }
      return undefined
    },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  }
}

const config = (sidecar: { executable: string; sha256: string }) => ({
  ollamaUrl: { get: () => 'http://127.0.0.1:11434' },
  comfyuiUrl: { get: () => 'http://127.0.0.1:8188' },
  funasrUrl: { get: () => 'http://127.0.0.1:8741' },
  lightx2vUrl: { get: () => 'http://127.0.0.1:18752' },
  vectcutUrl: { get: () => 'http://127.0.0.1:9000' },
  accepting: { get: () => false },
  maxConcurrency: { get: () => 1 },
  defaultModel: { get: () => 'm' },
  comfyuiDir: { get: () => '' },
  deviceName: { get: () => 'dev' },
  sidecarExecutable: { get: () => sidecar.executable },
  sidecarSha256: { get: () => sidecar.sha256 },
})

describe('接单前置条件（sidecar 属环境监测）', () => {
  it('默认随包 sidecar 未启动时拒绝接入共享算力，且不发起任何网络请求', async () => {
    let requested = false
    globalThis.fetch = (async () => { requested = true; return new Response('{}') }) as typeof fetch
    const { LocalCompute } = await import('../src/service.js')
    const service = new LocalCompute(fakeContext() as never, config({ executable: '', sha256: '' }) as never)
    const phase = await service.setAccepting(true)
    expect(phase.accepting).toBe(false)
    expect(phase.reason).toContain('未启动')
    expect(requested).toBe(false)
    await service.dispose()
  })

  it('显式配置的 sidecar 产物缺失时拒绝并说明未安装', async () => {
    let requested = false
    globalThis.fetch = (async () => { requested = true; return new Response('{}') }) as typeof fetch
    const { LocalCompute } = await import('../src/service.js')
    const service = new LocalCompute(fakeContext() as never, config({ executable: join(home, 'missing-signer.mjs'), sha256: 'a'.repeat(64) }) as never)
    const status = service.sidecarStatus()
    expect(status.configured).toBe(false)
    expect(status.reason).toContain('不可用')
    const phase = await service.setAccepting(true)
    expect(phase.accepting).toBe(false)
    expect(phase.reason).toContain('未安装')
    expect(requested).toBe(false)
    await service.dispose()
  })
})
