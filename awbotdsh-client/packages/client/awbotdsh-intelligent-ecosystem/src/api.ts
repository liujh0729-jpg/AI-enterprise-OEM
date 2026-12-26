/**
 * 智慧生态的对外稳定契约：只放接口、常量与服务名，不放实现。
 *
 * 独立插件（如 `@aipdd/dsh-awbotdsh-secret-realm`）通过宿主 Cordis 服务拿能力，
 * 不 import 生态内部模块；这里声明的字段与现有服务保持一致，并随服务一起演进。
 * 类型只走 `import type`，编译后本模块不携带任何运行时依赖，可被 Node 直接加载。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/api
 */
import type { WorldHome } from './world/session.ts'
import type { TicketScope, TicketVerdict } from './core/tickets.ts'
import type { ReciprocityScope, ReciprocityStatus } from './core/reciprocity/service.ts'
import type { AppLedgerState, LedgerKind, LedgerSummary } from './core/reciprocity/ledger.ts'
import type { SignedRecord } from './p2p/record-store.ts'
import type { AssetRecordInput, AssetSearchHit, P2PNodeInfo, WorldRecordInput, WorldRecordView, WorldSearchHit } from './p2p/service.ts'
import type { AppRegistration } from './apps/registry.ts'
import type { RoomView } from './apps/rooms.ts'
import type { CreateProjectInput, CreationProject, CreationProjectSummary, CreationSettings } from './creations/public.ts'

export type { WorldHome } from './world/session.ts'
export type { TicketClaims, TicketErrorCode, TicketScope, TicketVerdict } from './core/tickets.ts'
export type { ReciprocityScope, ReciprocityStatus } from './core/reciprocity/service.ts'
export type { AppLedgerState, LedgerKind, LedgerSummary, LedgerTotals } from './core/reciprocity/ledger.ts'
export type { RecordKind, SignedRecord } from './p2p/record-store.ts'
export type { AssetRecordInput, AssetSearchHit, P2PNodeInfo, WorldRecordInput, WorldRecordView, WorldSearchHit } from './p2p/service.ts'
export type { AppManifest, AppRegistration, AppRegistryErrorCode, AppRuntime } from './apps/registry.ts'
export type { JoinRoomResult, RoomErrorCode, RoomMemberView, RoomView } from './apps/rooms.ts'
export type { CreateProjectInput, CreationProject, CreationProjectSummary, CreationSettings } from './creations/public.ts'

/** 契约版本：不兼容的字段变更才递增，新增可选能力不递增。 */
export const ECOSYSTEM_API_VERSION = 2

/**
 * 实际可用的能力名。每项都对应一个已注册的服务或宿主路由：
 * - `p2p.records`：`awbotdshP2P.publish` / `find`（自签 DHT 记录）；
 * - `p2p.assets`：`awbotdshP2P.publishAsset` / `findAssets` / `searchAssets`；
 * - `tickets`：`awbotdshTickets` 通用票据签发与校验；
 * - `reciprocity`：`awbotdshReciprocity` 互惠准入；
 * - `ledger`：`awbotdshLedger` 贡献账本；
 * - `world.social`：`awbotdshWorld.social` 世界域社交动作；
 * - `world.open`：`awbotdshWorld.open` / `status` / `diagnose` 世界域开放与诊断；
 * - `room.tickets`：`/api/awbotdsh/ecosystem/rooms/ticket` 房间票据签发路由；
 * - `apps.registry`：`awbotdshApps.applications` / `application` / `activeVersion` 与
 *   `/api/awbotdsh/ecosystem/apps` 的注册表快照与登记；
 * - `apps.rooms`：`awbotdshApps.rooms` / `room` 与 `/api/awbotdsh/ecosystem/rooms` 的房间状态与创建；
 * - `apps.tickets`：`awbotdshApps.issueRoomTicket` 房间票据签发服务面；
 * - `creation.settings`：`awbotdshCreation.status` / `settings` / `saveSettings` 创作域设置；
 * - `creation.projects`：`awbotdshCreation.projects` / `project` / `createProject` / `removeProject` 创作项目。
 */
