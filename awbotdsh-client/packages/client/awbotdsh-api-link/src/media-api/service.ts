/**
 * 接口能力服务：设置、通道判定、一次调用的请求/响应解析与成本说明、状态与调用台账。
 *
 * 两条通道共用同一套解析：`points` 与 `awcoin` 只在 `resolveChannel` 里换 base URL 与凭据，
 * 响应结构与错误体（OpenAI 风格 `{ error: { message, type, code, param } }`）完全同构。
 * 任何返回值都不含 Key 明文，只含掩码与凭据引用。
 */
import { credentialRef, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { AIPDD_LABEL, channelReadiness, pickAutoChannel, POINTS_LABEL, preferenceOf, resolveChannel } from './billing.ts'
import { CallLog } from './call-log.ts'
import { buildRequestBody, countItems, normalizeItems, operationLabel, platformLabel, routeOf, type MediaRoute } from './catalog.ts'
import { AIPDD_KEY_REF, API_PLAZA_KEY_REF, awcoinBalance, awcoinMediaBase, maskSecret, normalizeGatewayBase, platformCatalogUrl, PlazaProbe, readLinkProfile } from './plaza.ts'
import type {

  ChannelReport,
  DiscoveredInterface,
  MediaApiStatus,
  MediaCallRecord,
  MediaCallResult,
  MediaChannel,
  MediaOperation,
  MediaPlatform,
  MediaPreference,
  MediaTransport,
} from './types.ts'
import { recordOf, strOf } from '../core/json.js'

/** 设置命名空间 `media-api` 的三项。 */
export interface MediaApiSettings {
  /** 通道偏好：auto / points / awcoin（显式设置最优先）。 */
  billing: MediaPreference
  enabled: boolean
  showCost: boolean
}

/** 设置项键名。 */
export type MediaSettingKey = keyof MediaApiSettings

/** 服务读取的实时设置取值器（Host 侧由 volatile Config 引用提供，测试可注入常量）。 */
export interface MediaConfigReader {
  enabled(): boolean
  billing(): MediaPreference
  showCost(): boolean
  /** 把一项设置写回入口命名空间；由门面绑定 volatile Config 的落盘通道。 */
  write(key: MediaSettingKey, value: MediaApiSettings[MediaSettingKey]): Promise<void>
}

/** 开关项校验：只接受真正的布尔值，避免把 'yes' 一类误写成一档设置。 */
function booleanOf(name: string) {
  return (value: unknown): boolean => {
    if (typeof value !== 'boolean') throw new Error(`${name} 只接受 true 或 false`)
    return value
  }
}

/** 可写入的设置项校验：越界值在落盘前拒掉。 */
const SETTING_VALUES: Record<MediaSettingKey, (value: unknown) => MediaApiSettings[MediaSettingKey]> = {
  billing: (value) => {
    const parsed = preferenceOf(value)
    if (parsed === undefined) throw new Error('通道偏好只接受 auto / points / awcoin')
    return parsed
  },
  enabled: booleanOf('enabled'),
  showCost: booleanOf('showCost'),
}

/**
 * 各状态码的成本口径。POST 一旦发出就可能已按次扣费，
 * 因此除明确未受理的 400/401/402/403/404/429/503 外一律提示「不要自动重提」。
 * @param status - HTTP 状态码。
 * @returns 面向 Agent 的成本与下一步说明。
 */
export function statusHint(status: number): string {
  if (status === 400) return '参数不合规，未发起查询，不扣费'
  if (status === 401) return '凭据无效或已失效，未发起查询，不扣费：请重新完成设备绑定，或在「应用设置 → API 与平台连接」更新并测试 AIPDD API Key'
  if (status === 402) return '余额不足，本次未扣费：请到平台充值，或在「设置 → 接口能力」改用已绑定的 AIPDD 直连通道'
  if (status === 403) return '平台拒绝该调用（未启用或无权限），不扣费：请到「设置 → 接口能力」启用该通道，或改用已授权的通道'
  if (status === 404) return '该接口未上架，不扣费'
  if (status === 429) return '上游限流，本次按未受理处理；不要连续重提'
  if (status === 502) return '查询失败但可能已扣费，严禁自动重提；请到平台「API 广场 → 我的用量」按 request_id 核对'
  if (status === 503) return '暂无可用渠道，本次按未受理处理'
  return '调用失败，请按 request_id 核对是否已扣费'
}

/**
 * 取平台可能随响应给出的本次扣分。
 * @param header - 响应头读取器。
 * @param body - 已解析的响应体。
 * @returns 扣积分数，平台未给出时为 null（绝不臆造）。
 */
export function pointsCostOf(header: (name: string) => string, body: Record<string, unknown>): number | null {
  const cost = body.cost
  const candidates: unknown[] = [header('x-points-cost'), body.points_cost, body.points,
    cost !== null && typeof cost === 'object' && !Array.isArray(cost) ? (cost as Record<string, unknown>).points : undefined]
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === '' || candidate === null) continue
    const value = Number(candidate)
    if (Number.isFinite(value)) return value
  }
  return null
}

