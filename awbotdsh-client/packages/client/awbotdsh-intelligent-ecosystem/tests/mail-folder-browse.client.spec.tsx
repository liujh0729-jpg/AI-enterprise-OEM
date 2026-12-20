// @vitest-environment jsdom
/**
 * 文件夹浏览的回归：左栏文件夹显示中文名、点开后中栏显示邮件、
 * 读取失败时中栏给出原因与重试（而不是显示成「没有邮件」），
 * 操作结果与错误都通过弹出层反馈，不再用页内横幅。
 */
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MailboxPanel } from '../src/client/mail.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const t = ((key: keyof typeof zh): string => zh[key] ?? `??${key}`) as never

const ACCOUNT = {
  id: 'a1', name: '工作邮箱', email: 'me@qq.test', protocol: 'IMAP', enabled: true, status: 'active',
  imapHost: 'imap.qq.com', imapPort: 993, smtpHost: 'smtp.qq.com', smtpPort: 465, encryption: 'SSL', lastErrorCode: null,
}

function stubFetch(folderMessagesError: string | null): void {
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>
    const action = typeof body.mailAction === 'string' ? body.mailAction : ''
    const ok = (value: unknown) => ({ ok: true, status: 200, json: async () => value }) as Response
    if (action === 'accounts') return ok([ACCOUNT])
    if (action === 'records') return ok({ list: [], total: 0, page: 1, pageSize: 10, hasMore: false })
    if (action === 'folders') return ok([{ path: 'INBOX', name: 'INBOX' }, { path: 'Sent Messages', name: 'Sent Messages' }])
    if (action === 'folder-messages') {
      if (folderMessagesError !== null) return ok({ error: folderMessagesError })
      return ok([{
        key: 'mid:<x@y>', uid: '1', subject: '测试邮件', fromAddress: 'a@b.c', fromName: 'A',
        receivedAt: new Date().toISOString(), unread: false, hasAttachments: false,
      }])
    }
    return ok([])
  }))
}

/** 等左栏文件夹默认加载完成（不点任何按钮），返回左栏按钮（前两个是统一收件箱与账号，后面是文件夹）。 */
async function loadFolderRows(container: HTMLElement): Promise<HTMLElement[]> {
  await vi.waitFor(() => { expect(container.querySelectorAll('aside button[aria-pressed]').length).toBe(4) })
  return [...container.querySelectorAll<HTMLElement>('aside button[aria-pressed]')]
}

describe('文件夹浏览', () => {
  it('文件夹显示中文名，点开后中栏显示邮件', async () => {
    stubFetch(null)
    const { container } = render(createElement(MailboxPanel, { t } as never))
    const rows = await loadFolderRows(container)
    expect(rows[2]?.textContent).toContain(zh['mailFolderInbox'])
    expect(rows[3]?.textContent).toContain(zh['mailFolderSent'])
    fireEvent.click(rows[2])
    expect(await screen.findByText('测试邮件')).toBeTruthy()
  })

  it('文件夹读取失败时中栏给出原因与重试', async () => {
    const reason = '连不上邮件服务器：请检查服务器地址、端口与加密方式'
    stubFetch(reason)
    const { container } = render(createElement(MailboxPanel, { t } as never))
    const rows = await loadFolderRows(container)
    fireEvent.click(rows[2])
    const listPane = container.querySelector('[class*="listPane"]') as HTMLElement
    await vi.waitFor(() => { expect(listPane.textContent).toContain(reason) })
    expect(listPane.textContent).not.toContain(zh['mailFolderEmpty'])
    expect(listPane.textContent).toContain(zh['mailFolderRetry'])
  })

  it('操作结果通过弹出层反馈，而不是页内横幅', async () => {
    stubFetch(null)
    const { container } = render(createElement(MailboxPanel, { t } as never))
    const rows = await loadFolderRows(container)
    fireEvent.click(rows[2])
    await screen.findByText('测试邮件')
    // 删除一封邮件：成功后提示「操作完成」，结果走弹出层。
    fireEvent.click(screen.getByRole('button', { name: zh['mailDeleteMessage'] }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain(zh['mailSuccess'])
    fireEvent.click(screen.getAllByRole('button', { name: zh['mailDialogClose'] })[0])
    await vi.waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
  })
})
