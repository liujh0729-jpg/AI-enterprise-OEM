/**
 * Redis 任务通道：取代双向流，插件从这里收任务、回结果。
 *
 * - 连接信息由平台在 API Key 鉴权后下发（用户不填写）；
 * - 收任务：`BLPOP <prefix>:queue:<deviceId>`（阻塞、超时可重试）；
 * - 回结果：`RPUSH <prefix>:results:<assignmentId>`，并给结果键设置过期时间，
 *   防止平台未消费时无限堆积；
 * - 同一设备同一时刻只处理一条任务（由接单循环的并发槽保证）；
 * - 消息按 JSON 严格解析，非法消息丢弃并记录原因。
 */
import { RedisClient, type RedisConnectOptions } from './redis.js'

/** 平台下发的连接信息。 */
export interface TaskChannelConfig {
  /** Redis 主机。 */
  readonly host: string
  /** Redis 端口。 */
  readonly port: number
  /** 可选口令。 */
  readonly password?: string | undefined
  /** 键前缀，例如 `aipdd:compute`。 */
  readonly prefix: string
  /** 本设备 id：决定队列名。 */
  readonly deviceId: string
}

/** 结果键的保留时间（秒）：7 天。 */
const RESULT_TTL_SECS = 7 * 24 * 3600

/**
 * 解析平台下发的连接信息（外部输入，逐字段校验）。
 * @param raw - 平台返回的 JSON。
 * @param deviceId - 本设备 id。
 * @returns 校验后的配置；缺字段时抛错。
 */
export function parseTaskChannel(raw: unknown, deviceId: string): TaskChannelConfig {
  const row = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const host = typeof row.host === 'string' ? row.host.trim() : ''
  const port = Number(row.port)
  const prefix = typeof row.prefix === 'string' ? row.prefix.trim().replace(/:+$/, '') : ''
  const password = typeof row.password === 'string' && row.password ? row.password : undefined
  if (!host) throw new Error('平台未下发 Redis 地址')
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('平台下发的 Redis 端口不合法')
  if (!prefix) throw new Error('平台未下发 Redis 键前缀')
  if (!deviceId.trim()) throw new Error('设备尚未注册，无法建立任务通道')
  return { host, port, ...(password !== undefined ? { password } : {}), prefix, deviceId }
}

/** 一台设备上的一条任务通道。 */
export class TaskChannel {
  private client: RedisClient | null = null

  constructor(private readonly config: TaskChannelConfig) {}

  /** 本设备的任务队列键。 */
  queueKey(): string {
    return `${this.config.prefix}:queue:${this.config.deviceId}`
  }

  /** 某任务的结果键。 */
  resultKey(assignmentId: string): string {
    return `${this.config.prefix}:results:${assignmentId}`
  }

  /**
   * 连接（必要时鉴权）。
   * @param overrides - 测试时可覆盖连接参数。
   */
  async connect(overrides: Partial<RedisConnectOptions> = {}): Promise<void> {
    if (this.client?.connected) return
    this.client = await RedisClient.connect({
      host: this.config.host,
      port: this.config.port,
      ...(this.config.password !== undefined ? { password: this.config.password } : {}),
      ...overrides,
    })
  }

  /** 关闭连接。 */
  close(): void {
    this.client?.close()
    this.client = null
  }

  /**
   * 阻塞等待下一条任务消息。
   * @param timeoutSecs - 阻塞秒数；超时返回 null。
   * @param signal - 中止信号：中止时立即返回 null。
   * @returns 原始消息文本；无消息为 null。
   */
  async next(timeoutSecs = 5, signal?: AbortSignal): Promise<string | null> {
    if (signal?.aborted) return null
    if (!this.client?.connected) await this.connect()
    if (!this.client) return null
    const reply = await this.client.command('BLPOP', this.queueKey(), timeoutSecs) as unknown
    if (!Array.isArray(reply) || reply.length < 2) return null
    const value = reply[1]
    return typeof value === 'string' ? value : null
  }

  /**
   * 回写任务结果。
   * @param assignmentId - 任务分配号。
   * @param message - 结果对象（事件、证据、签名或产物引用）。
   */
  async publishResult(assignmentId: string, message: unknown): Promise<void> {
    if (!this.client?.connected) await this.connect()
    const client = this.client
    if (!client) throw new Error('任务通道未连接')
    const key = this.resultKey(assignmentId)
    await client.command('RPUSH', key, JSON.stringify(message))
    await client.command('EXPIRE', key, RESULT_TTL_SECS)
  }
}
