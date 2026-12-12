import { BusinessException } from '../common/business.exception';
import { ErrorCode } from '../common/error-code';
import { text } from '../common/api';

/**
 * 新媒体接口矩阵：4 操作 × 3 平台，是「目录种子、参数映射、结果计数」的唯一事实源。
 *
 * 上游 12 个接口严格同构，方言只有三处（定位方式、列表数据键、账号字段名），
 * 全部集中在本表：加一个平台只增行，不改调用链路与计费。
 * 字段与上游文档一致（`https://app.aipdd.work/docs/openai/media-*`），
 * 本站对外网关 `/v1/media/**` 与上游同名同构，客户端换 base 与 Key 即可平迁。
 */

export type ApPlatform = 'xhs' | 'dy' | 'wx' | 'google';
export type ApOperation = 'search' | 'detail' | 'account_list' | 'comments';
export type ApLocator = 'keyword' | 'id' | 'url' | 'id_or_url';
/** 上游请求方法：媒体接口一律 POST（JSON 体），Google 搜索是 GET（查询串）。 */
export type ApMethod = 'GET' | 'POST';
/** 凭据放在哪里：媒体接口用 Authorization 头，SerpAPI 用查询串 api_key。 */
export type ApCredentialPlacement = 'header' | 'query';

export type MatrixRow = {
  platform: ApPlatform;
  operation: ApOperation;
  /** 模板键 `<platform>:<operation>`：目录唯一性与客户端发现都用它 */
  templateKey: string;
  /** 上游请求方法 */
  method: ApMethod;
  /** 凭据位置：header＝Authorization Bearer；query＝把 Key 拼进查询串 api_key */
  credential: ApCredentialPlacement;
  /** 目录展示名（种子进 api_catalog.name，管理员可改） */
  name: string;
  summary: string;
  docUrl: string;
  tags: string[];
  /** 该接口靠什么定位内容：关键词 / ID / 链接 */
  locator: ApLocator;
  /** 上游 ID 字段名（note_id / aweme_id / sec_user_id / username） */
  idField: string;
  /** 上游列表数据键（items / notes / aweme_list / articles / comments），详情类为空 */
  listKey: string;
  /** 上游路径（相对 credentials.baseUrl，base 已含 /v1，此处不得再带） */
  upstreamPath: string;
  /** 上游支持的请求字段（驱动试用表单与接入示例） */
  params: string[];
  /** 平台口径与合规提示，直接展示给用户 */
  notices: string[];
};

/** 三平台共用的计费口径提示（上游：每次成功查询计一次，空结果与续页各算一次）。 */
const BILLING_NOTICE =
  '按次计费：每次成功查询计一次，空结果与游标续页各算一次，翻页不会免费。';

const PLATFORM_NAMES: Record<ApPlatform, string> = {
  xhs: '小红书',
  dy: '抖音',
  wx: '微信公众号',
  google: 'Google 搜索',
};

const PLATFORM_TAGS: Record<ApPlatform, string> = {
  xhs: '小红书',
  dy: '抖音',
  wx: '公众号',
  google: 'Google',
};

function row(
  input: Omit<
    MatrixRow,
    'platform' | 'templateKey' | 'method' | 'credential'
  > & {
    platform: ApPlatform;
    method?: ApMethod;
    credential?: ApCredentialPlacement;
  },
): MatrixRow {
  return {
    ...input,
    templateKey: `${input.platform}:${input.operation}`,
    method: input.method ?? 'POST',
    credential: input.credential ?? 'header',
    tags: [PLATFORM_TAGS[input.platform], ...input.tags],
    notices: [BILLING_NOTICE, ...input.notices],
  };
}

