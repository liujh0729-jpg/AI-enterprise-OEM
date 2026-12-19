import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * stdio 桥的子进程 + 假 HTTP 服务器接线测试。
 * 桥是纯 ESM 脚本，只通过环境变量、标准输入输出和真实 HTTP 工作，
 * 因此这里用 spawn 启动它，并用本地 http.createServer 记录与回放请求。
 */

const bridgePath = fileURLToPath(new URL('../assets/stage/mcp-stdio.mjs', import.meta.url))

interface Recorded {
  path: string
  cookie: string | undefined
  body: string
}

interface Bridge {
  proc: ChildProcessWithoutNullStreams
  lines: string[]
  stderr: string
}

const bridges: Bridge[] = []
const servers: Server[] = []
const tempDirs: string[] = []

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mcp-stdio-'))
  tempDirs.push(dir)
  return dir
}

/** 从继承环境里抹掉桥读取的配置名，再叠加本用例需要的值。 */
function bridgeEnv(overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of [
    'AWBOTDSH_MCP_ENDPOINT',
    'AWBOTDSH_BASE_URL',
    'AWBOTDSH_MCP_COOKIE',
    'AWBOTDSH_MCP_LAUNCH_TOKEN',
    'AWBOTDSH_MCP_TOKEN',
    'AWBOTDSH_MCP_CONFIG',
  ]) delete env[key]
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) env[key] = value
  }
  return env
}

function startBridge(env: NodeJS.ProcessEnv): Bridge {
  const proc = spawn(process.execPath, [bridgePath], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  const bridge: Bridge = { proc, lines: [], stderr: '' }
  let buffer = ''
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (chunk: string) => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line) bridge.lines.push(line)
      index = buffer.indexOf('\n')
    }
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (chunk: string) => { bridge.stderr += chunk })
  bridges.push(bridge)
  return bridge
}

function send(bridge: Bridge, message: unknown): void {
  bridge.proc.stdin.write(`${JSON.stringify(message)}\n`)
}

async function waitForLines(bridge: Bridge, count: number): Promise<string[]> {
  await vi.waitFor(() => {
    expect(bridge.lines.length).toBeGreaterThanOrEqual(count)
  }, { timeout: 15_000, interval: 25 })
  return bridge.lines
}

async function waitForRequests(requests: Recorded[], count: number): Promise<void> {
  await vi.waitFor(() => {
    expect(requests.length).toBeGreaterThanOrEqual(count)
  }, { timeout: 15_000, interval: 25 })
}

async function startFakeServer(): Promise<{ server: Server; endpoint: string; requests: Recorded[] }> {
  const requests: Recorded[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push({ path: req.url ?? '', cookie: req.headers.cookie, body })
      if (req.url?.startsWith('/connect')) {
        res.writeHead(200, { 'set-cookie': 'session=from-token; Path=/; HttpOnly' })
        res.end('ok')
        return
      }
      if (req.url !== '/api/drama/mcp') {
        res.writeHead(404)
        res.end('not found')
        return
      }
      const message: unknown = JSON.parse(body)
      if (Array.isArray(message)) {
        const replies = message.map(item => ({
          jsonrpc: '2.0',
          id: (item as { id?: unknown }).id ?? null,
          result: { method: (item as { method?: string }).method },
        }))
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify(replies))
        return
      }
      const single = message as { id?: unknown; method?: string }
      if (single.method === 'fail') {
        res.writeHead(500)
        res.end('boom')
        return
      }
      if (single.id === undefined) {
        res.writeHead(202)
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: single.id, result: { method: single.method } }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  const { port } = server.address() as AddressInfo
  return { server, endpoint: `http://127.0.0.1:${port}`, requests }
}

