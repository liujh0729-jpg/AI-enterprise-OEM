/**
 * 能力内核：把宿主服务与领域服务收敛成稳定的跨插件能力面。
 *
 * 领域模块只依赖这些能力（或本文件里的端口类型），外部插件通过 `./api` 的
 * `ECOSYSTEM_SERVICE_NAMES` + `ctx.get` 消费同一套能力；能力实现优先复用宿主服务，
 * 不在能力层重复造轮子。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/capabilities
 */
import type { Context } from '@deepseek-ai/cordis'
import type { AppCenterStore } from '../appcenter/store.ts'
import type { AssetsService } from '../assets-service.ts'
import type { DailyService } from '../daily/service.ts'
import type { KnowledgeAssembly } from '../knowledge/index.ts'
import type { MailWiring } from '../mail/mail-wiring.ts'
import {
  ECOSYSTEM_CAPABILITIES,
  type DiagramKind,
  type DocumentKind,
  type EcosystemAppCenter,
  type CreationProjectRef,
  type EcosystemCapability,
  type EcosystemContent,
  type EcosystemCreation,
  type EcosystemDiagrams,
  type EcosystemDocuments,
  type EcosystemIdentity,
  type EcosystemLedger,
  type EcosystemMail,
  type EcosystemP2P,
  type EcosystemReciprocity,
  type EcosystemRunner,
  type EcosystemTickets,
  type InstalledAppSummary,
  type MailAccountSummary,
  type RunnerProjectSummary,
  type RunnerRunSummary,
} from '../api.ts'

export interface CapabilityDeps {
  daily: DailyService
  knowledge: KnowledgeAssembly
  mail: MailWiring
  assets: AssetsService
  p2p: EcosystemP2P
  tickets: EcosystemTickets
  reciprocity: EcosystemReciprocity
  ledger: EcosystemLedger
  appCenter: AppCenterStore
}

export interface CapabilityAssembly {
  capabilities: readonly EcosystemCapability[]
  documents: EcosystemDocuments
  diagrams: EcosystemDiagrams
  runner: EcosystemRunner
  content: EcosystemContent
  mail: EcosystemMail
  appCenter: EcosystemAppCenter
  identity: EcosystemIdentity
  creation: EcosystemCreation
}