/** OpenAI 风格错误体的可读摘要，最多 400 字。 */
function errorDetail(parsed: Record<string, unknown>, text: string): string {
  const error = parsed.error
  if (error !== null && typeof error === 'object' && !Array.isArray(error)) {
    const row = error as Record<string, unknown>
    const message = strOf(row.message || row.code).trim()
    const type = strOf(row.type).trim()
    const param = strOf(row.param).trim()
    return [message, type !== '' && `type=${type}`, param !== '' && `param=${param}`].filter(Boolean).join(' · ').slice(0, 400)
  }
  return (typeof parsed.message === 'string' ? parsed.message : text.trim()).slice(0, 400)
}

function parseJson(text: string): Record<string, unknown> {
  try {
    return recordOf(JSON.parse(text) as unknown)
  } catch {
    return {}
  }
}

/**
 * 状态页的通道地址解析：单个通道解析失败只降级该通道，不牵连整份状态。
 * 调用路径仍直接使用严格解析（`awcoinMediaBase()`），这里只负责展示。
 * @param resolve - 该通道的严格地址解析。
 * @returns 可展示的地址与失败原因（成功且非空时原因为空串）。
 */
function addressOf(resolve: () => string): { baseUrl: string; reason: string } {
  let baseUrl = ''
  try {
    baseUrl = resolve()
  } catch {
    return { baseUrl: '', reason: '地址配置无效' }
  }
  return { baseUrl, reason: baseUrl ? '' : '地址未配置' }
}

/** 接口能力服务。 */
export class MediaApiService {
  /** API 广场与平台余额探针。 */
  readonly plaza: PlazaProbe
  private readonly calls = new CallLog()

  /**
   * @param ctx - Host context，用于凭据读取与设置写入。
   * @param config - 实时设置取值器。
   * @param transport - 出站传输（生产走 awbotdsh-aipdd 的请求内核，测试可注入）。
   */
  constructor(private readonly ctx: Context, private readonly config: MediaConfigReader, private readonly transport: MediaTransport) {
    this.plaza = new PlazaProbe(ctx)
  }

  /** 装载落盘的调用台账。 */
  async init(): Promise<void> {
    await this.calls.load()
  }

  /** 等待台账落盘收尾，供插件释放时调用。 */
  async dispose(): Promise<void> {
    await this.calls.flushed()
  }

  /** 当前设置。 */
  settings(): MediaApiSettings {
    return { billing: this.config.billing(), enabled: this.config.enabled(), showCost: this.config.showCost() }
  }

  /**
   * 写一项设置到插件入口命名空间（合并后由门面持有 volatile Config）。
   * @param key - 设置项名。
   * @param value - 取值；非法值在写盘前拒掉。
   * @returns 最新设置。
   */
  async setSetting(key: unknown, value: unknown): Promise<MediaApiSettings> {
    const name = strOf(key) as MediaSettingKey
    if (!Object.hasOwn(SETTING_VALUES, name)) throw new Error(`未知设置项：${String(key)}`)
    const next = SETTING_VALUES[name](value)
    await this.config.write(name, next)
    return this.settings()
  }