export const MEDIA_MATRIX: MatrixRow[] = [
  // ---------- 小红书 ----------
  row({
    platform: 'xhs',
    operation: 'search',
    name: '小红书笔记搜索',
    summary: '按关键词搜索小红书公开笔记，返回笔记 ID 与标题，可续页。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-xhs-search/',
    tags: ['搜索'],
    locator: 'keyword',
    idField: '',
    listKey: 'items',
    upstreamPath: '/media/xhs/search',
    params: ['keyword', 'cursor'],
    notices: ['搜索结果的 note_id 可转详情，user_id 可转账号笔记列表。'],
  }),
  row({
    platform: 'xhs',
    operation: 'detail',
    name: '小红书笔记详情',
    summary: '按笔记 ID 或链接读取单篇笔记正文与元信息。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-xhs-note/',
    tags: ['详情'],
    locator: 'id_or_url',
    idField: 'note_id',
    listKey: '',
    upstreamPath: '/media/xhs/note',
    params: ['note_id', 'url', 'include_video_url'],
    notices: ['已知是视频笔记时再带 include_video_url，否则不查播放地址。'],
  }),
  row({
    platform: 'xhs',
    operation: 'account_list',
    name: '小红书博主笔记列表',
    summary: '按博主 user_id 拉取该博主发布的笔记，可续页。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-xhs-user-notes/',
    tags: ['账号内容'],
    locator: 'id',
    idField: 'user_id',
    listKey: 'notes',
    upstreamPath: '/media/xhs/user/notes',
    params: ['user_id', 'cursor'],
    notices: [],
  }),
  row({
    platform: 'xhs',
    operation: 'comments',
    name: '小红书评论',
    summary: '按笔记 ID 或链接读取评论，带 parent_id 查楼中楼。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-xhs-comments/',
    tags: ['评论'],
    locator: 'id_or_url',
    idField: 'note_id',
    listKey: 'comments',
    upstreamPath: '/media/xhs/comments',
    params: ['note_id', 'url', 'parent_id', 'cursor'],
    notices: ['省略 parent_id 查一级评论，传入后查该评论下的回复。'],
  }),

  // ---------- 抖音 ----------
  row({
    platform: 'dy',
    operation: 'search',
    name: '抖音视频搜索',
    summary:
      '按关键词搜索抖音公开作品，返回 aweme_id 与作者 sec_user_id，可续页。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-dy-search/',
    tags: ['搜索'],
    locator: 'keyword',
    idField: '',
    listKey: 'items',
    upstreamPath: '/media/dy/search',
    params: ['keyword', 'cursor'],
    notices: [
      '列表项内嵌的作者字段叫 sec_uid，顶层叫 sec_user_id，是同一个值。',
    ],
  }),
  row({
    platform: 'dy',
    operation: 'detail',
    name: '抖音作品详情',
    summary: '按 aweme_id 或分享链接读取单个作品详情。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-dy-post/',
    tags: ['详情'],
    locator: 'id_or_url',
    idField: 'aweme_id',
    listKey: 'aweme_detail',
    upstreamPath: '/media/dy/post',
    params: ['aweme_id', 'url'],
    notices: [],
  }),
  row({
    platform: 'dy',
    operation: 'account_list',
    name: '抖音作者作品列表',
    summary: '按作者 sec_user_id 拉取其发布的作品，可续页。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-dy-user-posts/',
    tags: ['账号内容'],
    locator: 'id',
    idField: 'sec_user_id',
    listKey: 'aweme_list',
    upstreamPath: '/media/dy/user/posts',
    params: ['sec_user_id', 'cursor'],
    notices: [],
  }),
  row({
    platform: 'dy',
    operation: 'comments',
    name: '抖音评论',
    summary: '按 aweme_id 读取作品评论，带 parent_id 查楼中楼。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-dy-comments/',
    tags: ['评论'],
    locator: 'id',
    idField: 'aweme_id',
    listKey: 'comments',
    upstreamPath: '/media/dy/comments',
    params: ['aweme_id', 'parent_id', 'cursor'],
    notices: ['抖音评论只认 aweme_id，不支持用链接定位（三平台中唯一）。'],
  }),

  // ---------- 微信公众号 ----------
  row({
    platform: 'wx',
    operation: 'search',
    name: '公众号搜索',
    summary: '按关键词搜索公众号文章或公众号账号，可续页。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-wx-search/',
    tags: ['搜索'],
    locator: 'keyword',
    idField: '',
    listKey: 'items',
    upstreamPath: '/media/wx/search',
    params: ['keyword', 'type', 'cursor'],
    notices: [
      'type 取 article（默认）或 account；account 结果里的 username 以 gh_ 开头，可转文章列表。',
    ],
  }),
  row({
    platform: 'wx',
    operation: 'detail',
    name: '公众号文章详情',
    summary: '按文章链接读取公众号文章正文与元信息。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-wx-article/',
    tags: ['详情'],
    locator: 'url',
    idField: '',
    listKey: '',
    upstreamPath: '/media/wx/article',
    params: ['url'],
    notices: ['只认 mp.weixin.qq.com 文章链接，没有按 ID 定位的形态。'],
  }),
  row({
    platform: 'wx',
    operation: 'account_list',
    name: '公众号文章列表',
    summary: '按公众号 username（gh_ 开头）拉取其文章，可续页。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-wx-account-articles/',
    tags: ['账号内容'],
    locator: 'id',
    idField: 'username',
    listKey: 'articles',
    upstreamPath: '/media/wx/account/articles',
    params: ['username', 'cursor'],
    notices: [],
  }),
  row({
    platform: 'wx',
    operation: 'comments',
    name: '公众号精选评论',
    summary: '按文章链接读取公众号精选评论，带 parent_id 查回复。',
    docUrl: 'https://app.aipdd.work/docs/openai/media-wx-comments/',
    tags: ['评论'],
    locator: 'url',
    idField: '',
    listKey: 'comments',
    upstreamPath: '/media/wx/comments',
    params: ['url', 'comment_id', 'parent_id', 'cursor'],
    notices: [
      '只返回精选评论，不是全量评论，展示与统计口径都要按这个说明。',
      'comment_id 来自文章详情的 data.content.comment_id，查回复时一并传入可省一次文章读取。',
    ],
  }),

  // ---------- Google 搜索（SerpAPI） ----------
  row({
    platform: 'google',
    operation: 'search',
    name: 'Google 网页搜索',
    summary: '按关键词搜索 Google 网页结果，返回标题、链接与摘要，可附答案框。',
    docUrl: 'https://serpapi.com/search-api',
    tags: ['搜索'],
    locator: 'keyword',
    idField: '',
    listKey: 'organic_results',
    upstreamPath: '',
    method: 'GET',
    credential: 'query',
    params: ['q', 'num', 'hl'],
    notices: [
      'num 取 1–20，默认 10；结果来自 organic_results，答案框/知识面板摘要单独给出。',
      'Google 搜索按次计费，与其它接口相同：一次查询计一次。',
    ],
  }),
];

