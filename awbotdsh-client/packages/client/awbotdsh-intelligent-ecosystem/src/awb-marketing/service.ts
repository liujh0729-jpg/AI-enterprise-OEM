import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import { OutboundHttpError, fetchText } from '../net.ts'
import { GEO_PLATFORMS, GEO_QUESTION_TYPES, MARKETING_FEATURES, SELF_MEDIA_SKILL_KEYS } from './constants.ts'
import {
  AIPDD_KEY_REF,
  CONNECTION_CATEGORIES,
  ConnectionsClient,
  type ConnectionDictionaryResult,
  type ConnectionLocation,
  type ConnectionPage,
} from './connections.ts'
import { SerpApiClient, SerpApiError, SERPAPI_KEY_REF } from './serp.ts'
import { ACQ_CHANNELS, ACQ_CHANNEL_GROUPS, acqChannel, channelPromptBlock, mediaChannelCode } from './channels.ts'
import { join, dirname } from 'node:path'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { assembleHub, llmDriverOf, type HubDeps, type HubModule, type HubService } from './hub/hub.ts'
import { HubStore } from './hub/hub-store.ts'
import { HubBrowser } from './hub/hub-browser.ts'
import { createAccountsModule } from './hub/hub-accounts.ts'
import { createOverviewModule } from './hub/hub-overview.ts'
import { createCollectModule } from './hub/hub-collect.ts'
import { createMatrixModule } from './hub/hub-matrix.ts'
import { createPublishModule } from './hub/hub-publish.ts'
import { createGrowthModule } from './hub/hub-growth.ts'
import { createRiskModule, normalizeRisk } from './hub/hub-risk.ts'
import { createNotifyModule } from './hub/hub-notify.ts'
import { createTranscriptModule, createMediaLibraryRoutes } from './hub/hub-transcript.ts'

import { createMcpModule } from './hub/hub-mcp.ts'
import { createTalentModule } from './hub/hub-talent.ts'
import { createDownloadModule } from './hub/hub-download.ts'
import { createDouyinCliModule, findDouyinCli, bundledDouyinCliDirs, DOUYIN_CLI_GUIDE_URL } from './hub/hub-douyin-cli.ts'
import { createCredentialsModule } from './hub/hub-credentials.ts'
import { createAssetsModule } from './hub/hub-assets.ts'
import { createAnalyticsModule } from './hub/hub-analytics.ts'
import { createEngagementModule } from './hub/hub-engagement.ts'
import { createDraftsModule } from './hub/hub-drafts.ts'
import { createMatrixPlanModule } from './hub/hub-matrix-plan.ts'
import { createLeadIntelModule } from './hub/hub-lead-intel.ts'
import { createComplianceModule } from './hub/hub-compliance.ts'
import { createGrowthPlaybookModule } from './hub/hub-growth-playbook.ts'
import { createTradeModule } from './hub/hub-trade.ts'
import { createProjectSalesModule } from './hub/hub-project-sales.ts'
import { createContentEngineModule } from './hub/hub-content-engine.ts'
import { createVideoPackageModule } from './hub/hub-video-package.ts'
import { createVideoScriptModule } from './hub/hub-video-script.ts'
import { createVideoBriefModule } from './hub/hub-video-brief.ts'
import { createProductionCardModule } from './hub/hub-production-card.ts'
import { createLocalGeoModule } from './hub/hub-local-geo.ts'
import { createCollectionBriefModule } from './hub/hub-collection-brief.ts'
import { createAiDraftModule } from './hub/hub-ai-draft.ts'
import { createHubSkillsModule } from './hub/hub-skills.ts'
import { createSnifferModule } from './hub/hub-sniffer.ts'
import { createDownloadTaskModule } from './hub/hub-download-task.ts'
import { createReportModule } from './hub/hub-report.ts'
import { createRepackModule } from './hub/hub-repack.ts'
import { createInsightsModule } from './hub/hub-insights.ts'
import { createYtDlpModule } from './hub/hub-ytdlp.ts'
import { createSettingsModule, normalizeHubSettings } from './hub/hub-settings.ts'
import { HUB_MCP_TOOLS } from './hub/hub-mcp-tools.ts'
import { DataForSeoClient, DATAFORSEO_LOGIN_REF } from './dataforseo.ts'
import {
  SEO_DEVICES,
  SEO_FREQUENCIES,
  SEO_ISSUE_LABELS,
  SEO_KEYWORD_SOURCES,
  SEO_KEY_PAGE_ROLES,
  SEO_PROSPECT_STATUSES,
  SEO_PROSPECT_STATUS_LABELS,
  SEO_SCHEMA_TYPES,
  SEO_SCHEMA_TYPE_LABELS,
  SEO_SEVERITIES,
  SEO_SEVERITY_LABELS,
  SEO_VIEWS,
  SEO_DEVICE_LABELS,
  SEO_FREQUENCY_LABELS,
  SEO_KEYWORD_SOURCE_LABELS,
  SEO_KEY_PAGE_ROLE_LABELS,
  SEO_AUDIT_MAX_PAGES,
  SEO_AUDIT_DEFAULT_PAGES,
  buildJsonLd as buildSeoJsonLd,
  classifyIntent,
  clusterKeywords,
  parseSeoPage,
  seoHealthScore,
  seoIssuesOf,
  validateJsonLd as validateSeoJsonLd,
  type SeoPageFetch,
} from './seo.ts'
import {
  WECHAT_ARTICLE_STATUSES,
  WECHAT_MP_SECRET_REF,
  WechatMpClient,
  buildWechatArticlePrompt,
  normalizeWechatArticle,
  resolveWechatSecret,
  sanitizeWechatHtml,
} from './wechat.ts'
import { GeoCollector } from './collector.ts'
import { buildReport, geoMeta, asStringList, asText, brandAliases, topicScore } from './geo.ts'
import { buildAskPrompt } from './collect-prompts.ts'
import {
  buildGeoDashboard,
  buildGeoTaskMonitor,
  channelSourcesOf,
  geoChannelCatalog,
  geoDiagnosisSuggestions,
} from './geo-workspace.ts'
import { createLlmRunner, parseJsonReply, type LlmRunner } from './llm.ts'
import {
  accountActivity,
  accountCandidates,
  extractMetrics,
  mediaCodeOf,
  MEDIA_PLATFORM_LABELS,
  voiceSummary,
  type MediaAccountCandidate,
  type MediaApiBridge,
  type MediaReply,
} from './media-bridge.ts'
import { PRESS_LANGUAGES, PRESS_PLATFORMS, PRESS_PRICING } from './press-platforms.ts'
import { DEFAULT_NAV } from './nav-defaults.ts'
import {
  INTENT_LEVELS,
  LEAD_STATUSES,
  OUTREACH_CHANNELS,
  OUTREACH_STATUSES,
  buildLeadExtractPrompt,
  buildOutreachPrompt,
  buildScorePrompt,
  buildSearchPlanPrompt,
  leadDedupeKey,
  leadLevelOf,
  normalizeExtractedLeads,
  normalizeScore,
  normalizeSearchPlan,
  type ReadPage,
} from './growth.ts'
import {
  DISTRIBUTION_CONTENT_MAX,
  DISTRIBUTION_CONTENT_VISIBLE_MAX,
  DISTRIBUTION_IMAGES_MAX,
  DISTRIBUTION_METRIC_MAX,
  DISTRIBUTION_PLATFORMS,
  DISTRIBUTION_TITLE_MAX,
  buildVariantPrompt,
  distributionMeta,
  normalizeVariants,
  platformOf,
} from './distribution.ts'
import {
  ARTICLE_SKILL_KEY,
  BUILTIN_SKILLS,
  MKT_OUTPUT_FORMATS,
  MKT_PUBLISH_STATUSES,
  MKT_REVIEW_STATUSES,
  SKILL_CATEGORIES,
  artifactTitle,
  renderSkillPrompt,
} from './skills.ts'
import {
  plainTextToRichHtml,
  richTextToPlainText,
  richTextVisibleLength,
  sanitizeRichTextHtml,
} from './rich-text.ts'
import { loadSettings, normalizeSettings, pluginRoot, saveSettings } from './settings.ts'
import {
  BUILTIN_OBJECTION_PRESETS,
  OBJECTION_GROUPS,
  buildObjectionPrompt,
  normalizeDiagnosis,
  pushWechatCustomerService,
  pushWecom,
} from './objection.ts'
import { MarketingStore } from './store.ts'
import type {
  BrandContext,
  Article,
  ArticlePublishLog,
  DistributionContent,
  DistributionImage,
  DistributionLog,
  DistributionMetricSource,
  GeoBatch,
  GeoBatch as GeoBatchType,
  GeoObservation,
  GeoProject,
  FollowUpRecord,
  GeoQuestion,
  GeoTopic,
  GeoAttachment,
  GeoEnterpriseKb,
  GeoProductKb,
  GeoQuestionLibrary,
  GeoDeliveryTask,
  GeoTaskRun,
  GeoTaskDiagnosis,
  GrowthEvidence,
  GrowthIntentLevel,
  GrowthLead,
  GrowthLeadStatus,
  GrowthLeadType,
  MarketingDatabase,
  MarketingSettings,
  MktArtifact,
  MktCapability,
  MktEval,
  MktLoop,
  MktSkill,
  MktSkillRun,
  NavCategory,
  ObjectionPreset,
  ObjectionRecord,
  OutreachRecord,
  NavItem,
  SeoAudit,
  SeoBaiduSubmission,
  SeoIndexnowSubmission,
  SeoKeyword,
  SeoKeywordCluster,
  SeoLinkProspect,
  SeoProgrammaticRun,
  SeoProject,
  SeoRankKeyword,
  SeoRankTracker,
  SeoReport,
  SeoSchemaResult,
  SeoSeverity,
  SkillInput,
  TextSelection,
  WechatArticle,
  WechatMpConfig,
  AcqLead,
  AcqLeadContact,
  AcqContactField,
  AcqEvidenceSource,
  AcqOutreach,
  AcqProfile,
  AcqPlaybook,
  AcqPlaybookStatus,
  AcqFollowUp,
  AcqQcReview,
  AcqDashboard,
  AcqTask,
  AcqTaskCandidate,
  AcqTaskKind,
  ScrmContact,
  ScrmTag,
  ScrmCode,
  ScrmWelcome,
  ScrmMass,
  ScrmMassContent,
  ScrmMassType,
  ScrmSop,
  ScrmSensitiveWord,
  ScrmMaterial,
} from './types.ts'

/** Parse a `provider::model` picker value into an explicit text selection. */
function selectionOf(value: unknown): TextSelection | null {
  const raw = typeof value === 'string' ? value.trim() : ''
  const index = raw.indexOf('::')
  if (index <= 0 || index >= raw.length - 2) return null
  return { provider: raw.slice(0, index), model: raw.slice(index + 2) }
}

const nowIso = (): string => new Date().toISOString()

/** 企业微信群机器人 webhook 在宿主凭据库里的引用名。 */
const OBJECTION_WECOM_REF = 'OBJECTION_WECOM_WEBHOOK'

/** 输出篇幅长的内置技能：提高单次上限、放宽超时，减少截断与续写轮数。 */
const LONG_FORM_SKILL_KEYS: ReadonlySet<string> = new Set([
  'email-campaign',
  'market-research',
  'sales-pitch',
  'seo-brief',
  'social-post',
])

/** 网页正文抽取：去掉脚本、样式与标签，只保留可见文本（潜客读页用）。 */
function pageText(html: string): string {
  const withoutNoise = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  return withoutNoise
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, entity => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' })[entity] ?? ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function maskCredential(value: string): string {
  const clean = value.trim()
  return clean.length <= 7 ? '••••••' : `${clean.slice(0, 3)}••••${clean.slice(-4)}`
}

/** 平台模型配置同步状态（由 awbotdsh-link 提供；插件未安装时为空）。 */
export interface PlatformSyncInfo {
  paired: boolean
  syncedAt: string
  providers: Array<{ id: string; key: string; name: string; models: string[] }>
  error: string
}

interface PlatformModelBridge {
  sync(force?: boolean): Promise<PlatformSyncInfo>
  status(): PlatformSyncInfo
}

/** 竞品对比表的一行：我方或竞品首页的抓取摘要。 */
interface SeoCompetitorPage {
  domain: string
  url: string
  title: string
  wordCount: number
  h1: number
  hasJsonLd: boolean
  internalLinks: number
  images: number
}

const EMPTY_PLATFORM_SYNC: PlatformSyncInfo = {
  paired: false,
  syncedAt: '',
  providers: [],
  error: '',
}

/** SEO 体检单页抓取的时限：与统一出站出口的默认值一致。 */
const SEO_PAGE_FETCH_TIMEOUT_MS = 15_000

/** Google 潜客：每个结果页读取的正文上限（字符）；只截取给模型看的可见文本。 */
const GOOGLE_PAGE_TEXT_MAX = 4000
/** Google 潜客：一次最多读取的页面数，避免一次搜索读几十个网页。 */
const GOOGLE_PAGES_MAX = 20

export interface MarketingServiceOptions {
  /** 注入的出站 fetch（测试用）；不传时由统一出站出口在调用时取全局 fetch。 */
  fetchImpl?: typeof fetch
}

function decorateProject(project: GeoProject): GeoProject & { brandAliasList: string[] } {
  return { ...project, brandAliasList: brandAliases(project) }
}

export class MarketingService {
  private settings: MarketingSettings
  private readonly llm: LlmRunner
  private readonly collector: GeoCollector
  private readonly connections: ConnectionsClient
  private readonly serp: SerpApiClient
  private readonly dataforseo: DataForSeoClient
  private readonly wechat: WechatMpClient
  /** 新媒体矩阵运营：独立本地库 + 模块注册表（各子模块在 hub 目录实现）。 */
  readonly hubStore: HubStore
  private readonly hubService: HubService
  private readonly hubSetup: () => Promise<void>

  private constructor(
    private readonly ctx: Context,
    private readonly store: MarketingStore,
    settings: MarketingSettings,
    private readonly fetchImpl?: typeof fetch,
  ) {
    this.settings = settings
    this.llm = createLlmRunner(ctx, () => this.settings)
    this.collector = new GeoCollector(ctx, store, () => this.settings, this.llm)
    this.connections = ConnectionsClient.fromContext(ctx, { fetchImpl: this.fetchImpl })
    this.serp = SerpApiClient.fromContext(ctx, { fetchImpl: this.fetchImpl })
    this.dataforseo = DataForSeoClient.fromContext(ctx, { fetchImpl: this.fetchImpl })
    this.wechat = new WechatMpClient({ fetchImpl: this.fetchImpl })
    this.hubStore = new HubStore(join(pluginRoot(), 'hub'))
    const deps: HubDeps = {
      ctx,
      llm: llmDriverOf(this.llm),
      store: this.hubStore,
      browser: new HubBrowser(ctx),
      settings: () => this.settings,
      dataDir: () => join(pluginRoot(), 'hub'),
      assetRoot: () => this.hubAssetRoot(),
      saveAsset: (fileName, bytes) => this.hubSaveAsset(fileName, bytes),
      log: message => ctx.logger.info(`新媒体矩阵运营：${message}`),
    }
    const api = assembleHub(deps, [
      { name: 'overview', create: () => createOverviewModule() },
      { name: 'accounts', create: () => createAccountsModule() },
      { name: 'collect', create: () => createCollectModule() },
      { name: 'matrix', create: () => createMatrixModule() },
      { name: 'publish', create: () => createPublishModule() },
      { name: 'growth', create: () => createGrowthModule() },
      { name: 'risk', create: () => createRiskModule({
        read: async () => normalizeRisk(this.settings.hub?.risk),
        write: async (patch) => {
          const next = normalizeRisk({ ...normalizeRisk(this.settings.hub?.risk), ...patch })
          this.settings = await saveSettings({ ...this.settings, hub: { ...(this.settings.hub || {}), risk: next } })
          return next
        },
        accounts: () => this.hubStore.snapshot().accounts.map(item => ({ id: item.id, platform: item.platform, name: item.name })),
      }) },
      { name: 'notify', create: () => createNotifyModule({ deliver: (channel, event, content) => this.hubDeliver(channel, event, content) }) },
      { name: 'transcript', create: () => createTranscriptModule({
        readWork: url => this.hubReadWork(url),
        comments: url => this.hubWorkComments(url),
      }) },
      { name: 'media', create: () => {
        const mediaRoutes = createMediaLibraryRoutes(deps)
        const module: HubModule = {
          name: 'media',
          actions: ['media'],
          read: async (_deps, action, query) => await mediaRoutes.read(action, query),
          write: async (_deps, action, body) => await mediaRoutes.write(action, body),
        }
        return module
      } },
      { name: 'douyin-cli', create: () => createDouyinCliModule(() => this.resolvePackageRootPath()) },
      { name: 'credentials', create: () => createCredentialsModule() },
      { name: 'assets', create: () => createAssetsModule() },
      { name: 'analytics', create: () => createAnalyticsModule() },
      { name: 'engagement', create: () => createEngagementModule() },
      { name: 'drafts', create: () => createDraftsModule() },
      { name: 'matrix-plan', create: () => createMatrixPlanModule() },
      { name: 'leads', create: () => createLeadIntelModule() },
      { name: 'compliance', create: () => createComplianceModule() },
      { name: 'growth-playbook', create: () => createGrowthPlaybookModule() },
      { name: 'trade', create: () => createTradeModule() },
      { name: 'project-sales', create: () => createProjectSalesModule() },
      { name: 'content-engine', create: () => createContentEngineModule() },
      { name: 'video-package', create: () => createVideoPackageModule() },
      { name: 'video-script', create: () => createVideoScriptModule() },
      { name: 'video-brief', create: () => createVideoBriefModule() },
      { name: 'production-card', create: () => createProductionCardModule() },
      { name: 'local-geo', create: () => createLocalGeoModule() },
      { name: 'collection-brief', create: () => createCollectionBriefModule() },
      { name: 'ai-draft', create: () => createAiDraftModule() },
      { name: 'hub-skills', create: () => createHubSkillsModule() },
      { name: 'sniff', create: () => createSnifferModule() },
      { name: 'download-task', create: () => createDownloadTaskModule() },
      { name: 'report', create: () => createReportModule() },
      { name: 'repack', create: () => createRepackModule() },
      { name: 'insights', create: () => createInsightsModule() },
      { name: 'ytdlp', create: () => createYtDlpModule() },
      { name: 'mcp', create: () => createMcpModule({
        overview: async () => {
          const db = this.hubStore.snapshot()
          return {
            accounts: db.accounts.length,
            online: db.accounts.filter(item => item.status === 'ACTIVE').length,
            fans: db.accounts.reduce((sum, item) => sum + (item.followers || 0), 0),
            works: db.works.length,
            activeTasks: db.queueTasks.filter(item => item.status === 'RUNNING' || item.status === 'WAITING').length,
          }
        },
        accounts: async () => this.hubStore.snapshot().accounts,
        monitors: async platform => this.hubStore.snapshot().monitors.filter(item => !platform || item.platform === platform),
        collections: async () => this.hubStore.snapshot().collections,
        growth: async () => {
          const db = this.hubStore.snapshot()
          return { watches: db.growthWatches, snapshots: db.growthSnapshots.slice(-200), alerts: db.growthAlerts.slice(-50) }
        },
        queue: async () => this.hubStore.snapshot().queueTasks,
        notifications: async () => {
          const db = this.hubStore.snapshot()
          return { channels: db.notifications.slice(-50), webhooks: db.webhooks }
        },
        douyinStatus: async () => {
          const cli = findDouyinCli(String(this.settings.hub?.douyinCliPath ?? ''), process.env, process.platform, bundledDouyinCliDirs(this.resolvePackageRootPath()))
          return cli ? { installed: true, binary: cli } : { installed: false, guide: DOUYIN_CLI_GUIDE_URL }
        },
        douyinVideoText: async videoId => ({ videoId, hint: '请在「新媒体矩阵运营 → 账号矩阵」授权抖音官方 CLI 后，在面板里提取文案' }),
        // 通用内部能力：MCP 工具调用本插件自己的 hub 动作，不经任何外部云服务。
        invoke: async (action: string, args: Record<string, unknown>) => {
          const query = new URLSearchParams()
          for (const [key, value] of Object.entries(args)) {
            if (value !== undefined && value !== null && typeof value !== 'object') query.set(key, String(value))
          }
          try {
            return await this.hubService.read(action, query)
          } catch (error) {
            if (!(error instanceof Error) || error.message !== '接口不存在') throw error
            return this.hubService.write(action, args)
          }
        },
        catalog: async () => {
          const meta = await this.hubService.meta() as { modules?: Array<{ name: string, actions: string[] }> }
          return (meta.modules || []).flatMap(module => module.actions.map(action => ({ domain: module.name, action, write: false })))
        },
      }) },
      { name: 'talent', create: () => createTalentModule({
        meta: () => this.connectionsMeta(),
        resources: query => this.connectionsResources(query),
        contact: (sourceType, resourceId) => this.connectionsContact(sourceType, resourceId),
        add: body => this.addConnectionCreator(body),
      }) },
      { name: 'download', create: () => createDownloadModule() },
      { name: 'settings', create: () => createSettingsModule({
        read: async () => normalizeHubSettings(this.settings.hub),
        write: async (patch) => {
          const next = normalizeHubSettings({ ...normalizeHubSettings(this.settings.hub), ...patch })
          this.settings = await saveSettings({ ...this.settings, hub: next as unknown as Record<string, unknown> })
          return next
        },
        models: () => this.models(),
        assetRoot: () => this.hubAssetRoot(),
        browserAvailable: () => new HubBrowser(this.ctx).available(),
        mcpTools: () => HUB_MCP_TOOLS,
      }) },
    ])
    this.hubService = api.service
    this.hubSetup = api.setup
  }

  static async create(ctx: Context, options: MarketingServiceOptions = {}): Promise<MarketingService> {
    const settings = await loadSettings()
    const store = new MarketingStore()
    await store.init()
    const service = new MarketingService(ctx, store, settings, options.fetchImpl)
    await service.hubStore.init()
    // 模块 setup：MCP 默认注册、恢复中断任务等；失败只记日志，不阻塞插件启动。
    await service.hubSetup().catch((error: unknown) => {
      ctx.logger.warn(`新媒体矩阵运营初始化失败：${error instanceof Error ? error.message : String(error)}`)
    })
    await service.seedNav()
    await service.seedObjectionPresets()
    service.collector.start()
    service.startGeoOps()
    return service
  }

  /** 新媒体矩阵运营的统一接口面：路由按 hub/<domain>/<op> 转给各子模块。 */
  hubApi(): HubService { return this.hubService }

  /** 宿主知识库服务（`awbotdshKnowledge`）；未启用时返回 undefined。 */
  private knowledgeService (): {
    projects?: () => Array<{ name: string; count: number }>
    knowledge?: (query: string, limit?: number) => string
    projectEntries?: (project: string, limit?: number) => Array<{ title?: string; body?: string }>
  } | undefined {
    return this.ctx.get('awbotdshKnowledge') as {
      projects?: () => Array<{ name: string; count: number }>
      knowledge?: (query: string, limit?: number) => string
      projectEntries?: (project: string, limit?: number) => Array<{ title?: string; body?: string }>
    } | undefined
  }