  /**
   * 执行一次新媒体查询。
   * @param tool - 工具名，写进调用台账。
   * @param platform - `xhs` / `dy` / `wx`。
   * @param operation - `search` / `detail` / `account_list` / `comments`。
   * @param args - 归一参数（keyword/id/url/account_id/cursor/parent_id/comment_id/type/include_video_url）。
   * @param billing - 本次通道覆盖，省略时取默认设置。
   * @param signal - 调用取消信号。
   * @returns 归一结果，含成本说明与方言提示。
   */
  async call(
    tool: string,
    platform: unknown,
    operation: unknown,
    args: Record<string, unknown>,
    billing: unknown,
    signal: AbortSignal,
  ): Promise<MediaCallResult> {
    const route = routeOf(platform, operation)
    return this.callRoute(tool, route, buildRequestBody(route, args), billing, signal)
  }

  /**
   * 调用平台发现到、但本地矩阵没有的接口：按目录返回的路径与参数直发。
   * 计费、台账与错误口径与内置接口相同，只少了本地方言归一（字段原样返回）。
   * @param tool - 工具名，写进调用台账。
   * @param entry - 发现条目（平台 / 操作 / 对外路径）。
   * @param args - 上游参数（已按发现到的参数名整理）。
   * @param billing - 本次通道覆盖。
   * @param signal - 调用取消信号。
   * @returns 归一结果，含实际通道与成本说明。
   */
  async callDiscovered(
    tool: string,
    entry: DiscoveredInterface,
    args: Record<string, unknown>,
    billing: unknown,
    signal: AbortSignal,
  ): Promise<MediaCallResult> {
    const route: MediaRoute = {
      platform: entry.platform as MediaPlatform,
      operation: entry.operation as MediaOperation,
      // 对外路径去掉网关的 /v1 前缀（通道 baseUrl 已含 /v1）。
      path: entry.path.replace(/^\/v1(?=\/)/, ''),
      locator: 'keyword',
      idField: '',
      accountField: '',
      listKey: 'organic_results',
      textField: '',
      params: Object.keys(args),
      notices: ['该接口来自平台目录，按平台返回的原样字段展示。'],
    }
    return this.callRoute(tool, route, args, billing, signal)
  }

  /** 内置与发现接口共用的执行体：解析通道 → 出站 → 计费台账 → 归一结果。 */
  private async callRoute(
    tool: string,
    route: MediaRoute,
    body: Record<string, unknown>,
    billing: unknown,
    signal: AbortSignal,
  ): Promise<MediaCallResult> {
    const source = await resolveChannel(this.ctx, {
      enabled: this.config.enabled(),
      preference: this.config.billing(),
      plaza: this.plaza,
    }, billing)
    const paged = typeof body.cursor === 'string' && body.cursor !== ''
    let response: Awaited<ReturnType<MediaTransport['post']>>
    try {
      response = await this.transport.post(source, route.path, body, signal, route.operation)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.record({ tool, route, source: source.channel, status: 'failed', paged, itemCount: 0, empty: false, requestId: '', attempts: 1,
        note: `请求未完成：${message}。网络中断时先按 request_id 到平台「API 广场 → 我的用量」核对是否已扣费，不要直接重提` })
      throw error
    }
    const text = await response.text().catch(() => '')
    const parsed = parseJson(text)
    const requestId = typeof parsed.request_id === 'string' ? parsed.request_id : response.header('x-request-id')
    if (response.status < 200 || response.status >= 300) {
      const detail = errorDetail(parsed, text)
      const note = `${statusHint(response.status)}${response.attempts > 1 ? `（已按退避重提 ${String(response.attempts - 1)} 次）` : ''}`
      this.record({ tool, route, source: source.channel, status: 'failed', paged, itemCount: 0, empty: false,
        requestId, attempts: response.attempts, note: `HTTP ${String(response.status)} ${detail || note}` })
      throw new Error(`${platformLabel(route.platform)} ${operationLabel(route.operation)} 调用失败（HTTP ${String(response.status)}，通道：${source.label}）`
        + `${detail ? `：${detail}` : ''}。${note}`)
    }
    // Google 搜索经网关返回 SerpAPI 的扁平 JSON（无本站 data 信封），整包即是数据。
    const data = route.platform === 'google' ? (parsed.data ?? parsed) : parsed.data
    const nextCursor = typeof parsed.next_cursor === 'string' ? parsed.next_cursor : ''
    const itemCount = countItems(route, data)
    const costNote = this.config.showCost()
      ? this.costNote(source.channel, pointsCostOf(name => response.header(name), parsed), itemCount === 0, nextCursor !== '', response.attempts)
      : ''
    const result: MediaCallResult = {
      channel: source.channel,
      platform: route.platform,
      operation: route.operation,
      path: route.path,
      request: body,
      request_id: requestId,
      next_cursor: nextCursor,
      paging_notice: nextCursor !== ''
        ? '把 next_cursor 原样作为 cursor 传入可取下一页，但续页会再扣一次，请先确认用户确实要下一页'
        : '',
      item_count: itemCount,
      empty_result: itemCount === 0,
      dialect: {
        id_field: route.idField,
        account_field: route.accountField,
        list_key: route.listKey,
        text_field: route.textField,
        notices: [...route.notices],
      },
      endpoint: `${source.baseUrl}${route.path}`,
      credential_ref: source.keyRef,
      task_id: response.header('x-task-id'),
      attempts: response.attempts,
      cost_note: costNote,
    }
    const listed = normalizeItems(route, data)
    if (route.listKey !== '' || listed.length > 0) result.items = listed
    else result.data = data
    this.record({ tool, route, source: source.channel, status: 'success', paged, itemCount, empty: itemCount === 0,
      requestId, attempts: response.attempts, note: costNote })
    return result
  }

