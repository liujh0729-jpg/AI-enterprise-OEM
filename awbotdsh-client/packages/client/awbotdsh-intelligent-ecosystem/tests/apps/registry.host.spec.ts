import { describe, expect, it } from 'vitest'
import { AppRegistryError, createAppRegistry, normalizeManifest, type AppManifest } from '../../src/apps/registry.ts'

const SHA = 'a'.repeat(64)

function manifest(patch: Partial<AppManifest> = {}): AppManifest {
  return {
    appId: 'app_demo',
    version: '1.0.0',
    runtime: 'G1',
    entry: 'index.html',
    manifestSha256: `sha256:${SHA}`,
    ...patch,
  }
}

/** 取同步调用的错误码；没抛错返回 'NONE'。 */
function codeOf(fn: () => unknown): string {
  try {
    fn()
    return 'NONE'
  } catch (error) {
    return error instanceof AppRegistryError ? error.code : 'OTHER'
  }
}

describe('app registry: 登记与 active 指针', () => {
  it('归一化清单、首次登记自动激活，并按 appId/version 读取', () => {
    const registry = createAppRegistry()
    const outcome = registry.register(manifest({ capabilities: ['p2p.rooms', 'p2p.readAssets'] }))
    expect(outcome.created).toBe(true)
    expect(outcome.active).toBe(true)
    // sha256 前缀被归一化为 64 位小写十六进制
    expect(outcome.registration.manifestSha256).toBe(SHA)
    expect(outcome.registration.capabilities).toEqual(['p2p.readAssets', 'p2p.rooms'])
    expect(outcome.registration.trusted).toBe(false)
    expect(registry.activeVersionOf('app_demo')).toBe('1.0.0')
    expect(registry.get('app_demo')?.version).toBe('1.0.0')
    expect(registry.get('app_demo', '9.9.9')).toBeNull()
    expect(registry.get('app_missing')).toBeNull()
    expect(registry.list().map(item => `${item.appId}@${item.version}`)).toEqual(['app_demo@1.0.0'])
  })

  it('权限对象在登记时冻结拷贝，运行中改入参不生效', () => {
    const registry = createAppRegistry()
    const permissions: Record<string, unknown> = { 'p2p.rooms': { create: true, join: true, maxSeats: 8 } }
    const outcome = registry.register(manifest({ permissions }))
    permissions['p2p.rooms'] = { create: true, join: true, maxSeats: 64 }
    expect(outcome.registration.permissions).toEqual({ 'p2p.rooms': { create: true, join: true, maxSeats: 8 } })
    expect(Object.isFrozen(outcome.registration.permissions)).toBe(true)
  })

  it('同 appId + version 且内容一致时幂等', () => {
    const registry = createAppRegistry()
    const first = registry.register(manifest())
    const second = registry.register(manifest({ manifestSha256: SHA }))
    expect(second.created).toBe(false)
    expect(second.registration).toBe(first.registration)
    expect(registry.list()).toHaveLength(1)
  })

  it('同版本不同内容视为自我扩权：VERSION_CONFLICT', () => {
    const registry = createAppRegistry()
    registry.register(manifest())
    expect(codeOf(() => registry.register(manifest({ permissions: { 'p2p.publishAssets': true } })))).toBe('VERSION_CONFLICT')
    expect(codeOf(() => registry.register(manifest({ manifestSha256: 'b'.repeat(64) })))).toBe('VERSION_CONFLICT')
  })

  it('不同版本可并存，active 指针唯一且只在显式 activate 时切换', () => {
    const registry = createAppRegistry()
    registry.register(manifest({ version: '1.0.0' }))
    const second = registry.register(manifest({ version: '1.1.0' }))
    expect(second.active).toBe(false)
    expect(registry.list().map(item => item.version)).toEqual(['1.0.0', '1.1.0'])
    expect(registry.activeVersionOf('app_demo')).toBe('1.0.0')

    expect(registry.activate('app_demo', '1.1.0').version).toBe('1.1.0')
    expect(registry.activeVersionOf('app_demo')).toBe('1.1.0')
    expect(registry.get('app_demo')?.version).toBe('1.1.0')
    expect(registry.get('app_demo', '1.0.0')?.version).toBe('1.0.0')
    expect(codeOf(() => registry.activate('app_demo', '2.0.0'))).toBe('UNKNOWN_VERSION')
  })
})

