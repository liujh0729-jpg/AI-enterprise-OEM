import { afterEach, describe, expect, it, vi } from 'vitest'
import { ComfyUiClient, comfyuiTools, renderNodeErrors } from '../src/harness/adapters/comfyui.js'
import { HarnessError } from '../src/harness/output.js'

/** 一个 JSON 响应。 */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** 记录每次调用并回放给定响应的假传输。 */
function fakeTransport(handler: (url: string, init: RequestInit) => Response | Promise<Response>): {
  transport: (url: string, init: RequestInit) => Promise<Response>
  calls: { url: string; init: RequestInit }[]
} {
  const calls: { url: string; init: RequestInit }[] = []
  return {
    calls,
    transport: async (url, init) => {
      calls.push({ url, init })
      return await handler(url, init)
    },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('ComfyUiClient.stats', () => {
  it('读取 /system_stats 并给出有界摘要（显存换算成 MiB）', async () => {
    const { transport, calls } = fakeTransport(() => jsonResponse({
      system: { comfyui_version: '0.3.40', python_version: '3.12.6' },
      devices: [{ name: 'cuda:0 RTX 4090', type: 'cuda', vram_total: 24 * 1024 ** 3, vram_free: 20 * 1024 ** 3 }],
    }))
    const client = new ComfyUiClient({ transport })
    const stats = await client.stats()
    expect(calls[0]?.url).toBe('http://127.0.0.1:8188/system_stats')
    expect(stats.comfyuiVersion).toBe('0.3.40')
    expect(stats.devices).toEqual([{ name: 'cuda:0 RTX 4090', type: 'cuda', vramTotalMiB: 24 * 1024, vramFreeMiB: 20 * 1024 }])
  })

  it('连接被拒映射为 app-not-running', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    const client = new ComfyUiClient({
      transport: async () => { throw refused },
    })
    const error = await client.stats().catch((value: unknown) => value)
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as HarnessError).type).toBe('app-not-running')
    expect((error as HarnessError).hint).toContain('ComfyUI')
  })
})

describe('ComfyUiClient.objectInfo / nodeInputs', () => {
  const objectInfo = {
    KSampler: { display_name: 'KSampler', category: 'sampling', input: { required: { seed: ['INT', { default: 0 }], model: [['MODEL_A', 'MODEL_B']] } } },
    'LoadImage': { display_name: 'Load Image', category: 'image', input: { required: { image: [['a.png', 'b.png'], {}] }, optional: { upload: ['IMAGEUPLOAD', {}] } } },
  }

  it('按关键字过滤节点类，返回命中而不是整份 object_info', async () => {
    const { transport } = fakeTransport(() => jsonResponse(objectInfo))
    const client = new ComfyUiClient({ transport })
    const result = await client.objectInfo('image')
    expect(result.total).toBe(1)
    expect(result.matches[0]).toMatchObject({ class: 'LoadImage', displayName: 'Load Image', inputCount: 2 })
    const all = await client.objectInfo()
    expect(all.total).toBe(2)
  })

  it('单个节点的输入规格是有界摘要（类型、枚举、默认值）', async () => {
    const { transport, calls } = fakeTransport(() => jsonResponse(objectInfo))
    const client = new ComfyUiClient({ transport })
    const summary = await client.nodeInputs('KSampler')
    expect(calls[0]?.url).toBe('http://127.0.0.1:8188/object_info/KSampler')
    expect(summary.inputs).toEqual([
      { name: 'seed', section: 'required', type: 'INT', default: 0 },
      { name: 'model', section: 'required', type: 'enum', options: ['MODEL_A', 'MODEL_B'] },
    ])
    expect(summary.omittedInputs).toBe(0)
  })

  it('未知节点类 -> not-found', async () => {
    const { transport } = fakeTransport(() => jsonResponse({}))
    const client = new ComfyUiClient({ transport })
    const error = await client.nodeInputs('Nope').catch((value: unknown) => value)
    expect((error as HarnessError).type).toBe('not-found')
  })
})