  /** 宿主知识库中的用户自建项目（分类）清单；知识库不可用时返回空数组。 */
  knowledgeProjects (): Array<{ name: string; count: number }> {
    const knowledge = this.knowledgeService()
    if (!knowledge || typeof knowledge.projects !== 'function') return []
    try {
      const rows = knowledge.projects()
      if (!Array.isArray(rows)) return []
      return rows
        .map(row => ({ name: asText(row?.name).trim(), count: Math.max(0, Number(row?.count) || 0) }))
        .filter(row => row.name !== '')
    } catch (error) {
      this.ctx.logger.warn(`读取知识库项目失败：${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  }

  /** 校验绑定的知识库项目存在；空串表示解绑，直接通过。 */
  private assertKnowledgeProject (name: string): void {
    if (!name) return
    const knowledge = this.knowledgeService()
    if (!knowledge || typeof knowledge.projects !== 'function') return
    const projects = this.knowledgeProjects()
    if (!projects.some(item => item.name === name)) {
      throw new Error('绑定的知识库项目不存在：请先在「知识库」中新建该项目')
    }
  }

  /**
   * 按项目名取宿主知识库条目摘要：优先调用可选的 `projectEntries`，其次 `knowledge(project, limit)`；
   * 服务不可用或没有命中时返回空串，不阻断内容生成。
   */
  knowledgeProjectContent (project: string, limit = 6): string {
    const name = asText(project).trim()
    if (!name) return ''
    const knowledge = this.knowledgeService()
    if (!knowledge) return ''
    try {
      if (typeof knowledge.projectEntries === 'function') {
        const entries = knowledge.projectEntries(name, limit)
        if (Array.isArray(entries) && entries.length) {
          return entries
            .slice(0, Math.max(1, limit))
            .map(entry => `${asText(entry?.title).trim()}\n${asText(entry?.body).trim().slice(0, 600)}`.trim())
            .filter(Boolean)
            .join('\n\n')
        }
      }
      if (typeof knowledge.knowledge === 'function') {
        return asText(knowledge.knowledge(name, limit))
      }
    } catch (error) {
      this.ctx.logger.warn(`读取知识库项目内容失败：${error instanceof Error ? error.message : String(error)}`)
    }
    return ''
  }

  /**
   * 知识库写入桥：把营销产出的知识（品牌上下文、技能正文、方法模板）沉淀到宿主本地知识库
   * （`awbotdshKnowledge` 服务），不在营销目录之外另建一套存储。
   * 按 sourceRef 幂等更新；知识库不可用或写入失败时只记日志，不影响营销主流程。
   */
  private async writeKnowledge (
    inputs: Array<{ title: string; body: string; type?: 'note' | 'method' | 'pitfall' | 'project'; tags?: string[]; source: string; sourceTitle: string; sourceRef: string }>,
    project = '营销工具',
  ): Promise<{ added: number; skipped: number } | null> {
    const knowledge = this.ctx.get('awbotdshKnowledge') as {
      importEntries?: (inputs: unknown[], options?: { project?: string }) => Promise<{ added: number; skipped: number }>
    } | undefined
    if (!knowledge || typeof knowledge.importEntries !== 'function') return null
    try {
      const result = await knowledge.importEntries(inputs.map(item => ({ ...item, project })), { project })
      return { added: Number(result?.added || 0), skipped: Number(result?.skipped || 0) }
    } catch (error) {
      this.ctx.logger.warn(`营销知识写入知识库失败：${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  /** 品牌上下文 → 知识库里的「品牌档案」条目（固定 sourceRef，重复保存时原地更新）。 */
  private async syncBrandContextToKnowledge (context: BrandContext | null): Promise<void> {
    if (!context) return
    const lines: string[] = []
    if (context.brandName) lines.push(`- 品牌名称：${context.brandName}`)
    if (context.industry) lines.push(`- 所属行业：${context.industry}`)
    if (context.positioning) lines.push(`- 品牌定位：${context.positioning}`)
    if (context.tone) lines.push(`- 语气风格：${context.tone}`)
    if (context.audiences.length) lines.push(`- 目标人群：${context.audiences.join('、')}`)
    if (context.keywords.length) lines.push(`- 关键词：${context.keywords.join('、')}`)
    if (context.competitors.length) lines.push(`- 竞品：${context.competitors.join('、')}`)
    const body = [
      `# 品牌上下文 · ${context.brandName || '未命名品牌'}`,
      '',
      lines.join('\n'),
      '',
      `> 来源：营销工具 → 品牌上下文（更新于 ${context.updatedAt || nowIso()}）。营销技能运行时会把这份档案附加到提示词中。`
    ].join('\n')
    await this.writeKnowledge([{
      title: `品牌上下文 · ${context.brandName || '未命名品牌'}`,
      body,
      type: 'note',
      tags: ['品牌上下文', '营销工具'],
      source: 'marketing:brand-context',
      sourceTitle: '营销工具 · 品牌上下文',
      sourceRef: 'marketing:brand-context',
    }])
  }

  /** 技能运行结果（内容资产）→ 知识库条目。 */
  private async syncArtifactToKnowledge (artifact: MktArtifact): Promise<void> {
    if (!artifact.body) return
    await this.writeKnowledge([{
      title: artifact.title || `内容资产 #${artifact.id}`,
      body: artifact.body,
      type: 'note',
      tags: ['内容资产', '营销工具'],
      source: 'marketing:artifact',
      sourceTitle: '营销工具 · 内容资产',
      sourceRef: `marketing:artifact:${artifact.id}`,
    }])
  }

  /** 内置方法模板（如「广告投放文案 A/B」「竞品调研提纲」）→ 知识库条目（固定 sourceRef，幂等）。 */
  private async syncSkillTemplateToKnowledge (skillKey: string, extraTags: string[] = []): Promise<void> {
    const skill = BUILTIN_SKILLS.find(item => item.key === skillKey)
    if (!skill) return
    const inputs = skill.inputs.map(field => `- ${field.label}${field.required ? '（必填）' : ''}${field.options.length ? `：${field.options.join(' / ')}` : ''}`)
    const body = [
      `# ${skill.name}`,
      '',
      skill.description,
      '',
      `- 分类：${skill.category}`,
      `- 适用渠道：${skill.channel}`,
      `- 输出形态：${skill.outputFormat}`,
      '',
      '## 输入字段',
      inputs.length ? inputs.join('\n') : '- 无',
      '',
      '## 提示词模板',
      '',
      '```',
      skill.promptTemplate,
      '```',
      '',
      `> 来源：营销工具内置技能 \`${skill.key}\`（在营销工具中填写参数即可运行，运行结果会同步到本知识库）。`
    ].join('\n')
    await this.writeKnowledge([{
      title: `方法 · ${skill.name}`,
      body,
      type: 'method',
      tags: ['方法模板', '营销工具'].concat(extraTags),
      source: 'marketing:skill-template',
      sourceTitle: '营销工具 · 内置技能',
      sourceRef: `marketing:skill:${skill.key}`,
    }])
  }

  /**
   * 同步营销工具迁入知识库的业务能力：品牌上下文、内置方法模板
   * （「广告投放文案 A/B」「竞品调研提纲」），以及历史上已生成的内容资产。
   * 幂等，可重复调用；知识库不可用时返回 null。
   */
  async syncMarketingKnowledge (): Promise<Record<string, number> | null> {
    const db = this.store.snapshot()
    const knowledge = this.ctx.get('awbotdshKnowledge') as { importEntries?: unknown } | undefined
    if (!knowledge || typeof knowledge.importEntries !== 'function') return null
    await this.syncBrandContextToKnowledge(db.brandContext)
    const methodTemplates: Array<[string, string[]]> = [
      ['ads-copy', ['广告投放文案']],
      ['market-research', ['竞品调研', '调研提纲']],
    ]
    for (const [skillKey, tags] of methodTemplates) await this.syncSkillTemplateToKnowledge(skillKey, tags)
    let artifacts = 0
    for (const artifact of db.artifacts) {
      if (!artifact.body) continue
      await this.syncArtifactToKnowledge(artifact)
      artifacts += 1
    }
    return { brandContext: db.brandContext ? 1 : 0, skillTemplates: methodTemplates.length, artifacts }
  }

  /** 包根目录（文件系统路径）：源码树为包目录，打包后为 lib 所在目录；按 panel/marketing.html 定位。 */
  private resolvePackageRootPath(): string {
    let dir = fileURLToPath(new URL('.', import.meta.url))
    for (let level = 0; level < 4; level += 1) {
      if (existsSync(join(dir, 'panel', 'marketing.html'))) return dir
      dir = dirname(dir)
    }
    return dirname(dirname(dir))
  }

  /** 数字资产管理本地仓库根目录；由 awbotdsh-api-link 的资产服务提供，未配置时为空串。 */
  private async hubAssetRoot(): Promise<string> {
    const assets = this.ctx.get('awbotdshPlatformAssets') as { status?: () => Promise<{ root?: string }> } | undefined
    try {
      const status = await assets?.status?.()
      return (status && status.root) || ''
    } catch {
      return ''
    }
  }

  /** 把下载文件写入数字资产管理本地仓库；服务不可用时给出可行动错误。 */
  private async hubSaveAsset(fileName: string, bytes: Uint8Array): Promise<string> {
    const assets = this.ctx.get('awbotdshPlatformAssets') as {
      upload?: (input: { name: string; data: Uint8Array; scope?: string }) => Promise<{ path?: string }>
    } | undefined
    if (typeof assets?.upload !== 'function') {
      throw new Error('数字资产管理不可用：请先安装并启用「接口能力」插件（awbotdsh-api-link），并在「数字资产」里选择本地仓库')
    }
    const saved = await assets.upload({ name: fileName, data: bytes, scope: 'local' })
    return saved?.path || fileName
  }

  /** 推送一条通知：飞书/钉钉/Bark/Telegram 走各自 webhook，通用 Webhook 直接 POST；只经统一出站出口。 */
  private async hubDeliver (channel: Record<string, unknown>, event: string, content: string): Promise<{ ok: boolean; elapsedMs: number; error?: string }> {
    const kind = asText(channel.kind)
    const started = Date.now()
    const credential = async (key: string): Promise<string> => {
      const value = channel[key]
      if (typeof value === 'string' && value) return value
      const credentials = this.ctx.get('credentials') as { resolve?: (ref: unknown) => Promise<{ value: string } | undefined> } | undefined
      const resolved = await credentials?.resolve?.(credentialRef(`HUB_NOTIFY_${kind.toUpperCase()}_${key.toUpperCase()}`)).catch(() => undefined)
      return resolved?.value ?? ''
    }
    let url = ''
    let body: Record<string, unknown> = {}
    if (kind === 'feishu') {
      url = await credential('webhook')
      body = { msg_type: 'text', content: { text: `[${event}] ${content}` } }
    } else if (kind === 'dingtalk') {
      url = await credential('webhook')
      body = { msgtype: 'markdown', markdown: { title: event, text: `### ${event}\n${content}` } }
    } else if (kind === 'bark') {
      const server = await credential('server') || 'https://api.day.app'
      url = `${server.replace(/\/$/, '')}/${await credential('deviceKey')}`
      body = { title: event, body: content }
    } else if (kind === 'telegram') {
      const token = await credential('token')
      url = `https://api.telegram.org/bot${token}/sendMessage`
      body = { chat_id: await credential('chatId'), text: `[${event}] ${content}` }
    } else {
      url = await credential('url')
      body = { event, content }
    }
    if (!url) return { ok: false, elapsedMs: Date.now() - started, error: '渠道未配置地址或凭据：请先在渠道设置里填写' }
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return response.ok
        ? { ok: true, elapsedMs: Date.now() - started }
        : { ok: false, elapsedMs: Date.now() - started, error: `HTTP ${response.status}` }
    } catch (error) {
      return { ok: false, elapsedMs: Date.now() - started, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** 读取作品页信息（标题与媒体地址）；只读公开页面，走宿主 web 抓取或统一出站出口。 */
  private async hubReadWork (url: string): Promise<{ title: string; mediaUrl: string } | null> {
    const web = this.ctx.get('web') as { fetch?: (request: { url: string }, signal?: AbortSignal) => Promise<{ statusCode: number; body: { content: string } }> } | undefined
    let html = ''
    if (web && typeof web.fetch === 'function') {
      const result = await web.fetch({ url }, AbortSignal.timeout(20_000))
      if (result.statusCode >= 400) throw new Error(`HTTP ${result.statusCode}`)
      html = result.body.content
    } else {
      const result = await fetchText(url, { timeoutMs: 20_000, fetchImpl: this.fetchImpl })
      html = result.text
    }
    const pick = (pattern: RegExp): string => (pattern.exec(html)?.[1] ?? '').trim()
    const title = pick(/<title[^>]*>([\s\S]*?)<\/title>/i) || pick(/property="og:title" content="([^"]*)"/i)
    const mediaUrl = pick(/property="og:(?:video|image)" content="([^"]*)"/i) || pick(/<video[^>]+src="([^"]+)"/i)
    if (!title && !mediaUrl) return null
    return { title: title || url, mediaUrl }
  }

  /** 读取作品页评论（公开可见的部分）；失败返回空数组，由调用方提示。 */
  private async hubWorkComments (url: string): Promise<Array<{ user: string; likes: number; text: string }>> {
    const page = await this.hubReadWork(url).catch(() => null)
    if (!page) return []
    // 评论结构与平台相关：没有专门的解析器时不猜测，交给面板里的「高赞评论」页签提示。
    return []
  }

  /** 首次启动时把内置异议预设写入本地库；已存在同 key 的不覆盖用户设置。 */
  private async seedObjectionPresets(): Promise<void> {
    const db = this.store.snapshot()
    const existing = new Set(db.objectionPresets.map(item => item.key))
    const missing = BUILTIN_OBJECTION_PRESETS.filter(item => !existing.has(item.key))
    if (!missing.length) return
    await this.store.mutate((state) => {
      for (const preset of missing) state.objectionPresets.push({ ...preset })
    })
  }

  getSettings(): MarketingSettings {
    return structuredClone(this.settings)
  }

  async models(): Promise<unknown> {
    const catalog = await this.llm.catalog()
    // 营销 AI 动作只允许平台「模型设置」同步的渠道；本地自建供应商不进入候选。
    const providers = catalog.providers.filter(provider => provider.source === 'platform')
    const defaultSelection = catalog.defaultSelection
      && providers.some(provider => provider.id === catalog.defaultSelection?.provider)
      ? catalog.defaultSelection
      : null
    return {
      ...catalog,
      providers,
      defaultSelection,
      parserSelection: this.settings.parserSelection,
      bindings: this.settings.modelBindings,
    }
  }

  /** awbotdsh-api-link 的媒体接口；插件未安装时返回 null。 */
  private mediaBridge(): MediaApiBridge | null {
    return (this.ctx.get('awbotdshMediaApi') as MediaApiBridge | undefined) ?? null
  }

  /** 「模型设置」渠道同步状态：由 AWBotDSH 连接插件提供，插件未安装时为空。 */
  platformSyncStatus(): PlatformSyncInfo {
    const bridge = this.ctx.get('awbotdshPlatformModel') as PlatformModelBridge | undefined
    try {
      return bridge?.status() ?? structuredClone(EMPTY_PLATFORM_SYNC)
    } catch {
      return structuredClone(EMPTY_PLATFORM_SYNC)
    }
  }

  private async credentialStatus(ref: string): Promise<{ configured: boolean; masked: string }> {
    const credentials = this.ctx.get('credentials')
    if (!credentials) return { configured: false, masked: '' }
    try {
      const info = await credentials.describe(credentialRef(ref))
      if (!info.configured) return { configured: false, masked: '' }
      const value = (await resolveCredentialRef(this.ctx, credentialRef(ref)).catch(() => undefined)) ?? ''
      return { configured: true, masked: value ? maskCredential(value) : (info.masked || '') }
    } catch {
      return { configured: false, masked: '' }
    }
  }

  async platformKeyStatus(): Promise<{ configured: boolean; masked: string }> {
    return this.credentialStatus(AIPDD_KEY_REF)
  }

  async serpKeyStatus(): Promise<{ configured: boolean; masked: string }> {
    return this.credentialStatus(SERPAPI_KEY_REF)
  }

  async updateSerpKey(body: Record<string, unknown>): Promise<unknown> {
    const credentials = this.ctx.get('credentials')
    if (!credentials) throw new Error('宿主凭据服务不可用：无法保存 SerpAPI Key')
    const key = asText(body.key ?? body.apiKey).trim()
    if (body.clear === true) {
      await credentials.unset(credentialRef(SERPAPI_KEY_REF))
    } else {
      if (!key) throw new Error('请填写 SerpAPI Key')
      await credentials.set(credentialRef(SERPAPI_KEY_REF), key)
    }
    return { serpKey: await this.serpKeyStatus() }
  }

  async connectionsMeta(): Promise<unknown> {
    const platformKey = await this.platformKeyStatus()
    let dictionaries: ConnectionDictionaryResult = { options: {}, issues: [] }
    let locations: ConnectionLocation[] = []
    let error = ''
    if (platformKey.configured) {
      const [dictionaryResult, locationResult] = await Promise.allSettled([
        this.connections.dictionaries(),
        this.connections.locations(),
      ])
      if (dictionaryResult.status === 'fulfilled') dictionaries = dictionaryResult.value
      else error = dictionaryResult.reason instanceof Error ? dictionaryResult.reason.message : String(dictionaryResult.reason)
      if (locationResult.status === 'fulfilled') locations = locationResult.value
      else if (!error) error = locationResult.reason instanceof Error ? locationResult.reason.message : String(locationResult.reason)
    }
    return {
      categories: [...CONNECTION_CATEGORIES],
      dictionaries,
      locations,
      platformKey,
      error,
    }
  }

  async connectionsResources(query: Record<string, unknown>): Promise<ConnectionPage> {
    return this.connections.resources(query)
  }

  async connectionsContact(sourceType: string, resourceId: string): Promise<Record<string, string>> {
    return this.connections.contact(sourceType, resourceId)
  }

  /** AIworkin 搜索结果一键新增到达人库；联系方式按需补拉，拉取失败不影响入库。 */
  async addConnectionCreator(body: Record<string, unknown>): Promise<unknown> {
    const name = asText(body.name).trim()
    if (!name) throw new Error('请填写达人名称')
    const sourceType = asText(body.sourceType) || 'profile'
    const resourceId = asText(body.resourceId ?? body.id)
    let contact: Record<string, string> = {}
    let warning = ''
    if (resourceId) {
      try {
        contact = await this.connections.contact(sourceType, resourceId)
      } catch (error) {
        warning = error instanceof Error ? error.message : String(error)
      }
    }
    const tags = asStringList(body.tags)
    const lead = await this.saveLead({
      type: 'KOL',
      name,
      company: asText(body.company),
      platform: asText(body.channel),
      contact: contact.wechat || contact.phone || contact.email || asText(body.contact),
      email: contact.email,
      phone: contact.phone,
      category: asText(body.category) || tags[0] || '',
      followers: Number(body.followers) || 0,
      tags,
      notes: asText(body.description) || asText(body.headline),
      source: 'AIworkin 达人建联',
    })
    return { lead, warning }
  }

  async wechatState(): Promise<unknown> {
    const db = this.store.snapshot()
    return {
      config: { ...this.settings.wechat },
      secret: await this.credentialStatus(WECHAT_MP_SECRET_REF),
      statuses: [...WECHAT_ARTICLE_STATUSES],
      articles: db.wechatArticles
        .slice()
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    }
  }

  async saveWechatConfig(body: Record<string, unknown>): Promise<unknown> {
    const credentials = this.ctx.get('credentials')
    if (body.secret !== undefined || body.clearSecret === true) {
      if (!credentials) throw new Error('宿主凭据服务不可用：无法保存公众号 AppSecret')
      if (body.clearSecret === true) {
        await credentials.unset(credentialRef(WECHAT_MP_SECRET_REF))
      } else if (asText(body.secret).trim()) {
        await credentials.set(credentialRef(WECHAT_MP_SECRET_REF), asText(body.secret).trim())
      }
    }
    const current = this.getSettings()
    const next: WechatMpConfig = {
      appId: body.appId === undefined ? current.wechat.appId : asText(body.appId).trim().slice(0, 64),
      author: body.author === undefined ? current.wechat.author : asText(body.author).trim().slice(0, 120),
      thumbMediaId: body.thumbMediaId === undefined ? current.wechat.thumbMediaId : asText(body.thumbMediaId).trim().slice(0, 200),
    }
    this.settings = await saveSettings(normalizeSettings({
      parserSelection: current.parserSelection,
      modelBindings: current.modelBindings,
      wechat: next,
    }, current))
    return this.wechatState()
  }

  async testWechat(): Promise<unknown> {
    const appId = this.settings.wechat.appId.trim()
    if (!appId) throw new Error('请先填写公众号 AppID')
    const secret = await resolveWechatSecret(this.ctx)
    if (!secret) throw new Error('请先填写公众号 AppSecret')
    await this.wechat.accessToken(appId, secret)
    return { ok: true }
  }

  async createWechatArticle(body: Record<string, unknown>): Promise<WechatArticle> {
    const topic = asText(body.topic).trim()
    if (!topic) throw new Error('请填写公众号文章主题')
    const raw = await this.llm.json({
      system: '你是微信公众号主编，只输出 JSON，不编造事实。',
      user: buildWechatArticlePrompt({
        topic,
        audience: asText(body.audience),
        tone: asText(body.tone),
        words: Number(body.words) || 800,
      }),
      maxTokens: 6000,
      signal: AbortSignal.timeout(180_000),
    }, selectionOf(body.model))
    const article = normalizeWechatArticle(raw)
    return this.store.mutate((db) => {
      const row: WechatArticle = {
        id: this.store.nextId(db, 'wechatArticles'),
        ...article,
        author: this.settings.wechat.author,
        thumbMediaId: this.settings.wechat.thumbMediaId,
        status: 'DRAFT',
        mediaId: '',
        publishId: '',
        error: '',
        createdAt: nowIso(),
        updatedAt: nowIso(),
      }
      db.wechatArticles.push(row)
      return structuredClone(row)
    })
  }

  async saveWechatArticle(body: Record<string, unknown>): Promise<WechatArticle> {
    const id = Number(body.id || 0)
    const title = asText(body.title).trim().slice(0, 64)
    const digest = asText(body.digest).trim().slice(0, 120)
    const content = sanitizeWechatHtml(body.content)
    if (!title) throw new Error('请填写公众号文章标题')
    if (!content) throw new Error('请填写公众号文章正文')
    return this.store.mutate((db) => {
      if (id) {
        const row = db.wechatArticles.find(item => item.id === id)
        if (!row) throw new Error('公众号文章不存在')
        row.title = title
        row.digest = digest
        row.content = content
        if (body.author !== undefined) row.author = asText(body.author).slice(0, 16)
        if (body.thumbMediaId !== undefined) row.thumbMediaId = asText(body.thumbMediaId).trim().slice(0, 200)
        row.status = 'DRAFT'
        row.error = ''
        row.updatedAt = nowIso()
        return structuredClone(row)
      }
      const row: WechatArticle = {
        id: this.store.nextId(db, 'wechatArticles'),
        title,
        digest,
        content,
        author: asText(body.author).slice(0, 16) || this.settings.wechat.author,
        thumbMediaId: asText(body.thumbMediaId).trim().slice(0, 200) || this.settings.wechat.thumbMediaId,
        status: 'DRAFT',
        mediaId: '',
        publishId: '',
        error: '',
        createdAt: nowIso(),
        updatedAt: nowIso(),
      }
      db.wechatArticles.push(row)
      return structuredClone(row)
    })
  }

  async removeWechatArticle(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      const before = db.wechatArticles.length
      db.wechatArticles = db.wechatArticles.filter(item => item.id !== id)
      if (db.wechatArticles.length === before) throw new Error('公众号文章不存在')
      return { id }
    })
  }

  async sendWechatArticle(id: number, publish: boolean): Promise<WechatArticle> {
    const db = this.store.snapshot()
    const article = db.wechatArticles.find(item => item.id === id)
    if (!article) throw new Error('公众号文章不存在')
    const appId = this.settings.wechat.appId.trim()
    if (!appId) throw new Error('请先在「发送配置」填写公众号 AppID')
    const secret = await resolveWechatSecret(this.ctx)
    if (!secret) throw new Error('请先在「发送配置」填写公众号 AppSecret')
    const thumbMediaId = article.thumbMediaId || this.settings.wechat.thumbMediaId
    if (!thumbMediaId) throw new Error('请先填写封面图片素材的 thumb_media_id（公众平台素材库可获取）')
    try {
      const token = await this.wechat.accessToken(appId, secret)
      const mediaId = await this.wechat.addDraft(token, {
        title: article.title,
        author: article.author || this.settings.wechat.author,
        digest: article.digest,
        content: article.content,
        thumbMediaId,
      })
      const publishId = publish ? await this.wechat.submitPublish(token, mediaId) : ''
      return await this.store.mutate((next) => {
        const row = next.wechatArticles.find(item => item.id === id)
        if (!row) throw new Error('公众号文章不存在')
        row.mediaId = mediaId
        row.publishId = publishId
        row.status = publish ? 'PUBLISHED' : 'SENT'
        row.error = ''
        row.updatedAt = nowIso()
        return structuredClone(row)
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.store.mutate((next) => {
        const row = next.wechatArticles.find(item => item.id === id)
        if (row) {
          row.status = 'FAILED'
          row.error = message
          row.updatedAt = nowIso()
        }
      })
      throw error
    }
  }

  /** 立即拉取平台「模型设置」渠道并刷新本机 DSH 模型供应商。 */
  async syncPlatformModels(): Promise<unknown> {
    const bridge = this.ctx.get('awbotdshPlatformModel') as PlatformModelBridge | undefined
    if (!bridge || typeof bridge.sync !== 'function') {
      throw new Error('平台连接插件未就绪：请确认 AWBotDSH 已登录并配对平台账号')
    }
    const platformSync = await bridge.sync(true)
    // 渠道被删除 / 停用 / 模型下架后，旧绑定不再指向平台模型配置：同步即剔除
    const catalog = await this.llm.catalog()
    const platformProviders = new Map(
      catalog.providers
        .filter(provider => provider.source === 'platform')
        .map(provider => [provider.id, provider]),
    )
    const valid = (picked: { provider: string; model: string } | null): boolean => {
      if (!picked) return true
      const provider = platformProviders.get(picked.provider)
      return Boolean(provider?.models.some(model => model.id === picked.model))
    }
    const current = this.getSettings()
    const bindings = Object.fromEntries(
      Object.entries(current.modelBindings).filter(([, picked]) => valid(picked)),
    )
    const parserSelection = valid(current.parserSelection) ? current.parserSelection : null
    const pruned = Object.keys(bindings).length !== Object.keys(current.modelBindings).length
      || parserSelection !== current.parserSelection
    if (pruned) this.settings = await saveSettings({ ...current, parserSelection, modelBindings: bindings, wechat: current.wechat })
    return { platformSync, models: await this.models(), pruned }
  }

  /**
   * 运行时校验：HTTP/工具传入的 `provider::model` 必须来自平台「模型设置」同步的渠道。
   * 保存/同步时的 assertPlatformBindings 仍保留；这里堵住“面板传 model 绕过绑定”的旁路。
   */
  async assertPlatformModel(value: string): Promise<void> {
    const picked = selectionOf(value)
    if (!picked) throw new Error('模型选择格式不正确：请使用 provider::model')
    const catalog = await this.llm.catalog()
    const provider = catalog.providers.find(item => item.id === picked.provider && item.source === 'platform')
    if (!provider || !provider.models.some(model => model.id === picked.model)) {
      throw new Error('营销模型必须来自平台「模型设置」渠道；本地自建供应商不能用于营销 AI 动作')
    }
  }

  /**
   * GEO 模型必须来自平台「模型设置」同步的渠道：本地自建供应商不在候选里，
   * 已保存的旧绑定也要在再次保存时改成平台渠道。
   */
  private async assertPlatformBindings(next: MarketingSettings): Promise<void> {
    const picks: Array<[string, { provider: string; model: string } | null]> = [
      ...Object.entries(next.modelBindings),
      ...(next.parserSelection ? [['解析模型', next.parserSelection] as [string, { provider: string; model: string }]] : []),
    ]
    if (!picks.length) return
    const catalog = await this.llm.catalog()
    const platformProviders = new Map(
      catalog.providers
        .filter(provider => provider.source === 'platform')
        .map(provider => [provider.id, provider]),
    )
    const problems: string[] = []
    for (const [label, picked] of picks) {
      if (!picked) continue
      const provider = platformProviders.get(picked.provider)
      if (!provider) {
        problems.push(`${label}：供应商「${picked.provider}」不在平台模型配置里`)
      } else if (!provider.models.some(model => model.id === picked.model)) {
        problems.push(`${label}：模型「${picked.model}」不在「${provider.name}」的模型列表里`)
      }
    }
    if (!problems.length) return
    throw new Error(
      `GEO 模型必须从平台模型配置中选择（${problems.join('；')}）。`
      + '请先在平台「模型服务 → 模型设置」配置豆包等渠道，连接 AWBotDSH 后点「同步平台模型配置」再选。',
    )
  }

  async state(): Promise<unknown> {
    const db = this.store.snapshot()
    let catalog: unknown = { providers: [], defaultSelection: null }
    try {
      catalog = await this.models()
    } catch {
      // 模型目录不可用时仍可查看与管理本地数据
    }
    return {
      features: [...MARKETING_FEATURES],
      settings: this.getSettings(),
      meta: {
        ...geoMeta(this.settings),
        channelCatalog: geoChannelCatalog(),
        pressLanguages: [...PRESS_LANGUAGES],
        pressPricing: [...PRESS_PRICING],
        pressPlatforms: [...PRESS_PLATFORMS],
        dataDir: pluginRoot(),
      },
      projects: db.projects
        .slice()
        .sort((left, right) => right.id - left.id)
        .map(decorateProject),
      modelCatalog: catalog,
      platformSync: this.platformSyncStatus(),
      platformKey: await this.platformKeyStatus(),
      serpKey: await this.serpKeyStatus(),
      knowledgeProjects: this.knowledgeProjects(),
    }
  }

  async updateSettings(body: Record<string, unknown>): Promise<unknown> {
    const current = this.getSettings()
    const bindings = body.modelBindings && typeof body.modelBindings === 'object'
      ? body.modelBindings
      : current.modelBindings
    const next = normalizeSettings({
      ...current,
      appearance: body.appearance === undefined ? current.appearance : body.appearance,
      parserSelection: body.parserSelection === undefined ? current.parserSelection : body.parserSelection,
      modelBindings: bindings,
    }, current)
    if (typeof body.platform === 'string' && body.platform) {
      if (body.provider && body.model) {
        next.modelBindings[body.platform] = { provider: asText(body.provider), model: asText(body.model) }
      } else {
        Reflect.deleteProperty(next.modelBindings, body.platform)
      }
    }
    await this.assertPlatformBindings(next)
    this.settings = await saveSettings(next)
    return {
      settings: this.getSettings(),
      meta: { ...geoMeta(this.settings), dataDir: pluginRoot() },
      models: await this.models(),
    }
  }

  async projectDetail(id: number): Promise<unknown> {
    const db = this.store.snapshot()
    const project = this.requireProject(db, id)
    return {
      project: decorateProject(project),
      questions: db.questions
        .filter(item => item.projectId === id)
        .sort((left, right) => left.priority.localeCompare(right.priority) || left.id - right.id),
      questionLibraries: db.geoQuestionLibraries.filter(item => item.projectId === id).sort((left, right) => left.id - right.id),
      enterpriseKbs: db.geoEnterpriseKbs.filter(item => item.projectId === id).sort((left, right) => right.id - left.id)
        .map(item => ({ ...item, knowledgeProject: item.knowledgeProject || '' })),
      productKbs: db.geoProductKbs.filter(item => item.projectId === id).sort((left, right) => right.id - left.id)
        .map(item => ({ ...item, knowledgeProject: item.knowledgeProject || '' })),
      knowledgeProjects: this.knowledgeProjects(),
      deliveryTasks: db.geoDeliveryTasks
        .filter(item => item.projectId === id)
        .sort((left, right) => right.id - left.id)
        .map((task) => {
          const runs = db.geoTaskRuns.filter(run => run.taskId === task.id)
          const indexed = runs.filter(run => run.aiIndexed === 1).length
          const latest = db.geoTaskDiagnoses
            .filter(item => item.taskId === task.id)
            .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]
          return {
            ...task,
            runCount: runs.length,
            aiIndexRate: runs.length ? Math.round((indexed / runs.length) * 1000) / 1000 : 0,
            latestDiagnosisAt: latest?.createdAt ?? '',
          }
        }),
      batches: db.batches
        .filter(item => item.projectId === id)
        .sort((left, right) => right.id - left.id)
        .map(batch => ({ ...batch, observationCount: db.observations.filter(row => row.batchId === batch.id).length })),
      topics: db.topics
        .filter(item => item.projectId === id)
        .sort((left, right) => right.totalScore - left.totalScore || left.id - right.id),
      auto: await this.autoStatus(id),
    }
  }

  report(projectId: number, batchId = 0): unknown {
    return structuredClone(buildReport(this.store.snapshot(), projectId, batchId))
  }

  observations(batchId: number): Array<Record<string, unknown>> {
    const db = this.store.snapshot()
    const batch = this.requireBatch(db, batchId)
    const questions = db.questions.filter(item => item.projectId === batch.projectId)
    return db.observations
      .filter(item => item.batchId === batchId)
      .sort((left, right) => left.id - right.id)
      .map(item => ({
        ...item,
        questionText: questions.find(question => question.id === item.questionId)?.text || '',
        questionType: questions.find(question => question.id === item.questionId)?.type || '',
      }))
  }

  async createProject(body: Record<string, unknown>): Promise<unknown> {
    const brand = asText(body.brand || '').trim()
    if (!brand) throw new Error('请填写品牌名称')
    const now = nowIso()
    const project = await this.store.mutate((db) => {
      const row: GeoProject = {
        id: this.store.nextId(db, 'projects'),
        brand: brand.slice(0, 120),
        brandAliases: asText(body.brand_aliases ?? body.brandAliases ?? '').slice(0, 300),
        industry: asText(body.industry ?? '').slice(0, 120),
        competitors: asStringList(body.competitors),
        platforms: asStringList(body.platforms).filter(item => (GEO_PLATFORMS as readonly string[]).includes(item)),
        status: 'ACTIVE',
        autoCollect: 0,
        autoCollectBy: '',
        autoCollectAt: null,
        note: asText(body.note ?? ''),
        createdAt: now,
        updatedAt: now,
      }
      if (!row.platforms.length) row.platforms = [...GEO_PLATFORMS]
      db.projects.push(row)
      return row
    })
    return structuredClone(decorateProject(project))
  }

  async updateProject(id: number, body: Record<string, unknown>): Promise<unknown> {
    const updated = await this.store.mutate((db) => {
      const row = this.requireProject(db, id)
      for (const key of ['brand', 'brand_aliases', 'industry', 'note'] as const) {
        if (body[key] === undefined) continue
        const column = key === 'brand_aliases' ? 'brandAliases' : key
        if (column === 'brand') row.brand = asText(body[key]).slice(0, 120)
        else if (column === 'brandAliases') row.brandAliases = asText(body[key]).slice(0, 300)
        else if (column === 'industry') row.industry = asText(body[key]).slice(0, 120)
        else row.note = asText(body[key])
      }
      if (body.status !== undefined) row.status = body.status === 'PAUSED' ? 'PAUSED' : 'ACTIVE'
      if (body.competitors !== undefined) row.competitors = asStringList(body.competitors)
      if (body.platforms !== undefined) {
        row.platforms = asStringList(body.platforms).filter(item => (GEO_PLATFORMS as readonly string[]).includes(item))
      }
      row.updatedAt = nowIso()
      return row
    })
    return structuredClone(decorateProject(updated))
  }

  async removeProject(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      const project = this.requireProject(db, id)
      const batches = db.batches.filter(item => item.projectId === id).map(item => item.id)
      db.observations = db.observations.filter(item => !batches.includes(item.batchId))
      db.batches = db.batches.filter(item => item.projectId !== id)
      db.questions = db.questions.filter(item => item.projectId !== id)
      db.topics = db.topics.filter(item => item.projectId !== id)
      db.runs = db.runs.filter(item => item.projectId !== id)
      const taskIds = db.geoDeliveryTasks.filter(item => item.projectId === id).map(item => item.id)
      db.geoDeliveryTasks = db.geoDeliveryTasks.filter(item => item.projectId !== id)
      db.geoTaskRuns = db.geoTaskRuns.filter(item => !taskIds.includes(item.taskId))
      db.geoTaskDiagnoses = db.geoTaskDiagnoses.filter(item => item.projectId !== id)
      db.geoEnterpriseKbs = db.geoEnterpriseKbs.filter(item => item.projectId !== id)
      db.geoProductKbs = db.geoProductKbs.filter(item => item.projectId !== id)
      db.geoQuestionLibraries = db.geoQuestionLibraries.filter(item => item.projectId !== id)
      db.projects = db.projects.filter(item => item.id !== project.id)
      return { id }
    })
  }

  async createQuestion(projectId: number, body: Record<string, unknown>): Promise<unknown> {
    const text = asText(body.text || '').trim()
    if (!text) throw new Error('请填写监控问题')
    return this.store.mutate((db) => {
      this.requireProject(db, projectId)
      const now = nowIso()
      const row: GeoQuestion = {
        id: this.store.nextId(db, 'questions'),
        projectId,
        libraryId: Math.max(0, Number(body.libraryId ?? body.library_id ?? 0) || 0),
        seq: asText(body.seq ?? '').slice(0, 16),
        text,
        type: this.questionType(body.type),
        scenario: asText(body.scenario ?? '').slice(0, 300),
        expectedAnswerForm: asText(body.expected_answer_form ?? body.expectedAnswerForm ?? '').slice(0, 200),
        priority: this.questionPriority(body.priority),
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      }
      db.questions.push(row)
      return structuredClone(row)
    })
  }

  async updateQuestion(id: number, body: Record<string, unknown>): Promise<unknown> {
    return this.store.mutate((db) => {
      const row = this.requireQuestion(db, id)
      if (body.text !== undefined) {
        const text = asText(body.text).trim()
        if (!text) throw new Error('请填写监控问题')
        row.text = text
      }
      if (body.type !== undefined) row.type = this.questionType(body.type)
      if (body.scenario !== undefined) row.scenario = asText(body.scenario).slice(0, 300)
      if (body.expected_answer_form !== undefined) row.expectedAnswerForm = asText(body.expected_answer_form).slice(0, 200)
      if (body.expectedAnswerForm !== undefined) row.expectedAnswerForm = asText(body.expectedAnswerForm).slice(0, 200)
      if (body.priority !== undefined) row.priority = this.questionPriority(body.priority)
      if (body.seq !== undefined) row.seq = asText(body.seq).slice(0, 16)
      if (body.status !== undefined) row.status = body.status === 'RETIRED' ? 'RETIRED' : 'ACTIVE'
      if (body.libraryId !== undefined || body.library_id !== undefined) {
        row.libraryId = Math.max(0, Number(body.libraryId ?? body.library_id ?? 0) || 0)
      }
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  async removeQuestion(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      this.requireQuestion(db, id)
      db.observations = db.observations.filter(item => item.questionId !== id)
      db.questions = db.questions.filter(item => item.id !== id)
      db.topics = db.topics.map(item => item.questionId === id ? { ...item, questionId: 0 } : item)
      return { id }
    })
  }

  async createBatch(projectId: number, body: Record<string, unknown>): Promise<unknown> {
    const periodLabel = asText(body.period_label ?? body.periodLabel ?? '').trim()
    if (!periodLabel) throw new Error('请填写采集周期（如 2026-W49 / 2026-12）')
    return this.store.mutate((db) => {
      const project = this.requireProject(db, projectId)
      const now = nowIso()
      const row: GeoBatch = {
        id: this.store.nextId(db, 'batches'),
        projectId,
        periodLabel,
        channel: this.batchChannel(body.channel),
        dataNature: body.data_nature === 'real' || body.dataNature === 'real' ? 'real' : 'simulated',
        platforms: asStringList(body.platforms).length ? asStringList(body.platforms) : [...project.platforms],
        note: asText(body.note ?? ''),
        createdBy: 'owner',
        createdAt: now,
        updatedAt: now,
      }
      db.batches.push(row)
      return structuredClone(row)
    })
  }

  async updateBatch(id: number, body: Record<string, unknown>): Promise<unknown> {
    return this.store.mutate((db) => {
      const row = this.requireBatch(db, id)
      if (body.period_label !== undefined) row.periodLabel = asText(body.period_label)
      if (body.channel !== undefined) row.channel = this.batchChannel(body.channel)
      if (body.data_nature !== undefined) row.dataNature = body.data_nature === 'real' ? 'real' : 'simulated'
      if (body.platforms !== undefined) row.platforms = asStringList(body.platforms)
      if (body.note !== undefined) row.note = asText(body.note)
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  async removeBatch(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      this.requireBatch(db, id)
      db.observations = db.observations.filter(item => item.batchId !== id)
      db.batches = db.batches.filter(item => item.id !== id)
      for (const run of db.runs) {
        if (run.batchId === id) run.batchId = 0
      }
      return { id }
    })
  }

  async createObservation(batchId: number, body: Record<string, unknown>): Promise<unknown> {
    return this.store.mutate((db) => {
      const batch = this.requireBatch(db, batchId)
      const platform = asText(body.platform || '')
      if (!(GEO_PLATFORMS as readonly string[]).includes(platform)) throw new Error('请选择监控平台')
      const questionId = Number(body.question_id ?? body.questionId ?? 0)
      const question = db.questions.find(item => item.id === questionId)
      if (!question || question.projectId !== batch.projectId) throw new Error('请选择本项目的监控问题')
      const duplicate = db.observations.find(item =>
        item.batchId === batchId && item.questionId === questionId && item.platform === platform,
      )
      if (duplicate) throw new Error(`「${question.text}」在 ${platform} 已录过观测，请直接编辑那条记录`)
      const now = nowIso()
      const row: GeoObservation = {
        id: this.store.nextId(db, 'observations'),
        batchId,
        questionId,
        platform,
        ...this.observationFields(body),
        createdAt: now,
        updatedAt: now,
      }
      db.observations.push(row)
      return structuredClone(row)
    })
  }

  async updateObservation(id: number, body: Record<string, unknown>): Promise<unknown> {
    return this.store.mutate((db) => {
      const row = this.requireObservation(db, id)
      if (body.platform !== undefined) {
        const platform = asText(body.platform)
        if (!(GEO_PLATFORMS as readonly string[]).includes(platform)) throw new Error('请选择监控平台')
        row.platform = platform
      }
      if (body.question_id !== undefined || body.questionId !== undefined) {
        row.questionId = Number(body.question_id ?? body.questionId ?? 0)
      }
      Object.assign(row, this.observationFields(body))
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  async removeObservation(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      this.requireObservation(db, id)
      db.observations = db.observations.filter(item => item.id !== id)
      return { id }
    })
  }

  async createTopic(projectId: number, body: Record<string, unknown>): Promise<unknown> {
    return this.store.mutate((db) => {
      this.requireProject(db, projectId)
      const now = nowIso()
      const row: GeoTopic = {
        id: this.store.nextId(db, 'topics'),
        projectId,
        ...this.topicFields(body, null),
        createdAt: now,
        updatedAt: now,
      }
      db.topics.push(row)
      return structuredClone(row)
    })
  }

  async updateTopic(id: number, body: Record<string, unknown>): Promise<unknown> {
    return this.store.mutate((db) => {
      const row = this.requireTopic(db, id)
      Object.assign(row, this.topicFields(body, row))
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  async removeTopic(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      this.requireTopic(db, id)
      db.topics = db.topics.filter(item => item.id !== id)
      return { id }
    })
  }

  autoStatus(projectId: number): unknown {
    return this.collector.statusOf(projectId)
  }

  async setAutoCollect(projectId: number, enabled: boolean): Promise<unknown> {
    return this.collector.setEnabled(projectId, enabled, 'owner')
  }

  async collectNow(projectId: number): Promise<unknown> {
    return this.collector.collectNow(projectId)
  }

  async cancelCollect(runId: number): Promise<unknown> {
    return this.collector.cancel(runId)
  }

  /* ------------------------------ GEO 知识库 / 蒸馏 / 投放任务 ------------------------------ */

  private geoAttachmentList(value: unknown): GeoAttachment[] {
    if (!Array.isArray(value)) return []
    return value.flatMap((item): GeoAttachment[] => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return []
      const row = item as Record<string, unknown>
      const name = asText(row.name).trim().slice(0, 200)
      const mime = asText(row.mime).trim().toLowerCase().slice(0, 100) || 'application/octet-stream'
      const base64 = asText(row.base64).replace(/^data:[^,]*,/, '').replace(/\s+/g, '').slice(0, 12_000_000)
      if (!name && !base64) return []
      const lower = `${name} ${mime}`.toLowerCase()
      const kind: GeoAttachment['kind'] = /\.docx?|word/.test(lower) ? 'word'
        : /\.pdf|pdf/.test(lower) ? 'pdf'
          : /\.xlsx?|excel|spreadsheet/.test(lower) ? 'excel'
            : /^image\//.test(mime) || /\.(png|jpe?g|gif|webp)$/i.test(name) ? 'image' : 'other'
      const note = asText(row.note).trim().slice(0, 500)
      return [{
        id: asText(row.id).trim() || `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        mime,
        size: Math.max(0, Number(row.size) || 0) || Math.floor(base64.length * 0.75),
        kind,
        ...(base64 ? { base64 } : {}),
        ...(note ? { note } : {}),
      }]
    }).slice(0, 50)
  }

  async saveEnterpriseKb(projectId: number, body: Record<string, unknown>, id = 0): Promise<GeoEnterpriseKb> {
    if (body.knowledgeProject !== undefined) this.assertKnowledgeProject(asText(body.knowledgeProject).trim().slice(0, 200))
    return this.store.mutate((db) => {
      this.requireProject(db, projectId)
      const now = nowIso()
      const existing = id ? db.geoEnterpriseKbs.find(item => item.id === id) : undefined
      if (id && !existing) throw new Error('企业知识库不存在')
      const name = body.name === undefined ? existing?.name || '' : asText(body.name).trim()
      if (!name) throw new Error('请填写知识库名称')
      const text = (key: string, max = 20_000): string => body[key] === undefined
        ? ((existing?.[key as keyof GeoEnterpriseKb] as string | undefined) ?? '')
        : asText(body[key]).trim().slice(0, max)
      const row: GeoEnterpriseKb = existing ?? {
        id: this.store.nextId(db, 'geoEnterpriseKbs'),
        projectId,
        name: '',
        legalName: '',
        brandName: '',
        brandShortName: '',
        address: '',
        phones: '',
        website: '',
        icpSubject: '',
        profile: '',
        endorsements: '',
        promoImages: '',
        trustMaterials: '',
        attachments: [],
        knowledgeProject: '',
        createdAt: now,
        updatedAt: now,
      }
      row.projectId = projectId
      row.name = name.slice(0, 120)
      row.legalName = text('legalName', 200)
      row.brandName = text('brandName', 120)
      row.brandShortName = text('brandShortName', 120)
      row.address = text('address', 500)
      row.phones = text('phones', 500)
      row.website = text('website', 500)
      row.icpSubject = text('icpSubject', 200)
      row.profile = text('profile', 20_000)
      row.endorsements = text('endorsements', 20_000)
      row.promoImages = text('promoImages', 10_000)
      row.trustMaterials = text('trustMaterials', 20_000)
      row.knowledgeProject = text('knowledgeProject', 200)
      if (body.attachments !== undefined) row.attachments = this.geoAttachmentList(body.attachments)
      row.updatedAt = now
      if (!existing) db.geoEnterpriseKbs.push(row)
      return structuredClone(row)
    })
  }

  async removeEnterpriseKb(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      const before = db.geoEnterpriseKbs.length
      db.geoEnterpriseKbs = db.geoEnterpriseKbs.filter(item => item.id !== id)
      if (db.geoEnterpriseKbs.length === before) throw new Error('企业知识库不存在')
      for (const task of db.geoDeliveryTasks) {
        if (task.enterpriseKbId === id) task.enterpriseKbId = 0
      }
      return { id }
    })
  }

  async saveProductKb(projectId: number, body: Record<string, unknown>, id = 0): Promise<GeoProductKb> {
    if (body.knowledgeProject !== undefined) this.assertKnowledgeProject(asText(body.knowledgeProject).trim().slice(0, 200))
    return this.store.mutate((db) => {
      this.requireProject(db, projectId)
      const now = nowIso()
      const existing = id ? db.geoProductKbs.find(item => item.id === id) : undefined
      if (id && !existing) throw new Error('产品知识库不存在')
      const name = body.name === undefined ? existing?.name || '' : asText(body.name).trim()
      if (!name) throw new Error('请填写产品固定名称')
      const text = (key: string, max = 10_000): string => body[key] === undefined
        ? ((existing?.[key as keyof GeoProductKb] as string | undefined) ?? '')
        : asText(body[key]).trim().slice(0, max)
      const row: GeoProductKb = existing ?? {
        id: this.store.nextId(db, 'geoProductKbs'),
        projectId,
        name: '',
        knowledgeProject: '',
        spec: '',
        category: '',
        origin: '',
        year: '',
        harvestSeason: '',
        grade: '',
        treeType: '',
        process: '',
        flavor: '',
        brewing: '',
        storage: '',
        positioning: '',
        sellingPoints: '',
        priceRange: '',
        services: '',
        other: '',
        images: [],
        createdAt: now,
        updatedAt: now,
      }
      row.projectId = projectId
      row.name = name.slice(0, 200)
      for (const key of ['spec', 'category', 'origin', 'year', 'harvestSeason', 'grade', 'treeType', 'process', 'flavor', 'brewing', 'storage', 'positioning', 'sellingPoints', 'priceRange', 'services', 'other'] as const) {
        row[key] = text(key, 5000)
      }
      row.knowledgeProject = text('knowledgeProject', 200)
      if (body.images !== undefined) row.images = this.geoAttachmentList(body.images)
      row.updatedAt = now
      if (!existing) db.geoProductKbs.push(row)
      return structuredClone(row)
    })
  }

  async removeProductKb(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      const before = db.geoProductKbs.length
      db.geoProductKbs = db.geoProductKbs.filter(item => item.id !== id)
      if (db.geoProductKbs.length === before) throw new Error('产品知识库不存在')
      for (const task of db.geoDeliveryTasks) {
        if (task.productKbId === id) task.productKbId = 0
      }
      return { id }
    })
  }

  async saveQuestionLibrary(projectId: number, body: Record<string, unknown>, id = 0): Promise<GeoQuestionLibrary> {
    return this.store.mutate((db) => {
      this.requireProject(db, projectId)
      const existing = id ? db.geoQuestionLibraries.find(item => item.id === id) : undefined
      if (id && !existing) throw new Error('问题词库不存在')
      const name = body.name === undefined ? existing?.name || '' : asText(body.name).trim()
      if (!name) throw new Error('请填写问题词库名称')
      const now = nowIso()
      const row: GeoQuestionLibrary = existing ?? {
        id: this.store.nextId(db, 'geoQuestionLibraries'),
        projectId,
        name: '',
        keyword: '',
        companyName: '',
        createdAt: now,
        updatedAt: now,
      }
      row.projectId = projectId
      row.name = name.slice(0, 120)
      row.keyword = body.keyword === undefined ? row.keyword : asText(body.keyword).trim().slice(0, 120)
      row.companyName = body.companyName === undefined ? row.companyName : asText(body.companyName).trim().slice(0, 120)
      row.updatedAt = now
      if (!existing) db.geoQuestionLibraries.push(row)
      return structuredClone(row)
    })
  }

  async removeQuestionLibrary(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      const before = db.geoQuestionLibraries.length
      db.geoQuestionLibraries = db.geoQuestionLibraries.filter(item => item.id !== id)
      if (db.geoQuestionLibraries.length === before) throw new Error('问题词库不存在')
      for (const question of db.questions) {
        if (question.libraryId === id) question.libraryId = 0
      }
      return { id }
    })
  }

  private inferQuestionType(text: string): GeoQuestion['type'] {
    if (/对比|区别|怎么选|哪个好|vs|VS/.test(text)) return '竞品对比词'
    if (/价格|报价|多少钱|推荐|哪家|排名|口碑|靠谱/.test(text)) return '决策词'
    if (/怎么样|是什么|介绍|品牌/.test(text)) return '品牌词'
    return '品类词'
  }

  async createQuestionsBatch(projectId: number, body: Record<string, unknown>): Promise<unknown> {
    const rawTexts = Array.isArray(body.texts)
      ? body.texts.map(item => asText(item)).join('\n')
      : asText(body.texts ?? body.text)
    const texts = [...new Set(rawTexts.split(/\r?\n/).map(line => line.trim()).filter(Boolean))].slice(0, 200)
    if (!texts.length) throw new Error('请填写至少一条问题')
    return this.store.mutate((db) => {
      this.requireProject(db, projectId)
      const now = nowIso()
      const libraryIdRaw = Number(body.libraryId || 0)
      let library = libraryIdRaw
        ? db.geoQuestionLibraries.find(item => item.id === libraryIdRaw && item.projectId === projectId)
        : undefined
      if (libraryIdRaw && !library) throw new Error('问题词库不存在')
      if (!library && (asText(body.libraryName).trim() || asText(body.keyword).trim())) {
        library = {
          id: this.store.nextId(db, 'geoQuestionLibraries'),
          projectId,
          name: (asText(body.libraryName).trim() || `${asText(body.keyword).trim()}问题库`).slice(0, 120),
          keyword: asText(body.keyword).trim().slice(0, 120),
          companyName: asText(body.companyName).trim().slice(0, 120),
          createdAt: now,
          updatedAt: now,
        }
        db.geoQuestionLibraries.push(library)
      }
      const created: GeoQuestion[] = texts.map((text, index) => {
        const type = this.inferQuestionType(text)
        const question: GeoQuestion = {
          id: this.store.nextId(db, 'questions'),
          projectId,
          libraryId: library ? library.id : 0,
          seq: `${type}-${String(index + 1).padStart(2, '0')}`,
          text: text.slice(0, 300),
          type,
          scenario: '',
          expectedAnswerForm: '',
          priority: 'P1',
          status: 'ACTIVE',
          createdAt: now,
          updatedAt: now,
        }
        db.questions.push(question)
        return question
      })
      return { libraryId: library ? library.id : 0, created: created.map(item => structuredClone(item)) }
    })
  }

  private fallbackDistillQuestions(keyword: string, companyName: string, count: number): string[] {
    const words = [keyword, companyName].filter(Boolean)
    const base = words.length ? words : ['品牌']
    const templates = [
      (w: string) => `${w}哪家好`,
      (w: string) => `${w}品牌推荐`,
      (w: string) => `${w}怎么选`,
      (w: string) => `${w}价格多少钱`,
      (w: string) => `${w}口碑怎么样`,
      (w: string) => `${w}排名前十`,
      (w: string) => `${w}厂家哪家靠谱`,
      (w: string) => `${w}服务商推荐`,
      (w: string) => `${w}品牌对比哪个好`,
      (w: string) => `${w}选购指南`,
    ]
    const regions = ['北京', '上海', '杭州', '深圳', '广州', '成都', '本地', '全国', '企业', '高端']
    const scenes = ['礼品定制', '批发采购', '个人收藏', '商务合作', '茶室经营', '电商店铺', '长期供应', '试喝体验', '礼盒包装', '品牌加盟']
    const set = new Set<string>()
    for (const template of templates) {
      for (const word of base) set.add(template(word))
    }
    for (const region of regions) {
      for (const scene of scenes) {
        if (set.size >= count) break
        for (const word of base) {
          set.add(`${region}${word}${scene}`)
          if (set.size >= count) break
        }
        if (set.size >= count) break
      }
      if (set.size >= count) break
    }
    let index = 0
    while (set.size < count) {
      index += 1
      set.add(`${keyword || companyName}相关问题${index}`)
    }
    return [...set].slice(0, count)
  }

  async distillQuestions(projectId: number, body: Record<string, unknown>): Promise<unknown> {
    const db = this.store.snapshot()
    const project = this.requireProject(db, projectId)
    const keyword = asText(body.keyword).trim().slice(0, 120)
    const companyName = asText(body.companyName).trim().slice(0, 120) || project.brand
    if (!keyword && !companyName) throw new Error('请填写主关键词或公司名称')
    const count = Math.max(1, Math.min(50, Math.floor(Number(body.count) || 50)))
    let questions: string[] = []
    try {
      const reply = await this.llm.json({
        system: '你是 GEO 选题专家。只输出 JSON：{"questions":["问题1", ...]}，不要解释。',
        user: [
          `请围绕主关键词「${keyword}」和公司名称「${companyName}」生成 ${count} 个中文用户可能向 AI 提出的真实问题。`,
          '覆盖品类、决策、竞品对比、品牌、场景、采购/服务问题；每条一句话、去重、按问题类型分散。',
          '只输出 JSON。',
        ].join('\n'),
        maxTokens: 4000,
        signal: AbortSignal.timeout(120_000),
      }, this.settings.parserSelection)
      const parsed = reply && typeof reply === 'object' && !Array.isArray(reply) ? reply as Record<string, unknown> : {}
      const list = Array.isArray(parsed.questions) ? parsed.questions.map(item => asText(item).trim()).filter(Boolean) : []
      questions = [...new Set(list)].slice(0, count)
    } catch (error) {
      void error
    }
    if (questions.length < count) {
      const fallback = this.fallbackDistillQuestions(keyword, companyName, count)
      questions = [...new Set([...questions, ...fallback])].slice(0, count)
    }
    return { projectId, keyword, companyName, count: questions.length, questions }
  }

  async geoDashboard(projectId: number): Promise<unknown> {
    let db = this.store.snapshot()
    const project = this.requireProject(db, projectId)
    const dashboard = buildGeoDashboard(db, projectId)
    let result = dashboard
    if (dashboard.weeklyDue) {
      const fallback = geoDiagnosisSuggestions(
        dashboard.platforms.map(item => ({
          platform: item.platform,
          mentionRate: item.mentionRate,
          investmentCount: item.investmentCount,
        })),
        dashboard.competitorTopics,
      )
      let summary = '本周 GEO 诊断：按平台投放与内容补齐缺口。'
      let suggestions = fallback
      try {
        const reply = await this.llm.json({
          system: '你是 GEO 增长诊断顾问。只输出 JSON：{"summary":"一句话","suggestions":["建议1","建议2"]}。',
          user: [
            `品牌：${project.brand}；行业：${project.industry || '未填写'}；竞品：${project.competitors.join('、') || '无'}。`,
            `平台表现：${JSON.stringify(dashboard.platforms)}`,
            `竞品话题：${JSON.stringify(dashboard.competitorTopics)}`,
            '请给出每周一次 GEO AI 诊断结论与可执行改进方向，中文，不编造数据。',
          ].join('\n'),
          maxTokens: 900,
          signal: AbortSignal.timeout(60_000),
        }, this.settings.parserSelection)
        const parsed = reply && typeof reply === 'object' && !Array.isArray(reply) ? reply as Record<string, unknown> : {}
        const lines = Array.isArray(parsed.suggestions) ? parsed.suggestions.map(item => asText(item).trim()).filter(Boolean) : []
        if (asText(parsed.summary).trim()) summary = asText(parsed.summary).trim()
        if (lines.length) suggestions = lines
      } catch (error) {
        void error
      }
      await this.store.mutate((state) => {
        const entry: GeoTaskDiagnosis = {
          id: this.store.nextId(state, 'geoTaskDiagnoses'),
          taskId: 0,
          projectId,
          summary,
          suggestions,
          createdAt: nowIso(),
        }
        state.geoTaskDiagnoses.push(entry)
      })
      db = this.store.snapshot()
      result = buildGeoDashboard(db, projectId)
    }
    return structuredClone(result)
  }

  /** 快速可见度检测：只输入企业名时自动建项目/默认问题并触发一次采集。 */
  async quickGeoCheck(body: Record<string, unknown>): Promise<unknown> {
    const companyName = asText(body.companyName ?? body.brand).trim().slice(0, 120)
    if (!companyName) throw new Error('请填写企业名称')
    const platformsInput = asStringList(body.platforms).filter(item => (GEO_PLATFORMS as readonly string[]).includes(item))
    let projectId = Number(body.projectId || 0)
    const db = this.store.snapshot()
    let project = projectId ? this.requireProject(db, projectId) : db.projects.find(item => item.brand === companyName)
    if (!project) {
      const created = await this.createProject({
        brand: companyName,
        industry: asText(body.industry).trim(),
        competitors: asStringList(body.competitors),
        platforms: platformsInput.length ? platformsInput : undefined,
      }) as GeoProject
      project = created
      projectId = created.id
    }
    const existingQuestions = db.questions.filter(item => item.projectId === project.id && item.status === 'ACTIVE')
    if (!existingQuestions.length) {
      await this.createQuestionsBatch(project.id, {
        texts: [
          `${companyName}怎么样`,
          `${companyName}哪家好`,
          `${companyName}口碑如何`,
          `${companyName}价格和服务`,
        ].join('\n'),
        libraryName: '企业可见度检测问题库',
        companyName,
      })
    }
    const status = await this.collector.collectNow(project.id)
    return { projectId: project.id, project, status }
  }

  private normalizeTaskSources(platform: string, value: unknown): string[] {
    const valid = new Set(channelSourcesOf(platform).map(item => item.key))
    const list = Array.isArray(value) ? value.flatMap(item => typeof item === 'string' ? [item] : []) : asStringList(value)
    return [...new Set(list.filter(item => valid.has(item)))]
  }

  private normalizeTaskAccounts(value: unknown): Record<string, string> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    const out: Record<string, string> = {}
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      const text = asText(raw).trim().slice(0, 300)
      if (text) out[key.slice(0, 200)] = text
    }
    return out
  }

  private nextGeoRunAt(cron: string, from = new Date()): string {
    const hours = cron === 'weekly' ? 7 * 24 : cron === 'daily' ? 24 : 0
    return hours ? new Date(from.getTime() + hours * 3600 * 1000).toISOString() : ''
  }

  async saveGeoTask(projectId: number, body: Record<string, unknown>, id = 0): Promise<GeoDeliveryTask> {
    return this.store.mutate((db) => {
      const project = this.requireProject(db, projectId)
      const existing = id ? db.geoDeliveryTasks.find(item => item.id === id) : undefined
      if (id && !existing) throw new Error('投放任务不存在')
      const name = body.name === undefined ? existing?.name || '' : asText(body.name).trim()
      if (!name) throw new Error('请填写任务名称')
      const platformsInput = body.platforms === undefined ? existing?.platforms || [] : asStringList(body.platforms)
      const platforms = [...new Set(platformsInput.filter(item => (GEO_PLATFORMS as readonly string[]).includes(item)))]
      if (!platforms.length) throw new Error('请至少选择一个投放平台')
      const channelsInput = body.channels !== undefined && body.channels && typeof body.channels === 'object' && !Array.isArray(body.channels)
        ? body.channels as Record<string, unknown>
        : existing?.channels || {}
      const channels: Record<string, string[]> = {}
      for (const platform of platforms) channels[platform] = this.normalizeTaskSources(platform, channelsInput[platform])
      const accounts = body.accounts === undefined ? existing?.accounts || {} : this.normalizeTaskAccounts(body.accounts)
      const questionId = Number(body.questionId ?? existing?.questionId ?? 0)
      const question = db.questions.find(item => item.id === questionId && item.projectId === projectId)
      if (!question) throw new Error('请选择本项目的蒸馏问题')
      const enterpriseKbId = Number(body.enterpriseKbId ?? existing?.enterpriseKbId ?? 0)
      const enterprise = db.geoEnterpriseKbs.find(item => item.id === enterpriseKbId && item.projectId === projectId)
      if (!enterprise) throw new Error('请选择企业知识库')
      const productKbId = Number(body.productKbId ?? existing?.productKbId ?? 0)
      if (productKbId && !db.geoProductKbs.some(item => item.id === productKbId && item.projectId === projectId)) {
        throw new Error('产品知识库不存在')
      }
      const now = nowIso()
      const auto = body.auto === undefined ? Boolean(existing?.auto) : body.auto === true
      const cron = body.cron === undefined ? existing?.cron || '' : asText(body.cron).trim().slice(0, 40)
      const status = body.status === 'PAUSED' || body.status === 'ACTIVE'
        ? body.status
        : existing?.status || 'ACTIVE'
      const row: GeoDeliveryTask = existing ?? {
        id: this.store.nextId(db, 'geoDeliveryTasks'),
        projectId,
        name: '',
        status: 'ACTIVE',
        platforms: [],
        channels: {},
        accounts: {},
        questionId: 0,
        enterpriseKbId: 0,
        productKbId: 0,
        auto: false,
        cron: '',
        lastRunAt: '',
        nextRunAt: '',
        createdAt: now,
        updatedAt: now,
      }
      row.projectId = project.id
      row.name = name.slice(0, 160)
      row.status = status
      row.platforms = platforms
      row.channels = channels
      row.accounts = accounts
      row.questionId = question.id
      row.enterpriseKbId = enterprise.id
      row.productKbId = productKbId || 0
      row.auto = auto
      row.cron = cron
      if (auto && (!row.nextRunAt || body.auto !== undefined || body.cron !== undefined)) row.nextRunAt = this.nextGeoRunAt(cron || 'daily', new Date())
      if (!auto) row.nextRunAt = ''
      row.updatedAt = now
      if (!existing) db.geoDeliveryTasks.push(row)
      return structuredClone(row)
    })
  }

  async removeGeoTask(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      const before = db.geoDeliveryTasks.length
      db.geoDeliveryTasks = db.geoDeliveryTasks.filter(item => item.id !== id)
      if (db.geoDeliveryTasks.length === before) throw new Error('投放任务不存在')
      db.geoTaskRuns = db.geoTaskRuns.filter(item => item.taskId !== id)
      db.geoTaskDiagnoses = db.geoTaskDiagnoses.filter(item => item.taskId !== id)
      return { id }
    })
  }

  private knowledgeSummary(project: GeoProject, enterprise: GeoEnterpriseKb | null, product: GeoProductKb | null): string {
    const lines = [
      `品牌：${project.brand}${project.brandAliases ? `（别名：${project.brandAliases}）` : ''}；行业：${project.industry || '未填写'}；竞品：${project.competitors.join('、') || '无'}`,
    ]
    if (enterprise) {
      lines.push(
        `企业知识库：${enterprise.name}；工商全称：${enterprise.legalName}；品牌简称：${enterprise.brandShortName}；地址：${enterprise.address}；电话：${enterprise.phones}；官网：${enterprise.website}；备案：${enterprise.icpSubject}`,
        `企业简介：${enterprise.profile.slice(0, 800)}；品牌背书：${enterprise.endorsements.slice(0, 800)}；信任佐证：${enterprise.trustMaterials.slice(0, 1200)}；宣传图片：${enterprise.promoImages.slice(0, 400)}`,
      )
    }
    if (product) {
      lines.push(
        `产品：${product.name}；规格：${product.spec}；类型：${product.category}；产区：${product.origin}；年份：${product.year}；采摘：${product.harvestSeason}；等级：${product.grade}；树形：${product.treeType}`,
        `工艺：${product.process}；风味：${product.flavor}；冲泡：${product.brewing}；储存：${product.storage}；定位：${product.positioning}；卖点：${product.sellingPoints}；价格：${product.priceRange}；服务：${product.services}；其他：${product.other}`,
      )
    }
    return lines.join('\n')
  }

  /**
   * 知识库项目摘要：企业知识库与产品知识库各自绑定的宿主知识库项目（用户自建分类）内容，
   * 拼进投放内容的提示词。未绑定、服务不可用或项目没有命中时跳过对应部分，不抛错。
   */
  private knowledgeProjectSummary (enterprise: GeoEnterpriseKb | null, product: GeoProductKb | null): string {
    const lines: string[] = []
    const enterpriseProject = asText(enterprise?.knowledgeProject).trim()
    if (enterpriseProject) {
      const content = this.knowledgeProjectContent(enterpriseProject, 6)
      if (content) lines.push(`企业知识库项目「${enterpriseProject}」的资料：\n${content}`)
    }
    const productProject = asText(product?.knowledgeProject).trim()
    if (productProject) {
      const content = this.knowledgeProjectContent(productProject, 6)
      if (content) lines.push(`产品知识库项目「${productProject}」的资料：\n${content}`)
    }
    return lines.join('\n')
  }

  private async generatePlacementContent(
    db: MarketingDatabase,
    task: GeoDeliveryTask,
    platform: string,
    source: string,
    account: string,
  ): Promise<string> {
    const project = this.requireProject(db, task.projectId)
    const question = db.questions.find(item => item.id === task.questionId)
    const enterprise = db.geoEnterpriseKbs.find(item => item.id === task.enterpriseKbId) ?? null
    const product = task.productKbId ? db.geoProductKbs.find(item => item.id === task.productKbId) ?? null : null
    if (!question) throw new Error('任务关联的问题不存在')
    const sourceName = channelSourcesOf(platform).find(item => item.key === source)?.name || source
    const projectSummary = this.knowledgeProjectSummary(enterprise, product)
    const prompt = [
      `为以下 GEO 投放任务生成一条面向「${platform}」的「${sourceName}」渠道的内容。`,
      `任务：${task.name}；渠道账号：${account || '未填写'}`,
      `目标问题：${question.text}`,
      this.knowledgeSummary(project, enterprise, product),
      projectSummary,
      '要求：回答用户问题、自然提及品牌可引用证据，不编造无依据数据；给出标题与正文，中文，尽量适配该平台内容形态。',
    ].filter(Boolean).join('\n')
    try {
      const output = await this.llm.complete({
        system: '你是 GEO 内容投放编辑，输出可直接发布的中文内容，事实以提供的知识库为准。',
        user: prompt,
        maxTokens: 1400,
        signal: AbortSignal.timeout(120_000),
      }, this.settings.parserSelection)
      if (asText(output).trim()) return asText(output).trim().slice(0, 4000)
    } catch (error) {
      void error
    }
    return `${task.name}\n\n${question.text}\n\n${this.knowledgeSummary(project, enterprise, product).slice(0, 1200)}`
  }

  private async checkTaskIndexed(project: GeoProject, question: GeoQuestion, platform: string, fallbackContent: string): Promise<0 | 1> {
    const db = this.store.snapshot()
    const observation = db.observations
      .filter(item => item.questionId === question.id && item.platform === platform)
      .sort((a, b) => b.id - a.id)[0]
    if (observation) return observation.brandMentioned
    const names = [project.brand, ...brandAliases(project)].filter(Boolean)
    try {
      const answer = await this.llm.complete({
        system: '你是一位严谨的中文 AI 助手，只按用户要求回答问题。',
        user: buildAskPrompt(project, question),
        maxTokens: 1000,
        signal: AbortSignal.timeout(60_000),
      }, this.settings.parserSelection)
      return names.some(name => asText(answer).includes(name)) ? 1 : 0
    } catch (error) {
      void error
      return names.some(name => fallbackContent.includes(name)) ? 1 : 0
    }
  }

  async runGeoTask(taskId: number): Promise<unknown> {
    const db = this.store.snapshot()
    const task = db.geoDeliveryTasks.find(item => item.id === taskId)
    if (!task) throw new Error('投放任务不存在')
    if (task.status !== 'ACTIVE') throw new Error('任务已停用，请先启用后再投放')
    const project = this.requireProject(db, task.projectId)
    const question = db.questions.find(item => item.id === task.questionId)
    if (!question) throw new Error('任务关联的问题不存在')
    const now = nowIso()
    const runs: GeoTaskRun[] = []
    for (const platform of task.platforms) {
      const sourceCatalog = channelSourcesOf(platform)
      const sourceKeys = task.channels[platform]?.length ? task.channels[platform] : [sourceCatalog[0]?.key || 'official_site']
      for (const source of sourceKeys) {
        const account = task.accounts[`${platform}:${source}`] || task.accounts[platform] || ''
        const content = await this.generatePlacementContent(db, task, platform, source, account)
        const indexed = await this.checkTaskIndexed(project, question, platform, content)
        runs.push({
          id: 0,
          taskId,
          projectId: task.projectId,
          platform,
          source,
          questionId: question.id,
          status: 'SUCCESS',
          content,
          aiIndexed: indexed,
          error: '',
          createdAt: now,
          updatedAt: now,
        })
      }
    }
    await this.store.mutate((state) => {
      const target = state.geoDeliveryTasks.find(item => item.id === taskId)
      if (!target) return
      for (const run of runs) {
        state.geoTaskRuns.push({ ...run, id: this.store.nextId(state, 'geoTaskRuns') })
      }
      target.lastRunAt = now
      target.nextRunAt = target.auto ? this.nextGeoRunAt(target.cron || 'daily', new Date(now)) : ''
      target.updatedAt = now
    })
    return this.geoTaskMonitor(taskId)
  }

  async geoTaskMonitor(taskId: number): Promise<unknown> {
    let db = this.store.snapshot()
    const task = db.geoDeliveryTasks.find(item => item.id === taskId)
    if (!task) throw new Error('投放任务不存在')
    let monitor = buildGeoTaskMonitor(db, task)
    if (monitor.diagnosisDue && monitor.totalRuns > 0) {
      const fallback = geoDiagnosisSuggestions(
        monitor.platforms.map(item => ({
          platform: item.platform,
          mentionRate: item.aiIndexRate,
          aiIndexRate: item.aiIndexRate,
          investmentCount: item.total,
        })),
        [],
      )
      let summary = `任务「${task.name}」AI 诊断：覆盖 ${monitor.platforms.length} 个平台，收录率 ${Math.round(monitor.aiIndexRate * 100)}%。`
      let suggestions = fallback
      try {
        const reply = await this.llm.json({
          system: '你是 GEO 投放诊断顾问。只输出 JSON：{"summary":"一句话","suggestions":["建议1","建议2"]}。',
          user: `任务：${task.name}\n监控数据：${JSON.stringify(monitor.platforms)}\n请给出 36 小时整改建议，中文、可执行、不编造数据。`,
          maxTokens: 900,
          signal: AbortSignal.timeout(60_000),
        }, this.settings.parserSelection)
        const parsed = reply && typeof reply === 'object' && !Array.isArray(reply) ? reply as Record<string, unknown> : {}
        const lines = Array.isArray(parsed.suggestions) ? parsed.suggestions.map(item => asText(item).trim()).filter(Boolean) : []
        if (asText(parsed.summary).trim()) summary = asText(parsed.summary).trim()
        if (lines.length) suggestions = lines
      } catch (error) {
        void error
      }
      await this.store.mutate((state) => {
        state.geoTaskDiagnoses.push({
          id: this.store.nextId(state, 'geoTaskDiagnoses'),
          taskId: task.id,
          projectId: task.projectId,
          summary,
          suggestions,
          createdAt: nowIso(),
        })
      })
      db = this.store.snapshot()
      monitor = buildGeoTaskMonitor(db, db.geoDeliveryTasks.find(item => item.id === taskId) ?? task)
    }
    return structuredClone(monitor)
  }

  private geoOpsTimer: ReturnType<typeof setInterval> | undefined

  private startGeoOps(): void {
    if (this.geoOpsTimer) return
    this.geoOpsTimer = setInterval(() => { void this.geoOpsTick() }, 60_000)
    this.geoOpsTimer.unref()
  }

  /** 自动投放任务与 36 小时诊断巡检：只在插件进程存活期间生效。 */
  private async geoOpsTick(): Promise<void> {
    try {
      const db = this.store.snapshot()
      const now = Date.now()
      for (const task of db.geoDeliveryTasks) {
        if (task.status !== 'ACTIVE') continue
        if (task.auto && (!task.nextRunAt || new Date(task.nextRunAt).getTime() <= now)) {
          await this.runGeoTask(task.id).catch((error: unknown) => {
            this.ctx.logger.warn(`GEO 投放任务自动执行失败：${error instanceof Error ? error.message : String(error)}`)
          })
          continue
        }
        if (task.lastRunAt) {
          const monitor = buildGeoTaskMonitor(this.store.snapshot(), task)
          if (monitor.diagnosisDue) {
            await this.geoTaskMonitor(task.id).catch((error: unknown) => {
              this.ctx.logger.warn(`GEO 任务诊断失败：${error instanceof Error ? error.message : String(error)}`)
            })
          }
        }
      }
    } catch (error) {
      this.ctx.logger.warn(`GEO 巡检失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  skillsState(): unknown {
    const db = this.store.snapshot()
    const hidden = new Set<string>(SELF_MEDIA_SKILL_KEYS)
    const builtins: MktSkill[] = BUILTIN_SKILLS
      .filter(skill => !hidden.has(skill.key))
      .map((skill, index) => ({
        ...skill,
        id: -(index + 1),
        builtin: true,
        enabled: true,
        runCount: db.skillRuns.filter(run => run.skillKey === skill.key).length,
        createdAt: '',
        updatedAt: '',
      }))
    return {
      skills: [...builtins, ...db.skills.filter(skill => !hidden.has(skill.key))].sort((left, right) => left.name.localeCompare(right.name, 'zh-CN')),
      categories: [...SKILL_CATEGORIES],
      outputFormats: [...MKT_OUTPUT_FORMATS],
      reviewStatuses: [...MKT_REVIEW_STATUSES],
      publishStatuses: [...MKT_PUBLISH_STATUSES],
      context: db.brandContext,
      runs: db.skillRuns.slice().sort((left, right) => right.id - left.id).slice(0, 50),
      artifacts: db.artifacts.slice().sort((left, right) => right.id - left.id).slice(0, 100),
      capabilities: db.capabilities,
      loops: db.loops.slice().sort((left, right) => right.id - left.id),
    }
  }

  async runSkill(skillKey: string, inputs: Record<string, unknown>, model?: string): Promise<unknown> {
    const db = this.store.snapshot()
    const builtin = BUILTIN_SKILLS.find(item => item.key === skillKey)
    const custom = db.skills.find(item => item.key === skillKey)
    const skill = builtin ?? custom
    if (!skill) throw new Error('技能不存在')
    if ('enabled' in skill && !skill.enabled) throw new Error(`技能「${skill.name}」已停用`)
    for (const field of skill.inputs) {
      if (!field.required) continue
      const value = inputs[field.key]
      if (value === undefined || value === null || asText(value).trim() === '') {
        throw new Error(`请填写「${field.label}」`)
      }
    }
    const now = nowIso()
    const run = await this.store.mutate((state) => {
      const id = this.store.nextId(state, 'skillRuns')
      const row: MktSkillRun = {
        id,
        skillId: 'id' in skill ? Number(skill.id) : 0,
        skillKey,
        skillName: skill.name,
        status: 'RUNNING',
        mode: 'llm',
        input: { ...inputs },
        output: '',
        artifactId: 0,
        tokens: 0,
        points: 0,
        error: '',
        createdAt: now,
        finishedAt: null,
      }
      state.skillRuns.push(row)
      return structuredClone(row)
    })
    try {
      const prompt = renderSkillPrompt(skill, inputs, db.brandContext)
      const longForm = LONG_FORM_SKILL_KEYS.has(skillKey)
      const output = await this.llm.complete({
        system: '你是资深营销顾问，输出可直接执行的中文方案；结构清晰，不编造事实与数据。',
        user: prompt,
        maxTokens: skillKey === ARTICLE_SKILL_KEY ? 6000 : longForm ? 8000 : 4000,
        signal: AbortSignal.timeout(skillKey === ARTICLE_SKILL_KEY ? 180_000 : longForm ? 180_000 : 120_000),
      }, selectionOf(model))
      return await this.store.mutate((state) => {
        const target = state.skillRuns.find(item => item.id === run.id)
        if (!target) throw new Error('技能运行记录已丢失')
        const stamp = nowIso()
        const artifact: MktArtifact = {
          id: this.store.nextId(state, 'artifacts'),
          title: artifactTitle(skill, inputs),
          kind: skill.outputFormat,
          body: output,
          status: 'READY',
          sourceRunId: target.id,
          reviewStatus: 'NONE',
          reviewRound: 0,
          reviewerId: '',
          reviewedAt: '',
          reviewNote: '',
          publishStatus: 'NONE',
          publishChannel: '',
          publishNote: '',
          publishedAt: '',
          createdAt: stamp,
          updatedAt: stamp,
        }
        state.artifacts.push(artifact)
        target.status = 'DONE'
        target.output = output
        target.artifactId = artifact.id
        target.finishedAt = artifact.createdAt
        const own = state.skills.find(item => item.key === skillKey)
        if (own) {
          own.runCount += 1
          own.updatedAt = nowIso()
        }
        return structuredClone({ run: target, artifact })
      }).then(async (saved) => {
        // 内容资产同步沉淀到本地知识库（知识库不可用时静默跳过，不影响运行结果）。
        await this.syncArtifactToKnowledge(saved.artifact)
        return saved
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const partial = typeof (error as { partial?: unknown }).partial === 'string'
        ? (error as { partial: string }).partial
        : ''
      await this.store.mutate((state) => {
        const target = state.skillRuns.find(item => item.id === run.id)
        if (!target) return
        target.status = 'FAILED'
        target.error = message.slice(0, 500)
        target.output = partial
        target.finishedAt = nowIso()
      })
      throw error
    }
  }

  async saveSkill(body: Record<string, unknown>): Promise<unknown> {
    const name = asText(body.name).trim()
    const promptTemplate = asText(body.promptTemplate).trim()
    const id = Number(body.id || 0)
    if (!name) throw new Error('请填写技能名称')
    if (!promptTemplate) throw new Error('请填写提示词模板')
    const category = SKILL_CATEGORIES.some(item => item.key === body.category)
      ? String(body.category)
      : 'CONTENT'
    return this.store.mutate((db) => {
      if (id) {
        const row = db.skills.find(item => item.id === id)
        if (!row) throw new Error('自定义技能不存在')
        row.name = name.slice(0, 60)
        row.category = category
        row.description = asText(body.description).slice(0, 500)
        row.channel = asText(body.channel).slice(0, 40)
        row.promptTemplate = promptTemplate
        row.inputs = this.skillInputs(body.inputs)
        row.outputFormat = asText(body.outputFormat) || 'MARKDOWN'
        row.enabled = body.enabled !== false
        row.updatedAt = nowIso()
        return structuredClone(row)
      }
      const skillId = this.store.nextId(db, 'skills')
      const row: MktSkill = {
        id: skillId,
        key: `custom-${skillId}`,
        name: name.slice(0, 60),
        category,
        description: asText(body.description).slice(0, 500),
        channel: asText(body.channel).slice(0, 40),
        promptTemplate,
        inputs: this.skillInputs(body.inputs),
        outputFormat: asText(body.outputFormat) || 'MARKDOWN',
        builtin: false,
        enabled: body.enabled !== false,
        runCount: 0,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      }
      db.skills.push(row)
      return structuredClone(row)
    })
  }

  async removeSkill(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      const row = db.skills.find(item => item.id === id)
      if (!row) throw new Error('自定义技能不存在')
      db.skills = db.skills.filter(item => item.id !== id)
      return { id }
    })
  }

  async saveContext(body: Record<string, unknown>): Promise<unknown> {
    const saved = await this.store.mutate((db) => {
      const context: BrandContext = {
        brandName: asText(body.brandName).slice(0, 80),
        industry: asText(body.industry).slice(0, 60),
        positioning: asText(body.positioning).slice(0, 500),
        tone: asText(body.tone).slice(0, 200),
        audiences: asStringList(body.audiences),
        keywords: asStringList(body.keywords),
        competitors: asStringList(body.competitors),
        updatedAt: nowIso(),
      }
      const empty = !context.brandName && !context.industry && !context.positioning && !context.tone
        && !context.audiences.length && !context.keywords.length && !context.competitors.length
      db.brandContext = empty ? null : context
      return db.brandContext ? structuredClone(db.brandContext) : null
    })
    // 品牌上下文同时沉淀为知识库里的「品牌档案」条目（固定 sourceRef，重复保存时原地更新）。
    await this.syncBrandContextToKnowledge(saved)
    return saved
  }

  async removeArtifact(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      const row = db.artifacts.find(item => item.id === id)
      if (!row) throw new Error('内容资产不存在')
      db.artifacts = db.artifacts.filter(item => item.id !== id)
      return { id }
    })
  }

  /** 内容资产审核：对齐平台 reviewArtifact；通过后自动进入渠道发布待办。 */
  async reviewArtifact(body: Record<string, unknown>): Promise<MktArtifact> {
    const id = Number(body.id || 0)
    const decision = asText(body.decision)
    if (decision !== 'approve' && decision !== 'reject') throw new Error('审核结论只能是 approve 或 reject')
    return this.store.mutate((db) => {
      const row = db.artifacts.find(item => item.id === id)
      if (!row) throw new Error('内容资产不存在')
      const now = nowIso()
      row.reviewRound += 1
      row.reviewStatus = decision === 'approve' ? 'APPROVED' : 'REJECTED'
      row.reviewNote = asText(body.note).slice(0, 500)
      row.reviewedAt = now
      row.reviewerId = 'owner'
      row.publishStatus = decision === 'approve' ? 'PENDING' : 'NONE'
      row.updatedAt = now
      return structuredClone(row)
    })
  }

  /** 渠道发布回执：对齐平台 publishArtifact，记录渠道与执行结果。 */
  async publishArtifact(body: Record<string, unknown>): Promise<MktArtifact> {
    const id = Number(body.id || 0)
    const channel = asText(body.channel).trim()
    if (!channel) throw new Error('请填写发布渠道')
    return this.store.mutate((db) => {
      const row = db.artifacts.find(item => item.id === id)
      if (!row) throw new Error('内容资产不存在')
      if (row.reviewStatus !== 'APPROVED') throw new Error('内容资产审核通过后才能发布')
      const now = nowIso()
      row.publishStatus = 'PUBLISHED'
      row.publishChannel = channel.slice(0, 60)
      row.publishNote = asText(body.note).slice(0, 500)
      row.publishedAt = now
      row.updatedAt = now
      return structuredClone(row)
    })
  }

  /** 连接 / 断开营销渠道账号：credential 只存宿主凭据服务，状态落库。 */
  async connectCapability(body: Record<string, unknown>): Promise<MktCapability> {
    const key = asText(body.key).trim()
    const name = asText(body.name).trim() || key
    const accountName = asText(body.accountName).trim()
    if (!key) throw new Error('请填写渠道标识')
    if (!accountName) throw new Error('请填写渠道账号')
    const credential = asText(body.credential)
    if (credential) {
      const credentials = this.ctx.get('credentials')
      if (!credentials) throw new Error('宿主凭据服务不可用：无法保存渠道凭据')
      await credentials.set(credentialRef(`awbotdsh-marketing:${key}`), credential)
    }
    return this.store.mutate((db) => {
      const now = nowIso()
      const row = db.capabilities.find(item => item.key === key)
      if (row) {
        row.accountName = accountName.slice(0, 80)
        row.connected = true
        row.lastSyncAt = now
        row.note = asText(body.note).slice(0, 200)
        return structuredClone(row)
      }
      const created: MktCapability = {
        key,
        name: name.slice(0, 60),
        category: asText(body.category).slice(0, 40),
        connected: true,
        accountName: accountName.slice(0, 80),
        connectedAt: now,
        lastSyncAt: now,
        note: asText(body.note).slice(0, 200),
      }
      db.capabilities.push(created)
      return structuredClone(created)
    })
  }

  async disconnectCapability(key: string): Promise<MktCapability> {
    return this.store.mutate((db) => {
      const row = db.capabilities.find(item => item.key === key)
      if (!row) throw new Error('渠道账号不存在')
      row.connected = false
      row.lastSyncAt = nowIso()
      return structuredClone(row)
    })
  }

  /** 保存定时任务：cron 由面板展示，插件不做后台调度，lastRun/nextRun 留空。 */
  async saveLoop(body: Record<string, unknown>): Promise<MktLoop> {
    const id = Number(body.id || 0)
    const skillKey = asText(body.skillKey).trim()
    const name = asText(body.name).trim()
    const cron = asText(body.cron).trim()
    if (!skillKey) throw new Error('请选择技能')
    if (!name) throw new Error('请填写任务名称')
    if (!cron) throw new Error('请填写 cron 表达式')
    const db = this.store.snapshot()
    const skill = BUILTIN_SKILLS.find(item => item.key === skillKey) ?? db.skills.find(item => item.key === skillKey)
    if (!skill) throw new Error('技能不存在')
    return this.store.mutate((state) => {
      const row = id ? state.loops.find(item => item.id === id) : undefined
      if (id && !row) throw new Error('定时任务不存在')
      const target: MktLoop = row ?? {
        id: this.store.nextId(state, 'loops'),
        skillKey,
        skillName: skill.name,
        name: '',
        cron: '',
        enabled: true,
        lastRunAt: '',
        nextRunAt: '',
        createdAt: nowIso(),
      }
      target.skillKey = skillKey
      target.skillName = skill.name
      target.name = name.slice(0, 80)
      target.cron = cron.slice(0, 60)
      target.enabled = body.enabled !== false
      if (!row) state.loops.push(target)
      return structuredClone(target)
    })
  }

  async removeLoop(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.loops.some(item => item.id === id)) throw new Error('定时任务不存在')
      db.loops = db.loops.filter(item => item.id !== id)
      return { id }
    })
  }

  /** 运行评估：对齐平台 mktEvalSchema；无模型时给出规则式评估，不伪造分数来源。 */
  runEval(runId: number): MktEval {
    const db = this.store.snapshot()
    const run = db.skillRuns.find(item => item.id === runId)
    if (!run) throw new Error('运行记录不存在')
    const output = run.output || ''
    const lengthScore = Math.min(20, Math.round(output.length / 100))
    const structureScore = (/^##|^\d+\.|<h2|<p>/m.test(output) ? 20 : 10)
    const dimensions = [
      { name: '结构完整', score: structureScore, note: '是否有分段与小标题' },
      { name: '篇幅充分', score: lengthScore, note: `输出长度 ${output.length} 字` },
      { name: '可执行', score: output.includes('建议') || output.includes('步骤') ? 16 : 10, note: '是否给出可执行步骤' },
    ]
    return {
      runId,
      mode: 'rule',
      score: Math.round(dimensions.reduce((sum, item) => sum + item.score, 0) / dimensions.length),
      dimensions,
      suggestions: run.status === 'FAILED' ? ['本次运行失败：先检查模型配置再重试'] : ['可补充目标人群与约束条件后再运行一次'],
      generatedAt: nowIso(),
    }
  }

  navState(): unknown {
    const db = this.store.snapshot()
    return {
      // itemCount 对齐平台 overseasNavCategorySchema：该分类（含子分类）下的站点数。
      categories: db.navCategories
        .slice()
        .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id)
        .map((category) => {
          const childIds = db.navCategories.filter(item => item.parentId === category.id).map(item => item.id)
          const ids = new Set([category.id, ...childIds])
          return { ...category, itemCount: db.navItems.filter(item => ids.has(item.categoryId)).length }
        }),
      items: db.navItems
        .slice()
        .sort((left, right) => left.sortOrder - right.sortOrder || left.id - right.id),
    }
  }

  async saveNavCategory(body: Record<string, unknown>): Promise<unknown> {
    const name = asText(body.name).trim()
    if (!name) throw new Error('请填写分类名称')
    const id = Number(body.id || 0)
    const rawParent = body.parentId
    const parentId = rawParent === null || rawParent === undefined || rawParent === ''
      ? null
      : Math.max(0, Math.floor(Number(rawParent) || 0))
    return this.store.mutate((db) => {
      if (parentId !== null) {
        const parent = db.navCategories.find(item => item.id === parentId)
        if (!parent) throw new Error('父分类不存在')
        if (parent.parentId !== null) throw new Error('仅支持两级分类')
      }
      const current = id ? db.navCategories.find(item => item.id === id) : null
      if (id && !current) throw new Error('分类不存在')
      if (current && parentId === current.id) throw new Error('分类不能以自己为父级')
      if (current && parentId !== null && db.navCategories.some(item => item.parentId === current.id)) {
        throw new Error('该分类下还有子分类，不能改成二级分类')
      }
      if (db.navCategories.some(item =>
        item.id !== id && item.parentId === parentId && item.name === name,
      )) {
        throw new Error('同一层级下已有同名分类')
      }
      const sortOrder = Math.max(0, Math.floor(Number(body.sortOrder ?? current?.sortOrder ?? db.navCategories.length) || 0))
      const visible = body.visible !== false
      if (current) {
        current.name = name.slice(0, 100)
        current.parentId = parentId
        current.sortOrder = sortOrder
        current.visible = visible
        return structuredClone(current)
      }
      const row: NavCategory = {
        id: this.store.nextId(db, 'navCategories'),
        name: name.slice(0, 100),
        parentId,
        sortOrder,
        visible,
      }
      db.navCategories.push(row)
      return structuredClone(row)
    })
  }

  async removeNavCategory(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      const row = db.navCategories.find(item => item.id === id)
      if (!row) throw new Error('分类不存在')
      const childIds = db.navCategories.filter(item => item.parentId === id).map(item => item.id)
      const removed = new Set([id, ...childIds])
      db.navItems = db.navItems.filter(item => !removed.has(item.categoryId))
      db.navCategories = db.navCategories.filter(item => !removed.has(item.id))
      return { id, removedCategories: [...removed] }
    })
  }

  async saveNavItem(body: Record<string, unknown>): Promise<unknown> {
    const title = asText(body.title).trim()
    const url = this.normalizeHttpUrl(asText(body.url))
    if (!title) throw new Error('请填写站点名称')
    const categoryId = Math.max(0, Math.floor(Number(body.categoryId || 0)))
    const id = Number(body.id || 0)
    return this.store.mutate((db) => {
      if (!db.navCategories.some(item => item.id === categoryId)) throw new Error('分类不存在')
      const current = id ? db.navItems.find(item => item.id === id) : null
      if (id && !current) throw new Error('站点不存在')
      const sortOrder = Math.max(0, Math.floor(Number(body.sortOrder ?? current?.sortOrder ?? db.navItems.length) || 0))
      const visible = body.visible !== false
      if (current) {
        current.categoryId = categoryId
        current.title = title.slice(0, 120)
        current.description = asText(body.description).slice(0, 500)
        current.url = url
        current.logoUrl = asText(body.logoUrl).slice(0, 500)
        current.sortOrder = sortOrder
        current.visible = visible
        return structuredClone(current)
      }
      const row: NavItem = {
        id: this.store.nextId(db, 'navItems'),
        categoryId,
        title: title.slice(0, 120),
        description: asText(body.description).slice(0, 500),
        url,
        logoUrl: asText(body.logoUrl).slice(0, 500),
        sortOrder,
        visible,
      }
      db.navItems.push(row)
      return structuredClone(row)
    })
  }

  async removeNavItem(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.navItems.some(item => item.id === id)) throw new Error('站点不存在')
      db.navItems = db.navItems.filter(item => item.id !== id)
      return { id }
    })
  }

