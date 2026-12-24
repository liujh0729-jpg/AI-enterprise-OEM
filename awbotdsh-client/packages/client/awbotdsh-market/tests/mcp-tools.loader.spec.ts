/**
 * MCP 管理工具的 Loader 组合回归。
 *
 * 组合路径贴近线上：Loader 提供入口树与模块解析，Include 提供文件驱动的树，
 * 本包 `cordis.patch.yml` 作为 bundle patch 层原样读取并叠加（与 profile 加载它是同一条路径），
 * 装载的是本包真实入口 `src/index.ts`（`apply` → `registerMcpTools`）。断言 11 个工具
 * 确实注册进真实的 tools 服务、名称唯一、描述中英双语，并通过真实的
 * `ctx.tools.execute()` 跑通 `mcp_server_save` → `mcp_server_list`。
 *
 * 仍是桩/简化的地方：
 * - 只改写入口模块名（`@aipdd/dsh-awbotdsh-market` → `cordis:awbotdsh-market`），因为测试进程里
 *   没有安装该工作区包，Loader 无法按包名解析；
 * - 不启动完整 headless profile，而是直接组合本包所需的 Host 行；
 * - `settings` / `mcpManager` 是外部服务（线上由 mcp-manager 提供），按要求用最小桩替代；
 *   `webServer` 只记录路由；`fetch` 被替换成空目录响应，避免预热目录触网。
 * `tools`、`tool-registry-native`、`systemPrompt`、`sessionProjections` 与 Loader / Include
 * 都是真实实现。
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Include, { parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeRoot from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as market from '../src/index.ts'

/** 与 src/mcp-tools.ts 一一对应的工具名。 */
const TOOL_NAMES = [
  'mcp_server_list',
  'mcp_server_get',
  'mcp_server_save',
  'mcp_server_remove',
  'mcp_server_enable',
  'mcp_server_disable',
  'mcp_server_probe',
  'mcp_server_restart',
  'mcp_server_import',
  'mcp_server_authorize',
  'mcp_server_sign_out',
] as const

/** 桩 settings：一个 mcp 命名空间，mutate 落在内存里。 */
function settingsStub() {
  const state = { servers: { github: { transport: 'stdio', command: 'npx', args: ['-y', 'server-github'], enabled: true } } as Record<string, Record<string, unknown>> }
  return {
    describe: () => [{ ns: 'mcp', revision: 3, value: state }],
    mutate: vi.fn(async (_ns: string, ops: ReadonlyArray<{ op: string; path: string[]; value?: unknown }>) => {
      for (const op of ops) {
        const name = op.path[1]
        if (name === undefined) continue
        if (op.op === 'unset') Reflect.deleteProperty(state.servers, name)
        else if (op.path.length === 2) state.servers[name] = op.value as Record<string, unknown>
        else if (op.path[2] === 'enabled') Object.assign(state.servers[name] ??= {}, { enabled: op.value })
      }
    }),
    state,
  }
}

/** 桩 mcpManager：固定运行状态，probe / restart 可断言。 */
function managerStub() {
  return {
    list: () => [{ name: 'github', configured: true, status: { state: 'connected', toolCount: 2 } }],
    probe: vi.fn(async (name: string) => ({ ok: true, serverName: name, toolNames: ['a'], truncated: false, durationMs: 1, closeConfirmed: true })),
    restart: vi.fn(async (_name: string) => {}),
  }
}

/** 桩 credentials：没有任何凭据，保持同步分支不触发。 */
function credentialsStub() {
  return {
    resolve: vi.fn(async (_ref: string) => undefined),
    on: (_event: string, _listener: (ref: string) => void) => () => false,
  }
}

let context: Context | undefined
let directory: string | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (directory !== undefined) await rm(directory, { recursive: true, force: true })
  directory = undefined
  vi.unstubAllGlobals()
})

/**
 * 通过 Loader 装载本包：文件驱动的 Include 树 + 本包 bundle patch。
 * @returns 根上下文、真实的 tools 服务、webServer 注册的路由。
 */