describe('ComfyUiClient.queuePrompt 错误映射', () => {
  it('400 + node_errors 渲染成可读消息，指名节点与字段', async () => {
    const { transport, calls } = fakeTransport(() => jsonResponse({
      error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation', details: '' },
      node_errors: {
        3: {
          class_type: 'KSampler',
          errors: [{ type: 'value_not_in_list', message: 'Value not in list', details: 'ckpt_name: bad.ckpt', extra_info: { input_name: 'ckpt_name' } }],
        },
      },
    }, 400))
    const client = new ComfyUiClient({ transport })
    const error = await client.queuePrompt({ 3: { class_type: 'KSampler', inputs: {} } }).catch((value: unknown) => value)
    expect(error).toBeInstanceOf(HarnessError)
    expect((error as HarnessError).type).toBe('invalid-input')
    expect((error as HarnessError).message).toContain('节点 3')
    expect((error as HarnessError).message).toContain('KSampler')
    expect((error as HarnessError).message).toContain('ckpt_name')
    expect(calls[0]?.init.method).toBe('POST')
    const body = JSON.parse(String(calls[0]?.init.body)) as { prompt: unknown; client_id: string }
    expect(body.prompt).toEqual({ 3: { class_type: 'KSampler', inputs: {} } })
    expect(body.client_id).toBe(client.clientId)
  })

  it('renderNodeErrors 单独可用', () => {
    expect(renderNodeErrors({ 7: { class_type: 'LoadImage', errors: [{ message: 'Required input is missing', extra_info: { input_name: 'image' } }] } }))
      .toBe('节点 7（LoadImage）字段 image：Required input is missing')
  })

  it('空工作流在本地就被拒绝', async () => {
    const client = new ComfyUiClient({ transport: async () => jsonResponse({}) })
    const error = await client.queuePrompt({}).catch((value: unknown) => value)
    expect((error as HarnessError).type).toBe('invalid-input')
  })
})

describe('ComfyUiClient.pollHistory', () => {
  it('历史一直为空时超时，抛 timeout（假计时器）', async () => {
    vi.useFakeTimers()
    const { transport } = fakeTransport(() => jsonResponse({}))
    const client = new ComfyUiClient({ transport })
    const promise = client.pollHistory('p1', { timeoutMs: 300, intervalMs: 100 })
    const assertion = expect(promise).rejects.toMatchObject({ type: 'timeout' })
    await vi.advanceTimersByTimeAsync(1_000)
    await assertion
  })

  it('完成后返回状态与输出', async () => {
    const { transport } = fakeTransport(() => jsonResponse({
      p1: { status: { status_str: 'success', completed: true, messages: [] }, outputs: { 9: { images: [{ filename: 'x.png', subfolder: '', type: 'output' }] } } },
    }))
    const client = new ComfyUiClient({ transport })
    const result = await client.pollHistory('p1', { timeoutMs: 1_000, intervalMs: 10 })
    expect(result.completed).toBe(true)
    expect(result.outputs).toEqual([{ node: '9', filename: 'x.png', subfolder: '', type: 'output' }])
  })

  it('执行错误在历史里就返回，不等超时', async () => {
    const { transport } = fakeTransport(() => jsonResponse({
      p1: { status: { status_str: 'error', completed: false, messages: [['execution_error', { node_id: '4', exception_message: 'CUDA out of memory' }]] }, outputs: {} },
    }))
    const client = new ComfyUiClient({ transport })
    const result = await client.pollHistory('p1', { timeoutMs: 1_000, intervalMs: 10 })
    expect(result.error).toContain('CUDA out of memory')
    expect(result.error).toContain('节点 4')
  })
})

describe('ComfyUiClient.outputs / viewUrl', () => {
  it('列出输出文件并给出 /view 地址', async () => {
    const { transport } = fakeTransport(() => jsonResponse({
      p2: { status: { status_str: 'success', completed: true }, outputs: { 6: { images: [{ filename: 'a b.png', subfolder: 'sub', type: 'output' }], gifs: [{ filename: 'v.mp4', subfolder: '', type: 'temp' }] } } },
    }))
    const client = new ComfyUiClient({ transport })
    const files = await client.outputs('p2')
    expect(files).toEqual([
      { node: '6', filename: 'a b.png', subfolder: 'sub', type: 'output' },
      { node: '6', filename: 'v.mp4', subfolder: '', type: 'temp' },
    ])
    expect(client.viewUrl(files[0] as never)).toBe('http://127.0.0.1:8188/view?filename=a+b.png&subfolder=sub&type=output')
  })

  it('历史里没有该 prompt -> not-found', async () => {
    const { transport } = fakeTransport(() => jsonResponse({}))
    const client = new ComfyUiClient({ transport })
    const error = await client.outputs('missing').catch((value: unknown) => value)
    expect((error as HarnessError).type).toBe('not-found')
  })
})

