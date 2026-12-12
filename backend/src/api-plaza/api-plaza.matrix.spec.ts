import {
  MEDIA_MATRIX,
  buildUpstreamPayload,
  publicPathOf,
  countItems,
  matrixOf,
  nextCursorOf,
  publicPathOfRow,
  type TrialInput,
} from './api-plaza.matrix';

function input(over: Partial<TrialInput> = {}): TrialInput {
  return {
    keyword: '',
    id: '',
    url: '',
    parentId: '',
    commentId: '',
    type: '',
    cursor: '',
    includeVideoUrl: false,
    ...over,
  };
}

function payload(
  platform: string,
  operation: string,
  over: Partial<TrialInput> = {},
) {
  const item = matrixOf(platform, operation);
  if (!item) throw new Error(`矩阵缺少 ${platform}/${operation}`);
  return buildUpstreamPayload(item, input(over));
}

describe('新媒体接口矩阵', () => {
  it('覆盖 4 操作 × 3 平台 + Google 搜索，路径与上游一致', () => {
    expect(MEDIA_MATRIX).toHaveLength(13);
    expect(
      MEDIA_MATRIX.filter((row) => row.platform !== 'google'),
    ).toHaveLength(12);
    // 模板键唯一：每个接口只能添加一次。
    expect(new Set(MEDIA_MATRIX.map((row) => row.templateKey)).size).toBe(13);
    expect(
      new Set(
        MEDIA_MATRIX.filter((row) => row.upstreamPath).map(
          (row) => row.upstreamPath,
        ),
      ).size,
    ).toBe(12);
    // 上游路径相对 baseUrl（已含 /v1），所以这里不带前缀；对外路径见 publicPathOf。
    expect(matrixOf('xhs', 'search')?.upstreamPath).toBe('/media/xhs/search');
    expect(matrixOf('xhs', 'detail')?.upstreamPath).toBe('/media/xhs/note');
    expect(matrixOf('xhs', 'account_list')?.upstreamPath).toBe(
      '/media/xhs/user/notes',
    );
    expect(matrixOf('dy', 'detail')?.upstreamPath).toBe('/media/dy/post');
    expect(matrixOf('dy', 'account_list')?.upstreamPath).toBe(
      '/media/dy/user/posts',
    );
    expect(matrixOf('wx', 'detail')?.upstreamPath).toBe('/media/wx/article');
    expect(matrixOf('wx', 'account_list')?.upstreamPath).toBe(
      '/media/wx/account/articles',
    );
  });

  it('上游路径不带 /v1：凭据里的 baseUrl 已含前缀，两处各加一次会变成 /v1/v1 而 404', () => {
    for (const item of MEDIA_MATRIX) {
      if (item.platform === 'google') continue;
      expect(item.upstreamPath.startsWith('/v1')).toBe(false);
      expect(item.upstreamPath.startsWith('/media/')).toBe(true);
    }
  });

  it('Google 搜索是 GET + 查询串鉴权，对外路径为 /v1/google/search', () => {
    const google = matrixOf('google', 'search');
    expect(google?.templateKey).toBe('google:search');
    expect(google?.method).toBe('GET');
    expect(google?.credential).toBe('query');
    expect(
      publicPathOfRow({
        platform: 'google',
        operation: 'search',
        upstreamPath: '',
      }),
    ).toBe('/v1/google/search');
    // 媒体接口仍与上游同名同构。
    expect(
      publicPathOfRow({
        platform: 'xhs',
        operation: 'search',
        upstreamPath: '/media/xhs/search',
      }),
    ).toBe('/v1/media/xhs/search');
  });

  it('Google 搜索生成 SerpAPI 查询参数并统计 organic_results', () => {
    const item = matrixOf('google', 'search')!;
    expect(
      buildUpstreamPayload(item, input({ keyword: ' 周末徒步 ' })),
    ).toEqual({ q: '周末徒步', num: '10', hl: 'zh-cn' });
    expect(() => buildUpstreamPayload(item, input())).toThrow();
    expect(countItems({ organic_results: [1, 2, 3] }, item)).toBe(3);
    expect(countItems({ organic_results: [] }, item)).toBe(0);
    expect(countItems({}, item)).toBe(0);
  });

  it('对外路径统一补 /v1，且对已带前缀的值不重复补', () => {
    expect(publicPathOf('/media/xhs/search')).toBe('/v1/media/xhs/search');
    expect(publicPathOf('/v1/media/xhs/search')).toBe('/v1/media/xhs/search');
    expect(publicPathOf('media/dy/post')).toBe('/v1/media/dy/post');
    expect(publicPathOf('')).toBe('');
  });

  it('每个接口都带「按次计费、空结果与续页各算一次」的口径提示', () => {
    for (const item of MEDIA_MATRIX) {
      expect(item.notices[0]).toContain('按次计费');
      expect(item.notices[0]).toContain('续页');
    }
  });
});

