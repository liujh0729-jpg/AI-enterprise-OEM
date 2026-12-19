import { describe, expect, it } from 'vitest'
import { parseComments } from '../src/toolbox/impl/comment-sticker.js'

describe('评论解析', () => {
  it('按「评论 | 点赞数 | 作者」解析，后两项可省', () => {
    expect(parseComments('太好笑了 | 120 | 小王\n真的很实用\n---\n| 5 |')).toEqual([
      { text: '太好笑了', likes: 120, author: '小王' },
      { text: '真的很实用', likes: 0 },
    ])
  })

  it('非法点赞数按 0，最多 8 条', () => {
    expect(parseComments('a | abc')).toEqual([{ text: 'a', likes: 0 }])
    expect(parseComments(Array.from({ length: 12 }, (_, i) => `c${i}`).join('\n'))).toHaveLength(8)
  })

  it('空输入返回空数组', () => {
    expect(parseComments('')).toEqual([])
    expect(parseComments('  \n == \n')).toEqual([])
  })
})