export const ECOSYSTEM_CAPABILITIES = [
  'p2p.records',
  'p2p.assets',
  'tickets',
  'reciprocity',
  'ledger',
  'world.social',
  'world.open',
  'room.tickets',
  'apps.registry',
  'apps.rooms',
  'apps.tickets',
  'identity.node',
  'identity.records',
  'identity.tickets',
  'identity.reciprocity',
  'identity.ledger',
  'content.assets',
  'content.download',
  'content.share',
  'knowledge.context',
  'knowledge.projects',
  'knowledge.personas',
  'documents.word',
  'documents.ppt',
  'documents.excel',
  'diagrams.mindmap',
  'diagrams.flowchart',
  'diagrams.prototype',
  'runner.projects',
  'runner.execute',
  'runner.workspace',
  'mail.accounts',
  'mail.compose',
  'mail.send',
  'mail.sync',
  'mail.read',
  'appcenter.catalog',
  'creation.settings',
  'creation.projects',
] as const

/** 能力名联合类型，消费方按它做编译期核对。 */
export type EcosystemCapability = typeof ECOSYSTEM_CAPABILITIES[number]

/**
 * 客户端面板 id 表：除 `appCenter` 外，每项都是 `src/client/index.ts` 里 main / sidebar.panellist
 * 注册的 key，改动需同步两侧。
 *
 * `appCenter` 仅世界栏目，不是宿主面板：应用中心已并入小世界左侧导航，宿主没有它的 main 或
 * sidebar.panellist 注册，`layout.selectPanel(ECOSYSTEM_PANEL_IDS.appCenter)` 必然抛错。
 * 这个字符串只是 `src/client/world/world-shell.tsx` 里「应用中心」栏目的容器元素 id。
 */
export const ECOSYSTEM_PANEL_IDS = {
  world: 'awbotdsh-intelligent-ecosystem-world',
  appCenter: 'awbotdsh-intelligent-ecosystem-appcenter',
  daily: 'awbotdsh-intelligent-work-daily',
  mail: 'awbotdsh-intelligent-work-mail',
  assets: 'awbotdsh-intelligent-work-assets',
  marketing: 'awbotdsh-intelligent-work-marketing',
} as const

/** 面板 id 联合类型。 */
export type EcosystemPanelId = typeof ECOSYSTEM_PANEL_IDS[keyof typeof ECOSYSTEM_PANEL_IDS]

/** 面板 id 表类型。 */
export type EcosystemPanelIds = typeof ECOSYSTEM_PANEL_IDS

/** 宿主 Cordis 服务名：消费方用 `ctx.get(name)` 取服务，不要硬编码字符串。 */
export const ECOSYSTEM_SERVICE_NAMES = {
  world: 'awbotdshWorld',
  info: 'awbotdshEcosystemInfo',
  p2p: 'awbotdshP2P',
  tickets: 'awbotdshTickets',
  apps: 'awbotdshApps',
  reciprocity: 'awbotdshReciprocity',
  ledger: 'awbotdshLedger',
  identity: 'awbotdshIdentity',
  content: 'awbotdshContent',
  knowledge: 'awbotdshKnowledge',
  documents: 'awbotdshDocuments',
  diagrams: 'awbotdshDiagrams',
  runner: 'awbotdshRunner',
  mail: 'awbotdshMail',
  appCenter: 'awbotdshAppCenter',
  creation: 'awbotdshCreation',
} as const

/** 网络资产命中后的完整记录（含发布者与有效期）。 */
export type EcosystemRemoteAsset = AssetRecordInput & {
  publisher: string
  expiresAt: number
  manifest?: unknown
  piecePath?: string
}