export const AP_OPERATIONS: ApOperation[] = [
  'search',
  'detail',
  'account_list',
  'comments',
];

export const AP_PLATFORM_LABELS: Record<ApPlatform, string> = PLATFORM_NAMES;

export const AP_OPERATION_LABELS: Record<ApOperation, string> = {
  search: '关键词搜索',
  detail: '内容详情',
  account_list: '账号内容列表',
  comments: '评论',
};

/** 矩阵行查找：目录行的 platform + operation 唯一确定一条。 */
export function matrixOf(
  platform: string,
  operation: string,
): MatrixRow | undefined {
  return MEDIA_MATRIX.find(
    (item) => item.platform === platform && item.operation === operation,
  );
}

export type TrialInput = {
  keyword: string;
  id: string;
  url: string;
  parentId: string;
  commentId: string;
  type: string;
  cursor: string;
  includeVideoUrl: boolean;
};

function requireValue(value: string, label: string): string {
  const trimmed = String(value || '').trim();
  if (!trimmed) {
    throw new BusinessException(ErrorCode.BAD_REQUEST, `${label}不能为空`);
  }
  return trimmed;
}

/**
 * 归一入参 → 上游请求体。缺参数在这里就拒，不打上游（上游一次失败调用也可能已计费）。
 * 字段名一律取上游写法，平台不做二次封装，保证对外契约与上游一字不差。
 */
export function buildUpstreamPayload(
  item: MatrixRow,
  input: TrialInput,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  // Google 搜索（SerpAPI）是唯一走查询串的模板：参数名与上游一致（q/num/hl），不走媒体方言。
  if (item.platform === 'google') {
    payload.q = requireValue(input.keyword, '搜索关键词');
    payload.num = '10';
    payload.hl = 'zh-cn';
    return payload;
  }
  switch (item.operation) {
    case 'search': {
      payload.keyword = requireValue(input.keyword, '搜索关键词');
      if (input.type) {
        if (item.platform !== 'wx') {
          throw new BusinessException(
            ErrorCode.BAD_REQUEST,
            '只有微信公众号搜索支持 type',
          );
        }
        payload.type = input.type;
      }
      break;
    }
    case 'detail': {
      applyLocator(item, input, payload);
      if (input.includeVideoUrl && item.platform !== 'xhs') {
        throw new BusinessException(
          ErrorCode.BAD_REQUEST,
          '只有小红书笔记详情支持 include_video_url',
        );
      }
      if (item.platform === 'xhs' && input.includeVideoUrl) {
        payload.include_video_url = true;
      }
      break;
    }
    case 'account_list': {
      const accountId = requireValue(input.id, '账号 ID');
      payload[item.idField] = accountId;
      break;
    }
    case 'comments': {
      applyLocator(item, input, payload);
      if (input.parentId) payload.parent_id = input.parentId.trim();
      if (input.commentId) {
        if (item.platform !== 'wx') {
          throw new BusinessException(
            ErrorCode.BAD_REQUEST,
            '只有公众号评论支持 comment_id',
          );
        }
        payload.comment_id = input.commentId.trim();
      }
      break;
    }
    default: {
      throw new BusinessException(
        ErrorCode.BAD_REQUEST,
        `不支持的操作：${String(item.operation)}`,
      );
    }
  }
  // 续页：沿用原查询参数，只把上一页的 next_cursor 原样带上
  if (input.cursor) payload.cursor = input.cursor.trim();
  return payload;
}

