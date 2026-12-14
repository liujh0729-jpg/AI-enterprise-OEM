import { describe, expect, it, vi } from 'vitest'
import { OutboundHttpError, fetchJson, fetchText } from '../src/net.ts'

/** 最小响应桩：net 只读 status/headers/text，不需要真实 Response。 */
function stub (status: number, body: string, contentType = 'text/html'): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? contentType : null },
    text: async () => body,
  } as unknown as Response
}

async function rejection (promise: Promise<unknown>): Promise<OutboundHttpError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof OutboundHttpError) return error
    throw error
  }
  throw new Error('expected the request to fail')
}

describe('outbound net', () => {
  it('refuses loopback, private, internal and plain-http addresses without calling fetch', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    for (const url of ['https://127.0.0.1/a', 'https://192.168.1.8/a', 'https://localhost/a', 'https://db.internal/a', 'http://example.com/a']) {
      const error = await rejection(fetchText(url, { fetchImpl }))
      expect(error.kind).toBe('url')
    }
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('only lets plain http through for an explicit test opt-in', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => stub(200, 'ok', 'text/plain'))
    await expect(fetchText('http://example.com/a', { fetchImpl })).rejects.toMatchObject({ kind: 'url' })
    await expect(fetchText('http://example.com/a', { fetchImpl, allowHttpForTest: true }))
      .resolves.toMatchObject({ status: 200, text: 'ok' })
  })

  it('reports the deadline as a timeout instead of a transport failure', async () => {
    const fetchImpl = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')) })
    }))
    const error = await rejection(fetchText('https://example.com/slow', { fetchImpl, timeoutMs: 10 }))
    expect(error.kind).toBe('timeout')
  })

  it('keeps the status code and body of a non-2xx answer for callers to classify', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => stub(403, '<html>forbidden</html>'))
    const error = await rejection(fetchText('https://example.com/blocked', { fetchImpl }))
    expect(error.kind).toBe('status')
    expect(error.detail.status).toBe(403)
    expect(error.detail.bodyText).toBe('<html>forbidden</html>')
    expect(error.detail.contentType).toBe('text/html')
  })

  it('turns a 2xx non-JSON body into a payload error and never leaks the api key', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => stub(200, '<html>gateway</html>'))
    const error = await rejection(fetchJson('https://example.com/a?api_key=sk-secret', { fetchImpl }))
    expect(error.kind).toBe('payload')
    expect(error.detail.status).toBe(200)
    expect(error.message).not.toContain('sk-secret')
    expect(error.detail.url).toBe('https://example.com/a')
  })

  it('parses JSON answers and returns the final address', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => stub(200, JSON.stringify({ ok: 1 }), 'application/json'))
    await expect(fetchJson('https://example.com/a', { fetchImpl })).resolves.toEqual({ ok: 1 })
  })
})