  /**
   * 成本说明行。
   * @param channel - 实际通道。
   * @param points - 平台返回的本次扣分（取不到时为 null）。
   * @param empty - 本次是否空结果。
   * @param hasNext - 是否带续页游标。
   * @param attempts - 含首次在内的尝试次数。
   * @returns 面向 Agent 的一句话。
   */
  costNote(channel: MediaChannel, points: number | null, empty: boolean, hasNext: boolean, attempts: number): string {
    const parts: string[] = [channel === 'points'
      ? points === null
        ? `本次消耗 1 次调用积分（单价见平台 API 广场，通道：${POINTS_LABEL}）`
        : `本次消耗 ${String(points)} 积分（通道：${POINTS_LABEL}）`
      : `本次由上游按次扣费（通道：${AIPDD_LABEL}，平台不经手）`]
    if (empty) parts.push('空结果同样计一次')
    if (hasNext) parts.push('续页会再计一次')
    if (attempts > 1) parts.push(`429 退避重提 ${String(attempts - 1)} 次`)
    return parts.join('；')
  }

  /**
   * 状态报告：两条通道的可用性、余额与最近调用。只读，不发起任何扣费查询。
   * @param refresh - true 时向平台重新取一次 API 广场配置。
   * @returns 设置面板与 `media_status` 共用的视图。
   */
  async status(refresh: boolean = false): Promise<MediaApiStatus> {
    const [plaza, points, awcoin, aipdd, readiness] = await Promise.all([
      refresh ? this.plaza.sync(true) : this.plaza.cached(),
      this.plaza.pointsBalance(),
      awcoinBalance(this.ctx),
      this.aipddKeyState(),
      channelReadiness(this.ctx, this.plaza),
    ])
    const settings = this.settings()
    const link = await readLinkProfile()
    // 状态页只做展示：单个通道的地址解析失败只降级该通道，实际调用仍走严格解析。
    const pointsAddress = addressOf(() => plaza.baseUrl)
    const awcoinAddress = addressOf(() => awcoinMediaBase())
    // 只配一项时，另一项灰显（available=false）并给原因；总开关关闭时两项都灰显。
    const channels: ChannelReport[] = [
      {
        channel: 'points',
        label: POINTS_LABEL,
        available: settings.enabled && readiness.points.ready && pointsAddress.baseUrl !== '',
        reason: !settings.enabled
          ? '接口能力总开关已关闭：到「设置 → 接口能力」打开'
          : readiness.points.reason || pointsAddress.reason,
        baseUrl: pointsAddress.baseUrl,
        keyConfigured: plaza.keyConfigured,
        masked: plaza.masked,
        credentialRef: API_PLAZA_KEY_REF,
        balance: points.value,
        balanceSource: points.source,
      },
      {
        channel: 'awcoin',
        label: AIPDD_LABEL,
        available: settings.enabled && readiness.awcoin.ready && awcoinAddress.baseUrl !== '',
        reason: !settings.enabled
          ? '接口能力总开关已关闭：到「设置 → 接口能力」打开'
          : readiness.awcoin.reason || awcoinAddress.reason,
        baseUrl: awcoinAddress.baseUrl,
        keyConfigured: aipdd.bound,
        masked: aipdd.masked,
        credentialRef: AIPDD_KEY_REF,
        balance: awcoin.value,
        balanceSource: awcoin.source,
      },
    ]
    // auto 时按「已绑定平台则平台优先，否则 AIPDD 优先」解析出本次会走的通道；显式设置不可用时为 null。
    const resolved = !settings.enabled
      ? null
      : settings.billing === 'auto'
        ? pickAutoChannel(readiness)
        : readiness[settings.billing].ready
          ? settings.billing
          : null
    return {
      enabled: settings.enabled,
      preference: settings.billing,
      resolved,
      showCost: settings.showCost,
      catalogUrl: platformCatalogUrl(link.baseUrl),
      channels,
      calls: this.calls.list(),
      discovered: await this.discover(plaza),
    }
  }

