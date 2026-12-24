#!/usr/bin/env node
/**
 * 新媒体矩阵运营的 stdio MCP server：把 hub-mcp-tools.ts 的工具面暴露给外部 MCP 客户端。
 *
 * 数据来源与宿主进程内的 MCP 注册相同：经 AWBOT_HUB_CONTROL_URL 指向本插件的
 * `/api/marketing/hub/mcp/call` 接口转发（body 为 { name, args }），
 * 不直连数据库、不开浏览器、不直接调模型。
 */
import { createInterface } from 'node:readline'

const BASE = (process.env.AWBOT_HUB_CONTROL_URL || 'http://127.0.0.1:1690').replace(/\/$/, '')

interface ToolDefinition {
  name: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[]; additionalProperties: false }
}

/** 工具清单与宿主进程内的 HUB_MCP_TOOLS 保持一致（tests/marketing/hub-mcp-tools.host.spec.ts 会校验两边）。 */
const TOOL_ROWS: Array<[string, string, Record<string, Record<string, unknown>>, string[]?]> = [
  ['hub.overview', 'Read the cross-platform matrix overview.', {}],
  ['hub.accounts', 'List matrix accounts.', {}],
  ['hub.monitors', 'List monitors, optionally by platform.', { platform: { type: 'string' } }],
  ['hub.collections', 'List collection jobs.', {}],
  ['hub.growth', 'List growth watches and alerts.', {}],
  ['hub.queue', 'List queued and running tasks.', {}],
  ['hub.notifications', 'List notification channels and webhooks.', {}],
  ['hub.douyin.status', 'Douyin official CLI install and authorization status.', {}],
  ['hub.douyin.videoText', 'Read the official transcript of one of your Douyin videos.', { videoId: { type: 'string' } }],
  ['hub.analytics.account', 'Read an account analytics snapshot.', { platform: { type: 'string' }, accountId: { type: 'number' } }],
  ['hub.analytics.trend', 'Read a metric trend from snapshots.', { scope: { type: 'string' }, refId: { type: 'string' }, metric: { type: 'string' }, days: { type: 'number' } }],
  ['hub.drafts.list', 'List drafts in a workspace.', { groupId: { type: 'number' }, tab: { type: 'string' }, keyword: { type: 'string' } }],
  ['hub.aiDraft.plan', 'Plan platform-adapted drafts with the user-selected model.', { mode: { type: 'string' }, prompt: { type: 'string' }, platforms: { type: 'array' }, count: { type: 'number' }, model: { type: 'string' } }, ['prompt', 'model']],
  ['hub.assets.list', 'List media assets in the local repo.', { groupId: { type: 'number' }, kind: { type: 'string' }, keyword: { type: 'string' } }],
  ['hub.engagement.tasks', 'List engagement tasks.', { status: { type: 'string' } }],
  ['hub.matrixPlan.list', 'List matrix publish plans.', {}],
  ['hub.sniff.list', 'List sniffed resources.', { type: { type: 'string' }, keyword: { type: 'string' } }],
  ['hub.download.tasks', 'List download tasks.', { status: { type: 'string' } }],
  ['hub.publish.calendar', 'Read the publish calendar.', { month: { type: 'string' } }],
  ['hub.report.summary', 'Summarize works per platform.', { range: { type: 'string' } }],
  ['hub.insights.topics', 'Rank topics and dark horses.', { platform: { type: 'string' } }],
  ['hub.skills.list', 'List local creative skills.', {}],
  ['hub.talent.meta', 'Read creator-outreach catalog (needs AIPDD key).', {}],
  ['hub.publish.records', 'List publish records.', { status: { type: 'string' }, platform: { type: 'string' } }],
  ['hub.risk.status', 'Report risk control status.', {}],
  ['hub.credentials.health', 'Report credential health without tokens.', {}],
  ['hub.leads.list', 'List the shared lead pool by grade, status, industry or keyword.', { grade: { type: 'string' }, status: { type: 'string' }, industry: { type: 'string' }, keyword: { type: 'string' } }],
  ['hub.compliance.scan', 'Scan copy for forbidden claims and risk words.', { text: { type: 'string' } }],
  ['hub.growth.funnel', 'Compute funnel rates and the weakest stage.', { counts: { type: 'object' } }],
  ['hub.projectSales.score', 'Score a project opportunity out of 100.', { opportunity: { type: 'object' } }],
  ['hub.videoPackage.compose', 'Compose a short-video production package.', { subject: { type: 'string' }, audience: { type: 'string' }, duration: { type: 'number' } }],
  ['hub.videoPackage.check', 'Validate a video prompt.', { text: { type: 'string' }, duration: { type: 'number' } }],
  ['hub.article.archive', 'Turn fetched article HTML into Markdown.', { html: { type: 'string' }, url: { type: 'string' } }],
  ['hub.localGeo.plan', 'Plan local AI-search keywords.', { profile: { type: 'object' } }],
  ['hub.localGeo.week', 'Build a 7-day local media plan.', { profile: { type: 'object' } }],
  ['hub.localGeo.media', 'Recommend local media channels.', { industry: { type: 'string' }, city: { type: 'string' } }],
  ['hub.localGeo.check', 'Check a local media article.', { text: { type: 'string' }, profile: { type: 'object' } }],
  ['hub.collect.inspect', 'Inspect a social link.', { url: { type: 'string' } }],
  ['hub.collect.quote', 'Quote a collection run.', { intent: { type: 'string' }, count: { type: 'number' }, pages: { type: 'number' } }],
]

const tools: ToolDefinition[] = TOOL_ROWS.map(([name, description, properties, required]) => ({
  name,
  description,
  inputSchema: { type: 'object', properties, ...(required && required.length ? { required } : {}), additionalProperties: false },
}))

async function callTool (name: string, args: Record<string, unknown>): Promise<string> {
  const response = await fetch(`${BASE}/api/marketing/hub/mcp/call`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, args }),
  })
  if (!response.ok) throw new Error(`控制接口返回 HTTP ${response.status}`)
  return JSON.stringify(await response.json())
}

const reader = createInterface({ input: process.stdin })
let buffer = ''

reader.on('line', (line) => {
  buffer += line
  let message: { id?: number | string; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } }
  try { message = JSON.parse(buffer) } catch { return }
  buffer = ''
  const reply = (result: unknown): void => {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id ?? null, result }) + '\n')
  }
  const fail = (error: unknown): void => {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id ?? null, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } }) + '\n')
  }
  if (message.method === 'initialize') {
    reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'hub-matrix', version: '1.0.0' } })
  } else if (message.method === 'tools/list') {
    reply({ tools })
  } else if (message.method === 'tools/call') {
    callTool(message.params?.name ?? '', message.params?.arguments ?? {})
      .then(text => reply({ content: [{ type: 'text', text }] }))
      .catch(fail)
  } else if (message.id !== undefined) {
    fail(new Error(`不支持的方法：${message.method}`))
  }
})
