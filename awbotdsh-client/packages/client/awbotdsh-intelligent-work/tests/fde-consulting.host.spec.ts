import { describe, expect, it } from 'vitest'
import {
  buildFdeMessages,
  fdeIndustryLabel,
  fdeIndustryOf,
  normalizeFdeProfile,
  normalizeFdeResult,
} from '../src/fde/framework.ts'
import {
  buildFrameworkMessages,
  buildSynthesisMessages,
  normalizeConsultingInput,
  normalizeFrameworkResult,
  normalizeSynthesis,
} from '../src/consulting/framework.ts'
import { CONSULTING_FRAMEWORKS, CONSULTING_PROFILE_FIELDS, FDE_PROFILE_FIELDS } from '../src/contracts.generated.ts'

const fdeBody = () => {
  const body: Record<string, unknown> = {}
  for (const field of FDE_PROFILE_FIELDS) {
    if (field.control === 'select') body[field.key] = field.options[0]?.value ?? ''
    else body[field.key] = field.required ? `关于${field.label}的说明` : ''
  }
  return body
}

const fdeReply = {
  overview: { readinessScore: 61, oneLineDiagnosis: '流程标准化不足，先做客服与报价单点试点。' },
  dimensions: [
    { key: 'valueClarity', label: '价值清晰度', score: 70, verdict: '目标清楚', evidence: '老板给了三个指标' },
    { key: 'dataReadiness', label: '数据就绪度', score: 40, verdict: '数据分散', evidence: 'ERP 只能导出' },
    { key: 'governance', label: '治理与合规', score: 55, verdict: '有基本意识', evidence: '提到等保' },
  ],
  opportunities: [
    { name: '客服问答', valueScore: 80, feasibilityScore: 75 },
    { name: '报价单识别', valueScore: 70, feasibilityScore: 60 },
    { name: '质检汇总', valueScore: 60, feasibilityScore: 50 },
  ],
  architecture: [{ layer: '接入层', recommendation: '统一网关', keyDecisions: ['只读优先'] }],
  roadmap: [{ name: '发现', phase: 'P0' }, { name: '试点', phase: 'P1' }],
  kpis: [{ name: '首响时长', baseline: '60 秒', target: '30 秒' }],
  risks: [{ risk: '数据质量差', mitigation: '先做小评测集' }],
}

describe('FDE framework', () => {
  it('normalizes the profile against the contract field list', () => {
    const profile = normalizeFdeProfile(fdeBody())
    expect((profile.companyName ?? '').length).toBeGreaterThan(0)
    for (const field of FDE_PROFILE_FIELDS) {
      if (field.control === 'select') {
        expect(field.options.some((option) => option.value === profile[field.key])).toBe(true)
      }
    }
  })

  it('rejects a missing required field and an invalid select value', () => {
    const body = fdeBody()
    body.companyName = ''
    expect(() => normalizeFdeProfile(body)).toThrow(/企业名称/)
    const bad = fdeBody()
    bad.industry = 'not-an-industry'
    expect(() => normalizeFdeProfile(bad)).toThrow(/取值不合法/)
  })

  it('falls back to the other industry for unknown values', () => {
    expect(fdeIndustryOf({ industry: 'nope' })).toBe('other')
    expect(fdeIndustryLabel('nope')).toBe('其他行业')
    expect(fdeIndustryLabel('manufacturing')).toBe('制造业')
  })

  it('builds messages that carry the profile and industry benchmark', () => {
    const profile = normalizeFdeProfile(fdeBody())
    const messages = buildFdeMessages(profile)
    expect(messages.system).toContain('【输出 JSON 结构】')
    expect(messages.user).toContain('【企业画像】')
    expect(messages.user).toContain('行业基准')
  })

  it('normalizes a complete model reply and rejects an incomplete one', () => {
    const result = normalizeFdeResult(fdeReply)
    expect(result?.overview.readinessScore).toBe(61)
    expect(result?.dimensions).toHaveLength(3)
    expect(result?.roadmap[0]?.phase).toBe('P0')
    expect(normalizeFdeResult({ ...fdeReply, dimensions: [] })).toBeNull()
    expect(normalizeFdeResult({ ...fdeReply, overview: {} })).toBeNull()
  })
})

describe('Consulting framework', () => {
  const keys = CONSULTING_FRAMEWORKS.map((item) => item.key)

  it('validates frameworks and required fields', () => {
    const body: Record<string, unknown> = { frameworks: [keys[0], keys[0], keys[1]] }
    for (const field of CONSULTING_PROFILE_FIELDS) {
      if (field.control === 'select') body[field.key] = field.options[0]?.value ?? ''
      else body[field.key] = field.required ? 'x' : ''
    }
    const input = normalizeConsultingInput(body, keys)
    expect(input.frameworks).toEqual([keys[0], keys[1]])
    expect(() => normalizeConsultingInput({ ...body, frameworks: [] }, keys)).toThrow(/至少选择一个/)
    expect(() => normalizeConsultingInput({ ...body, frameworks: ['nope'] }, keys)).toThrow(/不在可选范围内/)
  })

  it('builds per-framework and synthesis prompts', () => {
    const profile = { companyName: '甲公司', industry: 'retail', goals: '提升复购' }
    const framework = buildFrameworkMessages(profile, 'swot')
    expect(framework.system).toContain('SWOT分析')
    expect(framework.user).toContain('甲公司')
    const result = normalizeFrameworkResult(
      { score: 66, verdict: '优势在主渠道', summary: '需要补内容能力', sections: [{ title: '优势', items: ['渠道深'] }], actions: ['扩品'] },
      'swot',
    )
    expect(result).not.toBeNull()
    const synthesis = buildSynthesisMessages(profile, ['swot'], result ? [result] : [])
    expect(synthesis.system).toContain('综合报告')
    expect(synthesis.user).toContain('各模型分析摘要')
  })

  it('normalizes synthesis only when the minimum sections exist', () => {
    const framework = normalizeFrameworkResult({ verdict: 'v', summary: 's' }, 'swot')
    const good = {
      overview: { oneLineSummary: '总体可行', overallScore: 72 },
      crossInsights: [{ title: '一致', detail: '多个模型都指向渠道' }],
      recommendations: [{ title: 'A', action: 'do a' }, { title: 'B', action: 'do b' }],
      risks: [{ risk: 'r', mitigation: 'm' }],
    }
    expect(normalizeSynthesis(good, framework ? [framework] : [])?.overview.overallScore).toBe(72)
    expect(normalizeSynthesis({ ...good, recommendations: [] }, [])).toBeNull()
    expect(normalizeSynthesis({ ...good, overview: {} }, [])).toBeNull()
  })
})