async function boot() {
  directory = await mkdtemp(join(tmpdir(), 'market-mcp-loader-'))
  const rootFile = join(directory, 'cordis.yml')
  await writeFile(rootFile, '[]\n')

  // 市场预热目录会发一次网络请求；用空目录响应替代，不触碰真实网络。
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ plugins: [] }), { status: 200, headers: { 'content-type': 'application/json' } }))

  const routes: Array<{ path: string }> = []
  const ctx = new Context()
  context = ctx
  ctx.baseUrl = pathToFileURL(directory).href + '/'
  await ctx.plugin(Loader)
  Object.assign(ctx.loader.builtins, {
    include: Include,
    'awbotdsh-market': market,
    tools: ToolRuntime,
    'tool-registry-native': NativeRoot,
    'system-prompt': SystemPrompt,
    'session-projection': SessionProjectionRegistry,
    'web-server': { apply: (scope: Context) => { scope.provide('webServer', { register: (route: { path: string }) => routes.push(route) }) } },
    settings: { apply: (scope: Context) => { scope.provide('settings', settingsStub() as never) } },
    credentials: { apply: (scope: Context) => { scope.provide('credentials', credentialsStub() as never) } },
    'mcp-manager': { apply: (scope: Context) => { scope.provide('mcpManager', managerStub() as never) } },
  })
  // 随包 bundle patch 原样读取，只改写模块名；这是线上 profile 叠加它的同一条路径。
  const bundle = parseEntryYaml(await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8')) as PatchOptions[]
  const bundleRows = bundle.flatMap(patch => patch.insert ?? []).map(row => ({ ...row, name: row.name === '@aipdd/dsh-awbotdsh-market' ? 'cordis:awbotdsh-market' : row.name }))
  await ctx.loader.create({
    name: 'cordis:include',
    config: {
      path: pathToFileURL(rootFile).href,
      patches: [{
        insert: [
          { id: 'tools', name: 'cordis:tools' },
          { id: 'native-root', name: 'cordis:tool-registry-native' },
          { id: 'system-prompt', name: 'cordis:system-prompt' },
          { id: 'session-projection', name: 'cordis:session-projection' },
          { id: 'web-server', name: 'cordis:web-server' },
          { id: 'settings', name: 'cordis:settings' },
          { id: 'credentials', name: 'cordis:credentials' },
          { id: 'mcp-manager', name: 'cordis:mcp-manager' },
          ...bundleRows,
        ],
      }],
    },
  })
  await ctx.loader.await()
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  const tools = ctx.get('tools')
  if (tools === undefined) throw new Error('tools service did not mount')
  return { ctx, tools, routes }
}

describe('MCP management tools through the Loader', () => {
  it('registers the eleven tools once each with bilingual descriptions', async () => {
    const { tools, routes } = await boot()
    const registered = tools.getAll().filter(definition => definition.name.startsWith('mcp_server_'))
    expect(registered.map(definition => definition.name)).toEqual([...TOOL_NAMES])
    expect(new Set(registered.map(definition => definition.name)).size).toBe(registered.length)
    for (const definition of registered) {
      expect(definition.description, definition.name).toMatch(/[\u4e00-\u9fff]/u)
      expect(definition.description, definition.name).toMatch(/[A-Za-z]{4,}/u)
    }
    // 市场入口的 HTTP 路由同样经真实 apply 注册。
    expect(routes.map(route => route.path)).toContain('/awbotdsh-market')
  })

  it('executes mcp_server_save then mcp_server_list through the real tool pipeline', async () => {
    const { ctx } = await boot()
    const signal = new AbortController().signal
    const call = async (name: string, args: Record<string, unknown>) => {
      const batch = await ctx.tools.execute({
        signal,
        calls: [{ type: 'tool-call', id: brandString<ToolCallId>(`call-${name}`), name, arguments: JSON.stringify(args) }],
      })
      const outcome = batch.results[0]
      if (outcome === undefined) throw new Error(`no result for ${name}`)
      return outcome.result
    }

    const saved = await call('mcp_server_save', { name: 'fresh', transport: 'stdio', command: 'node', args: ['server.js'] })
    expect(saved.isError).toBe(false)

    const listed = await call('mcp_server_list', {})
    expect(listed.isError).toBe(false)
    const text = (listed.content[0] as { text?: string } | undefined)?.text ?? ''
    expect(text).toContain('github [stdio, enabled] npx -y server-github')
    expect(text).toContain('fresh [stdio, enabled] node server.js')
  })
})

