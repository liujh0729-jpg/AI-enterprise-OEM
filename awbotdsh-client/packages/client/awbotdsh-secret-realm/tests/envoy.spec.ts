import { describe, expect, it } from 'vitest'
import { envoyOf, receiptOf } from '../src/net/envoy.ts'

describe('灵使载荷', () => {
  it('接受完整载荷并裁剪文本', () => {
    const envoy = envoyOf({ v: 1, fromPeerId: 'peer', characterName: '青萝', role: '药修', message: '前来拜访', gift: '灵茶', expiresAt: 2000000000000 })
    expect(envoy).toMatchObject({ characterName: '青萝', role: '药修', gift: '灵茶' })
  })

  it('拒绝缺字段或错误版本', () => {
    expect(envoyOf({ v: 2, fromPeerId: 'p', characterName: 'x', expiresAt: 1 })).toBeNull()
    expect(envoyOf({ v: 1, fromPeerId: 'p', expiresAt: 1 })).toBeNull()
  })

  it('回执需要洞府、守界人与游记', () => {
    expect(receiptOf({ v: 1, hostName: '洞府', keeper: '守界人', day: 3, travelogue: '游记', receivedAt: 1 })).not.toBeNull()
    expect(receiptOf({ v: 1, hostName: '洞府', keeper: '守界人', day: 3, receivedAt: 1 })).toBeNull()
  })
})
