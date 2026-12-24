/**
 * 新媒体矩阵运营的 MCP Server 工具面。
 *
 * 同一份工具定义有两个出口：
 * - 宿主进程内：由 hub-mcp.ts 把它注册到 ctx.mcpManager（默认出现在 MCP Hub）；
 * - 独立 stdio 进程：runtime/mcp/hub-mcp/index.ts 以 JSON-RPC 调用，经 AWBOT_HUB_CONTROL_URL
 *   转发到本插件的 `/api/marketing/hub/mcp/*` 接口。
 *
 * 工具只做只读查询与显式动作；写操作仍受宿主审批与风控约束。
 */
export interface HubMcpTool {
  name: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, Record<string, unknown>>; required?: string[]; additionalProperties: false }
}

export interface HubMcpHandlers {
  overview: () => Promise<unknown>
  accounts: () => Promise<unknown>
  monitors: (platform?: string) => Promise<unknown>
  collections: () => Promise<unknown>
  growth: () => Promise<unknown>
  queue: () => Promise<unknown>
  notifications: () => Promise<unknown>
  douyinStatus: () => Promise<unknown>
  douyinVideoText: (videoId: string) => Promise<unknown>
  /** 通用内部能力调用：读到本插件 hub 的动作面（analytics、drafts、assets、engagement…）。 */
  invoke: (action: string, args: Record<string, unknown>) => Promise<unknown>
  /** 可用的内部动作清单（来自 HubService.meta），用于动态生成工具。 */
  catalog: () => Promise<Array<{ domain: string; action: string; write: boolean }>>
}

type Row = [name: string, description: string, properties: Record<string, Record<string, unknown>>, required?: string[]]

