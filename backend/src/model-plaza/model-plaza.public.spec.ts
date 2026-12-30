import { OpenAPIHono } from '@hono/zod-openapi';
import type { ApiEnv } from '../http/types';
import type { Services } from '../http/services';
import { stub } from '../../test/doubles';
import { registerModelPlazaPublic } from './model-plaza.public';
import { forwardedHeaders, ModelRelayService } from './relay.service';

const token = 'ek_test_token';

const modelRow = {
  id: 1,
  upstreamId: 0,
  provider: 'AIPDD',
  modelKey: 'demo-image',
  upstreamModelKey: 'demo-image',
  quotaType: 'CALL',
  billingUnit: 'image',
  category: 'image',
  inputRmbPrice: 0,
  outputRmbPrice: 0,
  callRmbPrice: 0.1,
  cacheReadRmbPrice: 0,
  cacheWriteRmbPrice: 0,
  minimumRmb: 0,
  tiers: [],
  components: [],
  discountRate: 1,
  contextWindow: 0,
  maxOutputTokens: 0,
  modalities: { input: ['text'], output: ['image'] },
  endpoints: [
    '/images/generations',
    '/images/edits',
    '/audio/speech',
    '/systemone',
  ],
  tags: [],
  enabled: true,
  sort: 0,
  remark: '',
  createdBy: 'system',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

function build(
  options: {
    relay?: Partial<
      Record<
        'forwardJson' | 'forwardGet' | 'forwardDelete' | 'forwardBinary',
        jest.Mock
      >
    >;
    upstreamOfTask?: jest.Mock;
    aipddCredentials?: jest.Mock;
    row?: Record<string, unknown>;
    platformConfig?: Record<string, unknown>;
  } = {},
) {
  const catalogRow = { ...modelRow, ...(options.row ?? {}) };
  const relay = {
    forwardJson: jest.fn(),
    forwardGet: jest.fn(),
    forwardDelete: jest.fn(),
    forwardBinary: jest.fn(),
    forwardStream: jest.fn(),
    ...options.relay,
  };
  const usage = {
    todayCallsByKey: jest.fn(async () => 0),
    pointsUsedByKey: jest.fn(async () => 0),
    assertCanCall: jest.fn(async () => undefined),
    charge: jest.fn(async () => ({
      points: 0,
      cardId: null,
      cardDeduct: 0,
      cardNote: '',
    })),
    log: jest.fn(async (input: Record<string, unknown>) => input),
    touchKey: jest.fn(async () => undefined),
    upstreamOfTask:
      options.upstreamOfTask ??
      jest.fn(async (_userId: string, taskId: string) =>
        taskId.endsWith('404')
          ? null
          : {
              upstreamId: 0,
              provider: 'AIPDD',
              modelKey: 'demo-image',
            },
      ),
    taskIdsOfUser: jest.fn(async () => ['video_1']),
  };
  const upstreams = {
    credentials: jest.fn(async () => ({
      upstreamId: 0,
      provider: 'AIPDD',
      baseUrl: 'https://api.aipdd.work/v1',
      apiKey: 'sk-upstream',
      protocol: 'openai',
      upstreamName: 'AIPDD',
      config: {},
    })),
    aipddCredentials:
      options.aipddCredentials ??
      jest.fn(async () => ({
        upstreamId: 0,
        provider: 'AIPDD',
        baseUrl: 'https://api.aipdd.work/v1',
        apiKey: 'sk-upstream',
        protocol: 'openai',
        upstreamName: 'AIPDD',
        config: {},
      })),
  };
  const services = stub<Services>({
    feature: { toggle: { isOpen: jest.fn(async () => true) } },
    points: { settings: { view: jest.fn(async () => ({ rate: 1 })) } },
    modelPlaza: { usage, upstreams, relay },
    prisma: {
      apiKey: {
        findFirst: jest.fn(async () => ({
          id: 1,
          userId: 'u1',
          status: 'ACTIVE',
          rateLimitDay: 0,
          pointsQuota: null,
        })),
      },
      account: {
        findUnique: jest.fn(async () => ({ status: 'ACTIVE' })),
      },
      modelCatalog: {
        findFirst: jest.fn(async () => catalogRow),
        findMany: jest.fn(async () => [catalogRow]),
      },
      systemSetting: {
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
          where.key === 'model_platform_defaults' && options.platformConfig
            ? { key: where.key, value: JSON.stringify(options.platformConfig) }
            : null,
        ),
      },
      modelUpstream: {
        findUnique: jest.fn(async () => ({
          enabled: true,
          keyCipher: 'cipher',
        })),
      },
    },
  });
  const app = new OpenAPIHono<ApiEnv>();
  registerModelPlazaPublic(app, services);
  return { app, relay, usage, upstreams };
}