describe('ComfyUiClient 队列与上传', () => {
  it('queueState 只回数量与有界 id 列表', async () => {
    const { transport } = fakeTransport(() => jsonResponse({
      queue_running: [[1, 'run-1', {}, {}, []]],
      queue_pending: [[2, 'wait-1', {}, {}, []]],
    }))
    const client = new ComfyUiClient({ transport })
    expect(await client.queueState()).toEqual({ running: 1, pending: 1, runningIds: ['run-1'], pendingIds: ['wait-1'] })
  })

  it('cancel 按 id 发送 POST /queue 的 delete 列表', async () => {
    const { transport, calls } = fakeTransport(() => jsonResponse({}))
    const client = new ComfyUiClient({ transport })
    await client.cancel(['a', 'b'])
    expect(calls[0]?.url).toBe('http://127.0.0.1:8188/queue')
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ delete: ['a', 'b'] })
    await client.cancel('all')
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ clear: true })
  })

  it('uploadImage 用 FormData 拼 multipart 请求体', async () => {
    const { transport, calls } = fakeTransport(() => jsonResponse({ name: 'in.png' }))
    const client = new ComfyUiClient({ transport })
    await client.uploadImage('in.png', new Uint8Array([1, 2, 3]), { subfolder: 'inputs', overwrite: true })
    expect(calls[0]?.url).toBe('http://127.0.0.1:8188/upload/image')
    const form = calls[0]?.init.body
    expect(form).toBeInstanceOf(FormData)
    expect((form as FormData).get('subfolder')).toBe('inputs')
    expect((form as FormData).get('overwrite')).toBe('true')
    expect(((form as FormData).get('image') as File).name).toBe('in.png')
  })
})

describe('comfyuiTools', () => {
  it('注册五个工具，状态工具汇总 stats 与队列', async () => {
    const { transport, calls } = fakeTransport(url => url.endsWith('/queue')
      ? jsonResponse({ queue_running: [], queue_pending: [] })
      : jsonResponse({ system: {}, devices: [] }))
    const client = new ComfyUiClient({ transport })
    const tools = comfyuiTools(client)
    expect(tools.map(entry => entry.name)).toEqual(['comfyui_status', 'comfyui_nodes', 'comfyui_run', 'comfyui_queue', 'comfyui_outputs'])
    const status = tools[0] as unknown as { execute: (args: Record<string, unknown>, exec: { signal: AbortSignal }) => Promise<string> }
    const rendered = await status.execute({}, { signal: new AbortController().signal })
    expect(JSON.parse(rendered)).toEqual({ origin: 'http://127.0.0.1:8188', stats: { devices: [] }, queue: { running: 0, pending: 0, runningIds: [], pendingIds: [] } })
    expect(calls).toHaveLength(2)
  })

  it('run 应用 overrides 并可选等待完成', async () => {
    const { transport, calls } = fakeTransport((url) => {
      if (url.endsWith('/prompt')) return jsonResponse({ prompt_id: 'p9', number: 1 })
      if (url.endsWith('/history/p9')) {
        return jsonResponse({ p9: { status: { status_str: 'success', completed: true }, outputs: { 5: { images: [{ filename: 'o.png', subfolder: '', type: 'output' }] } } } })
      }
      return jsonResponse({})
    })
    const client = new ComfyUiClient({ transport })
    const run = comfyuiTools(client)[2] as unknown as { execute: (args: Record<string, unknown>, exec: { signal: AbortSignal }) => Promise<string> }
    const rendered = await run.execute({
      workflow: { 5: { class_type: 'SaveImage', inputs: { filename_prefix: 'old' } } },
      overrides: { 5: { filename_prefix: 'new' } },
      wait: true,
    }, { signal: new AbortController().signal })
    const queued = JSON.parse(String(calls[0]?.init.body)) as { prompt: Record<string, { inputs: Record<string, unknown> }> }
    expect(queued.prompt['5']?.inputs.filename_prefix).toBe('new')
    const result = JSON.parse(rendered) as { promptId: string; completed: boolean; outputs: { url: string }[] }
    expect(result.promptId).toBe('p9')
    expect(result.completed).toBe(true)
    expect(result.outputs[0]?.url).toBe('http://127.0.0.1:8188/view?filename=o.png&subfolder=&type=output')
  })
})