  /**
   * 从平台目录发现已上架接口（同规格模板）。
   * @param plaza - 当前平台授权状态；未配对或未启用时返回空，不发请求。
   * @returns 平台 GET /v1/media 的条目（已归一）。
   */
  private async discover(plaza: Awaited<ReturnType<PlazaProbe['cached']>>): Promise<DiscoveredInterface[]> {
    if (!plaza.paired || !plaza.enabled) return []
    const baseUrl = normalizeGatewayBase(plaza.baseUrl)
    const key = await this.plaza.plazaKey()
    if (!baseUrl || !key) return []
    const media = this.ctx.get('aipddMedia')
    if (media === undefined) return []
    try {
      const body = await media.compute.json(
        { id: 'newapi', label: '平台目录', baseUrl, key, keyRefs: [API_PLAZA_KEY_REF] },
        '/media',
        { method: 'GET', signal: AbortSignal.timeout(15_000), timeoutMs: 15_000, attempts: 1, headers: { 'x-client': 'awbotdsh' } },
      )
      const list = body !== null && typeof body === 'object' && Array.isArray((body as { data?: unknown }).data)
        ? (body as { data: unknown[] }).data
        : []
      return list.flatMap((entry): DiscoveredInterface[] => {
        if (entry === null || typeof entry !== 'object') return []
        const row = entry as Record<string, unknown>
        const templateKey = strOf(row.template_key)
        if (!templateKey) return []
        return [{
          templateKey,
          method: row.method === 'GET' ? 'GET' : 'POST',
          platform: strOf(row.platform),
          operation: strOf(row.operation),
          path: strOf(row.path),
          name: strOf(row.name),
          billingUnit: strOf(row.billing_unit) || 'call',
          priceRmb: Number(row.price_rmb) || 0,
          unitPoints: Number(row.unit_points) || 0,
        }]
      })
    } catch {
      // 发现是增强信息：平台不可达时不影响调用与状态展示，下次刷新再试。
      return []
    }
  }

  /** 最近调用记录（只读）。 */
  recentCalls(): MediaCallRecord[] {
    return this.calls.list()
  }

  private record(input: {
    tool: string
    route: ReturnType<typeof routeOf>
    source: MediaChannel
    status: 'success' | 'failed'
    paged: boolean
    itemCount: number
    empty: boolean
    requestId: string
    attempts: number
    note: string
  }): void {
    this.calls.push({
      at: new Date().toISOString(),
      tool: input.tool,
      platform: input.route.platform,
      operation: input.route.operation,
      channel: input.source,
      status: input.status,
      item_count: input.itemCount,
      empty_result: input.empty,
      paged: input.paged,
      request_id: input.requestId,
      attempts: input.attempts,
      note: input.note,
    })
  }

  private async aipddKeyState(): Promise<{ bound: boolean; masked: string }> {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) return { bound: false, masked: '' }
    const ref = credentialRef(AIPDD_KEY_REF)
    const info = await credentials.describe(ref).catch(() => null)
    if (info === null || !info.configured) return { bound: false, masked: '' }
    const value = await resolveCredentialRef(this.ctx, ref).catch(() => '')
    return { bound: true, masked: value ? maskSecret(value) : typeof info.masked === 'string' ? info.masked : '' }
  }
}