describe('归一入参 → 上游请求体（方言映射）', () => {
  it('搜索只带关键词，公众号额外带 type', () => {
    expect(payload('xhs', 'search', { keyword: ' 周末徒步 ' })).toEqual({
      keyword: '周末徒步',
    });
    expect(payload('wx', 'search', { keyword: 'AI', type: 'account' })).toEqual(
      {
        keyword: 'AI',
        type: 'account',
      },
    );
  });

  it('非公众号搜索拒绝 type，避免把参数发给不认识它的上游', () => {
    expect(() =>
      payload('xhs', 'search', { keyword: 'a', type: 'account' }),
    ).toThrow();
  });

  it('小红书详情按 note_id 或 url 二选一', () => {
    expect(payload('xhs', 'detail', { id: 'n-1' })).toEqual({ note_id: 'n-1' });
    expect(payload('xhs', 'detail', { url: 'https://xhslink.com/a' })).toEqual({
      url: 'https://xhslink.com/a',
    });
    expect(
      payload('xhs', 'detail', { id: 'n-1', includeVideoUrl: true }),
    ).toEqual({
      note_id: 'n-1',
      include_video_url: true,
    });
  });

  it('公众号只认链接，抖音评论只认 ID', () => {
    expect(() => payload('wx', 'detail', { id: 'x' })).toThrow();
    expect(() => payload('wx', 'comments')).toThrow();
    expect(() =>
      payload('dy', 'comments', { url: 'https://v.douyin.com/x' }),
    ).toThrow();
    expect(payload('dy', 'comments', { id: '7123' })).toEqual({
      aweme_id: '7123',
    });
  });

  it('账号列表用各平台自己的账号字段名', () => {
    expect(payload('xhs', 'account_list', { id: 'user-9' })).toEqual({
      user_id: 'user-9',
    });
    expect(payload('dy', 'account_list', { id: 'MS4wLjAB' })).toEqual({
      sec_user_id: 'MS4wLjAB',
    });
    expect(payload('wx', 'account_list', { id: 'gh_1234567890ab' })).toEqual({
      username: 'gh_1234567890ab',
    });
  });

  it('评论的 parent_id 通用，comment_id 只对公众号开放', () => {
    expect(payload('xhs', 'comments', { id: 'n-1', parentId: 'c-1' })).toEqual({
      note_id: 'n-1',
      parent_id: 'c-1',
    });
    expect(
      payload('wx', 'comments', {
        url: 'https://mp.weixin.qq.com/s/a',
        commentId: '6789',
      }),
    ).toEqual({
      url: 'https://mp.weixin.qq.com/s/a',
      comment_id: '6789',
    });
    expect(() =>
      payload('xhs', 'comments', { id: 'n-1', commentId: 'c' }),
    ).toThrow();
  });

  it('续页原样带上游返回的游标，其它参数保持不变', () => {
    expect(
      payload('dy', 'search', { keyword: '海边日落', cursor: 'next-1' }),
    ).toEqual({
      keyword: '海边日落',
      cursor: 'next-1',
    });
  });

  it('缺定位参数时本地就拒，绝不带着空请求打上游（上游失败也可能已扣费）', () => {
    expect(() => payload('xhs', 'search')).toThrow();
    expect(() => payload('xhs', 'detail')).toThrow();
    expect(() => payload('dy', 'account_list')).toThrow();
  });
});

describe('结果计量与游标', () => {
  it('按各平台的列表键取条数', () => {
    expect(
      countItems({ data: { items: [1, 2] } }, matrixOf('xhs', 'search')!),
    ).toBe(2);
    expect(
      countItems({ data: { notes: [1] } }, matrixOf('xhs', 'account_list')!),
    ).toBe(1);
    expect(
      countItems(
        { data: { aweme_list: [1, 2, 3] } },
        matrixOf('dy', 'account_list')!,
      ),
    ).toBe(3);
    expect(
      countItems({ data: { articles: [1] } }, matrixOf('wx', 'account_list')!),
    ).toBe(1);
    expect(
      countItems({ data: { comments: [] } }, matrixOf('dy', 'comments')!),
    ).toBe(0);
  });

  it('详情类没有列表键：有内容算 1 条，空对象算 0 条', () => {
    expect(
      countItems(
        { data: { note_id: 'n-1', title: 'a' } },
        matrixOf('xhs', 'detail')!,
      ),
    ).toBe(1);
    expect(countItems({ data: {} }, matrixOf('xhs', 'detail')!)).toBe(0);
    expect(countItems({}, matrixOf('xhs', 'detail')!)).toBe(0);
    expect(countItems(null, matrixOf('xhs', 'detail')!)).toBe(0);
  });

  it('空结果仍是 0 条但照样计一次费（口径由计费层保证，这里只如实报数）', () => {
    const parsed = { request_id: 'r-1', data: { items: [] } };
    expect(countItems(parsed, matrixOf('xhs', 'search')!)).toBe(0);
    expect(nextCursorOf(parsed)).toBe('');
  });

  it('游标只在字符串时采用，原样回传', () => {
    expect(nextCursorOf({ next_cursor: 'cursor-2' })).toBe('cursor-2');
    expect(nextCursorOf({ next_cursor: 12 })).toBe('');
    expect(nextCursorOf(null)).toBe('');
  });
});