const auth = { Authorization: `Bearer ${token}` };

describe('模型广场对外网关 · AIPDD 协议对齐', () => {
  it('同步响应保留上游 200 正文与 X-Task-ID 响应头', async () => {
    const { app, relay } = build();
    const body = {
      model: 'demo-image',
      created: 1731300000,
      data: [
        {
          url: 'https://cdn.example/apple.png',
          size: '1024x1024',
          asset_id: 'asset_1',
          expires_at: '2026-11-13T00:00:00Z',
        },
      ],
    };
    relay.forwardJson.mockResolvedValue({
      status: 200,
      ok: true,
      text: JSON.stringify(body),
      headers: new Headers({ 'content-type': 'application/json' }),
      contentType: 'application/json',
    });
    const response = await app.request('/v1/images/generations', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'demo-image', prompt: '一只红苹果' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(body);
    expect(response.headers.get('x-task-id')).toBeTruthy();
    expect(response.headers.get('x-request-id')).toBeTruthy();
  });

  it('异步受理 202 保留状态码、Location、Retry-After 与任务 ID，可按任务号回查', async () => {
    const { app, relay } = build();
    relay.forwardJson.mockResolvedValue({
      status: 202,
      ok: true,
      text: JSON.stringify({
        id: 'img_123',
        model: 'demo-image',
        status: 'QUEUED',
        data: [],
      }),
      headers: new Headers({
        'content-type': 'application/json',
        location: '/v1/images/generations/img_123',
        'retry-after': '3',
        'x-task-id': 'task-abc',
      }),
      contentType: 'application/json',
    });
    relay.forwardGet.mockResolvedValue({
      status: 200,
      ok: true,
      text: JSON.stringify({
        id: 'img_123',
        model: 'demo-image',
        status: 'SUCCEEDED',
        data: [{ url: 'https://cdn.example/out.png', asset_id: 'a1' }],
        actual_quantity: 1,
      }),
      headers: new Headers({ 'content-type': 'application/json' }),
      contentType: 'application/json',
    });
    const accepted = await app.request('/v1/images/generations', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'demo-image', prompt: '一只红苹果' }),
    });
    expect(accepted.status).toBe(202);
    expect(accepted.headers.get('location')).toBe(
      '/v1/images/generations/img_123',
    );
    expect(accepted.headers.get('retry-after')).toBe('3');
    expect(accepted.headers.get('x-task-id')).toBe('task-abc');
    expect(await accepted.json()).toMatchObject({
      id: 'img_123',
      status: 'QUEUED',
    });

    const polled = await app.request('/v1/images/generations/img_123', {
      headers: auth,
    });
    expect(polled.status).toBe(200);
    expect(relay.forwardGet).toHaveBeenCalledWith(
      expect.anything(),
      '/images/generations/img_123',
      expect.anything(),
    );
    expect(await polled.json()).toMatchObject({
      status: 'SUCCEEDED',
      data: [{ url: 'https://cdn.example/out.png' }],
    });
  });

  it('查询图片/编辑/语音/语音任务/异步转写任务均转发到同一上游', async () => {
    const { app, relay } = build();
    relay.forwardGet.mockResolvedValue({
      status: 200,
      ok: true,
      text: JSON.stringify({ id: 'x', status: 'SUCCEEDED' }),
      headers: new Headers({ 'content-type': 'application/json' }),
      contentType: 'application/json',
    });
    for (const path of [
      '/v1/images/generations/img_1',
      '/v1/images/edits/img_2',
      '/v1/audio/speech/jobs/job_3',
      '/v1/audio/transcriptions/cmp_4',
    ]) {
      const res = await app.request(path, { headers: auth });
      expect(res.status).toBe(200);
      expect(relay.forwardGet).toHaveBeenCalledWith(
        expect.anything(),
        path.slice('/v1'.length),
        expect.anything(),
      );
    }
  });

  it('语音合成二进制 audio/wav 原样回传并保留内容类型', async () => {
    const { app, relay } = build();
    const bytes = new Uint8Array([82, 73, 70, 70]);
    relay.forwardBinary.mockResolvedValue({
      status: 200,
      ok: true,
      contentType: 'audio/wav',
      bytes,
      text: '',
      headers: new Headers({ 'content-type': 'audio/wav', 'x-task-id': 't1' }),
    });
    const res = await app.request('/v1/audio/speech', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'demo-image',
        input: '你好',
        voice: 'v1',
        response_format: 'wav',
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/wav');
    expect(res.headers.get('x-task-id')).toBe('t1');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  it('视频列表与取消走官方只读/删除接口；列表只返回本账号任务，未知任务返回 404', async () => {
    const { app, relay } = build();
    relay.forwardGet.mockResolvedValue({
      status: 200,
      ok: true,
      text: JSON.stringify({
        object: 'list',
        data: [
          { id: 'video_1', status: 'completed' },
          { id: 'other_user_video', status: 'completed' },
        ],
        first_id: 'video_1',
        last_id: 'other_user_video',
        has_more: false,
      }),
      headers: new Headers({ 'content-type': 'application/json' }),
      contentType: 'application/json',
    });
    relay.forwardDelete.mockResolvedValue({
      status: 200,
      ok: true,
      text: JSON.stringify({ id: 'video_1', status: 'cancelled' }),
      headers: new Headers({ 'content-type': 'application/json' }),
      contentType: 'application/json',
    });
    const list = await app.request('/v1/videos?limit=20', { headers: auth });
    expect(list.status).toBe(200);
    expect(relay.forwardGet).toHaveBeenCalledWith(
      expect.anything(),
      '/videos?limit=20',
      expect.anything(),
    );
    expect(await list.json()).toMatchObject({
      data: [{ id: 'video_1' }],
      first_id: 'video_1',
      last_id: 'video_1',
    });

    const cancel = await app.request('/v1/videos/video_1', {
      method: 'DELETE',
      headers: auth,
    });
    expect(cancel.status).toBe(200);
    expect(relay.forwardDelete).toHaveBeenCalledWith(
      expect.anything(),
      '/videos/video_1',
      expect.anything(),
    );

    const unknown = await app.request('/v1/videos/video_404', {
      method: 'DELETE',
      headers: auth,
    });
    expect(unknown.status).toBe(404);
  });

  it('模型列表附带 aipdd 元数据（kind / endpoint），便于客户端自动选模型', async () => {
    const { app } = build();
    const res = await app.request('/v1/models', { headers: auth });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { id: string; aipdd: { kind: string; endpoint: string[] } }[];
    };
    expect(body.data[0].aipdd).toMatchObject({
      kind: 'image',
      endpoint: [
        '/images/generations',
        '/images/edits',
        '/audio/speech',
        '/systemone',
      ],
    });
  });

  it('模型列表附带平台默认模型 platform_defaults，供其它端口读取', async () => {
    const { app } = build({
      row: { upstreamId: 5 },
      platformConfig: {
        enabled: true,
        models: { image: { catalogId: 1, modelKey: 'demo-image' } },
        limits: { perCallPoints: 0, dailyPoints: 0, monthlyPoints: 0 },
      },
    });
    const res = await app.request('/v1/models', { headers: auth });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      platform_defaults: Record<string, string>;
    };
    expect(body.platform_defaults).toEqual({ image: 'demo-image' });
  });

  it('Idempotency-Key 原样转发给上游', async () => {
    const { app, relay } = build();
    relay.forwardJson.mockResolvedValue({
      status: 200,
      ok: true,
      text: JSON.stringify({ id: 'img_9', status: 'SUCCEEDED', data: [] }),
      headers: new Headers({ 'content-type': 'application/json' }),
      contentType: 'application/json',
    });
    await app.request('/v1/images/generations', {
      method: 'POST',
      headers: {
        ...auth,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-123',
      },
      body: JSON.stringify({ model: 'demo-image', prompt: 'x' }),
    });
    expect(relay.forwardJson).toHaveBeenCalledWith(
      expect.anything(),
      '/images/generations',
      expect.anything(),
      expect.objectContaining({ headers: { 'Idempotency-Key': 'idem-123' } }),
    );
  });

  it('POST /v1/systemone 按 token 计量并原样回传 answers/usage', async () => {
    const { app, relay, usage } = build({
      row: {
        modelKey: 'systemone-decision',
        upstreamModelKey: 'systemone-decision',
        billingUnit: 'token',
        quotaType: 'TOKEN',
        inputRmbPrice: 1,
        outputRmbPrice: 2,
        callRmbPrice: 0,
      },
    });
    relay.forwardJson.mockResolvedValue({
      status: 200,
      ok: true,
      text: JSON.stringify({
        model: 'systemone-decision',
        answers: {
          billing: {
            type: 'noul',
            answer: true,
          },
        },
        usage: { input_tokens: 42, output_tokens: 3 },
      }),
      headers: new Headers({ 'content-type': 'application/json' }),
      contentType: 'application/json',
    });
    const res = await app.request('/v1/systemone', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'demo-image',
        state: { message: '退款' },
        questions: {
          billing: { type: 'noul', instructions: '是否关于账单？' },
        },
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      model: 'systemone-decision',
      usage: { input_tokens: 42, output_tokens: 3 },
    });
    expect(usage.log).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: '/systemone',
        promptTokens: 42,
        completionTokens: 3,
      }),
    );
  });

  it('/audio/speech/jobs 缺少 Idempotency-Key 时网关自动补一个，并按字符数计量', async () => {
    const { app, relay, usage } = build({
      row: {
        billingUnit: 'character',
        quotaType: 'CALL',
        callRmbPrice: 0.01,
      },
    });
    relay.forwardJson.mockResolvedValue({
      status: 202,
      ok: true,
      text: JSON.stringify({
        id: 'speech_1',
        model: 'demo-image',
        status: 'queued',
      }),
      headers: new Headers({ 'content-type': 'application/json' }),
      contentType: 'application/json',
    });
    const res = await app.request('/v1/audio/speech/jobs', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'demo-image',
        input: '你好，AIPDD 2026',
        voice: 'v1',
      }),
    });
    expect(res.status).toBe(202);
    const options = relay.forwardJson.mock.calls[0][3] as {
      headers: Record<string, string>;
    };
    expect(options.headers['Idempotency-Key']).toBeTruthy();
    // "你好，AIPDD 2026" 的 Unicode 字母与十进制数字：你好AIPDD2026 = 11
    expect(usage.log).toHaveBeenCalledWith(
      expect.objectContaining({ billingQuantity: 11 }),
    );
  });

  it('响应体与 Location 都没有任务号时用响应头 X-Task-ID 兜底供回查', async () => {
    const { app, relay, usage } = build();
    relay.forwardJson.mockResolvedValue({
      status: 200,
      ok: true,
      text: JSON.stringify({ data: [{ url: 'https://cdn.example/out.png' }] }),
      headers: new Headers({
        'content-type': 'application/json',
        'x-task-id': 'task-header-1',
      }),
      contentType: 'application/json',
    });
    const res = await app.request('/v1/images/generations', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'demo-image', prompt: 'x' }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-task-id')).toBe('task-header-1');
    const logged = usage.log.mock.calls[0][0] as { refId: string };
    expect(logged.refId).toBe('task-header-1');
  });

  it('forwardedHeaders 只挑出异步与追踪响应头', () => {
    const service = new ModelRelayService();
    expect(typeof service.forwardGet).toBe('function');
    const headers = new Headers({
      location: '/v1/videos/v1',
      'retry-after': '5',
      'x-task-id': 't1',
      'x-request-id': 'r1',
      'set-cookie': 'secret=1',
    });
    const out = forwardedHeaders(headers);
    expect(out).toEqual({
      location: '/v1/videos/v1',
      'retry-after': '5',
      'x-task-id': 't1',
      'x-request-id': 'r1',
    });
  });

  it('POST /v1/images/generations/{id}/cancel 与 /images/edits/{id}/cancel 透传上游取消结果且不重复计费', async () => {
    for (const kind of ['generations', 'edits']) {
      const { app, relay, usage } = build();
      relay.forwardJson.mockResolvedValue({
        status: 400,
        ok: false,
        text: JSON.stringify({
          error: {
            message: 'upstream cancel not supported',
            type: 'invalid_request_error',
            code: 'cancel_not_supported',
          },
        }),
        headers: new Headers({ 'content-type': 'application/json' }),
        contentType: 'application/json',
      });
      const res = await app.request(`/v1/images/${kind}/img_1/cancel`, {
        method: 'POST',
        headers: auth,
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        error: { code: 'cancel_not_supported' },
      });
      expect(relay.forwardJson).toHaveBeenCalledWith(
        expect.objectContaining({ baseUrl: 'https://api.aipdd.work/v1' }),
        `/images/${kind}/img_1/cancel`,
        {},
        expect.anything(),
      );
      expect(usage.charge).not.toHaveBeenCalled();
    }
  });

  it('图片任务取消时非本账号任务返回 404', async () => {
    const { app, relay } = build();
    const res = await app.request('/v1/images/generations/img_404/cancel', {
      method: 'POST',
      headers: auth,
    });
    expect(res.status).toBe(404);
    expect(relay.forwardJson).not.toHaveBeenCalled();
  });

  it('POST /v1/messages 把 Anthropic 请求翻译成 chat/completions 并回 Messages 对象', async () => {
    const { app, relay } = build({
      row: { endpoints: ['/chat/completions'] },
    });
    relay.forwardJson.mockResolvedValue({
      status: 200,
      ok: true,
      text: JSON.stringify({
        id: 'chatcmpl_1',
        object: 'chat.completion',
        model: 'demo-image',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: '你好，我是助手' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 8, completion_tokens: 9, total_tokens: 17 },
      }),
      headers: new Headers({ 'content-type': 'application/json' }),
      contentType: 'application/json',
    });
    const res = await app.request('/v1/messages', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'demo-image',
        system: '你是一个简洁的助手',
        messages: [{ role: 'user', content: '你好' }],
        max_tokens: 128,
      }),
    });
    expect(res.status).toBe(200);
    expect(relay.forwardJson).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'https://api.aipdd.work/v1' }),
      '/chat/completions',
      expect.objectContaining({
        model: 'demo-image',
        messages: [
          { role: 'system', content: '你是一个简洁的助手' },
          { role: 'user', content: '你好' },
        ],
        max_tokens: 128,
        stream: false,
      }),
      expect.anything(),
    );
    expect(await res.json()).toMatchObject({
      type: 'message',
      role: 'assistant',
      model: 'demo-image',
      content: [{ type: 'text', text: '你好，我是助手' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 8, output_tokens: 9 },
    });
  });

  it('POST /v1/messages 流式返回 Anthropic 事件序列', async () => {
    const { app, relay } = build({
      row: { endpoints: ['/chat/completions'] },
    });
    const encoder = new TextEncoder();
    const upstreamChunk = (payload: Record<string, unknown>) =>
      encoder.encode(`data: ${JSON.stringify(payload)}\n\n`);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          upstreamChunk({ choices: [{ delta: { content: '你' } }] }),
        );
        controller.enqueue(
          upstreamChunk({ choices: [{ delta: { content: '好' } }] }),
        );
        controller.enqueue(
          upstreamChunk({
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 3, completion_tokens: 2 },
          }),
        );
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    relay.forwardStream.mockResolvedValue({
      ok: true,
      status: 200,
      body,
    });
    const res = await app.request('/v1/messages', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'demo-image',
        messages: [{ role: 'user', content: '你好' }],
        max_tokens: 32,
        stream: true,
      }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('event: message_start');
    expect(text).toContain('event: content_block_delta');
    expect(text).toContain('"text":"你"');
    expect(text).toContain('"text":"好"');
    expect(text).toContain('event: message_delta');
    expect(text).toContain('event: message_stop');
  });
});
