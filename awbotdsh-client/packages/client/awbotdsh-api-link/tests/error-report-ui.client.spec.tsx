// @vitest-environment jsdom
/**
 * 客户端错误汇报界面与捕获：
 * - installErrorCapture 监听 window error / unhandledrejection / console.error，跳过自报标记，去重，disposer 还原；
 * - 错误汇报设置弹层列出错误、展示自动上报状态（报错由客户端自动提交，不需要用户点提交）并可请求修复；
 * - 全局「是否要修复？」弹窗只对挂载后的新错误提示，选「是」发起修复请求，选「否」直接关闭。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { zh } from '../src/client/locales.ts'
import {
  autoReportIssue, autoReportStatus, installErrorCapture, issueStore, resetAutoReport, type CapturedIssue,
} from '../src/client/error-capture.ts'
import { ErrorFixPrompt, ErrorReportSettingsAction } from '../src/client/settings/error-report.tsx'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  issueStore.clear()
  resetAutoReport()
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

function jsonOf(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

/** 读取 fetch 调用里的 URL 字符串。 */
function urlOf(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

/** 读取 fetch 调用里的 JSON 请求体。 */
function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  return typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
}

function issue(id: string): CapturedIssue {
  return { id, module: '测试模块', content: `错误 ${id}`, detail: '{"meta":{}}', at: '2026-01-01T00:00:00.000Z' }
}

describe('installErrorCapture', () => {
  it('captures window error, rejection and console.error once, skips self marker, and restores on dispose', () => {
    const found: CapturedIssue[] = []
    const original = console.error
    const dispose = installErrorCapture({ onIssue: (item) => { found.push(item) }, windowMs: 60_000 })
    try {
      // 脚本错误
      window.dispatchEvent(new ErrorEvent('error', { message: '[模块A] 出错了', error: new Error('[模块A] 出错了') }))
      // 同一错误再次出现：去重窗口内不重复
      window.dispatchEvent(new ErrorEvent('error', { message: '[模块A] 出错了', error: new Error('[模块A] 出错了') }))
      // 自报标记：跳过
      window.dispatchEvent(new ErrorEvent('error', { message: 'awbotdsh-error-report: 自报', error: new Error('awbotdsh-error-report: 自报') }))
      // console.error 仍调用原实现
      const spy = vi.spyOn(console, 'error')
      console.error('console 出错信息')
      console.error('awbotdsh-error-report: console 自报')
      const callsAfterConsole = spy.mock.calls.length
      // 未处理的 Promise 拒绝
      const rejection = new Event('unhandledrejection') as PromiseRejectionEvent
      Object.defineProperty(rejection, 'reason', { value: new Error('异步失败') })
      window.dispatchEvent(rejection)

      expect(found).toHaveLength(3)
      expect(found[0]?.module).toBe('模块A')
      expect(found[0]?.content).toBe('Error: [模块A] 出错了')
      expect(found[1]?.content).toBe('ConsoleError: console 出错信息')
      expect(found[2]?.content).toBe('Error: 异步失败')
      expect(found[2]?.module).toBe('客户端')
      expect(callsAfterConsole).toBe(2)
    } finally {
      dispose()
    }
    expect(console.error).toBe(original)
    // 没有任何 error 监听时 vitest 会把派发的 ErrorEvent 当成未捕获异常；临时挂一个占位监听只验证已卸载的捕获器不再回调。
    const guard = (event: ErrorEvent): void => { event.preventDefault() }
    window.addEventListener('error', guard)
    try {
      window.dispatchEvent(new ErrorEvent('error', { message: 'after dispose', error: new Error('after dispose') }))
    } finally {
      window.removeEventListener('error', guard)
    }
    expect(found).toHaveLength(3)
  })

  it('returns a no-op disposer when window is undefined', () => {
    const originalWindow = globalThis.window
    vi.stubGlobal('window', undefined)
    try {
      const dispose = installErrorCapture({ onIssue: vi.fn() })
      expect(() => { dispose() }).not.toThrow()
    } finally {
      vi.stubGlobal('window', originalWindow)
    }
  })
})

