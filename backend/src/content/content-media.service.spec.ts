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

  it('视频生成同时带 AIPDD 正式字段名与旧字段名', async () => {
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
      duration: 5,
      duration_seconds: 5,
      resolution: '720p',
      video_resolution: '720p',
      ratio: '16:9',
    });
  });

  it('参考素材按 AIPDD 契约分槽，首尾帧不重复进 image_urls', async () => {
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
          { type: 'image', url: 'https://cdn.example/ref.png' },
          { type: 'video', url: 'https://cdn.example/base.mp4' },
          { type: 'audio', url: 'https://cdn.example/voice.mp3' },
        ],
        firstFrame: 'https://cdn.example/first.png',
        lastFrame: 'https://cdn.example/last.png',
      },
      undefined,
      { source: 'studio' },
    );
    const [, init] = mockHttp.mock.calls[0] as [string, { body: string }];
    expect(JSON.parse(init.body)).toMatchObject({
      duration_seconds: 5,
      video_resolution: '720p',
      first_frame: 'https://cdn.example/first.png',
      last_frame: 'https://cdn.example/last.png',
      image_urls: ['https://cdn.example/ref.png'],
      video_urls: ['https://cdn.example/base.mp4'],
      audio_urls: ['https://cdn.example/voice.mp3'],
    });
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
      /HTTP 400，模型 kling-4\.5-preview，接口 \/v1\/videos.*Invalid request.*type=invalid_request_error.*code=bad_param.*上游原文.*已发送字段.*duration_seconds/,
    );
  });
});
