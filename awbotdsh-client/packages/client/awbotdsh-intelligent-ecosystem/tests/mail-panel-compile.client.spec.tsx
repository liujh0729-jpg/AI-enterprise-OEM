// @vitest-environment jsdom
/**
 * AI 邮箱面板的可编译渲染回归：AI 助手区块的六个入口都能渲染出来，
 * 选中「统一收件箱」时不渲染该区块、也不发出 AI 请求，已选账号时才带 id 请求。
 * 交互细节留给真实的 Host 组合测试，这里只钉住可测的渲染与请求形状。
 */
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MailboxPanel } from '../src/client/mail.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const t = ((key: keyof typeof zh): string => zh[key]) as never

const ACCOUNT = {
  id: 'a1', name: '工作邮箱', email: 'me@qq.test', protocol: 'IMAP', enabled: true, status: 'active',
  imapHost: 'imap.qq.com', imapPort: 993, smtpHost: 'smtp.qq.com', smtpPort: 465, encryption: 'SSL', lastErrorCode: null,
}

/** 记录面板发出的每个 mailAction；AI 动作一律不返回结果，避免测试依赖结果渲染。 */
function stubFetch() {
  const calls: Array<{ action: string; body: Record<string, unknown> }> = []
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>
    const action = typeof body.mailAction === 'string' ? body.mailAction : ''
    calls.push({ action, body })
    const ok = (value: unknown) => ({ ok: true, status: 200, json: async () => value }) as Response
    if (action === 'accounts') return ok([ACCOUNT])
    if (action === 'records') return ok({ list: [], total: 0, page: 1, pageSize: 10, hasMore: false })
    return ok([])
  }))
  return calls
}

/** 进入设置页：AI 助手区块在那里，且需要已选账号。 */
async function openSettings(): Promise<void> {
  fireEvent.click(await screen.findByText(zh['mailAccountSettings']))
  await screen.findByText(zh['mailAiAssist'])
}

describe('AI 邮箱面板渲染', () => {
  it('设置页渲染出 AI 助手区块与六个入口', async () => {
    stubFetch()
    render(createElement(MailboxPanel, { t } as never))
    await openSettings()
    for (const key of ['mailAiRule', 'mailAiSplit', 'mailAiClean', 'mailAiDigest', 'mailAiStyle', 'mailAiBriefing'] as const) {
      expect(screen.getByText(zh[key])).toBeTruthy()
    }
    // 两个带输入框的入口在输入为空时不可点，其余四个始终可点。
    expect(screen.getByText(zh['mailAiRule']).closest('button')?.disabled).toBe(true)
    expect(screen.getByText(zh['mailAiBriefing']).closest('button')?.disabled).toBe(true)
    expect(screen.getByText(zh['mailAiSplit']).closest('button')?.disabled).toBe(false)
    expect(screen.getByText(zh['mailAiStyle']).closest('button')?.disabled).toBe(false)
  })

  it('选中统一收件箱时不渲染 AI 助手区块，也不发出任何 AI 请求', async () => {
    const calls = stubFetch()
    render(createElement(MailboxPanel, { t } as never))
    // 默认选中第一个账号；先切到统一收件箱，再进设置页。
    fireEvent.click(await screen.findByText(zh['mailUnifiedInbox']))
    fireEvent.click(screen.getByText(zh['mailAccountSettings']))
    expect(await screen.findByText(zh['mailNoAccounts'])).toBeTruthy()
    expect(screen.queryByText(zh['mailAiAssist'])).toBeNull()
    expect(calls.some(call => call.action.startsWith('ai-'))).toBe(false)
  })

  it('已选账号时 AI 动作带上该账号 id 发送请求', async () => {
    const calls = stubFetch()
    render(createElement(MailboxPanel, { t } as never))
    await openSettings()
    fireEvent.click(screen.getByText(zh['mailAiClean']))
    await vi.waitFor(() => {
      expect(calls.some(call => call.action === 'ai-clean' && call.body.id === 'a1')).toBe(true)
    })
  })
})
