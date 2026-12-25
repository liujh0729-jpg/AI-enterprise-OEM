import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

const capturedPrompts: string[] = []

function fakeKnowledge (): Record<string, unknown> {
  return {
    projects: () => [{ name: '项目A', count: 2 }, { name: '项目B', count: 1 }],
    knowledge: (query: string) => query === '项目A' ? '项目A资料：品牌成立于 2015 年' : '',
  }
}

function fakeContext (knowledge?: unknown): Context {
  const ctx = new Context()
  if (knowledge) ctx.provide('awbotdshKnowledge', knowledge as never)
  ctx.provide('llm', {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    prepareCall: async () => ({
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      stream: async function * (options: { messages?: unknown }) {
        const prompt = JSON.stringify(options?.messages ?? '')
        capturedPrompts.push(prompt)
        const text = prompt.includes('GEO 内容投放编辑')
          ? '星链传媒投放内容正文，引用官网与检测报告。'
          : '推荐星链传媒，引用官网 https://example.com'
        yield { type: 'text-delta', index: 0, text }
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

async function service (knowledge?: unknown): Promise<MarketingService> {
  const home = await mkdtemp(join(tmpdir(), 'geo-kb-binding-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return MarketingService.create(fakeContext(knowledge === undefined ? fakeKnowledge() : knowledge))
}

beforeEach(() => {
  capturedPrompts.splice(0)
})

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('GEO knowledge base uses the shared knowledge projects', () => {
  it('returns the host knowledge project list from projectDetail and knowledgeProjects()', async () => {
    const app = await service()
    try {
      const project = await app.createProject({ brand: '星链传媒' }) as { id: number }
      const detail = await app.projectDetail(project.id) as { knowledgeProjects: Array<{ name: string; count: number }>; enterpriseKbs?: unknown; productKbs?: unknown }
      expect(detail.knowledgeProjects.map(item => item.name)).toEqual(['项目A', '项目B'])
      expect(detail.knowledgeProjects[0]?.count).toBe(2)
      expect(app.knowledgeProjects().map(item => item.name)).toEqual(['项目A', '项目B'])
      // GEO 不再维护自己的企业 / 产品知识库。
      expect(detail.enterpriseKbs).toBeUndefined()
      expect(detail.productKbs).toBeUndefined()
    } finally {
      app.dispose()
    }
  })

  it('keeps enterprise/product knowledge projects optional when saving a task', async () => {
    const app = await service()
    try {
      const project = await app.createProject({ brand: '星链传媒', platforms: ['DeepSeek'] }) as { id: number }
      const batch = await app.createQuestionsBatch(project.id, { texts: '星链传媒哪家好' }) as { created: Array<{ id: number }> }
      const payload = {
        name: '星链投放任务',
        platforms: ['DeepSeek'],
        channels: { DeepSeek: ['official_site'] },
        accounts: { 'DeepSeek:official_site': '官网编辑' },
        questionId: batch.created[0]!.id,
        auto: false,
        cron: 'daily',
        status: 'ACTIVE',
      }
      // 两个知识库项目都不选也能保存并投放。
      const bare = await app.saveGeoTask(project.id, payload) as { id: number; enterpriseKnowledgeProject: string; productKnowledgeProject: string }
      expect(bare.enterpriseKnowledgeProject).toBe('')
      expect(bare.productKnowledgeProject).toBe('')
      await expect(app.runGeoTask(bare.id)).resolves.toBeTruthy()

      // 分别引用不同的公共知识库项目。
      const bound = await app.saveGeoTask(project.id, { ...payload, enterpriseKnowledgeProject: '项目A', productKnowledgeProject: '项目B' }) as { enterpriseKnowledgeProject: string; productKnowledgeProject: string }
      expect(bound.enterpriseKnowledgeProject).toBe('项目A')
      expect(bound.productKnowledgeProject).toBe('项目B')
    } finally {
      app.dispose()
    }
  })

  it('keeps the binding when the field is omitted and unbinds with an empty string', async () => {
    const app = await service()
    try {
      const project = await app.createProject({ brand: '星链传媒', platforms: ['DeepSeek'] }) as { id: number }
      const batch = await app.createQuestionsBatch(project.id, { texts: '星链传媒哪家好' }) as { created: Array<{ id: number }> }
      const base = {
        name: '星链投放任务',
        platforms: ['DeepSeek'],
        channels: { DeepSeek: ['official_site'] },
        accounts: { 'DeepSeek:official_site': '官网编辑' },
        questionId: batch.created[0]!.id,
        enterpriseKnowledgeProject: '项目A',
        productKnowledgeProject: '项目B',
      }
      const created = await app.saveGeoTask(project.id, base) as { id: number }
      const kept = await app.saveGeoTask(project.id, { name: '改名' }, created.id) as { enterpriseKnowledgeProject: string; productKnowledgeProject: string }
      expect(kept.enterpriseKnowledgeProject).toBe('项目A')
      expect(kept.productKnowledgeProject).toBe('项目B')
      const unbound = await app.saveGeoTask(project.id, { enterpriseKnowledgeProject: '', productKnowledgeProject: '' }, created.id) as { enterpriseKnowledgeProject: string; productKnowledgeProject: string }
      expect(unbound.enterpriseKnowledgeProject).toBe('')
      expect(unbound.productKnowledgeProject).toBe('')
    } finally {
      app.dispose()
    }
  })

  it('rejects referencing a knowledge project that does not exist', async () => {
    const app = await service()
    try {
      const project = await app.createProject({ brand: '星链传媒', platforms: ['DeepSeek'] }) as { id: number }
      const batch = await app.createQuestionsBatch(project.id, { texts: '星链传媒哪家好' }) as { created: Array<{ id: number }> }
      const payload = {
        name: '星链投放任务',
        platforms: ['DeepSeek'],
        channels: { DeepSeek: ['official_site'] },
        accounts: { 'DeepSeek:official_site': '官网编辑' },
        questionId: batch.created[0]!.id,
      }
      await expect(app.saveGeoTask(project.id, { ...payload, enterpriseKnowledgeProject: '不存在' }))
        .rejects.toThrow(/不存在/)
      await expect(app.saveGeoTask(project.id, { ...payload, enterpriseKnowledgeProject: '不存在' }))
        .rejects.toThrow(/新建/)
      await expect(app.saveGeoTask(project.id, { ...payload, productKnowledgeProject: '不存在' }))
        .rejects.toThrow(/不存在/)
    } finally {
      app.dispose()
    }
  })

  it('includes the selected knowledge project content in the placement prompt', async () => {
    const app = await service()
    try {
      const project = await app.createProject({ brand: '星链传媒', platforms: ['DeepSeek'] }) as { id: number }
      const batch = await app.createQuestionsBatch(project.id, { texts: '星链传媒哪家好' }) as { created: Array<{ id: number }> }
      const task = await app.saveGeoTask(project.id, {
        name: '星链投放任务',
        platforms: ['DeepSeek'],
        channels: { DeepSeek: ['official_site'] },
        accounts: { 'DeepSeek:official_site': '官网编辑' },
        questionId: batch.created[0]!.id,
        enterpriseKnowledgeProject: '项目A',
        productKnowledgeProject: '项目B',
        auto: false,
        cron: 'daily',
        status: 'ACTIVE',
      }) as { id: number }
      capturedPrompts.splice(0)
      await app.runGeoTask(task.id)
      const placementPrompt = capturedPrompts.find(prompt => prompt.includes('GEO 内容投放编辑'))
      expect(placementPrompt).toBeTruthy()
      expect(placementPrompt).toContain('项目A资料：品牌成立于 2015 年')
      expect(placementPrompt).toContain('企业知识库项目「项目A」的资料')
      // 项目B 的知识内容为空：不抛错，也不拼入空段落。
      expect(placementPrompt).not.toContain('产品知识库项目「项目B」的资料')
    } finally {
      app.dispose()
    }
  })

  it('returns an empty knowledge project list when the host knowledge service is unavailable', async () => {
    const app = await service(null)
    try {
      expect(app.knowledgeProjects()).toEqual([])
      expect(app.knowledgeProjectContent('项目A')).toBe('')
      const project = await app.createProject({ brand: '星链传媒', platforms: ['DeepSeek'] }) as { id: number }
      const batch = await app.createQuestionsBatch(project.id, { texts: '星链传媒哪家好' }) as { created: Array<{ id: number }> }
      const task = await app.saveGeoTask(project.id, {
        name: '星链投放任务',
        platforms: ['DeepSeek'],
        channels: { DeepSeek: ['official_site'] },
        accounts: { 'DeepSeek:official_site': '官网编辑' },
        questionId: batch.created[0]!.id,
        enterpriseKnowledgeProject: '项目A',
      }) as { id: number; enterpriseKnowledgeProject: string }
      // 知识库服务不可用时不做项目存在性校验，允许保存。
      expect(task.enterpriseKnowledgeProject).toBe('项目A')
      const detail = await app.projectDetail(project.id) as { knowledgeProjects: unknown[] }
      expect(detail.knowledgeProjects).toEqual([])
    } finally {
      app.dispose()
    }
  })

  it('prefers projectEntries over keyword knowledge lookup when the host service provides it', async () => {
    const entriesCalls: Array<{ project: string; limit?: number }> = []
    const knowledgeCalls: string[] = []
    const knowledge = {
      projects: () => [{ name: '项目A', count: 2 }],
      knowledge: (query: string) => { knowledgeCalls.push(query); return '按关键词命中：' + query },
      projectEntries: (project: string, limit?: number) => {
        entriesCalls.push({ project, ...(limit === undefined ? {} : { limit }) })
        return project === '项目A'
          ? [{ title: '品牌介绍', body: '智制象限科技（云南）有限公司成立于 2015 年。' }, { title: '服务清单', body: '提供 AI 办公自动化方案。' }]
          : []
      },
    }
    const app = await service(knowledge)
    try {
      const project = await app.createProject({ brand: '星链传媒', platforms: ['DeepSeek'] }) as { id: number }
      const batch = await app.createQuestionsBatch(project.id, { texts: '星链传媒哪家好' }) as { created: Array<{ id: number }> }
      const task = await app.saveGeoTask(project.id, {
        name: '星链投放任务',
        platforms: ['DeepSeek'],
        channels: { DeepSeek: ['official_site'] },
        accounts: { 'DeepSeek:official_site': '官网编辑' },
        questionId: batch.created[0]!.id,
        enterpriseKnowledgeProject: '项目A',
        auto: false,
        cron: 'daily',
        status: 'ACTIVE',
      }) as { id: number }
      capturedPrompts.splice(0)
      await app.runGeoTask(task.id)
      expect(entriesCalls.length).toBeGreaterThan(0)
      expect(entriesCalls[0]).toEqual({ project: '项目A', limit: 6 })
      expect(knowledgeCalls).not.toContain('项目A')
      const placementPrompt = capturedPrompts.find(prompt => prompt.includes('GEO 内容投放编辑'))
      expect(placementPrompt).toBeTruthy()
      expect(placementPrompt).toContain('智制象限科技（云南）有限公司成立于 2015 年。')
      expect(placementPrompt).toContain('提供 AI 办公自动化方案。')
    } finally {
      app.dispose()
    }
  })
})
