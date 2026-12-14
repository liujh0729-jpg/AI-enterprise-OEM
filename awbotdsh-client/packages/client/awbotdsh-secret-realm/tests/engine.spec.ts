import { describe, expect, it } from 'vitest'
import { choosePath, createExpedition, type CharacterRef } from '../src/realm/engine.ts'

const characters: CharacterRef[] = [
  { id: 'char_qingluo', name: '青萝', bonus: 2 },
  { id: 'char_zhaoye', name: '照夜', bonus: 1 },
]

describe('探索引擎', () => {
  it('同种子、同天数、同角色得到同一张秘境图', () => {
    const a = createExpedition(123, 9, characters)
    const b = createExpedition(123, 9, characters)
    expect(a).toEqual(b)
    expect(a.nodes.length).toBeGreaterThanOrEqual(3)
    expect(a.nodes.length).toBeLessThanOrEqual(5)
  })

  it('选择路径是确定性的，且不修改入参', () => {
    const start = createExpedition(123, 9, characters)
    const node = start.nodes[0]
    const choice = node?.choices[0]
    expect(choice).toBeDefined()
    const next = choosePath(start, choice?.id ?? '', 'char_qingluo', characters)
    expect(start.log).toHaveLength(1)
    expect(next.log).toHaveLength(2)
    expect(next.index).toBe(1)
    expect(choosePath(createExpedition(123, 9, characters), choice?.id ?? '', 'char_qingluo', characters)).toEqual(next)
  })

  it('走完全部节点后结束', () => {
    let state = createExpedition(7, 3, characters)
    for (const node of state.nodes) {
      if (state.status !== 'active') break
      const choice = node.choices[0]
      state = choosePath(state, choice?.id ?? '', 'char_zhaoye', characters)
    }
    expect(['won', 'failed']).toContain(state.status)
  })
})
