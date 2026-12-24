import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'
import {
  allPacks, canTransition, dedupeKeyOf, exportCsv, feedbackAdjustments, gradeOf,
  leadFieldsOf, matchIntentWords, mergeLeads, normalizeExtracted, rewriteQuery, scoreLead,
} from '../../src/awb-marketing/hub/hub-lead-intel.ts'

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
        yield { type: 'text-delta', index: 0, text: '{"leads":[{"name":"杭州某某传媒","contact":"wx: abc12345","region":"杭州","quote":"想找抖音代运营，报价多少？","needType":"代运营","stage":""}]}' }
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
  const home = await mkdtemp(join(tmpdir(), 'marketing-leads-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return MarketingService.create(fakeContext())
}

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('lead intent matching', () => {
  it('matches longer words first and records tier and pack', () => {
    const hits = matchIntentWords('装修公司报价多少？想了解装修', allPacks())
    const words = hits.map(hit => hit.word)
    expect(words).toContain('装修公司')
    expect(words).toContain('报价')
    expect(words).not.toContain('装修')
    expect(hits.find(hit => hit.word === '装修公司')?.tier).toBe('strong')
  })

  it('treats English words case-insensitively', () => {
    const hits = matchIntentWords('Please send a QUOTATION and MOQ', allPacks())
    expect(hits.map(hit => hit.word)).toEqual(expect.arrayContaining(['quotation', 'MOQ']))
  })
})

describe('lead scoring', () => {
  it('explains every point and caps at 100', () => {
    const hits = matchIntentWords('采购 报价 询价 联系方式 厂家 供应商 批发 现货 定制', allPacks())
    const result = scoreLead({ quote: '采购', contact: '13800001111', region: '杭州', amount: 50000, stage: 'TENDER', hits })
    expect(result.score).toBe(100)
    expect(result.grade).toBe('A')
    expect(result.level).toBe('HIGH')
    expect(result.reasons.length).toBe(hits.length + 4)
  })

  it('keeps an empty lead at C with a plain reason', () => {
    const result = scoreLead({ quote: '风景不错', hits: matchIntentWords('风景不错', allPacks()) })
    expect(result).toMatchObject({ score: 0, grade: 'C', level: 'LOW' })
    expect(result.reasons).toEqual(['没有命中意向词：只作为线索候选保留'])
  })

  it('grades by thresholds', () => {
    expect([gradeOf(70), gradeOf(69), gradeOf(45), gradeOf(44)]).toEqual(['A', 'B', 'B', 'C'])
  })
})

describe('lead dedupe and merge', () => {
  it('prefers a normalized contact for the dedupe key', () => {
    expect(dedupeKeyOf({ contact: '微信：abc-123' })).toBe('c:abc123')
    expect(dedupeKeyOf({ platform: 'douyin', name: '老王', quote: '想买设备' }))
      .toBe(dedupeKeyOf({ platform: 'Douyin', name: '老王 ', quote: '想买设备' }))
    expect(dedupeKeyOf({ platform: 'douyin', name: '老王', quote: '想买设备' })).toBe('q:douyin老王想买设备')
  })

  it('merges the same contact into one lead and keeps the higher score', () => {
    let id = 0
    const first = mergeLeads([], [{ name: 'A', contact: 'wx: 123456', quote: '询价' }], allPacks(), {}, () => ++id, 't1')
    const second = mergeLeads(first.leads, [{ name: 'A', contact: 'wx123456', quote: '采购 报价 现货', region: '杭州' }], allPacks(), {}, () => ++id, 't2')
    expect(second.created).toBe(0)
    expect(second.merged).toBe(1)
    expect(second.leads).toHaveLength(1)
    expect(second.leads[0]?.score).toBeGreaterThan(first.leads[0]?.score ?? 0)
    expect(second.leads[0]?.region).toBe('杭州')
    expect(second.leads[0]?.status).toBe('NEW')
  })
})

describe('trade row mapping', () => {
  it('maps bilingual headers to lead fields', () => {
    expect(leadFieldsOf({
      '公司名称': '甲公司', '产品': '沙发', '邮箱': 'a@b.com', '国家': '阿联酋', '地区': '迪拜', '阶段': '招标', '单价': '100 USD',
    })).toMatchObject({
      name: '甲公司', contact: 'a@b.com', region: '阿联酋 迪拜', needType: '沙发', stage: 'TENDER', amount: 100, quote: '沙发',
    })
    expect(leadFieldsOf({ Company: 'B Co', Product: 'Lamp', Phone: '123', Stage: '签约' })).toMatchObject({ name: 'B Co', needType: 'Lamp', contact: '123', stage: 'CONTRACT' })
  })
})

describe('lead follow-up and learning', () => {
  it('only allows forward transitions', () => {
    expect(canTransition('NEW', 'CONTACTED')).toBe(true)
    expect(canTransition('NEW', 'WON')).toBe(false)
    expect(canTransition('WON', 'CONTACTED')).toBe(false)
    expect(canTransition('LOST', 'CONTACTED')).toBe(true)
  })

  it('adjusts word weights only with at least two consistent labels', () => {
    const leads = [{ id: 1, intentWords: ['报价'] }, { id: 2, intentWords: ['报价'] }, { id: 3, intentWords: ['推荐'] }]
    expect(feedbackAdjustments([{ leadId: 1, label: 'GOOD' }], leads)).toEqual({})
    expect(feedbackAdjustments([{ leadId: 1, label: 'GOOD' }, { leadId: 2, label: 'GOOD' }], leads)).toEqual({ 报价: 6 })
    expect(feedbackAdjustments([{ leadId: 1, label: 'BAD' }, { leadId: 2, label: 'BAD' }], leads)).toEqual({ 报价: -6 })
  })

  it('rewrites vague queries into scenario queries', () => {
    expect(rewriteQuery('哪个好', 'decoration')).toContain('装修施工')
    expect(rewriteQuery('杭州 装修', 'decoration')).toBe('杭州 装修 装修施工')
    expect(rewriteQuery('  ', 'decoration')).toBe('')
  })

  it('exports CSV with escaped cells and no internal dedupe key', () => {
    const csv = exportCsv([{
      id: 1, source: 'AI 提取', platform: '抖音', name: '某某, 传媒', contact: '', region: '', industry: 'software',
      quote: '第一行\n第二行', intentWords: ['报价'], intentLevel: 'HIGH', needType: '采购', score: 80, grade: 'A',
      scoreReasons: ['命中强意向词「报价」+18'], angle: '', stage: '', amount: 0, dedupeKey: 'c:secret',
      status: 'NEW', notes: '', createdAt: '2026-12-21', updatedAt: '2026-12-21',
    }])
    expect(csv.split('\r\n')[0]).toContain('等级,分数')
    expect(csv).toContain('"某某, 传媒"')
    expect(csv).toContain('第一行 第二行')
    expect(csv).not.toContain('c:secret')
  })

  it('normalizes model output and drops entries without quote or contact', () => {
    const out = normalizeExtracted({ leads: [
      { name: 'A', quote: '想采购' }, { name: 'B', contact: 'wx1' }, { name: 'C' }, { quote: 'x', stage: 'BOGUS', amount: -1 },
    ] })
    expect(out).toHaveLength(3)
    expect(out[2]).toMatchObject({ quote: 'x', stage: '', amount: undefined })
  })
})

describe('lead module through the hub route surface', () => {
  it('imports, dedupes, lists, updates and exports leads', async () => {
    const app = await service()
    try {
      const hub = app.hubApi()
      const imported = await hub.write('leads/import', { industry: 'general', leads: [
        { name: '甲公司', contact: '微信：abc12345', quote: '想采购设备，报价多少？', region: '杭州' },
        { name: '甲公司', contact: 'abc12345', quote: '采购 现货' },
        { name: '乙公司', quote: '请问怎么加盟？' },
      ] }) as { created: number, merged: number, summary: { total: number } }
      expect(imported.created).toBe(2)
      expect(imported.merged).toBe(1)
      expect(imported.summary.total).toBe(2)

      const list = await hub.read('leads', new URLSearchParams({ grade: 'A' })) as { rows: Array<{ id: number, grade: string }>, total: number }
      expect(list.rows.every(row => row.grade === 'A')).toBe(true)

      const leadId = (await hub.read('leads', new URLSearchParams()) as { rows: Array<{ id: number }> }).rows[0]!.id
      await expect(hub.write('leads/update', { id: leadId, status: 'WON' })).rejects.toThrow('不能从')
      const updated = await hub.write('leads/update', { id: leadId, status: 'CONTACTED' }) as { status: string }
      expect(updated.status).toBe('CONTACTED')

      const exportData = await hub.write('leads/export', {}) as { csv: string, fileName: string }
      expect(exportData.fileName).toMatch(/^leads-\d{4}-\d{2}-\d{2}\.csv$/)
      expect(exportData.csv.split('\r\n')).toHaveLength(3)

      const packs = await hub.read('leads/packs', new URLSearchParams()) as { packs: Array<{ key: string }> }
      expect(packs.packs.map(pack => pack.key)).toContain('general')
    } finally {
      await app.dispose?.()
    }
  })
})