function failure (code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

/** 外部数据行里的字段转文本：只接受标量，其余按空串，避免 `[object Object]` 进摘要。 */
function textOf (value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  return ''
}

function refOf<K extends DocumentKind | DiagramKind> (
  kind: K,
  row: Record<string, unknown>,
): { kind: K; id: string; title: string; updatedAt: string } {
  return {
    kind,
    id: textOf(row.id),
    title: textOf(row.title),
    updatedAt: textOf(row.updatedAt),
  }
}

function runnerProject (row: Record<string, unknown>): RunnerProjectSummary {
  return {
    id: Number(row.id) || 0,
    name: textOf(row.name),
    path: textOf(row.path),
    kind: textOf(row.kind),
    updatedAt: textOf(row.updatedAt),
  }
}

function runnerRun (row: Record<string, unknown>): RunnerRunSummary {
  return {
    id: Number(row.id) || 0,
    projectId: Number(row.projectId) || 0,
    kind: textOf(row.kind),
    command: textOf(row.command),
    status: textOf(row.status),
    exitCode: typeof row.exitCode === 'number' ? row.exitCode : null,
    startedAt: textOf(row.startedAt),
    ...(typeof row.endedAt === 'string' ? { endedAt: row.endedAt } : {}),
  }
}

function createDocuments (daily: DailyService): EcosystemDocuments {
  return {
    // oxlint-disable-next-line typescript/require-await -- 契约要求返回 Promise，实现本身同步。
    async list (kind) {
      const words = kind === undefined || kind === 'word' ? daily.word.list().map(row => refOf('word', row as never)) : []
      const ppts = kind === undefined || kind === 'ppt' ? daily.ppt.list().map(row => refOf('ppt', row as never)) : []
      const excels = kind === undefined || kind === 'excel' ? daily.excel.list().map(row => refOf('excel', row as never)) : []
      return [...words, ...ppts, ...excels].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    },
    async create (kind, input) {
      switch (kind) {
        case 'word': return refOf('word', await daily.word.create({ title: input.title }) as never)
        case 'ppt': return refOf('ppt', await daily.ppt.create({ title: input.title }) as never)
        case 'excel': return refOf('excel', await daily.excel.create({ title: input.title }) as never)
        default: throw failure('documents.unsupported', `暂不支持${textOf(kind)}文档类型`)
      }
    },
    async import (kind, bytes, filename) {
      if (kind !== 'excel') throw failure('documents.unsupported', `暂不支持导入 ${kind}；请先创建空白项目`)
      return refOf('excel', await daily.excel.importXlsx({ bytes, filename }) as never)
    },
    // oxlint-disable-next-line typescript/require-await -- 契约要求返回 Promise，实现本身同步。
    async export (kind, id, format) {
      const numeric = Number(id)
      if (!Number.isInteger(numeric) || numeric <= 0) throw failure('documents.invalid_id', '文档 id 不合法')
      if (kind === 'word') return daily.word.export(numeric, format)
      if (kind === 'ppt') return daily.ppt.export(numeric, format)
      return format === 'csv' ? daily.excel.exportCsv(numeric) : daily.excel.exportXlsx(numeric)
    },
  }
}

function createDiagrams (daily: DailyService): EcosystemDiagrams {
  return {
    // oxlint-disable-next-line typescript/require-await -- 契约要求返回 Promise，实现本身同步。
    async list (kind) {
      const maps = kind === undefined || kind === 'mindmap' ? daily.mindmap.list().map(row => refOf('mindmap', row as never)) : []
      const flows = kind === undefined || kind === 'flowchart' ? daily.flowchart.list().map(row => refOf('flowchart', row as never)) : []
      const protos = kind === undefined || kind === 'prototype' ? daily.prototype.list().map(row => refOf('prototype', row as never)) : []
      return [...maps, ...flows, ...protos].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    },
    async create (kind, input) {
      if (kind === 'mindmap') return refOf('mindmap', await daily.mindmap.create({ title: input.title }) as never)
      if (kind === 'flowchart') return refOf('flowchart', await daily.flowchart.create(input.title) as never)
      return refOf('prototype', await daily.prototype.create({ title: input.title }) as never)
    },
    async import (kind, bytes, filename) {
      if (kind === 'mindmap') return refOf('mindmap', await daily.mindmap.importXmindBytes(bytes, filename.replace(/\.xmind$/i, '')) as never)
      throw failure('diagrams.unsupported', kind === 'prototype' ? '原型不再导入 .rp；请使用 create() 新建或在画布中编辑' : '流程图暂不支持导入；请使用 create() 新建')
    },
    async render (kind, id) {
      if (kind === 'mindmap') {
        const exported = await daily.mindmap.export(id, 'svg', { interactive: false })
        return { svg: String(exported.body) }
      }
      if (kind === 'flowchart') {
        const exported = await daily.flowchart.export(id, 'svg')
        return { svg: String(exported.body) }
      }
      return { svg: await daily.prototype.thumbnailSvg(id) }
    },
    async export (kind, id, format) {
      if (kind === 'mindmap') return daily.mindmap.export(id, format as never)
      if (kind === 'flowchart') return daily.flowchart.export(id, format as never)
      return daily.prototype.export(id, format as never)
    },
  }
}

function createRunner (ctx: Context, daily: DailyService): EcosystemRunner {
  return {
    list () {
      return daily.code.listProjects().map(project => runnerProject(project as never))
    },
    async runs () {
      const state = await daily.code.state()
      return state.runs.map(run => runnerRun(run as never))
    },
    async start (input) {
      const run = await daily.code.startRun({
        projectId: input.projectId,
        kind: input.kind as never,
        ...(input.command ? { command: input.command } : {}),
        ...(input.confirm ? { confirm: true } : {}),
        ...(input.timeoutMinutes ? { timeoutMinutes: input.timeoutMinutes } : {}),
      })
      return runnerRun(run as never)
    },
    async stop (runId) {
      return runnerRun(await daily.code.stopRun(runId) as never)
    },
    async artifacts (projectId) {
      return daily.code.artifacts(projectId)
    },
    async workspace (sessionId, path) {
      const workspace = ctx.get('workspaceFiles') as {
        scopeOf?: (id: string, signal?: AbortSignal) => Promise<unknown>
        list?: (scope: unknown, path: string, signal: AbortSignal) => Promise<unknown>
        read?: (scope: unknown, path: string, range: { offset?: number; limit?: number }, signal: AbortSignal) => Promise<unknown>
      } | undefined
      const scope = workspace?.scopeOf ? await workspace.scopeOf(sessionId) : undefined
      if (!workspace || !scope) throw failure('runner.workspace_unavailable', '当前会话没有可读取的工作区')
      if (path === undefined) {
        if (!workspace.list) throw failure('runner.workspace_unavailable', '宿主工作区不支持目录读取')
        return workspace.list(scope, '', AbortSignal.timeout(8000))
      }
      if (!workspace.read) throw failure('runner.workspace_unavailable', '宿主工作区不支持文件读取')
      return workspace.read(scope, path, { offset: 1, limit: 400 }, AbortSignal.timeout(8000))
    },
  }
}

function createContent (assets: AssetsService, p2p: EcosystemP2P): EcosystemContent {
  return {
    publish: input => p2p.publishAsset(input),
    find: (fileSha256, version) => p2p.findAssets(fileSha256, version),
    search: (keyword, limit) => p2p.searchAssets(keyword, limit),
    download: input => assets.networkDownload(input),
    // oxlint-disable-next-line typescript/require-await -- 契约要求返回 Promise，保留 async 包装。
    shareInfo: async token => assets.shareInfo(token),
  }
}

function createMail (mail: MailWiring): EcosystemMail {
  return {
    async accounts () {
      const rows = await mail.engine.handle('accounts', {}) as Array<Record<string, unknown>>
      return rows.map((row): MailAccountSummary => ({
        id: textOf(row.id),
        name: textOf(row.name),
        email: textOf(row.email),
        protocol: textOf(row.protocol),
        enabled: row.enabled === true,
      }))
    },
    sync: accountId => mail.engine.sync(accountId),
    compose: input => mail.engine.handle('compose', input),
    sendDraft: draftId => mail.engine.handle('send-draft', { id: draftId }),
    unified: input => mail.engine.handle('unified', input),
    search: input => mail.engine.handle('search', input),
    message: input => mail.engine.handle('message', input),
  }
}

function createAppCenter (store: AppCenterStore): EcosystemAppCenter {
  return {
    // oxlint-disable-next-line typescript/require-await -- 契约要求返回 Promise，实现本身同步。
    async installed () {
      return store.list().map((row): InstalledAppSummary => ({
        appId: row.appId,
        version: row.version,
        runtime: row.runtime,
        installedAt: row.installedAt,
        sourceRepo: row.sourceRepo,
      }))
    },
  }
}

function creationProjectRef (row: CreationProjectRef): CreationProjectRef {
  // 契约直接复用创作项目摘要 DTO：复制一层，调用方改动不会写回服务内部状态。
  return { ...row, stages: { ...row.stages } }
}

/** 创作域能力：设置与项目委托给 `DailyService.creation`（`src/creations/`）。 */
function createCreation (daily: DailyService): EcosystemCreation {
  const domain = (): DailyService['creation'] => daily.creation
  return {
    status () {
      const service = domain()
      const status = service.status()
      return Promise.resolve({
        root: status.root,
        settingsFile: status.settingsFile,
        projectsDir: status.projectsDir,
        settings: service.settings(),
      })
    },
    settings () {
      return domain().settings()
    },
    saveSettings (patch) {
      return domain().saveSettings(patch)
    },
    async projects () {
      const result = await domain().listProjects()
      return { projects: result.projects.map(row => creationProjectRef(row)), warnings: result.warnings }
    },
    async project (id: string) {
      const result = await domain().getProject(id)
      return { project: creationProjectRef(result.project), detail: result.detail, source: result.source }
    },
    createProject (input) {
      return domain().createProject(input)
    },
    removeProject (id: string) {
      return domain().removeProject(id)
    },
  }
}

function createIdentity (deps: CapabilityDeps): EcosystemIdentity {
  return {
    node: () => deps.p2p.node(),
    publish: record => deps.p2p.publish(record),
    find: key => deps.p2p.find(key),
    issueTicket: (scope, target, ttlSec) => deps.tickets.issue(scope, target, ttlSec),
    verifyTicket: (token, scope, target) => deps.tickets.verify(token, scope, target),
    requireNetwork: ipv4 => deps.p2p.requireNetwork(ipv4),
    requireReciprocity: scope => deps.reciprocity.require(scope),
    ledger: () => deps.ledger.summary(),
  }
}

/**
 * 装配并注册能力服务；知识库沿用 `applyKnowledge` 已注册的 `awbotdshKnowledge`，
 * 这里只登记能力名，不重复 provide。
 */
export function provideCapabilities (ctx: Context, deps: CapabilityDeps): CapabilityAssembly {
  const documents = createDocuments(deps.daily)
  const diagrams = createDiagrams(deps.daily)
  const runner = createRunner(ctx, deps.daily)
  const content = createContent(deps.assets, deps.p2p)
  const mail = createMail(deps.mail)
  const appCenter = createAppCenter(deps.appCenter)
  const identity = createIdentity(deps)
  const creation = createCreation(deps.daily)

  ctx.effect(() => ctx.provide('awbotdshDocuments', documents))
  ctx.effect(() => ctx.provide('awbotdshDiagrams', diagrams))
  ctx.effect(() => ctx.provide('awbotdshRunner', runner))
  ctx.effect(() => ctx.provide('awbotdshContent', content))
  ctx.effect(() => ctx.provide('awbotdshMail', mail))
  ctx.effect(() => ctx.provide('awbotdshAppCenter', appCenter))
  ctx.effect(() => ctx.provide('awbotdshIdentity', identity))
  ctx.effect(() => ctx.provide('awbotdshCreation', creation))

  return {
    capabilities: ECOSYSTEM_CAPABILITIES,
    documents,
    diagrams,
    runner,
    content,
    mail,
    appCenter,
    identity,
    creation,
  }
}