/** P2P 公共服务面（对应 `awbotdshP2P`）。DHT 未启动时 `node()` 为 null。 */
export interface EcosystemP2P {
  /** 节点身份与在线情况；P2P 未启动时为 null。 */
  node (): P2PNodeInfo | null
  /** 发布一条自签记录；返回存储到的节点数。 */
  publish (record: SignedRecord): Promise<number>
  /** 按 recordKey 查找记录（验签后返回）。 */
  find (recordKey: string): Promise<SignedRecord[]>
  /** 发布一条做种资产记录。 */
  publishAsset (input: AssetRecordInput): Promise<{ recordKey: string; stored: number }>
  /** 按文件哈希查资产记录。 */
  findAssets (fileSha256: string, version?: number): Promise<EcosystemRemoteAsset[]>
  /** 按关键词搜索名称索引。 */
  searchAssets (keyword: string, limit?: number): Promise<AssetSearchHit[]>
  /** 发布世界目录记录与名称索引（自签）。 */
  publishWorld (input: WorldRecordInput): Promise<{ recordKey: string; stored: number; version: number }>
  /** 按世界 ID 取最新有效记录。 */
  findWorld (worldId: string): Promise<WorldRecordView | null>
  /** 按名称关键词搜索世界目录。 */
  searchWorlds (keyword: string, limit?: number): Promise<WorldSearchHit[]>
  /** 检查 IPv6 / 双栈网络闸门；不满足时抛错。 */
  requireNetwork (ipv4Available?: boolean): Promise<void>
}

/** 票据服务（对应 `awbotdshTickets`）：作用域 + 目标 + TTL 的 HMAC 票据。 */
export interface EcosystemTickets {
  /** 当前吊销代数；旧代票据校验返回 `EPOCH`。 */
  readonly epoch: number
  /** 签发单段 base64url 票据。 */
  issue (scope: TicketScope, target: string, ttlSec: number): string
  /** 校验票据；`ok: false` 时按 `code` 分支。 */
  verify (token: string, scope: TicketScope, target: string): Promise<TicketVerdict>
  /** 吊销当前代全部票据，返回新代数。 */
  revokeEpoch (): number
}

/** 互惠准入（对应 `awbotdshReciprocity`）。 */
export interface EcosystemReciprocity {
  /** 当前状态；未开通时不做探测。 */
  status (): Promise<ReciprocityStatus>
  /** 消费前准入；不满足时抛 `P2P_RECIPROCITY_REQUIRED`。 */
  require (scope: ReciprocityScope): Promise<ReciprocityStatus>
  /** 公网模式准入：存储与路由达标即可，仅缺中继时放行。 */
  requirePublic (scope: ReciprocityScope): Promise<ReciprocityStatus>
  /** 一键开通；激活失败写入 `activationError` 而不抛异常。 */
  enable (): Promise<ReciprocityStatus>
}

/** 贡献账本（对应 `awbotdshLedger`）。 */
export interface EcosystemLedger {
  /** 记一笔账；`appId` 省略时只记节点级。 */
  record (kind: LedgerKind, bytes: number, appId?: string): Promise<void>
  /** 单个应用状态；未记账返回零值。 */
  appState (appId: string): AppLedgerState
  /** 账本快照。 */
  summary (): LedgerSummary
}

/** 世界域（对应 `awbotdshWorld`）：小世界、社交与开放/诊断。 */
export interface EcosystemWorld {
  /** false 表示已进入关闭流程。 */
  readonly available: boolean
  /** 最近一次运行状态；未初始化时 `ready: false`。 */
  status (): unknown
  /** 世界首页快照。 */
  home (): Promise<WorldHome>
  /** 社交动作透传；`action` 是上游社交服务的动作名。 */
  social (action: string, input: Record<string, unknown>): Promise<unknown>
  /** 开放世界；运行时没有 `open()` 时回退为当前状态。 */
  open (): Promise<unknown>
  /** 诊断：返回运行时自身状态。 */
  diagnose (): Promise<unknown>
}

/**
 * 应用运行域服务面（对应 `awbotdshApps`）：只读注册表与房间状态，加房间票据签发。
 *
 * 登记、建房、入房、挂传输都是宿主与房主侧的运行时动作，不在这里暴露；
 * 消费方拿到的每个返回值都是快照，改它不会影响运行域内部状态。
 */