describe('app registry: 运行时分级', () => {
  it('社区包上限 G1：G2/G3 必须 trusted', () => {
    const registry = createAppRegistry()
    expect(codeOf(() => registry.register(manifest({ runtime: 'G2' })))).toBe('RUNTIME_TRUST')
    expect(codeOf(() => registry.register(manifest({ runtime: 'G3' })))).toBe('RUNTIME_TRUST')
    expect(registry.register(manifest({ runtime: 'G2', trusted: true })).registration.runtime).toBe('G2')
    expect(registry.register(manifest({ appId: 'app_g3', runtime: 'G3', trusted: true })).registration.trusted).toBe(true)
    expect(registry.register(manifest({ appId: 'app_g0', runtime: 'G0', version: '0.0.1' })).registration.runtime).toBe('G0')
  })

  it('跨运行时级别的切换只能由 trusted 版本发起', () => {
    const registry = createAppRegistry()
    // trusted G2 active
    registry.register(manifest({ runtime: 'G2', trusted: true }))
    // 社区 G1 版本可登记，但不能把 active 指针降到 G1
    registry.register(manifest({ version: '1.1.0', runtime: 'G1' }))
    expect(registry.activeVersionOf('app_demo')).toBe('1.0.0')
    expect(codeOf(() => registry.activate('app_demo', '1.1.0'))).toBe('RUNTIME_LEVEL_CHANGE')
    expect(registry.get('app_demo')?.runtime).toBe('G2')

    // trusted 发行方可以显式降级
    registry.register(manifest({ version: '1.2.0', runtime: 'G1', trusted: true }))
    expect(registry.activate('app_demo', '1.2.0').runtime).toBe('G1')
    expect(registry.get('app_demo')?.runtime).toBe('G1')
  })

  it('同一级别内的普通升级不需要 trusted', () => {
    const registry = createAppRegistry()
    registry.register(manifest({ version: '1.0.0' }))
    registry.register(manifest({ version: '1.0.1' }))
    expect(registry.activate('app_demo', '1.0.1').version).toBe('1.0.1')
  })
})

describe('app registry: 清单校验与注销', () => {
  it('拒绝路径穿越与非法字段', () => {
    expect(codeOf(() => normalizeManifest(manifest({ entry: '../escape.js' })))).toBe('ENTRY')
    expect(codeOf(() => normalizeManifest(manifest({ entry: '/etc/passwd' })))).toBe('ENTRY')
    expect(codeOf(() => normalizeManifest(manifest({ appId: 'App Demo' })))).toBe('APP_ID')
    expect(codeOf(() => normalizeManifest(manifest({ version: 'v1' })))).toBe('VERSION')
    expect(codeOf(() => normalizeManifest(manifest({ manifestSha256: 'not-a-hash' })))).toBe('SHA256')
    expect(codeOf(() => normalizeManifest(manifest({ capabilities: [''] })))).toBe('CAPABILITIES')
    expect(codeOf(() => normalizeManifest({ ...manifest(), runtime: 'G9' as AppManifest['runtime'] }))).toBe('MANIFEST')
  })

  it('注销单版本会清掉 active 指针，不自动改派；注销全部返回 true', () => {
    const registry = createAppRegistry()
    registry.register(manifest({ version: '1.0.0' }))
    registry.register(manifest({ version: '1.1.0' }))
    expect(registry.unregister('app_demo', '1.0.0')).toBe(true)
    expect(registry.activeVersionOf('app_demo')).toBeNull()
    expect(registry.get('app_demo')).toBeNull()
    expect(registry.get('app_demo', '1.1.0')?.version).toBe('1.1.0')
    expect(registry.unregister('app_demo', '9.9.9')).toBe(false)
    expect(registry.unregister('app_demo')).toBe(true)
    expect(registry.list()).toEqual([])
    expect(registry.unregister('app_demo')).toBe(false)
  })
})
