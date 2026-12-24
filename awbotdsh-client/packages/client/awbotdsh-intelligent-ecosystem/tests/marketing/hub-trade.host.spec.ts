import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'
import { assembleHub, type HubDeps } from '../../src/awb-marketing/hub/hub.ts'
import {
  analyzeReply, checkFabe, checkOutreachCopy, createTradeModule, dedupeTradeRows,
  mapTradeRow, normalizeTradeRows, qualitativeSubstitute, TRADE_COLUMNS, tradeTripleKey,
} from '../../src/awb-marketing/hub/hub-trade.ts'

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
  const home = await mkdtemp(join(tmpdir(), 'marketing-trade-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return MarketingService.create(fakeContext())
}

/** 外贸模块不碰宿主能力：用 MarketingService 的本地库装配依赖面，只验证 action 路由。 */
function tradeHub (app: MarketingService) {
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
  return assembleHub(deps, [{ name: 'trade', create: () => createTradeModule() }]).service
}

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('trade table columns', () => {
  it('defines exactly the 17 columns with required company and product', () => {
    expect(TRADE_COLUMNS).toHaveLength(17)
    expect(TRADE_COLUMNS.filter(column => column.required).map(column => column.key)).toEqual(['company', 'product'])
    expect(new Set(TRADE_COLUMNS.map(column => column.key)).size).toBe(17)
  })

  it('maps rows keyed by Chinese headers', () => {
    const row = mapTradeRow({ 公司名称: '杭州某某进出口', 产品: 'LED 面板灯', 数量: '1,200 pcs', 单价: 'US$ 3.5' })
    expect(row.values).toEqual({ company: '杭州某某进出口', product: 'LED 面板灯', quantity: 1200, unitPrice: 3.5 })
    expect(row.missing).toEqual([])
  })

  it('maps rows keyed by English headers case-insensitively', () => {
    const row = mapTradeRow({ COMPANY: 'Acme Trading', Product: 'Valve', 'Lead Time': '30 days' })
    expect(row.values).toMatchObject({ company: 'Acme Trading', product: 'Valve', leadTime: '30 days' })
  })

  it('keeps unknown columns in extras instead of dropping them', () => {
    const result = normalizeTradeRows([
      { 公司名称: 'A', 产品: 'P', 付款方式: 'T/T', 'Target Market': 'DE' },
      { 公司名称: 'B', 产品: 'Q', 付款方式: 'L/C' },
    ])
    expect(result.rows[0]?.extras).toEqual({ 付款方式: 'T/T', 'Target Market': 'DE' })
    expect(result.extras).toEqual({ 付款方式: 2, 'Target Market': 1 })
  })

  it('reports rows missing a required column', () => {
    const result = normalizeTradeRows([{ 公司名称: 'A' }, { 产品: 'P' }])
    expect(result.missing).toBe(2)
    expect(result.rows[0]?.missing).toEqual(['product'])
    expect(result.rows[1]?.missing).toEqual(['company'])
  })
})

describe('trade dedupe by project triple', () => {
  it('normalizes company, product and region into one key', () => {
    expect(tradeTripleKey({ company: ' Acme Co., Ltd ', product: 'Valve-V2', region: ' 德国 ' }))
      .toBe(tradeTripleKey({ 公司名称: 'ACME  CO LTD', 产品: 'valve v2', 地区: '德国' }))
  })

  it('keeps the first row and reports duplicates', () => {
    const result = dedupeTradeRows([
      { 公司名称: 'Acme', 产品: 'Valve', 地区: '德国' },
      { 公司名称: 'Acme', 产品: 'Valve', 地区: '德国', 数量: 500 },
      { 公司名称: 'Acme', 产品: 'Valve', 地区: '美国' },
      { 公司名称: 'Beta', 产品: 'Valve', 地区: '德国' },
    ])
    expect(result.total).toBe(4)
    expect(result.uniqueCount).toBe(3)
    expect(result.duplicateCount).toBe(1)
    expect(result.duplicates).toHaveLength(1)
    expect(result.duplicates[0]).toMatchObject({ company: 'Acme', product: 'Valve', region: '德国', count: 2, indexes: [0, 1] })
  })
})

describe('trade outreach copy discipline', () => {
  it('passes copy that only uses given facts and ends with a question', () => {
    const result = checkOutreachCopy('Our LED panel is 60W and CE certified. The unit price is US$ 3.5. Would you like a sample?', { price: 'US$ 3.5' })
    expect(result.ok).toBe(true)
    expect(result.issues).toEqual([])
  })

  it('catches a fabricated price', () => {
    const result = checkOutreachCopy('Best price US$ 2.1 per piece, can you confirm the quantity?', {})
    expect(result.ok).toBe(false)
    expect(result.issues.map(issue => issue.code)).toContain('fabricated-price')
    expect(result.issues[0]?.quote).toContain('US$ 2.1')
  })

  it('catches fabricated MOQ and lead time', () => {
    const codes = checkOutreachCopy('MOQ: 500 pcs, lead time: 15 days. Shall we send samples?', {}).issues.map(issue => issue.code)
    expect(codes).toEqual(expect.arrayContaining(['fabricated-moq', 'fabricated-lead-time']))
  })

  it('catches absolute promises and a missing next step', () => {
    const result = checkOutreachCopy('We guarantee 100% no defects.', {})
    const codes = result.issues.map(issue => issue.code)
    expect(codes).toContain('absolute-promise')
    expect(codes).toContain('no-next-step')
  })

  it('substitutes qualitative phrasing when a number is missing', () => {
    expect(qualitativeSubstitute('price', {})).toContain('价格')
    expect(qualitativeSubstitute('moq', { moq: 300 })).toBe('300')
    expect(qualitativeSubstitute('leadTime', {})).toContain('交期')
  })
})

describe('trade FABE structure', () => {
  it('passes a full FABE copy', () => {
    const result = checkFabe('规格 60W，相比同类更省电，帮您降低电费，并有 CE 认证。')
    expect(result.complete).toBe(true)
    expect(result.present).toHaveLength(4)
  })

  it('hints the missing evidence part', () => {
    const result = checkFabe('型号 A1，相比同类更稳定，让您少返工。')
    expect(result.complete).toBe(false)
    expect(result.missing).toEqual(['Evidence（证据）'])
    expect(result.hints['Evidence（证据）']).toContain('认证')
  })
})

describe('trade reply analysis', () => {
  it('scores ten dimensions with evidence quotes and a HOT temperature', () => {
    const reply = '您好，我们需要采购 500 台 LED 面板灯，型号 L60，预算 3 万美元，我是采购经理张先生，本周要定，技术参数要 CE 认证，另一家供应商报价更低，担心售后，能否安排寄样？我的微信 abc123'
    const result = analyzeReply(reply, { company: 'Acme' })
    expect(result.dims).toHaveLength(10)
    expect(result.dims.map(dim => dim.name)).toEqual(['需求明确度', '预算', '决策链', '时间线', '技术匹配', '价格敏感', '竞争', '风险', '下一步', '信息完整'])
    expect(result.dims.every(dim => dim.score >= 0 && dim.score <= 5)).toBe(true)
    expect(result.dims.find(dim => dim.key === 'budget')?.evidence.length).toBeGreaterThan(0)
    expect(result.dims.find(dim => dim.key === 'competition')?.evidence[0]).toContain('另一家供应商')
    expect(result.temperature).toBe('HOT')
  })

  it('keeps a cold one-liner at COLD with hints', () => {
    const result = analyzeReply('收到了')
    expect(result.temperature).toBe('COLD')
    expect(result.dims.filter(dim => dim.hint).length).toBeGreaterThan(0)
    expect(result.dims.find(dim => dim.key === 'need')?.hint).toContain('追问')
  })
})

describe('trade module through the hub route surface', () => {
  it('serves columns and runs normalize, dedupe, copy-check and reply-analysis', async () => {
    const app = await service()
    try {
      const hub = tradeHub(app)
      const columns = await hub.read('trade/columns', new URLSearchParams()) as { columns: unknown[], total: number }
      expect(columns.total).toBe(17)

      const normalized = await hub.write('trade/normalize', { rows: [{ Company: 'Acme', Product: 'Valve', 付款方式: 'T/T' }] }) as { rows: Array<{ extras: Record<string, unknown> }>, extras: Record<string, number> }
      expect(normalized.rows[0]?.extras).toEqual({ 付款方式: 'T/T' })

      const deduped = await hub.write('trade/dedupe', { rows: [{ 公司名称: 'A', 产品: 'P' }, { 公司名称: 'a', 产品: 'p' }] }) as { duplicateCount: number }
      expect(deduped.duplicateCount).toBe(1)

      const copy = await hub.write('trade/copy-check', { text: 'Price is US$ 9.9, ok?', facts: {} }) as { ok: boolean, issues: Array<{ code: string }>, fabe: { complete: boolean } }
      expect(copy.ok).toBe(false)
      expect(copy.issues.map(issue => issue.code)).toContain('fabricated-price')
      expect(copy.fabe.complete).toBe(false)

      const reply = await hub.write('trade/reply-analysis', { reply: '我是采购部李经理，我们计划下月采购 200 台设备，预算 1 万美元，需要 CE 认证，能否先发报价单和技术参数？', facts: {} }) as { dims: unknown[], temperature: string }
      expect(reply.dims).toHaveLength(10)
      expect(reply.temperature).toBe('WARM')

      await expect(hub.write('trade/normalize', { rows: [] })).rejects.toThrow('rows')
      await expect(hub.write('trade/copy-check', { text: '' })).rejects.toThrow('外联文案')
      await expect(hub.write('trade/reply-analysis', { reply: '  ' })).rejects.toThrow('回复原文')
      await expect(hub.read('trade/unknown', new URLSearchParams())).rejects.toThrow('接口不存在')
    } finally {
      await app.dispose?.()
    }
  })
})