export interface EcosystemApps {
  /** 全部已登记的应用版本（按 appId / version 排序的只读快照）。 */
  applications (): readonly AppRegistration[]
  /** 按 appId 取 active 版本；给了 `version` 则取该版本，不存在返回 null。 */
  application (appId: string, version?: string): AppRegistration | null
  /** 当前 active 版本号；没有返回 null。 */
  activeVersion (appId: string): string | null
  /** 全部房间视图（含成员与座位占用）。 */
  rooms (): readonly RoomView[]
  /** 单个房间视图；不存在返回 null。 */
  room (roomId: string): RoomView | null
  /**
   * 为房间签发一次性入房票据；房间标识不合法时抛 `rooms.room-invalid`。
   * TTL 与 HTTP 路由一致地夹取到 60..3600 秒。
   */
  issueRoomTicket (roomId: string, ttlSec?: number): { ticket: string; roomId: string; expiresAt: number }
}

/** 生态信息（对应 `awbotdshEcosystemInfo`）：能力发现入口。 */
export interface EcosystemInfo {
  /** 契约版本，等于 {@link ECOSYSTEM_API_VERSION}。 */
  version: number
  /** 实际可用的能力清单。 */
  capabilities: readonly EcosystemCapability[]
  /** 客户端面板 id。 */
  panelIds: EcosystemPanelIds
}

/** 文档种类：Word / 演示文稿 / 工作簿。 */
export type DocumentKind = 'word' | 'ppt' | 'excel'

/** 文档摘要：外部插件只拿摘要与 id，不触碰内部项目模型。 */
export interface DocumentRef {
  kind: DocumentKind
  id: string
  title: string
  updatedAt: string
}

/** 文档能力：创建、导入、导出。 */
export interface EcosystemDocuments {
  list (kind?: DocumentKind): Promise<DocumentRef[]>
  create (kind: DocumentKind, input: { title: string; sourceText?: string }): Promise<DocumentRef>
  import (kind: DocumentKind, bytes: Uint8Array, filename: string): Promise<DocumentRef>
  export (kind: DocumentKind, id: string, format: string): Promise<{ filename: string; type: string; body: string | Uint8Array }>
}

/** 图示种类：思维导图 / 流程图 / 原型。 */
export type DiagramKind = 'mindmap' | 'flowchart' | 'prototype'

/** 图示摘要。 */
export interface DiagramRef {
  kind: DiagramKind
  id: string
  title: string
  updatedAt: string
}

/** 图示能力：创建、导入、渲染、导出。 */
export interface EcosystemDiagrams {
  list (kind?: DiagramKind): Promise<DiagramRef[]>
  create (kind: DiagramKind, input: { title: string }): Promise<DiagramRef>
  import (kind: DiagramKind, bytes: Uint8Array, filename: string): Promise<DiagramRef>
  render (kind: DiagramKind, id: string, options?: { pageId?: string }): Promise<{ svg: string }>
  export (kind: DiagramKind, id: string, format: string): Promise<{ filename: string; type: string; body: string | Uint8Array }>
}

/** 本机工程摘要。 */
export interface RunnerProjectSummary {
  id: number
  name: string
  path: string
  kind: string
  updatedAt: string
}

/** 本机运行摘要。 */
export interface RunnerRunSummary {
  id: number
  projectId: number
  kind: string
  command: string
  status: string
  exitCode: number | null
  startedAt: string
  endedAt?: string
}

/** 本机工程运行器能力。 */
export interface EcosystemRunner {
  list (): RunnerProjectSummary[]
  runs (): Promise<RunnerRunSummary[]>
  start (input: {
    projectId: number
    kind: string
    command?: string
    confirm?: boolean
    timeoutMinutes?: number
  }): Promise<RunnerRunSummary>
  stop (runId: number): Promise<RunnerRunSummary>
  artifacts (projectId: number): Promise<Array<{ path: string; name: string; size: number; updatedAt: string }>>
  workspace (sessionId: string, path?: string): Promise<unknown>
}

/** 内容下载输入：与资产网络下载保持一致。 */
export interface ContentDownloadInput {
  fileSha256: string
  version?: number
  destination?: string
}

/** 内容下载结果。 */
export interface ContentDownloadResult {
  path: string
  sha256: string
  bytes: number
  pieces: number
  endpoint: string
}

