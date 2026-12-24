/** ComfyUI 状态：服务在时报告版本与队列，服务不在时如实说不可用而不是抛错。 */
import { describe, expect, it } from 'vitest'
import { HarnessService } from '../src/app/harness-service.ts'

/** 假 ComfyUI：按路径返回固定 JSON。 */
function fakeComfy (reachable: boolean) {
  return async (url: string): Promise<Response> => {
    if (!reachable) throw new TypeError('fetch failed')
    const path = new URL(url).pathname
    if (path === '/system_stats') return new Response(JSON.stringify({ system: { comfyui_version: '0.3.10', python_version: '3.12.4' } }))
    if (path === '/queue') return new Response(JSON.stringify({ queue_running: [[1]], queue_pending: [[2], [3]] }))
    if (path === '/history') return new Response(JSON.stringify({ p1: { outputs: { '9': { images: [{}, {}] } } } }))
    return new Response('{}')
  }
}

describe('HarnessService.comfyuiStatus', () => {
  it('reports version, queue and recent outputs when the server answers', async () => {
    const service = new HarnessService({ comfyuiOrigin: 'http://127.0.0.1:8188/', comfyuiTransport: fakeComfy(true) })
    const status = await service.comfyuiStatus()
    expect(status.available).toBe(true)
    // 结尾的斜杠被去掉，origin 保持规范形式。
    expect(status.origin).toBe('http://127.0.0.1:8188')
    expect(status.detail).toContain('0.3.10')
    expect(status.running).toBe(1)
    expect(status.pending).toBe(2)
    expect(status.recent).toEqual([{ promptId: 'p1', files: 2 }])
  })

  it('answers available=false with the origin when nothing listens', async () => {
    const service = new HarnessService({ comfyuiTransport: fakeComfy(false) })
    await expect(service.comfyuiStatus()).resolves.toEqual({ available: false, origin: 'http://127.0.0.1:8188' })
  })

  it('treats a non-2xx reply as unavailable', async () => {
    const service = new HarnessService({ comfyuiTransport: async () => new Response('nope', { status: 404 }) })
    expect((await service.comfyuiStatus()).available).toBe(false)
  })
})
