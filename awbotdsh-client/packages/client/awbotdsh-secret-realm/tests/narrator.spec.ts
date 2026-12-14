import { describe, expect, it } from 'vitest'
import { dayPrompt, nodePrompt } from '../src/realm/narrator.ts'
import { createExpedition, type CharacterRef } from '../src/realm/engine.ts'

const characters: CharacterRef[] = [{ id: 'char_qingluo', name: '青萝' }]

describe('叙述提示词', () => {
  it('日开场包含灵历、天象与角色，并要求不改数值', () => {
    const prompt = dayPrompt({
      day: 12, season: '春', phase: '晨', weather: '灵潮', omen: '宜探索',
      player: '守界人', realm: '未名洞府', spirit: 3, characters: ['青萝'],
    })
    expect(prompt.user).toContain('灵历第 12 日')
    expect(prompt.user).toContain('灵潮')
    expect(prompt.user).toContain('青萝')
    expect(prompt.system).toContain('不改变数值')
  })

  it('节点提示词包含节点与选项，不替玩家选择', () => {
    const state = createExpedition(11, 5, characters)
    const node = state.nodes[0]
    expect(node).toBeDefined()
    const prompt = nodePrompt(state, node!)
    expect(prompt.user).toContain(node!.title)
    expect(prompt.user).toContain(node!.choices[0]!.label)
    expect(prompt.user).toContain('不替玩家选择')
  })
})
