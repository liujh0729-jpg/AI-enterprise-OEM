import { assertBaseUrl, classifyModel } from './content-shared';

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

  it('marks vision models from the name even without metadata', () => {
    expect(classifyModel({ id: 'qwen3-vl-plus' }).vision).toBe(true);
    expect(classifyModel({ id: 'deepseek-v4.1-flash' }).vision).toBe(false);
  });
});