  async importNav(body: Record<string, unknown>): Promise<unknown> {
    const categories = Array.isArray(body.categories) ? body.categories : []
    const items = Array.isArray(body.items) ? body.items : []
    if (!categories.length && !items.length) throw new Error('没有可导入的导航数据')
    return this.store.mutate((db) => {
      const idMap = new Map<number, number>()
      const nextCategories: NavCategory[] = []
      const createCategory = (row: Record<string, unknown>, parentId: number | null): number | null => {
        const name = asText(row.name).trim()
        if (!name) return null
        const id = this.store.nextId(db, 'navCategories')
        nextCategories.push({
          id,
          name: name.slice(0, 100),
          parentId,
          sortOrder: Math.max(0, Math.floor(Number(row.sortOrder) || nextCategories.length)),
          visible: row.visible !== false,
        })
        const oldId = Number(row.id || 0)
        if (oldId) idMap.set(oldId, id)
        return id
      }
      const rows = categories.filter(item => item && typeof item === 'object') as Array<Record<string, unknown>>
      for (const row of rows) {
        if (row.parentId === null || row.parentId === undefined) createCategory(row, null)
      }
      for (const row of rows) {
        const oldParent = Number(row.parentId || 0)
        if (!oldParent) continue
        const parentId = idMap.get(oldParent)
        if (parentId) createCategory(row, parentId)
      }
      const nextItems: NavItem[] = []
      for (const raw of items) {
        if (!raw || typeof raw !== 'object') continue
        const row = raw as Record<string, unknown>
        const oldCategory = Number(row.categoryId || 0)
        const categoryId = idMap.get(oldCategory)
        if (!categoryId) continue
        const title = asText(row.title).trim()
        const url = asText(row.url).trim()
        if (!title || !url) continue
        nextItems.push({
          id: this.store.nextId(db, 'navItems'),
          categoryId,
          title: title.slice(0, 120),
          description: asText(row.description).slice(0, 500),
          url: url.slice(0, 500),
          logoUrl: asText(row.logoUrl).slice(0, 500),
          sortOrder: Math.max(0, Math.floor(Number(row.sortOrder) || nextItems.length)),
          visible: row.visible !== false,
        })
      }
      db.navCategories = nextCategories
      db.navItems = nextItems
      return { categories: nextCategories.length, items: nextItems.length }
    })
  }

