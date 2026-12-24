import { describe, expect, it } from 'vitest'
import {
  COMPLIANCE_RULES, createComplianceModule, groupRules, rewriteCompliance, scanCompliance,
} from '../../src/awb-marketing/hub/hub-compliance.ts'

describe('compliance word library', () => {
  it('groups every rule under a known category with both levels present', () => {
    const groups = groupRules()
    expect(groups.length).toBeGreaterThanOrEqual(6)
    expect(groups.reduce((sum, group) => sum + group.rules.length, 0)).toBe(COMPLIANCE_RULES.length)
    expect(COMPLIANCE_RULES.some(rule => rule.level === 'HARD')).toBe(true)
    expect(COMPLIANCE_RULES.some(rule => rule.level === 'SOFT')).toBe(true)
  })

  it('has unique words', () => {
    const words = COMPLIANCE_RULES.map(rule => rule.word)
    expect(new Set(words).size).toBe(words.length)
  })
})

describe('compliance scan', () => {
  it('passes clean copy', () => {
    const result = scanCompliance('我们的课程覆盖考试要点，配套练习题与答疑。')
    expect(result.verdict).toBe('PASS')
    expect(result.matches).toHaveLength(0)
  })

  it('reviews one hard word and rejects two', () => {
    expect(scanCompliance('这是全网第一的方案').verdict).toBe('REVIEW')
    expect(scanCompliance('全网第一，100% 有效').verdict).toBe('REJECT')
  })

  it('reviews three soft words without hard ones', () => {
    const result = scanCompliance('独家领先的首个方案')
    expect(result.counts).toEqual({ HARD: 0, SOFT: 3 })
    expect(result.verdict).toBe('REVIEW')
  })

  it('includes a context window and the first index', () => {
    const result = scanCompliance('前缀文字前缀文字最佳的产品')
    const match = result.matches.find(item => item.word === '最佳')
    expect(match?.context).toContain('最佳')
    expect(match?.index).toBe(8)
  })

  it('matches Latin words on word boundaries', () => {
    expect(scanCompliance('通过率 100%').counts.HARD).toBe(1)
    expect(scanCompliance('型号 X100%Y 无风险').counts.HARD).toBe(0)
  })

  it('rewrites using the quoted suggestion', () => {
    const result = rewriteCompliance('我们是全网第一的品牌，100% 满意')
    expect(result.changed).toBe(2)
    expect(result.text).not.toContain('全网第一')
    expect(result.text).not.toContain('100%')
  })
})

describe('compliance module', () => {
  it('serves the library and scans through the module surface', () => {
    const module = createComplianceModule()
    const library = module.read?.({} as never, 'compliance/library', new URLSearchParams()) as { total: number, hard: number, groups: unknown[] }
    expect(library.total).toBe(COMPLIANCE_RULES.length)
    expect(library.groups.length).toBeGreaterThan(0)
    expect(() => module.write?.({} as never, 'compliance/scan', { text: '  ' })).toThrow('请先粘贴')
    const scan = module.write?.({} as never, 'compliance/scan', { text: '保本高回报' }) as { verdict: string }
    expect(scan.verdict).toBe('REVIEW')
  })
})
