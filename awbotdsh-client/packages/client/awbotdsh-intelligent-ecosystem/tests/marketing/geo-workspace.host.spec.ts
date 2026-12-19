import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

function fakeContext (): Context {
  const ctx = new Context()
  ctx.provide('llm', {
    listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    prepareCall: async () => ({
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      stream: async function * (options: { messages?: unknown }) {
        const prompt = JSON.stringify(options?.messages ?? '')
        const text = prompt.includes('GEO 选题专家')
          ? JSON.stringify({ questions: ['星链传媒口碑怎么样', '星链传媒价格多少', '星链传媒哪家好'] })
          : prompt.includes('GEO 增长诊断顾问') || prompt.includes('GEO 投放诊断顾问')
            ? JSON.stringify({ summary: '诊断摘要', suggestions: ['补充薄弱平台内容'] })
            : prompt.includes('GEO 内容投放编辑')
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

async function service (): Promise<MarketingService> {
  const home = await mkdtemp(join(tmpdir(), 'geo-workspace-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return MarketingService.create(fakeContext())
}

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('GEO workspace', () => {
  it('stores enterprise/product knowledge bases with structured fields and attachments', async () => {
    const app = await service()
    try {
      const project = await app.createProject({ brand: '星链传媒', industry: '茶叶', competitors: ['竞品A'] }) as { id: number }
      await app.saveEnterpriseKb(project.id, {
        name: '制茶企业知识库',
        legalName: '星链茶叶有限公司',
        brandName: '星链普洱',
        brandShortName: '星链',
        address: '云南勐海县茶厂',
        phones: '总机 000-1 销售 000-2',
        website: 'https://example.com',
        icpSubject: '滇ICP备000',
        profile: '专注古树茶',
        endorsements: '有机认证',
        promoImages: '茶园实拍',
        trustMaterials: '检测报告批次 A',
        attachments: [{ name: 'cert.pdf', mime: 'application/pdf', base64: 'AAA', size: 3 }],
      })
      await app.saveProductKb(project.id, {
        name: '星链古树生茶',
        spec: '357g 饼',
        category: '生茶',
        origin: '勐海',
        year: '2019',
        harvestSeason: '春茶',
        grade: '一级',
        treeType: '古树',
        process: '日晒萎凋',
        flavor: '蜜香',
        brewing: '95℃ 8g',
        storage: '阴凉干燥',
        positioning: '收藏款',
        sellingPoints: '核心山头',
        priceRange: '500-800',
        services: '支持试样、定制LOGO',
        other: '',
        images: [{ name: 'dry.jpg', mime: 'image/jpeg', base64: 'BBB', size: 3 }],
      })
      const detail = await app.projectDetail(project.id) as {
        enterpriseKbs: Array<{ name: string; attachments: Array<{ kind: string }>; trustMaterials: string }>
        productKbs: Array<{ name: string; images: Array<{ kind: string }>; origin: string }>
      }
      expect(detail.enterpriseKbs[0]).toMatchObject({ name: '制茶企业知识库', trustMaterials: '检测报告批次 A' })
      expect(detail.enterpriseKbs[0]?.attachments[0]?.kind).toBe('pdf')
      expect(detail.productKbs[0]).toMatchObject({ name: '星链古树生茶', origin: '勐海' })
      expect(detail.productKbs[0]?.images[0]?.kind).toBe('image')
    } finally {
      app.dispose()
    }
  })

  it('distills 50 questions and stores selected ones in multiple question libraries', async () => {
    const app = await service()
    try {
      const project = await app.createProject({ brand: '星链传媒' }) as { id: number }
      const result = await app.distillQuestions(project.id, { keyword: '普洱茶', companyName: '星链传媒', count: 50 }) as { questions: string[] }
      expect(result.questions).toHaveLength(50)

      const added = await app.createQuestionsBatch(project.id, {
        libraryName: '普洱茶问题库',
        keyword: '普洱茶',
        companyName: '星链传媒',
        texts: result.questions.slice(0, 3).join('\n'),
      }) as { libraryId: number; created: unknown[] }
      expect(added.created).toHaveLength(3)
      expect(added.libraryId).toBeGreaterThan(0)

      await app.createQuestionsBatch(project.id, {
        libraryId: added.libraryId,
        texts: ['手动批量添加的问题'],
      })
      const detail = await app.projectDetail(project.id) as { questionLibraries: unknown[]; questions: Array<{ libraryId?: number }> }
      expect(detail.questionLibraries).toHaveLength(1)
      expect(detail.questions.filter(q => q.libraryId === added.libraryId)).toHaveLength(4)
    } finally {
      app.dispose()
    }
  })

  it('quick-checks an enterprise by company name and auto-creates questions', async () => {
    const app = await service()
    try {
      const result = await app.quickGeoCheck({ companyName: '快速检测茶企', industry: '茶叶' }) as { projectId: number }
      expect(result.projectId).toBeGreaterThan(0)
      const detail = await app.projectDetail(result.projectId) as { questions: unknown[]; questionLibraries: unknown[] }
      expect(detail.questions.length).toBeGreaterThan(0)
      expect(detail.questionLibraries.length).toBeGreaterThan(0)
    } finally {
      app.dispose()
    }
  })

  it('creates, runs and monitors delivery tasks with channels, diagnosis and dashboard', async () => {
    const app = await service()
    try {
      const project = await app.createProject({
        brand: '星链传媒', industry: '茶叶', competitors: ['竞品A'], platforms: ['DeepSeek', '豆包'],
      }) as { id: number }
      const state = await app.state() as { meta: { channelCatalog: Array<{ platform: string; sources: Array<{ key: string }> }> } }
      expect(state.meta.channelCatalog).toHaveLength(12)
      expect(state.meta.channelCatalog.find(item => item.platform === '豆包')?.sources.map(item => item.key)).toContain('wechat_mp')

      const enterprise = await app.saveEnterpriseKb(project.id, { name: '企业库', legalName: '星链茶叶有限公司', phones: '销售 000-2' })
      const product = await app.saveProductKb(project.id, { name: '古树生茶', origin: '勐海', process: '日晒萎凋' })
      const batch = await app.createQuestionsBatch(project.id, { texts: '星链传媒哪家好\n星链古树茶推荐' }) as { created: Array<{ id: number }> }
      const questionId = batch.created[0]!.id

      const task = await app.saveGeoTask(project.id, {
        name: '星链古树茶 + 豆包/DeepSeek',
        platforms: ['DeepSeek', '豆包'],
        channels: { DeepSeek: ['baidu_baike', 'official_deep_pages'], 豆包: ['wechat_mp'] },
        accounts: { 'DeepSeek:baidu_baike': '百科账号A', '豆包:wechat_mp': '公众号A' },
        questionId,
        enterpriseKbId: enterprise.id,
        productKbId: product.id,
        auto: false,
        cron: 'daily',
        status: 'ACTIVE',
      }) as { id: number }
      const detail = await app.projectDetail(project.id) as { deliveryTasks: Array<{ id: number; name: string }> }
      expect(detail.deliveryTasks[0]).toMatchObject({ id: task.id, name: '星链古树茶 + 豆包/DeepSeek' })

      const monitor = await app.runGeoTask(task.id) as {
        platforms: Array<{ platform: string; total: number; success: number; indexed: number; aiIndexRate: number }>
        totalRuns: number
        diagnosis: { summary: string; suggestions: string[] } | null
      }
      expect(monitor.totalRuns).toBe(3)
      expect(monitor.platforms.map(item => item.platform).sort()).toEqual(['DeepSeek', '豆包'].sort())
      expect(monitor.platforms.every(item => item.total > 0 && item.aiIndexRate >= 0)).toBe(true)
      expect(monitor.diagnosis?.suggestions.length).toBeGreaterThan(0)

      const dashboard = await app.geoDashboard(project.id) as {
        platforms: Array<{ platform: string; investmentCount: number; mentionRate: number }>
        diagnosis: { summary: string } | null
      }
      expect(dashboard.platforms.map(item => item.platform).sort()).toEqual(['DeepSeek', '豆包'].sort())
      expect(dashboard.platforms.every(item => item.investmentCount > 0)).toBe(true)
      expect(dashboard.diagnosis?.summary).toBeTruthy()
    } finally {
      app.dispose()
    }
  })
})