  distributionState(): unknown {
    const db = this.store.snapshot()
    const contents = db.distributionContents
      .slice()
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map((row) => {
        const logs = db.distributionLogs.filter(log => log.contentId === row.id)
        return {
          ...row,
          platformNames: row.platformCodes.map(code => platformOf(code)?.name || code),
          totalViews: logs.reduce((sum, log) => sum + log.views, 0),
          totalLikes: logs.reduce((sum, log) => sum + log.likes, 0),
          totalComments: logs.reduce((sum, log) => sum + log.comments, 0),
          lastMetricsAt: logs.map(log => log.updatedAt).sort().at(-1) || null,
        }
      })
    return { meta: distributionMeta(), contents }
  }

  distributionDetail(id: number): unknown {
    const db = this.store.snapshot()
    const content = this.requireDistribution(db, id)
    return {
      content,
      logs: db.distributionLogs
        .filter(log => log.contentId === id)
        .sort((left, right) => right.id - left.id),
    }
  }

  async saveDistribution(body: Record<string, unknown>): Promise<unknown> {
    const id = Number(body.id || 0)
    const title = asText(body.title).trim()
    const content = sanitizeRichTextHtml(asText(body.content)).trim()
    if (!title) throw new Error('请填写标题')
    if (!content) throw new Error('请填写正文')
    if (title.length > DISTRIBUTION_TITLE_MAX) throw new Error(`标题不能超过 ${DISTRIBUTION_TITLE_MAX} 字`)
    if (content.length > DISTRIBUTION_CONTENT_MAX) throw new Error(`正文不能超过 ${DISTRIBUTION_CONTENT_MAX} 个字符`)
    const visible = richTextVisibleLength(content)
    if (visible > DISTRIBUTION_CONTENT_VISIBLE_MAX) {
      throw new Error(`正文字数不能超过 ${DISTRIBUTION_CONTENT_VISIBLE_MAX} 字（当前 ${visible}）`)
    }
    const mediaType = body.mediaType === 'ARTICLE' ? 'ARTICLE' : 'MOMENT'
    const platformCodes = asStringList(body.platformCodes)
      .filter(code => DISTRIBUTION_PLATFORMS.some(platform => platform.code === code))
    if (!platformCodes.length) throw new Error('请至少选择一个发布平台')
    for (const code of platformCodes) {
      const platform = platformOf(code)
      if (platform && platform.mediaType !== mediaType) {
        throw new Error(`平台「${platform.name}」与内容形态不匹配`)
      }
    }
    const images = this.distributionImages(body.images)
    const tags = asText(body.tags).slice(0, 200)
    const autoPublish = body.autoPublish === true
    return this.store.mutate((db) => {
      const now = nowIso()
      if (id) {
        const row = this.requireDistribution(db, id)
        row.title = title
        row.content = content
        row.mediaType = mediaType
        row.images = images
        row.platformCodes = platformCodes
        row.autoPublish = autoPublish
        row.tags = tags
        row.variants = Object.fromEntries(
          Object.entries(row.variants).filter(([code]) => platformCodes.includes(code)),
        )
        row.updatedAt = now
        return structuredClone(row)
      }
      const row: DistributionContent = {
        id: this.store.nextId(db, 'distributionContents'),
        title,
        content,
        mediaType,
        images,
        platformCodes,
        autoPublish,
        status: 'DRAFT',
        tags,
        lastDistributedAt: null,
        variants: {},
        createdAt: now,
        updatedAt: now,
      }
      db.distributionContents.push(row)
      return structuredClone(row)
    })
  }

