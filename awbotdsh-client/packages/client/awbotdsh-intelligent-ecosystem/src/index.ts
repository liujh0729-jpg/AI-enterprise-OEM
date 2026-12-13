import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-tools'
import { createMailWiring, startMailTimer } from './mail/mail-wiring.ts'
import { pluginRoot } from './settings.ts'
import { createP2PService } from './p2p/service.ts'
import type { Ipv6GateLike } from './p2p/ipv6-gate.ts'
import { MeetingService } from './meeting/service.ts'
import { AssetsService } from './assets-service.ts'
import { assetNetworkDownloadTools } from './assets-tools.ts'
import { registerAssetsRoutes } from './assets-routes.ts'
import { registerBigdataMcp } from './bigdata/mcp.ts'
import { registerBigdataRoutes } from './bigdata/routes.ts'
import { BigDataService } from './bigdata/service.ts'
import { AnalysisStore } from './analysis-store.ts'
import { InsightAnalysisService } from './analysis-service.ts'
import { assetTools } from './asset/tools.ts'
import { scorecardTools } from './scorecard/tools.ts'
import { bigdataTools } from './bigdata/tools.ts'
import { CorpusService } from './corpus/service.ts'
import { IntelService } from './intel/service.ts'
import { intelTools } from './intel/tools.ts'
import { createLlmRunner } from './llm.ts'
import { commentSignalTools } from './media-comments.ts'
import { createMarketingTools } from './marketing/tools.ts'
import { applyMarketing } from './awb-marketing/index.ts'
import { ProspectService } from './prospect/service.ts'
import { prospectTools } from './prospect/tools.ts'
import { registerRoutes } from './routes.ts'
import { registerAppCenterRoutes } from './appcenter/routes.ts'
import { migrateEcosystem } from './core/migrate/ecosystem-migration.ts'
import { createHostReciprocity } from './core/reciprocity/host.ts'
import { registerReciprocityRoutes } from './core/reciprocity/routes.ts'
import { createHostTicketService } from './core/tickets-host.ts'
import { registerRoomTicketRoutes } from './apps/tickets-route.ts'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dshHome } from './settings.ts'
import { ecosystemRoot } from './appcenter/config.ts'
import { createWorldSession } from './world/session.ts'
import { registerWorldRoutes } from './world/routes.ts'
import { ECOSYSTEM_API_VERSION, ECOSYSTEM_CAPABILITIES, ECOSYSTEM_PANEL_IDS } from './api.ts'
import type { EcosystemInfo } from './api.ts'
import { createTaskBridge, type TaskHost } from './core/tasks/bridge.ts'
import { TaskBridgeFileStore } from './core/tasks/store.ts'
import { DailyService } from './daily/service.ts'
import { dailyTools } from './daily/tools.ts'
import { apply as applyKnowledge } from './knowledge/index.ts'
import { InsightService } from './service.ts'
import { migrateLegacyDataDir } from './settings.ts'
import { INSIGHT_SKILL_CONTENT, INSIGHT_SKILL_DESCRIPTION, INSIGHT_SKILL_NAME, INSIGHT_SKILL_WHEN_TO_USE } from './skill.ts'
import { insightTools } from './tools.ts'

export const name = 'awbotdsh-intelligent-ecosystem'
export const inject = ['webServer', 'credentials', 'llm', 'web', 'agentDefaultModel', 'tools', 'skills']

