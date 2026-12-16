import { createServer, type Server, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { encodeCommand, parseReply, RedisClient, RedisError } from '../src/session/redis.js'

/**
 * 本机最小假 Redis（RESP2）：只实现本插件用到的命令子集，
 * 用真实 TCP 往返验证编码、解析、鉴权与队列语义。
 */
let server: Server
let port = 0
const store = new Map<string, string[]>()
let password = ''

function replyBulk(value: string | null): Buffer {
  return value === null ? Buffer.from('$-1\r\n') : Buffer.concat([Buffer.from(`$${Buffer.byteLength(value)}\r\n`), Buffer.from(value), Buffer.from('\r\n')])
}
function replyArray(items: Array<string | null>): Buffer {
  return Buffer.concat([Buffer.from(`*${items.length}\r\n`), ...items.map(replyBulk)])
}

function serve(socket: Socket): void {
  let buffer = Buffer.alloc(0)
  let authed = password === ''
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      const parsed = parseReply(buffer)
      if (!parsed) return
      buffer = buffer.subarray(parsed.consumed)
      const args = (parsed.value as string[]).map(String)
      const [command, ...rest] = args
      const name = (command ?? '').toUpperCase()
      if (name === 'AUTH') {
        authed = rest[0] === password
        socket.write(authed ? '+OK\r\n' : '-WRONGPASS invalid password\r\n')
      } else if (!authed) {
        socket.write('-NOAUTH Authentication required.\r\n')
      } else if (name === 'PING') {
        socket.write('+PONG\r\n')
      } else if (name === 'RPUSH') {
        const list = store.get(rest[0]!) ?? []
        list.push(rest[1]!)
        store.set(rest[0]!, list)
        socket.write(`:${list.length}\r\n`)
      } else if (name === 'BLPOP') {
        const key = rest[0]!
        const list = store.get(key) ?? []
        const value = list.shift()
        if (value === undefined) socket.write('*-1\r\n')
        else socket.write(replyArray([key, value]))
      } else if (name === 'EXPIRE') {
        socket.write(':1\r\n')
      } else {
        socket.write('-ERR unknown command\r\n')
      }
    }
  })
}

beforeAll(async () => {
  server = createServer(serve)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('最小 Redis 客户端（真实 TCP）', () => {
  it('命令编码为 RESP 数组，按字节计长度', () => {
    expect(encodeCommand(['SET', 'k', '值']).toString()).toBe('*3\r\n$3\r\nSET\r\n$1\r\nk\r\n$3\r\n值\r\n')
  })

  it('解析各类回复与不完整数据', () => {
    expect(parseReply(Buffer.from('+OK\r\n'))).toEqual({ value: 'OK', consumed: 5 })
    expect(parseReply(Buffer.from(':42\r\n'))).toEqual({ value: 42, consumed: 5 })
    expect(parseReply(Buffer.from('$-1\r\n'))).toEqual({ value: null, consumed: 5 })
    const array = parseReply(Buffer.from('*2\r\n$1\r\na\r\n$1\r\nb\r\n'))
    expect(array).toEqual({ value: ['a', 'b'], consumed: 18 })
    expect(parseReply(Buffer.from('*2\r\n$1\r\na\r\n'))).toBeNull()
    const error = parseReply(Buffer.from('-ERR bad\r\n'))
    expect(error?.value).toBeInstanceOf(RedisError)
  })

  it('口令错误时 AUTH 失败', async () => {
    password = 'secret'
    try {
      await expect(RedisClient.connect({ host: '127.0.0.1', port, password: 'wrong' })).rejects.toThrow('WRONGPASS')
      const client = await RedisClient.connect({ host: '127.0.0.1', port, password: 'secret' })
      expect(await client.command('PING')).toBe('PONG')
      client.close()
    } finally {
      password = ''
    }
  })

  it('RPUSH 后 BLPOP 取出，再取为空', async () => {
    const client = await RedisClient.connect({ host: '127.0.0.1', port })
    await client.command('RPUSH', 'q', 'one')
    expect(await client.command('BLPOP', 'q', 1)).toEqual(['q', 'one'])
    expect(await client.command('BLPOP', 'q', 1)).toBeNull()
    client.close()
  })

  it('连接关闭后命令被拒绝', async () => {
    const client = await RedisClient.connect({ host: '127.0.0.1', port })
    client.close()
    await expect(client.command('PING')).rejects.toThrow('已关闭')
  })
})