/** 详情与评论的定位方式按平台方言：只认链接的不给 ID，只认 ID 的不给链接。 */
function applyLocator(
  item: MatrixRow,
  input: TrialInput,
  payload: Record<string, unknown>,
): void {
  const id = text(input.id).trim();
  const url = text(input.url).trim();
  if (item.locator === 'url') {
    payload.url = requireValue(url, '内容链接');
    return;
  }
  if (item.locator === 'id') {
    payload[item.idField] = requireValue(id, item.idField);
    return;
  }
  if (id) {
    payload[item.idField] = id;
    return;
  }
  if (url) {
    payload.url = url;
    return;
  }
  throw new BusinessException(
    ErrorCode.BAD_REQUEST,
    `请提供 ${item.idField} 或内容链接（二选一）`,
  );
}

/**
 * 返回条数：仅用于「空结果」判定与成本审计，计费恒按次。
 * 详情类没有列表键时，data 有内容就算 1 条。
 */
export function countItems(parsed: unknown, item: MatrixRow): number {
  // Google 搜索（SerpAPI）不套本站 data 信封，列表直接在顶层 organic_results。
  if (item.platform === 'google') {
    const results = (parsed as { organic_results?: unknown } | null)
      ?.organic_results;
    return Array.isArray(results) ? results.length : 0;
  }
  const data = (parsed as { data?: unknown } | null)?.data;
  if (!data || typeof data !== 'object') return 0;
  const bag = data as Record<string, unknown>;
  const named = item.listKey ? bag[item.listKey] : undefined;
  if (Array.isArray(named)) return named.length;
  const items = bag.items;
  if (Array.isArray(items)) return items.length;
  return Object.keys(bag).length > 0 ? 1 : 0;
}

/** 上游游标：只在字符串时采用，原样回传给下一页。 */
export function nextCursorOf(parsed: unknown): string {
  const value = (parsed as { next_cursor?: unknown } | null)?.next_cursor;
  return typeof value === 'string' ? value : '';
}

/** 上游 request_id（也可能在响应头 X-Request-ID 上，由调用方补齐）。 */
export function requestIdOf(parsed: unknown): string {
  const value = (parsed as { request_id?: unknown } | null)?.request_id;
  return typeof value === 'string' ? value : '';
}

/**
 * 本站对外路径：与上游同名同构，统一在这里加 `/v1` 前缀。
 *
 * 上游路径不带前缀是因为凭据里的 baseUrl 已经含 `/v1`；两处各加一次就会变成
 * `/v1/v1/...`，上游回 404。公开面与转发面因此必须共用同一个拼接函数。
 */
export function publicPathOf(upstreamPath: string): string {
  if (!upstreamPath) return '';
  if (upstreamPath.startsWith('/v1/')) return upstreamPath;
  const suffix = upstreamPath.startsWith('/')
    ? upstreamPath
    : `/${upstreamPath}`;
  return `/v1${suffix}`;
}

/**
 * 目录行的对外路径。Google 搜索的上游路径是 SerpAPI 的 `/search.json`，
 * 直接镜像会得到与上游无关的 `/v1/search.json`，所以统一用 `/v1/<platform>/<operation>`
 * （`/v1/google/search`）；其余接口保持与上游同名同构。
 */
export function publicPathOfRow(row: {
  platform: string;
  operation: string;
  upstreamPath: string;
}): string {
  if (row.platform === 'google') return `/v1/${row.platform}/${row.operation}`;
  return publicPathOf(row.upstreamPath);
}
