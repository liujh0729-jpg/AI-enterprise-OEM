/**
 * 传输层断言：POST 的尝试上限、鉴权头选择与超时按操作取值。
 * 重试策略本身在 awbotdsh-aipdd 的 self-heal 里（POST 只在 429 上退避、网络错误不重提）；
 * 本层负责把上限钉在「含首次共两次」，并保证一次调用只发一次请求。
 */
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { createTransport } from '../src/media-api/transport.ts'
import type { ChannelSource } from '../src/media-api/types.ts'

const source: ChannelSource = {
  channel: 'points', label: '平台积分', baseUrl: 'https://platform.test/v1',
  key: `ek_${'a'.repeat(40)}`, keyRef: 'AWBOTDSH_API_PLAZA_KEY',
}

interface Captured {
  id: string
  label: string
  baseUrl: string
  key: string
  keyRefs: readonly string[]
}

function fakeMedia(capture: { source?: Captured; path?: string; init?: Record<string, unknown> }, status = 200, attempts = 1) {
  const response = {
    status,
    headers: new Headers({ 'x-task-id': 'task-1' }),
    text: async () => '{"request_id":"req-1"}',
    json: async () => ({ request_id: 'req-1' }),
  }
  const responseMock = vi.fn(async (config: Captured, path: string, init: Record<string, unknown>) => {
    capture.source = config
    capture.path = path
    capture.init = init
    return response as unknown as Response
  })
  return {
    attempts: attempts,
    media: { compute: { response: responseMock, attempts: () => attempts } },
    mock: responseMock,
  }
}

function contextWith(media: unknown): Context {
  return { get: (name: string) => (name === 'aipddMedia' ? media : undefined) } as unknown as Context
}

describe('media transport', () => {
  it('sends exactly one POST per billed call with the capped attempt budget', async () => {
    const capture: { source?: Captured; path?: string; init?: Record<string, unknown> } = {}
    const { media, mock } = fakeMedia(capture)
    const transport = createTransport(contextWith(media))
    const response = await transport.post(source, '/media/xhs/search', { keyword: '夏日' }, new AbortController().signal, 'search')
    expect(mock).toHaveBeenCalledTimes(1)
    expect(capture.source).toMatchObject({ baseUrl: 'https://platform.test/v1', key: source.key, keyRefs: ['AWBOTDSH_API_PLAZA_KEY'] })
    expect(capture.path).toBe('/media/xhs/search')
    expect(capture.init).toMatchObject({ method: 'POST', json: { keyword: '夏日' }, attempts: 2, timeoutMs: 30_000 })
    expect(response).toMatchObject({ status: 200, attempts: 1 })
    expect(response.header('x-task-id')).toBe('task-1')
    expect(await response.text()).toContain('req-1')
  })

  it('does not ask the shared kernel for an extra x-api-key header', async () => {
    const capture: { source?: Captured; path?: string; init?: Record<string, unknown> } = {}
    const { media } = fakeMedia(capture)
    await createTransport(contextWith(media)).post(source, '/media/dy/comments', { aweme_id: '1' }, new AbortController().signal, 'comments')
    // ComputeSourceConfig.id 只决定是否额外注入 x-api-key；媒体两条通道都用 Bearer 单头。
    expect(capture.source?.id).toBe('newapi')
    expect(capture.init).toMatchObject({ timeoutMs: 45_000 })
  })

  it('propagates the kernel error untouched so the caller sees one failed request', async () => {
    const failing = { compute: { response: vi.fn(async () => { throw new Error('awbotdsh-aipdd请求超时（30 秒）') }), attempts: () => 1 } }
    const transport = createTransport(contextWith(failing))
    await expect(transport.post(source, '/media/wx/search', { keyword: 'a' }, new AbortController().signal, 'search'))
      .rejects.toThrow('请求超时')
  })

  it('names the missing request kernel instead of inventing its own fetch', async () => {
    const transport = createTransport(contextWith(undefined))
    await expect(transport.post(source, '/media/xhs/search', { keyword: 'a' }, new AbortController().signal, 'search'))
      .rejects.toThrow('awbotdsh-aipdd')
  })
})
