/** 接口能力插件的共享类型：只有类型，不放运行时代码。 */

/** 接口平台：小红书 / 抖音 / 微信公众号 / Google 搜索。 */
export type MediaPlatform = 'xhs' | 'dy' | 'wx' | 'google'

/** 归一操作名：搜索 / 详情 / 账号内容列表 / 评论。 */
export type MediaOperation = 'search' | 'detail' | 'account_list' | 'comments'

/** 付费通道：平台积分（API 广场）或上游 AIPDD 直连。 */
export type MediaChannel = 'points' | 'awcoin'

/**
 * 通道偏好：auto 按可用性自动选择（已绑定平台则平台优先，否则 AIPDD 优先）；
 * points / awcoin 是用户的显式设置，最优先，且不可用时报错而不是换通道。
 */
export type MediaPreference = 'auto' | MediaChannel

/** 一次调用的归一结果（工具返回的规范值）。 */
export interface MediaCallResult {
  /** 实际使用的通道，便于 Agent 复述扣费口径。 */
  channel: MediaChannel
  platform: MediaPlatform
  operation: MediaOperation
  /** 上游与平台同名同构的相对路径。 */
  path: string
  /** 本次请求体（上游字段名），便于核对是否真的按次只打了一次。 */
  request: Record<string, unknown>
  request_id: string
  next_cursor: string
  /** 有续页游标时的计费提醒。 */
  paging_notice: string
  item_count: number
  empty_result: boolean
  /** 列表类接口：归一后的条目（保留上游字段，另补 text/account_id/content_id 别名）。 */
  items?: Record<string, unknown>[]
  /** 详情类接口：上游 data 原样回传，不做删改。 */
  data?: unknown
  /** 本接口的方言说明，避免 Agent 按记忆猜字段名。 */
  dialect: {
    id_field: string
    account_field: string
    list_key: string
    text_field: string
    notices: string[]
  }
  /** 出站地址与凭据引用（永不含明文 Key）。 */
  endpoint: string
  credential_ref: string
  /** 上游返回的 request_id 之外的对账线索。 */
  task_id: string
  /** HTTP 传输层实际尝试次数（>1 说明按退避重试过，必须在文案里说明）。 */
  attempts: number
  /** 成本说明行；showCost 关闭时为空串。 */
  cost_note: string
}

/** 平台 API 广场在本机的可用状态（不含任何 Key 明文）。 */
export interface PlazaState {
  paired: boolean
  enabled: boolean
  baseUrl: string
  reason: string
  keyConfigured: boolean
  masked: string
  syncedAt: string
}

/** 通道可用性报告，供 media_status 与设置面板共用。 */
export interface ChannelReport {
  channel: MediaChannel
  available: boolean
  label: string
  /** 不可用时的具体引导文案（去哪个页面做什么）。 */
  reason: string
  baseUrl: string
  keyConfigured: boolean
  masked: string
  credentialRef: string
  balance: number | null
  balanceSource: string
}

/** 设置面板与状态工具共用的整机视图。 */
export interface MediaApiStatus {
  enabled: boolean
  /** 用户的通道偏好（auto 或显式通道）。 */
  preference: MediaPreference
  /** auto 时本次实际会选中的通道；两条都不可用时为 null。 */
  resolved: MediaChannel | null
  showCost: boolean
  catalogUrl: string
  channels: ChannelReport[]
  calls: MediaCallRecord[]
  /** 从平台目录发现到的接口（同规格模板），旧平台或未同步时为空。 */
  discovered: DiscoveredInterface[]
}

/** 平台目录发现到的一条接口：字段与平台 GET /v1/media 的 snake_case 一致。 */
export interface DiscoveredInterface {
  templateKey: string
  method: 'GET' | 'POST'
  platform: string
  operation: string
  path: string
  name: string
  billingUnit: string
  priceRmb: number
  unitPoints: number
}

/** 最近一次调用的本机记录（内存 + 落盘，用于把扣费摆在明处）。 */
export interface MediaCallRecord {
  at: string
  tool: string
  platform: MediaPlatform
  operation: MediaOperation
  channel: MediaChannel
  status: 'success' | 'failed'
  item_count: number
  empty_result: boolean
  paged: boolean
  request_id: string
  attempts: number
  note: string
}

/** 出站通道解析结果：base URL 与凭据引用，明文 Key 只在解析时取出。 */
export interface ChannelSource {
  channel: MediaChannel
  label: string
  baseUrl: string
  key: string
  keyRef: string
}

/** 一次出站请求的传输依赖（生产由 aipdd 的 self-heal 客户端提供，测试可注入）。 */
export interface MediaTransport {
  /**
   * 以 Bearer 凭据向 `source.baseUrl + path` 发起 POST，并返回原始响应。
   * @param source - 已解析的通道（含明文 Key，仅在实现内部使用）。
   * @param path - 不含 /v1 的相对路径。
   * @param body - 上游请求体。
   * @param signal - 调用取消信号。
   * @param operation - 操作名，只用于取该操作的超时。
   * @returns HTTP 响应；状态码解析与错误文案由服务层负责。
   */
  post(
    source: ChannelSource,
    path: string,
    body: Record<string, unknown>,
    signal: AbortSignal,
    operation: MediaOperation,
  ): Promise<MediaTransportResponse>
}

/** 传输层回给服务层的最小事实：响应、状态、尝试次数。 */
export interface MediaTransportResponse {
  status: number
  json(): Promise<unknown>
  text(): Promise<string>
  header(name: string): string
  /** 含首次请求在内的总尝试次数；>1 表示发生过退避重试。 */
  attempts: number
}
