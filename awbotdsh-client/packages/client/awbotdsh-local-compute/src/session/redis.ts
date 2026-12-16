/**
 * 最小 Redis 客户端（RESP2）：只实现任务通道需要的命令，不引入第三方依赖。
 *
 * - 单连接串行请求：按发送顺序响应，队列保证一一对应；
 * - 超时与中止：每个请求都有超时，连接断开时全部拒绝；
 * - 只连平台下发的地址（默认本机回环），不做发现、不做集群。
 *
 * 支持的命令：PING、AUTH、BLPOP、RPUSH、LPUSH、LSET、LRANGE、LLEN、LPOP、DEL、SET、GET、EXPIRE。
 */
import { connect, type Socket } from 'node:net'

/** 连接参数：地址与可选口令。 */
export interface RedisConnectOptions {
  readonly host: string
  readonly port: number
  /** 口令：存在时先发 AUTH。 */
  readonly password?: string | undefined
  /** 连接超时（毫秒）。 */
  readonly connectTimeoutMs?: number
  /** 单条命令超时（毫秒）。 */
  readonly commandTimeoutMs?: number
}

/** Redis 返回的错误（`-ERR ...`）。 */
export class RedisError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RedisError'
  }
}

/** 一个已连接的 Redis 客户端。 */
export class RedisClient {
  private socket: Socket
  private buffer = Buffer.alloc(0)
  private readonly pending: Array<{ resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }> = []
  private closed = false
  private readonly commandTimeoutMs: number

  private constructor(socket: Socket, commandTimeoutMs: number) {
    this.socket = socket
    this.commandTimeoutMs = commandTimeoutMs
    socket.on('data', (chunk: Buffer) => this.onData(chunk))
    socket.on('error', (error: Error) => this.failAll(error))
    socket.on('close', () => this.failAll(new Error('Redis 连接已关闭')))
  }

  /**
   * 连接并（可选）鉴权。
   * @param options - 地址、口令与超时。
   * @returns 可用客户端。
   */
  static async connect(options: RedisConnectOptions): Promise<RedisClient> {
    const socket = connect({ host: options.host, port: options.port })
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { socket.destroy(); reject(new Error('Redis 连接超时')) }, options.connectTimeoutMs ?? 5_000)
      socket.once('connect', () => { clearTimeout(timer); resolve() })
      socket.once('error', (error: Error) => { clearTimeout(timer); reject(error) })
    })
    const client = new RedisClient(socket, options.commandTimeoutMs ?? 30_000)
    if (options.password) {
      try {
        await client.command('AUTH', options.password)
      } catch (error) {
        // 鉴权失败时不能把半开的连接留给调用方：先关闭再抛错。
        client.close()
        throw error
      }
    }
    return client
  }

  /** 是否仍然连接。 */
  get connected(): boolean {
    return !this.closed
  }

  /**
   * 发送一条命令。
   * @param args - 命令与参数。
   * @returns 解析后的回复。
   */
  command(...args: Array<string | number>): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('Redis 连接已关闭'))
    const payload = encodeCommand(args)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.pending.findIndex((entry) => entry.resolve === settle.resolve)
        if (index >= 0) this.pending.splice(index, 1)
        reject(new Error(`Redis 命令超时：${String(args[0])}`))
      }, this.commandTimeoutMs)
      const settle = {
        resolve: (value: unknown) => { clearTimeout(timer); resolve(value) },
        reject: (error: Error) => { clearTimeout(timer); reject(error) },
        timer,
      }
      this.pending.push(settle)
      this.socket.write(payload)
    })
  }

  /** 关闭连接。 */
  close(): void {
    this.closed = true
    this.socket.destroy()
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      const parsed = parseReply(this.buffer)
      if (!parsed) return
      this.buffer = this.buffer.subarray(parsed.consumed)
      const next = this.pending.shift()
      if (!next) continue
      if (parsed.value instanceof RedisError) next.reject(parsed.value)
      else next.resolve(parsed.value)
    }
  }

  private failAll(error: Error): void {
    this.closed = true
    for (const entry of this.pending.splice(0)) entry.reject(error)
  }
}

/** 编码为 RESP 数组（二进制安全，长度按字节算）。 */
export function encodeCommand(args: ReadonlyArray<string | number>): Buffer {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`)]
  for (const arg of args) {
    const bytes = Buffer.from(String(arg), 'utf8')
    parts.push(Buffer.from(`$${bytes.length}\r\n`), bytes, Buffer.from('\r\n'))
  }
  return Buffer.concat(parts)
}

/** 一次解析结果：值 + 消耗的字节数。 */
export interface ParsedReply {
  readonly value: unknown
  readonly consumed: number
}

/**
 * 解析一个 RESP2 回复；数据不完整时返回 null。
 * @param buffer - 累积的字节。
 * @returns 解析结果或 null。
 */
export function parseReply(buffer: Buffer): ParsedReply | null {
  return parseAt(buffer, 0)
}

function parseAt(buffer: Buffer, offset: number): ParsedReply | null {
  if (offset >= buffer.length) return null
  const type = buffer[offset]
  const lineEnd = buffer.indexOf('\r\n', offset + 1)
  if (lineEnd < 0) return null
  const line = buffer.subarray(offset + 1, lineEnd).toString('utf8')
  const headerEnd = lineEnd + 2
  switch (String.fromCharCode(type!)) {
    case '+': return { value: line, consumed: headerEnd }
    case '-': return { value: new RedisError(line), consumed: headerEnd }
    case ':': return { value: Number(line), consumed: headerEnd }
    case '$': {
      const length = Number(line)
      if (length < 0) return { value: null, consumed: headerEnd }
      if (buffer.length < headerEnd + length + 2) return null
      return { value: buffer.subarray(headerEnd, headerEnd + length).toString('utf8'), consumed: headerEnd + length + 2 }
    }
    case '*': {
      const count = Number(line)
      if (count < 0) return { value: null, consumed: headerEnd }
      const items: unknown[] = []
      let cursor = headerEnd
      for (let index = 0; index < count; index += 1) {
        const item = parseAt(buffer, cursor)
        if (!item) return null
        if (item.value instanceof RedisError) return { value: item.value, consumed: item.consumed }
        items.push(item.value)
        cursor = item.consumed
      }
      return { value: items, consumed: cursor }
    }
    default:
      throw new Error(`不支持的 RESP 类型：${String.fromCharCode(type!)}`)
  }
}