/** 内容能力：P2P 资产记录、下载与分享。 */
export interface EcosystemContent {
  publish (asset: AssetRecordInput): Promise<{ recordKey: string; stored: number }>
  find (fileSha256: string, version?: number): Promise<EcosystemRemoteAsset[]>
  search (keyword: string, limit?: number): Promise<AssetSearchHit[]>
  download (input: ContentDownloadInput): Promise<ContentDownloadResult>
  shareInfo (token: string): Promise<Record<string, unknown>>
}

/** 知识库项目与人设。 */
export interface KnowledgeProject {
  name: string
  count: number
}

export interface KnowledgePersona {
  id: string
  name: string
  prompt: string
}

/** 知识库能力：本机检索、项目、人设。知识库为公共能力，所有插件都通过 `awbotdshKnowledge` 调用。 */
export interface EcosystemKnowledge {
  context (query: string, limit?: number): string
  knowledge (query: string, limit?: number): string
  /** 宿主知识库里的全部项目（用户自建分类）；其它插件直接按项目名引用。 */
  projects (): Array<KnowledgeProject>
  /** 取某个项目下未归档条目的全文（标题 + 正文），按更新时间倒序。 */
  projectEntries (project: string, limit?: number): Array<{ id: string; title: string; body: string }>
  personas (): Promise<KnowledgePersona[]>
}

/** 邮箱账号摘要（不含任何口令字段）。 */
export interface MailAccountSummary {
  id: string
  name: string
  email: string
  protocol: string
  enabled: boolean
}

/** 邮箱能力：账号、同步、写信、发送与读取。 */
export interface EcosystemMail {
  accounts (): Promise<MailAccountSummary[]>
  sync (accountId: string): Promise<unknown>
  compose (input: Record<string, unknown>): Promise<unknown>
  sendDraft (draftId: string): Promise<unknown>
  unified (input: Record<string, unknown>): Promise<unknown>
  search (input: Record<string, unknown>): Promise<unknown>
  message (input: Record<string, unknown>): Promise<unknown>
}

/** 已安装应用摘要。 */
export interface InstalledAppSummary {
  appId: string
  version: string
  runtime: string
  installedAt: string
  sourceRepo: string
}

/** 应用中心能力：只读目录。 */
export interface EcosystemAppCenter {
  installed (): Promise<InstalledAppSummary[]>
}

/** 身份与信任能力：节点、签名记录、票据、互惠与账本。 */
export interface EcosystemIdentity {
  node (): P2PNodeInfo | null
  publish (record: SignedRecord): Promise<number>
  find (recordKey: string): Promise<SignedRecord[]>
  issueTicket (scope: TicketScope, target: string, ttlSec: number): string
  verifyTicket (token: string, scope: TicketScope, target: string): Promise<TicketVerdict>
  requireNetwork (ipv4Available?: boolean): Promise<void>
  requireReciprocity (scope: ReciprocityScope): Promise<ReciprocityStatus>
  ledger (): LedgerSummary
}

/** 创作项目摘要：外部插件只拿摘要字段，不触碰项目目录与内部文档。 */
export type CreationProjectRef = CreationProjectSummary

/** 创作域能力：设置读写与创作项目的列表 / 详情 / 新建 / 删除。 */
export interface EcosystemCreation {
  /** 数据根、设置文件与项目目录，加上当前设置。 */
  status (): Promise<{ root: string; settingsFile: string; projectsDir: string; settings: CreationSettings }>
  /** 当前创作设置（内存中的最新值）。 */
  settings (): CreationSettings
  /** 合并补丁并保存；未知字段忽略，越界值钳到合法范围。 */
  saveSettings (patch: Partial<CreationSettings>): Promise<CreationSettings>
  /** 列出全部创作项目摘要（按更新时间倒序）。 */
  projects (): Promise<{ projects: CreationProjectRef[]; warnings: string[] }>
  /** 读取一个创作项目的摘要、详情与原文。 */
  project (id: string): Promise<{ project: CreationProjectRef; detail: CreationProject; source: string }>
  /** 新建创作项目；未指定的风格字段取自创作设置。 */
  createProject (input: CreateProjectInput): Promise<CreationProject>
  /** 删除一个创作项目（整个项目目录）。 */
  removeProject (id: string): Promise<{ removed: true; id: string }>
}
