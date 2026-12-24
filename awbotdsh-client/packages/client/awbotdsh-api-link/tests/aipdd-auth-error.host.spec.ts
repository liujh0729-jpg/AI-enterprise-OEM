/**
 * AIPDD 与算力源授权失败的提示面：401/403 不再只转述网关原文，而是给出可执行的下一步；
 * 已带指引的失败在自动选模型时原样透传，不再补一句把人带偏的「请显式传 model」。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chooseModel, listModels } from '../src/multimodal/gateway.ts'
import { listComputeModels } from '../src/multimodal/compute/client.ts'
import { responseError } from '../src/multimodal/toolkit.ts'
import type { ComputeSourceConfig } from '../src/multimodal/compute/sources.ts'

const ctx = {
  credentials: { resolve: async () => ({ value: 'sk-aipdd-key' }) },
} as never

const unauthorized = { error: { message: 'Authentication required' } }

function stubStatus(status: number, body: unknown): void {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('AIPDD 授权失败提示', () => {
  it('模型目录 401 说明原因并给出设置入口', async () => {
    stubStatus(401, unauthorized)
    await expect(listModels(ctx, AbortSignal.timeout(5000)))
      .rejects.toThrow(/未通过授权（HTTP 401）[\s\S]*Key 已失效[\s\S]*API 聚合设置[\s\S]*上游说明：Authentication required/u)
  })

  it('403 说的是权限或额度，而不是 Key 失效', async () => {
    stubStatus(403, { error: { message: 'no access to this capability' } })
    const message = await listModels(ctx, AbortSignal.timeout(5000)).catch((error: unknown) => String(error))
    expect(message).toContain('没有这项能力的权限')
    expect(message).not.toContain('Key 已失效')
  })

  it('其它状态码保持原有失败格式', async () => {
    stubStatus(400, { error: { message: 'bad request shape' } })
    await expect(listModels(ctx, AbortSignal.timeout(5000)))
      .rejects.toThrow('AIPDD /models 失败（HTTP 400）：bad request shape')
  })

  it('网关超时（HTTP 524）说明上游可能已生成，提示先确认再重试', async () => {
    stubStatus(524, {})
    await expect(listModels(ctx, AbortSignal.timeout(5000)))
      .rejects.toThrow(/网关超时（HTTP 524）[\s\S]*AIPDD 平台[\s\S]*以免重复计费/)
  })

  it('自动选模型遇到授权失败时原样透传，不再建议显式传 model', async () => {
    stubStatus(401, unauthorized)
    const message = await chooseModel(ctx, 'image', '', AbortSignal.timeout(5000)).catch((error: unknown) => String(error))
    expect(message).toContain('未通过授权')
    expect(message).not.toContain('请显式传 model')
  })

  it('工具应答的授权失败同样给出入口，其它状态码不变', async () => {
    const auth = await responseError(new Response(JSON.stringify(unauthorized), { status: 401 }), '/images/generations')
    expect(String(auth)).toContain('请到「应用设置 → API 与平台连接」或「基础设置 → API 聚合设置」')
    const other = await responseError(new Response('boom', { status: 500 }), '/videos')
    expect(String(other)).toBe('Error: AIPDD /videos 失败（HTTP 500）：boom')
  })
})

describe('算力源授权失败提示', () => {
  const source: ComputeSourceConfig = {
    id: 'plaza', label: '本系统算力广场', baseUrl: 'https://plaza.test/v1', key: 'pk-test', keyRefs: [],
  }

  it('算力源 401 指向该算力源的 Key 与地址', async () => {
    stubStatus(401, unauthorized)
    const message = await listComputeModels(source, AbortSignal.timeout(5000)).catch((error: unknown) => String(error))
    expect(message).toContain('本系统算力广场 /models 未通过授权（HTTP 401）')
    expect(message).toContain('检查 本系统算力广场 的 Key 与接口地址')
  })
})
