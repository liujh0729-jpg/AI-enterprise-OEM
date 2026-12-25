import type { CurrentUser } from '../auth/current-user';
import { stub } from '../../test/doubles';
import { ContentMediaService, type JobControl } from './content-media.service';
import type { ContentModelSettingService } from './model-setting.service';
import { httpRequest } from '../http/transport';

jest.mock('../http/transport', () => {
  class MockTransportError extends Error {
    kind = 'network';
  }
  return {
    TransportError: MockTransportError,
    httpRequest: jest.fn(),
  };
});

jest.mock('./media-download', () => ({
  downloadMediaBytes: jest.fn(async () => Buffer.from('media-bytes')),
  MEDIA_DOWNLOAD_MAX_BYTES: 1024,
}));

const user = stub<CurrentUser>({ userId: 'u1' });
const input = {
  url: 'https://upstream.example/result.png',
  kind: 'image',
  name: 'x.png',
};

function build() {
  const registerUrl = jest.fn(async () => ({
    id: -12,
    url: 'https://oss.example/local.png',
  }));
  const service = new ContentMediaService(stub<ContentModelSettingService>({}));
  service.setLocalAssetSink({
    putLocal: jest.fn(async () => ({
      id: -11,
      url: 'https://oss.example/local.png',
    })),
    registerUrl,
  });
  const deliver = (source: string) =>
    (
      service as unknown as {
        registerDeliverable: (
          control: JobControl,
          user: CurrentUser,
          input: { url: string; kind: string; name: string },
        ) => Promise<{
          ok: boolean;
          assetId: string;
          url: string;
          message: string;
        }>;
      }
    ).registerDeliverable({ source }, user, input);
  return { deliver, registerUrl };
}

describe('ContentMediaService 产物登记分流', () => {
  it('画布 / 工作室产物交给任务层入本站台账', async () => {
    const { deliver, registerUrl } = build();
    for (const source of ['canvas', 'studio', 'workbench']) {
      const result = await deliver(source);
      expect(result).toMatchObject({ ok: true, assetId: '', url: input.url });
    }
    expect(registerUrl).not.toHaveBeenCalled();
  });

  it('普通小工具产物下载后存本站 OSS 台账', async () => {
    const { deliver, registerUrl } = build();
    const result = await deliver('tool');
    expect(result).toMatchObject({
      ok: true,
      assetId: '-12',
      url: 'https://oss.example/local.png',
    });
    expect(registerUrl).toHaveBeenCalledTimes(1);
  });
});

