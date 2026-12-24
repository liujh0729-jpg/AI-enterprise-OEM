import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { buildObjectionPrompt } from '../../src/awb-marketing/objection.ts'
import { MarketingService } from '../../src/awb-marketing/service.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

const prompts: string[] = []

function fakeContext (): Context {
  const ctx = new Context()
  ctx.provide('llm', {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    prepareCall: async () => ({
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      stream: async function * (options: { messages?: unknown }) {
        prompts.push(JSON.stringify(options?.messages ?? ''))
        const text = JSON.stringify({
          customer: '星链传媒',
          stage: '报价后',
          diagnosis: '担心价格超出预算',
          script: '共情：理解预算压力。证据：同规模客户投入产出。推进：先试用一个月。',
          evidence: '同规模客户 ROI 数据',
          followUp: '三天后回访',
          tags: ['价格'],
        })
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  } as never)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
  } as never)
  ctx.provide('credentials', {
    describe: async () => ({ configured: true, writable: true, masked: '••••' }),
    resolve: async () => ({ value: 'sk-test', source: 'file' }),
    set: async () => {},
    unset: async () => {},
  } as never)
  return ctx
}

async function service (): Promise<MarketingService> {
  const home = await mkdtemp(join(tmpdir(), 'marketing-objection-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return MarketingService.create(fakeContext())
}

afterEach(async () => {
  prompts.length = 0
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('buildObjectionPrompt', () => {
  it('keeps the original JSON structure when no template is given', () => {
    const prompt = buildObjectionPrompt({
      objection: '价格太贵',
      product: '代运营服务',
      chatText: '客户：你们报价太高了',
      hasScreenshots: false,
    })
    expect(prompt).toContain('只输出一个 JSON 对象')
    for (const field of ['"customer"', '"stage"', '"diagnosis"', '"script"', '"evidence"', '"followUp"', '"tags"']) {
      expect(prompt).toContain(field)
    }
    expect(prompt).not.toContain('按「销售异议应对话术」模板组织输出')
    expect(prompt).not.toContain('销售异议应对话术')
  })

  it('adds the sales-pitch template requirement while keeping the same JSON structure', () => {
    const prompt = buildObjectionPrompt({
      objection: '价格太贵',
      product: '代运营服务',
      chatText: '客户：你们报价太高了',
      hasScreenshots: false,
      template: 'sales-pitch',
    })
    expect(prompt).toContain('按「销售异议应对话术」模板组织输出')
    expect(prompt).toContain('共情-证据-推进')
    expect(prompt).toContain('3 段应对话术')
    expect(prompt).toContain('只输出一个 JSON 对象')
    for (const field of ['"script"', '"evidence"', '"followUp"']) {
      expect(prompt).toContain(field)
    }
  })
})

describe('MarketingService.diagnoseObjection', () => {
  it('passes the sales-pitch template into the model prompt and stores the record', async () => {
    const app = await service()
    try {
      const record = await app.diagnoseObjection({
        objection: '价格太贵',
        product: '代运营服务',
        chatText: '客户：你们报价太高了',
        template: 'sales-pitch',
        model: { provider: 'deepseek', model: 'deepseek-chat' },
      }) as { id: number; diagnosis: string; script: string }
      expect(record.id).toBeGreaterThan(0)
      expect(record.diagnosis).toContain('预算')
      expect(prompts.length).toBe(1)
      expect(prompts[0]).toContain('按「销售异议应对话术」模板组织输出')
      expect(prompts[0]).toContain('共情-证据-推进')
      const state = await app.objectionState() as { records: Array<{ id: number }> }
      expect(state.records.some(row => row.id === record.id)).toBe(true)
    } finally {
      app.dispose()
    }
  })

  it('ignores unknown templates and keeps the standard prompt', async () => {
    const app = await service()
    try {
      await app.diagnoseObjection({
        objection: '价格太贵',
        product: '代运营服务',
        chatText: '',
        template: 'unknown-template',
        model: { provider: 'deepseek', model: 'deepseek-chat' },
      })
      expect(prompts.length).toBe(1)
      expect(prompts[0]).not.toContain('按「销售异议应对话术」模板组织输出')
    } finally {
      app.dispose()
    }
  })
})