afterEach(async () => {
  for (const bridge of bridges.splice(0)) {
    if (bridge.proc.exitCode !== null || bridge.proc.signalCode !== null) continue
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => { bridge.proc.kill('SIGKILL'); resolve() }, 5_000)
      bridge.proc.once('close', () => { clearTimeout(timer); resolve() })
      bridge.proc.stdin.end()
      bridge.proc.kill()
    })
  }
  for (const server of servers.splice(0)) {
    await new Promise<void>(resolve => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('mcp-stdio bridge', () => {
  it('forwards an initialize line to /api/drama/mcp with the cookie and writes the reply back', async () => {
    const { endpoint, requests } = await startFakeServer()
    const bridge = startBridge(bridgeEnv({
      AWBOTDSH_MCP_ENDPOINT: endpoint,
      AWBOTDSH_MCP_COOKIE: 'session=test',
      DSH_HOME: tempHome(),
    }))
    send(bridge, { jsonrpc: '2.0', id: 1, method: 'initialize' })
    const [line] = await waitForLines(bridge, 1)
    expect(JSON.parse(line!)).toEqual({ jsonrpc: '2.0', id: 1, result: { method: 'initialize' } })
    expect(requests[0]).toMatchObject({ path: '/api/drama/mcp', cookie: 'session=test' })
    expect(JSON.parse(requests[0]!.body)).toEqual({ jsonrpc: '2.0', id: 1, method: 'initialize' })
  })

  it('writes nothing for a notification, even though it is forwarded to the server', async () => {
    const { endpoint, requests } = await startFakeServer()
    const bridge = startBridge(bridgeEnv({
      AWBOTDSH_MCP_ENDPOINT: endpoint,
      AWBOTDSH_MCP_COOKIE: 'session=test',
      DSH_HOME: tempHome(),
    }))
    send(bridge, { jsonrpc: '2.0', method: 'notifications/initialized' })
    send(bridge, { jsonrpc: '2.0', id: 2, method: 'initialize' })
    await waitForLines(bridge, 1)
    await waitForRequests(requests, 2)
    expect(bridge.lines).toHaveLength(1)
    expect(JSON.parse(bridge.lines[0]!)).toMatchObject({ id: 2 })
    expect(requests.map(request => JSON.parse(request.body).method)).toEqual(['notifications/initialized', 'initialize'])
  })

  it('writes back the whole reply of a batch request', async () => {
    const { endpoint } = await startFakeServer()
    const bridge = startBridge(bridgeEnv({
      AWBOTDSH_MCP_ENDPOINT: endpoint,
      AWBOTDSH_MCP_COOKIE: 'session=test',
      DSH_HOME: tempHome(),
    }))
    send(bridge, [
      { jsonrpc: '2.0', id: 10, method: 'tools/list' },
      { jsonrpc: '2.0', id: 11, method: 'ping' },
    ])
    const [line] = await waitForLines(bridge, 1)
    expect(JSON.parse(line!)).toEqual([
      { jsonrpc: '2.0', id: 10, result: { method: 'tools/list' } },
      { jsonrpc: '2.0', id: 11, result: { method: 'ping' } },
    ])
  })

  it('writes an error object for an HTTP 500 and keeps running', async () => {
    const { endpoint } = await startFakeServer()
    const bridge = startBridge(bridgeEnv({
      AWBOTDSH_MCP_ENDPOINT: endpoint,
      AWBOTDSH_MCP_COOKIE: 'session=test',
      DSH_HOME: tempHome(),
    }))
    send(bridge, { jsonrpc: '2.0', id: 7, method: 'fail' })
    const [line] = await waitForLines(bridge, 1)
    expect(JSON.parse(line!)).toEqual({ jsonrpc: '2.0', id: 7, error: { code: -32000, message: 'HTTP 500: boom' } })
    expect(bridge.proc.exitCode).toBeNull()
    send(bridge, { jsonrpc: '2.0', id: 8, method: 'initialize' })
    const lines = await waitForLines(bridge, 2)
    expect(JSON.parse(lines[1]!)).toMatchObject({ id: 8, result: { method: 'initialize' } })
  })

  it('exits non-zero with an actionable hint when the endpoint is missing', async () => {
    const bridge = startBridge(bridgeEnv({ AWBOTDSH_MCP_COOKIE: 'session=test', DSH_HOME: tempHome() }))
    const code = await new Promise<number | null>(resolve => bridge.proc.once('close', resolve))
    expect(code).not.toBe(0)
    expect(bridge.stderr).toContain('缺少端点')
    expect(bridge.stderr).toContain('AWBOTDSH_MCP_ENDPOINT')
  })

  it('exits non-zero with an actionable hint when neither cookie nor launch token is available', async () => {
    const { endpoint } = await startFakeServer()
    const bridge = startBridge(bridgeEnv({ AWBOTDSH_MCP_ENDPOINT: endpoint, DSH_HOME: tempHome() }))
    const code = await new Promise<number | null>(resolve => bridge.proc.once('close', resolve))
    expect(code).not.toBe(0)
    expect(bridge.stderr).toContain('缺少会话')
    expect(bridge.stderr).toContain('AWBOTDSH_MCP_COOKIE')
  })

  it('exchanges a launch token through GET /connect and uses the returned cookie', async () => {
    const { endpoint, requests } = await startFakeServer()
    const bridge = startBridge(bridgeEnv({
      AWBOTDSH_MCP_ENDPOINT: endpoint,
      AWBOTDSH_MCP_LAUNCH_TOKEN: 'a b',
      DSH_HOME: tempHome(),
    }))
    send(bridge, { jsonrpc: '2.0', id: 3, method: 'initialize' })
    await waitForLines(bridge, 1)
    expect(requests[0]!.path).toBe('/connect?interactions=none&token=a%20b')
    const call = requests.find(request => request.path === '/api/drama/mcp')
    expect(call?.cookie).toBe('session=from-token')
  })
})
