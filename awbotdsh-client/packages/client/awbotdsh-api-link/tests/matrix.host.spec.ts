/**
 * 参数映射表断言：12 个接口的路径与上游字段名逐条钉住。
 * 这些字段名直接决定扣费请求能不能打对，改表必须同步改这里。
 */
import { describe, expect, it } from 'vitest'
import { buildRequestBody, countItems, MEDIA_ROUTES, normalizeItems, routeOf } from '../src/media-api/catalog.ts'

const paths = MEDIA_ROUTES.map(route => `${route.platform}/${route.operation}=${route.path}`).sort()

describe('media route table', () => {
  it('covers the 4 x 3 matrix plus Google search with the upstream paths, not a naive operation substitution', () => {
    expect(paths).toEqual([
      'dy/account_list=/media/dy/user/posts',
      'dy/comments=/media/dy/comments',
      'dy/detail=/media/dy/post',
      'dy/search=/media/dy/search',
      'google/search=/google/search',
      'wx/account_list=/media/wx/account/articles',
      'wx/comments=/media/wx/comments',
      'wx/detail=/media/wx/article',
      'wx/search=/media/wx/search',
      'xhs/account_list=/media/xhs/user/notes',
      'xhs/comments=/media/xhs/comments',
      'xhs/detail=/media/xhs/note',
      'xhs/search=/media/xhs/search',
    ])
  })

  it('rejects an unknown platform or operation before any request', () => {
    expect(() => routeOf('bili', 'search')).toThrow('不支持的接口')
    expect(() => routeOf('xhs', 'likes')).toThrow('不支持的接口')
  })
})

describe('normalized arguments to upstream fields', () => {
  it.each([
    ['xhs', 'search', { keyword: ' 夏日穿搭 ' }, { keyword: '夏日穿搭' }],
    ['dy', 'search', { keyword: '海边日落' }, { keyword: '海边日落' }],
    ['wx', 'search', { keyword: 'AI 周报', type: 'account' }, { keyword: 'AI 周报', type: 'account' }],
    ['xhs', 'detail', { id: 'note-1' }, { note_id: 'note-1' }],
    ['xhs', 'detail', { url: 'https://xhslink.com/a' }, { url: 'https://xhslink.com/a' }],
    ['dy', 'detail', { id: '7123' }, { aweme_id: '7123' }],
    ['wx', 'detail', { url: 'https://mp.weixin.qq.com/s/abc' }, { url: 'https://mp.weixin.qq.com/s/abc' }],
    ['xhs', 'account_list', { accountId: 'user-9' }, { user_id: 'user-9' }],
    ['dy', 'account_list', { accountId: 'MS4wLjAB' }, { sec_user_id: 'MS4wLjAB' }],
    ['wx', 'account_list', { accountId: 'gh_1234567890ab' }, { username: 'gh_1234567890ab' }],
    ['xhs', 'comments', { id: 'note-1', parentId: 'c-1' }, { note_id: 'note-1', parent_id: 'c-1' }],
    ['dy', 'comments', { id: '7123', cursor: 'next-1' }, { aweme_id: '7123', cursor: 'next-1' }],
    ['wx', 'comments', { url: 'https://mp.weixin.qq.com/s/abc', commentId: '6789' }, { url: 'https://mp.weixin.qq.com/s/abc', comment_id: '6789' }],
  ] as const)('%s/%s maps %j', (platform, operation, args, expected) => {
    expect(buildRequestBody(routeOf(platform, operation), args)).toEqual(expected)
  })

  it('keeps id ahead of url when both arrive, matching the upstream one-of-two contract', () => {
    expect(buildRequestBody(routeOf('xhs', 'detail'), { id: 'note-1', url: 'https://xhslink.com/a' })).toEqual({ note_id: 'note-1' })
  })

  it('bills nothing on a video-note detail request that omits include_video_url', () => {
    expect(buildRequestBody(routeOf('xhs', 'detail'), { id: 'note-1', includeVideoUrl: false })).toEqual({ note_id: 'note-1' })
    expect(buildRequestBody(routeOf('xhs', 'detail'), { id: 'note-1', includeVideoUrl: true })).toEqual({ note_id: 'note-1', include_video_url: 'true' })
  })

  it('accepts a url only where the upstream does: WeChat detail and comments reject an id', () => {
    expect(() => buildRequestBody(routeOf('wx', 'detail'), { id: 'nope' })).toThrow('只认 url')
    expect(() => buildRequestBody(routeOf('wx', 'comments'), { id: 'nope' })).toThrow('只认 url')
  })

  it('accepts an id only where the upstream does: Douyin comments reject a url', () => {
    expect(() => buildRequestBody(routeOf('dy', 'comments'), { url: 'https://v.douyin.com/x' })).toThrow('只认 aweme_id')
    expect(() => buildRequestBody(routeOf('dy', 'detail'), {})).toThrow('需要 aweme_id 或 url')
  })

  it('rejects dialect fields that belong to another platform', () => {
    expect(() => buildRequestBody(routeOf('xhs', 'search'), { keyword: 'a', type: 'account' })).toThrow('不支持 type')
    expect(() => buildRequestBody(routeOf('xhs', 'detail'), { id: 'a', includeVideoUrl: true, url: '' })).not.toThrow()
    expect(() => buildRequestBody(routeOf('dy', 'detail'), { id: 'a', includeVideoUrl: true })).toThrow('不支持 include_video_url')
    expect(() => buildRequestBody(routeOf('xhs', 'comments'), { id: 'a', commentId: 'c' })).toThrow('不支持 comment_id')
    expect(() => buildRequestBody(routeOf('xhs', 'detail'), { id: 'a', cursor: 'c' })).toThrow('不支持 cursor 续页')
  })

  it('refuses an empty locator so the request never leaves the machine', () => {
    expect(() => buildRequestBody(routeOf('xhs', 'search'), {})).toThrow('需要 keyword')
    expect(() => buildRequestBody(routeOf('dy', 'account_list'), {})).toThrow('需要 account_id')
    expect(() => buildRequestBody(routeOf('wx', 'account_list'), {})).toThrow('需要 account_id')
  })
})