export const HUB_MCP_TOOLS: HubMcpTool[] = ([
  ['hub.overview', 'Read the cross-platform matrix overview: account counts, fans, captured works and active tasks.', {}],
  ['hub.accounts', 'List matrix accounts with platform, status, followers and role.', {}],
  ['hub.monitors', 'List profile / comment / danmaku monitors, optionally filtered by platform.', { platform: { type: 'string', maxLength: 40 } }],
  ['hub.collections', 'List keyword and feed collection jobs with their counts and status.', {}],
  ['hub.growth', 'List growth watches, recent snapshots and alert counts.', {}],
  ['hub.queue', 'List queued, running, risk-delayed, failed and finished tasks.', {}],
  ['hub.notifications', 'List notification channels, webhook subscriptions and recent deliveries.', {}],
  ['hub.douyin.status', 'Report the local Douyin official CLI (douyin-open-cli) install, version and authorization status. Read-only.', {}],
  ['hub.douyin.videoText', 'Read the official high-quality transcript of one of your own Douyin videos through the official CLI. Read-only; requires the CLI to be installed and authorized.', { videoId: { type: 'string', description: 'Numeric Douyin video ID from the video list' } }],
  // 通用内部能力入口：这些工具调用的是本插件自己的 hub 动作，不经任何外部云服务。
  ['hub.analytics.account', 'Read one matrix account\'s analytics snapshot (fans, works, plays, likes, comments) from the local plugin.', { platform: { type: 'string' }, accountId: { type: 'number' } }],
  ['hub.analytics.trend', 'Read a metric trend for an account or work from locally stored snapshots.', { scope: { type: 'string', enum: ['ACCOUNT', 'WORK'] }, refId: { type: 'string' }, metric: { type: 'string' }, days: { type: 'number' } }],
  ['hub.drafts.list', 'List drafts in a draft group (workspace), optionally filtered by media tab and keyword.', { groupId: { type: 'number' }, tab: { type: 'string' }, keyword: { type: 'string' } }],
  ['hub.aiDraft.plan', 'Plan platform-adapted drafts (titles, captions, topics, media prompts, shot list) with the user-selected model. Returns plans; nothing is published.', { mode: { type: 'string', enum: ['video', 'image-text'] }, prompt: { type: 'string' }, platforms: { type: 'array', items: { type: 'string' } }, count: { type: 'number' }, model: { type: 'string', description: 'provider::model chosen by the user' } }, ['prompt', 'model']],
  ['hub.assets.list', 'List media assets stored in the digital-asset local repository.', { groupId: { type: 'number' }, kind: { type: 'string' }, keyword: { type: 'string' } }],
  ['hub.engagement.tasks', 'List engagement tasks (reply, comment, like, follow, repost) and their status.', { status: { type: 'string' } }],
  ['hub.matrixPlan.list', 'List matrix publish plans with their status and bound accounts.', {}],
  ['hub.sniff.list', 'List resources captured from the built-in browser (video, audio, image, m3u8, live, docs) with type and download status.', { type: { type: 'string' }, keyword: { type: 'string' } }],
  ['hub.download.tasks', 'List download tasks with progress, speed, status and local paths in the digital-asset repo.', { status: { type: 'string' } }],
  ['hub.publish.calendar', 'Read the publish calendar for a month, grouped by day.', { month: { type: 'string', description: 'yyyy-mm' } }],
  ['hub.report.summary', 'Summarize works and engagement per platform for a range (7d/30d/90d) from local data.', { range: { type: 'string', enum: ['7d', '30d', '90d'] } }],
  ['hub.insights.topics', 'Rank trending topics, dark-horse works, format duration buckets and account overlap from local snapshots.', { platform: { type: 'string' } }],
  ['hub.skills.list', 'List the local creative skills (image/video generation, editing, translation, analysis) ported into the plugin.', {}],
  ['hub.talent.meta', 'Read the creator-outreach resource catalog (needs the AIPDD API key).', {}],
  ['hub.publish.records', 'List publish records (drafts, queued, running, done, failed) with status and platform.', { status: { type: 'string' }, platform: { type: 'string' } }],
  ['hub.risk.status', 'Report risk-control configuration, per-account status and today\'s event count.', {}],
  ['hub.credentials.health', 'Report platform credential health (active, expiring, expired, revoked) without exposing tokens.', {}],
  ['hub.leads.list', 'List the shared lead pool ranked by score, optionally filtered by grade, status, industry or keyword.', { grade: { type: 'string', enum: ['A', 'B', 'C'] }, status: { type: 'string' }, industry: { type: 'string' }, keyword: { type: 'string' } }],
  ['hub.compliance.scan', 'Scan marketing copy for forbidden absolute claims and industry risk words. Returns matches with context, HARD/SOFT counts and a PASS/REVIEW/REJECT verdict.', { text: { type: 'string', description: 'Copy to check' } }, ['text']],
  ['hub.growth.funnel', 'Compute funnel conversion rates and the weakest stage from stage counts (impression, click, engage, follow, inquiry, deal).', { counts: { type: 'object', description: 'Stage key to count' } }, ['counts']],
  ['hub.projectSales.score', 'Score a project opportunity out of 100 (need 35, stage 20, timeliness 15, amount 10, region 10, contact 10) and return a grade with per-dimension reasons.', { opportunity: { type: 'object', description: 'Opportunity fields' } }, ['opportunity']],
  ['hub.videoPackage.compose', 'Compose a short-video production package (fact sheet, material ledger, consistency lock, storyboard, full generation prompt, handoff) from business facts and materials. Nothing is generated or published.', { subject: { type: 'string' }, city: { type: 'string' }, business: { type: 'string' }, audience: { type: 'string' }, goal: { type: 'string' }, materials: { type: 'array', items: { type: 'string' } }, verified: { type: 'array', items: { type: 'string' } }, action: { type: 'string' }, duration: { type: 'number', enum: [15, 30, 60] } }, ['subject', 'audience']],
  ['hub.videoPackage.check', 'Validate a video prompt: continuous timeline equal to the duration, six shot fields, light ratio, camera quantification, spoken-word limit, forbidden promises, CTA, material mapping, BGM BPM.', { text: { type: 'string' }, duration: { type: 'number' } }, ['text']],
  ['hub.videoBrief.route', 'Decide the video route (generate, animate, interpolate, references, edit, extend, compose) from the request features and return a clarification when first and last frames conflict.', { hasExistingClip: { type: 'boolean' }, extendOneClip: { type: 'boolean' }, joinClips: { type: 'boolean' }, hasLastImage: { type: 'boolean' }, hasOpeningImage: { type: 'boolean' }, hasOrderedReferences: { type: 'boolean' }, promptOnly: { type: 'boolean' } }],
  ['hub.productionCard.build', 'Build a six-field production card: work, per-call lines with a stable request id, arithmetic total from caller-supplied unit costs, call count, if-stop and if-balance-short notes.', { work: { type: 'string' }, calls: { type: 'array', items: { type: 'object' } } }, ['work', 'calls']],
  ['hub.oneFile.plan', 'Plan a one-file delivery: announcement, join as its own card line, batches over the clip cap, muted clips, narration and subtitle checks, and SRT shift rule.', { clips: { type: 'array', items: { type: 'object' } }, maxClips: { type: 'number' }, maxTotalSec: { type: 'number' }, narrationSec: { type: 'number' } }, ['clips']],
  ['hub.article.archive', 'Turn an already-fetched article page (WeChat MP and similar) into Markdown with metadata and an ordered unique image list. Fetching is done by the host web capability, not this tool.', { html: { type: 'string' }, url: { type: 'string' } }, ['html', 'url']],
  ['hub.localGeo.plan', 'Plan a local-business AI-search strategy: keyword groups (local, intent, customer-style), map verification queries and AI test questions from a merchant profile.', { profile: { type: 'object', description: 'name, address, phone, business, keywords[]' } }, ['profile']],
  ['hub.localGeo.week', 'Build a 7-day local media content plan (angle, title, outline, 500-word floor) for a merchant profile.', { profile: { type: 'object' } }, ['profile']],
  ['hub.localGeo.media', 'Recommend provincial, city and local self-media channels for an industry and city, with a warning when the industry does not match.', { industry: { type: 'string' }, city: { type: 'string' } }, ['industry']],
  ['hub.localGeo.check', 'Check an article: 500+ chars, consistent name, address and phone, no unverifiable promises, at least one industry keyword.', { text: { type: 'string' }, profile: { type: 'object' } }, ['text', 'profile']],
  ['hub.collect.inspect', 'Inspect a social link: platform, kind (work/profile/search/short), id, and issues such as a missing xsec_token.', { url: { type: 'string' } }, ['url']],
  ['hub.collect.quote', 'Quote a collection run: billing unit, estimate and precharge from intent and count/pages.', { intent: { type: 'string' }, count: { type: 'number' }, pages: { type: 'number' }, expandReplies: { type: 'number' } }, ['intent']],
] satisfies Row[]).map(([name, description, properties, required = []]) => ({
  name,
  description,
  inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false },
}))

