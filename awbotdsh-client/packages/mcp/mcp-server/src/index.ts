/**
 * Local MCP server for every tool visible to one DSH Agent.
 *
 * The server is mounted by the AWBotDSH MCP plugin, listens only on the
 * existing loopback web surface, and requires a bearer token stored under the
 * Harness home. It projects the live `ctx.tools` registry, so tools registered
 * by any loaded plugin become MCP tools without a second catalog.
 * @module @deepseek-ai/dsh-mcp-server
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join, dirname } from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { AgentMcpServer } from './server.ts'
import { createAgentMcpServer } from './server.ts'
import type { ConsentMode } from './consent.ts'

export const name = 'mcp-server'
export const inject = ['webServer', 'tools', 'agents', 'attachments', 'systemPrompt']

/** Connection policy and filesystem locations for one local MCP server. */
export interface Config {
  /** Exact HTTP path for the MCP endpoint. Defaults to `/mcp`. */
  path: string
  /** Approval mode for tool questions: `elicit` forwards to the MCP client; `allow` grants approvals. */
  consent: ConsentMode
  /** Absolute Agent working directory. Defaults to `$DSH_HOME/mcp-server/workspace`. */
  workspace: string
  /** Token record path. Defaults to `$DSH_HOME/mcp-server.json`. */
  tokenFile: string
}

export const Config: Schema<Partial<Config>, Config> = Schema.object({
  path: Schema.string().default('/mcp'),
  consent: Schema.union([Schema.const('allow'), Schema.const('elicit')]).default('elicit'),
  workspace: Schema.string(),
  tokenFile: Schema.string(),
})

function tokenPath(config: Config): string {
  return config.tokenFile || join(resolveDshHome(), 'mcp-server.json')
}

function workspacePath(config: Config): string {
  return config.workspace || join(resolveDshHome(), 'mcp-server', 'workspace')
}

/** A token record readable only by its owner; group and other bits stay clear. */
const TOKEN_FILE_MODE = 0o600

/**
 * Read the bearer token record at `path`, creating it when absent.
 *
 * An existing record readable by group or others is narrowed to {@link TOKEN_FILE_MODE} before its
 * token is used. Only a missing file (or missing parent directory) and an unparsable or invalid
 * record are replaced; any other read failure, such as insufficient permission, propagates instead
 * of overwriting a record this process cannot inspect.
 * @param path - absolute token record path.
 * @returns the stored or newly generated bearer token.
 */
async function readOrCreateToken(path: string): Promise<string> {
  let text: string | undefined
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
  }
  if (text !== undefined) {
    const mode = (await stat(path)).mode & 0o777
    if (process.platform !== 'win32' && (mode & 0o077) !== 0) await chmod(path, TOKEN_FILE_MODE)
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch (error) {
      // A corrupt record is replaced below; JSON.parse raises only SyntaxError for a string input.
      if (!(error instanceof SyntaxError)) throw error
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value)
      && typeof (value as { token?: unknown }).token === 'string'
      && (value as { token: string }).token.length >= 32) {
      return (value as { token: string }).token
    }
  }
  const token = randomBytes(32).toString('hex')
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify({ token }, null, 2)}\n`, { mode: TOKEN_FILE_MODE })
  return token
}

function authToken(req: IncomingMessage): string {
  const auth = req.headers.authorization
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) return auth.slice('Bearer '.length).trim()
  const token = req.headers['x-mcp-token']
  return typeof token === 'string' ? token.trim() : ''
}

/** Compare a presented bearer token with the stored one in constant time; a length mismatch is an immediate rejection. */
function authorized(req: IncomingMessage, token: string): boolean {
  const received = Buffer.from(authToken(req))
  const expected = Buffer.from(token)
  return received.length === expected.length && timingSafeEqual(received, expected)
}

// The server listens only on loopback, so request targets parse against a fixed local origin instead of the
// client-supplied Host header.
const LOOPBACK_ORIGIN = 'http://127.0.0.1'

function toWebRequest(req: IncomingMessage): Request {
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    headers.set(key, Array.isArray(value) ? value.join(',') : value)
  }
  const init: RequestInit & { duplex?: 'half' } = { method: req.method ?? 'GET', headers }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = Readable.toWeb(req) as ReadableStream<Uint8Array>
    init.duplex = 'half'
  }
  return new Request(new URL(req.url ?? '/', LOOPBACK_ORIGIN), init)
}

async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  res.statusCode = response.status
  response.headers.forEach((value, key) => res.setHeader(key, value))
  if (response.body === null) {
    res.end()
    return
  }
  await new Promise<void>((resolve, reject) => {
    const stream = Readable.fromWeb(response.body as unknown as NodeReadableStream)
    stream.on('error', reject)
    res.on('finish', resolve)
    res.on('error', reject)
    stream.pipe(res)
  })
}

export async function apply(ctx: Context, config: Config): Promise<void> {
  const token = await readOrCreateToken(tokenPath(config))
  const workspace = workspacePath(config)
  await mkdir(workspace, { recursive: true })
  const lifetime = new AbortController()
  let runtime: Promise<AgentMcpServer> | undefined
  const ensure = (): Promise<AgentMcpServer> => runtime ??= createAgentMcpServer(ctx, {
    consent: config.consent,
    cwd: workspace,
    signal: lifetime.signal,
  })
  const route = ctx.webServer.register({
    kind: 'exact',
    path: config.path,
    auth: 'anonymous',
    handler: async (req, res) => {
      if (!authorized(req, token)) {
        res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: 'MCP token required' }))
        return
      }
      try {
        const server = await ensure()
        const request = toWebRequest(req)
        const response = await server.transport.handleRequest(request)
        await writeWebResponse(res, response)
      } catch (error) {
        if (res.headersSent) {
          res.destroy()
          return
        }
        res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }))
      }
    },
  })
  ctx.effect(() => () => { route() }, 'mcp-server.route')
  ctx.effect(() => () => {
    lifetime.abort()
    const pending = runtime
    runtime = undefined
    void pending?.then(server => server.dispose()).catch(() => undefined)
  }, 'mcp-server.runtime')
}
