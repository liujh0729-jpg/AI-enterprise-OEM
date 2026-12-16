// @vitest-environment jsdom
/**
 * AI 邮箱面板：自动处理设置按对象读取并反映状态、测试连接显示两端明细。
 * 两个回归点都来自实际使用：设置返回对象却被当数组读、测试连接只回错误码。
 */
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MailboxPanel } from '../src/client/mail.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const t = ((key: keyof typeof zh): string => zh[key]) as never

const ACCOUNT = {
  id: 'a1', name: '工作邮箱', email: 'me@qq.test', protocol: 'IMAP', enabled: true, status: 'active',
  imapHost: 'imap.qq.com', imapPort: 993, smtpHost: 'smtp.qq.com', smtpPort: 465, encryption: 'SSL', lastErrorCode: null,
}

function stubFetch(testResult?: { incoming: boolean; incomingMessage: string; outgoing: boolean; outgoingMessage: string }) {
  const calls: Array<{ action: string; body: Record<string, unknown> }> = []
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>
    const action = typeof body.mailAction === 'string' ? body.mailAction : ''
    calls.push({ action, body })
    const ok = (value: unknown) => ({ ok: true, status: 200, json: async () => value }) as Response
    if (action === 'accounts') return ok([ACCOUNT])
    if (action === 'records') return ok({ list: [], total: 0, page: 1, pageSize: 10, hasMore: false })
    if (action === 'drafts' || action === 'bindings') return ok([])
    // 引擎返回单个设置对象，不是数组。
    if (action === 'automation') return ok({ id: 'a1', autoRead: true, unreadOnly: true, actions: ['DRAFT'], intervalMinutes: 15 })
    if (action === 'save-automation') return ok({ id: 'a1', autoRead: false, unreadOnly: true, actions: ['DRAFT'], intervalMinutes: 15 })
    if (action === 'test-account' && testResult) return ok(testResult)
    return ok({})
  }))
  return calls
}

describe('mail panel regressions', () => {
  // 自动处理与测试连接都在账号设置页：先进设置，再断言行为。
  const openSettings = async (): Promise<void> => {
    fireEvent.click(await screen.findByText(zh['mailAccountSettings']))
  }

  it('reads the automation object and reflects its state in the toggle', async () => {
    const calls = stubFetch()
    render(createElement(MailboxPanel, { t } as never))
    await openSettings()
    // autoRead=true 时必须显示「自动处理：开」；此前按数组读取导致永远显示关。
    expect(await screen.findByText(zh['mailAutoOn'])).toBeTruthy()
    fireEvent.click(screen.getByText(zh['mailAutoOn']))
    await waitFor(() => {
      expect(calls.some(call => call.action === 'save-automation' && call.body.autoRead === false)).toBe(true)
    })
  })

  it('shows both endpoint results after a connection test', async () => {
    stubFetch({ incoming: false, incomingMessage: 'Login fail. 请使用授权码', outgoing: true, outgoingMessage: '发信连接正常' })
    render(createElement(MailboxPanel, { t } as never))
    await openSettings()
    fireEvent.click(await screen.findByText(zh['testMail']))
    const line = await screen.findByText(text => text.includes('Login fail. 请使用授权码') && text.includes('发信连接正常'))
    expect(line).toBeTruthy()
  })
})
