import { describe, expect, it } from 'vitest'
import {
  normalizeUiUxQuery,
  uiUxCatalog,
  uiUxDesignSystem,
  uiUxGuidance,
  uiUxReference,
  uiUxSearch,
  uiUxTokens,
} from '../../src/daily/ui-ux.ts'

describe('UI/UX Pro Max bundled knowledge base', () => {
  it('reports bundled catalog counts and the 23 supported stacks', () => {
    const catalog = uiUxCatalog() as {
      source: string
      version: string
      license: string
      counts: { styles: { total: number }; stacks: number; stackGuidelines: number; uxGuidelines: number }
      stacks: string[]
    }
    expect(catalog.source).toBe('ui-ux-pro-max')
    expect(catalog.version).toBe('2.15.0')
    expect(catalog.license).toBe('MIT')
    expect(catalog.counts.styles.total).toBeGreaterThan(50)
    expect(catalog.counts.uxGuidelines).toBeGreaterThan(100)
    expect(catalog.counts.stacks).toBe(23)
    expect(catalog.counts.stackGuidelines).toBeGreaterThan(1000)
    expect(catalog.stacks).toContain('html-tailwind')
    expect(catalog.stacks).toContain('react')
  })

  it('normalizes Chinese design terms and tokenizes mixed queries', () => {
    const normalized = normalizeUiUxQuery('给茶叶电商做一个管理后台仪表盘')
    expect(normalized).toContain('dashboard')
    expect(normalized).toContain('ecommerce')
    expect(normalized).toContain('tea')
    const tokens = uiUxTokens('茶叶 dashboard 商品列表')
    expect(tokens).toContain('tea')
    expect(tokens).toContain('dashboard')
    expect(tokens.some(token => token.includes('商'))).toBe(true)
  })

  it('searches styles and matches short English tokens as whole words', () => {
    const style = uiUxSearch('data analytics dashboard', { domain: 'style', maxResults: 3 })
    expect(style.domain).toBe('style')
    expect(style.count).toBeGreaterThan(0)
    expect(style.results.some(row => row['Style Category'] === 'Data-Dense Dashboard')).toBe(true)
    const tea = uiUxSearch('tea', { domain: 'color', maxResults: 3 })
    expect(tea.results.length).toBeLessThanOrEqual(3)
    expect(tea.results.every(row => /\btea\b/i.test(`${row['Product Type'] || ''} ${row.Notes || ''}`))).toBe(true)
  })

  it('builds a consistent design system with CSS tokens and checklist', () => {
    const design = uiUxDesignSystem('给茶叶电商做一个管理后台仪表盘', { projectName: '茶叶商城后台' })
    expect(design.category).toBe('Analytics Dashboard')
    expect(design.style.name).toBe('Data-Dense Dashboard')
    expect(design.colors.primary).toBe('#1E40AF')
    expect(design.pattern.name).toBe('Drill-Down Analytics + Comparative')
    expect(design.tokensCss).toContain('--color-primary: #1E40AF;')
    expect(design.tokensCss).toContain('--font-heading:')
    expect(design.tokensCss).toContain('--space-unit: 4px;')
    expect(design.checklist.length).toBeGreaterThanOrEqual(6)
    expect(design.antiPatterns.some(item => /Marketing dashboards/i.test(item))).toBe(true)
    expect(design.guidance).toContain('# UI/UX Pro Max 设计系统：茶叶商城后台')
  })

  it('generates guidance with design tokens, UX rules and stack constraints', () => {
    const guidance = uiUxGuidance('给茶叶电商做一个管理后台仪表盘', { projectName: '后台', stack: 'react' })
    expect(guidance).toContain('UI/UX Pro Max 设计规范')
    expect(guidance).toContain('Design Tokens')
    expect(guidance).toContain('--color-primary: #1E40AF;')
    expect(guidance).toContain('关键 UX 规则')
    expect(guidance).toContain('react 实现约束')
    expect(guidance).toContain('交付前检查')
    expect(guidance).toContain('daily_ui_ux')
  })

  it('searches stack rules and reference documents, rejecting unknown stacks', () => {
    const stack = uiUxSearch('form button validation', { stack: 'react', maxResults: 3 })
    expect(stack.domain).toBe('stack:react')
    expect(stack.count).toBeGreaterThan(0)
    expect(stack.results[0]).toHaveProperty('Guideline')
    const reference = uiUxReference('accessibility contrast', 2)
    expect(reference.length).toBeGreaterThan(0)
    expect(reference[0]?.source).toMatch(/quick-reference\.md|pro-rules\.md/)
    expect(reference[0]?.body.length).toBeGreaterThan(20)
    expect(() => uiUxSearch('button', { stack: 'unknown-stack' })).toThrow(/未知技术栈/)
  })
})
