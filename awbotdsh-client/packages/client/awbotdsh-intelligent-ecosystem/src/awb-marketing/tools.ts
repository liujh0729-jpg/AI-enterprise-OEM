import { defineTool } from '@deepseek-ai/dsh-tools'
import { shrink } from '../marketing/tools.ts'
import type { MarketingService } from './service.ts'
import type { GrowthLeadType } from './types.ts'

const output = {
  schema: { type: 'string' as const },
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

/** 输出体量收口：长列表只保留前 50 条并附总数，避免整库数据挤占模型上下文。 */
function json (value: unknown): string {
  return JSON.stringify(shrink(value, 50)).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

function objectOf (args: unknown): Record<string, unknown> {
  return args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}
}

function text (args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value.trim() : ''
}

function num (args: Record<string, unknown>, key: string): number {
  const value = Number(args[key])
  return Number.isFinite(value) ? value : 0
}

function list (args: Record<string, unknown>, key: string): string[] {
  if (Array.isArray(args[key])) return args[key].flatMap(item => typeof item === 'string' ? [item] : [])
  return text(args, key).split(/[,，]/).map(item => item.trim()).filter(Boolean)
}

function growthType (value: string): GrowthLeadType {
  return value === 'GOOGLE' ? 'GOOGLE' : 'KOL'
}

/** Agent 工具：所有操作都落在插件本地数据；发布与发送保持半自动。 */
export function marketingTools (service: MarketingService): ReturnType<typeof defineTool>[] {
  return [
    defineTool({
      name: 'marketing_geo',
      description: 'GEO 可见度：查看项目/问题/报告，创建项目，立即采集或开关每周自动采集，查看品牌平台声量。采集与解析使用平台「模型设置」同步到本机的模型渠道；平台声量走媒体接口，按次计费。英文：GEO visibility: inspect projects, questions and reports, create a project, collect now or toggle weekly auto-collection, and read platform brand voice; collection uses this machine\'s configured model and platform voice is billed per query.',
      parameters: {
        action: { type: 'string', enum: ['meta', 'projects', 'create_project', 'questions', 'report', 'collect_now', 'set_auto', 'platform_voice'], description: '操作，默认 meta；platform_voice 搜索三平台公开内容（按次计费）' },
        projectId: { type: 'number', description: 'GEO 项目 id' },
        batchId: { type: 'number', description: '报告批次 id，0 表示最新有观测批次' },
        brand: { type: 'string', description: '创建项目时的品牌名称；platform_voice 时作为搜索词' },
        industry: { type: 'string', description: '行业' },
        competitors: { type: 'string', description: '竞品，逗号分隔' },
        platforms: { type: 'string', description: '监控平台，逗号分隔' },
        query: { type: 'string', description: 'platform_voice 搜索词；省略时用 brand' },
        voicePlatforms: { type: 'string', description: 'platform_voice 平台：xhs,dy,wx；默认全部' },
        voiceLimit: { type: 'number', description: 'platform_voice 每平台样本数 1-10，默认 5' },
        enabled: { type: 'boolean', description: 'set_auto 是否开启' },
      },
      output,
      async execute (raw: unknown) {
        const args = objectOf(raw)
        const action = text(args, 'action') || 'meta'
        if (action === 'meta') {
          const state = await service.state() as Record<string, unknown>
          return json({ meta: state.meta, projects: state.projects })
        }
        if (action === 'projects') {
          const state = await service.state() as Record<string, unknown>
          return json({ projects: state.projects })
        }
        if (action === 'create_project') {
          return json(await service.createProject({
            brand: text(args, 'brand'),
            industry: text(args, 'industry'),
            competitors: list(args, 'competitors'),
            platforms: list(args, 'platforms'),
          }))
        }
        const projectId = num(args, 'projectId')
        if (action === 'questions') return json(await service.projectDetail(projectId))
        if (action === 'report') return json(service.report(projectId, num(args, 'batchId')))
        if (action === 'collect_now') return json(await service.collectNow(projectId))
        if (action === 'set_auto') return json(await service.setAutoCollect(projectId, args.enabled === true))
        if (action === 'platform_voice') {
          return json(await service.platformVoice(
            text(args, 'query') || text(args, 'brand'),
            list(args, 'voicePlatforms'),
            num(args, 'voiceLimit') || 5,
          ))
        }
        throw new Error('未知 GEO 操作')
      },
    }),
    defineTool({
      name: 'marketing_skill',
      description: '营销技能库：列出或运行内置/自定义技能。inputsJson 是 JSON 对象字符串；运行结果自动进入内容资产。英文：Marketing skill library: list or run built-in and custom skills; inputsJson is a JSON object string and run results become content assets.',
      parameters: {
        action: { type: 'string', enum: ['list', 'run'], description: '操作，默认 list' },
        skillKey: { type: 'string', description: '技能 key' },
        inputsJson: { type: 'string', description: '运行技能的输入 JSON 对象字符串' },
      },
      output,
      async execute (raw: unknown) {
        const args = objectOf(raw)
        if ((text(args, 'action') || 'list') === 'list') {
          const state = service.skillsState() as { skills?: Array<Record<string, unknown>> }
          return json({ skills: state.skills || [] })
        }
        const skillKey = text(args, 'skillKey')
        if (!skillKey) throw new Error('请提供 skillKey')
        let inputs: Record<string, unknown> = {}
        if (text(args, 'inputsJson')) {
          const parsed: unknown = JSON.parse(text(args, 'inputsJson'))
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('inputsJson 必须是 JSON 对象')
          inputs = parsed as Record<string, unknown>
        }
        return json(await service.runSkill(skillKey, inputs))
      },
    }),
    defineTool({
      name: 'marketing_article',
      description: '长文创作工作台：AI 生成长文并落为文章、编辑、删除、审核、多平台发布结果回写。生成为半自动，实际发布需用户到平台确认。英文：Long-form article workbench: generate, edit, delete and review articles and record multi-platform publish results; generation is semi-automatic and publishing needs user confirmation on each platform.',
      parameters: {
        action: { type: 'string', enum: ['list', 'create', 'save', 'delete', 'review', 'publish_log'], description: '操作，默认 list' },
        id: { type: 'number', description: '文章 id（save/delete/review 用）' },
        topic: { type: 'string', description: 'create：文章主题' },
        audience: { type: 'string', description: 'create：目标读者' },
        words: { type: 'number', description: 'create：目标篇幅（字）' },
        title: { type: 'string', description: 'save：文章标题' },
        htmlBody: { type: 'string', description: 'save：正文（受限 HTML）' },
        platformCode: { type: 'string', description: 'publish_log：平台编码' },
        status: { type: 'string', enum: ['FILLED', 'SUCCESS', 'FAILED'], description: 'publish_log：发布结果' },
        publishedUrl: { type: 'string', description: 'publish_log：发布链接' },
      },
      output,
      async execute (raw: unknown) {
        const args = objectOf(raw)
        const action = text(args, 'action') || 'list'
        if (action === 'list') return json(service.articleState())
        const id = num(args, 'id')
        if (action === 'create') {
          return json(await service.createArticle({
            topic: text(args, 'topic'),
            audience: text(args, 'audience'),
            words: num(args, 'words'),
          }))
        }
        if (action === 'save') {
          return json(await service.saveArticle({ id, title: text(args, 'title'), htmlBody: text(args, 'htmlBody') }))
        }
        if (action === 'delete') return json(await service.removeArticle(id))
        if (action === 'review') return json(await service.reviewArticle(id, 'approve', ''))
        if (action === 'publish_log') {
          return json(await service.saveArticlePublishLog(id, {
            platformCode: text(args, 'platformCode'),
            status: text(args, 'status') || 'FILLED',
            publishedUrl: text(args, 'publishedUrl'),
          }))
        }
        throw new Error('未知文章操作')
      },
    }),
    defineTool({
      name: 'marketing_distribute',
      description: '多平台内容分发：内容台账、生成各平台文案、回写发布结果与表现。发布是半自动，需用户到平台确认；小红书/抖音/微信公众号可按发布链接用媒体接口刷新阅读/点赞/评论（按次计费）。英文：Multi-platform distribution: list contents, generate per-platform variants, log publish results and refresh performance; publishing is semi-automatic and refresh is billed per call.',
      parameters: {
        action: { type: 'string', enum: ['list', 'detail', 'create', 'generate', 'log', 'refresh'], description: '操作，默认 list；refresh 按发布链接刷新互动表现（按次计费）' },
        id: { type: 'number', description: '内容 id' },
        title: { type: 'string', description: '标题' },
        content: { type: 'string', description: '正文' },
        mediaType: { type: 'string', enum: ['MOMENT', 'ARTICLE'], description: '内容形态' },
        platformCodes: { type: 'string', description: '平台编码，逗号分隔' },
        tags: { type: 'string', description: '标签' },
        platformCode: { type: 'string', description: 'log 操作的平台编码' },
        status: { type: 'string', enum: ['FILLED', 'SUCCESS', 'FAILED'], description: '发布结果' },
        publishedUrl: { type: 'string', description: '发布链接' },
        views: { type: 'number', description: '阅读/播放' },
        likes: { type: 'number', description: '点赞' },
        comments: { type: 'number', description: '评论' },
      },
      output,
      async execute (raw: unknown) {
        const args = objectOf(raw)
        const action = text(args, 'action') || 'list'
        if (action === 'list') return json(service.distributionState())
        const id = num(args, 'id')
        if (action === 'detail') return json(service.distributionDetail(id))
        if (action === 'create') {
          return json(await service.saveDistribution({
            title: text(args, 'title'),
            content: text(args, 'content'),
            mediaType: text(args, 'mediaType') || 'MOMENT',
            platformCodes: list(args, 'platformCodes'),
            tags: text(args, 'tags'),
          }))
        }
        if (action === 'generate') return json(await service.generateDistributionVariants(id, list(args, 'platformCodes')))
        if (action === 'refresh') {
          return json(await service.refreshDistributionPerformance(id, text(args, 'platformCode')))
        }
        if (action === 'log') {
          return json(await service.saveDistributionLog(id, {
            platformCode: text(args, 'platformCode'),
            status: text(args, 'status') || 'FILLED',
            publishedUrl: text(args, 'publishedUrl'),
            views: num(args, 'views'),
            likes: num(args, 'likes'),
            comments: num(args, 'comments'),
          }))
        }
        throw new Error('未知分发操作')
      },
    }),
    defineTool({
      name: 'marketing_leads',
      description: '线索工作台：达人建联/Google 潜客共用。支持保存、评分、触达话术、跟进、Google 潜客搜索、达人账号媒体搜索与批量导入；发送由用户确认。kol_prospect 每次搜索按次计费，verify=true 会为前几个候选再拉账号作品，每账号再计一次。英文：Lead workbench shared by KOL and Google prospect flows: save, score, draft outreach, follow up, search Google or KOL accounts, and bulk import; sending needs user confirmation, and each KOL search plus each verify lookup is billed.',
      parameters: {
        action: {
          type: 'string',
          enum: ['list', 'save', 'delete', 'score', 'outreach', 'outreach_save', 'followup', 'followup_save', 'google_prospect', 'kol_prospect', 'import'],
          description: '操作，默认 list；kol_prospect 按关键词搜索小红书/抖音/公众号真实账号（按次计费）',
        },
        type: { type: 'string', enum: ['KOL', 'GOOGLE'], description: '线索类型' },
        leadId: { type: 'number', description: '线索 id' },
        outreachId: { type: 'number', description: '触达记录 id' },
        followUpId: { type: 'number', description: '跟进记录 id' },
        name: { type: 'string', description: '名称' },
        company: { type: 'string', description: '公司/品牌' },
        title: { type: 'string', description: '职位' },
        platform: { type: 'string', description: '平台' },
        profileUrl: { type: 'string', description: '主页/来源链接' },
        contact: { type: 'string', description: '联系方式' },
        email: { type: 'string', description: '邮箱' },
        phone: { type: 'string', description: '电话' },
        category: { type: 'string', description: '类目' },
        followers: { type: 'number', description: '粉丝数' },
        tags: { type: 'string', description: '标签，逗号分隔' },
        notes: { type: 'string', description: '备注' },
        channel: { type: 'string', description: '触达渠道' },
        goal: { type: 'string', description: '触达目标' },
        text: { type: 'string', description: '触达正文' },
        status: { type: 'string', description: '状态' },
        dueAt: { type: 'string', description: '跟进时间 ISO' },
        note: { type: 'string', description: '跟进内容' },
        query: { type: 'string', description: 'Google 潜客搜索词 / 达人搜索关键词' },
        maxResults: { type: 'number', description: '搜索结果数量 1-20' },
        verify: { type: 'boolean', description: 'kol_prospect 时是否拉取账号近期作品核验活跃度（每个账号再计一次费）' },
        verifyLimit: { type: 'number', description: 'verify 时最多核验的账号数 1-5，默认 3' },
        leadsJson: { type: 'string', description: 'import 的线索数组 JSON 字符串' },
      },
      output,
      async execute (raw: unknown) {
        const args = objectOf(raw)
        const action = text(args, 'action') || 'list'
        const type = growthType(text(args, 'type'))
        if (action === 'list') return json(service.growthState(type))
        const leadId = num(args, 'leadId')
        if (action === 'delete') return json(await service.removeLead(leadId))
        if (action === 'score') return json(await service.scoreLead(leadId))
        if (action === 'outreach') return json(await service.generateOutreach(leadId, text(args, 'channel'), text(args, 'goal')))
        if (action === 'outreach_save') {
          return json(await service.saveOutreach({
            id: num(args, 'outreachId'),
            leadId,
            channel: text(args, 'channel'),
            draft: text(args, 'text'),
            finalText: text(args, 'text'),
            status: text(args, 'status') || 'DRAFT',
          }))
        }
        if (action === 'followup_save') {
          return json(await service.saveFollowUp({
            id: num(args, 'followUpId'),
            leadId,
            dueAt: text(args, 'dueAt'),
            note: text(args, 'note'),
            status: text(args, 'status') || 'PENDING',
          }))
        }
        if (action === 'followup') return json(await service.saveFollowUp({
          leadId,
          dueAt: text(args, 'dueAt') || new Date(Date.now() + 86_400_000).toISOString(),
          note: text(args, 'note'),
          status: 'PENDING',
        }))
        if (action === 'google_prospect') {
          return json(await service.googleProspect(text(args, 'query'), num(args, 'maxResults') || 10))
        }
        if (action === 'kol_prospect') {
          return json(await service.discoverKolByMedia(text(args, 'query'), num(args, 'maxResults') || 10, {
            verify: args.verify === true,
            verifyLimit: num(args, 'verifyLimit') || 3,
          }))
        }
        if (action === 'import') {
          const parsed: unknown = JSON.parse(text(args, 'leadsJson') || '[]')
          if (!Array.isArray(parsed)) throw new Error('leadsJson 必须是数组')
          return json(await service.importLeads({ type, leads: parsed }))
        }
        return json(await service.saveLead({
          id: leadId,
          type,
          name: text(args, 'name'),
          company: text(args, 'company'),
          title: text(args, 'title'),
          platform: text(args, 'platform'),
          profileUrl: text(args, 'profileUrl'),
          contact: text(args, 'contact'),
          email: text(args, 'email'),
          phone: text(args, 'phone'),
          category: text(args, 'category'),
          followers: num(args, 'followers'),
          tags: list(args, 'tags'),
          notes: text(args, 'notes'),
          status: text(args, 'status') || 'NEW',
        }))
      },
    }),
    defineTool({
      name: 'marketing_wechat',
      description: '公众号内容创作与发送：AI 生成文章、保存/编辑、配置 AppID/AppSecret/封面素材，发送到草稿箱或提交发布。发送前需用户确认。英文：WeChat Official Account authoring and sending: generate, save or edit articles, configure AppID/AppSecret and cover media, then send to drafts or publish after user confirmation.',
      parameters: {
        action: { type: 'string', enum: ['status', 'list', 'config', 'create', 'save', 'delete', 'send', 'publish'], description: '操作，默认 status' },
        id: { type: 'number', description: '文章 id' },
        topic: { type: 'string', description: 'create 的文章主题' },
        audience: { type: 'string', description: '目标读者' },
        tone: { type: 'string', description: '语气' },
        words: { type: 'number', description: '篇幅字数，默认 800' },
        title: { type: 'string', description: '文章标题（save）' },
        digest: { type: 'string', description: '摘要（save）' },
        content: { type: 'string', description: 'HTML 正文（save）' },
        author: { type: 'string', description: '作者（save / config）' },
        thumbMediaId: { type: 'string', description: '封面永久图片素材 media_id（save / config）' },
        appId: { type: 'string', description: '公众号 AppID（config）' },
        secret: { type: 'string', description: '公众号 AppSecret（config，只写不读）' },
        clearSecret: { type: 'boolean', description: 'config 时清除 AppSecret' },
      },
      output,
      async execute (raw: unknown) {
        const args = objectOf(raw)
        const action = text(args, 'action') || 'status'
        if (action === 'status' || action === 'list') return json(await service.wechatState())
        if (action === 'config') {
          return json(await service.saveWechatConfig({
            appId: text(args, 'appId'),
            author: text(args, 'author'),
            thumbMediaId: text(args, 'thumbMediaId'),
            secret: text(args, 'secret'),
            clearSecret: args.clearSecret === true,
          }))
        }
        if (action === 'create') {
          return json(await service.createWechatArticle({
            topic: text(args, 'topic'),
            audience: text(args, 'audience'),
            tone: text(args, 'tone'),
            words: num(args, 'words'),
          }))
        }
        if (action === 'delete') return json(await service.removeWechatArticle(num(args, 'id')))
        if (action === 'send' || action === 'publish') {
          return json(await service.sendWechatArticle(num(args, 'id'), action === 'publish'))
        }
        return json(await service.saveWechatArticle({
          id: num(args, 'id'),
          title: text(args, 'title'),
          digest: text(args, 'digest'),
          content: text(args, 'content'),
          author: text(args, 'author'),
          thumbMediaId: text(args, 'thumbMediaId'),
        }))
      },
    }),
    defineTool({
      name: 'marketing_connections',
      description: '达人建联（AIworkin 建联资源）：按营销达人/社群/个人/企业分类搜索与筛选，查看联系方式，并把结果新增到本地达人库。需要本机 AIPDD API Key。英文：AIworkin connection directory: browse marketing, community, individual or company resources with filters, read contacts and add results to the local creator library; requires a local AIPDD API key.',
      parameters: {
        action: { type: 'string', enum: ['meta', 'list', 'contact', 'add'], description: '操作，默认 meta' },
        category: { type: 'string', enum: ['marketing', 'community', 'individual', 'company'], description: '资源分类，默认 marketing' },
        keyword: { type: 'string', description: '名称、简介、省份或城市关键词' },
        province: { type: 'string', description: '省份' },
        city: { type: 'string', description: '城市' },
        channel: { type: 'string', description: '运营平台，可重复传入或用逗号分隔' },
        talentCategory: { type: 'string', description: '达人类目' },
        talentType: { type: 'string', description: '达人类型' },
        serviceScenario: { type: 'string', description: '合作场景' },
        identityType: { type: 'string', description: '身份层级' },
        associationType: { type: 'string', description: '社群类型' },
        categoryKey: { type: 'string', description: '社群业务类目' },
        minFollowers: { type: 'number', description: '最少粉丝数' },
        maxFollowers: { type: 'number', description: '最多粉丝数' },
        minScore: { type: 'number', description: '最低评分' },
        minMembers: { type: 'number', description: '最少成员数' },
        maxMembers: { type: 'number', description: '最多成员数' },
        sort: { type: 'string', description: '排序：latest / followers / score / members' },
        page: { type: 'number', description: '页码，默认 1' },
        pageSize: { type: 'number', description: '每页条数 1-50，默认 9' },
        sourceType: { type: 'string', enum: ['talent', 'association', 'profile'], description: '资源来源类型' },
        resourceId: { type: 'string', description: '查看联系方式或新增时必填的资源 id' },
        name: { type: 'string', description: '新增到达人库时的名称' },
        company: { type: 'string', description: '公司/品牌' },
        description: { type: 'string', description: '简介' },
        headline: { type: 'string', description: '一句话简介' },
        followers: { type: 'number', description: '粉丝数' },
        tags: { type: 'string', description: '标签，逗号分隔' },
      },
      output,
      async execute (raw: unknown) {
        const args = objectOf(raw)
        const action = text(args, 'action') || 'meta'
        if (action === 'meta') return json(await service.connectionsMeta())
        if (action === 'list') {
          return json(await service.connectionsResources({
            category: text(args, 'category'),
            keyword: text(args, 'keyword'),
            province: text(args, 'province'),
            city: text(args, 'city'),
            channel: list(args, 'channel'),
            talentCategory: list(args, 'talentCategory'),
            talentType: list(args, 'talentType'),
            serviceScenario: list(args, 'serviceScenario'),
            identityType: list(args, 'identityType'),
            associationType: list(args, 'associationType'),
            categoryKey: list(args, 'categoryKey'),
            minFollowers: text(args, 'minFollowers'),
            maxFollowers: text(args, 'maxFollowers'),
            minScore: text(args, 'minScore'),
            minMembers: text(args, 'minMembers'),
            maxMembers: text(args, 'maxMembers'),
            sort: text(args, 'sort'),
            page: num(args, 'page') || 1,
            pageSize: num(args, 'pageSize') || 9,
          }))
        }
        if (action === 'contact') {
          return json(await service.connectionsContact(text(args, 'sourceType'), text(args, 'resourceId')))
        }
        return json(await service.addConnectionCreator({
          sourceType: text(args, 'sourceType'),
          resourceId: text(args, 'resourceId'),
          name: text(args, 'name'),
          company: text(args, 'company'),
          channel: text(args, 'channel'),
          description: text(args, 'description'),
          headline: text(args, 'headline'),
          category: text(args, 'talentCategory') || text(args, 'category'),
          followers: num(args, 'followers'),
          tags: list(args, 'tags'),
        }))
      },
    }),
    defineTool({
      name: 'marketing_nav',
      description: '出海导航目录：查看/新增/删除分类与站点，导入导出的 JSON 目录。只改本机插件数据，不访问任何平台。英文：Overseas navigation directory: list, add or delete categories and sites and import a JSON catalog; local data only, no platform calls.',
      parameters: {
        action: { type: 'string', enum: ['list', 'save_category', 'delete_category', 'save_item', 'delete_item', 'import'], description: '操作，默认 list' },
        id: { type: 'number', description: '分类或站点 id，0 表示新建' },
        name: { type: 'string', description: 'save_category 的分类名称' },
        parentId: { type: 'number', description: '父分类 id，0 或不传表示一级分类' },
        categoryId: { type: 'number', description: 'save_item 所属分类 id' },
        title: { type: 'string', description: '站点名称' },
        url: { type: 'string', description: '站点地址（http/https）' },
        description: { type: 'string', description: '站点说明' },
        logoUrl: { type: 'string', description: '站点图标地址' },
        sortOrder: { type: 'number', description: '排序，不传则自动追加' },
        visible: { type: 'boolean', description: '是否显示，默认 true' },
        dataJson: { type: 'string', description: 'import 的目录 JSON 字符串：{"categories":[],"items":[]}' },
      },
      output,
      async execute (raw: unknown) {
        const args = objectOf(raw)
        const action = text(args, 'action') || 'list'
        if (action === 'list') return json(service.navState())
        if (action === 'save_category') {
          const body: Record<string, unknown> = { name: text(args, 'name') }
          if (num(args, 'id')) body.id = num(args, 'id')
          body.parentId = num(args, 'parentId') || null
          if (args.sortOrder !== undefined) body.sortOrder = num(args, 'sortOrder')
          if (args.visible !== undefined) body.visible = args.visible === true
          return json(await service.saveNavCategory(body))
        }
        if (action === 'delete_category') return json(await service.removeNavCategory(num(args, 'id')))
        if (action === 'save_item') {
          const body: Record<string, unknown> = {
            categoryId: num(args, 'categoryId'),
            title: text(args, 'title'),
            url: text(args, 'url'),
          }
          if (num(args, 'id')) body.id = num(args, 'id')
          if (text(args, 'description')) body.description = text(args, 'description')
          if (text(args, 'logoUrl')) body.logoUrl = text(args, 'logoUrl')
          if (args.sortOrder !== undefined) body.sortOrder = num(args, 'sortOrder')
          if (args.visible !== undefined) body.visible = args.visible === true
          return json(await service.saveNavItem(body))
        }
        if (action === 'delete_item') return json(await service.removeNavItem(num(args, 'id')))
        if (action === 'import') {
          const parsed: unknown = JSON.parse(text(args, 'dataJson') || '{}')
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('dataJson 必须是 {"categories":[],"items":[]} 形式的 JSON 对象')
          return json(await service.importNav(parsed as Record<string, unknown>))
        }
        throw new Error('未知导航操作')
      },
    }),
  ]
}
