import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'
import { assembleHub, type HubDeps } from '../../src/awb-marketing/hub/hub.ts'
import {
  BATTLE_REPORT_SECTIONS, buildBattleReport, canTransitionLabel, collectContactSources,
  createProjectSalesModule, extractBuyerProfile, OPPORTUNITY_WEIGHTS, opportunityGrade, rankStages,
  scoreOpportunity, transitionLabel,
} from '../../src/awb-marketing/hub/hub-project-sales.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

function fakeContext (): Context {
  const ctx = new Context()
  ctx.provide('llm', {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    prepareCall: async () => ({
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      stream: async function * () {
        yield { type: 'text-delta', index: 0, text: '好的。' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) } as never)
  ctx.provide('credentials', {
    describe: async () => ({ configured: false, writable: true, masked: '' }),
    resolve: async () => undefined,
    set: async () => undefined,
    unset: async () => undefined,
  } as never)
  return ctx
}

async function service (): Promise<MarketingService> {
  const home = await mkdtemp(join(tmpdir(), 'marketing-project-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return MarketingService.create(fakeContext())
}

/** 项目销售模块不碰宿主能力：用 MarketingService 的本地库装配依赖面，只验证 action 路由。 */
function projectHub (app: MarketingService) {
  const deps = {
    ctx: fakeContext(),
    llm: { complete: async () => '', json: async () => ({}) },
    store: app.hubStore,
    browser: {},
    settings: () => ({}),
    dataDir: () => '',
    assetRoot: async () => '',
    saveAsset: async () => '',
    log: () => {},
  } as unknown as HubDeps
  return assembleHub(deps, [{ name: 'project-sales', create: () => createProjectSalesModule() }]).service
}

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

const NOW = new Date('2026-12-21T00:00:00Z')

describe('opportunity scoring weights', () => {
  it('totals exactly 100 points', () => {
    expect(OPPORTUNITY_WEIGHTS.reduce((sum, item) => sum + item.max, 0)).toBe(100)
    expect(OPPORTUNITY_WEIGHTS.map(item => [item.dim, item.max])).toEqual([
      ['need', 35], ['stage', 20], ['timeliness', 15], ['amount', 10], ['region', 10], ['contact', 10],
    ])
  })

  it('gives a full score for a complete hot opportunity', () => {
    const result = scoreOpportunity({
      need: '需要采购 500 台 LED 面板灯用于新厂房照明',
      hasBudget: true, hasUsage: true, stage: 'INTENT', publishedAt: '2026-12-20',
      amount: 1_200_000, region: '杭州', buyerRegion: '杭州',
      hasContact: true, contactRole: '采购经理', hasContactInfo: true,
    }, NOW)
    expect(result.score).toBe(100)
    expect(result.grade).toBe('A')
    expect(result.breakdown.map(item => item.points)).toEqual([35, 20, 15, 10, 10, 10])
  })

  it('scores an empty opportunity at zero with C grade', () => {
    const result = scoreOpportunity({}, NOW)
    expect(result.score).toBe(0)
    expect(result.grade).toBe('C')
    expect(result.breakdown).toHaveLength(6)
    expect(result.breakdown.every(item => item.reason.length > 0)).toBe(true)
  })

  it('applies per-dimension boundaries', () => {
    const needShort = scoreOpportunity({ need: '要灯', hasBudget: true }, NOW).breakdown[0]!
    expect(needShort).toMatchObject({ dim: 'need', points: 18, max: 35 })
    const needFull = scoreOpportunity({ need: '需要采购 500 台 LED 面板灯用于厂房', hasBudget: true, hasUsage: true }, NOW).breakdown[0]!
    expect(needFull.points).toBe(35)

    const days = (publishedAt: string) => scoreOpportunity({ publishedAt }, NOW).breakdown[2]!.points
    expect([days('2026-12-19'), days('2026-12-01'), days('2026-10-15'), days('2026-06-01'), days('')]).toEqual([15, 10, 5, 0, 0])

    const amount = (value: number) => scoreOpportunity({ amount: value }, NOW).breakdown[3]!.points
    expect([amount(1_000_000), amount(500_000), amount(200_000), amount(50_000), amount(1_000)]).toEqual([10, 7, 5, 3, 1])

    const stage = (key: string) => scoreOpportunity({ stage: key }, NOW).breakdown[1]!.points
    expect([stage('INTENT'), stage('TENDER'), stage('NEGOTIATION'), stage('AWARDED'), stage('CONTRACT'), stage('BOGUS')]).toEqual([20, 16, 12, 6, 3, 0])
  })

  it('grades by thresholds', () => {
    expect([opportunityGrade(71), opportunityGrade(70), opportunityGrade(69), opportunityGrade(45), opportunityGrade(44)]).toEqual(['A', 'A', 'B', 'B', 'C'])
    expect(scoreOpportunity({ need: '需要采购 500 台 LED 面板灯用于厂房', hasBudget: true, hasUsage: true, stage: 'INTENT', publishedAt: '2026-12-19', region: '杭州', hasContact: true }, NOW).grade).toBe('A')
  })
})

describe('procurement stage priority', () => {
  it('orders INTENT > TENDER > NEGOTIATION > AWARDED > CONTRACT', () => {
    const shuffled = ['CONTRACT', 'AWARDED', 'INTENT', 'NEGOTIATION', 'TENDER']
    expect(rankStages(shuffled).map(stage => stage.key)).toEqual(['INTENT', 'TENDER', 'NEGOTIATION', 'AWARDED', 'CONTRACT'])
  })

  it('gives every stage a follow-up strategy', () => {
    const stages = rankStages()
    expect(stages).toHaveLength(5)
    expect(stages.every(stage => stage.strategy.length > 10)).toBe(true)
  })
})

describe('buyer profile', () => {
  it('extracts only what the text says explicitly', () => {
    const profile = extractBuyerProfile('某市中心医院，注册资本 2 亿元，员工 800 人。我司是上游原材料供应商，下游覆盖多家经销商。')
    expect(profile.industry).toBe('医疗')
    expect(profile.scaleHints).toEqual(expect.arrayContaining(['注册资本 2 亿元', '员工 800 人']))
    expect(profile.upstreamHints).toHaveLength(1)
    expect(profile.downstreamHints).toHaveLength(1)
    expect(profile.evidence.upstream?.[0]).toContain('上游原材料')
  })

  it('leaves unknown fields blank instead of guessing', () => {
    const profile = extractBuyerProfile('联系人王先生，电话 13800001111。')
    expect(profile.industry).toBe('')
    expect(profile.scaleHints).toEqual([])
    expect(profile.upstreamHints).toEqual([])
    expect(profile.downstreamHints).toEqual([])
    expect(extractBuyerProfile('  ').industry).toBe('')
  })

  it('keeps contact sources isolated, never merged', () => {
    const sources = collectContactSources([
      { person: '张经理', origin: '招标文件', role: '采购经理', detail: '电话 0571-1', evidence: '招标文件第 3 页' },
      { person: '张经理', origin: '王总转述', role: '', detail: '预算约 100 万', evidence: '微信聊天' },
      { person: '  ', origin: '' },
    ])
    expect(sources).toHaveLength(2)
    expect(sources.map(source => source.origin)).toEqual(['招标文件', '王总转述'])
    expect(sources[0]).not.toBe(sources[1])
  })
})

describe('battle report', () => {
  it('contains all five fixed sections with TODO markers when facts are missing', () => {
    const report = buildBattleReport({ projectName: '智慧园区一期' })
    expect(report.sections).toEqual([...BATTLE_REPORT_SECTIONS])
    expect(report.markdown).toContain('## 项目概况')
    expect(report.markdown).toContain('## 关键节点')
    expect(report.markdown).toContain('## 竞争态势')
    expect(report.markdown).toContain('## 风险与对策')
    expect(report.markdown).toContain('## 下一步计划')
    expect(report.markdown).toContain('智慧园区一期')
    expect(report.todos).toBeGreaterThan(0)
    expect(report.markdown).toContain('[TODO：待补充]')
  })

  it('fills sections from structured facts without TODO in them', () => {
    const report = buildBattleReport({
      projectName: '智慧园区一期', buyer: '某集团', amount: 800_000, stage: 'TENDER', region: '杭州',
      milestones: [{ date: '2026-12-01', event: '发布招标' }],
      competitors: [{ name: '甲公司', stance: '价格低', price: '70 万' }],
      risks: [{ risk: '工期紧', counter: '增加驻场人员' }],
      nextSteps: [{ action: '递交标书', owner: '李工', due: '2026-12-28' }],
    })
    expect(report.todos).toBe(0)
    expect(report.markdown).toContain('招标')
    expect(report.markdown).toContain('甲公司（价格低），报价 70 万')
    expect(report.markdown).toContain('风险：工期紧；对策：增加驻场人员')
  })
})

describe('follow-up labels and transitions', () => {
  it('allows the documented transitions only', () => {
    expect(canTransitionLabel('跟进有效', '已成交')).toBe(true)
    expect(canTransitionLabel('跟进有效', '需再跟进')).toBe(true)
    expect(canTransitionLabel('需再跟进', '跟进有效')).toBe(true)
    expect(canTransitionLabel('已成交', '无意向')).toBe(false)
    expect(canTransitionLabel('已流失', '已成交')).toBe(false)
    expect(canTransitionLabel('已流失', '需再跟进')).toBe(true)
    expect(canTransitionLabel('未知', '已成交')).toBe(false)
  })

  it('throws an actionable Chinese error on an illegal transition', () => {
    expect(() => transitionLabel('已成交', '无意向')).toThrow('不能从「已成交」直接改成「无意向」')
    expect(() => transitionLabel('乱写', '已成交')).toThrow('未知的当前标签')
    const result = transitionLabel('跟进有效', '已成交')
    expect(result.allowed).toContain('已成交')
    expect(result.hint).toContain('交付')
  })
})

describe('project-sales module through the hub route surface', () => {
  it('serves meta and runs score, report and transition', async () => {
    const app = await service()
    try {
      const hub = projectHub(app)
      const meta = await hub.read('project-sales/meta', new URLSearchParams()) as { weights: unknown[], totalWeight: number, stages: unknown[], labels: string[] }
      expect(meta.totalWeight).toBe(100)
      expect(meta.weights).toHaveLength(6)
      expect(meta.stages).toHaveLength(5)
      expect(meta.labels).toEqual(['跟进有效', '需再跟进', '已成交', '无意向', '已流失'])

      const scored = await hub.write('project-sales/score', { opportunity: { need: '需要采购 500 台 LED 面板灯用于厂房', hasBudget: true, hasUsage: true, stage: 'INTENT', region: '杭州', hasContact: true } }) as { score: number, grade: string, breakdown: unknown[] }
      expect(scored.score).toBe(66)
      expect(scored.grade).toBe('B')
      expect(scored.breakdown).toHaveLength(6)

      const report = await hub.write('project-sales/report', { facts: { projectName: 'X 项目' } }) as { sections: string[], markdown: string }
      expect(report.sections).toHaveLength(5)
      expect(report.markdown).toContain('项目概况')

      const moved = await hub.write('project-sales/transition', { from: '需再跟进', to: '跟进有效' }) as { to: string }
      expect(moved.to).toBe('跟进有效')
      await expect(hub.write('project-sales/transition', { from: '已成交', to: '无意向' })).rejects.toThrow('不能从')
      await expect(hub.write('project-sales/score', {})).rejects.toThrow('商机信息')
      await expect(hub.write('project-sales/report', { facts: [] })).rejects.toThrow('战报事实')
      await expect(hub.read('project-sales/unknown', new URLSearchParams())).rejects.toThrow('接口不存在')
    } finally {
      await app.dispose?.()
    }
  })
})