describe('response reading across the three dialects', () => {
  it('reads each platform list key with one parser', () => {
    const data = { items: [{ note_id: 'a' }], notes: [{ note_id: 'b' }], aweme_list: [{ aweme_id: 'c' }], articles: [{ id: 'd' }], comments: [{ cid: 'e' }] }
    expect(countItems(routeOf('xhs', 'search'), data)).toBe(1)
    expect(countItems(routeOf('xhs', 'account_list'), data)).toBe(1)
    expect(countItems(routeOf('dy', 'account_list'), data)).toBe(1)
    expect(countItems(routeOf('wx', 'account_list'), data)).toBe(1)
    expect(countItems(routeOf('xhs', 'comments'), data)).toBe(1)
  })

  it('counts a detail payload as one item and an empty object as none', () => {
    expect(countItems(routeOf('xhs', 'detail'), { title: 'hi' })).toBe(1)
    expect(countItems(routeOf('xhs', 'detail'), {})).toBe(0)
    expect(countItems(routeOf('dy', 'search'), { items: [] })).toBe(0)
  })

  it('normalizes the Douyin author id so sec_uid feeds account_id', () => {
    const route = routeOf('dy', 'search')
    expect(normalizeItems(route, { items: [{ aweme_id: '7123', author: null, sec_uid: 'MS4wLjAB' }] })).toEqual([
      { aweme_id: '7123', author: null, sec_uid: 'MS4wLjAB', account_id: 'MS4wLjAB', content_id: '7123' },
    ])
  })

  it('gives every comment row a text field while keeping the upstream content field', () => {
    const xhs = normalizeItems(routeOf('xhs', 'comments'), { comments: [{ content: '写得真好' }] })
    expect(xhs).toEqual([{ content: '写得真好', text: '写得真好' }])
    const dy = normalizeItems(routeOf('dy', 'comments'), { comments: [{ text: '前排' }] })
    expect(dy[0]).toMatchObject({ text: '前排' })
    const wx = normalizeItems(routeOf('wx', 'comments'), { comments: [{ content: '精选一条' }] })
    expect(wx[0]).toMatchObject({ content: '精选一条', text: '精选一条' })
  })
})