export function createHubMcpHandlers (load: () => Promise<HubMcpSource>): HubMcpHandlers {
  return {
    overview: async () => (await load()).overview(),
    accounts: async () => (await load()).accounts(),
    monitors: async platform => (await load()).monitors(platform),
    collections: async () => (await load()).collections(),
    growth: async () => (await load()).growth(),
    queue: async () => (await load()).queue(),
    notifications: async () => (await load()).notifications(),
    douyinStatus: async () => (await load()).douyinStatus(),
    douyinVideoText: async videoId => (await load()).douyinVideoText(videoId),
    invoke: async (action, args) => (await load()).invoke(action, args),
    catalog: async () => (await load()).catalog(),
  }
}

/** 独立进程里由它从本地/远程加载真实数据；同一接口两个出口共用。 */
export interface HubMcpSource {
  overview: () => Promise<unknown>
  accounts: () => Promise<unknown>
  monitors: (platform?: string) => Promise<unknown>
  collections: () => Promise<unknown>
  growth: () => Promise<unknown>
  queue: () => Promise<unknown>
  notifications: () => Promise<unknown>
  douyinStatus: () => Promise<unknown>
  douyinVideoText: (videoId: string) => Promise<unknown>
  /** 通用内部能力调用：读到本插件 hub 的动作面。 */
  invoke: (action: string, args: Record<string, unknown>) => Promise<unknown>
  /** 可用的内部动作清单，用于动态生成工具。 */
  catalog: () => Promise<Array<{ domain: string; action: string; write: boolean }>>
}