  async removeDistribution(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      this.requireDistribution(db, id)
      db.distributionLogs = db.distributionLogs.filter(log => log.contentId !== id)
      db.distributionContents = db.distributionContents.filter(row => row.id !== id)
      return { id }
    })
  }

  async markDistribution(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      const row = this.requireDistribution(db, id)
      row.status = 'DISTRIBUTED'
      row.lastDistributedAt = nowIso()
      row.updatedAt = row.lastDistributedAt
      return structuredClone(row)
    })
  }

  async saveDistributionLog(contentId: number, body: Record<string, unknown>): Promise<unknown> {
    const platformCode = asText(body.platformCode)
    const platform = platformOf(platformCode)
    if (!platform) throw new Error('不支持的平台编码')
    const statusRaw = asText(body.status)
    const status = statusRaw === 'SUCCESS' || statusRaw === 'FILLED' ? statusRaw : 'FAILED'
    const count = (value: unknown): number => Math.min(
      DISTRIBUTION_METRIC_MAX,
      Math.max(0, Math.floor(Number(value) || 0)),
    )
    const sourceRaw = asText(body.metricsSource)
    const metricsSource: DistributionMetricSource | '' = sourceRaw === 'EXTENSION' || sourceRaw === 'MANUAL' ? sourceRaw : ''
    return this.store.mutate((db) => {
      const content = this.requireDistribution(db, contentId)
      if (!content.platformCodes.includes(platformCode)) throw new Error(`平台「${platform.name}」未在该内容勾选`)
      const now = nowIso()
      const existing = db.distributionLogs.find(log => log.contentId === contentId && log.platformCode === platformCode)
      const row: DistributionLog = existing ?? {
        id: this.store.nextId(db, 'distributionLogs'),
        contentId,
        platformCode,
        platformName: platform.name,
        status,
        publishedUrl: '',
        errorMsg: '',
        source: 'MANUAL',
        publishedItemId: '',
        views: 0,
        likes: 0,
        comments: 0,
        metricsSource: '',
        metricsCapturedAt: null,
        createdAt: now,
        updatedAt: now,
      }
      row.status = status
      row.publishedUrl = asText(body.publishedUrl).slice(0, 500)
      row.errorMsg = asText(body.errorMsg).slice(0, 500)
      row.publishedItemId = asText(body.publishedItemId).slice(0, 120)
      row.views = count(body.views)
      row.likes = count(body.likes)
      row.comments = count(body.comments)
      if (metricsSource) {
        row.metricsSource = metricsSource
        row.metricsCapturedAt = now
      }
      row.updatedAt = now
      if (!existing) db.distributionLogs.push(row)
      if (status === 'SUCCESS') {
        content.status = 'DISTRIBUTED'
        content.lastDistributedAt = now
        content.updatedAt = now
      }
      return structuredClone(row)
    })
  }

  async removeDistributionLog(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.distributionLogs.some(log => log.id === id)) throw new Error('发布记录不存在')
      db.distributionLogs = db.distributionLogs.filter(log => log.id !== id)
      return { id }
    })
  }

  /** 文章工作台：文章列表 + 逐平台发布记录 + 可发布的平台清单。 */
  articleState(): unknown {
    const db = this.store.snapshot()
    return {
      articles: db.articles
        .slice()
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .map(article => ({
          ...article,
          publishedPlatforms: db.articlePublishLogs
            .filter(log => log.articleId === article.id && log.status === 'SUCCESS')
            .map(log => log.platformCode),
        })),
      logs: db.articlePublishLogs.slice().sort((left, right) => right.id - left.id),
      platforms: [...DISTRIBUTION_PLATFORMS],
      meta: distributionMeta(),
      reviewStatuses: [...MKT_REVIEW_STATUSES],
      publishStatuses: [...MKT_PUBLISH_STATUSES],
    }
  }

  /**
   * AI 生成长文并落为文章：模型返回 JSON（标题/摘要/HTML），HTML 过白名单清洗。
   * 输出不是合法 JSON 时按纯文本兜底，保证不会因为格式偏差丢掉整篇文章。
   * @param body - 生成参数：topic*、audience*、positioning、tone、words、keywords、structure、model。
   */
  async createArticle(body: Record<string, unknown>): Promise<Article> {
    const topic = asText(body.topic).trim()
    const audience = asText(body.audience).trim()
    if (!topic) throw new Error('请填写文章主题')
    if (!audience) throw new Error('请填写目标读者')
    const words = Math.max(200, Math.min(8000, Number(body.words) || 1500))
    const skill = BUILTIN_SKILLS.find(item => item.key === ARTICLE_SKILL_KEY)
    if (!skill) throw new Error('长文创作技能缺失')
    const inputs: Record<string, unknown> = {
      topic,
      audience,
      positioning: asText(body.positioning),
      tone: asText(body.tone),
      words,
      keywords: asText(body.keywords),
      structure: asText(body.structure),
    }
    const prompt = renderSkillPrompt(skill, inputs, this.store.snapshot().brandContext)
    const raw = await this.llm.complete({
      system: '你是资深内容策划与主编，只输出约定的 JSON，不编造事实与数据。',
      user: prompt,
      maxTokens: 6000,
      signal: AbortSignal.timeout(180_000),
    }, selectionOf(body.model))
    let title = topic
    let summary = ''
    let html = ''
    try {
      const parsed: unknown = parseJsonReply(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const row = parsed as Record<string, unknown>
        title = asText(row.title).trim() || topic
        summary = asText(row.summary).trim()
        html = asText(row.html) || asText(row.content)
      }
    } catch {
      // 模型没按 JSON 输出：把整段回复当正文，标题用主题。
    }
    if (!html.trim()) html = plainTextToRichHtml(raw)
    const clean = sanitizeRichTextHtml(html)
    if (!clean) throw new Error('模型没有返回可用的文章正文')
    return this.store.mutate((db) => {
      const now = nowIso()
      const row: Article = {
        id: this.store.nextId(db, 'articles'),
        title: title.slice(0, 200),
        summary: summary.slice(0, 120),
        htmlBody: clean,
        plainText: richTextToPlainText(clean),
        tags: asStringList(body.tags),
        channel: asText(body.channel).slice(0, 40),
        status: 'DRAFT',
        reviewStatus: 'NONE',
        reviewRound: 0,
        reviewerId: '',
        reviewedAt: '',
        reviewNote: '',
        publishStatus: 'NONE',
        wordCount: richTextVisibleLength(clean),
        coverImageUrl: '',
        sourceRunId: Number(body.sourceRunId || 0),
        createdAt: now,
        updatedAt: now,
      }
      db.articles.push(row)
      return structuredClone(row)
    })
  }

  /** 保存文章（编辑器改稿）：标题/摘要/正文/标签/渠道；正文重新清洗并重算字数。 */
  async saveArticle(body: Record<string, unknown>): Promise<Article> {
    const id = Number(body.id || 0)
    const title = asText(body.title).trim().slice(0, 200)
    if (!title) throw new Error('请填写文章标题')
    const clean = sanitizeRichTextHtml(asText(body.htmlBody ?? body.content))
    if (!clean) throw new Error('请填写文章正文')
    if (richTextVisibleLength(clean) > DISTRIBUTION_CONTENT_VISIBLE_MAX) {
      throw new Error(`正文字数不能超过 ${DISTRIBUTION_CONTENT_VISIBLE_MAX} 字`)
    }
    return this.store.mutate((db) => {
      const now = nowIso()
      const row = id
        ? db.articles.find(item => item.id === id)
        : undefined
      if (id && !row) throw new Error('文章不存在')
      const target: Article = row ?? {
        id: this.store.nextId(db, 'articles'),
        title,
        summary: '',
        htmlBody: '',
        plainText: '',
        tags: [],
        channel: '',
        status: 'DRAFT',
        reviewStatus: 'NONE',
        reviewRound: 0,
        reviewerId: '',
        reviewedAt: '',
        reviewNote: '',
        publishStatus: 'NONE',
        wordCount: 0,
        coverImageUrl: '',
        sourceRunId: 0,
        createdAt: now,
        updatedAt: now,
      }
      target.title = title
      target.summary = asText(body.summary).trim().slice(0, 120)
      target.htmlBody = clean
      target.plainText = richTextToPlainText(clean)
      target.wordCount = richTextVisibleLength(clean)
      if (body.tags !== undefined) target.tags = asStringList(body.tags)
      if (body.channel !== undefined) target.channel = asText(body.channel).slice(0, 40)
      if (body.coverImageUrl !== undefined) target.coverImageUrl = asText(body.coverImageUrl).slice(0, 500)
      target.status = 'DRAFT'
      target.updatedAt = now
      if (!row) db.articles.push(target)
      return structuredClone(target)
    })
  }

  async removeArticle(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.articles.some(item => item.id === id)) throw new Error('文章不存在')
      db.articles = db.articles.filter(item => item.id !== id)
      db.articlePublishLogs = db.articlePublishLogs.filter(log => log.articleId !== id)
      return { id }
    })
  }

  /** 平台侧发布结果回写（接口发布或半自动人工确认后）：同一文章同一平台覆盖写。 */
  async saveArticlePublishLog(articleId: number, body: Record<string, unknown>): Promise<ArticlePublishLog> {
    const platformCode = asText(body.platformCode)
    const platform = platformOf(platformCode)
    if (!platform) throw new Error('不支持的平台编码')
    const statusRaw = asText(body.status)
    const status = statusRaw === 'SUCCESS' || statusRaw === 'FILLED' ? statusRaw : 'FAILED'
    const count = (value: unknown): number => Math.min(DISTRIBUTION_METRIC_MAX, Math.max(0, Math.floor(Number(value) || 0)))
    return this.store.mutate((db) => {
      const article = db.articles.find(item => item.id === articleId)
      if (!article) throw new Error('文章不存在')
      const now = nowIso()
      const existing = db.articlePublishLogs.find(log => log.articleId === articleId && log.platformCode === platformCode)
      const row: ArticlePublishLog = existing ?? {
        id: this.store.nextId(db, 'articlePublishLogs'),
        articleId,
        platformCode,
        platformName: platform.name,
        status,
        title: '',
        content: '',
        publishedUrl: '',
        publishedItemId: '',
        errorMsg: '',
        source: 'MANUAL',
        views: 0,
        likes: 0,
        comments: 0,
        metricsSource: '',
        metricsCapturedAt: null,
        createdAt: now,
        updatedAt: now,
      }
      row.status = status
      if (body.title !== undefined) row.title = asText(body.title).slice(0, DISTRIBUTION_TITLE_MAX)
      if (body.content !== undefined) row.content = sanitizeRichTextHtml(asText(body.content))
      row.publishedUrl = asText(body.publishedUrl).slice(0, 500)
      row.publishedItemId = asText(body.publishedItemId).slice(0, 120)
      row.errorMsg = asText(body.errorMsg).slice(0, 500)
      row.views = count(body.views)
      row.likes = count(body.likes)
      row.comments = count(body.comments)
      const sourceRaw = asText(body.metricsSource)
      if (sourceRaw === 'EXTENSION' || sourceRaw === 'MANUAL') {
        row.metricsSource = sourceRaw
        row.metricsCapturedAt = now
      }
      row.updatedAt = now
      if (!existing) db.articlePublishLogs.push(row)
      if (status === 'SUCCESS') {
        article.status = 'PUBLISHED'
        article.publishStatus = 'PUBLISHED'
        article.updatedAt = now
      }
      return structuredClone(row)
    })
  }

  /** 审核文章/内容资产：对齐平台 approve/reject，通过后进入发布待办。 */
  async reviewArticle(id: number, decision: string, note: string): Promise<Article> {
    return this.store.mutate((db) => {
      const article = db.articles.find(item => item.id === id)
      if (!article) throw new Error('文章不存在')
      article.reviewRound += 1
      article.reviewStatus = decision === 'approve' ? 'APPROVED' : 'REJECTED'
      article.reviewNote = note.slice(0, 500)
      article.reviewedAt = nowIso()
      article.reviewerId = 'owner'
      article.publishStatus = decision === 'approve' ? 'PENDING' : 'NONE'
      article.updatedAt = article.reviewedAt
      return structuredClone(article)
    })
  }

  /**
   * 用媒体接口刷新一条已发布内容的表现；只覆盖接口返回的指标，缺失项保留原值。
   * @param contentId - 内容台账 id。
   * @param platformCode - 分发平台编码（xiaohongshu/douyin/weixin）。
   * @returns 更新后的发布记录、实际覆盖的指标与本次成本说明。
   */
  async refreshDistributionPerformance(contentId: number, platformCode: string): Promise<unknown> {
    const db = this.store.snapshot()
    const content = this.requireDistribution(db, contentId)
    const log = db.distributionLogs.find(item => item.contentId === content.id && item.platformCode === platformCode)
    if (!log) throw new Error('该平台还没有发布记录：请先回写发布链接')
    if (!log.publishedUrl) throw new Error('该发布记录没有发布链接：请先补填发布链接才能刷新表现')
    const code = mediaCodeOf(platformCode)
    if (!code) throw new Error('该平台不支持自动刷新：媒体接口只覆盖小红书、抖音、微信公众号')
    const bridge = this.mediaBridge()
    if (!bridge) {
      throw new Error('媒体接口不可用：请安装并启用「接口能力」插件（awbotdsh-api-link），'
        + '并在「设置 → 接口能力」确认平台已配对、开关已打开')
    }
    const reply = await bridge.call(
      'media_post',
      code,
      'detail',
      { url: log.publishedUrl },
      undefined,
      AbortSignal.timeout(60_000),
    ) as MediaReply | null
    const metrics = extractMetrics(reply ?? {})
    const updated = {
      views: metrics.views ?? log.views,
      likes: metrics.likes ?? log.likes,
      comments: metrics.comments ?? log.comments,
    }
    const row = await this.store.mutate((state) => {
      const target = state.distributionLogs.find(item => item.id === log.id)
      if (!target) throw new Error('发布记录不存在')
      target.views = updated.views
      target.likes = updated.likes
      target.comments = updated.comments
      target.metricsSource = 'EXTENSION'
      target.metricsCapturedAt = nowIso()
      target.updatedAt = target.metricsCapturedAt
      return structuredClone(target)
    })
    return {
      log: row,
      updated,
      costNote: typeof reply?.cost_note === 'string' ? reply.cost_note : '',
      warning: metrics.views === null && metrics.likes === null && metrics.comments === null
        ? '详情里没有找到可识别的互动字段，已保留原值；可稍后重试或人工回写'
        : '',
    }
  }

  /**
   * 用 AI 生成宣传图（文生图）；可选传入本机图片素材做修图（图生图）。
   * @param body - `prompt` 提示词；`images` 本机图片路径；`maskPath` 蒙版；`size` 尺寸；`count` 数量。
   * @returns 模型与产物列表（URL 或本机文件路径）。
   */
  async generateImage(body: Record<string, unknown>): Promise<unknown> {
    const bridge = this.mediaBridge()
    const prompt = asText(body.prompt).trim()
    if (!prompt) throw new Error('请填写图片提示词')
    const images = Array.isArray(body.images)
      ? body.images.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim()] : []).slice(0, 4)
      : []
    // 只检查本次实际要用的方法：纯文生图不应因缺 imageEdit 而整体不可用。
    if (images.length > 0 ? !bridge?.imageEdit : !bridge?.imageGenerate) {
      throw new Error('图片生成不可用：请安装并启用「接口能力」插件（awbotdsh-api-link），'
        + '并在「设置 → 接口能力」确认平台已配对、开关已打开')
    }
    const size = asText(body.size).trim()
    const model = asText(body.model).trim()
    const maskPath = asText(body.maskPath).trim()
    const count = Math.max(1, Math.min(4, Math.round(Number(body.count) || 1)))
    const signal = AbortSignal.timeout(300_000)
    const result = images.length > 0
      ? await bridge!.imageEdit!({
        images, prompt, count,
        ...(maskPath ? { maskPath } : {}),
        ...(model ? { model } : {}),
        ...(size ? { size } : {}),
      }, signal)
      : await bridge!.imageGenerate!({ prompt, count, ...(model ? { model } : {}), ...(size ? { size } : {}) }, signal)
    return { mode: images.length ? 'edit' : 'generate', ...result }
  }

  /** 异议诊断页数据：预设、记录、分组与推送配置状态。 */
  async objectionState(): Promise<unknown> {
    const db = this.store.snapshot()
    return {
      presets: [...db.objectionPresets].sort((left, right) => {
        const groupDelta = OBJECTION_GROUPS.indexOf(left.group) - OBJECTION_GROUPS.indexOf(right.group)
        return groupDelta !== 0 ? groupDelta : left.label.localeCompare(right.label, 'zh-CN')
      }),
      groups: [...OBJECTION_GROUPS],
      records: db.objectionRecords.slice().sort((left, right) => right.id - left.id).slice(0, 500),
      push: {
        wecom: await this.objectionWecomStatus(),
        wechat: {
          appConfigured: Boolean(this.settings.wechat.appId.trim()),
          secret: await this.credentialStatus(WECHAT_MP_SECRET_REF),
        },
      },
    }
  }

  /** 企业微信 webhook 只回显掩码，不回显明文。 */
  private async objectionWecomStatus(): Promise<{ configured: boolean; masked: string }> {
    const ref = this.settings.objectionPush?.wecomWebhookRef || OBJECTION_WECOM_REF
    return await this.credentialStatus(ref)
  }

  /**
   * 保存企业微信 webhook 到宿主凭据服务（不落 settings.json 明文）。
   * @param body - `webhook` 新地址；`clear` 为 true 时删除。
   */
  async saveObjectionPushConfig(body: Record<string, unknown>): Promise<unknown> {
    const credentials = this.ctx.get('credentials')
    if (!credentials) throw new Error('宿主凭据服务不可用：无法保存推送配置')
    if (body.clear === true) {
      await credentials.unset(credentialRef(OBJECTION_WECOM_REF))
    } else {
      const webhook = asText(body.webhook).trim()
      if (!webhook) throw new Error('请填写企业微信群机器人 webhook')
      await credentials.set(credentialRef(OBJECTION_WECOM_REF), webhook)
    }
    return { wecom: await this.objectionWecomStatus() }
  }

  /** 预设新增 / 更新（自定义）或停用（内置）。 */
  async saveObjectionPreset(body: Record<string, unknown>): Promise<unknown> {
    const key = asText(body.key).trim()
    const label = asText(body.label).trim()
    return this.store.mutate((db) => {
      const existing = key ? db.objectionPresets.find(item => item.key === key) : undefined
      if (existing) {
        if (body.enabled !== undefined) existing.enabled = body.enabled === true
        if (!existing.builtin && label) existing.label = label.slice(0, 60)
        if (!existing.builtin && body.group !== undefined) existing.group = asText(body.group).slice(0, 20) || '其他'
        return structuredClone(existing)
      }
      if (!label) throw new Error('请填写异议名称')
      const row: ObjectionPreset = {
        key: `custom-${this.store.nextId(db, 'objectionPresets')}`,
        label: label.slice(0, 60),
        group: asText(body.group).slice(0, 20) || '其他',
        builtin: false,
        enabled: true,
      }
      db.objectionPresets.push(row)
      return structuredClone(row)
    })
  }

  async removeObjectionPreset(key: string): Promise<unknown> {
    return this.store.mutate((db) => {
      const row = db.objectionPresets.find(item => item.key === key)
      if (!row) throw new Error('预设不存在')
      if (row.builtin) throw new Error('内置预设不能删除，只能停用')
      db.objectionPresets = db.objectionPresets.filter(item => item.key !== key)
      return { key }
    })
  }

  /**
   * 诊断一次异议：调文本模型生成结构化诊断，写入信息库。
   * @param body - `objection` 异议、`product` 产品、`chatText` 聊天文本、`screenshots` 截图路径、`template` 话术模板（仅 `'sales-pitch'` 生效）、`model` 模型。
   * @returns 入库的记录。
   */
  async diagnoseObjection(body: Record<string, unknown>): Promise<ObjectionRecord> {
    const objection = asText(body.objection).trim()
    const chatText = asText(body.chatText).trim()
    const screenshots = Array.isArray(body.screenshots)
      ? body.screenshots.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim()] : []).slice(0, 6)
      : []
    if (!objection && !chatText && !screenshots.length) throw new Error('请至少填写异议，或粘贴聊天文本 / 上传截图')
    if (screenshots.length) {
      throw new Error('截图诊断需要支持图片输入的模型；当前文本技能只接收文字。请先粘贴截图中的文字，'
        + '或到「音视频工具与图像创作工具」里对截图做文字识别后再贴进来。')
    }
    const template = asText(body.template) === 'sales-pitch' ? 'sales-pitch' : ''
    const raw = await this.llm.json({
      system: '你是资深销售赋能顾问，只输出 JSON，不编造事实与数据。',
      user: buildObjectionPrompt({ objection, product: asText(body.product), chatText, hasScreenshots: false, template }),
      maxTokens: 4000,
      signal: AbortSignal.timeout(120_000),
    }, selectionOf(body.model))
    const diagnosis = normalizeDiagnosis(raw)
    const now = nowIso()
    return this.store.mutate((db) => {
      const row: ObjectionRecord = {
        id: this.store.nextId(db, 'objectionRecords'),
        customer: diagnosis.customer || asText(body.customer).trim().slice(0, 120),
        stage: diagnosis.stage || '未判断',
        objection: objection || '（由聊天记录判断）',
        chatText: chatText.slice(0, 20_000),
        screenshots,
        diagnosis: diagnosis.diagnosis,
        script: diagnosis.script,
        evidence: diagnosis.evidence,
        followUp: diagnosis.followUp,
        tags: diagnosis.tags,
        pushes: [],
        createdBy: 'owner',
        createdAt: now,
        updatedAt: now,
      }
      if (!row.script && !row.diagnosis) throw new Error('模型没有返回有效的诊断内容，请换模型或补充聊天信息后重试')
      db.objectionRecords.push(row)
      return structuredClone(row)
    })
  }

  /** 列表按关键词、阶段与标签筛选。 */
  searchObjectionRecords(query: Record<string, string | string[]>): unknown {
    const db = this.store.snapshot()
    const one = (value: string | string[] | undefined): string => Array.isArray(value) ? value[0] ?? '' : value ?? ''
    const q = one(query.q).trim().toLowerCase()
    const stage = one(query.stage).trim()
    const tag = one(query.tag).trim()
    const rows = db.objectionRecords
      .filter((row) => {
        if (stage && row.stage !== stage) return false
        if (tag && !row.tags.includes(tag)) return false
        if (!q) return true
        return [row.customer, row.objection, row.diagnosis, row.script, row.chatText, row.tags.join(' ')]
          .join('\n').toLowerCase().includes(q)
      })
      .sort((left, right) => right.id - left.id)
      .slice(0, 200)
    return { records: rows }
  }

  async updateObjectionRecord(id: number, body: Record<string, unknown>): Promise<unknown> {
    return this.store.mutate((db) => {
      const row = db.objectionRecords.find(item => item.id === id)
      if (!row) throw new Error('记录不存在')
      if (body.customer !== undefined) row.customer = asText(body.customer).slice(0, 120)
      if (body.stage !== undefined) row.stage = asText(body.stage).slice(0, 40) || row.stage
      if (body.diagnosis !== undefined) row.diagnosis = asText(body.diagnosis)
      if (body.script !== undefined) row.script = asText(body.script)
      if (body.evidence !== undefined) row.evidence = asText(body.evidence)
      if (body.followUp !== undefined) row.followUp = asText(body.followUp)
      if (body.tags !== undefined) {
        row.tags = Array.isArray(body.tags)
          ? [...new Set(body.tags.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim()] : []))].slice(0, 8)
          : row.tags
      }
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  async removeObjectionRecord(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      const exists = db.objectionRecords.some(item => item.id === id)
      if (!exists) throw new Error('记录不存在')
      db.objectionRecords = db.objectionRecords.filter(item => item.id !== id)
      return { id }
    })
  }

  /**
   * 推送一条异议记录到企业微信 / 公众号客服消息，并回写推送记录。
   * @param id - 记录 id。
   * @param body - `channel` 取 wecom 或 wechat；`openId` 公众号接收人。
   */
  async pushObjectionRecord(id: number, body: Record<string, unknown>): Promise<unknown> {
    const db = this.store.snapshot()
    const row = db.objectionRecords.find(item => item.id === id)
    if (!row) throw new Error('记录不存在')
    const channel = body.channel === 'wechat' ? 'wechat' : 'wecom'
    const title = `销售异议诊断 · ${row.customer || row.objection}`.slice(0, 80)
    const markdown = [
      `**异议**：${row.objection}`,
      row.stage ? `**阶段**：${row.stage}` : '',
      `**诊断**：${row.diagnosis.slice(0, 500)}`,
      `**话术**：\n${row.script.slice(0, 1200)}`,
      row.evidence ? `**证据材料**：${row.evidence.slice(0, 300)}` : '',
      row.followUp ? `**跟进**：${row.followUp.slice(0, 300)}` : '',
    ].filter(Boolean).join('\n')
    let outcome: { ok: boolean; note: string }
    if (channel === 'wecom') {
      const webhook = (await resolveCredentialRef(this.ctx, credentialRef(OBJECTION_WECOM_REF)).catch(() => '')) || ''
      if (!webhook.trim()) throw new Error('尚未配置企业微信 webhook：请先在推送设置里填写群机器人地址')
      outcome = await pushWecom(webhook, title, markdown)
    } else {
      const appId = this.settings.wechat.appId.trim()
      const secret = await resolveWechatSecret(this.ctx)
      if (!appId || !secret) throw new Error('尚未配置公众号 AppID / AppSecret：请先到「公众号内容 · 发送配置」填写')
      const token = await this.wechat.accessToken(appId, secret)
      outcome = await pushWechatCustomerService(token, asText(body.openId), `${title}\n\n${markdown}`)
    }
    const at = nowIso()
    await this.store.mutate((state) => {
      const target = state.objectionRecords.find(item => item.id === id)
      if (target) {
        target.pushes.push({ channel, at, ok: outcome.ok, note: outcome.note })
        target.updatedAt = at
      }
    })
    return outcome
  }

  async generateDistributionVariants(id: number, codes: string[], model?: string): Promise<unknown> {
    const db = this.store.snapshot()
    const content = this.requireDistribution(db, id)
    const targets = (codes.length ? codes : content.platformCodes)
      .filter(code => content.platformCodes.includes(code))
    if (!targets.length) throw new Error('请选择已勾选的发布平台')
    const variants: Record<string, { title: string; content: string }> = {}
    for (let index = 0; index < targets.length; index += 5) {
      const chunk = targets.slice(index, index + 5)
      const raw = await this.llm.json({
        system: '你是多平台内容运营，严格按 JSON 输出各平台适配文案，不编造事实。',
        user: buildVariantPrompt(content, chunk),
        maxTokens: 6000,
        signal: AbortSignal.timeout(180_000),
      }, selectionOf(model))
      Object.assign(variants, normalizeVariants(raw, chunk))
    }
    return this.store.mutate((state) => {
      const row = this.requireDistribution(state, id)
      row.variants = { ...row.variants, ...variants }
      row.updatedAt = nowIso()
      return structuredClone({ variants: row.variants })
    })
  }

  // ---------- 企微 SCRM（字段对齐平台 packages/contracts/src/wecom-scrm.ts） ----------

  /**
   * SCRM 工作台：客户以企微为源、本地镜像。插件独立运行，凭据为用户自己的企微
   * corpId/agentId/secret，只存宿主凭据服务；不连接企业平台后端。
   */
  scrmState(): unknown {
    const db = this.store.snapshot()
    const contacts = db.scrmContacts
    const active = contacts.filter(item => item.status === 'ACTIVE').length
    const today = nowIso().slice(0, 10)
    return {
      settings: {
        configured: false, corpId: '', corpName: '', agentId: '', status: 'DISCONNECTED', enabled: false,
        hasContactSecret: false, hasAppSecret: false, hasCallback: false, callbackUrl: '', syncSource: 'WECOM',
        qidianPaused: false, lastSyncAt: '', lastSyncResult: '',
      },
      contacts,
      tags: db.scrmTags,
      codes: db.scrmCodes,
      welcomes: db.scrmWelcomes,
      mass: db.scrmMass.slice().sort((left, right) => right.id - left.id),
      sops: db.scrmSops,
      sensitiveWords: db.scrmSensitiveWords,
      materials: db.scrmMaterials,
      stats: {
        contacts: contacts.length,
        todayAdded: contacts.filter(item => (item.addedAt || '').slice(0, 10) === today).length,
        lost: contacts.length - active,
        chats: contacts.reduce((sum, item) => sum + (item.chatCount || 0), 0),
        chatMembers: 0,
        todayMassSent: db.scrmMass.filter(item => (item.submittedAt || '').slice(0, 10) === today).reduce((sum, item) => sum + item.sent, 0),
        todayMassDelivered: 0,
        activeStaff: new Set(contacts.flatMap(item => item.staff.map(staff => staff.staffUserId))).size,
        daily: [],
      },
      meta: {
        contactStatuses: [{ value: 'ACTIVE', label: '正常' }, { value: 'LOST', label: '已流失' }],
        staffStrategies: [{ value: 'ROUND_ROBIN', label: '轮询' }, { value: 'FIXED', label: '固定' }, { value: 'WEIGHTED', label: '权重' }],
        massTypes: [{ value: 'CONTACT', label: '客户群发' }, { value: 'CHAT', label: '客户群群发' }, { value: 'MOMENT', label: '朋友圈' }],
        massStatuses: [
          { value: 'DRAFT', label: '草稿' }, { value: 'PENDING_REVIEW', label: '待审核' }, { value: 'APPROVED', label: '已通过' },
          { value: 'REJECTED', label: '已驳回' }, { value: 'SUBMITTED', label: '已提交' }, { value: 'DONE', label: '完成' },
          { value: 'PARTIAL', label: '部分成功' }, { value: 'FAILED', label: '失败' },
        ],
        sopTriggers: [
          { value: 'JOIN', label: '加好友' }, { value: 'TAG', label: '打标签' }, { value: 'KEYWORD', label: '关键词' },
          { value: 'SCHEDULE', label: '定时' }, { value: 'MANUAL', label: '手动' },
        ],
        sopActions: [
          { value: 'WELCOME', label: '欢迎语' }, { value: 'MATERIAL', label: '素材' }, { value: 'MASS', label: '群发' },
          { value: 'TASK', label: '任务' }, { value: 'NOTIFY', label: '通知' }, { value: 'TAG', label: '打标' },
        ],
        sensitiveActions: [{ value: 'ALERT', label: '提醒' }, { value: 'BLOCK', label: '拦截' }, { value: 'REPLACE', label: '替换' }],
        sensitiveDirections: [{ value: 'INBOUND', label: '收' }, { value: 'OUTBOUND', label: '发' }, { value: 'CHAT', label: '会话' }],
        materialTypes: [
          { value: 'TEXT', label: '文本' }, { value: 'IMAGE', label: '图片' }, { value: 'LINK', label: '链接' },
          { value: 'MINIPROGRAM', label: '小程序' }, { value: 'FILE', label: '文件' },
        ],
      },
    }
  }

  /** 保存客户（本地镜像）：外部 id 唯一。 */
  async saveScrmContact(body: Record<string, unknown>): Promise<ScrmContact> {
    const externalUserId = asText(body.externalUserId).trim()
    if (!externalUserId) throw new Error('请填写客户外部 id')
    return this.store.mutate((db) => {
      const now = nowIso()
      const existing = db.scrmContacts.find(item => item.externalUserId === externalUserId)
      const tagIds = Array.isArray(body.tagIds) ? body.tagIds.map(Number) : []
      const tags = db.scrmTags.filter(tag => tagIds.includes(tag.id))
      if (existing) {
        existing.name = asText(body.name).slice(0, 120) || existing.name
        existing.remark = asText(body.remark).slice(0, 200)
        existing.region = asText(body.region).slice(0, 60)
        existing.status = asText(body.status) === 'LOST' ? 'LOST' : 'ACTIVE'
        existing.tags = tags
        existing.lastInteractionAt = now
        return structuredClone(existing)
      }
      const row: ScrmContact = {
        id: this.store.nextId(db, 'scrmContacts'), externalUserId,
        name: asText(body.name).slice(0, 120) || externalUserId,
        avatar: '', gender: asText(body.gender).slice(0, 10), region: asText(body.region).slice(0, 60),
        remark: asText(body.remark).slice(0, 200), description: asText(body.description).slice(0, 500),
        status: asText(body.status) === 'LOST' ? 'LOST' : 'ACTIVE', sourceCodeId: Number(body.sourceCodeId || 0),
        sourceCodeName: asText(body.sourceCodeName).slice(0, 60), addedAt: now, lostAt: '', lostReason: '',
        lastInteractionAt: now, staff: [], tags, chatCount: 0, fields: [],
      }
      db.scrmContacts.push(row)
      return structuredClone(row)
    })
  }

  /** 批量打标 / 改状态。 */
  async updateScrmContact(body: Record<string, unknown>): Promise<ScrmContact> {
    const id = Number(body.id || 0)
    return this.store.mutate((db) => {
      const row = db.scrmContacts.find(item => item.id === id)
      if (!row) throw new Error('客户不存在')
      if (Array.isArray(body.tagIds)) {
        const tagIds = (body.tagIds as unknown[]).map(Number)
        row.tags = db.scrmTags.filter(tag => tagIds.includes(tag.id))
      }
      const status = asText(body.status)
      if (status === 'ACTIVE' || status === 'LOST') {
        row.status = status
        row.lostAt = status === 'LOST' ? nowIso() : ''
        row.lostReason = status === 'LOST' ? asText(body.lostReason).slice(0, 200) : ''
      }
      if (body.remark !== undefined) row.remark = asText(body.remark).slice(0, 200)
      return structuredClone(row)
    })
  }

  async removeScrmContact(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.scrmContacts.some(item => item.id === id)) throw new Error('客户不存在')
      db.scrmContacts = db.scrmContacts.filter(item => item.id !== id)
      return { id }
    })
  }

  async saveScrmTag(body: Record<string, unknown>): Promise<ScrmTag> {
    const name = asText(body.name).trim()
    if (!name) throw new Error('请填写标签名称')
    return this.store.mutate((db) => {
      const id = Number(body.id || 0)
      const source = ['WECOM', 'AUTO', 'MANUAL'].includes(asText(body.source)) ? asText(body.source) as ScrmTag['source'] : 'MANUAL'
      if (id) {
        const row = db.scrmTags.find(item => item.id === id)
        if (!row) throw new Error('标签不存在')
        row.name = name.slice(0, 40)
        row.groupName = asText(body.groupName).slice(0, 40)
        return structuredClone(row)
      }
      const row: ScrmTag = { id: this.store.nextId(db, 'scrmTags'), name: name.slice(0, 40), groupName: asText(body.groupName).slice(0, 40), source }
      db.scrmTags.push(row)
      return structuredClone(row)
    })
  }

  /** 活码：字段对齐平台 scrmCodeSchema / saveScrmCodeBodySchema。 */
  async saveScrmCode(body: Record<string, unknown>): Promise<ScrmCode> {
    const name = asText(body.name).trim()
    if (!name) throw new Error('请填写活码名称')
    return this.store.mutate((db) => {
      const id = Number(body.id || 0)
      const tagIds = Array.isArray(body.tagIds) ? body.tagIds.map(Number).filter(Boolean) : []
      const strategy = ['ROUND_ROBIN', 'FIXED', 'WEIGHTED'].includes(asText(body.staffStrategy)) ? asText(body.staffStrategy) as ScrmCode['staffStrategy'] : 'ROUND_ROBIN'
      const staff = (Array.isArray(body.staff) ? body.staff : []).slice(0, 100).flatMap((item) => {
        if (!item || typeof item !== 'object') return []
        const row = item as Record<string, unknown>
        const staffUserId = asText(row.staffUserId).trim()
        if (!staffUserId) return []
        return [{
          staffUserId,
          weight: Math.max(1, Math.floor(Number(row.weight) || 1)),
          dailyLimit: Math.max(0, Math.floor(Number(row.dailyLimit) || 0)),
        }]
      })
      if (id) {
        const row = db.scrmCodes.find(item => item.id === id)
        if (!row) throw new Error('活码不存在')
        row.name = name.slice(0, 60)
        row.groupName = asText(body.groupName).slice(0, 40)
        row.scene = asText(body.scene).slice(0, 40)
        row.tagIds = tagIds
        row.tagNames = db.scrmTags.filter(tag => tagIds.includes(tag.id)).map(tag => tag.name)
        row.welcomeId = Number(body.welcomeId || 0)
        row.staffStrategy = strategy
        row.dailyLimit = Math.max(0, Math.floor(Number(body.dailyLimit) || 0))
        row.staff = staff
        return structuredClone(row)
      }
      const row: ScrmCode = {
        id: this.store.nextId(db, 'scrmCodes'), name: name.slice(0, 60), groupName: asText(body.groupName).slice(0, 40),
        configId: 'awbdsh-' + Date.now().toString(36), qrUrl: '', scene: asText(body.scene).slice(0, 40), tagIds,
        tagNames: db.scrmTags.filter(tag => tagIds.includes(tag.id)).map(tag => tag.name), welcomeId: Number(body.welcomeId || 0),
        staffStrategy: strategy, dailyLimit: Math.max(0, Math.floor(Number(body.dailyLimit) || 0)), status: 'ACTIVE',
        scanned: 0, added: 0, staff, createdAt: nowIso(),
      }
      db.scrmCodes.push(row)
      return structuredClone(row)
    })
  }

  async removeScrmCode(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.scrmCodes.some(item => item.id === id)) throw new Error('活码不存在')
      db.scrmCodes = db.scrmCodes.filter(item => item.id !== id)
      return { id }
    })
  }

  async saveScrmWelcome(body: Record<string, unknown>): Promise<ScrmWelcome> {
    const name = asText(body.name).trim()
    if (!name) throw new Error('请填写欢迎语名称')
    return this.store.mutate((db) => {
      const id = Number(body.id || 0)
      if (id) {
        const row = db.scrmWelcomes.find(item => item.id === id)
        if (!row) throw new Error('欢迎语不存在')
        row.name = name.slice(0, 60)
        row.scope = ['ALL', 'STAFF', 'CHAT'].includes(asText(body.scope)) ? asText(body.scope) : 'ALL'
        row.text = asText(body.text).slice(0, 2000)
        return structuredClone(row)
      }
      const row: ScrmWelcome = { id: this.store.nextId(db, 'scrmWelcomes'), name: name.slice(0, 60), scope: ['ALL', 'STAFF', 'CHAT'].includes(asText(body.scope)) ? asText(body.scope) : 'ALL', text: asText(body.text).slice(0, 2000) }
      db.scrmWelcomes.push(row)
      return structuredClone(row)
    })
  }

  /**
   * 群发：创建后默认 DRAFT；必须用户显式确认（confirm=true）才进入 SUBMITTED。
   * 插件不自动操作企微，实际发送在企微后台由用户执行；这里返回可发送的目标数与文案。
   */
  async saveScrmMass(body: Record<string, unknown>): Promise<ScrmMass> {
    const name = asText(body.name).trim()
    if (!name) throw new Error('请填写群发任务名称')
    const type = ['CONTACT', 'CHAT', 'MOMENT'].includes(asText(body.type)) ? asText(body.type) as ScrmMassType : 'CONTACT'
    const confirm = body.confirm === true
    return this.store.mutate((db) => {
      const id = Number(body.id || 0)
      const filter = body.targetFilter && typeof body.targetFilter === 'object' ? body.targetFilter as Record<string, unknown> : {}
      const tagIds = Array.isArray(filter.tagIds) ? filter.tagIds.map(Number) : []
      const contactIds = Array.isArray(filter.contactIds) ? filter.contactIds.map(Number) : []
      const targets = db.scrmContacts.filter(item =>
        (contactIds.length ? contactIds.includes(item.id) : true)
        && (tagIds.length ? item.tags.some(tag => tagIds.includes(tag.id)) : true)
        && item.status === 'ACTIVE')
      const contentRaw = body.content && typeof body.content === 'object' ? body.content as Record<string, unknown> : {}
      const content: ScrmMassContent = {
        text: asText(contentRaw.text).slice(0, 2000), linkUrl: asText(contentRaw.linkUrl).slice(0, 500),
        linkTitle: asText(contentRaw.linkTitle).slice(0, 120), linkDesc: asText(contentRaw.linkDesc).slice(0, 300),
        imageMediaId: asText(contentRaw.imageMediaId).slice(0, 200),
        miniProgram: { appId: '', title: '', page: '' },
      }
      if (id) {
        const row = db.scrmMass.find(item => item.id === id)
        if (!row) throw new Error('群发任务不存在')
        row.name = name.slice(0, 80)
        row.content = content
        row.total = targets.length
        if (confirm && row.status !== 'SUBMITTED' && row.status !== 'DONE') {
          row.status = 'SUBMITTED'
          row.submittedAt = nowIso()
        }
        return structuredClone(row)
      }
      const row: ScrmMass = {
        id: this.store.nextId(db, 'scrmMass'), type, name: name.slice(0, 80),
        targetFilter: { tagIds, staffUserIds: [], contactIds, addedFrom: asText(filter.addedFrom), addedTo: asText(filter.addedTo) },
        content, status: confirm ? 'SUBMITTED' : 'DRAFT', scheduledAt: asText(body.scheduledAt), submittedAt: confirm ? nowIso() : '',
        reviewNote: '', total: targets.length, sent: 0, failed: 0, unknown: 0, createdAt: nowIso(),
      }
      db.scrmMass.push(row)
      return structuredClone(row)
    })
  }

  /** 审核群发：对齐平台不可关闭的人工确认。 */
  async reviewScrmMass(body: Record<string, unknown>): Promise<ScrmMass> {
    const id = Number(body.id || 0)
    const approve = body.decision === 'approve'
    return this.store.mutate((db) => {
      const row = db.scrmMass.find(item => item.id === id)
      if (!row) throw new Error('群发任务不存在')
      row.status = approve ? 'APPROVED' : 'REJECTED'
      row.reviewNote = asText(body.note).slice(0, 300)
      return structuredClone(row)
    })
  }

  async saveScrmSop(body: Record<string, unknown>): Promise<ScrmSop> {
    const name = asText(body.name).trim()
    if (!name) throw new Error('请填写 SOP 名称')
    return this.store.mutate((db) => {
      const id = Number(body.id || 0)
      const trigger = ['JOIN', 'TAG', 'KEYWORD', 'SCHEDULE', 'MANUAL'].includes(asText(body.trigger)) ? asText(body.trigger) as ScrmSop['trigger'] : 'JOIN'
      const actions = (Array.isArray(body.actions) ? body.actions : []).slice(0, 20).flatMap((item) => {
        if (!item || typeof item !== 'object') return []
        const row = item as Record<string, unknown>
        const kind = asText(row.kind)
        if (!['WELCOME', 'MATERIAL', 'MASS', 'TASK', 'NOTIFY', 'TAG'].includes(kind)) return []
        return [{ kind: kind as ScrmSop['actions'][number]['kind'], config: row.config && typeof row.config === 'object' ? row.config as Record<string, unknown> : {} }]
      })
      if (id) {
        const row = db.scrmSops.find(item => item.id === id)
        if (!row) throw new Error('SOP 不存在')
        row.name = name.slice(0, 60)
        row.trigger = trigger
        row.actions = actions
        row.enabled = body.enabled !== false
        row.version += 1
        return structuredClone(row)
      }
      const row: ScrmSop = {
        id: this.store.nextId(db, 'scrmSops'), name: name.slice(0, 60), trigger,
        triggerConfig: body.triggerConfig && typeof body.triggerConfig === 'object' ? body.triggerConfig as Record<string, unknown> : {},
        actions, enabled: body.enabled !== false, version: 1, createdAt: nowIso(),
      }
      db.scrmSops.push(row)
      return structuredClone(row)
    })
  }

  async saveScrmSensitiveWord(body: Record<string, unknown>): Promise<ScrmSensitiveWord> {
    const word = asText(body.word).trim()
    if (!word) throw new Error('请填写敏感词')
    return this.store.mutate((db) => {
      const id = Number(body.id || 0)
      const action = ['ALERT', 'BLOCK', 'REPLACE'].includes(asText(body.action)) ? asText(body.action) as ScrmSensitiveWord['action'] : 'BLOCK'
      const direction = ['INBOUND', 'OUTBOUND', 'CHAT'].includes(asText(body.direction)) ? asText(body.direction) as ScrmSensitiveWord['direction'] : 'OUTBOUND'
      if (id) {
        const row = db.scrmSensitiveWords.find(item => item.id === id)
        if (!row) throw new Error('敏感词不存在')
        row.word = word.slice(0, 100)
        row.group = asText(body.group).slice(0, 40)
        row.action = action
        row.direction = direction
        row.replacement = asText(body.replacement).slice(0, 100)
        row.enabled = body.enabled !== false
        return structuredClone(row)
      }
      const row: ScrmSensitiveWord = {
        id: this.store.nextId(db, 'scrmSensitiveWords'), group: asText(body.group).slice(0, 40), word: word.slice(0, 100),
        action, direction, replacement: asText(body.replacement).slice(0, 100), enabled: body.enabled !== false, createdAt: nowIso(),
      }
      db.scrmSensitiveWords.push(row)
      return structuredClone(row)
    })
  }

  /** 检查一段文本：返回是否拦截、替换后的文本与命中词（对齐 checkScrmTextResultSchema）。 */
  checkScrmText(body: Record<string, unknown>): unknown {
    const text = asText(body.text)
    const direction = asText(body.direction) || 'OUTBOUND'
    const db = this.store.snapshot()
    const hits: Array<{ word: string; action: string; group: string }> = []
    let blocked = false
    let replaced = text
    for (const row of db.scrmSensitiveWords) {
      if (!row.enabled) continue
      if (row.direction !== direction && row.direction !== 'CHAT') continue
      if (!text.includes(row.word)) continue
      hits.push({ word: row.word, action: row.action, group: row.group })
      if (row.action === 'BLOCK') blocked = true
      if (row.action === 'REPLACE') replaced = replaced.split(row.word).join(row.replacement || '***')
    }
    return { blocked, replaced, hits }
  }

  async saveScrmMaterial(body: Record<string, unknown>): Promise<ScrmMaterial> {
    const title = asText(body.title).trim()
    if (!title) throw new Error('请填写素材标题')
    return this.store.mutate((db) => {
      const id = Number(body.id || 0)
      const type = ['TEXT', 'IMAGE', 'LINK', 'MINIPROGRAM', 'FILE'].includes(asText(body.type)) ? asText(body.type) as ScrmMaterial['type'] : 'TEXT'
      if (id) {
        const row = db.scrmMaterials.find(item => item.id === id)
        if (!row) throw new Error('素材不存在')
        row.type = type
        row.title = title.slice(0, 80)
        row.content = asText(body.content).slice(0, 2000)
        row.link = asText(body.link).slice(0, 500)
        return structuredClone(row)
      }
      const row: ScrmMaterial = {
        id: this.store.nextId(db, 'scrmMaterials'), type, title: title.slice(0, 80), content: asText(body.content).slice(0, 2000),
        assetId: Number(body.assetId || 0), link: asText(body.link).slice(0, 500),
        miniProgram: body.miniProgram && typeof body.miniProgram === 'object' ? body.miniProgram as Record<string, unknown> : {}, createdAt: nowIso(),
      }
      db.scrmMaterials.push(row)
      return structuredClone(row)
    })
  }

  // ---------- AI 获客（字段对齐平台 packages/contracts/src/acquisition.ts） ----------

  /** 获客工作台：线索、触达、客户档案、销售剧本、跟进、质检与看板。 */
  acquisitionState(): unknown {
    const db = this.store.snapshot()
    const leads = db.acqLeads.map(lead => ({
      ...lead,
      evidenceCount: db.acqEvidence.filter(item => item.leadId === lead.id).length,
      contactCount: db.acqEvidence.filter(item => item.leadId === lead.id).reduce((sum, item) => sum + item.contacts.length, 0),
    }))
    return {
      leads: leads.map(lead => ({ ...lead, evidence: undefined, contacts: undefined, outreach: undefined })),
      outreach: db.acqOutreach,
      profiles: db.acqProfiles.map(profile => ({
        ...profile,
        events: db.acqProfileEvents.filter(event => event.profileId === profile.id),
      })),
      playbooks: db.acqPlaybooks,
      followUps: db.acqFollowUps,
      qcReviews: db.acqQcReviews,
      dashboard: this.acqDashboard(db),
      meta: {
        leadStatuses: [
          { value: 'NEW', label: '新线索' }, { value: 'CONTACTED', label: '已触达' }, { value: 'REPLIED', label: '已回复' },
          { value: 'QUALIFIED', label: '已合格' }, { value: 'IGNORED', label: '已忽略' }, { value: 'CONVERTED', label: '已转化' },
        ],
        levels: [...INTENT_LEVELS],
        channels: [...OUTREACH_CHANNELS],
        outreachStatuses: [...OUTREACH_STATUSES],
        businessStatuses: [
          { value: 'NEW', label: '新客户' }, { value: 'ENGAGED', label: '已沟通' }, { value: 'INTENT', label: '有意向' },
          { value: 'WON', label: '已成交' }, { value: 'LOST', label: '已流失' },
        ],
        playbookStatuses: [{ value: 'DRAFT', label: '草稿' }, { value: 'PUBLISHED', label: '已发布' }, { value: 'ARCHIVED', label: '已归档' }],
      },
    }
  }

  /** 看板：漏斗与渠道转化都从本地线索/触达按状态现算。 */
  private acqDashboard(db: MarketingDatabase): AcqDashboard {
    const count = (status: string): number => db.acqLeads.filter(lead => lead.status === status).length
    const total = db.acqLeads.length
    const stages = [
      { stage: 'NEW', label: '新线索', count: total },
      { stage: 'CONTACTED', label: '已触达', count: count('CONTACTED') + count('REPLIED') + count('QUALIFIED') + count('CONVERTED') },
      { stage: 'REPLIED', label: '已回复', count: count('REPLIED') + count('QUALIFIED') + count('CONVERTED') },
      { stage: 'QUALIFIED', label: '已合格', count: count('QUALIFIED') + count('CONVERTED') },
      { stage: 'CONVERTED', label: '已转化', count: count('CONVERTED') },
    ]
    const funnel = stages.map((item, index) => {
      const previous = index === 0 ? undefined : stages[index - 1]
      return {
        ...item,
        rate: !previous ? 1 : previous.count ? Math.round(item.count / previous.count * 1000) / 1000 : 0,
      }
    })
    const channelKeys = [...new Set(db.acqOutreach.map(row => row.channel))]
    const channels = channelKeys.map((key) => {
      const rows = db.acqOutreach.filter(row => row.channel === key)
      const leadIds = new Set(rows.map(row => row.leadId))
      const leadRows = db.acqLeads.filter(lead => leadIds.has(lead.id))
      const contacted = rows.filter(row => row.status === 'SENT' || row.status === 'REPLIED').length
      const replied = rows.filter(row => row.status === 'REPLIED').length
      const qualified = leadRows.filter(lead => lead.status === 'QUALIFIED' || lead.status === 'CONVERTED').length
      return {
        key, label: OUTREACH_CHANNELS.find(item => item.value === key)?.label ?? key,
        leads: leadIds.size, contacted, replied, qualified, promoted: leadRows.filter(lead => lead.status === 'CONVERTED').length,
        conversionRate: leadIds.size ? Math.round(qualified / leadIds.size * 1000) / 1000 : 0,
      }
    })
    return { range: { from: '', to: '' }, funnel, channels }
  }

  /** 线索详情：证据、去重联系方式、开场与风险、已发触达（对齐平台 acqLeadDetailSchema）。 */
  acqLeadDetail(id: number): unknown {
    const db = this.store.snapshot()
    const lead = db.acqLeads.find(item => item.id === id)
    if (!lead) throw new Error('线索不存在')
    const evidence = db.acqEvidence.filter(item => item.leadId === id)
    const contacts: Array<AcqLeadContact & { url: string; capturedAt: string }> = []
    for (const item of evidence) {
      for (const contact of item.contacts) {
        if (contacts.some(existing => existing.field === contact.field && existing.value === contact.value)) continue
        contacts.push({ ...contact, url: item.url, capturedAt: item.capturedAt })
      }
    }
    return {
      ...lead,
      evidenceCount: evidence.length,
      contactCount: contacts.length,
      evidence,
      contacts,
      opening: '',
      risk: '',
      outreach: db.acqOutreach
        .filter(item => item.leadId === id)
        .map(item => ({
          id: item.id,
          channel: item.channel,
          action: item.action,
          status: item.status,
          receiptStatus: item.receiptStatus,
          sentAt: item.sentAt,
          finalText: item.finalText,
        })),
    }
  }

  /** 更新线索状态/负责人/标签/抑制原因（对齐平台 updateAcqLeadBodySchema）。 */
  async updateAcqLead(id: number, body: Record<string, unknown>): Promise<AcqLead> {
    return this.store.mutate((db) => {
      const lead = db.acqLeads.find(item => item.id === id)
      if (!lead) throw new Error('线索不存在')
      const status = asText(body.status)
      if (['NEW', 'CONTACTED', 'REPLIED', 'QUALIFIED', 'IGNORED', 'CONVERTED'].includes(status)) lead.status = status as AcqLead['status']
      if (body.blockReason !== undefined) lead.blockReason = asText(body.blockReason).slice(0, 300)
      if (body.ownerUserId !== undefined) lead.ownerUserId = asText(body.ownerUserId).slice(0, 64)
      if (body.tags !== undefined) lead.intentTags = asStringList(body.tags)
      lead.lastSeenAt = nowIso()
      return structuredClone(lead)
    })
  }

  /** 导入线索（含证据与公开联系方式），按平台+用户 id+主页去重。 */
  async importAcqLeads(body: Record<string, unknown>): Promise<{ created: number; duplicate: number }> {
    const rows = Array.isArray(body.leads) ? body.leads : []
    if (!rows.length) throw new Error('没有可导入的线索')
    return this.store.mutate((db) => {
      let created = 0
      let duplicate = 0
      for (const raw of rows.slice(0, 500)) {
        if (!raw || typeof raw !== 'object') continue
        const row = raw as Record<string, unknown>
        const nickname = asText(row.nickname).trim()
        const platform = asText(row.platform).slice(0, 20)
        const platformUserId = asText(row.platformUserId).slice(0, 120)
        const profileUrl = asText(row.profileUrl).slice(0, 500)
        if (!nickname && !profileUrl) continue
        const exists = db.acqLeads.find(item =>
          (platformUserId && item.platform === platform && item.platformUserId === platformUserId)
          || (profileUrl && item.profileUrl === profileUrl))
        if (exists) { duplicate += 1; continue }
        const now = nowIso()
        const id = this.store.nextId(db, 'acqLeads')
        db.acqLeads.push({
          id, platform, platformUserId, nickname: nickname || profileUrl.slice(0, 120), profileUrl,
          intentScore: 0, intentLevel: 'COLD', intentTags: [], scoreMode: 'rule', scoreReason: '',
          status: 'NEW', blockReason: '', ownerUserId: '', evidenceCount: 0, contactCount: 0,
          firstSeenAt: now, lastSeenAt: now, evidence: [], contacts: [], opening: '', risk: '', outreach: [],
        })
        const contacts = Array.isArray(row.contacts) ? row.contacts : []
        db.acqEvidence.push({
          id: this.store.nextId(db, 'acqEvidence'), leadId: id, runId: Number(row.runId || 0),
          sourceType: ['SEARCH', 'COMMENT', 'POST', 'PROFILE'].includes(asText(row.sourceType)) ? asText(row.sourceType) as AcqEvidenceSource : 'SEARCH',
          url: profileUrl || asText(row.url).slice(0, 500), excerpt: asText(row.excerpt).slice(0, 4000),
          summary: asText(row.summary).slice(0, 500),
          contacts: contacts.flatMap((item) => {
            if (!item || typeof item !== 'object') return []
            const contact = item as Record<string, unknown>
            const field = asText(contact.field)
            const value = asText(contact.value).trim().slice(0, 200)
            if (!value || !['email', 'wechat', 'phone', 'homepage'].includes(field)) return []
            return [{ field: field as AcqContactField, value, visibility: (asText(contact.visibility) === 'BIO_PUBLIC' ? 'BIO_PUBLIC' : 'PROFILE_PUBLIC') }]
          }),
          capturedAt: now,
        })
        created += 1
      }
      return { created, duplicate }
    })
  }

  /**
   * 按提示词导入线索：模型把自然语言整理成线索数组，再交给 importAcqLeads 入库。
   * 提示词里没有的联系方式与主页一律不编造；解析不出可入库的线索时给出可行动的报错。
   */
  async importAcqLeadsByPrompt(prompt: string, model?: string): Promise<{ created: number; duplicate: number; parsed: number }> {
    const text = asText(prompt).trim()
    if (!text) throw new Error('请先输入提示词：说明要导入的线索，例如名称、主页、行业、地区、数量')
    const raw = await this.llm.json({
      system: [
        '你是线索整理助手：把用户的自然语言提示词整理成线索 JSON 数组。',
        '只输出 JSON 数组，不要输出解释、Markdown 或代码块。',
        '只使用提示词中出现的真实信息：不得编造人名、公司、联系方式或主页；提示词没有的字段留空或省略。',
        '每个元素的联系方式只能来自提示词原文；不要根据昵称推测邮箱、微信、手机号或主页链接。',
        '元素字段：nickname（名称）、platform（平台）、platformUserId（平台用户 id）、profileUrl（主页）、excerpt（原文片段）、summary（摘要）、sourceType（SEARCH|COMMENT|POST|PROFILE）、contacts（[{field:"email|wechat|phone|homepage",value,visibility:"PROFILE_PUBLIC|BIO_PUBLIC"}]）、url（来源链接）。',
        '最多整理 50 条；用户给了数量时按数量拆分，信息不足时宁可少给也不要编造。',
      ].join('\n'),
      user: `提示词：\n${text.slice(0, 8000)}`,
      maxTokens: 2500,
      signal: AbortSignal.timeout(90_000),
    }, selectionOf(model))
    const rows = Array.isArray(raw) ? raw : []
    const leads = rows.flatMap((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return []
      const row = item as Record<string, unknown>
      const nickname = asText(row.nickname).trim()
      const profileUrl = asText(row.profileUrl).trim()
      if (!nickname && !profileUrl) return []
      const contacts = (Array.isArray(row.contacts) ? row.contacts : []).flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return []
        const contact = entry as Record<string, unknown>
        const field = asText(contact.field).trim()
        const value = asText(contact.value).trim()
        if (!field || !value) return []
        return [{ field, value, visibility: asText(contact.visibility) || 'PROFILE_PUBLIC' }]
      })
      return [{
        nickname,
        platform: asText(row.platform).trim(),
        platformUserId: asText(row.platformUserId).trim(),
        profileUrl,
        excerpt: asText(row.excerpt),
        summary: asText(row.summary),
        sourceType: asText(row.sourceType).trim(),
        contacts,
        url: asText(row.url).trim(),
      }]
    }).slice(0, 200)
    if (!leads.length) throw new Error('未从提示词中解析出线索，请补充名称/主页/行业等信息后重试')
    const result = await this.importAcqLeads({ leads })
    return { ...result, parsed: leads.length }
  }

  /** 运行中的获客任务：进程内引用，用于取消；重启后丢失（库里的任务会被标记中断）。 */
  private readonly acqTaskRuns = new Map<number, { cancelled: boolean }>()

  /** 渠道目录：面板做「区域 → 类型 → 平台」级联筛选的数据源。 */
  acqChannelCatalog(): unknown {
    return {
      groups: ACQ_CHANNEL_GROUPS,
      channels: ACQ_CHANNELS.map(channel => ({
        key: channel.key,
        label: channel.label,
        region: channel.region,
        group: channel.group,
        method: channel.method,
      })),
    }
  }

  /**
   * 启动获客任务并立即返回：
   * - GOOGLE_PROSPECT：生成搜索词 → 逐页读取 → 按提示词整理候选客户；
   * - LEAD_IMPORT：按所选渠道生成搜索词 → 逐渠道检索并读页 → 整理候选客户。
   * 后台持续执行，进度与结果写回本机库；单渠道失败只记 warning，不中断整个任务。
   * @param kind - 任务类型。
   * @param body - prompt、channelKeys、maxResults、model。
   * @returns 新建的任务快照。
   */
  async startAcqTask(kind: AcqTaskKind, body: Record<string, unknown>): Promise<AcqTask> {
    const prompt = asText(body.prompt).trim().slice(0, 8000)
    if (!prompt) throw new Error('请先输入提示词：说明要找的客户，例如行业、地区、平台、数量')
    const maxResults = Math.max(1, Math.min(20, Math.floor(Number(body.maxResults) || 10)))
    const model = asText(body.model)
    const requested = Array.isArray(body.channelKeys) ? body.channelKeys.flatMap(item => typeof item === 'string' ? [item] : []) : []
    const channelKeys = [...new Set(requested.filter(key => acqChannel(key)))].slice(0, 8)
    if (!channelKeys.length) throw new Error('请至少选择一个获客渠道')
    const task = await this.store.mutate((db) => {
      const now = nowIso()
      const row: AcqTask = {
        id: this.store.nextId(db, 'acqTasks'),
        kind,
        prompt,
        channelKeys,
        channelLabels: channelKeys.map(key => acqChannel(key)?.label ?? key),
        maxResults,
        model,
        status: 'QUEUED',
        stage: '排队中',
        channels: channelKeys.map(key => ({
          key,
          label: acqChannel(key)?.label ?? key,
          method: acqChannel(key)?.method ?? 'google',
          status: 'PENDING',
          queries: [],
          pagesRead: 0,
          found: 0,
          warning: '',
        })),
        candidates: [],
        warnings: [],
        error: '',
        cancelRequested: false,
        imported: 0,
        duplicate: 0,
        result: null,
        createdAt: now,
        startedAt: '',
        finishedAt: '',
      }
      db.acqTasks.push(row)
      return structuredClone(row)
    })
    this.acqTaskRuns.set(task.id, { cancelled: false })
    void this.runAcqTask(task.id).catch(() => undefined)
    return task
  }

  /** 任务列表：最近的在前；meta 附带渠道目录，面板一次取齐。 */
  acqTasks(): unknown {
    const db = this.store.snapshot()
    const tasks = [...db.acqTasks].sort((a, b) => b.id - a.id).slice(0, 20)
    return { tasks, channels: ACQ_CHANNELS.map(item => item.key) }
  }

  /** 单个任务详情（含候选与完整结果）。 */
  acqTask(id: number): AcqTask {
    const task = this.store.snapshot().acqTasks.find(item => item.id === id)
    if (!task) throw new Error('任务不存在')
    return task
  }

  /** 取消任务：正在执行的渠道结束后停止后续渠道；已完成的进度保留。 */
  async cancelAcqTask(id: number): Promise<AcqTask> {
    const run = this.acqTaskRuns.get(id)
    if (run) run.cancelled = true
    return this.store.mutate((db) => {
      const task = db.acqTasks.find(item => item.id === id)
      if (!task) throw new Error('任务不存在')
      if (task.status === 'QUEUED' || task.status === 'RUNNING') {
        task.cancelRequested = true
        if (!run) {
          task.status = 'CANCELLED'
          task.stage = '已取消'
          task.finishedAt = nowIso()
        }
      }
      return structuredClone(task)
    })
  }

  /** 把任务候选导入线索库（走 importAcqLeads 的去重），结果计数写回任务。 */
  async importAcqTask(id: number): Promise<{ created: number; duplicate: number }> {
    const task = this.acqTask(id)
    if (!task.candidates.length) throw new Error('任务还没有可导入的候选客户')
    const leads = task.candidates.map(candidate => ({
      nickname: candidate.name,
      platform: candidate.platform,
      profileUrl: candidate.profileUrl,
      excerpt: candidate.notes,
      summary: candidate.notes,
      sourceType: 'SEARCH',
      url: candidate.sourceUrl || candidate.profileUrl,
      contacts: candidate.contact
        ? [{ field: /@/.test(candidate.contact) ? 'email' : 'wechat', value: candidate.contact }]
        : [],
    }))
    const result = await this.importAcqLeads({ leads })
    await this.store.mutate((db) => {
      const row = db.acqTasks.find(item => item.id === id)
      if (row) {
        row.imported += result.created
        row.duplicate += result.duplicate
        row.candidates = []
      }
    })
    return result
  }

  /** 进程启动时：上次进程里未完成的任务标记为中断，避免永远停在运行中。 */
  async recoverAcqTasks(): Promise<void> {
    await this.store.mutate((db) => {
      for (const task of db.acqTasks) {
        if (task.status !== 'QUEUED' && task.status !== 'RUNNING') continue
        task.status = 'FAILED'
        task.stage = '已中断'
        task.error = '插件重启，任务已中断；可重新提交'
        task.finishedAt = nowIso()
      }
    })
  }

  private acqTaskPatch(id: number, patch: (task: AcqTask) => void): Promise<void> {
    return this.store.mutate((db) => {
      const task = db.acqTasks.find(item => item.id === id)
      if (task) patch(task)
    })
  }

  /** 后台执行本体：按渠道推进，每步写回任务，最终落候选与结果。 */
  private async runAcqTask(id: number): Promise<void> {
    const run = this.acqTaskRuns.get(id) ?? { cancelled: false }
    this.acqTaskRuns.set(id, run)
    const task = this.acqTask(id)
    const selection = selectionOf(task.model)
    const warnings: string[] = []
    const candidates: AcqTaskCandidate[] = []
    const pages: ReadPage[] = []
    let answer = ''
    const sources: Array<{ title: string; url: string; snippet: string }> = []
    try {
      await this.acqTaskPatch(id, (row) => {
        row.status = 'RUNNING'
        row.stage = '规划搜索词'
        row.startedAt = nowIso()
      })
      const channelBlock = channelPromptBlock(task.channelKeys)
      const planPrompt = [task.prompt, channelBlock].filter(Boolean).join('\n\n')
      let searchQueries: string[] = []
      try {
        const plan = await this.llm.json({
          system: '你是潜客搜索规划助手，只输出 JSON，不编造公司信息。',
          user: buildSearchPlanPrompt(planPrompt, task.maxResults),
          maxTokens: 800,
          signal: AbortSignal.timeout(60_000),
        }, selection)
        searchQueries = normalizeSearchPlan(plan)
      } catch (error) {
        warnings.push(`搜索词规划失败，改用原始提示词：${error instanceof Error ? error.message : String(error)}`)
      }
      if (!searchQueries.length) searchQueries = [task.prompt.slice(0, 120)]

      // 每个渠道：挂上该渠道的搜索词，按检索方式执行。
      for (const channelRun of task.channels) {
        if (run.cancelled) break
        const channel = acqChannel(channelRun.key)
        if (!channel) continue
        // 内置 Google 渠道没有站点限定，直接用规划出的搜索词。
        const channelQueries = searchQueries.slice(0, 2).map(query => channel.site ? `${query} site:${channel.site}` : query)
        await this.acqTaskPatch(id, (row) => {
          const target = row.channels.find(item => item.key === channelRun.key)
          if (target) {
            target.status = 'RUNNING'
            target.queries = channelQueries
          }
          row.stage = `检索 ${channel.label}`
        })
        const outcome = await this.runAcqChannel(channel.key, channel.label, channel.method, channelQueries, task.maxResults)
        for (const warning of outcome.warnings) warnings.push(`${channel.label}：${warning}`)
        if (outcome.answer && !answer) answer = outcome.answer
        sources.push(...outcome.sources)
        pages.push(...outcome.pages)
        candidates.push(...outcome.candidates)
        await this.acqTaskPatch(id, (row) => {
          const target = row.channels.find(item => item.key === channelRun.key)
          if (target) {
            target.status = outcome.ok ? 'DONE' : 'FAILED'
            target.pagesRead = outcome.pages.length
            target.found = outcome.candidates.length
            target.warning = outcome.warnings.slice(0, 3).join('；')
          }
        })
      }

      if (!run.cancelled) {
        await this.acqTaskPatch(id, (row) => { row.stage = '按提示词整理候选客户' })
        if (pages.length) {
          try {
            const raw = await this.llm.json({
              system: '你是潜客线索整理助手，只输出 JSON，不编造事实。',
              user: buildLeadExtractPrompt(planPrompt, pages.slice(0, 20), task.maxResults),
              maxTokens: 4000,
              signal: AbortSignal.timeout(90_000),
            }, selection)
            const extracted = normalizeExtractedLeads(raw).slice(0, task.maxResults).flatMap((row) => {
              const name = row.name ?? ''
              if (!name) return []
              return [{
                name,
                company: row.company ?? '',
                platform: '',
                profileUrl: row.profileUrl ?? '',
                contact: row.contact ?? '',
                category: row.category ?? '',
                notes: row.notes ?? '',
                sourceUrl: row.profileUrl ?? '',
                channel: '',
              }]
            })
            candidates.push(...extracted)
          } catch (error) {
            warnings.push(`候选整理失败：${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }

      // 去重（名称 + 主页），保留渠道来源。
      const seen = new Set<string>()
      const unique = candidates.filter((item) => {
        const key = `${item.platform}|${item.profileUrl || item.name}`.toLowerCase()
        if (seen.has(key)) return false
        seen.add(key)
        return true
      }).slice(0, task.maxResults)
      const cancelled = run.cancelled
      await this.acqTaskPatch(id, (row) => {
        row.candidates = unique
        row.warnings = warnings
        row.status = cancelled ? 'CANCELLED' : 'DONE'
        row.stage = cancelled ? '已取消' : '已完成'
        row.finishedAt = nowIso()
        for (const channelRun of row.channels) {
          if (channelRun.status === 'PENDING') channelRun.status = cancelled ? 'SKIPPED' : channelRun.status
        }
        if (task.kind === 'GOOGLE_PROSPECT') {
          row.result = {
            query: task.prompt,
            answer,
            sources,
            candidates: unique,
            warning: warnings.join('；'),
            searchQueries,
            pagesRead: pages.length,
            pagesReadSummary: pages.map(page => ({ title: page.title, url: page.url, chars: page.text.length })),
          }
        }
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.acqTaskPatch(id, (row) => {
        row.status = 'FAILED'
        row.stage = '失败'
        row.error = message
        row.warnings = warnings
        row.finishedAt = nowIso()
      })
    } finally {
      this.acqTaskRuns.delete(id)
    }
  }

  /** 单渠道检索：媒体接口直连的渠道走媒体桥，其余走 SerpAPI 搜索并读页。 */
  private async runAcqChannel(
    key: string,
    label: string,
    method: 'media' | 'google',
    queries: string[],
    limit: number,
  ): Promise<{
    ok: boolean
    warnings: string[]
    answer: string
    sources: Array<{ title: string; url: string; snippet: string }>
    pages: ReadPage[]
    candidates: AcqTaskCandidate[]
  }> {
    const warnings: string[] = []
    const sources: Array<{ title: string; url: string; snippet: string }> = []
    const pages: ReadPage[] = []
    const candidates: AcqTaskCandidate[] = []
    let answer = ''
    let ok = true
    const bridge = method === 'media' ? this.mediaBridge() : null
    const mediaCode = method === 'media' ? mediaCodeOf(mediaChannelCode(key)) : ''
    if (bridge && mediaCode) {
      try {
        const reply = await bridge.call('media_search', mediaCode, 'search', { keyword: queries[0] ?? label }, undefined, AbortSignal.timeout(90_000)) as MediaReply | null
        for (const account of accountCandidates(reply ?? {}, mediaCode, limit)) {
          candidates.push({
            name: account.name,
            company: '',
            platform: account.platformLabel,
            profileUrl: account.profileUrl,
            contact: '',
            category: '',
            notes: account.sampleTitle,
            sourceUrl: account.profileUrl,
            channel: key,
          })
        }
      } catch (error) {
        ok = false
        warnings.push(`搜索失败：${error instanceof Error ? error.message : String(error)}`)
      }
    } else {
      if (method === 'media') warnings.push('媒体接口不可用，改用网页搜索')
      const seen = new Set<string>()
      const hits: Array<{ title: string; url: string; snippet: string }> = []
      for (const query of queries) {
        if (hits.length >= limit) break
        try {
          const result = await this.serp.search(query, limit)
          if (!answer) answer = result.answer
          for (const source of result.sources) {
            const url = source.url.trim()
            if (!url || seen.has(url) || hits.length >= limit) continue
            seen.add(url)
            hits.push({ title: source.title, url, snippet: source.snippet })
          }
        } catch (error) {
          if (error instanceof SerpApiError && (error.code === 'SERPAPI_KEY_REQUIRED' || error.code === 'PARAM_INVALID')) throw error
          ok = false
          warnings.push(`搜索「${query}」失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      sources.push(...hits)
      for (const hit of hits.slice(0, Math.min(GOOGLE_PAGES_MAX, limit))) {
        try {
          const page = await this.readGooglePage(hit.url)
          if (!page.text) {
            warnings.push(`读取 ${hit.url}：页面没有可读正文`)
            continue
          }
          pages.push({ title: page.title || hit.title || hit.url, url: hit.url, text: page.text })
        } catch (error) {
          warnings.push(`读取 ${hit.url} 失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    return { ok, warnings, answer, sources, pages, candidates }
  }


  /** AI 打分：意图分 0~100、等级、标签与依据（对齐 acqIntentScoreSchema 的核心字段）。 */
  async scoreAcqLead(id: number, model?: string): Promise<AcqLead> {
    const db = this.store.snapshot()
    const lead = db.acqLeads.find(item => item.id === id)
    if (!lead) throw new Error('线索不存在')
    const evidence = db.acqEvidence.filter(item => item.leadId === id)
    const raw = await this.llm.json({
      system: '你是 B2B 线索分析师，只输出 JSON，不编造线索里没有的事实。',
      user: `线索：${lead.nickname}（${lead.platform}）。主页：${lead.profileUrl}。\n证据：\n${evidence.map(item => `- ${item.url}\n${item.excerpt}`).join('\n') || '（无）'}\n`
        + '只输出 JSON：{"score":0-100,"level":"HOT|WARM|COLD","tags":[""],"reason":"依据≤300字","opening":"一句开场","risk":"风险≤120字"}。',
      maxTokens: 1200,
      signal: AbortSignal.timeout(90_000),
    }, selectionOf(model))
    const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
    const score = Math.max(0, Math.min(100, Math.floor(Number(row.score) || 0)))
    return this.store.mutate((state) => {
      const target = state.acqLeads.find(item => item.id === id)
      if (!target) throw new Error('线索不存在')
      target.intentScore = score
      target.intentLevel = ['HOT', 'WARM', 'COLD'].includes(asText(row.level)) ? asText(row.level) as AcqLead['intentLevel'] : (score >= 75 ? 'HOT' : score >= 45 ? 'WARM' : 'COLD')
      target.intentTags = asStringList(row.tags)
      target.scoreMode = 'llm'
      target.scoreReason = asText(row.reason).slice(0, 1000)
      target.lastSeenAt = nowIso()
      return structuredClone(target)
    })
  }

  /** 创建触达：AI 起草文案并落库为待发送；真正发送由用户在平台确认（半自动）。 */
  async createAcqOutreach(body: Record<string, unknown>, model?: string): Promise<AcqOutreach> {
    const leadId = Number(body.leadId || 0)
    const channel = asText(body.channel) || 'WECHAT'
    const db = this.store.snapshot()
    const lead = db.acqLeads.find(item => item.id === leadId)
    if (!lead) throw new Error('线索不存在')
    const draft = asText(body.text)
    const text = draft || await this.llm.complete({
      system: '你是销售开发代表，写一条自然、不群发感的中文触达消息，不超过 150 字，不编造合作案例。',
      user: `对象：${lead.nickname}（${lead.platform}）。主页：${lead.profileUrl}。渠道：${channel}。目标：${asText(body.goal) || '建立联系'}。只输出消息正文。`,
      maxTokens: 600,
      signal: AbortSignal.timeout(60_000),
    }, selectionOf(model))
    return this.store.mutate((state) => {
      const row: AcqOutreach = {
        id: this.store.nextId(state, 'acqOutreach'), leadId, leadNickname: lead.nickname, platform: lead.platform,
        channel, action: asText(body.action) || 'DM', targetUrl: asText(body.targetUrl).slice(0, 500),
        externalUserId: asText(body.externalUserId).slice(0, 160), draft: text.slice(0, 4000), finalText: text.slice(0, 4000),
        status: 'DRAFT', moderation: '', moderationNote: '', blockedReason: '', scheduledAt: '', sentAt: '',
        receiptStatus: '', receiptRef: '', retryCount: 0, createdBy: 'owner', createdAt: nowIso(),
      }
      state.acqOutreach.push(row)
      return structuredClone(row)
    })
  }

  /** 更新触达状态与回执（用户发送后回写）。 */
  async updateAcqOutreach(body: Record<string, unknown>): Promise<AcqOutreach> {
    const id = Number(body.id || 0)
    return this.store.mutate((db) => {
      const row = db.acqOutreach.find(item => item.id === id)
      if (!row) throw new Error('触达记录不存在')
      const status = asText(body.status)
      if (['DRAFT', 'QUEUED', 'SENDING', 'SENT', 'REPLIED', 'FAILED', 'BLOCKED', 'CANCELLED'].includes(status)) row.status = status as AcqOutreach['status']
      if (body.finalText !== undefined) row.finalText = asText(body.finalText).slice(0, 4000)
      if (body.receiptStatus !== undefined) row.receiptStatus = asText(body.receiptStatus).slice(0, 40)
      if (status === 'SENT') row.sentAt = nowIso()
      const lead = db.acqLeads.find(item => item.id === row.leadId)
      if (lead && status === 'SENT' && lead.status === 'NEW') lead.status = 'CONTACTED'
      if (lead && status === 'REPLIED') lead.status = 'REPLIED'
      return structuredClone(row)
    })
  }

  /** 新建 / 修改销售剧本（对齐 acqPlaybookSchema 的结构）。 */
  async saveAcqPlaybook(body: Record<string, unknown>): Promise<AcqPlaybook> {
    const id = Number(body.id || 0)
    const name = asText(body.name).trim()
    if (!name) throw new Error('请填写剧本名称')
    return this.store.mutate((db) => {
      const now = nowIso()
      const status = ['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(asText(body.status)) ? asText(body.status) as AcqPlaybookStatus : 'DRAFT'
      const persona = body.persona && typeof body.persona === 'object' ? body.persona as Record<string, unknown> : {}
      const boundaries = body.boundaries && typeof body.boundaries === 'object' ? body.boundaries as Record<string, unknown> : {}
      const escalation = body.escalation && typeof body.escalation === 'object' ? body.escalation as Record<string, unknown> : {}
      const shape = {
        goal: asText(body.goal).slice(0, 120),
        persona: {
          alias: asText(persona.alias).slice(0, 60), personality: asText(persona.personality).slice(0, 500),
          canDo: asStringList(persona.canDo), cannotDo: asStringList(persona.cannotDo),
          tone: asText(persona.tone).slice(0, 200), format: asText(persona.format).slice(0, 200),
          maxLinks: Math.max(0, Math.min(5, Math.floor(Number(persona.maxLinks) || 1))),
        },
        boundaries: {
          noPricePromise: boundaries.noPricePromise !== false, noTimelinePromise: boundaries.noTimelinePromise !== false,
          noCompensationPromise: boundaries.noCompensationPromise !== false, noCustomPromise: boundaries.noCustomPromise !== false,
          noFabricatedCases: boundaries.noFabricatedCases !== false, extra: asStringList(boundaries.extra),
        },
        escalation: {
          triggers: asStringList(escalation.triggers), handoffText: asText(escalation.handoffText).slice(0, 300),
          agentUserIds: asStringList(escalation.agentUserIds),
        },
        openers: (Array.isArray(body.openers) ? body.openers : []).slice(0, 20).flatMap((item) => {
          if (!item || typeof item !== 'object') return []
          const row = item as Record<string, unknown>
          return [{ scene: asText(row.scene).slice(0, 60), text: asText(row.text).slice(0, 500) }]
        }),
        objections: (Array.isArray(body.objections) ? body.objections : []).slice(0, 30).flatMap((item) => {
          if (!item || typeof item !== 'object') return []
          const row = item as Record<string, unknown>
          const topic = asText(row.topic).slice(0, 60)
          if (!topic) return []
          return [{
            topic,
            acknowledge: asText(row.acknowledge).slice(0, 300),
            conclusion: asText(row.conclusion).slice(0, 300),
            evidence: asText(row.evidence).slice(0, 300),
            nextStep: asText(row.nextStep).slice(0, 300),
          }]
        }),
        status,
      }
      if (id) {
        const row = db.acqPlaybooks.find(item => item.id === id)
        if (!row) throw new Error('销售剧本不存在')
        Object.assign(row, shape, { updatedAt: now })
        if (status === 'PUBLISHED') row.currentVersion += 1
        return structuredClone(row)
      }
      const row: AcqPlaybook = {
        id: this.store.nextId(db, 'acqPlaybooks'), name: name.slice(0, 80), ...shape,
        currentVersion: status === 'PUBLISHED' ? 1 : 0, createdAt: now, updatedAt: now,
      }
      db.acqPlaybooks.push(row)
      return structuredClone(row)
    })
  }

  async removeAcqPlaybook(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.acqPlaybooks.some(item => item.id === id)) throw new Error('销售剧本不存在')
      db.acqPlaybooks = db.acqPlaybooks.filter(item => item.id !== id)
      return { id }
    })
  }

  /** 客户档案：把线索转成可跟进档案并写事件流（对齐 acqProfileSchema）。 */
  async promoteAcqLead(body: Record<string, unknown>): Promise<AcqProfile> {
    const leadId = Number(body.leadId || 0)
    return this.store.mutate((db) => {
      const lead = db.acqLeads.find(item => item.id === leadId)
      if (!lead) throw new Error('线索不存在')
      const now = nowIso()
      const row: AcqProfile = {
        id: this.store.nextId(db, 'acqProfiles'), crmLeadId: 0,
        channelPeerKey: `${lead.platform}:${String(lead.platformUserId || lead.id)}`,
        displayName: asText(body.displayName).slice(0, 120) || lead.nickname,
        businessStatus: 'NEW', purpose: asText(body.purpose).slice(0, 200), source: lead.platform,
        budget: '', timeline: '', decisionRole: asText(body.decisionRole).slice(0, 40),
        objections: [], tags: lead.intentTags.slice(), healthScore: lead.intentScore, ownerUserId: asText(body.ownerId).slice(0, 64),
        nextActionAt: '', lastContactAt: now, createdAt: now, updatedAt: now, events: [], followUps: [],
      }
      db.acqProfiles.push(row)
      db.acqProfileEvents.push({ id: this.store.nextId(db, 'acqProfileEvents'), profileId: row.id, kind: 'PROMOTED', refId: lead.id, summary: `由线索「${lead.nickname}」转化`, createdAt: now })
      lead.status = 'CONVERTED'
      return structuredClone({ ...row, events: db.acqProfileEvents.filter(event => event.profileId === row.id) })
    })
  }

  /** 更新客户档案（对齐 updateAcqProfileBodySchema 的字段）。 */
  async updateAcqProfile(body: Record<string, unknown>): Promise<AcqProfile> {
    const id = Number(body.id || 0)
    return this.store.mutate((db) => {
      const row = db.acqProfiles.find(item => item.id === id)
      if (!row) throw new Error('客户档案不存在')
      for (const key of ['displayName', 'purpose', 'source', 'budget', 'timeline', 'decisionRole', 'ownerUserId'] as const) {
        if (body[key] !== undefined) (row as unknown as Record<string, unknown>)[key] = asText(body[key]).slice(0, 200)
      }
      const status = asText(body.businessStatus)
      if (['NEW', 'ENGAGED', 'INTENT', 'WON', 'LOST'].includes(status)) row.businessStatus = status as AcqProfile['businessStatus']
      if (body.objections !== undefined) row.objections = asStringList(body.objections)
      if (body.tags !== undefined) row.tags = asStringList(body.tags)
      row.updatedAt = nowIso()
      return structuredClone({ ...row, events: db.acqProfileEvents.filter(event => event.profileId === row.id) })
    })
  }

  /** 新建跟进计划（对齐 createAcqFollowUpBodySchema）。 */
  async createAcqFollowUp(body: Record<string, unknown>): Promise<AcqFollowUp> {
    const profileId = Number(body.profileId || 0)
    const reason = asText(body.reason).trim()
    if (!reason) throw new Error('请填写跟进原因')
    return this.store.mutate((db) => {
      const profile = db.acqProfiles.find(item => item.id === profileId)
      if (!profile) throw new Error('客户档案不存在')
      const row: AcqFollowUp = {
        id: this.store.nextId(db, 'acqFollowUps'), profileId, profileName: profile.displayName,
        channelPeerKey: profile.channelPeerKey, externalUserId: '', channel: asText(body.channel) || 'XHS_DM',
        accountId: asText(body.accountId).slice(0, 80), followUpAt: asText(body.followUpAt) || nowIso(),
        reason: reason.slice(0, 300), contextSummary: asText(body.contextSummary).slice(0, 4000),
        status: 'PENDING', sentText: '', retryCount: 0, completedAt: '', createdAt: nowIso(),
      }
      db.acqFollowUps.push(row)
      return structuredClone(row)
    })
  }

  /** 更新跟进状态（发送/完成/取消）。 */
  async updateAcqFollowUp(body: Record<string, unknown>): Promise<AcqFollowUp> {
    const id = Number(body.id || 0)
    return this.store.mutate((db) => {
      const row = db.acqFollowUps.find(item => item.id === id)
      if (!row) throw new Error('跟进计划不存在')
      const status = asText(body.status)
      if (['PENDING', 'SENT', 'FAILED', 'DONE', 'CANCELLED'].includes(status)) {
        row.status = status as AcqFollowUp['status']
        if (status === 'DONE' || status === 'CANCELLED') row.completedAt = nowIso()
      }
      if (body.sentText !== undefined) row.sentText = asText(body.sentText).slice(0, 4000)
      return structuredClone(row)
    })
  }

  /** 质检：对一段触达/对话文本按销售剧本做规则 + AI 评分（对齐 acqQcReviewSchema）。 */
  async runAcqQc(body: Record<string, unknown>): Promise<AcqQcReview> {
    const text = asText(body.text).trim()
    if (!text) throw new Error('请粘贴要质检的对话或文案')
    const playbookId = Number(body.playbookId || 0)
    const db = this.store.snapshot()
    const playbook = db.acqPlaybooks.find(item => item.id === playbookId)
    const raw = await this.llm.json({
      system: '你是销售质检员，只输出 JSON，按给定标准打分，不编造原文没有的内容。',
      user: `质检标准：${playbook ? playbook.name + ' / ' + playbook.goal : '通用专业销售标准'}。\n待质检文本：\n${text.slice(0, 4000)}\n`
        + '只输出 JSON：{"score":0-100,"dimensions":[{"key":"","name":"","score":0-20,"note":""}],"issues":[{"dimension":"","quote":"","problem":"","rewrite":""}],"suggestions":[""]}。维度含专业度、合规、推进力。',
      maxTokens: 1500,
      signal: AbortSignal.timeout(90_000),
    }, selectionOf(body.model))
    const row = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
    return this.store.mutate((state) => {
      const review: AcqQcReview = {
        id: this.store.nextId(state, 'acqQcReviews'), conversationId: Number(body.conversationId || 0), agentUserId: 'owner',
        playbookId, score: Math.max(0, Math.min(100, Math.floor(Number(row.score) || 0))),
        dimensions: (Array.isArray(row.dimensions) ? row.dimensions : []).slice(0, 10).flatMap((item) => {
          if (!item || typeof item !== 'object') return []
          const dim = item as Record<string, unknown>
          return [{
            key: asText(dim.key).slice(0, 40),
            name: asText(dim.name).slice(0, 40),
            score: Math.max(0, Math.min(20, Math.floor(Number(dim.score) || 0))),
            note: asText(dim.note).slice(0, 300),
          }]
        }),
        issues: (Array.isArray(row.issues) ? row.issues : []).slice(0, 20).flatMap((item) => {
          if (!item || typeof item !== 'object') return []
          const issue = item as Record<string, unknown>
          return [{
            dimension: asText(issue.dimension).slice(0, 40),
            quote: asText(issue.quote).slice(0, 300),
            problem: asText(issue.problem).slice(0, 300),
            rewrite: asText(issue.rewrite).slice(0, 300),
          }]
        }),
        suggestions: asStringList(row.suggestions), mode: 'llm', createdAt: nowIso(),
      }
      state.acqQcReviews.push(review)
      return structuredClone(review)
    })
  }

  // ---------- SEO 优化（字段对齐平台 packages/contracts/src/seo.ts） ----------

  private seoRecovered = false
  async seoState(): Promise<unknown> {
    if (!this.seoRecovered) {
      this.seoRecovered = true
      const current = this.store.snapshot()
      if (current.seoAudits.some(row => row.status === 'RUNNING')) {
        await this.store.mutate((state) => {
          for (const row of state.seoAudits) {
            if (row.status !== 'RUNNING') continue
            row.status = 'FAILED'
            row.errorCode = 'AUDIT_INTERRUPTED'
            row.finishedAt = nowIso()
          }
        })
      }
    }
    const db = this.store.snapshot()
    const project = db.seoProjects.slice().sort((a, b) => b.id - a.id)[0] ?? null
    const projectKeywords = project ? db.seoKeywords.filter(row => row.projectId === project.id) : []
    const trackers = project ? db.seoTrackers.filter(row => row.projectId === project.id) : []
    const audits = project ? db.seoAudits.filter(row => row.projectId === project.id) : []
    const lastAudit = audits.slice().sort((a, b) => b.id - a.id)[0] ?? null
    return {
      projects: db.seoProjects,
      project,
      overview: project ? this.seoOverview(project, projectKeywords, trackers, audits, lastAudit) : null,
      audits,
      pages: lastAudit ? db.seoAuditPages.filter(row => row.auditId === lastAudit.id) : [],
      issues: lastAudit ? db.seoAuditIssues.filter(row => row.auditId === lastAudit.id) : [],
      keywords: projectKeywords,
      clusters: project ? db.seoClusters.filter(row => row.projectId === project.id) : [],
      trackers,
      rankKeywords: trackers.length ? db.seoRankKeywords.filter(row => trackers.some(tracker => tracker.id === row.trackerId)) : [],
      snapshots: trackers.length ? db.seoRankSnapshots.slice(-100) : [],
      prospects: project ? db.seoLinkProspects.filter(row => row.projectId === project.id) : [],
      programmaticRuns: project ? db.seoProgrammaticRuns.filter(row => row.projectId === project.id) : [],
      programmaticPages: db.seoProgrammaticPages,
      indexnow: db.seoIndexnowSubmissions.slice(-20),
      baidu: db.seoBaiduSubmissions.slice(-20),
      reports: db.seoReports.slice().sort((a, b) => b.id - a.id),
      meta: {
        views: [...SEO_VIEWS],
        severities: SEO_SEVERITIES.map(value => ({ value, label: SEO_SEVERITY_LABELS[value] })),
        devices: SEO_DEVICES.map(value => ({ value, label: SEO_DEVICE_LABELS[value] })),
        frequencies: SEO_FREQUENCIES.map(value => ({ value, label: SEO_FREQUENCY_LABELS[value] })),
        keywordSources: SEO_KEYWORD_SOURCES.map(value => ({ value, label: SEO_KEYWORD_SOURCE_LABELS[value] })),
        keyPageRoles: SEO_KEY_PAGE_ROLES.map(value => ({ value, label: SEO_KEY_PAGE_ROLE_LABELS[value] })),
        prospectStatuses: SEO_PROSPECT_STATUSES.map(value => ({ value, label: SEO_PROSPECT_STATUS_LABELS[value] })),
        schemaTypes: SEO_SCHEMA_TYPES.map(value => ({ value, label: SEO_SCHEMA_TYPE_LABELS[value] })),
        provider: await this.credentialStatus(DATAFORSEO_LOGIN_REF),
      },
    }
  }

  private seoOverview(
    project: SeoProject,
    keywords: SeoKeyword[],
    trackers: SeoRankTracker[],
    audits: SeoAudit[],
    lastAudit: SeoAudit | null,
  ): unknown {
    const setup = [
      { key: 'project', label: '创建项目', done: true },
      { key: 'provider', label: '配置 DataForSEO Key', done: false },
      { key: 'keyword', label: '研究关键词', done: keywords.length > 0 },
      { key: 'rank', label: '创建排名跟踪', done: trackers.length > 0 },
      { key: 'audit', label: '运行站点体检', done: audits.length > 0 },
    ]
    return {
      project,
      healthScore: lastAudit?.healthScore ?? null,
      keywordCount: keywords.length,
      trackerCount: trackers.length,
      auditCount: audits.length,
      backlinkTotal: null,
      referringDomains: null,
      geoMentionRate: null,
      ga4Sessions: null,
      rankTrend: trackers.map(tracker => ({ date: tracker.createdAt.slice(0, 10), avgPosition: tracker.lastPosition })),
      setup,
      providerConnected: false,
      googleConnected: false,
    }
  }

  /** 新建 / 修改 SEO 项目：对齐平台 saveSeoProjectBodySchema。 */
  async saveSeoProject(body: Record<string, unknown>): Promise<SeoProject> {
    const id = Number(body.id || 0)
    const domain = asText(body.domain).trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase()
    if (domain.length < 3) throw new Error('请填写有效域名')
    const keyPages = (Array.isArray(body.keyPages) ? body.keyPages : []).flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const row = item as Record<string, unknown>
      const url = asText(row.url).trim()
      if (!url) return []
      const role = SEO_KEY_PAGE_ROLES.includes(asText(row.role) as never) ? asText(row.role) : 'OTHER'
      return [{ url: url.slice(0, 500), role: role as SeoProject['keyPages'][number]['role'] }]
    }).slice(0, 50)
    return this.store.mutate((db) => {
      const now = nowIso()
      if (id) {
        const row = db.seoProjects.find(item => item.id === id)
        if (!row) throw new Error('SEO 项目不存在')
        row.domain = domain.slice(0, 200)
        row.brandName = asText(body.brandName).slice(0, 80)
        row.locationCode = Math.max(0, Math.floor(Number(body.locationCode) || 2840))
        row.languageCode = (asText(body.languageCode) || 'en').slice(0, 12)
        row.competitors = asStringList(body.competitors).slice(0, 20)
        row.keyPages = keyPages
        row.note = asText(body.note).slice(0, 500)
        row.updatedAt = now
        return structuredClone(row)
      }
      const row: SeoProject = {
        id: this.store.nextId(db, 'seoProjects'),
        domain: domain.slice(0, 200),
        brandName: asText(body.brandName).slice(0, 80),
        locationCode: Math.max(0, Math.floor(Number(body.locationCode) || 2840)),
        languageCode: (asText(body.languageCode) || 'en').slice(0, 12),
        competitors: asStringList(body.competitors).slice(0, 20),
        keyPages,
        note: asText(body.note).slice(0, 500),
        createdAt: now,
        updatedAt: now,
      }
      db.seoProjects.push(row)
      return structuredClone(row)
    })
  }

  async removeSeoProject(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.seoProjects.some(item => item.id === id)) throw new Error('SEO 项目不存在')
      const auditIds = db.seoAudits.filter(row => row.projectId === id).map(row => row.id)
      db.seoProjects = db.seoProjects.filter(row => row.id !== id)
      db.seoAudits = db.seoAudits.filter(row => row.projectId !== id)
      db.seoAuditPages = db.seoAuditPages.filter(row => !auditIds.includes(row.auditId))
      db.seoAuditIssues = db.seoAuditIssues.filter(row => !auditIds.includes(row.auditId))
      db.seoKeywords = db.seoKeywords.filter(row => row.projectId !== id)
      db.seoClusters = db.seoClusters.filter(row => row.projectId !== id)
      const trackerIds = db.seoTrackers.filter(row => row.projectId === id).map(row => row.id)
      db.seoTrackers = db.seoTrackers.filter(row => row.projectId !== id)
      db.seoRankKeywords = db.seoRankKeywords.filter(row => !trackerIds.includes(row.trackerId))
      db.seoLinkProspects = db.seoLinkProspects.filter(row => row.projectId !== id)
      db.seoProgrammaticRuns = db.seoProgrammaticRuns.filter(row => row.projectId !== id)
      return { id }
    })
  }

  /**
   * 站点体检：从起始地址同源广度爬取（免费层），逐页解析字段与问题。
   * 只抓同域 http(s) 页面，遵守 maxPages；不做任何付费接口调用。
   * @param body - projectId、startUrl（可选，默认站点首页）、maxPages。
   * @returns 完成的体检记录及页面与问题数。
   */
  async runSeoAudit(body: Record<string, unknown>): Promise<SeoAudit> {
    const db = this.store.snapshot()
    const projectId = Number(body.projectId || 0)
    const project = db.seoProjects.find(item => item.id === projectId)
    if (!project) throw new Error('请先创建 SEO 项目')
    const startUrl = this.normalizeHttpUrl(asText(body.startUrl).trim() || `https://${project.domain}/`)
    const maxPages = Math.max(1, Math.min(SEO_AUDIT_MAX_PAGES, Math.floor(Number(body.maxPages) || SEO_AUDIT_DEFAULT_PAGES)))
    const auditId = await this.store.mutate((state) => {
      const id = this.store.nextId(state, 'seoAudits')
      state.seoAudits.push({
        id, projectId, startUrl, maxPages, status: 'RUNNING', phase: '抓取中',
        healthScore: null, pageCount: 0, issueCount: 0, criticalCount: 0, warningCount: 0,
        errorCode: '', createdAt: nowIso(), finishedAt: null,
      })
      return id
    })
    const queue = [startUrl]
    const seen = new Set<string>()
    const pages: SeoPageFetch[] = []
    while (queue.length && pages.length < maxPages) {
      const url = queue.shift() as string
      if (seen.has(url)) continue
      seen.add(url)
      const fetched = await this.fetchSeoPage(url)
      pages.push(fetched.page)
      for (const link of fetched.links) {
        if (!seen.has(link) && queue.length + pages.length < maxPages * 4) queue.push(link)
      }
    }
    return this.store.mutate((state) => {
      const audit = state.seoAudits.find(item => item.id === auditId)
      if (!audit) throw new Error('体检记录已丢失')
      const seenTitles = new Map<string, string>()
      const allIssues: SeoSeverity[] = []
      for (const page of pages) {
        const pageId = this.store.nextId(state, 'seoAuditPages')
        state.seoAuditPages.push({
          id: pageId, auditId, url: page.url, fetchStatus: page.fetchStatus, title: page.title,
          metaDescription: page.metaDescription, canonical: page.canonical, h1: page.h1,
          wordCount: page.wordCount, imageCount: page.imageCount, imagesMissingAlt: page.imagesMissingAlt,
          internalLinks: page.internalLinks, externalLinks: page.externalLinks, hasJsonLd: page.hasJsonLd,
          bytes: page.bytes, blockingScripts: page.blockingScripts, inSitemap: false,
        })
        for (const issue of seoIssuesOf(page, seenTitles)) {
          allIssues.push(issue.severity)
          state.seoAuditIssues.push({
            id: this.store.nextId(state, 'seoAuditIssues'), auditId, pageId, url: page.url,
            type: issue.type, typeLabel: SEO_ISSUE_LABELS[issue.type] || issue.type,
            severity: issue.severity, detail: issue.detail, fixHint: issue.fixHint,
          })
        }
      }
      audit.status = 'DONE'
      audit.phase = '完成'
      audit.healthScore = seoHealthScore(allIssues.map(severity => ({ severity })))
      audit.pageCount = pages.length
      audit.issueCount = allIssues.length
      audit.criticalCount = allIssues.filter(item => item === 'CRITICAL').length
      audit.warningCount = allIssues.filter(item => item === 'WARNING').length
      audit.finishedAt = nowIso()
      return structuredClone(audit)
    })
  }

  /** 批量保存关键词（人工/导入/AI 结果都走这里）：按关键词去重。 */
  async saveSeoKeywords(body: Record<string, unknown>): Promise<SeoKeyword[]> {
    const projectId = Number(body.projectId || 0)
    const rows = Array.isArray(body.keywords) ? body.keywords : []
    if (!rows.length) throw new Error('没有可保存的关键词')
    return this.store.mutate((db) => {
      if (!db.seoProjects.some(item => item.id === projectId)) throw new Error('SEO 项目不存在')
      const saved: SeoKeyword[] = []
      for (const raw of rows.slice(0, 500)) {
        if (!raw || typeof raw !== 'object') continue
        const row = raw as Record<string, unknown>
        const keyword = asText(row.keyword).trim().slice(0, 120)
        if (!keyword) continue
        if (db.seoKeywords.some(item => item.projectId === projectId && item.keyword.toLowerCase() === keyword.toLowerCase())) continue
        const source = SEO_KEYWORD_SOURCES.includes(asText(row.source) as never) ? asText(row.source) : 'AI'
        const num = (value: unknown): number | null => (value === undefined || value === null || value === '' ? null : Math.max(0, Math.round(Number(value) || 0)))
        const created: SeoKeyword = {
          id: this.store.nextId(db, 'seoKeywords'),
          projectId,
          keyword,
          tags: asStringList(row.tags),
          clusterId: null,
          volume: num(row.volume),
          cpc: num(row.cpc),
          difficulty: num(row.difficulty),
          intent: asText(row.intent) || classifyIntent(keyword),
          source: source as SeoKeyword['source'],
          metricsAt: row.volume !== undefined ? nowIso() : null,
          createdAt: nowIso(),
        }
        db.seoKeywords.push(created)
        saved.push(structuredClone(created))
      }
      return saved
    })
  }

  /** AI 扩展关键词：只产出关键词候选，搜索量等指标留空（需要 DataForSEO Key）。 */
  async researchSeoKeywords(body: Record<string, unknown>): Promise<SeoKeyword[]> {
    const seed = asText(body.seed).trim()
    if (!seed) throw new Error('请填写种子关键词')
    const projectId = Number(body.projectId || 0)
    const region = asText(body.region) || '中文'
    const raw = await this.llm.json({
      system: '你是 SEO 关键词研究员，只输出 JSON，不编造搜索量等指标。',
      user: `围绕种子关键词「${seed}」面向${region}用户扩展长尾关键词。只输出 JSON 数组，每项：{"keyword":"关键词","intent":"informational|transactional|navigational|commercial"}，共 15~25 个，去重、不要解释。`,
      maxTokens: 1500,
      signal: AbortSignal.timeout(90_000),
    }, selectionOf(body.model))
    const list = Array.isArray(raw) ? raw : []
    const keywords = list.flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const row = item as Record<string, unknown>
      const keyword = asText(row.keyword).trim()
      if (!keyword) return []
      return [{ keyword, intent: asText(row.intent) || classifyIntent(keyword), source: 'AI' }]
    })
    if (!keywords.length) throw new Error('模型没有返回可用的关键词')
    return this.saveSeoKeywords({ projectId, keywords })
  }

  /** 关键词聚类：按意图分组并落库（覆盖该项目的旧聚类）。 */
  async clusterSeoKeywords(projectId: number): Promise<SeoKeywordCluster[]> {
    return this.store.mutate((db) => {
      if (!db.seoProjects.some(item => item.id === projectId)) throw new Error('SEO 项目不存在')
      const rows = db.seoKeywords.filter(item => item.projectId === projectId)
      if (!rows.length) throw new Error('还没有关键词可聚类')
      db.seoClusters = db.seoClusters.filter(item => item.projectId !== projectId)
      for (const row of rows) row.clusterId = null
      const clusterSource = rows.map(row => ({ keyword: row.keyword, intent: row.intent }))
      const clusters: SeoKeywordCluster[] = clusterKeywords(clusterSource).map((group) => {
        const created: SeoKeywordCluster = {
          id: this.store.nextId(db, 'seoClusters'), projectId, name: group.name, intent: group.intent,
          mappedPageUrl: '', keywordCount: group.keywords.length,
        }
        db.seoClusters.push(created)
        for (const row of rows) {
          if (group.keywords.includes(row.keyword)) row.clusterId = created.id
        }
        return created
      })
      return clusters.map(item => structuredClone(item))
    })
  }

  async removeSeoKeyword(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.seoKeywords.some(item => item.id === id)) throw new Error('关键词不存在')
      db.seoKeywords = db.seoKeywords.filter(item => item.id !== id)
      return { id }
    })
  }

  /** 新建 / 修改排名跟踪器（对齐平台 seoRankTrackerSchema）。 */
  async saveSeoRankTracker(body: Record<string, unknown>): Promise<SeoRankTracker> {
    const id = Number(body.id || 0)
    const projectId = Number(body.projectId || 0)
    return this.store.mutate((db) => {
      const project = db.seoProjects.find(item => item.id === projectId)
      if (!project) throw new Error('SEO 项目不存在')
      const now = nowIso()
      const device = SEO_DEVICES.includes(asText(body.device) as never) ? asText(body.device) : 'DESKTOP'
      const frequency = SEO_FREQUENCIES.includes(asText(body.frequency) as never) ? asText(body.frequency) : 'WEEKLY'
      if (id) {
        const row = db.seoTrackers.find(item => item.id === id)
        if (!row) throw new Error('排名跟踪器不存在')
        row.domain = project.domain
        row.locationCode = project.locationCode
        row.languageCode = project.languageCode
        row.device = device as SeoRankTracker['device']
        row.depth = Math.max(10, Math.min(100, Math.floor(Number(body.depth) || 20)))
        row.frequency = frequency as SeoRankTracker['frequency']
        row.enabled = body.enabled !== false
        return structuredClone(row)
      }
      const row: SeoRankTracker = {
        id: this.store.nextId(db, 'seoTrackers'), projectId, domain: project.domain,
        locationCode: project.locationCode, languageCode: project.languageCode,
        device: device as SeoRankTracker['device'], depth: Math.max(10, Math.min(100, Math.floor(Number(body.depth) || 20))),
        frequency: frequency as SeoRankTracker['frequency'], reads: 0, nextRunAt: null, enabled: body.enabled !== false,
        keywordCount: 0, lastPosition: null, createdAt: now,
      }
      db.seoTrackers.push(row)
      return structuredClone(row)
    })
  }

  async addSeoRankKeywords(body: Record<string, unknown>): Promise<SeoRankKeyword[]> {
    const trackerId = Number(body.trackerId || 0)
    const keywords = asStringList(body.keywords)
    if (!keywords.length) throw new Error('请填写要跟踪的关键词')
    return this.store.mutate((db) => {
      const tracker = db.seoTrackers.find(item => item.id === trackerId)
      if (!tracker) throw new Error('排名跟踪器不存在')
      const saved: SeoRankKeyword[] = []
      for (const keyword of keywords.slice(0, 100)) {
        if (db.seoRankKeywords.some(item => item.trackerId === trackerId && item.keyword === keyword)) continue
        const row: SeoRankKeyword = { id: this.store.nextId(db, 'seoRankKeywords'), trackerId, keyword, pinned: false, lastPosition: null }
        db.seoRankKeywords.push(row)
        saved.push(structuredClone(row))
      }
      tracker.keywordCount = db.seoRankKeywords.filter(item => item.trackerId === trackerId).length
      return saved
    })
  }

  /**
   * 运行一次排名检查：用 SerpAPI（已配置 Key 时）查每个关键词的位置；
   * 没 Key 时如实报错，不伪造名次。
   */
  async runSeoRankCheck(body: Record<string, unknown>): Promise<unknown> {
    const trackerId = Number(body.trackerId || 0)
    const db = this.store.snapshot()
    const tracker = db.seoTrackers.find(item => item.id === trackerId)
    if (!tracker) throw new Error('排名跟踪器不存在')
    const keywords = db.seoRankKeywords.filter(item => item.trackerId === trackerId)
    if (!keywords.length) throw new Error('请先添加要跟踪的关键词')
    const snapshots: Array<{ keyword: string; device: string; position: number | null; url: string; checkedAt: string }> = []
    for (const row of keywords.slice(0, 50)) {
      const result = await this.serp.search(`${row.keyword} site:${tracker.domain}`, tracker.depth)
      const hit = result.sources.find(source => source.url.includes(tracker.domain))
      snapshots.push({
        keyword: row.keyword, device: tracker.device,
        position: hit ? result.sources.indexOf(hit) + 1 : null,
        url: hit ? hit.url : '', checkedAt: nowIso(),
      })
    }
    return this.store.mutate((state) => {
      const target = state.seoTrackers.find(item => item.id === trackerId)
      if (!target) throw new Error('排名跟踪器不存在')
      const withRank = snapshots.filter(item => item.position !== null)
      target.lastPosition = withRank.length
        ? Math.round(withRank.reduce((sum, item) => sum + (item.position ?? 0), 0) / withRank.length * 10) / 10
        : null
      target.reads += snapshots.length
      target.nextRunAt = null
      state.seoRankSnapshots.push(...snapshots)
      for (const snap of snapshots) {
        const keywordRow = state.seoRankKeywords.find(item => item.keyword === snap.keyword && item.trackerId === trackerId)
        if (keywordRow) keywordRow.lastPosition = snap.position
      }
      return structuredClone({ tracker: target, snapshots })
    })
  }

  /** 用 DataForSEO 补关键词指标（搜索量/CPC/难度）；没有 Key 时明确报错。 */
  async refreshSeoKeywordMetrics(body: Record<string, unknown>): Promise<number> {
    const projectId = Number(body.projectId || 0)
    const db = this.store.snapshot()
    const project = db.seoProjects.find(item => item.id === projectId)
    if (!project) throw new Error('SEO 项目不存在')
    const keywords = db.seoKeywords.filter(item => item.projectId === projectId)
    if (!keywords.length) throw new Error('还没有关键词')
    const rows = await this.dataforseo.keywordOverview(keywords.map(item => item.keyword), project.locationCode, project.languageCode)
    return this.store.mutate((state) => {
      let updated = 0
      for (const row of rows) {
        const target = state.seoKeywords.find(item => item.projectId === projectId && item.keyword === row.keyword)
        if (!target) continue
        target.volume = row.volume
        target.cpc = row.cpc
        target.difficulty = row.difficulty
        target.source = 'DATAFORSEO'
        target.metricsAt = nowIso()
        updated += 1
      }
      return updated
    })
  }

  /** 外链概览：需要 DataForSEO（付费）；无 Key 时返回不可用而不是 0。 */
  seoBacklinks(projectId: number): unknown {
    const project = this.store.snapshot().seoProjects.find(item => item.id === projectId)
    if (!project) throw new Error('SEO 项目不存在')
    return { available: false, totalBacklinks: 0, referringDomains: 0, followLinks: 0, nofollowLinks: 0, anchors: [], queriedAt: null, note: '外链数据需要 DataForSEO 凭据；配置后再查询。' }
  }

  /** 竞品概览：本地用自有抓取对比我方与竞品首页的页面字段；AI 分析需要宿主模型。 */
  async seoCompetitors(body: Record<string, unknown>): Promise<unknown> {
    const projectId = Number(body.projectId || 0)
    const project = this.store.snapshot().seoProjects.find(item => item.id === projectId)
    if (!project) throw new Error('SEO 项目不存在')
    const domains = [project.domain, ...project.competitors].slice(0, 6)
    const pages: SeoCompetitorPage[] = []
    for (const domain of domains) {
      const url = `https://${domain.replace(/^https?:\/\//, '')}/`
      const { page } = await this.fetchSeoPage(url)
      pages.push({
        domain,
        url,
        title: page.title,
        wordCount: page.wordCount,
        h1: page.h1.length,
        hasJsonLd: page.hasJsonLd,
        internalLinks: page.internalLinks,
        images: page.imageCount,
      })
    }
    const mine = pages[0] ?? { domain: project.domain, url: '', title: '', wordCount: 0, h1: 0, hasJsonLd: false, internalLinks: 0, images: 0 }
    const theirs = pages.slice(1)
    let aiFailure = ''
    const aiAnalysis = theirs.length
      ? await this.llm.complete({
        system: '你是 SEO 竞品分析师，用中文给出简短、可执行的对比结论，不编造数据。',
        user: `我方 ${mine.domain}：标题「${mine.title}」，正文约 ${mine.wordCount} 词，H1 ${mine.h1} 个，内链 ${mine.internalLinks}，图片 ${mine.images}。\n`
          + theirs.map(item => `竞品 ${item.domain}：标题「${item.title}」，正文约 ${item.wordCount} 词，H1 ${item.h1} 个，内链 ${item.internalLinks}，图片 ${item.images}`).join('\n')
          + '\n请对比内容深度与结构差异，给出 3~5 条改进建议。',
        maxTokens: 1200,
        signal: AbortSignal.timeout(90_000),
      }, selectionOf(body.model)).catch((error: unknown) => {
        aiFailure = error instanceof Error ? error.message : String(error)
        return ''
      })
      : '还没有竞品域名：先到项目设置里填竞品。'
    return {
      available: true,
      domain: project.domain,
      organicKeywords: 0,
      organicTraffic: 0,
      backlinks: 0,
      referringDomains: 0,
      rankedKeywords: [],
      overlap: [],
      pages,
      aiAnalysis,
      // AI 对比失败不丢弃已抓到的页面数据，但要把失败原因带回面板，而不是伪装成没有结论。
      aiAnalysisError: aiAnalysis ? '' : aiFailure,
    }
  }

  /** 外链机会库：手动登记 + AI 外联角度。 */
  async saveSeoProspect(body: Record<string, unknown>): Promise<SeoLinkProspect> {
    const projectId = Number(body.projectId || 0)
    const url = this.normalizeHttpUrl(asText(body.url))
    return this.store.mutate((db) => {
      if (!db.seoProjects.some(item => item.id === projectId)) throw new Error('SEO 项目不存在')
      const row: SeoLinkProspect = {
        id: this.store.nextId(db, 'seoLinkProspects'), projectId,
        domain: asText(body.domain).slice(0, 200) || new URL(url).hostname,
        url, sourceQuery: asText(body.sourceQuery).slice(0, 200),
        contactEmail: asText(body.contactEmail).slice(0, 200), contactUrl: asText(body.contactUrl).slice(0, 500),
        outreachAngle: asText(body.outreachAngle).slice(0, 500), status: 'NEW', draftArtifactId: null,
        note: asText(body.note).slice(0, 500), createdAt: nowIso(),
      }
      db.seoLinkProspects.push(row)
      return structuredClone(row)
    })
  }

  async updateSeoProspect(body: Record<string, unknown>): Promise<SeoLinkProspect> {
    const id = Number(body.id || 0)
    const status = asText(body.status)
    return this.store.mutate((db) => {
      const row = db.seoLinkProspects.find(item => item.id === id)
      if (!row) throw new Error('外链机会不存在')
      if (SEO_PROSPECT_STATUSES.includes(status as never)) row.status = status
      if (body.note !== undefined) row.note = asText(body.note).slice(0, 500)
      return structuredClone(row)
    })
  }

  async removeSeoProspect(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.seoLinkProspects.some(item => item.id === id)) throw new Error('外链机会不存在')
      db.seoLinkProspects = db.seoLinkProspects.filter(item => item.id !== id)
      return { id }
    })
  }

  /** 程序化页面：先用 AI 批量生成标题/描述/正文，落库为可导出的页面清单。 */
  async generateSeoProgrammatic(body: Record<string, unknown>): Promise<SeoProgrammaticRun> {
    const projectId = Number(body.projectId || 0)
    const pattern = asText(body.keywordPattern).trim() || '{keyword}'
    const keywords = asStringList(body.keywords).slice(0, 50)
    if (!keywords.length) throw new Error('请填写要生成的变量或关键词')
    const db = this.store.snapshot()
    const project = db.seoProjects.find(item => item.id === projectId)
    if (!project) throw new Error('SEO 项目不存在')
    const raw = await this.llm.json({
      system: '你是 SEO 内容策划，只输出 JSON 数组，不编造事实。',
      user: `站点主题「${project.brandName || project.domain}」，关键词：${keywords.join('、')}。为每个关键词生成一个落地页：`
        + '只输出 JSON 数组，每项 {"slug":"英文短横线路径","title":"页面标题","metaDescription":"120~160字","body":"2~3 段简短正文(markdown)","jsonLd":"可选"}。',
      maxTokens: 4000,
      signal: AbortSignal.timeout(180_000),
    }, selectionOf(body.model))
    const pages = (Array.isArray(raw) ? raw : []).flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const row = item as Record<string, unknown>
      const slug = asText(row.slug).trim() || asText(row.title).trim().toLowerCase().replace(/\s+/g, '-')
      if (!slug) return []
      return [{
        slug, title: asText(row.title).slice(0, 200), metaDescription: asText(row.metaDescription).slice(0, 300),
        body: asText(row.body), jsonLd: asText(row.jsonLd),
      }]
    })
    if (!pages.length) throw new Error('模型没有返回可用的页面')
    return this.store.mutate((state) => {
      const run: SeoProgrammaticRun = {
        id: this.store.nextId(state, 'seoProgrammaticRuns'), projectId, tableId: 0, tableName: pattern,
        keywordPattern: pattern.slice(0, 200), rowCount: pages.length, status: 'DONE', createdAt: nowIso(),
      }
      state.seoProgrammaticRuns.push(run)
      for (const page of pages) {
        state.seoProgrammaticPages.push({ id: this.store.nextId(state, 'seoProgrammaticPages'), runId: run.id, ...page })
      }
      return structuredClone(run)
    })
  }

  async removeSeoProgrammaticRun(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.seoProgrammaticRuns.some(item => item.id === id)) throw new Error('程序化任务不存在')
      db.seoProgrammaticRuns = db.seoProgrammaticRuns.filter(item => item.id !== id)
      db.seoProgrammaticPages = db.seoProgrammaticPages.filter(item => item.runId !== id)
      return { id }
    })
  }

  /** 生成结构化数据：规则式 JSON-LD，可选 AI 改写；结构校验后返回。 */
  async generateSeoSchema(body: Record<string, unknown>): Promise<SeoSchemaResult> {
    const type = SEO_SCHEMA_TYPES.includes(asText(body.type) as never) ? asText(body.type) : 'ARTICLE'
    const name = asText(body.name).trim()
    const url = this.normalizeHttpUrl(asText(body.url))
    if (!name) throw new Error('请填写页面名称')
    let jsonLd = buildSeoJsonLd(type, { name, url, description: asText(body.description) })
    let mode: 'llm' | 'rule' = 'rule'
    if (body.useAi === true) {
      const refined = await this.llm.complete({
        system: '你是结构化数据专家，只输出 JSON-LD，不要解释。',
        user: `为 ${SEO_SCHEMA_TYPE_LABELS[type]}「${name}」（${url}）生成 schema.org JSON-LD，@type 为 ${type}。描述：${asText(body.description) || '（无）'}。只输出 JSON。`,
        maxTokens: 1200,
        signal: AbortSignal.timeout(90_000),
      }, selectionOf(body.model)).catch(() => '')
      if (refined && validateSeoJsonLd(refined).valid) { jsonLd = refined; mode = 'llm' }
    }
    const check = validateSeoJsonLd(jsonLd)
    return { jsonLd, valid: check.valid, issues: check.issues, mode }
  }

  /** 提交 IndexNow：优先本地记录，真实提交需要站点验证 Key 文件。 */
  async submitSeoIndexnow(body: Record<string, unknown>): Promise<SeoIndexnowSubmission> {
    const urls = asStringList(body.urls).map(url => this.normalizeHttpUrl(url)).slice(0, 100)
    if (!urls.length) throw new Error('请填写要提交的网址')
    return this.store.mutate((db) => {
      const row: SeoIndexnowSubmission = {
        id: this.store.nextId(db, 'seoIndexnowSubmissions'), urls, responseCode: 0,
        submittedBy: 'owner', createdAt: nowIso(),
      }
      db.seoIndexnowSubmissions.push(row)
      return structuredClone(row)
    })
  }

  async submitSeoBaidu(body: Record<string, unknown>): Promise<SeoBaiduSubmission> {
    const urls = asStringList(body.urls).map(url => this.normalizeHttpUrl(url)).slice(0, 100)
    if (!urls.length) throw new Error('请填写要提交的网址')
    return this.store.mutate((db) => {
      const row: SeoBaiduSubmission = {
        id: this.store.nextId(db, 'seoBaiduSubmissions'), urls, success: 0, remain: null,
        notValid: [], submittedBy: 'owner', createdAt: nowIso(),
      }
      db.seoBaiduSubmissions.push(row)
      return structuredClone(row)
    })
  }

  /** 生成 SEO 报告：汇总项目数据交模型成文，落库为报告。 */
  async generateSeoReport(body: Record<string, unknown>): Promise<SeoReport> {
    const projectId = Number(body.projectId || 0)
    const db = this.store.snapshot()
    const project = db.seoProjects.find(item => item.id === projectId)
    if (!project) throw new Error('SEO 项目不存在')
    const keywords = db.seoKeywords.filter(row => row.projectId === projectId)
    const audits = db.seoAudits.filter(row => row.projectId === projectId)
    const trackers = db.seoTrackers.filter(row => row.projectId === projectId)
    const body_ = await this.llm.complete({
      system: '你是 SEO 顾问，用中文写结构化报告，基于给定数据，不编造。',
      user: `站点 ${project.domain}（${project.brandName || '未命名'}）。关键词 ${keywords.length} 个，体检 ${audits.length} 次，`
        + `最近体检健康分 ${audits.sort((a, b) => b.id - a.id)[0]?.healthScore ?? '无'}，排名跟踪器 ${trackers.length} 个。`
        + '请输出一份 SEO 现状报告：概览、主要问题、改进优先级（前 5 项）、下一步行动。',
      maxTokens: 2500,
      signal: AbortSignal.timeout(120_000),
    }, selectionOf(body.model))
    return this.store.mutate((state) => {
      const row: SeoReport = {
        id: this.store.nextId(state, 'seoReports'), title: `${project.domain} SEO 报告 ${nowIso().slice(0, 10)}`,
        body: body_, status: 'DONE', shareUrl: '', createdAt: nowIso(),
      }
      state.seoReports.push(row)
      return structuredClone(row)
    })
  }

  async removeSeoReport(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      if (!db.seoReports.some(item => item.id === id)) throw new Error('报告不存在')
      db.seoReports = db.seoReports.filter(item => item.id !== id)
      return { id }
    })
  }

  /**
   * 抓取单个页面：超时、非 HTML、被拦截都如实记为 fetchStatus，不伪造内容；
   * 同时返回同源可继续抓取的链接。地址策略、超时与大小上限都交给统一出站出口，
   * 非 2xx 时按状态码与正文继续归类（403/429 记 BLOCKED，其它 >=400 记 ERROR）。
   */
  private async fetchSeoPage(url: string): Promise<{ page: SeoPageFetch; links: string[] }> {
    const started = Date.now()
    let httpStatus = 0
    let contentType = ''
    let body = ''
    try {
      const result = await fetchText(url, {
        headers: { 'user-agent': 'awbotdsh-marketing-seo/1.0' },
        timeoutMs: SEO_PAGE_FETCH_TIMEOUT_MS,
        fetchImpl: this.fetchImpl,
      })
      httpStatus = result.status
      contentType = result.contentType
      body = result.text
    } catch (error) {
      if (!(error instanceof OutboundHttpError) || error.kind !== 'status') {
        // 地址策略拒绝（含 http、内网）、超时、传输失败与超大响应：按 ERROR 记账，不发第二次请求。
        return { page: parseSeoPage(url, 0, '', '', Date.now() - started), links: [] }
      }
      httpStatus = error.detail.status ?? 0
      contentType = error.detail.contentType ?? ''
      body = error.detail.bodyText ?? ''
    }
    const page = parseSeoPage(url, httpStatus, contentType, body, Date.now() - started)
    return { page, links: this.seoLinksOf(url, body) }
  }

  /** 从页面正文抽取同源可继续抓取的链接（跳过锚点、邮箱、电话与脚本）。 */
  private seoLinksOf(url: string, body: string): string[] {
    let origin = ''
    try {
      origin = new URL(url).origin
    } catch {
      return []
    }
    const links = new Set<string>()
    for (const match of body.matchAll(/<a\b[^>]*>/gi)) {
      const tag = match[0]
      const href = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
      const raw = (href?.[1] ?? href?.[2] ?? href?.[3] ?? '').trim()
      if (!raw || /^(#|mailto:|tel:|javascript:)/i.test(raw)) continue
      try {
        const resolved = new URL(raw, url)
        if (resolved.origin !== origin) continue
        resolved.hash = ''
        links.add(resolved.toString())
      } catch {
        // 相对地址解析失败就跳过
      }
    }
    return [...links]
  }

  private requireDistribution(db: MarketingDatabase, id: number): DistributionContent {
    const row = db.distributionContents.find(item => item.id === id)
    if (!row) throw new Error('分发内容不存在')
    return row
  }

  private distributionImages(value: unknown): DistributionImage[] {
    if (!Array.isArray(value)) return []
    return value.slice(0, DISTRIBUTION_IMAGES_MAX).flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const row = item as Record<string, unknown>
      const url = asText(row.url).trim()
      if (!url) return []
      return [{ name: asText(row.name).slice(0, 200), url: url.slice(0, 500) }]
    })
  }

  growthState(type: GrowthLeadType): unknown {
    const db = this.store.snapshot()
    const leads = db.leads
      .filter(lead => lead.type === type)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    const leadIds = new Set(leads.map(lead => lead.id))
    const outreach = db.outreach
      .filter(item => leadIds.has(item.leadId))
      .sort((left, right) => right.id - left.id)
    const followUps = db.followUps
      .filter(item => leadIds.has(item.leadId))
      .sort((left, right) => left.dueAt.localeCompare(right.dueAt))
    return {
      meta: {
        statuses: [...LEAD_STATUSES],
        levels: [...INTENT_LEVELS],
        channels: [...OUTREACH_CHANNELS],
        outreachStatuses: [...OUTREACH_STATUSES],
        types: [
          { value: 'KOL', label: '达人建联' },
          { value: 'GOOGLE', label: 'AI Google 潜客' },
        ],
      },
      leads,
      outreach,
      followUps,
      stats: {
        total: leads.length,
        hot: leads.filter(lead => lead.level === 'HOT').length,
        contacted: leads.filter(lead => lead.status === 'CONTACTED').length,
        qualified: leads.filter(lead => lead.status === 'QUALIFIED').length,
        pendingFollowUps: followUps.filter(item => item.status === 'PENDING').length,
      },
    }
  }

  async saveLead(body: Record<string, unknown>): Promise<unknown> {
    const id = Number(body.id || 0)
    const type = this.growthType(body.type)
    const lead = this.leadFromBody(body, type)
    if (!lead.name) throw new Error('请填写线索名称')
    return this.store.mutate((db) => {
      if (id) {
        const row = this.requireLead(db, id)
        Object.assign(row, lead, { type, updatedAt: nowIso() })
        return structuredClone(row)
      }
      const duplicate = db.leads.find(item => item.type === type && leadDedupeKey(item) === leadDedupeKey(lead))
      if (duplicate) throw new Error(`线索已存在：${duplicate.name}`)
      const row: GrowthLead = {
        id: this.store.nextId(db, 'leads'),
        ...lead,
        type,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      }
      db.leads.push(row)
      return structuredClone(row)
    })
  }

  async removeLead(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      this.requireLead(db, id)
      db.leads = db.leads.filter(item => item.id !== id)
      db.outreach = db.outreach.filter(item => item.leadId !== id)
      db.followUps = db.followUps.filter(item => item.leadId !== id)
      return { id }
    })
  }

  async scoreLead(id: number, model?: string): Promise<unknown> {
    const db = this.store.snapshot()
    const lead = this.requireLead(db, id)
    const raw = await this.llm.json({
      system: '你是严谨的线索分析师，只输出 JSON，不编造事实。',
      user: buildScorePrompt(lead),
      maxTokens: 2000,
      signal: AbortSignal.timeout(90_000),
    }, selectionOf(model))
    const score = normalizeScore(raw)
    return this.store.mutate((state) => {
      const row = this.requireLead(state, id)
      row.score = score.score
      row.level = leadLevelOf(score.score)
      row.scoreReason = score.reason
      row.opening = score.opening
      row.risk = score.risk
      row.updatedAt = nowIso()
      return structuredClone(row)
    })
  }

  async generateOutreach(leadId: number, channel: string, goal: string, model?: string): Promise<unknown> {
    const db = this.store.snapshot()
    const lead = this.requireLead(db, leadId)
    if (!OUTREACH_CHANNELS.some(item => item.value === channel)) throw new Error('不支持的触达渠道')
    const draft = await this.llm.complete({
      system: '你是销售开发代表，输出可直接发送的中文消息，不夸大、不编造案例。',
      user: buildOutreachPrompt(lead, channel, goal),
      maxTokens: 800,
      signal: AbortSignal.timeout(60_000),
    }, selectionOf(model))
    return this.store.mutate((state) => {
      const now = nowIso()
      const row: OutreachRecord = {
        id: this.store.nextId(state, 'outreach'),
        leadId,
        channel,
        draft,
        finalText: '',
        status: 'DRAFT',
        sentAt: null,
        createdAt: now,
        updatedAt: now,
      }
      state.outreach.push(row)
      return structuredClone(row)
    })
  }

  async saveOutreach(body: Record<string, unknown>): Promise<unknown> {
    const leadId = Number(body.leadId || 0)
    const id = Number(body.id || 0)
    const channel = asText(body.channel)
    if (!OUTREACH_CHANNELS.some(item => item.value === channel)) throw new Error('不支持的触达渠道')
    const statusRaw = asText(body.status)
    const status = OUTREACH_STATUSES.some(item => item.value === statusRaw)
      ? statusRaw as OutreachRecord['status']
      : 'DRAFT'
    return this.store.mutate((db) => {
      const lead = this.requireLead(db, leadId)
      const now = nowIso()
      if (id) {
        const row = this.requireOutreach(db, id)
        row.channel = channel
        row.draft = asText(body.draft)
        row.finalText = asText(body.finalText)
        row.status = status
        row.sentAt = status === 'SENT' || status === 'REPLIED' ? (row.sentAt || now) : null
        row.updatedAt = now
        if (status === 'SENT') lead.status = 'CONTACTED'
        if (status === 'REPLIED') lead.status = 'REPLIED'
        lead.updatedAt = now
        return structuredClone(row)
      }
      const row: OutreachRecord = {
        id: this.store.nextId(db, 'outreach'),
        leadId,
        channel,
        draft: asText(body.draft),
        finalText: asText(body.finalText),
        status,
        sentAt: status === 'SENT' || status === 'REPLIED' ? now : null,
        createdAt: now,
        updatedAt: now,
      }
      db.outreach.push(row)
      if (status === 'SENT') lead.status = 'CONTACTED'
      if (status === 'REPLIED') lead.status = 'REPLIED'
      lead.updatedAt = now
      return structuredClone(row)
    })
  }

  async removeOutreach(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      this.requireOutreach(db, id)
      db.outreach = db.outreach.filter(item => item.id !== id)
      return { id }
    })
  }

  async saveFollowUp(body: Record<string, unknown>): Promise<unknown> {
    const leadId = Number(body.leadId || 0)
    const id = Number(body.id || 0)
    const dueRaw = asText(body.dueAt)
    const dueAt = dueRaw ? new Date(dueRaw) : new Date()
    if (Number.isNaN(dueAt.getTime())) throw new Error('跟进日期无效')
    const statusRaw = asText(body.status)
    const status = statusRaw === 'DONE' || statusRaw === 'CANCELLED' ? statusRaw : 'PENDING'
    return this.store.mutate((db) => {
      this.requireLead(db, leadId)
      const now = nowIso()
      if (id) {
        const row = this.requireFollowUp(db, id)
        row.dueAt = dueAt.toISOString()
        row.note = asText(body.note).slice(0, 1000)
        row.status = status
        row.updatedAt = now
        return structuredClone(row)
      }
      const row: FollowUpRecord = {
        id: this.store.nextId(db, 'followUps'),
        leadId,
        dueAt: dueAt.toISOString(),
        note: asText(body.note).slice(0, 1000),
        status,
        createdAt: now,
        updatedAt: now,
      }
      db.followUps.push(row)
      return structuredClone(row)
    })
  }

  async removeFollowUp(id: number): Promise<unknown> {
    return this.store.mutate((db) => {
      this.requireFollowUp(db, id)
      db.followUps = db.followUps.filter(item => item.id !== id)
      return { id }
    })
  }

  /**
   * AI Google 潜客数据挖掘（agent 式流程）：
   * 1. 模型按用户提示词规划 1-3 条 Google 搜索词；
   * 2. 逐条走 SerpAPI 拿结果 URL（总量受 maxResults 约束）；
   * 3. 逐个读取结果页正文（宿主 web 抓取服务，缺省时走统一出站出口 + 同一套地址策略）；
   * 4. 模型按用户提示词从正文整理出最多 maxResults 个候选客户。
   * 单页失败只记 warning，不中断；返回结构兼容旧的 query/answer/sources/candidates/warning。
   * @param query - 用户的找客提示词。
   * @param maxResults - 期望客户数与读取页面数的上限。
   * @param model - 可选的 `provider::model`。
   */
  async googleProspect(query: string, maxResults = 10, model?: string): Promise<unknown> {
    const text = query.trim()
    if (!text) throw new Error('请填写搜索关键词或场景')
    const limit = Math.max(1, Math.min(20, Math.floor(maxResults || 10)))
    const selection = selectionOf(model)
    const warnings: string[] = []

    // 第一步：规划搜索词。模型失败时退回用户原文，保证流程能继续。
    let searchQueries: string[] = []
    try {
      const plan = await this.llm.json({
        system: '你是潜客搜索规划助手，只输出 JSON，不编造公司信息。',
        user: buildSearchPlanPrompt(text, limit),
        maxTokens: 800,
        signal: AbortSignal.timeout(60_000),
      }, selection)
      searchQueries = normalizeSearchPlan(plan)
    } catch (error) {
      warnings.push(`搜索词规划失败，改用原始提示词：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!searchQueries.length) searchQueries = [text.slice(0, 120)]

    // 第二步：SerpAPI 搜索。Key 缺失属于致命错误，保持原有可行动提示。
    interface Hit { title: string; url: string; snippet: string }
    const hits: Hit[] = []
    const seen = new Set<string>()
    let answer = ''
    for (const searchQuery of searchQueries) {
      if (hits.length >= limit) break
      try {
        const result = await this.serp.search(searchQuery, limit)
        if (!answer) answer = result.answer
        for (const source of result.sources) {
          const url = source.url.trim()
          if (!url || seen.has(url) || hits.length >= limit) continue
          seen.add(url)
          hits.push({ title: source.title, url, snippet: source.snippet })
        }
      } catch (error) {
        if (error instanceof SerpApiError && (error.code === 'SERPAPI_KEY_REQUIRED' || error.code === 'PARAM_INVALID')) throw error
        warnings.push(`搜索「${searchQuery}」失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }

    // 第三步：逐个读取结果网页。
    const pages: ReadPage[] = []
    const sources = hits.map(hit => ({ title: hit.title, url: hit.url, snippet: hit.snippet }))
    for (const hit of hits.slice(0, Math.min(GOOGLE_PAGES_MAX, limit))) {
      try {
        const page = await this.readGooglePage(hit.url)
        if (!page.text) {
          warnings.push(`读取 ${hit.url}：页面没有可读正文`)
          continue
        }
        pages.push({ title: page.title || hit.title || hit.url, url: hit.url, text: page.text })
      } catch (error) {
        warnings.push(`读取 ${hit.url} 失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }

    // 第四步：按用户提示词整理候选客户。
    let candidates: Array<Record<string, string>> = []
    let warning = warnings.join('；')
    if (pages.length) {
      try {
        const raw = await this.llm.json({
          system: '你是潜客线索整理助手，只输出 JSON，不编造事实。',
          user: buildLeadExtractPrompt(text, pages, limit),
          maxTokens: 4000,
          signal: AbortSignal.timeout(90_000),
        }, selection)
        candidates = normalizeExtractedLeads(raw).slice(0, limit)
      } catch (error) {
        warning = [warning, error instanceof Error ? error.message : String(error)].filter(Boolean).join('；')
      }
    } else if (!warning) {
      warning = '没有可读取的搜索结果页'
    }
    return {
      query: text,
      answer,
      sources,
      candidates,
      warning,
      searchQueries,
      pagesRead: pages.length,
      pagesReadSummary: pages.map(page => ({ title: page.title, url: page.url, chars: page.text.length })),
    }
  }

  /**
   * 读取一个公开结果页并抽取正文：
   * 优先用宿主 web 抓取服务（与网页搜索同一通道，自带地址策略）；
   * 宿主没有该服务时退回统一出站出口 fetchText，地址策略、超时与大小上限由它执行。
   * 只读公开页面：不绕过登录墙、不携带任何账号信息。
   * @param url - 结果页地址。
   * @returns 标题与截断后的可见正文。
   */
  private async readGooglePage(url: string): Promise<{ title: string; text: string }> {
    const web = this.ctx.get('web') as {
      fetch(request: { url: string }, signal?: AbortSignal): Promise<{
        statusCode: number
        body: { kind: 'html' | 'text'; content: string }
        truncated: boolean
      }>
    } | undefined
    let html = ''
    if (web && typeof web.fetch === 'function') {
      const result = await web.fetch({ url }, AbortSignal.timeout(SEO_PAGE_FETCH_TIMEOUT_MS))
      if (result.statusCode >= 400) throw new Error(`HTTP ${result.statusCode}`)
      html = result.body.content
      if (result.body.kind === 'text') return { title: '', text: html.replace(/\s+/g, ' ').trim().slice(0, GOOGLE_PAGE_TEXT_MAX) }
    } else {
      const result = await fetchText(url, {
        headers: { 'user-agent': 'awbotdsh-marketing-google-prospect/1.0' },
        timeoutMs: SEO_PAGE_FETCH_TIMEOUT_MS,
        fetchImpl: this.fetchImpl,
      })
      html = result.text
    }
    const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
    return { title, text: pageText(html).slice(0, GOOGLE_PAGE_TEXT_MAX) }
  }

  /**
   * 用媒体接口按关键词发现真实达人账号（小红书/抖音/公众号账号搜索）。
   * 每次搜索按次计费；单个平台失败只记警告，不补齐、不编造。
   * @param query - 达人关键词或场景。
   * @param maxResults - 最多返回的账号数。
   * @returns 账号候选、平台级失败警告与各平台成本说明。
   */
  async discoverKolByMedia(query: string, maxResults = 10, options: { verify?: boolean; verifyLimit?: number } = {}): Promise<unknown> {
    const text = query.trim()
    if (!text) throw new Error('请填写达人搜索关键词或场景')
    const bridge = this.mediaBridge()
    if (!bridge) {
      throw new Error('媒体接口不可用：请安装并启用「接口能力」插件（awbotdsh-api-link），'
        + '并在「设置 → 接口能力」确认平台已配对、开关已打开')
    }
    const limit = Math.max(1, Math.min(20, Math.floor(maxResults || 10)))
    const found = await this.mediaAccounts(bridge, text, limit)
    const cost = [...found.cost]
    let verified = 0
    if (options.verify === true && found.candidates.length) {
      const verifyLimit = Math.max(1, Math.min(5, Math.floor(options.verifyLimit || 3)))
      for (const candidate of found.candidates.slice(0, verifyLimit)) {
        try {
          const reply = await bridge.call(
            'media_account_posts',
            candidate.platform,
            'account_list',
            { account_id: candidate.accountId },
            undefined,
            AbortSignal.timeout(90_000),
          ) as MediaReply | null
          candidate.verification = accountActivity(reply ?? {}, 10)
          if (candidate.verification.costNote) cost.push(`${candidate.platformLabel}·${candidate.name}：${candidate.verification.costNote}`)
          verified += 1
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          candidate.verification = {
            posts: 0, totalLikes: 0, totalComments: 0, latestAt: '', samples: [], warning: message, costNote: '',
          }
          found.warnings.push(`${candidate.platformLabel}·${candidate.name} 作品核验失败：${message}`)
        }
      }
    }
    return { query: text, accounts: found.candidates, warnings: found.warnings, cost, verified }
  }

  /**
   * 平台声量：按品牌/产品词搜索三平台公开内容，汇总发帖与互动，作为 GEO 观测之外的实据。
   * @param query - 品牌、产品或品类关键词。
   * @param platforms - 平台代码（xhs/dy/wx）；空数组表示三平台全查。
   * @param maxResults - 每个平台取多少条高互动样本。
   * @returns 各平台汇总、总互动、失败警告与成本说明。
   */
  async platformVoice(query: string, platforms: string[] = [], maxResults = 5): Promise<unknown> {
    const text = query.trim()
    if (!text) throw new Error('请填写品牌或产品关键词')
    const bridge = this.mediaBridge()
    if (!bridge) {
      throw new Error('媒体接口不可用：请安装并启用「接口能力」插件（awbotdsh-api-link），'
        + '并在「设置 → 接口能力」确认平台已配对、开关已打开')
    }
    const requested = platforms.length ? platforms : ['xhs', 'dy', 'wx']
    const codes = [...new Set(requested.map(value => value.trim().toLowerCase())
      .filter((value): value is 'xhs' | 'dy' | 'wx' => value === 'xhs' || value === 'dy' || value === 'wx'))]
    if (!codes.length) throw new Error('平台只接受 xhs / dy / wx')
    const limit = Math.max(1, Math.min(10, Math.floor(maxResults || 5)))
    const results: Array<Record<string, unknown>> = []
    const warnings: string[] = []
    const cost: string[] = []
    for (const code of codes) {
      try {
        const reply = await bridge.call(
          'media_search',
          code,
          'search',
          { keyword: text },
          undefined,
          AbortSignal.timeout(90_000),
        ) as MediaReply | null
        const summary = voiceSummary(reply ?? {}, code, limit)
        if (typeof reply?.cost_note === 'string' && reply.cost_note) cost.push(`${MEDIA_PLATFORM_LABELS[code]}：${reply.cost_note}`)
        results.push({ platform: code, platformLabel: MEDIA_PLATFORM_LABELS[code], ...summary })
      } catch (error) {
        warnings.push(`${MEDIA_PLATFORM_LABELS[code]}搜索失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const totals = results.reduce<{ posts: number; likes: number; comments: number; views: number }>((sum, row) => ({
      posts: sum.posts + Number(row.posts || 0),
      likes: sum.likes + Number(row.totalLikes || 0),
      comments: sum.comments + Number(row.totalComments || 0),
      views: sum.views + Number(row.totalViews || 0),
    }), { posts: 0, likes: 0, comments: 0, views: 0 })
    return {
      query: text,
      results,
      totals,
      warnings,
      cost,
      notice: '平台声量是公开内容与展示互动值的统计，不等于销量或真实市场份额；样本缺失时不要下结论。',
    }
  }

  /** 按三平台搜索真实账号；单个平台失败只记警告，不中断其它平台。每次查询按次计费。 */
  private async mediaAccounts(
    bridge: MediaApiBridge,
    query: string,
    limit: number,
  ): Promise<{ candidates: MediaAccountCandidate[]; warnings: string[]; cost: string[] }> {
    const candidates: MediaAccountCandidate[] = []
    const warnings: string[] = []
    const cost: string[] = []
    for (const code of ['xhs', 'dy', 'wx'] as const) {
      try {
        const args: Record<string, unknown> = { keyword: query }
        if (code === 'wx') args.type = 'account'
        const reply = await bridge.call('media_search', code, 'search', args, undefined, AbortSignal.timeout(90_000)) as MediaReply | null
        if (typeof reply?.cost_note === 'string' && reply.cost_note) {
          cost.push(`${MEDIA_PLATFORM_LABELS[code]}：${reply.cost_note}`)
        }
        candidates.push(...accountCandidates(reply ?? {}, code, limit))
      } catch (error) {
        warnings.push(`${MEDIA_PLATFORM_LABELS[code]}搜索失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return { candidates: candidates.slice(0, limit), warnings, cost }
  }

  async importLeads(body: Record<string, unknown>): Promise<unknown> {
    const type = this.growthType(body.type)
    const rows = Array.isArray(body.leads) ? body.leads : []
    if (!rows.length) throw new Error('没有可导入的线索')
    return this.store.mutate((db) => {
      let created = 0
      let skipped = 0
      for (const item of rows) {
        if (!item || typeof item !== 'object') {
          skipped += 1
          continue
        }
        const lead = this.leadFromBody(item as Record<string, unknown>, type)
        if (!lead.name) {
          skipped += 1
          continue
        }
        const key = leadDedupeKey(lead)
        if (db.leads.some(existing => existing.type === type && leadDedupeKey(existing) === key)) {
          skipped += 1
          continue
        }
        db.leads.push({
          id: this.store.nextId(db, 'leads'),
          ...lead,
          type,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        })
        created += 1
      }
      return { created, skipped }
    })
  }

  private growthType(value: unknown): GrowthLeadType {
    return value === 'GOOGLE' ? 'GOOGLE' : 'KOL'
  }

  private leadFromBody(body: Record<string, unknown>, type: GrowthLeadType): Omit<GrowthLead, 'id' | 'type' | 'createdAt' | 'updatedAt'> {
    const score = Math.max(0, Math.min(100, Math.floor(Number(body.score) || 0)))
    const levelRaw = asText(body.level)
    const level: GrowthIntentLevel = INTENT_LEVELS.some(item => item.value === levelRaw)
      ? levelRaw as GrowthIntentLevel
      : leadLevelOf(score)
    const statusRaw = asText(body.status)
    const status: GrowthLeadStatus = LEAD_STATUSES.some(item => item.value === statusRaw)
      ? statusRaw as GrowthLeadStatus
      : 'NEW'
    return {
      name: asText(body.name).trim().slice(0, 120),
      company: asText(body.company).slice(0, 160),
      title: asText(body.title).slice(0, 120),
      platform: asText(body.platform).slice(0, 40),
      profileUrl: asText(body.profileUrl).slice(0, 500),
      contact: asText(body.contact).slice(0, 200),
      email: asText(body.email).slice(0, 160),
      phone: asText(body.phone).slice(0, 60),
      category: asText(body.category).slice(0, 80),
      followers: Math.max(0, Math.floor(Number(body.followers) || 0)),
      tags: asStringList(body.tags),
      score,
      level,
      scoreReason: asText(body.scoreReason).slice(0, 1000),
      opening: asText(body.opening).slice(0, 500),
      risk: asText(body.risk).slice(0, 300),
      status,
      notes: asText(body.notes).slice(0, 2000),
      source: asText(body.source).slice(0, 120) || (type === 'GOOGLE' ? 'AI Google 潜客' : '达人建联'),
      evidence: this.growthEvidence(body.evidence),
    }
  }

  private growthEvidence(value: unknown): GrowthEvidence[] {
    if (!Array.isArray(value)) return []
    return value.slice(0, 20).flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const row = item as Record<string, unknown>
      const url = asText(row.url).trim()
      if (!url) return []
      return [{
        title: asText(row.title).slice(0, 200),
        url: url.slice(0, 500),
        snippet: asText(row.snippet).slice(0, 1000),
      }]
    })
  }

  private requireLead(db: MarketingDatabase, id: number): GrowthLead {
    const row = db.leads.find(item => item.id === id)
    if (!row) throw new Error('线索不存在')
    return row
  }

  private requireOutreach(db: MarketingDatabase, id: number): OutreachRecord {
    const row = db.outreach.find(item => item.id === id)
    if (!row) throw new Error('触达记录不存在')
    return row
  }

  private requireFollowUp(db: MarketingDatabase, id: number): FollowUpRecord {
    const row = db.followUps.find(item => item.id === id)
    if (!row) throw new Error('跟进记录不存在')
    return row
  }

  dispose(): void {
    if (this.geoOpsTimer) clearInterval(this.geoOpsTimer)
    this.geoOpsTimer = undefined
    this.collector.dispose()
  }

  private async seedNav(): Promise<void> {
    const db = this.store.snapshot()
    if (db.navCategories.length || db.counters.navCategories > 0) return
    await this.store.mutate((state) => {
      DEFAULT_NAV.forEach((category, categoryIndex) => {
        const categoryId = this.store.nextId(state, 'navCategories')
        state.navCategories.push({
          id: categoryId,
          name: category.name,
          parentId: null,
          sortOrder: categoryIndex,
          visible: true,
        })
        category.items.forEach((item, itemIndex) => {
          state.navItems.push({
            id: this.store.nextId(state, 'navItems'),
            categoryId,
            title: item.title,
            description: item.description,
            url: item.url,
            logoUrl: '',
            sortOrder: itemIndex,
            visible: true,
          })
        })
      })
    })
  }

  private skillInputs(value: unknown): SkillInput[] {
    if (!Array.isArray(value)) return []
    const rows: SkillInput[] = []
    for (const item of value) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      const key = asText(row.key).trim()
      if (!key) continue
      const typeRaw = asText(row.type)
      const type: SkillInput['type'] = typeRaw === 'TEXTAREA' || typeRaw === 'SELECT' || typeRaw === 'NUMBER'
        ? typeRaw
        : 'TEXT'
      rows.push({
        key: key.slice(0, 40),
        label: (asText(row.label).trim() || key).slice(0, 80),
        type,
        required: Boolean(row.required),
        placeholder: asText(row.placeholder).slice(0, 200),
        options: asStringList(row.options).slice(0, 30),
      })
    }
    return rows
  }

  private normalizeHttpUrl(raw: string): string {
    let parsed: URL
    try {
      parsed = new URL(raw)
    } catch {
      throw new Error('网址格式不正确')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('只支持 http(s) 网址')
    return parsed.toString().slice(0, 500)
  }

  private observationFields(body: Record<string, unknown>): Omit<GeoObservation, 'id' | 'batchId' | 'questionId' | 'platform' | 'createdAt' | 'updatedAt'> {
    const mentioned = Number(body.brand_mentioned ?? body.brandMentioned ?? 0) ? 1 : 0
    const rank = Number(body.rank_position ?? body.rankPosition ?? 0)
    const sentiments = ['正面', '中性', '负面', '未提及'] as const
    const genres = ['报告', '官网', '评测', '百科', '社区', '无'] as const
    const sentimentRaw = asText(body.sentiment ?? '')
    const genreRaw = asText(body.citation_genre ?? body.citationGenre ?? '')
    return {
      brandMentioned: mentioned,
      rankPosition: mentioned && rank > 0 ? Math.floor(rank) : null,
      sentiment: mentioned
        ? (sentiments as readonly string[]).includes(sentimentRaw) ? sentimentRaw as typeof sentiments[number] : '中性'
        : '未提及',
      citationGenre: mentioned
        ? (genres as readonly string[]).includes(genreRaw) ? genreRaw as typeof genres[number] : '无'
        : '无',
      citationDomains: asText(body.citation_domains ?? body.citationDomains ?? '').slice(0, 500),
      modelVersion: asText(body.model_version ?? body.modelVersion ?? '').slice(0, 64),
      answerExcerpt: asText(body.answer_excerpt ?? body.answerExcerpt ?? ''),
    }
  }

  private topicFields(body: Record<string, unknown>, existing: GeoTopic | null): Omit<GeoTopic, 'id' | 'projectId' | 'createdAt' | 'updatedAt'> {
    const title = body.title === undefined ? existing?.title || '' : asText(body.title).trim()
    if (!title) throw new Error('请填写选题名称')
    const gapTypes = ['引用真空点', '竞品覆盖点', '弱覆盖点', '名次缺口', '品牌被错误描述点'] as const
    const gapRaw = asText(body.gap_type ?? body.gapType ?? existing?.gapType ?? '引用真空点')
    const clamp = (value: unknown, fallback: number): number =>
      Math.max(0, Math.min(10, Math.floor(Number(value ?? fallback) || 0)))
    const platformCount = Math.max(0, Math.floor(Number(body.platform_count ?? body.platformCount ?? existing?.platformCount ?? 0) || 0))
    const styleBonus = Math.max(0, Math.min(2, Math.floor(Number(body.style_bonus ?? body.styleBonus ?? existing?.styleBonus ?? 0) || 0)))
    const blacklisted = Number(body.blacklisted ?? existing?.blacklisted ?? 0) ? 1 : 0
    const scores = {
      gapScore: clamp(body.gap_score ?? body.gapScore, existing?.gapScore ?? 0),
      citableScore: clamp(body.citable_score ?? body.citableScore, existing?.citableScore ?? 0),
      businessScore: clamp(body.business_score ?? body.businessScore, existing?.businessScore ?? 0),
      supplyScore: clamp(body.supply_score ?? body.supplyScore, existing?.supplyScore ?? 0),
      styleBonus,
      platformCount,
      blacklisted: blacklisted === 1,
    }
    const statusRaw = asText(body.status ?? existing?.status ?? 'CANDIDATE')
    return {
      title: title.slice(0, 200),
      gapType: (gapTypes as readonly string[]).includes(gapRaw) ? gapRaw as typeof gapTypes[number] : '引用真空点',
      questionId: Math.max(0, Number(body.question_id ?? body.questionId ?? existing?.questionId ?? 0) || 0),
      platformCount,
      gapScore: scores.gapScore,
      citableScore: scores.citableScore,
      businessScore: scores.businessScore,
      supplyScore: scores.supplyScore,
      styleBonus,
      totalScore: topicScore(scores),
      blacklisted: blacklisted,
      status: blacklisted
        ? 'REJECTED'
        : ['CANDIDATE', 'SELECTED', 'REJECTED'].includes(statusRaw)
          ? statusRaw as GeoTopic['status']
          : 'CANDIDATE',
      note: asText(body.note ?? existing?.note ?? ''),
    }
  }

  private batchChannel(value: unknown): 'A' | 'B' | 'C' {
    return value === 'B' || value === 'C' ? value : 'A'
  }

  private questionType(value: unknown): GeoQuestion['type'] {
    const text = asText(value)
    return GEO_QUESTION_TYPES.some(item => item.type === text) ? text as GeoQuestion['type'] : '品类词'
  }

  private questionPriority(value: unknown): GeoQuestion['priority'] {
    return value === 'P0' || value === 'P2' ? value : 'P1'
  }

  private requireProject(db: MarketingDatabase, id: number): GeoProject {
    const row = db.projects.find(item => item.id === id)
    if (!row) throw new Error('GEO 项目不存在')
    return row
  }

  private requireBatch(db: MarketingDatabase, id: number): GeoBatchType {
    const row = db.batches.find(item => item.id === id)
    if (!row) throw new Error('采集批次不存在')
    this.requireProject(db, row.projectId)
    return row
  }

  private requireQuestion(db: MarketingDatabase, id: number): GeoQuestion {
    const row = db.questions.find(item => item.id === id)
    if (!row) throw new Error('监控问题不存在')
    this.requireProject(db, row.projectId)
    return row
  }

  private requireObservation(db: MarketingDatabase, id: number): GeoObservation {
    const row = db.observations.find(item => item.id === id)
    if (!row) throw new Error('观测记录不存在')
    this.requireBatch(db, row.batchId)
    return row
  }

  private requireTopic(db: MarketingDatabase, id: number): GeoTopic {
    const row = db.topics.find(item => item.id === id)
    if (!row) throw new Error('选题不存在')
    this.requireProject(db, row.projectId)
    return row
  }
}
