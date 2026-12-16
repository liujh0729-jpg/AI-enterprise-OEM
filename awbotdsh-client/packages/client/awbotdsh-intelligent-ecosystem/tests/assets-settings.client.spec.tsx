// @vitest-environment jsdom
/**
 * 应用基础设置里的数字资产卡：默认勾选数字资产管理，平台未就绪时只提示不保存；
 * 对象存储连接收在默认收起的高级区，取消勾选后才出现厂商来源切换。
 */
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssetsSettingsCard } from '../src/client/assets.tsx'
import { zh } from '../src/client/locales.ts'

const t = ((key: keyof typeof zh): string => zh[key]) as never

const PROVIDERS = {
  aliyun: { endpoint: 'https://{region}.aliyuncs.com', regionHint: 'cn-hangzhou' },
  tencent: { endpoint: 'https://{region}.cos.amazonaws.com', regionHint: 'ap-guangzhou' },
  volcengine: { endpoint: 'https://{region}.tos-cn-beijing.volces.com', regionHint: 'cn-beijing' },
}

function stubStatus(overrides: Record<string, unknown> = {}): Array<{ url: string; body: Record<string, unknown> }> {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> })
    const body = url.endsWith('/status')
      ? { localRoot: '', rootCheck: null, cloudSource: 'platform', oss: {}, platformReady: true, providers: PROVIDERS, p2p: { enabled: false, online: false, peers: 0 }, ...overrides }
      : {}
    return { ok: true, status: 200, json: async () => body } as Response
  }))
  return calls
}

const managedBox = (): HTMLInputElement => screen.getByRole('checkbox', { name: zh['assets.useDigitalAssets'] }) as HTMLInputElement

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('digital asset settings card', () => {
  it('checks digital asset management by default', async () => {
    stubStatus()
    render(createElement(AssetsSettingsCard, { t } as never))
    await screen.findByText(zh['assets.cloudSourceConfig'])
    expect(managedBox().checked).toBe(true)
    expect((screen.getByRole('checkbox', { name: zh['assets.ipv6Direct'] }) as HTMLInputElement).checked).toBe(true)
  })

  it('keeps the object storage connection collapsed by default', async () => {
    stubStatus()
    render(createElement(AssetsSettingsCard, { t } as never))
    const toggle = await screen.findByRole('button', { name: zh['assets.advancedOss'] })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByLabelText(zh['assets.region'])).toBeNull()
    fireEvent.click(toggle)
    expect(await screen.findByLabelText(zh['assets.region'])).toBeTruthy()
  })

  it('explains why platform assets are not ready and offers binding', async () => {
    stubStatus({ platformReady: false })
    render(createElement(AssetsSettingsCard, { t, openBinding: () => {} } as never))
    expect(await screen.findByText(zh['assets.platformNotReady'])).toBeTruthy()
    expect(screen.getByText(zh['assets.sourceNotReadyHint'])).toBeTruthy()
    expect(screen.getByRole('button', { name: zh['assets.bindCloud'] })).toBeTruthy()
  })

  it('does not save the platform source when the platform is not bound', async () => {
    const calls = stubStatus({ platformReady: false, cloudSource: 'aliyun' })
    render(createElement(AssetsSettingsCard, { t } as never))
    await waitFor(() => { expect(managedBox().checked).toBe(false) })
    fireEvent.click(managedBox())
    expect(await screen.findByText(zh['assets.platformNotReady'])).toBeTruthy()
    expect(calls.some(call => call.url.endsWith('/source'))).toBe(false)
  })

  it('saves the platform source when management is checked and the platform is ready', async () => {
    const calls = stubStatus({ platformReady: true, cloudSource: 'aliyun' })
    render(createElement(AssetsSettingsCard, { t } as never))
    await waitFor(() => { expect(managedBox().checked).toBe(false) })
    fireEvent.click(managedBox())
    await waitFor(() => {
      expect(calls.some(call => call.url.endsWith('/source') && call.body.source === 'platform')).toBe(true)
    })
  })

  it('switches to an OSS source after unchecking management', async () => {
    const calls = stubStatus({ cloudSource: 'platform' })
    render(createElement(AssetsSettingsCard, { t } as never))
    await screen.findByText(zh['assets.cloudSourceConfig'])
    fireEvent.click(managedBox())
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(zh['assets.provider.aliyun']) }))
    await waitFor(() => {
      expect(calls.some(call => call.url.endsWith('/source') && call.body.source === 'aliyun')).toBe(true)
    })
  })

  it('renders each OSS provider selector once in the advanced area', async () => {
    stubStatus({ cloudSource: 'aliyun', platformReady: true })
    render(createElement(AssetsSettingsCard, { t } as never))
    await screen.findByText(zh['assets.cloudSourceConfig'])
    fireEvent.click(await screen.findByRole('button', { name: zh['assets.advancedOss'] }))
    for (const key of ['aliyun', 'tencent', 'volcengine'] as const) {
      expect(screen.getAllByRole('button', { name: new RegExp(zh[`assets.provider.${key}`]) })).toHaveLength(2)
    }
  })
})
