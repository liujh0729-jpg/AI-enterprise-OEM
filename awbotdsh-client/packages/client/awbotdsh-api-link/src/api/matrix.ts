/**
 * 接口矩阵：媒体接口 4 操作 × 3 平台 = 12 个，外加 Google 搜索（经平台 API 广场转发），
 * 是「路径、上游字段名、列表键、评论文本字段」的唯一映射表。
 *
 * 两条付费通道（points 走平台 API 广场、awcoin 直连上游 AIPDD）**共用本表**：
 * 平台网关与上游同名同构，换通道只换 base URL 与凭据，不改解析分支。
 * 加一个平台（B 站 / 快手）只在本表增行，工具面与计费口径不动。
 * 字段与后端 `backend/src/api-plaza/api-plaza.matrix.ts` 对齐，任一侧改名都要同步另一侧。
 */
import type { MediaOperation, MediaPlatform } from './types.ts'

/** 一个接口的路由与方言：路径段、上游字段名、列表键、评论文本字段、定位方式。 */
export interface MediaRoute {
  readonly platform: MediaPlatform
  readonly operation: MediaOperation
  /** 相对路径（不含 /v1，base URL 已带）：`/media/dy/user/posts`。 */
  readonly path: string
  /** 定位方式：只认链接的平台不给 ID，只认 ID 的平台不给链接。 */
  readonly locator: 'keyword' | 'id' | 'url' | 'id_or_url'
  /** 内容 ID 的上游字段名（note_id / aweme_id），只认链接的接口为空。 */
  readonly idField: string
  /** 账号 ID 的上游字段名（user_id / sec_user_id / username）。 */
  readonly accountField: string
  /** 上游列表数据键（items / notes / aweme_list / articles / comments），详情类为空。 */
  readonly listKey: string
  /** 评论文本字段（xhs/wx 叫 content、dy 叫 text），非评论接口为空。 */
  readonly textField: string
  /** 该接口支持的上游请求字段，用于把越界参数在本地挡掉。 */
  readonly params: readonly string[]
  /** 平台口径与合规提示，随结果回给 Agent，避免把「精选评论」说成全量。 */
  readonly notices: readonly string[]
}

/** 三平台共用的计费口径（上游：每次成功查询计一次，空结果与续页各算一次）。 */
const BILLING_NOTICE = '按次计费：每次成功查询计一次，空结果与游标续页各算一次。'

const PLATFORM_LABELS: Record<MediaPlatform, string> = {
  xhs: '小红书',
  dy: '抖音',
  wx: '微信公众号',
  google: 'Google 搜索',
}

const OPERATION_LABELS: Record<MediaOperation, string> = {
  search: '关键词搜索',
  detail: '内容详情',
  account_list: '账号内容列表',
  comments: '评论',
}

function route(input: MediaRoute): MediaRoute {
  return { ...input, notices: [BILLING_NOTICE, ...input.notices] }
}

