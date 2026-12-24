// @vitest-environment jsdom
/**
 * 应用内二次确认：API Key 清除与环境页 IPv6 开通不再弹原生 confirm，
 * 取消不发请求，确认后沿用原有异步语义与失败/成功提示。
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { zh } from '../src/client/locales.ts'
import { KeyPanel } from '../src/client/settings/key-panel.tsx'
import { EnvPanel } from '../src/client/environment/env-panel.tsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function translate(dict: Record<string, string>): PropsLocale<'awbotdshApiLink'>['t'] {
  return (key, params) => {
    let template = dict[key] ?? key
    if (params !== undefined) {
      template = template.replace(/\{(\w+)\}/g, (match, name: string) =>
        name in params ? String(params[name]) : match)
    }
    return template
  }
}

const t = translate(zh)

function jsonOf(payload: unknown): Response {
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
}

describe('API Key 清除确认', () => {
  it('取消不发请求，确认后沿走原有清除与成功提示', async () => {
    let status = {
      configured: true, masked: 'sk-***', source: 'file', verifiedAt: '2026-01-01T00:00:00.000Z',
      platformSites: 'AIPDD', sharedWith: '模型 → AIPDD',
    }
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const action = String(input).split('/').pop() ?? ''
      calls.push(action)
      if (action === 'key-status') return jsonOf(status)
      if (action === 'key-clear') {
        status = { ...status, configured: false, masked: '' }
        return jsonOf(status)
      }
      return jsonOf({ error: 'unexpected action' })
    }))
    render(<KeyPanel t={t} />)
    expect(await screen.findByText('sk-***')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: zh['api.clear'] }))
    const dialog = screen.getByRole('dialog', { name: zh['api.clearConfirmTitle'] })
    expect(within(dialog).getByText(zh['api.clearConfirm'])).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: zh['confirm.cancel'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(calls).not.toContain('key-clear')

    fireEvent.click(screen.getByRole('button', { name: zh['api.clear'] }))
    const reopened = screen.getByRole('dialog', { name: zh['api.clearConfirmTitle'] })
    fireEvent.click(within(reopened).getByRole('button', { name: zh['api.clear'] }))
    await waitFor(() => { expect(calls).toContain('key-clear') })
    expect(await screen.findByText(zh['api.cleared'])).toBeTruthy()
  })
})

describe('IPv6 开通确认', () => {
  const REPORT = {
    checkedAt: '2026-01-01T00:00:00.000Z',
    overall: 'missing',
    items: [{
      id: 'ipv6-stack', group: 'network', status: 'missing', required: true,
      detail: { zh: '缺少 IPv6 协议栈', en: 'IPv6 stack missing' }, repair: 'ipv6-enable',
    }],
    summary: { ok: 0, warn: 0, missing: 1, unsupported: 0, info: 0 },
    capabilities: [],
  }
  const OLLAMA = { installed: false, version: '', path: '', running: false, baseUrl: '', models: [], connected: [] }

  it('取消不发请求，确认后调用开通接口并保留结果提示', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const path = String(input)
      if (path.endsWith('/env/state')) { calls.push('state'); return jsonOf(REPORT) }
      if (path.endsWith('/env/ollama')) { calls.push('ollama'); return jsonOf(OLLAMA) }
      if (path.endsWith('/env/ipv6-enable')) {
        calls.push('ipv6-enable')
        return jsonOf({ report: REPORT, result: { canceled: false, message: { zh: '', en: '' } } })
      }
      return jsonOf({ error: 'unexpected path' })
    }))
    render(<EnvPanel t={t} />)
    fireEvent.click(await screen.findByRole('tab', { name: zh['env.view.list'] }))
    const enable = await screen.findByRole('button', { name: zh['env.action.enableIpv6'] })
    fireEvent.click(enable)
    const dialog = screen.getByRole('dialog', { name: zh['env.confirm.ipv6Title'] })
    expect(within(dialog).getByText(zh['env.confirm.ipv6'])).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: zh['confirm.cancel'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(calls).not.toContain('ipv6-enable')

    fireEvent.click(screen.getByRole('button', { name: zh['env.action.enableIpv6'] }))
    const reopened = screen.getByRole('dialog', { name: zh['env.confirm.ipv6Title'] })
    fireEvent.click(within(reopened).getByRole('button', { name: zh['env.action.enableIpv6'] }))
    await waitFor(() => { expect(calls).toContain('ipv6-enable') })
    expect(await screen.findByText(zh['env.ipv6.done'])).toBeTruthy()
  })
})