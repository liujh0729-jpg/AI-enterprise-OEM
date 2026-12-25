// @vitest-environment jsdom
/**
 * 「新媒体接口」面板的通道切换：写设置本地即时生效，慢的平台/余额探测不得锁住控件，
 * 后台刷新带回的旧通道也不得把用户刚选定的通道退回去。
 */
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MediaApiPanel } from '../src/client/media-api/media-api-panel.tsx'
import { zh } from '../src/client/locales.ts'

const t = ((key: keyof typeof zh): string => zh[key]) as TranslateNS<'awbotdshApiLink'>

type Channel = 'points' | 'awcoin'
type SettingKey = 'billing' | 'enabled' | 'showCost'
interface SettingsRequest {
  key?: SettingKey
  value?: Channel | boolean
}

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 })

const CHANNELS = [
  { channel: 'awcoin', label: 'AIPDD 直连', available: true, reason: '', baseUrl: 'https://api.aipdd.work/v1', keyConfigured: true, masked: 'sk-****1234', credentialRef: 'AIPDD_API_KEY', balance: 88, balanceSource: '/user/info' },
  { channel: 'points', label: '平台积分', available: false, reason: '还没有配对平台账号', baseUrl: '', keyConfigured: false, masked: '', credentialRef: 'AWBOTDSH_API_PLAZA_KEY', balance: null, balanceSource: 'unpaired' },
]

const radio = (name: string): HTMLInputElement => screen.getByRole<HTMLInputElement>('radio', { name })
const checkbox = (name: string): HTMLInputElement => screen.getByRole<HTMLInputElement>('checkbox', { name })
const refreshButton = (name: string): HTMLButtonElement => screen.getByRole<HTMLButtonElement>('button', { name })

function statusView(billing: Channel, catalogUrl = 'https://platform.test/api-plaza'): Record<string, unknown> {
  return { enabled: true, billing, resolved: billing, showCost: true, catalogUrl, channels: CHANNELS, calls: [], discovered: [] }
}

/**
 * 装一次面板：`settings` 立即回执写盘结果；第一次 `status` 立即返回，之后的 `status` 挂在 `release()`
 * 上并以「切换前」的通道作答，用来复现平台配对与上游余额探测卡住几十秒、返回时已过期的场景。
 */
function harness(initial: Channel): { release: () => void } {
  let release = (): void => {}
  const gated = new Promise<void>((resolve) => { release = resolve })
  let statusCalls = 0
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: { body?: string }) => {
    if (input.endsWith('/settings')) {
      const body = JSON.parse(init?.body ?? '{}') as SettingsRequest
      return json({ enabled: true, showCost: true, billing: initial, [body.key ?? 'billing']: body.value ?? initial })
    }
    statusCalls += 1
    if (statusCalls === 1) return json(statusView(initial))
    await gated
    return json(statusView(initial, 'https://late.test/api-plaza'))
  }))
  return { release }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('新媒体接口通道切换', () => {
  it('两条通道以「平台积分 / AIPDD 直连」呈现，不再出现 AWcoin 直连', async () => {
    harness('awcoin')
    render(<MediaApiPanel t={t} />)
    await waitFor(() => { expect(radio('AIPDD 直连').checked).toBe(true) })
    expect(radio('平台积分').checked).toBe(false)
    expect(screen.queryByText(/AWcoin 直连/)).toBeNull()
  })

  it('选另一条通道后立刻生效，状态刷新卡在网络上时控件依然可用', async () => {
    harness('awcoin')
    render(<MediaApiPanel t={t} />)
    await waitFor(() => { expect(radio('AIPDD 直连').checked).toBe(true) })

    fireEvent.click(radio('平台积分'))
    await waitFor(() => { expect(radio('平台积分').checked).toBe(true) })
    expect(radio('AIPDD 直连').disabled).toBe(false)
    expect(checkbox('启用接口能力').disabled).toBe(false)
    expect(checkbox('每次调用附成本说明').disabled).toBe(false)
    expect(refreshButton('重新读取平台配置').disabled).toBe(false)
  })

  it('写盘成功后，滞后的状态刷新带回旧通道也不会把选择退回去', async () => {
    const { release } = harness('points')
    render(<MediaApiPanel t={t} />)
    await waitFor(() => { expect(radio('平台积分').checked).toBe(true) })

    fireEvent.click(radio('AIPDD 直连'))
    await waitFor(() => { expect(radio('AIPDD 直连').checked).toBe(true) })

    release()
    await waitFor(() => {
      expect(screen.getByRole('link', { name: zh['panel.catalog'] }).getAttribute('href')).toBe('https://late.test/api-plaza')
    })
    expect(radio('AIPDD 直连').checked).toBe(true)
    expect(radio('平台积分').checked).toBe(false)
  })
})
