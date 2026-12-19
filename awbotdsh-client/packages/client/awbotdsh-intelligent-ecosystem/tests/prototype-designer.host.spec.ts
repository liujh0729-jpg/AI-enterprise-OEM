import { describe, expect, it } from 'vitest'
import { PrototypeDesigner } from '../src/daily/prototype/designer.ts'
import type { LlmRunner } from '../src/llm.ts'
import { newDoc } from '../src/daily/prototype/validate.ts'

function fakeLlm(reply: unknown, seen: string[] = []): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: async () => '',
    json: async (input) => {
      seen.push(input.user)
      return reply
    },
  }
}

describe('AI prototype designer', () => {
  it('returns the reply and keeps only known operation kinds', async () => {
    const seen: string[] = []
    const designer = new PrototypeDesigner(fakeLlm({
      reply: '加了一个按钮',
      ops: [
        { op: 'addNode', pageId: 'p1', node: { id: 'n1', type: 'rect', x: 0, y: 0, w: 10, h: 10 } },
        { op: 'dropDatabase' },
        'not-an-op',
      ],
    }, seen))
    const doc = newDoc('Demo')
    const pageId = doc.pages[0]!.id
    const result = await designer.turn(doc, { prompt: '加一个按钮', pageId })
    expect(result.reply).toBe('加了一个按钮')
    expect(result.ops.map(op => op.op)).toEqual(['addNode'])
    expect(seen[0]).toContain('加一个按钮')
    expect(seen[0]).toContain('当前页面')
    expect(seen[0]).toContain('UI/UX Pro Max 设计规范')
    expect(seen[0]).toContain('--color-primary')
    expect(seen[0]).toContain('交付前检查')
  })

  it('includes the selected element as context and tolerates a non-object reply', async () => {
    const doc = newDoc('Demo')
    const page = doc.pages[0]!
    page.nodes.push({ id: 'sel', type: 'rect', name: '卡片', x: 5, y: 5, w: 50, h: 20 })
    const seen: string[] = []
    const designer = new PrototypeDesigner(fakeLlm('just text', seen))
    const result = await designer.turn(doc, { prompt: '改一下', selectedNodeId: 'sel' })
    expect(result.ops).toEqual([])
    expect(result.reply.length).toBeGreaterThan(0)
    expect(seen[0]).toContain('sel')
  })

  it('rejects an empty prompt before calling the model', async () => {
    const designer = new PrototypeDesigner(fakeLlm({ reply: 'x', ops: [] }))
    await expect(designer.turn(newDoc('Demo'), { prompt: '   ' })).rejects.toMatchObject({ code: 'empty_prompt' })
  })
})
