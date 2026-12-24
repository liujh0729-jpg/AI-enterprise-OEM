/**
 * AIPDD 与算力源授权失败的提示面：401/403 不再只转述网关原文，而是给出可执行的下一步；
 * 已带指引的失败在自动选模型时原样透传，不再补一句把人带偏的「请显式传 model」。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chooseModel, listModels } from '../src/multimodal/gateway.ts'
import { listComputeModels, pollComputeTask, statusOf } from '../src/multimodal/compute/client.ts'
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

describe('算力源任务轮询', () => {
  const source: ComputeSourceConfig = {
    id: 'newapi', label: 'NewAPI 算力网关', baseUrl: 'https://newapi.test/v1', key: 'sk-test', keyRefs: [],
  }

  function stubFetch(body: unknown): string[] {
    const paths: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      paths.push(new URL(input).pathname)
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    return paths
  }

  it('按 taskBasePath 轮询图片与视频任务，并识别大写成功状态', async () => {
    const imagePaths = stubFetch({ id: 'img_1', status: 'SUCCEEDED', data: [{ url: 'https://cdn.example/img.png' }] })
    const image = await pollComputeTask(source, 'img_1', AbortSignal.timeout(5000), 1000, 500, '/images/generations')
    expect(imagePaths).toEqual(['/v1/images/generations/img_1'])
    expect(image).toMatchObject({ status: 'succeeded', url: 'https://cdn.example/img.png' })
    expect(statusOf(image.response)).toBe('succeeded')

    const editPaths = stubFetch({ id: 'img_2', status: 'COMPLETED' })
    const edited = await pollComputeTask(source, 'img_2', AbortSignal.timeout(5000), 1000, 500, '/images/edits')
    expect(editPaths).toEqual(['/v1/images/edits/img_2'])
    expect(edited.status).toBe('completed')

    const videoPaths = stubFetch({ id: 'vid_1', status: 'completed', url: 'https://cdn.example/video.mp4' })
    const video = await pollComputeTask(source, 'vid_1', AbortSignal.timeout(5000), 1000)
    expect(videoPaths).toEqual(['/v1/videos/vid_1'])
    expect(video).toMatchObject({ status: 'completed', url: 'https://cdn.example/video.mp4' })
  })

  it('失败任务同时带出 error.code 与 error.message', async () => {
    stubFetch({ id: 'vid_2', status: 'FAILED', error: { code: 'upstream_error', message: '模型超时' } })
    await expect(pollComputeTask(source, 'vid_2', AbortSignal.timeout(5000), 1000))
      .rejects.toThrow('NewAPI 算力网关 任务 vid_2 failed：模型超时（upstream_error）')
  })
})
