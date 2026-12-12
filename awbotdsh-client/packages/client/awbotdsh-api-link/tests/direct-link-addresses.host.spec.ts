/**
 * 二维码里的主机地址：虚拟网卡（VMware/WSL 等）与链路本地地址不进二维码，
 * 真实地址按私网段排序；识别不出真实网卡时退回全部，保证二维码不为空。
 */
import { describe, expect, it, vi } from 'vitest'

type Row = { address: string; family: string; internal: boolean }
let rows: Record<string, Row[]> = {}

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, networkInterfaces: () => rows, hostname: () => 'test-host' }
})

const { lanAddresses } = await import('../src/platform/direct-link.ts')

describe('lanAddresses', () => {
  it('排除 VMware/WSL 虚拟网卡、回环与 169.254 地址', () => {
    rows = {
      'VMware Network Adapter VMnet8': [{ address: '192.168.48.1', family: 'IPv4', internal: false }],
      'vEthernet (WSL (Hyper-V firewall))': [{ address: '172.30.192.1', family: 'IPv4', internal: false }],
      'WLAN': [{ address: '192.168.9.103', family: 'IPv4', internal: false }],
      'Loopback Pseudo-Interface 1': [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
      '以太网 2': [{ address: '169.254.10.2', family: 'IPv4', internal: false }],
    }
    expect(lanAddresses()).toEqual(['192.168.9.103'])
  })

  it('真实地址按 192.168 → 10 → 172.16/12 排序并去重', () => {
    rows = {
      '以太网': [
        { address: '172.20.1.5', family: 'IPv4', internal: false },
        { address: '10.1.2.3', family: 'IPv4', internal: false },
        { address: '192.168.1.9', family: 'IPv4', internal: false },
        { address: '192.168.1.9', family: 'IPv4', internal: false },
      ],
    }
    expect(lanAddresses()).toEqual(['192.168.1.9', '10.1.2.3', '172.20.1.5'])
  })

  it('只有虚拟网卡时退回全部地址，二维码不会为空', () => {
    rows = {
      'VMware Network Adapter VMnet1': [{ address: '192.168.213.1', family: 'IPv4', internal: false }],
      'vEthernet (Default Switch)': [{ address: '172.29.48.1', family: 'IPv4', internal: false }],
    }
    expect(lanAddresses()).toEqual(['192.168.213.1', '172.29.48.1'])
  })
})