/** 12 行矩阵：`platform` + `operation` 唯一确定一条。 */
export const MEDIA_ROUTES: readonly MediaRoute[] = [
  route({
    platform: 'xhs', operation: 'search', path: '/media/xhs/search',
    locator: 'keyword', idField: '', accountField: 'user_id', listKey: 'items', textField: '',
    params: ['keyword', 'cursor'],
    notices: ['搜索结果的 note_id 可转详情，user_id 可转账号笔记列表。'],
  }),
  route({
    platform: 'xhs', operation: 'detail', path: '/media/xhs/note',
    locator: 'id_or_url', idField: 'note_id', accountField: 'user_id', listKey: '', textField: '',
    params: ['note_id', 'url', 'include_video_url'],
    notices: ['已知是视频笔记时再带 include_video_url，否则不查播放地址。'],
  }),
  route({
    platform: 'xhs', operation: 'account_list', path: '/media/xhs/user/notes',
    locator: 'id', idField: '', accountField: 'user_id', listKey: 'notes', textField: '',
    params: ['user_id', 'cursor'],
    notices: [],
  }),
  route({
    platform: 'xhs', operation: 'comments', path: '/media/xhs/comments',
    locator: 'id_or_url', idField: 'note_id', accountField: 'user_id', listKey: 'comments', textField: 'content',
    params: ['note_id', 'url', 'parent_id', 'cursor'],
    notices: ['省略 parent_id 查一级评论，传入后查该评论下的回复。'],
  }),
  route({
    platform: 'dy', operation: 'search', path: '/media/dy/search',
    locator: 'keyword', idField: '', accountField: 'sec_user_id', listKey: 'items', textField: '',
    params: ['keyword', 'cursor'],
    notices: ['列表项内嵌的作者字段叫 sec_uid，顶层叫 sec_user_id，是同一个值；再查作者作品时把它作为 account_id 传入。'],
  }),
  route({
    platform: 'dy', operation: 'detail', path: '/media/dy/post',
    locator: 'id_or_url', idField: 'aweme_id', accountField: 'sec_user_id', listKey: 'aweme_detail', textField: '',
    params: ['aweme_id', 'url'],
    notices: [],
  }),
  route({
    platform: 'dy', operation: 'account_list', path: '/media/dy/user/posts',
    locator: 'id', idField: '', accountField: 'sec_user_id', listKey: 'aweme_list', textField: '',
    params: ['sec_user_id', 'cursor'],
    notices: [],
  }),
  route({
    platform: 'dy', operation: 'comments', path: '/media/dy/comments',
    locator: 'id', idField: 'aweme_id', accountField: 'sec_user_id', listKey: 'comments', textField: 'text',
    params: ['aweme_id', 'parent_id', 'cursor'],
    notices: ['抖音评论只认 aweme_id，不支持用链接定位（三平台中唯一）。'],
  }),
  route({
    platform: 'wx', operation: 'search', path: '/media/wx/search',
    locator: 'keyword', idField: '', accountField: 'username', listKey: 'items', textField: '',
    params: ['keyword', 'type', 'cursor'],
    notices: ['type 取 article（默认）或 account；account 结果里的 username 以 gh_ 开头，可转文章列表。'],
  }),
  route({
    platform: 'wx', operation: 'detail', path: '/media/wx/article',
    locator: 'url', idField: '', accountField: 'username', listKey: '', textField: '',
    params: ['url'],
    notices: ['只认 mp.weixin.qq.com 文章链接，没有按 ID 定位的形态。'],
  }),
  route({
    platform: 'wx', operation: 'account_list', path: '/media/wx/account/articles',
    locator: 'id', idField: '', accountField: 'username', listKey: 'articles', textField: '',
    params: ['username', 'cursor'],
    notices: ['account_id 传 gh_ 开头的公众号 username。'],
  }),
  route({
    platform: 'wx', operation: 'comments', path: '/media/wx/comments',
    locator: 'url', idField: '', accountField: 'username', listKey: 'comments', textField: 'content',
    params: ['url', 'comment_id', 'parent_id', 'cursor'],
    notices: [
      '只返回精选评论，不是全量评论，向用户复述时必须这么说。',
      'comment_id 来自文章详情的 data.content.comment_id，查回复时一并传入可省一次文章读取。',
    ],
  }),

  // ---------- Google 搜索（平台 API 广场经 SerpAPI 转发） ----------
  route({
    platform: 'google', operation: 'search', path: '/google/search',
    locator: 'keyword', idField: '', accountField: '', listKey: 'organic_results', textField: '',
    params: ['q'],
    notices: ['返回 organic_results 列表，可附答案框摘要；按次计费，一次查询计一次。'],
  }),
]

/** 平台中文名，供文案与引导使用。 */
export function platformLabel(platform: MediaPlatform): string {
  return PLATFORM_LABELS[platform]
}

/** 操作中文名，供文案与调用记录使用。 */
export function operationLabel(operation: MediaOperation): string {
  return OPERATION_LABELS[operation]
}

/** 接口展示名（`小红书 · 关键词搜索`），用于调用记录与成本说明。 */
export function routeLabel(route: MediaRoute): string {
  return `${PLATFORM_LABELS[route.platform]} ${OPERATION_LABELS[route.operation]}`
}