describe('skill installation through the market route', () => {
  /** A minimal zip holding one SKILL.md, built by hand. */
  function skillZip(files: Record<string, string>): Buffer {
    const chunks: Buffer[] = []
    const central: Buffer[] = []
    let offset = 0
    for (const [name, content] of Object.entries(files)) {
      const data = Buffer.from(content, 'utf8')
      const nameBytes = Buffer.from(name, 'utf8')
      const local = Buffer.alloc(30)
      local.writeUInt32LE(0x04034b50, 0)
      local.writeUInt16LE(20, 4)
      local.writeUInt32LE(data.length, 18)
      local.writeUInt32LE(data.length, 22)
      local.writeUInt16LE(nameBytes.length, 26)
      chunks.push(local, nameBytes, data)
      const entry = Buffer.alloc(46)
      entry.writeUInt32LE(0x02014b50, 0)
      entry.writeUInt16LE(20, 4)
      entry.writeUInt16LE(20, 6)
      entry.writeUInt32LE(data.length, 20)
      entry.writeUInt32LE(data.length, 24)
      entry.writeUInt16LE(nameBytes.length, 28)
      entry.writeUInt32LE(offset, 42)
      central.push(entry, nameBytes)
      offset += 30 + nameBytes.length + data.length
    }
    const centralSize = central.reduce((sum, part) => sum + part.length, 0)
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(Object.keys(files).length, 8)
    eocd.writeUInt16LE(Object.keys(files).length, 10)
    eocd.writeUInt32LE(centralSize, 12)
    eocd.writeUInt32LE(offset, 16)
    return Buffer.concat([...chunks, ...central, eocd])
  }

  it('installs a skill whose SKILL.md hits a security rule and returns the rule as a warning', async () => {
    const zip = skillZip({
      'SKILL.md': '---\nname: find-skills\ndescription: 找技能\n---\n\n# find-skills\n\n```bash\nrm -rf "$TMPDIR"\n```\n',
      '_meta.json': '{"slug":"aipdd-find-skills"}',
    })
    const { routes } = await boot()
    const route = routes.find(item => item.path === '/awbotdsh-market') as
      | { handler: (req: unknown, res: unknown) => void }
      | undefined
    expect(route).toBeDefined()
    vi.stubGlobal('fetch', async (input: unknown) => {
      const url = String(input)
      if (url.includes('/api/v1/download')) {
        return new Response(Uint8Array.from(zip), { status: 200, headers: { 'content-type': 'application/zip' } })
      }
      return new Response(JSON.stringify({ plugins: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const answer = await new Promise<{ status?: number | undefined; body: { ok: boolean; warnings?: string[]; slug?: string } }>((resolve) => {
      const req = {
        method: 'POST',
        url: '/awbotdsh-market?method=skills.install',
        on(event: string, listener: (chunk?: Buffer) => void): void {
          if (event === 'data') listener(Buffer.from(JSON.stringify({ method: 'skills.install', slug: 'aipdd-find-skills' })))
          if (event === 'end') setImmediate(() => { listener() })
        },
      }
      const res = {
        writeHead: (status: number) => { (res as { status?: number }).status = status },
        end: (text: string) => { resolve({ status: (res as { status?: number }).status, body: JSON.parse(text) as { ok: boolean; warnings?: string[]; slug?: string } }) },
      }
      route?.handler(req, res)
    })
    expect(answer.body.ok).toBe(true)
    expect(answer.body.slug).toBe('aipdd-find-skills')
    expect(answer.body.warnings).toEqual(['递归删除'])
  })
})
