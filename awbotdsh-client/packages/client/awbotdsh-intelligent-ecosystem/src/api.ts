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

export type { WorldHome } from './world/session.ts'
export type { TicketClaims, TicketErrorCode, TicketScope, TicketVerdict } from './core/tickets.ts'
export type { ReciprocityScope, ReciprocityStatus } from './core/reciprocity/service.ts'
export type { AppLedgerState, LedgerKind, LedgerSummary, LedgerTotals } from './core/reciprocity/ledger.ts'
export type { RecordKind, SignedRecord } from './p2p/record-store.ts'
export type { AssetRecordInput, AssetSearchHit, P2PNodeInfo, WorldRecordInput, WorldRecordView, WorldSearchHit } from './p2p/service.ts'

/** 契约版本：不兼容的字段变更才递增，新增可选能力不递增。 */
export const ECOSYSTEM_API_VERSION = 1

/**
 * 实际可用的能力名。每项都对应一个已注册的服务或宿主路由：
 * - `p2p.records`：`awbotdshP2P.publish` / `find`（自签 DHT 记录）；
 * - `p2p.assets`：`awbotdshP2P.publishAsset` / `findAssets` / `searchAssets`；
 * - `tickets`：`awbotdshTickets` 通用票据签发与校验；
 * - `reciprocity`：`awbotdshReciprocity` 互惠准入；
 * - `ledger`：`awbotdshLedger` 贡献账本；
 * - `world.social`：`awbotdshWorld.social` 世界域社交动作；
 * - `world.open`：`awbotdshWorld.open` / `status` / `diagnose` 世界域开放与诊断；
 * - `room.tickets`：`/api/awbotdsh/ecosystem/rooms/ticket` 房间票据签发路由。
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
] as const

/** 能力名联合类型，消费方按它做编译期核对。 */
export type EcosystemCapability = typeof ECOSYSTEM_CAPABILITIES[number]

/** 客户端面板 id：与 `src/client/index.ts` 注册的字符串一致，改动需同步两侧。 */
export const ECOSYSTEM_PANEL_IDS = {
  world: 'awbotdsh-intelligent-ecosystem-world',
  appCenter: 'awbotdsh-intelligent-ecosystem-appcenter',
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
  reciprocity: 'awbotdshReciprocity',
  ledger: 'awbotdshLedger',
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
  publishAsset (input: AssetRecordInput): Promise<{ recordKey: string, stored: number }>
  /** 按文件哈希查资产记录。 */
  findAssets (fileSha256: string, version?: number): Promise<EcosystemRemoteAsset[]>
  /** 按关键词搜索名称索引。 */
  searchAssets (keyword: string, limit?: number): Promise<AssetSearchHit[]>
  /** 发布世界目录记录与名称索引（自签）。 */
  publishWorld (input: WorldRecordInput): Promise<{ recordKey: string, stored: number, version: number }>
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

/** 生态信息（对应 `awbotdshEcosystemInfo`）：能力发现入口。 */
export interface EcosystemInfo {
  /** 契约版本，等于 {@link ECOSYSTEM_API_VERSION}。 */
  version: number
  /** 实际可用的能力清单。 */
  capabilities: readonly EcosystemCapability[]
  /** 客户端面板 id。 */
  panelIds: EcosystemPanelIds
}