describe('ContentMediaService 视频请求与错误细节', () => {
  const mockHttp = httpRequest as unknown as jest.Mock;
  const slot = {
    baseUrl: 'https://api.aipdd.work/v1',
    apiKey: 'sk-test',
    model: 'kling-4.5-preview',
    protocol: 'openai' as const,
  };
  function media() {
    const service = new ContentMediaService(
      stub<ContentModelSettingService>({
        resolveTarget: jest.fn(async () => slot),
      }),
    );
    service.setLocalAssetSink({
      putLocal: jest.fn(async () => ({
        id: -11,
        url: 'https://oss.example/v.mp4',
      })),
      registerUrl: jest.fn(async () => ({
        id: 1,
        url: 'https://oss.example/v.mp4',
      })),
    });
    return service;
  }
  beforeEach(() => {
    mockHttp.mockReset();
  });

  it('视频生成按 AIPDD 文档发 seconds + 顶层 resolution/ratio（Kling/HappyWan/Muse 口径）', async () => {
    mockHttp.mockResolvedValue({
      ok: true,
      status: 200,
      data: JSON.stringify({ data: { url: 'https://cdn.example/v.mp4' } }),
    });
    await media().generateVideo(
      user,
      undefined,
      {
        prompt: '下雪',
        duration: 5,
        resolution: '720p',
        ratio: '16:9',
      },
      undefined,
      { source: 'studio' },
    );
    const [url, init] = mockHttp.mock.calls[0] as [string, { body: string }];
    expect(url).toBe('https://api.aipdd.work/v1/videos');
    expect(JSON.parse(init.body)).toMatchObject({
      model: 'kling-4.5-preview',
      prompt: '下雪',
      seconds: 5,
      resolution: '720p',
      ratio: '16:9',
    });
  });

  it('Seedance 视频生成把 resolution/ratio 放进 metadata', async () => {
    const seedance = new ContentMediaService(
      stub<ContentModelSettingService>({
        resolveTarget: jest.fn(async () => ({
          ...slot,
          model: 'doubao-seedance-2.5-260628',
        })),
      }),
    );
    mockHttp.mockResolvedValue({
      ok: true,
      status: 200,
      data: JSON.stringify({ data: { url: 'https://cdn.example/v.mp4' } }),
    });
    await seedance.generateVideo(
      user,
      undefined,
      { prompt: '下雪', duration: 5, resolution: '720p', ratio: '16:9' },
      undefined,
      { source: 'studio' },
    );
    const [, init] = mockHttp.mock.calls[0] as [string, { body: string }];
    const sent = JSON.parse(init.body) as Record<string, unknown>;
    expect(sent).toMatchObject({
      model: 'doubao-seedance-2.5-260628',
      seconds: 5,
      metadata: { resolution: '720p', ratio: '16:9' },
    });
    expect(sent.resolution).toBeUndefined();
    expect(sent.ratio).toBeUndefined();
  });

  it('参考素材按 AIPDD 文档按模型族组装：Kling 用顶层首尾帧', async () => {
    mockHttp.mockResolvedValue({
      ok: true,
      status: 200,
      data: JSON.stringify({ data: { url: 'https://cdn.example/v.mp4' } }),
    });
    await media().generateVideoWithReferences(
      user,
      undefined,
      {
        prompt: '镜头',
        duration: 5,
        resolution: '720p',
        ratio: '16:9',
        references: [
          { type: 'image', url: 'https://cdn.example/first.png' },
          { type: 'image', url: 'https://cdn.example/last.png' },
        ],
        firstFrame: 'https://cdn.example/first.png',
        lastFrame: 'https://cdn.example/last.png',
      },
      undefined,
      { source: 'studio' },
    );
    const [, init] = mockHttp.mock.calls[0] as [string, { body: string }];
    expect(JSON.parse(init.body)).toMatchObject({
      model: 'kling-4.5-preview',
      seconds: 5,
      resolution: '720p',
      ratio: '16:9',
      first_frame: 'https://cdn.example/first.png',
      last_frame: 'https://cdn.example/last.png',
    });
  });

  it('Seedance 多模态参考走 metadata.content，不与 images / input_reference 混发', async () => {
    const seedance = new ContentMediaService(
      stub<ContentModelSettingService>({
        resolveTarget: jest.fn(async () => ({
          ...slot,
          model: 'doubao-seedance-2.5-260628',
        })),
      }),
    );
    seedance.setLocalAssetSink({
      putLocal: jest.fn(async () => ({
        id: -11,
        url: 'https://oss.example/v.mp4',
      })),
      registerUrl: jest.fn(async () => ({
        id: 1,
        url: 'https://oss.example/v.mp4',
      })),
    });
    mockHttp.mockResolvedValue({
      ok: true,
      status: 200,
      data: JSON.stringify({ data: { url: 'https://cdn.example/v.mp4' } }),
    });
    await seedance.generateVideoWithReferences(
      user,
      undefined,
      {
        prompt: '镜头',
        duration: 5,
        resolution: '720p',
        ratio: '16:9',
        references: [
          { type: 'image', url: 'https://cdn.example/ref.png' },
          { type: 'video', url: 'https://cdn.example/base.mp4' },
          { type: 'audio', url: 'https://cdn.example/voice.mp3' },
        ],
      },
      undefined,
      { source: 'studio' },
    );
    const [, init] = mockHttp.mock.calls[0] as [string, { body: string }];
    const sent = JSON.parse(init.body) as Record<string, unknown>;
    expect(sent).toMatchObject({
      model: 'doubao-seedance-2.5-260628',
      seconds: 5,
      resolution: '720p',
      ratio: '16:9',
      metadata: {
        content: [
          {
            type: 'image_url',
            role: 'reference_image',
            image_url: { url: 'https://cdn.example/ref.png' },
          },
          {
            type: 'video_url',
            role: 'reference_video',
            video_url: { url: 'https://cdn.example/base.mp4' },
          },
          {
            type: 'audio_url',
            role: 'reference_audio',
            audio_url: { url: 'https://cdn.example/voice.mp3' },
          },
        ],
      },
    });
    expect(sent.images).toBeUndefined();
    expect(sent.input_reference).toBeUndefined();
  });

  it('HappyWan 参考素材走顶层 prompt 的 content 数组，不发 prompt 以外的不支持字段', async () => {
    const happy = new ContentMediaService(
      stub<ContentModelSettingService>({
        resolveTarget: jest.fn(async () => ({ ...slot, model: 'happywan' })),
      }),
    );
    happy.setLocalAssetSink({
      putLocal: jest.fn(async () => ({
        id: -11,
        url: 'https://oss.example/v.mp4',
      })),
      registerUrl: jest.fn(async () => ({
        id: 1,
        url: 'https://oss.example/v.mp4',
      })),
    });
    mockHttp.mockResolvedValue({
      ok: true,
      status: 200,
      data: JSON.stringify({ data: { url: 'https://cdn.example/v.mp4' } }),
    });
    await happy.generateVideoWithReferences(
      user,
      undefined,
      {
        prompt: '镜头',
        duration: 4,
        resolution: '480p',
        ratio: '16:9',
        references: [{ type: 'image', url: 'https://cdn.example/ref.png' }],
        firstFrame: 'https://cdn.example/first.png',
      },
      undefined,
      { source: 'studio' },
    );
    const [, init] = mockHttp.mock.calls[0] as [string, { body: string }];
    const sent = JSON.parse(init.body) as Record<string, unknown>;
    expect(sent.prompt).toBeUndefined();
    expect(sent).toMatchObject({
      model: 'happywan',
      seconds: 4,
      resolution: '480p',
      ratio: '16:9',
      content: [
        { type: 'text', text: '镜头' },
        {
          type: 'image_url',
          role: 'first_frame',
          image_url: { url: 'https://cdn.example/first.png' },
        },
        {
          type: 'image_url',
          role: 'reference_image',
          image_url: { url: 'https://cdn.example/ref.png' },
        },
      ],
    });
  });

  it('单张参考图走 multipart 的 image，多张走 JSON images，并查询 /images/edits/{id}', async () => {
    mockHttp.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: JSON.stringify({
        id: 'img_1',
        status: 'QUEUED',
        data: [],
      }),
    });
    mockHttp.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: JSON.stringify({
        id: 'img_1',
        status: 'SUCCEEDED',
        data: [{ url: 'https://cdn.example/edited.png' }],
      }),
    });
    const service = media();
    const result = await service.editImage(
      user,
      undefined,
      {
        imageUrl: 'https://cdn.example/source.png',
        prompt: '改成水彩',
      },
      undefined,
      { source: 'tool' },
    );
    expect(result).toMatchObject({ url: 'https://oss.example/v.mp4' });
    const [firstUrl, firstInit] = mockHttp.mock.calls[0] as [
      string,
      { body: unknown },
    ];
    expect(firstUrl).toBe('https://api.aipdd.work/v1/images/edits');
    expect(firstInit.body).toBeInstanceOf(FormData);
    const [pollUrl] = mockHttp.mock.calls[1] as [string];
    expect(pollUrl).toBe('https://api.aipdd.work/v1/images/edits/img_1');

    mockHttp.mockReset();
    mockHttp.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: JSON.stringify({
        data: [{ url: 'https://cdn.example/edited.png' }],
      }),
    });
    await service.editImage(
      user,
      undefined,
      {
        imageUrls: ['https://cdn.example/a.png', 'https://cdn.example/b.png'],
        prompt: '合并风格',
      },
      undefined,
      { source: 'tool' },
    );
    const [, multiInit] = mockHttp.mock.calls[0] as [string, { body: string }];
    expect(JSON.parse(multiInit.body)).toMatchObject({
      model: 'kling-4.5-preview',
      prompt: '合并风格',
      images: ['https://cdn.example/a.png', 'https://cdn.example/b.png'],
    });
  });

  it('语音合成固定 wav，AIPDD 地址缺 voice 时直接拒绝', async () => {
    mockHttp.mockResolvedValue({
      ok: true,
      status: 200,
      data: new Uint8Array([1, 2, 3]),
      headers: new Headers({ 'content-type': 'audio/wav' }),
    });
    await media().speech(user, undefined, {
      text: '你好',
      voice: 'zh_female',
      format: 'mp3',
    });
    const [, init] = mockHttp.mock.calls[0] as [string, { body: string }];
    expect(JSON.parse(init.body)).toMatchObject({
      input: '你好',
      voice: 'zh_female',
      response_format: 'wav',
    });
    await expect(
      media().speech(user, undefined, { text: '你好' }),
    ).rejects.toThrow(/voice/);
  });

  it('转写收到 202 任务号后轮询 /audio/transcriptions/{id} 取 text', async () => {
    mockHttp.mockResolvedValueOnce({
      ok: true,
      status: 202,
      data: JSON.stringify({ id: 'cmp_1', status: 'queued' }),
    });
    mockHttp.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: JSON.stringify({
        id: 'cmp_1',
        status: 'succeeded',
        text: '识别完成',
      }),
    });
    const result = await media().transcribe(user, undefined, {
      mediaUrl: 'https://cdn.example/voice.wav',
    });
    expect(result).toEqual({ text: '识别完成' });
    const [pollUrl] = mockHttp.mock.calls[1] as [string];
    expect(pollUrl).toBe(
      'https://api.aipdd.work/v1/audio/transcriptions/cmp_1',
    );
  });

  it('3D 生成在 AIPDD 渠道上直接提示官方未定义端点，不发请求', async () => {
    const aipdd = new ContentMediaService(
      stub<ContentModelSettingService>({
        resolveTarget: jest.fn(async () => ({
          ...slot,
          model: 'hy3d-2.1',
          provider: 'aipdd' as const,
        })),
      }),
    );
    await expect(
      aipdd.generate3D(user, undefined, { prompt: '一只低多边形橘猫' }),
    ).rejects.toThrow(/未定义 3D 生成端点/);
    expect(mockHttp).not.toHaveBeenCalled();
  });

  it('3D 生成走 /3d/generations，异步任务按 /3d/generations/{id} 轮询并转存产物', async () => {
    const threeD = new ContentMediaService(
      stub<ContentModelSettingService>({
        resolveTarget: jest.fn(async () => ({
          ...slot,
          model: 'hy3d-2.1',
          provider: 'custom' as const,
        })),
      }),
    );
    threeD.setLocalAssetSink({
      putLocal: jest.fn(async () => ({
        id: -11,
        url: 'https://oss.example/model.glb',
      })),
      registerUrl: jest.fn(async () => ({
        id: 1,
        url: 'https://oss.example/model.glb',
      })),
    });
    mockHttp.mockResolvedValueOnce({
      ok: true,
      status: 202,
      data: JSON.stringify({ id: '3d-task-1', status: 'queued' }),
    });
    mockHttp.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: JSON.stringify({
        id: '3d-task-1',
        status: 'SUCCEEDED',
        data: [{ url: 'https://cdn.example/model.glb' }],
      }),
    });
    const result = await threeD.generate3D(
      user,
      undefined,
      { prompt: '一只低多边形橘猫' },
      undefined,
      { source: 'tool' },
    );
    expect(result).toMatchObject({
      url: 'https://oss.example/model.glb',
      assetId: '1',
    });
    const [submitUrl, submitInit] = mockHttp.mock.calls[0] as [
      string,
      { body: string },
    ];
    expect(submitUrl).toBe('https://api.aipdd.work/v1/3d/generations');
    expect(JSON.parse(submitInit.body)).toMatchObject({
      model: 'hy3d-2.1',
      prompt: '一只低多边形橘猫',
    });
    const [pollUrl] = mockHttp.mock.calls[1] as [string];
    expect(pollUrl).toBe('https://api.aipdd.work/v1/3d/generations/3d-task-1');
  });

  it('图片生成转存成功后返回本站存储地址而不是上游临时链接', async () => {
    mockHttp.mockResolvedValue({
      ok: true,
      status: 200,
      data: JSON.stringify({
        data: { url: 'https://file8.aitohumanize.com/file/x.png' },
      }),
    });
    const service = media();
    const registerUrl = jest.fn(async () => ({
      id: 9,
      url: 'https://oss.example/local.png',
    }));
    service.setLocalAssetSink({
      putLocal: jest.fn(),
      registerUrl,
    });
    const result = await service.generateImage(user, undefined, {
      prompt: '一只猫',
    });
    expect(registerUrl).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      url: 'https://oss.example/local.png',
      assetId: '9',
      assetNote: '',
    });
  });

  it('上游拒绝时错误带状态、模型、接口、错误码与原文', async () => {
    mockHttp.mockResolvedValue({
      ok: false,
      status: 400,
      data: JSON.stringify({
        error: {
          message: 'Invalid request',
          type: 'invalid_request_error',
          code: 'bad_param',
        },
      }),
    });
    await expect(
      media().generateVideo(user, undefined, {
        prompt: 'x',
        duration: 5,
        resolution: '720p',
        ratio: '16:9',
      }),
    ).rejects.toThrow(
      /HTTP 400，模型 kling-4\.5-preview，接口 \/v1\/videos.*Invalid request.*type=invalid_request_error.*code=bad_param.*上游原文.*已发送字段.*seconds/,
    );
  });
});