/** 智慧分析宿主端：本机数据、独立面板、网页采集与本机定时任务；大数据分片为可选叠加层。 */
export async function apply(ctx: Context): Promise<void> {
  // 插件改名后先把旧数据目录并入生态根，再启动任何读写；只加文件，不覆盖既有文件。
  const legacy = migrateLegacyDataDir()
  for (const conflict of legacy.conflicts) {
    ctx.logger.warn(`旧数据目录未合并：${conflict.source}（${conflict.detail}）`)
  }
  if (legacy.errors.length) ctx.logger.warn(`旧数据目录合并有 ${legacy.errors.length} 条错误：${legacy.errors.join('；')}`)
  // 首次启动把旧智慧工作 / 小世界 / 供需目录搬进生态根；已迁移过则直接跳过。
  if (!existsSync(join(ecosystemRoot(), 'world'))) {
    try {
      const report = await migrateEcosystem({ root: dirname(dshHome()), dshHome: dshHome() })
      if (report.errors.length) ctx.logger.warn(`生态数据迁移有 ${report.errors.length} 条错误：${report.errors.join('；')}`)
    } catch (error) {
      ctx.logger.warn(`生态数据迁移失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const service = await InsightService.create(ctx)
  ctx.effect(() => () => { service.dispose() })
  const intel = IntelService.create(service.storeHandle)
  for (const definition of insightTools(service)) {
    ctx.effect(() => ctx.tools.register(definition))
  }

  // 评论信号分析：一次调用起读取公开评论，按需求词与提问占比统计
  for (const definition of commentSignalTools(service)) {
    ctx.effect(() => ctx.tools.register(definition))
  }

  // 电商情报：只基于本机采集与共享层同步的行做排序、日报与达人聚合
  for (const definition of intelTools(intel)) {
    ctx.effect(() => ctx.tools.register(definition))
  }

  // 资产研究与信用建模：纯计算工具（指标、集中度、导入预览、评分卡、ABS 瀑布），不发网络请求
  for (const definition of [...assetTools(), ...scorecardTools()]) {
    ctx.effect(() => ctx.tools.register(definition))
  }

  // 营销数据工具走官方通道，凭据缺失时工具本身会返回可行动错误，不影响注册
  try {
    for (const definition of await createMarketingTools(ctx)) {
      ctx.effect(() => ctx.tools.register(definition))
    }
  } catch (error) {
    ctx.logger.warn(`营销数据工具未注册：${error instanceof Error ? error.message : String(error)}`)
  }

  // 大数据层失败（如宿主缺 node:sqlite 或数据目录不可写）不阻断既有的热点/趋势能力
  let bigdata: BigDataService | null = null
  try {
    bigdata = await BigDataService.create(ctx)
    ctx.effect(() => () => { bigdata?.dispose() })
    bigdata.start()
    registerBigdataRoutes(ctx, bigdata)
    registerBigdataMcp(ctx, bigdata)
    for (const definition of bigdataTools(bigdata)) {
      ctx.effect(() => ctx.tools.register(definition))
    }
  } catch (error) {
    ctx.logger.warn(`大数据模块未启用：${error instanceof Error ? error.message : String(error)}`)
  }

  // 潜客数据挖掘始终注册：大数据不可用时返回可行动错误，而不是让面板落到不存在的接口
  const prospect = new ProspectService(
    service.storeHandle,
    () => bigdata,
    createLlmRunner(ctx, () => service.getSettings()),
  )
  for (const definition of prospectTools(prospect)) {
    ctx.effect(() => ctx.tools.register(definition))
  }

  // 共享数据层：贡献本机采集、同步共享行；热点/趋势/电商情报读同一份本机库
  // bigdata 为 null 时共享层自动降级为“只有本机数据”，采集与分析不受影响
  const corpus = await CorpusService.create(service.storeHandle, bigdata)
  // AI-FDE 与企业咨询：与热点/趋势同一模型网关，记录留在本机 analyses.json
  const analysisStore = new AnalysisStore()
  await analysisStore.init()
  const analyses = new InsightAnalysisService(analysisStore, createLlmRunner(ctx, () => service.getSettings()))

  // 知识库：原 awbotdsh-knowledge 已并入本插件；保留 awbotdshKnowledge 服务与 knowledge_* 工具契约。
  const knowledge = await applyKnowledge(ctx)

  // 日常工作：招标查询、标书生成与本地 / 云端多维表格；平台账号统一取设备绑定（awbotdsh-link）。
  const daily = await DailyService.create({
    llm: createLlmRunner(ctx, () => service.getSettings()),
    web: ctx.web,
    knowledge: (query, limit) => knowledge.context(query, limit),
    knowledgeProjects: () => knowledge.projects(),
    skills: {
      list: async () => (await ctx.skills.list()).map(skill => ({ name: skill.name, description: skill.description })),
      get: async (skillName) => {
        const found = await ctx.skills.get(skillName)
        return found ? { content: found.content } : undefined
      },
    },
  })
  for (const definition of dailyTools(daily, ctx)) {
    ctx.effect(() => ctx.tools.register(definition))
  }

  // AI 邮箱：账号、自动化、AI 摘要与草稿；口令只进宿主凭据服务，定时收信随插件生命周期。
  const mail = await createMailWiring({
    dataDir: pluginRoot(),
    credentials: {
      get: async name => (await ctx.credentials.resolve(credentialRef(name)))?.value ?? null,
      set: async (name, value) => { await ctx.credentials.set(credentialRef(name), value) },
      remove: async name => { await ctx.credentials.unset(credentialRef(name)) },
      exists: async name => (await ctx.credentials.describe(credentialRef(name))).configured,
    },
    llm: () => ctx.llm as never,
    knowledge: {
      personas: async () => {
        const kb = ctx.get('awbotdshKnowledge') as { personas?: () => Promise<Array<{ id: string; name: string; prompt: string }>> } | undefined
        return (await kb?.personas?.()) ?? []
      },
      knowledge: query => Promise.resolve(knowledge.context(query)),
    },
  })
  ctx.effect(() => startMailTimer(mail.engine, (message) => { ctx.logger.warn(`智慧分析邮箱定时处理失败：${message}`) }), 'awbotdsh-intelligent-ecosystem: 邮箱定时处理')
  // 会议：邀请制小会议室；身份取本机 P2P 节点，未开通 P2P 时创建/加入会被拒绝。
  const meeting = new MeetingService({
    identity: () => bigdata?.identityNode() ?? null,
    baseUrl: () => `${ctx.webServer.protocol}//${ctx.webServer.host}:${ctx.webServer.port ?? ''}`,
  })
  ctx.effect(() => () => meeting.dispose())
  registerRoutes(ctx, service, intel, corpus, prospect, analyses, daily, mail, meeting)
  registerAppCenterRoutes(ctx)

  // 小世界 Host 业务：沿用 /api/awbotdsh/small-world 路径，客户端无需改协议。
  const world = createWorldSession(ctx)
  registerWorldRoutes(ctx, world)
  // 世界域服务：下游插件（如秘境奇遇）按契约取用，不 import 生态内部实现。
  ctx.effect(() => ctx.provide('awbotdshWorld', world))
  // 能力发现：契约版本、实际可用能力与面板 id，供下游做兼容判定。
  const ecosystemInfo: EcosystemInfo = {
    version: ECOSYSTEM_API_VERSION,
    capabilities: ECOSYSTEM_CAPABILITIES,
    panelIds: ECOSYSTEM_PANEL_IDS,
  }
  ctx.effect(() => ctx.provide('awbotdshEcosystemInfo', ecosystemInfo))
  // 任务桥：把世界待处理项同步到宿主任务管理；宿主没有 Schedule 时自动降级。
  const tasks = createTaskBridge({
    runtime: {
      social: (action, input) => world.social(action, input ?? {}),
      listPendingComments: () => world.listPendingComments(),
    },
    host: ctx.get('schedule', false) as TaskHost | undefined,
    store: new TaskBridgeFileStore(join(ecosystemRoot(), 'tasks', 'bridge.json')),
    intervalMs: 5 * 60 * 1000,
    log: (level, message) => {
      if (level === 'warn') ctx.logger.warn(message)
      else ctx.logger.info(message)
    },
  })
  void tasks.start().then(() => tasks.reconcile()).catch((error: unknown) => {
    ctx.logger.warn(`任务桥启动失败：${error instanceof Error ? error.message : String(error)}`)
  })
  ctx.effect(() => () => tasks.dispose())

  // P2P 公共服务：与大数据同一张 DHT 网；大数据未启动时降级为「尚未启动」，不另建身份。
  const p2p = createP2PService({
    dht: bigdata?.dhtNode() ?? null,
    identity: bigdata?.identityNode() ?? null,
    ipv6Gate: async () => {
      const env = ctx.get('awbotdshEnv') as { ipv6Gate?: (fresh?: boolean) => Promise<Ipv6GateLike> } | undefined
      return env?.ipv6Gate ? await env.ipv6Gate(false) : null
    },
    ipv4Available: () => Promise.resolve(true),
    logger: { warn: (message) => { ctx.logger.warn(message) } },
  })
  ctx.effect(() => ctx.provide('awbotdshP2P', p2p))

  // 数字资产：云盘台账 + 做种记录 + 旧小世界数据迁移；公开分享面沿用旧 token。
  const assets = await AssetsService.create(ctx, {
    baseUrl: () => `${ctx.webServer.protocol}//${ctx.webServer.host}:${ctx.webServer.port ?? ''}`,
  })
  ctx.effect(() => () => { assets.dispose() }, 'awbotdsh-intelligent-ecosystem: 数字资产库句柄')
  registerAssetsRoutes(ctx, assets)
  // P2P 资产下载的模型入口：复用同一个 assets 实例，宿主缺少该能力时工具自身返回可行动错误。
  try {
    for (const definition of assetNetworkDownloadTools(assets)) {
      ctx.effect(() => ctx.tools.register(definition))
    }
  } catch (error) {
    ctx.logger.warn(`资产网络下载工具未注册：${error instanceof Error ? error.message : String(error)}`)
  }

  // 互惠准入：一键开关 + 三维贡献探测；账本与桥接共享同一份状态文件。
  const { reciprocity, ledger } = await createHostReciprocity(ctx)
  ctx.effect(() => ctx.provide('awbotdshReciprocity', reciprocity))
  ctx.effect(() => ctx.provide('awbotdshLedger', ledger))
  registerReciprocityRoutes(ctx, reciprocity, join(ecosystemRoot(), 'market', 'audit.jsonl'), ledger)
  // 插件级票据：HMAC 密钥独立持久化；房间/下载票据都由它签发。
  const tickets = await createHostTicketService()
  ctx.effect(() => ctx.provide('awbotdshTickets', tickets))
  registerRoomTicketRoutes(ctx, join(ecosystemRoot(), 'market', 'audit.jsonl'))

  // 营销工具（原 awbotdsh-marketing 插件已并入）：GEO、技能库与长文创作、SEO、分发、AI 获客、企微 SCRM、达人建联、Google 潜客、出海导航。
  await applyMarketing(ctx)

  ctx.effect(() => ctx.skills.register({
    name: INSIGHT_SKILL_NAME,
    description: INSIGHT_SKILL_DESCRIPTION,
    source: 'runtime',
    content: INSIGHT_SKILL_CONTENT,
    whenToUse: INSIGHT_SKILL_WHEN_TO_USE,
  }))
  ctx.logger.info('智慧分析已启用：/insight（本机为主 + 共享网络 + 官方兜底）')
}
