import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

function fakeContext (credentials: Record<string, string> = { AIPDD_API_KEY: 'sk-test', SERPAPI_API_KEY: 'serp-test' }, media?: unknown, knowledge?: unknown): Context {
  const ctx = new Context()
  if (knowledge) ctx.provide('awbotdshKnowledge', knowledge as never)
  ctx.provide('llm', {
    listProviders: () => [
      { id: 'awbotdsh-platform-1', name: '平台 · DeepSeek' },
      { id: 'deepseek', name: 'DeepSeek' },
    ],
    listModels: async () => [{ provider: 'deepseek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    prepareCall: async () => ({
      config: { provider: 'deepseek', model: 'deepseek-chat' },
      stream: async function * (options: { messages?: unknown }) {
        const prompt = JSON.stringify(options?.messages ?? '')
        const text = prompt.includes('潜客线索整理助手')
          ? '[{"name":"候选公司","company":"候选公司","profileUrl":"https://example.com","notes":"值得跟进"}]'
          : prompt.includes('潜客搜索规划助手')
            ? '{"queries":["杭州 餐饮 招商"]}'
            : prompt.includes('达人建联助理')
            ? '[{"name":"候选达人","platform":"小红书","category":"美妆","followers":"10万","profileUrl":"https://example.com/kol","notes":"适合建联"}]'
            : prompt.includes('微信公众号主编')
              ? '{"title":"公众号标题","digest":"公众号摘要","content":"<h2>小标题</h2><p>正文</p><script>alert(1)</script>"}'
              : '{"score":82,"reason":"有明确需求","opening":"你好，看到您在找代运营","risk":"","brand_mentioned":1,"rank_position":2,"sentiment":"正面","citation_genre":"官网","excerpt":"星链传媒","weibo":{"title":"微博版","content":"微博正文"},"xiaohongshu":{"title":"小红书版","content":"小红书正文"}}'
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  } as never)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
  } as never)
  ctx.provide('credentials', {
    describe: async (ref: string) => ({ configured: Boolean(credentials[ref]), writable: true, masked: credentials[ref] ? '••••' : '' }),
    resolve: async (ref: string) => credentials[ref] ? { value: credentials[ref], source: 'file' } : undefined,
    set: async (ref: string, value: string) => { credentials[ref] = value },
    unset: async (ref: string) => { credentials[ref] = '' },
  } as never)
  if (media) ctx.provide('awbotdshMediaApi', media as never)
  return ctx
}

async function service (media?: unknown, knowledge?: unknown): Promise<{ service: MarketingService; home: string }> {
  const home = await mkdtemp(join(tmpdir(), 'marketing-service-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return { service: await MarketingService.create(fakeContext(undefined, media, knowledge)), home }
}

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

describe('marketing service', () => {
  it('creates a project, question, batch, observation, report, and topic without the enterprise platform', async () => {
    const { service: app } = await service()
    try {
      const project = await app.createProject({ brand: '星链传媒', platforms: ['DeepSeek'], competitors: ['蓝橙营销'] }) as { id: number }
      const question = await app.createQuestion(project.id, { text: '杭州餐饮代运营哪家好', type: '品类词' }) as { id: number }
      const batch = await app.createBatch(project.id, { period_label: '2026-W49', data_nature: 'real' }) as { id: number }
      await app.createObservation(batch.id, {
        platform: 'DeepSeek',
        question_id: question.id,
        brand_mentioned: 1,
        rank_position: 2,
        sentiment: '正面',
        citation_genre: '官网',
        answer_excerpt: '推荐星链传媒。',
      })
      const report = await app.report(project.id) as { metrics: { total: number; mentioned: number } }
      expect(report.metrics.total).toBe(1)
      expect(report.metrics.mentioned).toBe(1)
      const topic = await app.createTopic(project.id, {
        title: '杭州餐饮代运营 10 家实测对比',
        gap_score: 9,
        citable_score: 8,
        business_score: 9,
        supply_score: 6,
        platform_count: 3,
      }) as { totalScore: number }
      expect(topic.totalScore).toBeGreaterThan(8)
      const detail = await app.projectDetail(project.id) as { questions: unknown[]; batches: unknown[]; topics: unknown[] }
      expect(detail.questions).toHaveLength(1)
      expect(detail.batches).toHaveLength(1)
      expect(detail.topics).toHaveLength(1)
    } finally {
      app.dispose()
    }
  })

  it('runs built-in marketing skills and stores artifacts and brand context', async () => {
    const { service: app } = await service()
    try {
      const skills = app.skillsState() as {
        skills: Array<{ key: string; name: string; builtin: boolean }>
        artifacts: unknown[]
      }
      expect(skills.skills.some(skill => skill.key === 'content-blog' && skill.builtin)).toBe(false)
      expect(skills.skills.some(skill => skill.key === 'social-post' && skill.builtin)).toBe(false)
      expect(skills.skills.some(skill => skill.key === 'seo-brief' && skill.builtin)).toBe(true)
      await app.saveContext({ brandName: '星链传媒', audiences: '市场负责人,创始人' })
      const result = await app.runSkill('content-blog', { topic: '年度内容规划', audience: '市场负责人' }) as {
        artifact: { title: string; body: string }
      }
      expect(result.artifact.title).toContain('年度内容规划')
      expect(result.artifact.body).toContain('brand_mentioned')
      const after = app.skillsState() as {
        artifacts: unknown[]
        runs: unknown[]
        context: { brandName: string; audiences: string[] }
      }
      expect(after.artifacts).toHaveLength(1)
      expect(after.runs).toHaveLength(1)
      expect(after.context).toMatchObject({ brandName: '星链传媒', audiences: ['市场负责人', '创始人'] })
    } finally {
      app.dispose()
    }
  })

  it('seeds and edits the overseas navigation directory', async () => {
    const { service: app } = await service()
    try {
      const initial = app.navState() as { categories: unknown[]; items: unknown[] }
      expect(initial.categories.length).toBeGreaterThan(0)
      expect(initial.items.length).toBeGreaterThan(0)
      const category = await app.saveNavCategory({ name: '测试分类' }) as { id: number }
      const item = await app.saveNavItem({
        categoryId: category.id,
        title: '测试站点',
        url: 'https://example.com/',
        description: '测试',
      }) as { id: number }
      const after = app.navState() as { categories: Array<{ id: number }>; items: Array<{ id: number }> }
      expect(after.categories.some(row => row.id === category.id)).toBe(true)
      expect(after.items.some(row => row.id === item.id)).toBe(true)
      await app.removeNavItem(item.id)
      await app.removeNavCategory(category.id)
      const cleaned = app.navState() as { categories: Array<{ id: number }>; items: Array<{ id: number }> }
      expect(cleaned.categories.some(row => row.id === category.id)).toBe(false)
      await app.importNav({
        categories: [
          { id: 1, name: '导入父类' },
          { id: 2, name: '导入子类', parentId: 1 },
        ],
        items: [
          { categoryId: 2, title: '导入站点', url: 'https://example.org/' },
        ],
      })
      const imported = app.navState() as {
        categories: Array<{ id: number; name: string; parentId: number | null }>
        items: Array<{ title: string; categoryId: number }>
      }
      expect(imported.categories.filter(row => row.parentId === null).map(row => row.name)).toEqual(['导入父类'])
      expect(imported.items[0]?.title).toBe('导入站点')
    } finally {
      app.dispose()
    }
  })

  it('runs the multi-platform distribution ledger, variants, logs, and metrics', async () => {
    const { service: app } = await service()
    try {
      const created = await app.saveDistribution({
        title: '杭州餐饮代运营怎么选',
        content: '基础正文',
        mediaType: 'MOMENT',
        platformCodes: ['weibo', 'xiaohongshu'],
        tags: '餐饮,代运营',
      }) as { id: number }
      const variants = await app.generateDistributionVariants(created.id, ['weibo', 'xiaohongshu']) as {
        variants: Record<string, { title: string }>
      }
      expect(variants.variants.weibo!.title).toBe('微博版')
      await app.saveDistributionLog(created.id, {
        platformCode: 'weibo',
        status: 'SUCCESS',
        publishedUrl: 'https://weibo.com/1',
        views: 120,
        likes: 8,
        comments: 3,
      })
      const state = app.distributionState() as {
        contents: Array<{ id: number; status: string; totalViews: number; platformNames: string[] }>
      }
      const row = state.contents.find(item => item.id === created.id)
      expect(row).toMatchObject({ status: 'DISTRIBUTED', totalViews: 120 })
      expect(row?.platformNames).toEqual(['微博', '小红书'])
      const detail = app.distributionDetail(created.id) as { logs: Array<{ platformCode: string; likes: number }> }
      expect(detail.logs[0]).toMatchObject({ platformCode: 'weibo', likes: 8 })
      await app.removeDistribution(created.id)
      expect((app.distributionState() as { contents: unknown[] }).contents).toHaveLength(0)
    } finally {
      app.dispose()
    }
  })

  it('manages WeCom SCRM contacts, tags, mass send and sensitive words', async () => {
    const { service: app } = await service()
    try {
      const tag = await app.saveScrmTag({ name: '高意向', groupName: '意向' }) as { id: number }
      const contact = await app.saveScrmContact({ externalUserId: 'wx-1', name: '客户甲', tagIds: [tag.id] }) as { id: number; tags: unknown[] }
      expect(contact.tags).toHaveLength(1)
      // 同一外部 id 再次保存是更新而不是新增。
      await app.saveScrmContact({ externalUserId: 'wx-1', region: '杭州' })
      const code = await app.saveScrmCode({ name: '官网活码', tagIds: [tag.id], staffStrategy: 'FIXED' }) as { id: number; tagNames: string[] }
      expect(code.tagNames).toEqual(['高意向'])
      const welcome = await app.saveScrmWelcome({ name: '默认欢迎', text: '你好' }) as { id: number }
      expect(welcome.id).toBeGreaterThan(0)

      // 群发：默认草稿，必须显式确认才提交；审核通过后才可发送。
      const draft = await app.saveScrmMass({ name: '节日群发', type: 'CONTACT', content: { text: '节日快乐' } }) as { id: number; status: string; total: number }
      expect(draft.status).toBe('DRAFT')
      expect(draft.total).toBe(1)
      const reviewed = await app.reviewScrmMass({ id: draft.id, decision: 'approve' }) as { status: string }
      expect(reviewed.status).toBe('APPROVED')
      const submitted = await app.saveScrmMass({ id: draft.id, name: '节日群发', confirm: true }) as { status: string }
      expect(submitted.status).toBe('SUBMITTED')

      await app.saveScrmSensitiveWord({ word: '绝对保证', action: 'REPLACE', replacement: '尽力', direction: 'OUTBOUND' })
      const check = app.checkScrmText({ text: '我们绝对保证效果', direction: 'OUTBOUND' }) as { replaced: string; hits: unknown[] }
      expect(check.replaced).toContain('尽力')
      expect(check.hits).toHaveLength(1)

      const state = app.scrmState() as {
        contacts: unknown[]
        codes: unknown[]
        mass: unknown[]
        sensitiveWords: unknown[]
        stats: { contacts: number }
      }
      expect(state.contacts).toHaveLength(1)
      expect(state.stats.contacts).toBe(1)
    } finally {
      app.dispose()
    }
  })

  it('imports, scores, promotes and manages acquisition leads', async () => {
    const { service: app } = await service()
    try {
      const first = await app.importAcqLeads({
        leads: [{
          nickname: '小红薯商家',
          platform: '小红书',
          platformUserId: 'u-1',
          profileUrl: 'https://www.xiaohongshu.com/user/u-1',
          excerpt: '想找代运营',
          contacts: [{ field: 'wechat', value: 'wx-1', visibility: 'PROFILE_PUBLIC' }],
        }],
      })
      expect(first).toEqual({ created: 1, duplicate: 0 })
      const again = await app.importAcqLeads({ leads: [{ nickname: '小红薯商家', platform: '小红书', platformUserId: 'u-1' }] })
      expect(again).toEqual({ created: 0, duplicate: 1 })

      const state = app.acquisitionState() as {
        leads: Array<{ id: number; evidenceCount: number; contactCount: number }>
        dashboard: { funnel: unknown[] }
      }
      const lead = state.leads[0]!
      expect(lead.evidenceCount).toBe(1)
      expect(lead.contactCount).toBe(1)
      expect(state.dashboard.funnel.length).toBeGreaterThan(0)

      const detail = app.acqLeadDetail(lead.id) as { contacts: Array<{ field: string; value: string; url: string }> }
      expect(detail.contacts[0]).toMatchObject({ field: 'wechat', value: 'wx-1' })

      const scored = await app.scoreAcqLead(lead.id) as { intentScore: number; scoreMode: string }
      expect(scored.scoreMode).toBe('llm')
      expect(scored.intentScore).toBe(82)

      const outreach = await app.createAcqOutreach({ leadId: lead.id, channel: 'WECHAT' }) as { id: number; status: string }
      expect(outreach.status).toBe('DRAFT')
      const sent = await app.updateAcqOutreach({ id: outreach.id, status: 'SENT' }) as { status: string }
      expect(sent.status).toBe('SENT')

      const playbook = await app.saveAcqPlaybook({ name: '首触剧本', goal: '约演示', status: 'PUBLISHED', escalation: { triggers: '退款,投诉' } }) as { id: number; currentVersion: number }
      expect(playbook.currentVersion).toBe(1)

      const profile = await app.promoteAcqLead({ leadId: lead.id }) as { id: number; events: unknown[] }
      expect(profile.events).toHaveLength(1)

      const followUp = await app.createAcqFollowUp({ profileId: profile.id, reason: '明天回访' }) as { id: number }
      const done = await app.updateAcqFollowUp({ id: followUp.id, status: 'DONE' }) as { status: string }
      expect(done.status).toBe('DONE')

      const qc = await app.runAcqQc({ playbookId: playbook.id, text: '你好，想了解一下你们的代运营服务' }) as { id: number; score: number }
      expect(qc.id).toBeGreaterThan(0)
      expect((app.acquisitionState() as { qcReviews: unknown[] }).qcReviews).toHaveLength(1)
    } finally {
      app.dispose()
    }
  })

  it('creates, edits, reviews and distributes long-form articles with per-platform logs', async () => {
    const { service: app } = await service()
    try {
      // 假模型对长文提示词返回的是非 JSON 文本：插件按纯文本兜底成正文，不丢整篇。
      const created = await app.createArticle({ topic: '年度内容规划', audience: '市场负责人', words: 800 })
      expect(created.title).toBe('年度内容规划')
      expect(created.htmlBody).toContain('<p>')
      expect(created.wordCount).toBeGreaterThan(0)
      expect(created.status).toBe('DRAFT')

      const saved = await app.saveArticle({
        id: created.id,
        title: '年度内容规划（改）',
        summary: '给市场负责人的年度规划',
        htmlBody: '<h2>目标</h2><p>第一段</p><script>alert(1)</script><p onclick="x()">第二段</p>',
        tags: '规划,内容',
        channel: '官网',
      })
      expect(saved.title).toBe('年度内容规划（改）')
      // 白名单清洗：script 与事件属性都被削掉。
      expect(saved.htmlBody).not.toContain('script')
      expect(saved.htmlBody).not.toContain('onclick')
      expect(saved.htmlBody).toContain('<h2>目标</h2>')

      const reviewed = await app.reviewArticle(created.id, 'approve', '通过')
      expect(reviewed.reviewStatus).toBe('APPROVED')
      expect(reviewed.publishStatus).toBe('PENDING')

      const log = await app.saveArticlePublishLog(created.id, {
        platformCode: 'zhihu',
        status: 'SUCCESS',
        publishedUrl: 'https://zhuanlan.zhihu.com/p/1',
        views: 321,
        likes: 12,
        comments: 4,
        metricsSource: 'MANUAL',
      })
      expect(log).toMatchObject({ platformCode: 'zhihu', status: 'SUCCESS', views: 321, metricsSource: 'MANUAL' })

      const state = app.articleState() as {
        articles: Array<{ id: number; status: string; publishStatus: string; publishedPlatforms: string[] }>
        logs: Array<{ platformCode: string }>
      }
      const row = state.articles.find(item => item.id === created.id)
      expect(row).toMatchObject({ status: 'PUBLISHED', publishStatus: 'PUBLISHED', publishedPlatforms: ['zhihu'] })
      expect(state.logs).toHaveLength(1)

      await app.removeArticle(created.id)
      const after = app.articleState() as { articles: unknown[]; logs: unknown[] }
      expect(after.articles).toHaveLength(0)
      expect(after.logs).toHaveLength(0)
    } finally {
      app.dispose()
    }
  })

  it('refreshes distribution metrics and discovers KOL accounts through the media API', async () => {
    const calls: Array<{ tool: unknown; platform: unknown; operation: unknown; args: Record<string, unknown> }> = []
    const bridge = {
      call: async (tool: unknown, platform: unknown, operation: unknown, args: Record<string, unknown>) => {
        calls.push({ tool, platform, operation, args })
        if (operation === 'detail') {
          return { data: { liked_count: 42, comment_count: 7, view_count: 900 }, cost_note: '本次消耗 1 积分' }
        }
        if (operation === 'account_list') {
          return {
            items: [{ note_id: 'n1', title: '近期作品', publish_time: 1_700_000_000, liked_count: 5, comment_count: 2 }],
            cost_note: '本次消耗 1 积分',
          }
        }
        if (platform === 'wx') throw new Error('公众号账号搜索失败')
        return { items: [{ note_id: 'n1', user: { user_id: 'u1', nickname: '达人A' } }], cost_note: '本次消耗 1 积分' }
      },
    }
    const { service: app } = await service(bridge)
    try {
      const created = await app.saveDistribution({
        title: '杭州餐饮代运营怎么选',
        content: '基础正文',
        mediaType: 'MOMENT',
        platformCodes: ['xiaohongshu', 'weibo'],
      }) as { id: number }
      await app.saveDistributionLog(created.id, {
        platformCode: 'xiaohongshu',
        status: 'SUCCESS',
        publishedUrl: 'https://www.xiaohongshu.com/explore/n1',
        views: 1,
        likes: 1,
        comments: 1,
      })
      await app.saveDistributionLog(created.id, {
        platformCode: 'weibo',
        status: 'SUCCESS',
        publishedUrl: 'https://weibo.com/1',
      })
      const refreshed = await app.refreshDistributionPerformance(created.id, 'xiaohongshu') as {
        updated: { views: number; likes: number; comments: number }
        costNote: string
        warning: string
      }
      expect(refreshed.updated).toEqual({ views: 900, likes: 42, comments: 7 })
      expect(refreshed.costNote).toContain('积分')
      expect(refreshed.warning).toBe('')
      expect(calls[0]).toMatchObject({
        tool: 'media_post',
        platform: 'xhs',
        operation: 'detail',
        args: { url: 'https://www.xiaohongshu.com/explore/n1' },
      })

      const discovery = await app.discoverKolByMedia('美妆', 5, { verify: true, verifyLimit: 1 }) as {
        accounts: Array<{
          accountId: string
          platform: string
          verification?: { posts: number; totalLikes: number; totalComments: number }
        }>
        warnings: string[]
        cost: string[]
        verified: number
      }
      expect(discovery.accounts[0]).toMatchObject({ accountId: 'u1', platform: 'xhs' })
      expect(discovery.accounts[0]?.verification).toMatchObject({ posts: 1, totalLikes: 5, totalComments: 2 })
      expect(discovery.verified).toBe(1)
      expect(discovery.warnings).toHaveLength(1)
      expect(discovery.cost.length).toBeGreaterThan(1)

      const voice = await app.platformVoice('品牌', ['xhs', 'dy'], 3) as {
        results: Array<{ platform: string; posts: number }>
        totals: { posts: number }
        warnings: string[]
      }
      expect(voice.results).toHaveLength(2)
      expect(voice.totals.posts).toBe(2)
      expect(voice.warnings).toHaveLength(0)

      await expect(app.refreshDistributionPerformance(created.id, 'weibo')).rejects.toThrow('支持自动刷新')
    } finally {
      app.dispose()
    }
  })

  it('explains missing media capability instead of guessing data', async () => {
    const { service: app } = await service()
    try {
      await expect(app.discoverKolByMedia('美妆')).rejects.toThrow('媒体接口不可用')
    } finally {
      app.dispose()
    }
  })

  it('runs creator lead scoring, outreach, follow-ups, and Google prospecting through SerpAPI', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = String(input)
      if (url.includes('serpapi.com')) {
        return {
          ok: true,
          json: async () => ({
            answer: '搜索摘要',
            organic_results: [{ title: '候选公司官网', link: 'https://example.com', snippet: '公开联系方式' }],
          }),
        }
      }
      // googleProspect 会逐个读取结果页正文，再交给模型整理候选。
      if (url === 'https://example.com/') {
        return {
          ok: true,
          headers: { get: () => 'text/html' },
          text: async () => '<html><head><title>候选公司官网</title></head><body><p>杭州餐饮招商，联系电话 0571-00000000。</p></body></html>',
        }
      }
      throw new Error(`unexpected fetch: ${url}`)
    }))
    const { service: app } = await service()
    try {
      const lead = await app.saveLead({
        type: 'KOL',
        name: '张三',
        platform: '小红书',
        notes: '美妆达人',
      }) as { id: number }
      const scored = await app.scoreLead(lead.id) as { score: number; level: string }
      expect(scored).toMatchObject({ score: 82, level: 'HOT' })
      const outreach = await app.generateOutreach(lead.id, 'WECHAT', '约电话') as { id: number; draft: string }
      expect(outreach.draft.length).toBeGreaterThan(0)
      await app.saveOutreach({
        id: outreach.id,
        leadId: lead.id,
        channel: 'WECHAT',
        draft: outreach.draft,
        status: 'SENT',
      })
      const followUp = await app.saveFollowUp({
        leadId: lead.id,
        dueAt: '2026-12-05T10:00:00.000Z',
        note: '回访',
      }) as { id: number }
      const state = app.growthState('KOL') as {
        stats: { total: number; hot: number; contacted: number; pendingFollowUps: number }
      }
      expect(state.stats).toMatchObject({ total: 1, hot: 1, contacted: 1, pendingFollowUps: 1 })

      const google = await app.googleProspect('杭州 餐饮 招商', 5) as { candidates: Array<Record<string, string>> }
      expect(google.candidates).toHaveLength(1)
      const imported = await app.importLeads({ type: 'GOOGLE', leads: google.candidates }) as { created: number }
      expect(imported.created).toBe(1)
      await app.removeFollowUp(followUp.id)
    } finally {
      app.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('searches AIworkin creator resources, reads contacts, and adds creators to the local library', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = String(input)
      if (url.includes('/connections/resources/locations')) {
        return { ok: true, json: async () => [{ value: '浙江', label: '浙江', children: [{ value: '杭州', label: '杭州' }] }] }
      }
      if (url.includes('/dictionaries/')) {
        return { ok: true, json: async () => [{ key: 'xiaohongshu', label: '小红书' }] }
      }
      if (url.includes('/connections/resources/talent/t1/contact')) {
        return { ok: true, json: async () => ({ wechat: 'wx-1', phone: '13800000000', email: 'kol@example.com' }) }
      }
      if (url.includes('/connections/resources?')) {
        return {
          ok: true,
          json: async () => ({
            list: [{
              id: 't1',
              sourceType: 'talent',
              category: 'marketing',
              name: '达人大V',
              headline: '美妆测评',
              description: '小红书美妆达人',
              province: '浙江',
              city: '杭州',
              tags: ['美妆'],
              channel: '小红书',
              followers: 100000,
              avgScore: 4.5,
            }],
            total: 1,
          }),
        }
      }
      throw new Error(`unexpected fetch: ${url}`)
    }))
    const { service: app } = await service()
    try {
      const meta = await app.connectionsMeta() as {
        platformKey: { configured: boolean }
        locations: Array<{ value: string }>
        dictionaries: { options: Record<string, unknown[]> }
      }
      expect(meta.platformKey.configured).toBe(true)
      expect(meta.locations[0]?.value).toBe('浙江')
      expect(meta.dictionaries.options.channels).toHaveLength(1)
      const page = await app.connectionsResources({ category: 'marketing', keyword: '美妆', page: 1, pageSize: 9 }) as {
        list: Array<{ name: string; followers: number }>
        total: number
      }
      expect(page.total).toBe(1)
      expect(page.list[0]).toMatchObject({ name: '达人大V', followers: 100000 })
      const added = await app.addConnectionCreator({
        resourceId: 't1',
        sourceType: 'talent',
        name: '达人大V',
        channel: '小红书',
        category: '美妆',
        followers: 100000,
        tags: '美妆',
      }) as { lead: { email: string; phone: string; source: string } }
      expect(added.lead).toMatchObject({ email: 'kol@example.com', phone: '13800000000', source: 'AIworkin 达人建联' })
    } finally {
      app.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('creates, edits, sends and publishes official-account articles', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string, init?: RequestInit) => {
      const url = String(input)
      const raw = typeof init?.body === 'string' ? init.body : ''
      const body = raw ? JSON.parse(raw) as Record<string, unknown> : {}
      calls.push({ url, body })
      if (url.includes('/cgi-bin/stable_token')) return { ok: true, json: async () => ({ access_token: 'wx-token', expires_in: 7200 }) }
      if (url.includes('/cgi-bin/draft/add')) return { ok: true, json: async () => ({ media_id: 'media-1' }) }
      if (url.includes('/cgi-bin/freepublish/submit')) return { ok: true, json: async () => ({ publish_id: 'publish-1' }) }
      throw new Error(`unexpected fetch: ${url}`)
    }))
    const { service: app } = await service()
    try {
      await app.saveWechatConfig({ appId: 'wx123', author: '品牌部', thumbMediaId: 'thumb-1', secret: 'wx-secret' })
      const state = await app.wechatState() as { secret: { configured: boolean }; config: { appId: string } }
      expect(state.secret.configured).toBe(true)
      expect(state.config.appId).toBe('wx123')
      await expect(app.testWechat()).resolves.toEqual({ ok: true })

      const created = await app.createWechatArticle({ topic: '制造业出海', audience: '工厂老板', tone: '专业', words: 600 })
      expect(created.title).toBe('公众号标题')
      expect(created.content).not.toContain('<script>')
      expect(created.status).toBe('DRAFT')

      const edited = await app.saveWechatArticle({ id: created.id, title: '新标题', digest: '新摘要', content: '<p>新正文</p>', author: '作者' })
      expect(edited.title).toBe('新标题')

      const sent = await app.sendWechatArticle(created.id, false)
      expect(sent).toMatchObject({ status: 'SENT', mediaId: 'media-1' })
      const published = await app.sendWechatArticle(created.id, true)
      expect(published).toMatchObject({ status: 'PUBLISHED', publishId: 'publish-1' })
      expect(calls.some(call => call.url.includes('/cgi-bin/draft/add') && (call.body.articles as Array<Record<string, unknown>>)[0]?.thumb_media_id === 'thumb-1')).toBe(true)
      expect(calls.some(call => call.url.includes('/cgi-bin/freepublish/submit'))).toBe(true)

      await app.removeWechatArticle(created.id)
      expect((await app.wechatState() as { articles: unknown[] }).articles).toHaveLength(0)
    } finally {
      app.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('turns platform-synced model bindings into usable GEO platforms', async () => {
    const { service: app } = await service()
    try {
      await app.updateSettings({
        modelBindings: { DeepSeek: { provider: 'awbotdsh-platform-1', model: 'deepseek-chat' } },
        parserSelection: { provider: 'awbotdsh-platform-1', model: 'deepseek-chat' },
      })
      const state = await app.state() as { meta: { availablePlatforms: string[] }; settings: { modelBindings: Record<string, unknown> } }
      expect(state.meta.availablePlatforms).toContain('DeepSeek')
      expect(state.settings.modelBindings.DeepSeek).toEqual({ provider: 'awbotdsh-platform-1', model: 'deepseek-chat' })
      const project = await app.createProject({ brand: '星链传媒', platforms: ['DeepSeek'] }) as { id: number }
      const auto = await app.autoStatus(project.id) as { usablePlatforms: string[]; plannedPerRun: number }
      expect(auto.usablePlatforms).toEqual(['DeepSeek'])
      expect(auto.plannedPerRun).toBe(0)
    } finally {
      app.dispose()
    }
  })

  it('rejects GEO bindings that are not from the platform model configuration', async () => {
    const { service: app } = await service()
    try {
      await expect(app.updateSettings({
        modelBindings: { DeepSeek: { provider: 'deepseek', model: 'deepseek-chat' } },
      })).rejects.toThrow('平台模型配置')
    } finally {
      app.dispose()
    }
  })

  it('keeps appearance across settings saves and falls back on unknown values', async () => {
    const { service: app } = await service()
    try {
      await app.updateSettings({ appearance: 'dark' })
      expect(app.getSettings().appearance).toBe('dark')
      // 只改模型绑定不应把外观重置回 follow。
      await app.updateSettings({ parserSelection: null })
      expect(app.getSettings().appearance).toBe('dark')
      // 非法外观回落到上一次的合法值。
      await app.updateSettings({ appearance: 'purple' })
      expect(app.getSettings().appearance).toBe('dark')
    } finally {
      app.dispose()
    }
  })

  it('syncs brand context, built-in method templates and artifacts into the knowledge base', async () => {
    const calls: Array<{ inputs: Array<{ title: string; body: string; type?: string; tags?: string[]; sourceRef: string; project?: string }>; project?: string | undefined }> = []
    const knowledge = {
      importEntries: async (inputs: Array<{ title: string; body: string; type?: string; tags?: string[]; sourceRef: string; project?: string }>, options?: { project?: string }) => {
        calls.push({ inputs, project: options?.project })
        return { added: inputs.length, skipped: 0 }
      }
    }
    const { service: app } = await service(undefined, knowledge)
    try {
      await app.saveContext({ brandName: '星链传媒', position: '内容增长', audiences: '市场负责人,创始人' })
      const result = await app.syncMarketingKnowledge() as { brandContext: number; skillTemplates: number; artifacts: number }
      expect(result.brandContext).toBe(1)
      expect(result.skillTemplates).toBe(2)

      const brandCall = calls.find(item => item.inputs[0]?.sourceRef === 'marketing:brand-context')
      expect(brandCall).toBeTruthy()
      expect(brandCall!.inputs[0]!.title).toContain('星链传媒')
      expect(brandCall!.inputs[0]!.body).toContain('市场负责人、创始人')
      expect(brandCall!.inputs[0]!.tags).toEqual(expect.arrayContaining(['品牌上下文', '营销工具']))
      expect(brandCall!.project).toBe('营销工具')

      const adsCall = calls.find(item => item.inputs[0]?.sourceRef === 'marketing:skill:ads-copy')
      expect(adsCall).toBeTruthy()
      expect(adsCall!.inputs[0]!.type).toBe('method')
      expect(adsCall!.inputs[0]!.title).toContain('广告投放文案 A/B')

      const researchCall = calls.find(item => item.inputs[0]?.sourceRef === 'marketing:skill:market-research')
      expect(researchCall).toBeTruthy()
      expect(researchCall!.inputs[0]!.type).toBe('method')
      expect(researchCall!.inputs[0]!.title).toContain('竞品调研提纲')
      expect(researchCall!.inputs[0]!.tags).toEqual(expect.arrayContaining(['竞品调研', '调研提纲']))
      expect(researchCall!.inputs[0]!.body).toContain('你是市场研究员')
    } finally {
      app.dispose()
    }
  })
})
