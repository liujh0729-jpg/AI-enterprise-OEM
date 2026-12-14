import { describe, expect, it } from 'vitest'
import { parsePack } from '../src/packs.ts'

describe('内容包', () => {
  it('解析角色包并裁剪字段', () => {
    const pack = parsePack({
      schema: 1, id: 'pack_qingyun', name: '青云录', version: '1.0.0',
      characters: [{ id: 'char_a', name: '青萝', role: '药修', likes: ['灵草'], goals: ['炼丹'], boundaries: ['喧闹'] }],
    })
    expect(pack).toMatchObject({ id: 'pack_qingyun', name: '青云录', characters: [{ id: 'char_a', name: '青萝' }] })
  })

  it('拒绝错误 schema、空角色与非法 id', () => {
    expect(parsePack({ schema: 2, id: 'pack_x', name: 'x', version: '1', characters: [] })).toBeNull()
    expect(parsePack({ schema: 1, id: 'BAD ID', name: 'x', version: '1', characters: [{ id: 'a', name: 'b' }] })).toBeNull()
    expect(parsePack({ schema: 1, id: 'pack_x', name: 'x', version: '1', characters: [] })).toBeNull()
  })
})
