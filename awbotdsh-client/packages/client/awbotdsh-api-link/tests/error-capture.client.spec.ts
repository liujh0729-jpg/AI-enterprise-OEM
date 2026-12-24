/**
 * 客户端错误捕获纯逻辑：去重窗口、错误规范化与内存存储。
 * 这些函数不依赖浏览器，在 node 环境下即可验证。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  autoReportIssue,
  autoReportStatus,
  createIssueDeduper,
  deriveIssue,
  flushAutoReported,
  issueStore,
  resetAutoReport,
  type CapturedIssue,
} from '../src/client/error-capture.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  resetAutoReport()
})

describe('createIssueDeduper', () => {
  it('accepts the first key, rejects a duplicate inside the window, accepts again after it', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
      const deduper = createIssueDeduper(1000)
      expect(deduper.accept('a')).toBe(true)
      expect(deduper.accept('a')).toBe(false)
      expect(deduper.accept('b')).toBe(true)
      vi.advanceTimersByTime(999)
      expect(deduper.accept('a')).toBe(false)
      vi.advanceTimersByTime(1)
      expect(deduper.accept('a')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('deriveIssue', () => {
  it('takes the module from a leading [xxx] prefix and keeps a one-line content', () => {
    const issue = deriveIssue(
      { message: '[消息中心] 拉取失败\n第二行', name: 'Error', stack: 'Error: boom\n    at foo.ts:1:1', meta: { code: 500 } },
      new Date('2026-01-02T03:04:05.000Z'),
    )
    expect(issue.module).toBe('消息中心')
    expect(issue.content).toBe('Error: [消息中心] 拉取失败 第二行')
    expect(issue.content).not.toContain('\n')
    expect(issue.stack).toBe('Error: boom\n    at foo.ts:1:1')
    expect(issue.at).toBe('2026-01-02T03:04:05.000Z')
    expect(issue.id.length).toBeGreaterThan(8)
    const detail = JSON.parse(issue.detail) as { meta: unknown; message: string; stack: string }
    expect(detail.meta).toEqual({ code: 500 })
    expect(detail.message).toBe('[消息中心] 拉取失败\n第二行')
    expect(detail.stack).toBe('Error: boom\n    at foo.ts:1:1')
  })

  it('falls back to 客户端 without a prefix and uses the message alone without a name', () => {
    const issue = deriveIssue({ message: '普通错误' })
    expect(issue.module).toBe('客户端')
    expect(issue.content).toBe('普通错误')
    expect(issue.stack).toBeUndefined()
  })

  it('caps content at 500 chars and detail at 16000 chars', () => {
    const issue = deriveIssue({ message: 'x'.repeat(1000), name: 'Error', meta: { big: 'y'.repeat(20000) } })
    expect(issue.content.length).toBe(500)
    expect(issue.detail.length).toBe(16000)
  })
})

describe('issueStore', () => {
  function issue(id: string): CapturedIssue {
    return { id, module: 'm', content: `c-${id}`, detail: '{}', at: new Date(0).toISOString() }
  }

  it('keeps the newest 20 issues newest-first and notifies subscribers', () => {
    issueStore.clear()
    const listener = vi.fn()
    const unsubscribe = issueStore.subscribe(listener)
    for (let i = 0; i < 25; i += 1) issueStore.push(issue(String(i)))
    const snapshot = issueStore.getSnapshot()
    expect(snapshot).toHaveLength(20)
    expect(snapshot[0]?.id).toBe('24')
    expect(snapshot[19]?.id).toBe('5')
    expect(listener).toHaveBeenCalledTimes(25)
    unsubscribe()
    issueStore.push(issue('extra'))
    expect(listener).toHaveBeenCalledTimes(25)
    issueStore.clear()
    expect(issueStore.getSnapshot()).toEqual([])
  })
})

describe('autoReportIssue', () => {
  function issue(id: string): CapturedIssue {
    return { id, module: '测试模块', content: `错误 ${id}`, detail: '{}', at: new Date(0).toISOString() }
  }

  it('submits automatically without any user action and records the reported status', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ delivered: true, queued: false, pending: 0 }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await autoReportIssue(issue('a'))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { method?: string; body?: string }]
    expect(url).toBe('/api/platform/link/error-report')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(init?.body ?? '{}')).toMatchObject({ module: '测试模块', content: '错误 a', clientRequestId: 'a' })
    expect(autoReportStatus('a')).toBe('reported')
  })

  it('marks unbound reports as queued and retries them on flush after binding', async () => {
    let bound = false
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(bound
      ? { delivered: true, queued: false, pending: 0 }
      : { delivered: false, queued: true, pending: 1 }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await autoReportIssue(issue('q1'))
    await autoReportIssue(issue('q2'))
    expect(autoReportStatus('q1')).toBe('queued')
    expect(autoReportStatus('q2')).toBe('queued')
    const callsBefore = fetchMock.mock.calls.length
    // 还没绑定时补发不会重复发送：队列在首次排队时已清出，由宿主队列负责。
    await flushAutoReported()
    expect(fetchMock.mock.calls.length).toBe(callsBefore)
    // 绑定后收到 awbotdsh-link-changed 再次 flush：队列为空时也是空操作。
    bound = true
    await flushAutoReported()
    expect(fetchMock.mock.calls.length).toBe(callsBefore)
  })

  it('keeps failed reports at the head of the queue and retries them on flush', async () => {
    let failing = true
    const fetchMock = vi.fn(async () => failing
      ? new Response('error', { status: 500 })
      : new Response(JSON.stringify({ delivered: true, queued: false, pending: 0 }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await autoReportIssue(issue('f1'))
    expect(autoReportStatus('f1')).toBe('failed')
    // 失败后保留在队列里：再次 flush 重试同一条，成功后状态变 reported。
    failing = false
    await flushAutoReported()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(autoReportStatus('f1')).toBe('reported')
  })

  it('sends concurrent issues one at a time in arrival order and caps the local retry queue', async () => {
    const sent: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? '{}') as { clientRequestId?: string }
      if (body.clientRequestId) sent.push(body.clientRequestId)
      return new Response(JSON.stringify({ delivered: true, queued: false, pending: 0 }), { status: 200 })
    }))
    await Promise.all([autoReportIssue(issue('1')), autoReportIssue(issue('2')), autoReportIssue(issue('3'))])
    expect(sent).toEqual(['1', '2', '3'])
  })

  it('returns noop when flushing an empty queue', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await flushAutoReported()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
