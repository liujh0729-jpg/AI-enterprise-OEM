import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AnalysisStore } from '../src/analysis-store.ts'
import { InsightAnalysisService } from '../src/analysis-service.ts'
import type { LlmRunner } from '../src/llm.ts'
import { CONSULTING_FRAMEWORKS, FDE_PROFILE_FIELDS } from '../src/contracts.generated.ts'

const fdeReply = JSON.stringify({
  overview: { readinessScore: 55, oneLineDiagnosis: '先做客服试点。' },
  dimensions: [{ key: 'a', label: 'A', score: 1 }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }],
  opportunities: [{ name: 'x' }, { name: 'y' }, { name: 'z' }],
  architecture: [{ layer: '接入层' }],
  roadmap: [{ name: 'P0' }, { name: 'P1' }],
  kpis: [{ name: 'k' }],
  risks: [{ risk: 'r' }],
})

const frameworkReply = JSON.stringify({ score: 60, verdict: '结论', summary: '摘要', sections: [{ title: 'T', items: ['i'] }], actions: ['a'] })
const synthesisReply = JSON.stringify({
  overview: { oneLineSummary: '总体可行', overallScore: 66 },
  crossInsights: [{ title: 't', detail: 'd' }],
  recommendations: [{ title: 'A', action: 'a' }, { title: 'B', action: 'b' }],
  risks: [{ risk: 'r', mitigation: 'm' }],
})

function fakeLlm(reply: (system: string) => string): LlmRunner {
  return {
    catalog: async () => ({ providers: [], defaultSelection: null }),
    selection: () => ({ provider: 'p', model: 'm' }),
    complete: async input => reply(input.system),
    json: async input => JSON.parse(reply(input.system)) as unknown,
  }
}

function fdeBody(): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  for (const field of FDE_PROFILE_FIELDS) {
    body[field.key] = field.control === 'select' ? field.options[0]?.value ?? '' : field.required ? 'x' : ''
  }
  return body
}

let home: string
let originHome: string | undefined

beforeEach(async () => {
  originHome = process.env.DSH_HOME
  home = await mkdtemp(join(tmpdir(), 'insight-analysis-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (originHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originHome
  await rm(home, { recursive: true, force: true })
})

async function service(reply: (system: string) => string): Promise<InsightAnalysisService> {
  const store = new AnalysisStore()
  await store.init()
  return new InsightAnalysisService(store, fakeLlm(reply))
}

describe('InsightAnalysisService', () => {
  it('runs FDE end to end and keeps a successful record', async () => {
    const svc = await service(() => fdeReply)
    const result = await svc.fdeAnalyze(fdeBody())
    expect(result.status).toBe('success')
    expect((result.result as { overview: { readinessScore: number } }).overview.readinessScore).toBe(55)
    const list = svc.list('fde')
    expect(list).toHaveLength(1)
    const detail = svc.detail(Number(list[0]?.id))
    expect(detail.profile).toBeTruthy()
  })

  it('keeps a failed record with the error message when the model reply is unusable', async () => {
    const svc = await service(() => '不是 JSON')
    await expect(svc.fdeAnalyze(fdeBody())).rejects.toThrow(/不完整/)
    const list = svc.list('fde')
    expect(list).toHaveLength(1)
    expect(list[0]?.status).toBe('failed')
    expect(String(list[0]?.error)).toContain('不完整')
  })

  it('runs consulting across frameworks then synthesizes', async () => {
    const keys = CONSULTING_FRAMEWORKS.map(item => item.key).slice(0, 2)
    const svc = await service(system => (system.includes('综合报告') ? synthesisReply : frameworkReply))
    const body: Record<string, unknown> = { frameworks: keys, companyName: '甲公司', industry: 'retail', companySize: '21-100', businessModel: 'b', goals: 'g' }
    const result = await svc.consultingAnalyze(body)
    expect(result.status).toBe('success')
    const frameworks = (result.result as { frameworks: unknown[] }).frameworks
    expect(frameworks).toHaveLength(2)
  })

  it('removes a record', async () => {
    const svc = await service(() => fdeReply)
    const created = await svc.fdeAnalyze(fdeBody())
    const id = Number(created.id)
    expect(await svc.remove(id)).toEqual({ id, deleted: true })
    expect(() => svc.detail(id)).toThrow(/不存在/)
  })
})
