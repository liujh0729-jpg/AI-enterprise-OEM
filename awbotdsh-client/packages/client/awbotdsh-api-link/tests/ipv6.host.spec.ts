import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectIpv6Interfaces, enableIpv6, gateOfIpv6, isGlobalIpv6, scanIpv6 } from '../src/environment/ipv6.ts'

const temporary: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

function reply(stdout = '', ok = true, stderr = '') {
  return { ok, stdout, stderr }
}

function interfaces(): never {
  return {
    以太网: [
      { address: '2408:8207:1234:5678::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '00:00:00:00:00:00', internal: false, cidr: '2408:8207:1234:5678::1/64', scopeid: 0 },
      { address: 'fe80::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '00:00:00:00:00:00', internal: false, cidr: 'fe80::1/64', scopeid: 2 },
      { address: 'fd00::1', netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '00:00:00:00:00:00', internal: false, cidr: 'fd00::1/64', scopeid: 0 },
      { address: '192.168.1.2', netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: '192.168.1.2/24' },
    ],
    环回: [
      { address: '::1', netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', family: 'IPv6', mac: '00:00:00:00:00:00', internal: true, cidr: '::1/128', scopeid: 0 },
    ],
  } as never
}

describe('IPv6 address classification', () => {
  it('keeps only global unicast addresses', () => {
    expect(isGlobalIpv6('2408:8207:1234:5678::1')).toBe(true)
    expect(isGlobalIpv6('2001:4860:4860::8888')).toBe(true)
    expect(isGlobalIpv6('fe80::1')).toBe(false)
    expect(isGlobalIpv6('fd00::1')).toBe(false)
    expect(isGlobalIpv6('::1')).toBe(false)
    expect(isGlobalIpv6('ff02::1')).toBe(false)
    expect(isGlobalIpv6('::ffff:192.168.1.2')).toBe(false)
    expect(isGlobalIpv6('192.168.1.2')).toBe(false)
  })

  it('collects IPv6 interfaces and flags global addresses', () => {
    const rows = collectIpv6Interfaces(interfaces())
    expect(rows.map(row => row.address)).toEqual(['2408:8207:1234:5678::1', 'fe80::1', 'fd00::1', '::1'])
    expect(rows.filter(row => row.global).map(row => row.address)).toEqual(['2408:8207:1234:5678::1'])
  })
})

describe('IPv6 scan', () => {
  it('reports a ready stack, route, DNS and egress', async () => {
    const run = async (command: string, args: string[]) => {
      if (command === 'reg') return reply('DisabledComponents    REG_DWORD    0x0')
      if (command === 'netsh' && args.includes('route')) {
        return reply('Publish  Type  Met  Prefix                    Idx  Gateway/Interface Name\nno       Manual  256  ::/0                      12   2408:8207:1234:5678::1\n')
      }
      if (command === 'netsh') return reply('  Idx  Met  MTU  State  Name\n  1  50  1500  connected  以太网\n')
      return reply('', false, 'missing')
    }
    const check = await scanIpv6({
      platform: 'win32',
      run,
      interfaces,
      resolve6: async () => ['2606:4700:4700::1111'],
      fetchText: async () => '2408:8207:1234:5678::1',
    })
    expect(check.stackEnabled).toBe(true)
    expect(check.defaultRoute).toBe(true)
    expect(check.globalAddresses).toEqual(['2408:8207:1234:5678::1'])
    expect(check.preferredAddress).toBe('2408:8207:1234:5678::1')
    expect(check.dns).toMatchObject({ ok: true })
    expect(check.outbound).toMatchObject({ ok: true, address: '2408:8207:1234:5678::1' })
    expect(check.overall).toBe('ok')
    expect(check.canAutoEnable).toBe(true)
  })

  it('warns and offers enable steps when the stack is disabled', async () => {
    const run = async (command: string) => {
      if (command === 'reg') return reply('DisabledComponents    REG_DWORD    0xff')
      if (command === 'netsh') return reply('')
      return reply('', false, 'missing')
    }
    const check = await scanIpv6({
      platform: 'win32',
      run,
      interfaces: () => ({}),
      resolve6: async () => { throw new Error('ENOTFOUND') },
      fetchText: async () => { throw new Error('ECONNREFUSED') },
    })
    expect(check.stackEnabled).toBe(false)
    expect(check.globalAddresses).toEqual([])
    expect(check.overall).toBe('warn')
    expect(check.steps.map(step => step.id)).toEqual(expect.arrayContaining(['windows-registry', 'windows-binding', 'router']))
  })
})

describe('IPv6 readiness gate', () => {
  it('passes a machine with a stack, global address and default route', async () => {
    const run = async (command: string, args: string[]) => {
      if (command === 'reg') return reply('DisabledComponents    REG_DWORD    0x0')
      if (command === 'netsh' && args.includes('route')) return reply('no  Manual  256  ::/0  12  2408:8207:1234:5678::1')
      if (command === 'netsh') return reply('  Idx  Met  MTU  State  Name\n  1  50  1500  connected  以太网\n')
      return reply('', false, 'missing')
    }
    const gate = gateOfIpv6(await scanIpv6({
      platform: 'win32',
      run,
      interfaces,
      resolve6: async () => [],
      fetchText: async () => { throw new Error('blocked') },
    }))
    expect(gate).toMatchObject({ ready: true, reason: 'ready' })
    expect(gate.preferredAddress).toBe('2408:8207:1234:5678::1')
  })

  it('blocks a disabled stack and carries remediation steps', async () => {
    const run = async (command: string) => command === 'reg'
      ? reply('DisabledComponents    REG_DWORD    0xff')
      : reply('')
    const gate = gateOfIpv6(await scanIpv6({
      platform: 'win32',
      run,
      interfaces: () => ({}),
      resolve6: async () => { throw new Error('ENOTFOUND') },
      fetchText: async () => { throw new Error('ECONNREFUSED') },
    }))
    expect(gate).toMatchObject({ ready: false, reason: 'stack-disabled' })
    expect(gate.steps.length).toBeGreaterThan(0)
    expect(gate.message.zh).toContain('未启用')
  })
})

describe('IPv6 enablement', () => {
  it('returns manual steps on non-Windows platforms', async () => {
    const outcome = await enableIpv6({ platform: 'darwin', run: async () => reply('') })
    expect(outcome).toMatchObject({ ok: false, elevated: false, applied: false, canceled: false })
    expect(outcome.steps.map(step => step.id)).toContain('macos-v6')
  })

  it('requests elevation when the host is not elevated', async () => {
    const home = await mkdtemp(join(tmpdir(), 'awbotdsh-link-ipv6-'))
    temporary.push(home)
    vi.stubEnv('DSH_HOME', home)
    const calls: string[] = []
    const run = async (command: string) => {
      calls.push(command)
      if (command === 'whoami') return reply('Mandatory Label\\Medium Mandatory Level')
      if (command === 'powershell.exe') return reply('')
      return reply('', false, 'missing')
    }
    const outcome = await enableIpv6({ platform: 'win32', run })
    expect(outcome).toMatchObject({ ok: true, elevated: true, applied: true, canceled: false })
    expect(calls).toContain('powershell.exe')
    expect(outcome.steps[0]?.requiresAdmin).toBe(true)
  })

  it('reports a canceled UAC prompt', async () => {
    const home = await mkdtemp(join(tmpdir(), 'awbotdsh-link-ipv6-'))
    temporary.push(home)
    vi.stubEnv('DSH_HOME', home)
    const run = async (command: string) => {
      if (command === 'whoami') return reply('Mandatory Label\\Medium Mandatory Level')
      if (command === 'powershell.exe') return reply('', false, '操作已被用户取消。 (1223)')
      return reply('', false, 'missing')
    }
    const outcome = await enableIpv6({ platform: 'win32', run })
    expect(outcome).toMatchObject({ ok: false, elevated: true, canceled: true, applied: false })
  })
})
