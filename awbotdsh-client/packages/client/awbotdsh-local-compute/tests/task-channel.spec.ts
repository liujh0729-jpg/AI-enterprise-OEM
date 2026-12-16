import { createServer, type Server, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { parseTaskChannel, TaskChannel } from '../src/session/task-channel.js'
import { parseReply } from '../src/session/redis.js'

/** 本机最小假 Redis：只实现 BLPOP / RPUSH / EXPIRE，验证任务通道语义。 */
let server: Server
let port = 0
const lists = new Map<string, string[]>()
const expirations: Array<[string, number]> = []

function bulk(value: string): Buffer {
  return Buffer.concat([Buffer.from(`$${Buffer.byteLength(value)}\r\n`), Buffer.from(value), Buffer.from('\r\n')])
}

function serve(socket: Socket): void {
  let buffer = Buffer.alloc(0)
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      const parsed = parseReply(buffer)
      if (!parsed) return
      buffer = buffer.subarray(parsed.consumed)
      const [command, ...rest] = (parsed.value as string[]).map(String)
      const name = (command ?? '').toUpperCase()
      if (name === 'BLPOP') {
        const key = rest[0]!
        const list = lists.get(key) ?? []
        const value = list.shift()
        if (value === undefined) socket.write('*-1\r\n')
        else socket.write(Buffer.concat([Buffer.from('*2\r\n'), bulk(key!), bulk(value)]))
      } else if (name === 'RPUSH') {
        const list = lists.get(rest[0]!) ?? []
        list.push(rest[1]!)
        lists.set(rest[0]!, list)
        socket.write(`:${list.length}\r\n`)
      } else if (name === 'EXPIRE') {
        expirations.push([rest[0]!, Number(rest[1])])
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

describe('Redis 任务通道（取代双向流）', () => {
  it('连接信息逐字段校验', () => {
    expect(parseTaskChannel({ host: '127.0.0.1', port: 6379, prefix: 'aipdd:compute:' }, 'd1'))
      .toEqual({ host: '127.0.0.1', port: 6379, prefix: 'aipdd:compute', deviceId: 'd1' })
    expect(() => parseTaskChannel({ port: 6379, prefix: 'p' }, 'd1')).toThrow('Redis 地址')
    expect(() => parseTaskChannel({ host: 'h', port: 'x', prefix: 'p' }, 'd1')).toThrow('端口')
    expect(() => parseTaskChannel({ host: 'h', port: 1, prefix: 'p' }, '')).toThrow('设备')
  })

  it('按键名收任务、回写结果并设置过期', async () => {
    const channel = new TaskChannel({ host: '127.0.0.1', port, prefix: 'aipdd:compute', deviceId: 'dev-1' })
    expect(channel.queueKey()).toBe('aipdd:compute:queue:dev-1')
    lists.set(channel.queueKey(), [JSON.stringify({ id: 't1', kind: 'llm', payload: {} })])
    const raw = await channel.next(1)
    expect(raw === null ? null : (JSON.parse(raw) as { id: string }).id).toBe('t1')
    await channel.publishResult('t1', { taskId: 't1', phase: 'finished' })
    expect(lists.get(channel.resultKey('t1'))).toEqual([JSON.stringify({ taskId: 't1', phase: 'finished' })])
    expect(expirations).toContainEqual([channel.resultKey('t1'), 7 * 24 * 3600])
    channel.close()
  })

  it('队列为空时返回 null，中止后立即返回', async () => {
    const channel = new TaskChannel({ host: '127.0.0.1', port, prefix: 'p', deviceId: 'dev-2' })
    expect(await channel.next(1)).toBeNull()
    const controller = new AbortController()
    controller.abort()
    expect(await channel.next(5, controller.signal)).toBeNull()
    channel.close()
  })
})