/** 矩阵查表：非法 platform/operation 在出站前就拒。 */
export function routeOf(platform: unknown, operation: unknown): MediaRoute {
  const value = MEDIA_ROUTES.find(row => row.platform === platform && row.operation === operation)
  if (value === undefined) {
    throw new Error(`不支持的接口：platform=${String(platform)} operation=${String(operation)}；`
      + '平台取 xhs/dy/wx，操作取 search/detail/account_list/comments')
  }
  return value
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 归一参数 → 上游请求体；字段名一律取上游写法，缺参数在本地拒掉，不打上游（上游一次失败调用也可能已计费）。 */
export function buildRequestBody(route: MediaRoute, args: Record<string, unknown>): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  const id = clean(args.id)
  const url = clean(args.url)
  switch (route.operation) {
    case 'search': {
      const keyword = clean(args.keyword)
      if (!keyword) throw new Error(`${routeLabel(route)} 需要 keyword（搜索关键词）`)
      // Google 搜索模板用上游的 q；平台网关同时接受 q 与 keyword。
      payload[route.platform === 'google' ? 'q' : 'keyword'] = keyword
      if (route.platform === 'google') break
      if (route.platform === 'wx') {
        const type = clean(args.type)
        if (type && type !== 'article' && type !== 'account') {
          throw new Error('公众号搜索的 type 只接受 article 或 account')
        }
        if (type) payload.type = type
      } else if (clean(args.type)) {
        throw new Error(`${routeLabel(route)} 不支持 type，只有公众号搜索有`)
      }
      break
    }
    case 'detail': {
      applyLocator(route, { id, url }, payload)
      if (args.includeVideoUrl !== undefined && route.platform !== 'xhs') {
        throw new Error(`${routeLabel(route)} 不支持 include_video_url，只有小红书笔记详情有`)
      }
      if (route.platform === 'xhs' && args.includeVideoUrl === true) {
        // 与平台转发口径一致（字符串 'true'），保证两条通道发出的请求体完全相同。
        payload.include_video_url = 'true'
      }
      break
    }
    case 'account_list': {
      const account = clean(args.accountId) || id
      if (!account) {
        throw new Error(`${routeLabel(route)} 需要 account_id（上游字段 ${route.accountField}；`
          + '抖音取搜索结果里的 sec_uid，公众号取 gh_ 开头的 username）')
      }
      payload[route.accountField] = account
      break
    }
    case 'comments': {
      applyLocator(route, { id, url }, payload)
      const parentId = clean(args.parentId)
      if (parentId) payload.parent_id = parentId
      const commentId = clean(args.commentId)
      if (commentId && route.platform !== 'wx') {
        throw new Error(`${routeLabel(route)} 不支持 comment_id，只有公众号评论可带`)
      }
      if (commentId) payload.comment_id = commentId
      break
    }
    default: {
      throw new Error(`${routeLabel(route)} 暂未支持`)
    }
  }
  const cursor = clean(args.cursor)
  if (route.params.includes('cursor')) {
    if (cursor) payload.cursor = cursor
  } else if (cursor) {
    throw new Error(`${routeLabel(route)} 不支持 cursor 续页`)
  }
  return payload
}

/** 详情与评论的定位方言：只认链接的不给 ID（抖音评论、公众号详情/评论），只认 ID 的不给链接。 */
function applyLocator(route: MediaRoute, located: { id: string; url: string }, payload: Record<string, unknown>): void {
  if (route.locator === 'url') {
    if (!located.url) throw new Error(`${routeLabel(route)} 只认 url（内容链接），请传 url`)
    payload.url = located.url
    return
  }
  if (route.locator === 'id') {
    if (!located.id) throw new Error(`${routeLabel(route)} 只认 ${route.idField || route.accountField}，请传 id`)
    payload[route.idField] = located.id
    return
  }
  if (located.id) {
    payload[route.idField] = located.id
    return
  }
  if (located.url) {
    payload.url = located.url
    return
  }
  throw new Error(`${routeLabel(route)} 需要 ${route.idField} 或 url（二选一）`)
}

/** 列表键候选：本接口的键优先，再兜上游其它列表键，避免同一份解析代码按通道分叉。 */
const LIST_FALLBACKS = ['items', 'notes', 'aweme_list', 'articles', 'comments'] as const

/** 从 `data` 里取列表数组；详情类没有列表键时返回空数组。 */
export function itemsOf(route: MediaRoute, data: unknown): Record<string, unknown>[] {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return []
  const bag = data as Record<string, unknown>
  const keys = route.listKey ? [route.listKey, ...LIST_FALLBACKS.filter(key => key !== route.listKey)] : LIST_FALLBACKS
  for (const key of keys) {
    const value = bag[key]
    if (Array.isArray(value)) return value.filter(item => item !== null && typeof item === 'object') as Record<string, unknown>[]
  }
  return []
}

/**
 * 归一后的条目：保留上游字段，只补两个跨平台别名，让 Agent 不必记住方言。
 * `text`＝评论正文（上游叫 content 的平台补齐），`account_id`／`content_id`＝下一步可用的入参。
 */
export function normalizeItems(route: MediaRoute, data: unknown): Record<string, unknown>[] {
  return itemsOf(route, data).map((item) => {
    const next: Record<string, unknown> = { ...item }
    if (route.operation === 'comments' && next.text === undefined) {
      const content = item.content
      if (typeof content === 'string') next.text = content
    }
    const accountId = firstString(item, [route.accountField, 'sec_uid', 'sec_user_id', 'user_id', 'username'])
    if (accountId && next.account_id === undefined) next.account_id = accountId
    const contentId = firstString(item, [route.idField, 'note_id', 'aweme_id', 'id'])
    if (contentId && next.content_id === undefined) next.content_id = contentId
    return next
  })
}

function firstString(item: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = item[key]
    if (typeof value === 'string' && value.trim()) return value
  }
  return ''
}

/** 返回条数：只用于「空结果」判定与成本说明，计费恒按次。 */
export function countItems(route: MediaRoute, data: unknown): number {
  const listed = itemsOf(route, data)
  if (listed.length > 0) return listed.length
  if (route.operation === 'detail') {
    return data !== null && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length > 0 ? 1 : 0
  }
  return 0
}
