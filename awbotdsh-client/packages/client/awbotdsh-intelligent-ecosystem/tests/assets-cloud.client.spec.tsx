// @vitest-environment jsdom
/**
 * 数字资产 · 云端页签的操作反馈：测试连接与列表结果必须显示在页签内，
 * 不能只写进面板级提示（会被长列表卷出视口，看起来像点了没反应）。
 */
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssetsPanel } from '../src/client/assets.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const t = ((key: keyof typeof zh): string => zh[key]) as never

const STATUS = {
  localRoots: [], rootChecks: [], cloudSource: 'platform', oss: {}, platformReady: true, p2pEnabled: false, localRoot: '',
}

function stubFetch(testMessage: string, cloudError?: string): void {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response
    if (url.endsWith('/status')) return ok(STATUS)
    if (url.endsWith('/test')) return ok({ message: testMessage })
    if (url.endsWith('/cloud')) return cloudError ? ok({ error: cloudError }) : ok({ source: 'platform', items: [{ id: 1, name: '已上传.pdf', url: 'https://cdn.test/a.pdf' }], total: 1 })
    if (url.endsWith('/local')) return ok({ items: [] })
    if (url.endsWith('/p2p-search')) return ok({ hits: [] })
    return ok({})
  }))
}

async function openCloudTab(): Promise<void> {
  render(createElement(AssetsPanel, { t } as never))
  fireEvent.click(await screen.findByRole('button', { name: zh['assets.cloudTab'] }))
}

describe('digital assets cloud tab feedback', () => {
  it('shows the test-connection result inside the cloud tab', async () => {
    stubFetch('平台数字资产可用，共 3 个')
    await openCloudTab()
    fireEvent.click(await screen.findByRole('button', { name: zh['assets.test'] }))
    expect(await screen.findByText('平台数字资产可用，共 3 个')).toBeTruthy()
  })

  it('lists cloud assets and surfaces a list error instead of only an empty state', async () => {
    stubFetch('ok', '还没有绑定平台账号：请先完成设备绑定，或切换到 OSS 来源')
    await openCloudTab()
    await waitFor(() => {
      expect(screen.getByText('还没有绑定平台账号：请先完成设备绑定，或切换到 OSS 来源')).toBeTruthy()
    })
  })

  it('never renders, opens or copies a non-http(s) asset url', async () => {
    stubFetch('ok')
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...window.navigator, clipboard: { writeText } })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response
      if (url.endsWith('/status')) return ok(STATUS)
      if (url.endsWith('/cloud')) return ok({ source: 'platform', items: [{ id: 2, name: '恶意链接.bin', url: 'javascript:alert(1)' }], total: 1 })
      if (url.endsWith('/local')) return ok({ items: [] })
      return ok({})
    }))
    await openCloudTab()
    expect(await screen.findByText('恶意链接.bin')).toBeTruthy()
    expect(screen.queryByRole('button', { name: zh['assets.openOriginal'] })).toBeNull()
    expect(screen.queryByRole('button', { name: zh['assets.copyLink'] })).toBeNull()
    expect(open).not.toHaveBeenCalled()
    expect(writeText).not.toHaveBeenCalled()
  })
})