describe('ErrorReportSettingsAction', () => {
  it('lists captured issues with automatic report status, pending count and fix result', async () => {
    issueStore.push(issue('a'))
    issueStore.push(issue('b'))
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = urlOf(input)
      if (url.endsWith('/error-report-status')) return jsonOf({ bound: true, pending: 2, queued: [] })
      if (url.endsWith('/error-report')) {
        const body = bodyOf(init)
        return jsonOf(body.clientRequestId === 'a'
          ? { delivered: true, queued: false, pending: 0 }
          : { delivered: false, queued: true, pending: 1 })
      }
      if (url.endsWith('/error-fix-request')) return jsonOf({ ok: true, message: '已开始修复' })
      return jsonOf({ error: 'not found' }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)
    // 报错由客户端自动上报（不需要用户点提交）：捕获时即调用 autoReportIssue。
    await autoReportIssue(issue('b'))
    await autoReportIssue(issue('a'))
    expect(autoReportStatus('b')).toBe('queued')
    expect(autoReportStatus('a')).toBe('reported')
    render(<ErrorReportSettingsAction {...({ t } as unknown as Parameters<typeof ErrorReportSettingsAction>[0])} />)
    fireEvent.click(screen.getByRole('button', { name: zh['errorReport.open'] }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getAllByText('测试模块')).toHaveLength(2)
    await waitFor(() => { expect(screen.getByText('待上报 2 条')).toBeTruthy() })
    // 最新在前：b 先渲染，并显示各自的自动上报状态。
    const rows = screen.getAllByRole('listitem')
    expect(rows[0]?.textContent).toContain('错误 b')
    expect(rows[0]?.textContent).toContain(zh['errorReport.autoQueued'])
    expect(rows[1]?.textContent).toContain(zh['errorReport.autoReported'])
    // 不再有手动「上报 / 全部上报」按钮：条目里只有「修复」。
    const rowButtons = rows.map(row => row.querySelectorAll('button').length)
    expect(rowButtons).toEqual([1, 1])
    expect(screen.queryByRole('button', { name: '上报' })).toBeNull()
    expect(screen.queryByRole('button', { name: '全部上报' })).toBeNull()
    // 自动上报的请求体包含模块、内容与幂等 id。
    const reportCalls = fetchMock.mock.calls.filter(call => urlOf(call[0]).endsWith('/error-report'))
    const bodyA = reportCalls.map(call => bodyOf(call[1])).find(body => body.clientRequestId === 'a')
    expect(bodyA).toEqual({
      module: '测试模块', content: '错误 a', clientRequestId: 'a', stack: '',
      detail: '{"meta":{}}', platform: expect.any(String) as string, clientVersion: '',
    })
    // 修复按钮仍可用。
    fireEvent.click(rows[0]!.querySelector('button')!)
    await waitFor(() => { expect(screen.getByText('已开始修复')).toBeTruthy() })
    // 关闭（右上角叉号与底部「关闭」同名，点底部按钮）
    const closeButtons = screen.getAllByRole('button', { name: zh['errorReport.close'] })
    fireEvent.click(closeButtons[closeButtons.length - 1]!)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows the empty state and the auto-failed status when the host rejects the report', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      if (urlOf(input).endsWith('/error-report-status')) return jsonOf({ bound: false, pending: 0, queued: [] })
      return jsonOf({ error: '平台拒绝' }, 400)
    }))
    issueStore.push(issue('only'))
    await autoReportIssue(issue('only'))
    expect(autoReportStatus('only')).toBe('failed')
    render(<ErrorReportSettingsAction {...({ t } as unknown as Parameters<typeof ErrorReportSettingsAction>[0])} />)
    fireEvent.click(screen.getByRole('button', { name: zh['errorReport.open'] }))
    expect(screen.getByText('错误 only')).toBeTruthy()
    expect(screen.getByText(zh['errorReport.autoFailed'])).toBeTruthy()
    act(() => { issueStore.clear() })
    expect(screen.getByText(zh['errorReport.empty'])).toBeTruthy()
  })
})

describe('ErrorFixPrompt', () => {
  it('renders nothing without a new issue and only prompts for issues after mount', async () => {
    issueStore.push(issue('old'))
    const fetchMock = vi.fn(async () => jsonOf({ ok: true, message: '修复已交给 Agent' }))
    vi.stubGlobal('fetch', fetchMock)
    render(<ErrorFixPrompt {...({ t } as unknown as Parameters<typeof ErrorFixPrompt>[0])} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { issueStore.push(issue('new')) })
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByText(zh['errorReport.fixQuestion'])).toBeTruthy()
    expect(screen.getByText('错误 new')).toBeTruthy()
    // 选「是」发起修复请求并展示结果，然后可关闭
    fireEvent.click(screen.getByRole('button', { name: zh['errorReport.yes'] }))
    await waitFor(() => { expect(screen.getByText('修复已交给 Agent')).toBeTruthy() })
    expect(fetchMock).toHaveBeenCalledWith('/api/platform/link/error-fix-request', expect.objectContaining({ method: 'POST' }))
    fireEvent.click(screen.getByRole('button', { name: zh['errorReport.no'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes without a request when choosing 否, and shows error style when fix fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonOf({ ok: false, message: '自动修复服务尚未就绪' })))
    render(<ErrorFixPrompt {...({ t } as unknown as Parameters<typeof ErrorFixPrompt>[0])} />)
    act(() => { issueStore.push(issue('n1')) })
    fireEvent.click(screen.getByRole('button', { name: zh['errorReport.no'] }))
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { issueStore.push(issue('n2')) })
    fireEvent.click(screen.getByRole('button', { name: zh['errorReport.yes'] }))
    await waitFor(() => { expect(screen.getByText('自动修复服务尚未就绪')).toBeTruthy() })
    expect(screen.getByText('自动修复服务尚未就绪').className).toMatch(/error/)
  })
})
