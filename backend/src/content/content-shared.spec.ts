import {
  assertBaseUrl,
  assertMediaType,
  classifyModel,
} from './content-shared';

describe('assertBaseUrl', () => {
  it('accepts an https public address', () => {
    expect(assertBaseUrl('https://api.example.com/v1/', 'custom')).toBe(
      'https://api.example.com/v1',
    );
  });

  it('rejects plain http to a non-loopback host', () => {
    expect(() => assertBaseUrl('http://api.example.com/v1', 'custom')).toThrow(
      /https/,
    );
  });

  it('rejects embedded credentials', () => {
    expect(() =>
      assertBaseUrl('https://user:pass@api.example.com/v1', 'custom'),
    ).toThrow(/账号密码/);
  });

  it('rejects private-network targets', () => {
    expect(() => assertBaseUrl('https://169.254.169.254/v1', 'custom')).toThrow(
      /内网/,
    );
  });
});

describe('assertMediaType', () => {
  it('accepts threeD and rejects unknown media types', () => {
    expect(assertMediaType('threeD')).toBe('threeD');
    expect(assertMediaType('embedding')).toBe('embedding');
    expect(() => assertMediaType('3d')).toThrow(/模型类型不被支持/);
  });
});

describe('classifyModel', () => {
  it('uses upstream aipdd.kind when present', () => {
    expect(
      classifyModel({ id: 'whatever-model', aipdd: { kind: 'image' } }).kind,
    ).toBe('image');
    expect(
      classifyModel({ id: 'whatever-model', aipdd: { kind: 'llm' } }).kind,
    ).toBe('text');
  });

  it('infers the slot from the model name when metadata is absent', () => {
    const cases: Array<[string, string]> = [
      ['deepseek-v4.1-flash', 'text'],
      ['glm-5.3-flash', 'text'],
      ['kimi-k3.1-pro', 'text'],
      ['ap-image-2.0', 'image'],
      ['ap-nano-2.1', 'image'],
      ['doubao-seedream-5.5', 'image'],
      ['Qwen-Image-2.1', 'image'],
      ['doubao-seedance-2-0-260128', 'video'],
      ['MiniMax-H3', 'video'],
      ['doubao-embedding-vision', 'embedding'],
    ];
    for (const [id, kind] of cases) {
      expect(classifyModel({ id }).kind).toBe(kind);
    }
  });

  it('classifies 3D generation models into threeD without disturbing image / video', () => {
    const cases: Array<[string, string]> = [
      ['hy3d-2.1', 'threeD'],
      ['hunyuan3d-2', 'threeD'],
      ['tripo-v2', 'threeD'],
      ['meshy-4', 'threeD'],
      ['trellis-image-large', 'threeD'],
      ['rodin-gen-1.5', 'threeD'],
      ['stable-fast-3d', 'threeD'],
      ['image-to-3d', 'threeD'],
      ['seedream-4.0', 'image'],
      ['seedance-1.0', 'video'],
      ['kling-image-to-3d', 'threeD'],
    ];
    for (const [id, kind] of cases) {
      expect(classifyModel({ id }).kind).toBe(kind);
    }
    // 上游 aipdd.kind 可能是 threeD / threed / 3d，统一归一成 threeD
    for (const kind of [
      'threeD',
      'threed',
      '3d',
      'text-to-3d',
      'image-to-3d',
    ]) {
      expect(
        classifyModel({ id: 'whatever-model', aipdd: { kind } }).kind,
      ).toBe('threeD');
    }
    // 没有可识别 kind 与 3D 名称的普通模型仍按文本模型处理
    expect(
      classifyModel({ id: 'whatever-model', aipdd: { kind: 'mystery' } }).kind,
    ).toBe('text');
  });

  it('classifies happywan as a video model without metadata', () => {
    expect(classifyModel({ id: 'happywan' }).kind).toBe('video');
    expect(classifyModel({ id: 'happywan-prime' }).kind).toBe('video');
  });

  it('marks vision models from the name even without metadata', () => {
    expect(classifyModel({ id: 'qwen3-vl-plus' }).vision).toBe(true);
    expect(classifyModel({ id: 'deepseek-v4.1-flash' }).vision).toBe(false);
  });
});

describe('classifyModel capabilities', () => {
  it('reads maxInputImages from aipdd.capabilities.media_metadata', () => {
    const model = classifyModel({
      id: 'ap-image-2.0',
      aipdd: {
        kind: 'image',
        capabilities: {
          media_metadata: {
            supportedSizes: ['1024x1024'],
            supportedQualities: ['auto'],
            supportedAspectRatios: ['1:1'],
            supportedResolutions: ['1K'],
            maxInputImages: 8,
          },
        },
      },
    });
    expect(model.capabilities).toMatchObject({ maxInputImages: 8 });
  });

  it('also reads maxInputImages from the upstream imageCapabilities block', () => {
    const model = classifyModel({
      id: 'ap-image-2.0',
      aipdd: {
        kind: 'image',
        capabilities: { imageCapabilities: { maxInputImages: 3 } },
      },
    });
    expect(model.capabilities).toMatchObject({ maxInputImages: 3 });
  });

  it('omits capabilities when nothing is declared', () => {
    expect(
      classifyModel({ id: 'ap-image-2.0', aipdd: { kind: 'image' } }),
    ).not.toHaveProperty('capabilities');
  });
});
