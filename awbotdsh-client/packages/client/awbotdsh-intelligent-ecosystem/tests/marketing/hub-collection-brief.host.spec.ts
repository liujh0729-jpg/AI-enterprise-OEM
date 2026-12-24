import { describe, expect, it } from 'vitest'
import {
  canContinueSession, decidePageType, disposeError, ERROR_DISPOSITIONS, HOT_FIELDS, inspectLink,
  matchIntent, nextStepAdvice, PLATFORM_LABELS, quoteCollect, settleCollect, SHOP_FIELDS,
} from '../../src/awb-marketing/hub/hub-collection-brief.ts'

describe('链接预检', () => {
  it('识别平台与形态', () => {
    expect(inspectLink('https://www.kuaishou.com/short-video/abc123')).toMatchObject({ platform: 'kuaishou', kind: 'work', id: 'abc123' })
    expect(inspectLink('https://www.kuaishou.com/profile/user1')).toMatchObject({ kind: 'profile', id: 'user1' })
    expect(inspectLink('https://v.kuaishou.com/XyZ')).toMatchObject({ kind: 'short' })
    expect(inspectLink('https://weibo.com/u/6105713761')).toMatchObject({ platform: 'weibo', kind: 'profile' })
    expect(inspectLink('https://www.douyin.com/video/731')).toMatchObject({ platform: 'douyin', kind: 'work' })
  })

  it('小红薯笔记缺 xsec_token 时报出', () => {
    const info = inspectLink('https://www.xiaohongshu.com/explore/6a1b')
    expect(info.needsToken).toBe(true)
    expect(info.issues.join('')).toContain('xsec_token')
    expect(inspectLink('https://www.xiaohongshu.com/explore/6a1b?xsec_token=AB').needsToken).toBe(false)
  })

  it('不支持的平台、坏链接与未知形态都给出可行动提示', () => {
    expect(inspectLink('https://example.com/a').issues[0]).toBe('暂不支持这个平台的链接')
    expect(inspectLink('not a url').issues[0]).toContain('无法解析')
    expect(inspectLink('ftp://www.kuaishou.com/x').issues).toContain('只支持 http/https 链接')
    expect(inspectLink('https://www.kuaishou.com/').issues.join('')).toContain('认不出')
  })

  it('意图与形态必须匹配', () => {
    expect(matchIntent(inspectLink('https://www.kuaishou.com/profile/u1'), 'comments')[0]).toContain('具体作品链接')
    expect(matchIntent(inspectLink('https://www.kuaishou.com/short-video/a1'), 'profile')[0]).toContain('博主主页链接')
    expect(matchIntent(inspectLink('https://www.kuaishou.com/profile/u1'), 'work')[0]).toContain('主页链接')
    expect(matchIntent(inspectLink('https://www.kuaishou.com/short-video/a1'), 'search')[0]).toContain('关键词')
    expect(matchIntent(inspectLink('https://www.kuaishou.com/short-video/a1'), 'work')).toEqual([])
  })

  it('八平台都有中文名', () => {
    expect(Object.keys(PLATFORM_LABELS)).toHaveLength(8)
    expect(PLATFORM_LABELS.kuaishou).toBe('快手')
  })
})

describe('视频/图文判定', () => {
  it('只认页面类型字段', () => {
    expect(decidePageType({ noteType: 'video' })).toMatchObject({ type: 'video' })
    expect(decidePageType({ noteType: 'normal', imageCount: 9 })).toMatchObject({ type: 'image' })
    expect(decidePageType({ hasVideoStream: true }).type).toBe('video')
    expect(decidePageType({ durationSec: 12 }).type).toBe('video')
  })

  it('无法判定时交给后续复核，不用图片数量猜', () => {
    const result = decidePageType({ imageCount: 3 })
    expect(result.type).toBe('unknown')
    expect(result.reason).toContain('不要用图片数量猜')
  })
})

describe('报价与结算', () => {
  it('按意图给不同计费单位', () => {
    expect(quoteCollect({ intent: 'work', count: 50 }).precharge).toBe(3)
    expect(quoteCollect({ intent: 'profile', pages: 3 }).precharge).toBe(3)
    expect(quoteCollect({ intent: 'comments', pages: 5, expandReplies: 2 }).estimate).toBe(7)
    expect(quoteCollect({ intent: 'transcript', count: 12 }).unit).toBe('5 分钟')
    expect(quoteCollect({ intent: 'hot', count: 1 }).unit).toBe('次')
  })

  it('单价的缺省是 1，调用方可覆盖', () => {
    expect(quoteCollect({ intent: 'search', count: 120 }).precharge).toBe(6)
    expect(quoteCollect({ intent: 'search', count: 120 }, 2).precharge).toBe(12)
  })

  it('结算退差：只退不补，零结果全退', () => {
    expect(settleCollect(3, 45)).toMatchObject({ charged: 3, refunded: 0 })
    expect(settleCollect(3, 21)).toMatchObject({ charged: 2, refunded: 1 })
    expect(settleCollect(6, 0)).toMatchObject({ charged: 0, refunded: 6 })
    expect(settleCollect(3, 45).summary).toBe('实采 45 条，实收 3 点，退 0 点')
    expect(settleCollect(6, 0).summary).toContain('全额退还')
  })
})

describe('错误处置', () => {
  it('鉴权/额度类禁止重试，超时可同参续等一次', () => {
    expect(disposeError('AUTH_EXPIRED')).toMatchObject({ retry: 'never' })
    expect(disposeError('auth_required').retry).toBe('never')
    expect(disposeError('PLAN_LIMIT').retry).toBe('after-user')
    expect(disposeError('RATE_LIMITED').action).toContain('禁止立即重试')
    expect(disposeError('TIMEOUT')).toMatchObject({ retry: 'same-args-once' })
    expect(disposeError('NETWORK_ERROR').retry).toBe('same-args-once')
    expect(disposeError('NO_MATCH').action).toContain('无结果')
    expect(disposeError('SOMETHING_NEW').action).toContain('不猜测原因')
    expect(ERROR_DISPOSITIONS.length).toBeGreaterThanOrEqual(9)
  })
})

describe('会话制采集', () => {
  it('报价未确认时不能执行下一步', () => {
    expect(nextStepAdvice({ page: 1, newItems: 12, expandable: 0, hasMore: true, spent: 1 }, false)).toMatchObject({ canStep: false })
  })

  it('每步后询问是否继续，并提示可展开的回复', () => {
    const advice = nextStepAdvice({ page: 2, newItems: 15, expandable: 3, hasMore: true, spent: 1 }, true)
    expect(advice.canStep).toBe(true)
    expect(advice.prompt).toContain('本页新增 15 条')
    expect(advice.prompt).toContain('3 条评论有更多回复')
    expect(advice.prompt).toContain('是否继续')
    expect(nextStepAdvice({ page: 3, newItems: 4, expandable: 0, hasMore: false, spent: 1 }, true)).toMatchObject({ canStep: false })
  })

  it('结束或过期的会话不能再采，但数据仍可导出', () => {
    expect(canContinueSession('active').can).toBe(true)
    expect(canContinueSession('finished').note).toContain('仍可导出')
    expect(canContinueSession('expired').note).toContain('不会丢')
  })
})

describe('字段清单', () => {
  it('热榜与商品字段完整', () => {
    expect(HOT_FIELDS).toEqual(['rank', 'title', 'hotValue', 'tag', 'url', 'capturedAt'])
    expect(SHOP_FIELDS).toContain('price')
    expect(SHOP_FIELDS).toContain('shopSales')
  })
})
