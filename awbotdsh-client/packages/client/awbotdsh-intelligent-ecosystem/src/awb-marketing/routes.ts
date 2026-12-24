/* oxlint-disable typescript/no-confusing-void-expression -- 路由处理器以 return 提前结束；send 写响应并返回 void */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { createPanelHost, readJsonBody } from '@aipdd/dsh-awbotdsh-host-kit'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import type { MarketingService } from './service.ts'
import { funnelMetrics, roiBreakdown, sentimentAlert } from './kpi.ts'
import { handleCreator } from './creatorhub/routes.ts'
import { CreatorService } from './creatorhub/service.ts'

const MAX_BODY = 2 * 1024 * 1024
/** 知识库附件/图片以 base64 随 JSON 提交，单独放宽上限。 */
const MAX_GEO_BODY = 48 * 1024 * 1024
/** 自媒体素材上传包含 base64 原文件，单独放宽上限（素材本身仍按 materials.ts 的上限校验）。 */
const MAX_CREATOR_BODY = 96 * 1024 * 1024
type Handler = WebRoute['handler']

/**
 * 包根：源码树里本文件在 src/awb-marketing/，打包后代码被拍平进 lib/。
 * 两处相对层数不同，所以按 panel/marketing.html 实际所在位置向上查找，而不是写死层数。
 */
function resolvePackageRoot (): URL {
  let dir = new URL('.', import.meta.url)
  for (let level = 0; level < 4; level += 1) {
    if (existsSync(new URL('panel/marketing.html', dir))) return dir
    dir = new URL('../', dir)
  }
  return new URL('../../', import.meta.url)
}
const PACKAGE_ROOT = resolvePackageRoot()

const host = createPanelHost({
  packageRoot: PACKAGE_ROOT,
  // 营销面板资源是 panel/ 下的 .js 源文件（不经 build-panel 的 .ts→dist），用 marketing- 前缀区分。
  staticFiles: [
    'marketing-panel.css', 'marketing-locales.js', 'hub-core.js',
    'hub-views-overview.js', 'hub-views-media.js', 'hub-views-accounts.js',
    'hub-views-hub.js', 'hub-views-growth.js',
    'hub-views-publish.js', 'hub-views-queue.js', 'hub-views-download.js', 'hub-views-risk.js',
    'hub-views-notify.js', 'hub-views-settings.js', 'hub-views-talent.js',
    'hub-views-leads.js', 'hub-views-video-package.js', 'hub-views-production-plan.js', 'hub-views-local-geo.js', 'hub-views-drafts.js', 'hub-leads-acq.js',
    'hub-views-resource.js', 'hub-views-report.js', 'hub-views-playbooks.js',
    'marketing-app.js', 'marketing-icon.svg',
  ],
  csp: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'self'",
})
const STATIC_FILES = host.staticFiles
const send = (res: ServerResponse, status: number, body: unknown): void => host.sendJson(res, status, body)
/** 营销面板自己的 HTML（不是智慧分析的 panel.html）。 */
async function sendMarketingPanel (res: ServerResponse, head: boolean): Promise<void> {
  const html = await readFile(new URL('panel/marketing.html', PACKAGE_ROOT), 'utf8')
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'self'",
    'cache-control': 'no-store',
  })
  res.end(head ? undefined : html)
}

async function readBody (req: IncomingMessage): Promise<Record<string, unknown>> {
  return readJsonBody(req, MAX_BODY)
}

/** 请求体字段可能是任意 JSON：只接受有限数值，其余按 0 处理。 */
function numAny (value: unknown): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return Number.isFinite(parsed) ? parsed : 0
}

