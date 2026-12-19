import { describe, expect, it } from 'vitest'
import { uiUxTools } from '../../src/daily/ui-ux-tools.ts'

const exec = { signal: new AbortController().signal } as never

describe('daily_ui_ux tool', () => {
  it('exposes one deferred bilingual tool', () => {
    const tools = uiUxTools()
    expect(tools.map(tool => tool.name)).toEqual(['daily_ui_ux'])
    expect(tools[0]?.deferLoading).toBe(true)
    expect(tools[0]?.description).toContain('UI/UX Pro Max')
    expect(tools[0]?.description).toMatch(/英文[:：]|中文[:：]/)
  })

  it('serves catalog, search, design system, guidance and reference actions', async () => {
    const tool = uiUxTools()[0]!
    const catalog = await tool.execute({ action: 'catalog' }, exec) as { stacks: string[] }
    expect(catalog.stacks).toContain('react')
    const search = await tool.execute({ action: 'search', query: 'dashboard analytics', domain: 'style' }, exec) as {
      count: number
      results: Array<Record<string, string>>
    }
    expect(search.count).toBeGreaterThan(0)
    expect(search.results[0]?.['Style Category']).toBeTruthy()
    const design = await tool.execute({ action: 'design_system', query: 'analytics dashboard', projectName: 'Demo' }, exec) as {
      style: { name: string }
      tokensCss: string
    }
    expect(design.style.name).toContain('Dashboard')
    expect(design.tokensCss).toContain('--color-primary')
    const guidance = await tool.execute({ action: 'guidance', query: '茶叶电商网站', stack: 'html-tailwind' }, exec) as {
      guidance: string
    }
    expect(guidance.guidance).toContain('UI/UX Pro Max 设计规范')
    expect(guidance.guidance).toContain('html-tailwind 实现约束')
    const reference = await tool.execute({ action: 'reference', query: 'accessibility' }, exec) as {
      results: Array<{ source: string }>
    }
    expect(reference.results.length).toBeGreaterThan(0)
  })

  it('requires a query for search and rejects unknown actions', async () => {
    const tool = uiUxTools()[0]!
    await expect(async () => tool.execute({ action: 'search' }, exec)).rejects.toThrow(/query/)
    await expect(async () => tool.execute({ action: 'nope' }, exec)).rejects.toThrow(/invalid arguments|未知 action/)
  })
})
