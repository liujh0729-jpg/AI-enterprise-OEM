import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { WorldSession, type WorldRuntime } from '../../src/world/session.ts'

const GLOBAL_A = '240e:3b7:1:2::10'
const GLOBAL_B = '240e:3b7:1:2::20'

function fakeRuntime(report: unknown, configured?: string): { runtime: WorldRuntime; settings: Map<string, string>; calls: string[] } {
  const settings = new Map<string, string>()
  if (configured) settings.set('ipv6', configured)
  const calls: string[] = []
  const runtime = {
    async network() {
      calls.push('network')
      return report
    },
    async open() {
      calls.push(`open:${settings.get('ipv6') ?? ''}`)
      return { open: true }
    },
    store: {
      setting: (key: string) => settings.get(key) ?? null,
      setSetting: (key: string, value: string) => { settings.set(key, value) },
    },
  } as unknown as WorldRuntime
  return { runtime, settings, calls }
}

function sessionOf(runtime: WorldRuntime): WorldSession {
  return new WorldSession({} as Context, { runtime, dataDir: 'test-world' })
}

describe('世界开放前诊断 IPv6 地址', () => {
  it('开放前探测到全球单播地址并写入设置，再调用上游 open', async () => {
    const { runtime, settings, calls } = fakeRuntime({ globalAddresses: [GLOBAL_A], preferredAddress: GLOBAL_A })
    await sessionOf(runtime).open()
    expect(settings.get('ipv6')).toBe(GLOBAL_A)
    expect(calls).toEqual(['network', `open:${GLOBAL_A}`])
  })

  it('已配置且仍有效的地址不被 preferred 覆盖', async () => {
    const { runtime, settings } = fakeRuntime({ globalAddresses: [GLOBAL_A, GLOBAL_B], preferredAddress: GLOBAL_B }, GLOBAL_A)
    await sessionOf(runtime).open()
    expect(settings.get('ipv6')).toBe(GLOBAL_A)
  })

  it('诊断接口也会落盘首选地址', async () => {
    const { runtime, settings } = fakeRuntime({ globalAddresses: [GLOBAL_A], preferredAddress: GLOBAL_A })
    const report = await sessionOf(runtime).ipv6()
    expect(report).toMatchObject({ preferredAddress: GLOBAL_A })
    expect(settings.get('ipv6')).toBe(GLOBAL_A)
  })

  it('没有全球单播地址时不写入无效值', async () => {
    const { runtime, settings } = fakeRuntime({ globalAddresses: [], preferredAddress: null })
    await sessionOf(runtime).ipv6()
    expect(settings.get('ipv6')).toBeUndefined()
  })
})