function num (value: string | null): number {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

export function registerRoutes (ctx: Context, service: MarketingService, creatorService?: CreatorService): void {
  // 自媒体运营与营销工具共用数据目录与面板，但各自维护一份本地库。
  const creator = creatorService ?? CreatorService.create(ctx, () => service.getSettings())
  const panel: Handler = async (req, res, peer) => {
    if (!host.isOwner(peer)) {
      send(res, 403, { error: '仅宿主所有者可访问「营销工具」' })
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(res, 405, { error: '不支持的方法' })
      return
    }
    await sendMarketingPanel(res, req.method === 'HEAD')
  }

  // 面板引用的资源名不带 marketing- 前缀（/marketing/app.ts 等），这里做映射。
  const STATIC_ALIASES: Record<string, string> = {
    'panel.css': 'marketing-panel.css',
    'locales.js': 'marketing-locales.js',
    'hub-core.js': 'hub-core.js',
    'app.js': 'marketing-app.js',
    'icon.svg': 'marketing-icon.svg',
  }
  const statics: WebRoute[] = STATIC_FILES.map(name => ({
    kind: 'exact',
    path: `/marketing/${(Object.keys(STATIC_ALIASES)).find(key => STATIC_ALIASES[key] === name) ?? name}`,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (!host.isOwner(peer)) {
        send(res, 403, { error: '仅宿主所有者可访问「营销工具」' })
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        send(res, 405, { error: '不支持的方法' })
        return
      }
      if (!await host.sendStatic(res, name, req.method === 'HEAD')) {
        send(res, 404, { error: '资源不存在' })
      }
    },
  }))

  const api: WebRoute = {
    kind: 'prefix',
    path: '/api/marketing',
    auth: 'required',
    handler: async (req, res, peer) => {
      const reply = (status: number, body: unknown): void => { send(res, status, body) }
      try {
        if (!host.isOwner(peer)) {
          reply(403, { error: '仅宿主所有者可访问「营销工具」' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://local')
        const action = url.pathname.slice('/api/marketing'.length).replace(/^\/+/, '')
        // 自媒体运营：creator/* 交给本域分发；素材上传的 body 上限单独放宽。
        if (action.startsWith('creator/')) {
          const handled = await handleCreator(
            req,
            res,
            url,
            action.slice('creator/'.length),
            creator,
            req2 => readJsonBody(req2, MAX_CREATOR_BODY),
            (target, status, payload) => send(target, status, payload),
          )
          if (handled) return
          reply(404, { error: '接口不存在' })
          return
        }
        if (req.method === 'GET') {
          if (action === '' || action === 'state') return reply(200, await service.state())
          if (action === 'hub' || action.startsWith('hub/')) {
            return reply(200, action === 'hub'
              ? await service.hubApi().meta()
              : await service.hubApi().read(action.slice('hub/'.length), url.searchParams))
          }
          if (action === 'models') return reply(200, await service.models())
          if (action === 'knowledge/projects') return reply(200, { projects: service.knowledgeProjects() })
          if (action === 'project') return reply(200, await service.projectDetail(num(url.searchParams.get('id'))))
          if (action === 'report') {
            return reply(200, service.report(
              num(url.searchParams.get('projectId')),
              num(url.searchParams.get('batchId')),
            ))
          }
          if (action === 'dashboard') return reply(200, await service.geoDashboard(num(url.searchParams.get('projectId'))))
          if (action === 'task/monitor') return reply(200, await service.geoTaskMonitor(num(url.searchParams.get('taskId'))))
          if (action === 'observations') return reply(200, service.observations(num(url.searchParams.get('batchId'))))
          if (action === 'auto') return reply(200, service.autoStatus(num(url.searchParams.get('projectId'))))
          if (action === 'skills') return reply(200, service.skillsState())
          if (action === 'objection') return reply(200, await service.objectionState())
          if (action === 'objection/search') {
            const query: Record<string, string | string[]> = {}
            for (const [key, value] of url.searchParams.entries()) {
              const existing = query[key]
              if (Array.isArray(existing)) existing.push(value)
              else if (typeof existing === 'string') query[key] = [existing, value]
              else query[key] = value
            }
            return reply(200, service.searchObjectionRecords(query))
          }
          if (action === 'articles') return reply(200, service.articleState())
          if (action === 'seo') return reply(200, await service.seoState())
          if (action === 'acq') return reply(200, service.acquisitionState())
          if (action === 'acq/channels') return reply(200, service.acqChannelCatalog())
          if (action === 'acq/tasks') return reply(200, service.acqTasks())
          if (action === 'acq/task') return reply(200, service.acqTask(num(url.searchParams.get('id'))))
          if (action === 'scrm') return reply(200, service.scrmState())
          if (action === 'acq/lead') return reply(200, service.acqLeadDetail(num(url.searchParams.get('id'))))
          if (action === 'nav') return reply(200, service.navState())
          if (action === 'distribution') return reply(200, service.distributionState())
          if (action === 'distribution/detail') return reply(200, service.distributionDetail(num(url.searchParams.get('id'))))
          if (action === 'wechat') return reply(200, await service.wechatState())
          if (action === 'growth') {
            const type = url.searchParams.get('type')
            return reply(200, service.growthState(type === 'GOOGLE' ? type : 'KOL'))
          }
          if (action === 'connections/meta') return reply(200, await service.connectionsMeta())
          if (action === 'connections') {
            const query: Record<string, string | string[]> = {}
            for (const [key, value] of url.searchParams.entries()) {
              const existing = query[key]
              if (Array.isArray(existing)) existing.push(value)
              else if (typeof existing === 'string') query[key] = [existing, value]
              else query[key] = value
            }
            return reply(200, await service.connectionsResources(query))
          }
          if (action === 'connections/contact') {
            return reply(200, await service.connectionsContact(
              url.searchParams.get('sourceType') ?? '',
              url.searchParams.get('resourceId') ?? '',
            ))
          }
          return reply(404, { error: '接口不存在' })
        }
        if (req.method !== 'POST') {
          reply(405, { error: '不支持的方法' })
          return
        }
        const body = (action.startsWith('geo/') || action.startsWith('enterprise-kb') || action.startsWith('product-kb'))
          ? await readJsonBody(req, MAX_GEO_BODY)
          : await readBody(req)
        if (typeof body.model === 'string' && body.model.trim()) await service.assertPlatformModel(body.model)
        if (action === 'settings') return reply(200, await service.updateSettings(body))
        // 全链路指标与分维 ROI：纯计算，输入来自本请求体。
        if (action === 'kpi/funnel') {
          return reply(200, funnelMetrics({
            spend: numAny(body.spend),
            ...(body.impressions === undefined ? {} : { impressions: numAny(body.impressions) }),
            ...(body.clicks === undefined ? {} : { clicks: numAny(body.clicks) }),
            ...(body.orders === undefined ? {} : { orders: numAny(body.orders) }),
            revenue: numAny(body.revenue),
            ...(body.newCustomers === undefined ? {} : { newCustomers: numAny(body.newCustomers) }),
            ...(body.grossProfit === undefined ? {} : { grossProfit: numAny(body.grossProfit) }),
            ...(body.repeatOrders === undefined ? {} : { repeatOrders: numAny(body.repeatOrders) }),
            ...(body.cohortStart === undefined ? {} : { cohortStart: numAny(body.cohortStart) }),
            ...(body.cohortRetained === undefined ? {} : { cohortRetained: numAny(body.cohortRetained) }),
          }))
        }
        if (action === 'kpi/roi-breakdown') {
          const rows = Array.isArray(body.rows)
            ? body.rows.map((item) => {
              const row = item && typeof item === 'object' ? item as Record<string, unknown> : {}
              return { dimension: String(row.dimension ?? ''), spend: numAny(row.spend), revenue: numAny(row.revenue), ...(row.grossProfit === undefined ? {} : { grossProfit: numAny(row.grossProfit) }) }
            })
            : []
          return reply(200, roiBreakdown(rows))
        }
        if (action === 'kpi/sentiment-alert') {
          const items = Array.isArray(body.items)
            ? body.items.map((item) => {
              const row = item && typeof item === 'object' ? item as Record<string, unknown> : {}
              return { text: String(row.text ?? ''), score: numAny(row.score), ...(row.at === undefined ? {} : { at: String(row.at) }) }
            })
            : []
          return reply(200, sentimentAlert(items, {
            ...(body.negativeThreshold === undefined ? {} : { negativeThreshold: numAny(body.negativeThreshold) }),
            ...(body.minSamples === undefined ? {} : { minSamples: numAny(body.minSamples) }),
          }))
        }
        if (action.startsWith('hub/')) {
          return reply(200, await service.hubApi().write(action.slice('hub/'.length), body))
        }
        if (action === 'serp/key') return reply(200, await service.updateSerpKey(body))
        if (action === 'connections/add') {
          return reply(200, await service.addConnectionCreator(body))
        }
        if (action === 'models/sync') return reply(200, await service.syncPlatformModels())
        if (action === 'project/create') return reply(200, await service.createProject(body))
        if (action === 'project/update') return reply(200, await service.updateProject(Number(body.id || 0), body))
        if (action === 'project/delete') return reply(200, await service.removeProject(Number(body.id || 0)))
        if (action === 'project/auto') {
          return reply(200, await service.setAutoCollect(Number(body.id || 0), body.enabled === true))
        }
        if (action === 'project/collect') return reply(200, await service.collectNow(Number(body.id || 0)))
        if (action === 'project/quick-check') return reply(200, await service.quickGeoCheck(body))
        if (action === 'enterprise-kb/save') {
          return reply(200, await service.saveEnterpriseKb(Number(body.projectId || 0), body, Number(body.id || 0)))
        }
        if (action === 'enterprise-kb/delete') return reply(200, await service.removeEnterpriseKb(Number(body.id || 0)))
        if (action === 'product-kb/save') {
          return reply(200, await service.saveProductKb(Number(body.projectId || 0), body, Number(body.id || 0)))
        }
        if (action === 'product-kb/delete') return reply(200, await service.removeProductKb(Number(body.id || 0)))
        if (action === 'library/save') {
          return reply(200, await service.saveQuestionLibrary(Number(body.projectId || 0), body, Number(body.id || 0)))
        }
        if (action === 'library/delete') return reply(200, await service.removeQuestionLibrary(Number(body.id || 0)))
        if (action === 'question/batch') return reply(200, await service.createQuestionsBatch(Number(body.projectId || 0), body))
        if (action === 'geo/distill') return reply(200, await service.distillQuestions(Number(body.projectId || 0), body))
        if (action === 'task/save') {
          return reply(200, await service.saveGeoTask(Number(body.projectId || 0), body, Number(body.id || 0)))
        }
        if (action === 'task/delete') return reply(200, await service.removeGeoTask(Number(body.id || 0)))
        if (action === 'task/run') return reply(200, await service.runGeoTask(Number(body.id || 0)))
        if (action === 'collect/cancel') return reply(200, await service.cancelCollect(Number(body.runId || 0)))
        if (action === 'question/create') {
          return reply(200, await service.createQuestion(Number(body.projectId || 0), body))
        }
        if (action === 'question/update') return reply(200, await service.updateQuestion(Number(body.id || 0), body))
        if (action === 'question/delete') return reply(200, await service.removeQuestion(Number(body.id || 0)))
        if (action === 'batch/create') return reply(200, await service.createBatch(Number(body.projectId || 0), body))
        if (action === 'batch/update') return reply(200, await service.updateBatch(Number(body.id || 0), body))
        if (action === 'batch/delete') return reply(200, await service.removeBatch(Number(body.id || 0)))
        if (action === 'observation/create') return reply(200, await service.createObservation(Number(body.batchId || 0), body))
        if (action === 'observation/update') return reply(200, await service.updateObservation(Number(body.id || 0), body))
        if (action === 'observation/delete') return reply(200, await service.removeObservation(Number(body.id || 0)))
        if (action === 'topic/create') return reply(200, await service.createTopic(Number(body.projectId || 0), body))
        if (action === 'topic/update') return reply(200, await service.updateTopic(Number(body.id || 0), body))
        if (action === 'topic/delete') return reply(200, await service.removeTopic(Number(body.id || 0)))
        if (action === 'skill/run') {
          const inputs = body.inputs && typeof body.inputs === 'object' && !Array.isArray(body.inputs)
            ? body.inputs as Record<string, unknown>
            : {}
          return reply(200, await service.runSkill(
            typeof body.skillKey === 'string' ? body.skillKey : '',
            inputs,
            typeof body.model === 'string' ? body.model : undefined,
          ))
        }
        if (action === 'image/generate') return reply(200, await service.generateImage(body))
        if (action === 'objection/push-config') return reply(200, await service.saveObjectionPushConfig(body))
        if (action === 'objection/preset') return reply(200, await service.saveObjectionPreset(body))
        if (action === 'objection/preset/delete') {
          return reply(200, await service.removeObjectionPreset(typeof body.key === 'string' ? body.key : ''))
        }
        if (action === 'objection/diagnose') return reply(200, await service.diagnoseObjection(body))
        if (action === 'objection/update') {
          return reply(200, await service.updateObjectionRecord(Number(body.id || 0), body))
        }
        if (action === 'objection/delete') {
          return reply(200, await service.removeObjectionRecord(Number(body.id || 0)))
        }
        if (action === 'objection/push') {
          return reply(200, await service.pushObjectionRecord(Number(body.id || 0), body))
        }
        if (action === 'skill/save') return reply(200, await service.saveSkill(body))
        if (action === 'skill/delete') return reply(200, await service.removeSkill(Number(body.id || 0)))
        if (action === 'skill/context') return reply(200, await service.saveContext(body))
        if (action === 'artifact/delete') return reply(200, await service.removeArtifact(Number(body.id || 0)))
        if (action === 'artifact/review') return reply(200, await service.reviewArtifact(body))
        if (action === 'artifact/publish') return reply(200, await service.publishArtifact(body))
        if (action === 'capability/connect') return reply(200, await service.connectCapability(body))
        if (action === 'capability/disconnect') {
          return reply(200, await service.disconnectCapability(typeof body.key === 'string' ? body.key : ''))
        }
        if (action === 'loop/save') return reply(200, await service.saveLoop(body))
        if (action === 'loop/delete') return reply(200, await service.removeLoop(Number(body.id || 0)))
        if (action === 'run/eval') return reply(200,  service.runEval(Number(body.runId || 0)))
        if (action === 'article/create') return reply(200, await service.createArticle(body))
        if (action === 'article/save') return reply(200, await service.saveArticle(body))
        if (action === 'article/delete') return reply(200, await service.removeArticle(Number(body.id || 0)))
        if (action === 'article/review') {
          return reply(200, await service.reviewArticle(
            Number(body.id || 0),
            typeof body.decision === 'string' ? body.decision : '',
            typeof body.note === 'string' ? body.note : '',
          ))
        }
        if (action === 'article/publish-log') {
          return reply(200, await service.saveArticlePublishLog(Number(body.articleId || 0), body))
        }
        if (action === 'scrm/contact') return reply(200, await service.saveScrmContact(body))
        if (action === 'scrm/contact/update') return reply(200, await service.updateScrmContact(body))
        if (action === 'scrm/contact/delete') return reply(200, await service.removeScrmContact(Number(body.id || 0)))
        if (action === 'scrm/tag') return reply(200, await service.saveScrmTag(body))
        if (action === 'scrm/code') return reply(200, await service.saveScrmCode(body))
        if (action === 'scrm/code/delete') return reply(200, await service.removeScrmCode(Number(body.id || 0)))
        if (action === 'scrm/welcome') return reply(200, await service.saveScrmWelcome(body))
        if (action === 'scrm/mass') return reply(200, await service.saveScrmMass(body))
        if (action === 'scrm/mass/review') return reply(200, await service.reviewScrmMass(body))
        if (action === 'scrm/sop') return reply(200, await service.saveScrmSop(body))
        if (action === 'scrm/sensitive') return reply(200, await service.saveScrmSensitiveWord(body))
        if (action === 'scrm/check') return reply(200, service.checkScrmText(body))
        if (action === 'scrm/material') return reply(200, await service.saveScrmMaterial(body))
        if (action === 'acq/lead/import') return reply(200, await service.importAcqLeads(body))
        if (action === 'acq/task/start') {
          return reply(200, await service.startAcqTask(
            body.kind === 'GOOGLE_PROSPECT' ? 'GOOGLE_PROSPECT' : 'LEAD_IMPORT',
            body,
          ))
        }
        if (action === 'acq/task/cancel') return reply(200, await service.cancelAcqTask(Number(body.id || 0)))
        if (action === 'acq/task/import') return reply(200, await service.importAcqTask(Number(body.id || 0)))
        if (action === 'acq/lead/import/ai') {
          return reply(200, await service.importAcqLeadsByPrompt(
            typeof body.prompt === 'string' ? body.prompt : '',
            typeof body.model === 'string' ? body.model : undefined,
          ))
        }
        if (action === 'acq/lead/update') return reply(200, await service.updateAcqLead(Number(body.id || 0), body))
        if (action === 'acq/lead/score') {
          return reply(200, await service.scoreAcqLead(Number(body.id || 0), typeof body.model === 'string' ? body.model : undefined))
        }
        if (action === 'acq/outreach') {
          return reply(200, await service.createAcqOutreach(body, typeof body.model === 'string' ? body.model : undefined))
        }
        if (action === 'acq/outreach/update') return reply(200, await service.updateAcqOutreach(body))
        if (action === 'acq/playbook') return reply(200, await service.saveAcqPlaybook(body))
        if (action === 'acq/playbook/delete') return reply(200, await service.removeAcqPlaybook(Number(body.id || 0)))
        if (action === 'acq/profile/promote') return reply(200, await service.promoteAcqLead(body))
        if (action === 'acq/profile/update') return reply(200, await service.updateAcqProfile(body))
        if (action === 'acq/followup') return reply(200, await service.createAcqFollowUp(body))
        if (action === 'acq/followup/update') return reply(200, await service.updateAcqFollowUp(body))
        if (action === 'acq/qc') return reply(200, await service.runAcqQc(body))
        if (action === 'seo/project') return reply(200, await service.saveSeoProject(body))
        if (action === 'seo/project/delete') return reply(200, await service.removeSeoProject(Number(body.id || 0)))
        if (action === 'seo/audit') return reply(200, await service.runSeoAudit(body))
        if (action === 'seo/keywords') return reply(200, await service.saveSeoKeywords(body))
        if (action === 'seo/keywords/research') return reply(200, await service.researchSeoKeywords(body))
        if (action === 'seo/keywords/metrics') return reply(200, await service.refreshSeoKeywordMetrics(body))
        if (action === 'seo/keyword/delete') return reply(200, await service.removeSeoKeyword(Number(body.id || 0)))
        if (action === 'seo/cluster') return reply(200, await service.clusterSeoKeywords(Number(body.projectId || 0)))
        if (action === 'seo/tracker') return reply(200, await service.saveSeoRankTracker(body))
        if (action === 'seo/tracker/keywords') return reply(200, await service.addSeoRankKeywords(body))
        if (action === 'seo/tracker/run') return reply(200, await service.runSeoRankCheck(body))
        if (action === 'seo/backlinks') return reply(200, await service.seoBacklinks(Number(body.projectId || 0)))
        if (action === 'seo/competitors') return reply(200, await service.seoCompetitors(body))
        if (action === 'seo/prospect') return reply(200, await service.saveSeoProspect(body))
        if (action === 'seo/prospect/update') return reply(200, await service.updateSeoProspect(body))
        if (action === 'seo/prospect/delete') return reply(200, await service.removeSeoProspect(Number(body.id || 0)))
        if (action === 'seo/programmatic') return reply(200, await service.generateSeoProgrammatic(body))
        if (action === 'seo/programmatic/delete') return reply(200, await service.removeSeoProgrammaticRun(Number(body.id || 0)))
        if (action === 'seo/schema') return reply(200, await service.generateSeoSchema(body))
        if (action === 'seo/indexnow') return reply(200, await service.submitSeoIndexnow(body))
        if (action === 'seo/baidu') return reply(200, await service.submitSeoBaidu(body))
        if (action === 'seo/report') return reply(200, await service.generateSeoReport(body))
        if (action === 'seo/report/delete') return reply(200, await service.removeSeoReport(Number(body.id || 0)))
        if (action === 'nav/category') return reply(200, await service.saveNavCategory(body))
        if (action === 'nav/category/delete') return reply(200, await service.removeNavCategory(Number(body.id || 0)))
        if (action === 'nav/item') return reply(200, await service.saveNavItem(body))
        if (action === 'nav/item/delete') return reply(200, await service.removeNavItem(Number(body.id || 0)))
        if (action === 'nav/import') return reply(200, await service.importNav(body))
        if (action === 'distribution/save') return reply(200, await service.saveDistribution(body))
        if (action === 'distribution/delete') return reply(200, await service.removeDistribution(Number(body.id || 0)))
        if (action === 'distribution/mark') return reply(200, await service.markDistribution(Number(body.id || 0)))
        if (action === 'distribution/log') {
          return reply(200, await service.saveDistributionLog(Number(body.contentId || 0), body))
        }
        if (action === 'distribution/log/delete') {
          return reply(200, await service.removeDistributionLog(Number(body.id || 0)))
        }
        if (action === 'wechat/config') return reply(200, await service.saveWechatConfig(body))
        if (action === 'wechat/test') return reply(200, await service.testWechat())
        if (action === 'wechat/create') return reply(200, await service.createWechatArticle(body))
        if (action === 'wechat/article') return reply(200, await service.saveWechatArticle(body))
        if (action === 'wechat/article/delete') {
          return reply(200, await service.removeWechatArticle(Number(body.id || 0)))
        }
        if (action === 'wechat/send') {
          return reply(200, await service.sendWechatArticle(Number(body.id || 0), body.publish === true))
        }
        if (action === 'distribution/refresh') {
          return reply(200, await service.refreshDistributionPerformance(
            Number(body.contentId || 0),
            typeof body.platformCode === 'string' ? body.platformCode : '',
          ))
        }
        if (action === 'distribution/variants') {
          const codes = Array.isArray(body.platformCodes)
            ? body.platformCodes.flatMap(item => typeof item === 'string' ? [item] : [])
            : []
          return reply(200, await service.generateDistributionVariants(
            Number(body.id || 0),
            codes,
            typeof body.model === 'string' ? body.model : undefined,
          ))
        }
        if (action === 'lead/save') return reply(200, await service.saveLead(body))
        if (action === 'lead/delete') return reply(200, await service.removeLead(Number(body.id || 0)))
        if (action === 'lead/score') return reply(200, await service.scoreLead(
          Number(body.id || 0),
          typeof body.model === 'string' ? body.model : undefined,
        ))
        if (action === 'lead/import') return reply(200, await service.importLeads(body))
        if (action === 'outreach/generate') {
          return reply(200, await service.generateOutreach(
            Number(body.leadId || 0),
            typeof body.channel === 'string' ? body.channel : '',
            typeof body.goal === 'string' ? body.goal : '',
            typeof body.model === 'string' ? body.model : undefined,
          ))
        }
        if (action === 'outreach/save') return reply(200, await service.saveOutreach(body))
        if (action === 'outreach/delete') return reply(200, await service.removeOutreach(Number(body.id || 0)))
        if (action === 'followup/save') return reply(200, await service.saveFollowUp(body))
        if (action === 'followup/delete') return reply(200, await service.removeFollowUp(Number(body.id || 0)))
        if (action === 'google/prospect') {
          return reply(200, await service.googleProspect(
            typeof body.query === 'string' ? body.query : '',
            Number(body.maxResults || 10),
            typeof body.model === 'string' ? body.model : undefined,
          ))
        }
        return reply(404, { error: '接口不存在' })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (res.headersSent) {
          res.destroy()
          return
        }
        reply(400, { error: message })
      }
    },
  }

  const routes: WebRoute[] = [
    { kind: 'exact', path: '/marketing', auth: 'required', handler: panel },
    { kind: 'exact', path: '/marketing/settings', auth: 'required', handler: panel },
    ...statics,
    api,
  ]
  for (const route of routes) ctx.effect(() => ctx.webServer.register(route))
}