/** 按工具名分派参数；未知工具返回明确的错误。 */
export async function callHubMcpTool (handlers: HubMcpHandlers, name: string, args: Record<string, unknown>): Promise<unknown> {
  switch (name) {
    case 'hub.overview': return handlers.overview()
    case 'hub.accounts': return handlers.accounts()
    case 'hub.monitors': return handlers.monitors(typeof args.platform === 'string' ? args.platform : undefined)
    case 'hub.collections': return handlers.collections()
    case 'hub.growth': return handlers.growth()
    case 'hub.queue': return handlers.queue()
    case 'hub.notifications': return handlers.notifications()
    case 'hub.douyin.status': return handlers.douyinStatus()
    case 'hub.douyin.videoText': return handlers.douyinVideoText(String(args.videoId ?? ''))
    // 以下工具全部调用本插件自己的内部动作，不经任何外部云服务。
    case 'hub.analytics.account': return handlers.invoke('analytics/account', args)
    case 'hub.analytics.trend': return handlers.invoke('analytics/trend', args)
    case 'hub.drafts.list': return handlers.invoke('drafts', args)
    case 'hub.aiDraft.plan': return handlers.invoke('ai-draft/plan', args)
    case 'hub.assets.list': return handlers.invoke('assets', args)
    case 'hub.engagement.tasks': return handlers.invoke('engagement/tasks', args)
    case 'hub.matrixPlan.list': return handlers.invoke('matrix-plan', args)
    case 'hub.sniff.list': return handlers.invoke('sniff', args)
    case 'hub.download.tasks': return handlers.invoke('dl', args)
    case 'hub.publish.calendar': return handlers.invoke('publish', { view: 'calendar', ...args })
    case 'hub.report.summary': return handlers.invoke('report', args)
    case 'hub.insights.topics': return handlers.invoke('insights', args)
    case 'hub.skills.list': return handlers.invoke('hub-skills', args)
    case 'hub.talent.meta': return handlers.invoke('talent/meta', args)
    case 'hub.publish.records': return handlers.invoke('publish', { view: 'records', ...args })
    case 'hub.risk.status': return handlers.invoke('risk', args)
    case 'hub.credentials.health': return handlers.invoke('credentials/health', args)
    case 'hub.leads.list': return handlers.invoke('leads', args)
    case 'hub.compliance.scan': return handlers.invoke('compliance/scan', args)
    case 'hub.growth.funnel': return handlers.invoke('growth-playbook/funnel', args)
    case 'hub.projectSales.score': return handlers.invoke('project-sales/score', args)
    case 'hub.videoPackage.compose': return handlers.invoke('video-package/compose', args)
    case 'hub.videoPackage.check': return handlers.invoke('video-package/check', args)
    case 'hub.videoBrief.route': return handlers.invoke('video-brief/route', args)
    case 'hub.productionCard.build': return handlers.invoke('production-card/build', args)
    case 'hub.oneFile.plan': return handlers.invoke('production-card/one-file', args)
    case 'hub.article.archive': return handlers.invoke('video-brief/article', args)
    case 'hub.localGeo.plan': return handlers.invoke('local-geo/plan', args)
    case 'hub.localGeo.week': return handlers.invoke('local-geo/seven-day', args)
    case 'hub.localGeo.media': return handlers.invoke('local-geo/media', args)
    case 'hub.localGeo.check': return handlers.invoke('local-geo/article-check', args)
    case 'hub.collect.inspect': return handlers.invoke('collection-brief/inspect', args)
    case 'hub.collect.quote': return handlers.invoke('collection-brief/quote', args)
    default: throw new Error(`未知工具：${name}`)
  }
}

/**
 * 把工具面注册成宿主 MCP server（默认出现在 MCP Hub）。
 * 通过 ctx.mcpManager.register(name, entry) 注册：同名已存在时跳过（幂等），
 * 只存在于内存、不写用户配置，随插件生命周期注销。
 */
export function registerHubMcpServer (
  manager: McpManagerLike | undefined,
  handlers: HubMcpHandlers,
): (() => void) | undefined {
  if (!manager || typeof manager.register !== 'function') return undefined
  const tools = HUB_MCP_TOOLS.map(tool => ({
    ...tool,
    handler: (args: Record<string, unknown>) => callHubMcpTool(handlers, tool.name, args),
  }))
  try {
    return manager.register('hub-matrix', { tools })
  } catch {
    // 同名 server 已存在：保留既有注册，不重复安装。
    return undefined
  }
}

/** ctx.mcpManager 的最小面（宿主提供，未安装时缺省）。 */
export interface McpManagerLike {
  register?: (name: string, entry: unknown) => () => void
}
