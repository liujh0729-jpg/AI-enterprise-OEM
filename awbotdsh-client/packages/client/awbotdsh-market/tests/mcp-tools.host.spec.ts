import { Context } from '@deepseek-ai/cordis'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerMcpTools } from '../src/mcp-tools.ts'

/** 一次 mutate 调用。 */
interface MutateCall {
  ns: string
  ops: readonly unknown[]
  revision: number | undefined
}

const definitions: ToolDefinition[] = []
const mutations: MutateCall[] = []
/** 下一次 mutate 抛出的错误；消费一次后清空。 */
let mutateFailure: Error | undefined

/** 桩 settings：一个 mcp 命名空间 + 可失败的 mutate。 */
function settingsStub() {
  return {
    describe: () => [{
      ns: 'mcp',
      revision: 7,
      value: {
        servers: {
          github: {
            transport: 'stdio',
            command: 'npx',
            args: ['-y', 'server-github'],
            env: { GITHUB_TOKEN: '${credential:github}', DEBUG: '1' },
            enabled: true,
            startupTimeoutMs: 30_000,
            toolLoading: 'eager',
          },
          remote: { transport: 'streamable-http', url: 'https://mcp.example/mcp', headers: { authorization: 'Bearer secret' }, enabled: false },
        },
      },
    }],
    mutate: async (ns: string, ops: readonly unknown[], revision: number | undefined) => {
      if (mutateFailure !== undefined) {
        const failure = mutateFailure
        mutateFailure = undefined
        throw failure
      }
      mutations.push({ ns, ops, revision })
    },
  }
}

/** 桩 mcpManager：固定运行状态，probe / restart / 授权可断言。 */
function managerStub() {
  return {
    list: () => [
      { name: 'github', configured: true, status: { state: 'connected', toolCount: 3 } },
      { name: 'remote', configured: true, status: { state: 'disabled' } },
    ],
    probe: vi.fn(async (name: string) => ({ ok: true, serverName: name, toolNames: ['a'], truncated: false, durationMs: 5, closeConfirmed: true })),
    restart: vi.fn(async (_name: string) => {}),
    startAuthorization: vi.fn(async (_name: string) => ({ id: 'attempt-1', phase: 'waiting-browser', authorizationUrl: 'https://auth.example/authorize?x=1' })),
    signOut: vi.fn(async (_name: string) => {}),
  }
}

/** 构造带桩服务的上下文。 */
function context(options: { settings?: boolean; manager?: boolean } = {}): Context {
  const ctx = new Context()
  ctx.provide('tools', {
    register: (definition: ToolDefinition) => { definitions.push(definition); return () => {} },
  } as never)
  if (options.settings !== false) ctx.provide('settings', settingsStub() as never)
  if (options.manager !== false) ctx.provide('mcpManager', managerStub() as never)
  return ctx
}

/** 取一个已注册工具。 */
function tool(name: string): ToolDefinition {
  const found = definitions.find(item => item.name === name)
  if (found === undefined) throw new Error(`missing tool ${name}`)
  return found
}

/** 执行一个工具并取回文本结果。 */
async function run(name: string, args: Record<string, unknown>): Promise<string> {
  const exec = { signal: new AbortController().signal } as ToolRunContext
  return await tool(name).execute(args, exec) as string
}

beforeEach(() => {
  definitions.length = 0
  mutations.length = 0
  mutateFailure = undefined
})

describe('MCP management tools', () => {
  it('registers each action once with a bilingual description', () => {
    registerMcpTools(context())
    const names = definitions.map(item => item.name)
    expect(names).toEqual([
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
    ])
    expect(new Set(names).size).toBe(names.length)
    for (const definition of definitions) {
      expect(definition.description).toMatch(/[\u4e00-\u9fff]/u)
      expect(definition.description).toMatch(/[A-Za-z]{4,}/u)
    }
  })

  it('declares name as required on every tool and confirmed on remove', () => {
    registerMcpTools(context())
    // mcp_server_list takes no arguments; import's name only names a URL or bare command.
    for (const definition of definitions.filter(item => item.name !== 'mcp_server_list' && item.name !== 'mcp_server_import')) {
      expect((definition.parameters as { required?: string[] }).required).toContain('name')
    }
    expect((tool('mcp_server_import').parameters as { required?: string[] }).required).toEqual(['text'])
    expect((tool('mcp_server_remove').parameters as { required?: string[] }).required).toContain('confirmed')
  })

  it('lists configured servers with transport, target, enabled flag, and status', async () => {
    registerMcpTools(context())
    const text = await run('mcp_server_list', {})
    expect(text).toContain('github [stdio, enabled] npx -y server-github')
    expect(text).toContain('remote [streamable-http, disabled] https://mcp.example/mcp')
    expect(text).toContain('connected tools=3')
  })

  it('returns one server detail while masking non-template secrets', async () => {
    registerMcpTools(context())
    const stdio = await run('mcp_server_get', { name: 'github' })
    expect(stdio).toContain('command: npx')
    expect(stdio).toContain('args: -y server-github')
    expect(stdio).toContain('GITHUB_TOKEN = ${credential:github}')
    expect(stdio).toContain('DEBUG = ***')
    const http = await run('mcp_server_get', { name: 'remote' })
    expect(http).toContain('url: https://mcp.example/mcp')
    expect(http).toContain('authorization = ***')
    expect(http).not.toContain('Bearer secret')
  })

  it('rejects unknown servers and invalid names readably', async () => {
    registerMcpTools(context())
    await expect(run('mcp_server_get', { name: 'absent' })).rejects.toThrow(/未找到 MCP 服务器/)
    await expect(run('mcp_server_get', { name: 'bad name' })).rejects.toThrow(/无效的 MCP 服务器名/)
    await expect(run('mcp_server_get', {})).rejects.toThrow()
  })

  it('saves a new server through mutate with the revision it just read', async () => {
    registerMcpTools(context())
    const text = await run('mcp_server_save', {
      name: 'fresh',
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { TOKEN: '${credential:fresh}' },
    })
    expect(text).toContain('已新增')
    expect(mutations).toHaveLength(1)
    expect(mutations[0]?.ns).toBe('mcp')
    expect(mutations[0]?.revision).toBe(7)
    const op = mutations[0]?.ops[0] as { op: string; path: string[]; value: Record<string, unknown> }
    expect(op.op).toBe('set')
    expect(op.path).toEqual(['servers', 'fresh'])
    expect(op.value).toMatchObject({ transport: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: '${credential:fresh}' }, enabled: true })
  })

  it('refuses a stdio save without command and keeps existing fields on update', async () => {
    registerMcpTools(context())
    await expect(run('mcp_server_save', { name: 'nocommand', transport: 'stdio' })).rejects.toThrow(/必须提供 command/)
    await run('mcp_server_save', { name: 'github', enabled: false })
    const op = mutations[0]?.ops[0] as { value: Record<string, unknown> }
    expect(op.value).toMatchObject({ command: 'npx', args: ['-y', 'server-github'], enabled: false })
  })

  it('requires confirmed=true before removing a server', async () => {
    registerMcpTools(context())
    await expect(run('mcp_server_remove', { name: 'github', confirmed: false })).rejects.toThrow(/confirmed=true/)
    expect(mutations).toHaveLength(0)
    const text = await run('mcp_server_remove', { name: 'github', confirmed: true })
    expect(text).toContain('已删除')
    expect(mutations[0]?.ops[0]).toEqual({ op: 'unset', path: ['servers', 'github'] })
  })

  it('enables and disables by writing only the enabled field', async () => {
    registerMcpTools(context())
    await run('mcp_server_disable', { name: 'github' })
    await run('mcp_server_enable', { name: 'remote' })
    expect(mutations[0]?.ops[0]).toEqual({ op: 'set', path: ['servers', 'github', 'enabled'], value: false })
    expect(mutations[1]?.ops[0]).toEqual({ op: 'set', path: ['servers', 'remote', 'enabled'], value: true })
  })

  it('reports a settings conflict as a readable retry error', async () => {
    registerMcpTools(context())
    mutateFailure = new Error('settings namespace "mcp" changed since it was read (expected revision 7, now 8)')
    await expect(run('mcp_server_enable', { name: 'github' })).rejects.toThrow(/并发修改.*重试/su)
  })

  it('probes and restarts through the MCP manager', async () => {
    const ctx = context()
    registerMcpTools(ctx)
    const text = await run('mcp_server_probe', { name: 'github', timeoutMs: 2_000 })
    expect(text).toContain('"serverName": "github"')
    const manager = ctx.get('mcpManager') as unknown as ReturnType<typeof managerStub>
    expect(manager.probe).toHaveBeenCalledWith('github', expect.objectContaining({ timeoutMs: 2_000 }))
    await run('mcp_server_restart', { name: 'github' })
    expect(manager.restart).toHaveBeenCalledWith('github')
  })

  it('imports an mcpServers JSON block and skips existing names unless overwrite', async () => {
    registerMcpTools(context())
    const text = await run('mcp_server_import', {
      text: JSON.stringify({ mcpServers: {
        github: { command: 'npx', args: ['-y', 'server-github'] },
        fresh: { command: 'node server.js', env: { TOKEN: '${credential:fresh}' } },
        web: { url: 'https://mcp.example/mcp', headers: { authorization: 'Bearer t' } },
      } }),
    })
    expect(text).toContain('github：已存在，跳过')
    expect(text).toContain('fresh：已新增')
    expect(text).toContain('web：已新增（streamable-http，enabled）')
    const ops = mutations[0]?.ops as Array<{ path: string[]; value: Record<string, unknown> }>
    expect(ops.map(op => op.path)).toEqual([['servers', 'fresh'], ['servers', 'web']])
    expect(ops[0]?.value).toMatchObject({ transport: 'stdio', command: 'node', args: ['server.js'], env: { TOKEN: '${credential:fresh}' } })
    expect(ops[1]?.value).toMatchObject({ transport: 'streamable-http', url: 'https://mcp.example/mcp', headers: { authorization: 'Bearer t' } })
  })

  it('imports an mcp add command line and honors overwrite', async () => {
    registerMcpTools(context())
    const text = await run('mcp_server_import', { text: 'claude mcp add github -e GITHUB_TOKEN=abc -- npx -y server-github', overwrite: true })
    expect(text).toContain('github：已覆盖')
    const op = mutations[0]?.ops[0] as { value: Record<string, unknown> }
    expect(op.value).toMatchObject({ command: 'npx', args: ['-y', 'server-github'], env: { GITHUB_TOKEN: 'abc' } })
  })

  it('rejects unrecognized import text readably', async () => {
    registerMcpTools(context())
    await expect(run('mcp_server_import', { text: '{"broken": ' })).rejects.toThrow(/JSON/)
    // 有名称时裸词按启动命令处理；无名称时要求先填名称。
    await expect(run('mcp_server_import', { text: 'just some words' })).rejects.toThrow(/名称/)
    expect(mutations).toHaveLength(0)
  })

  it('starts authorization and reports the authorization URL', async () => {
    const ctx = context()
    registerMcpTools(ctx)
    const text = await run('mcp_server_authorize', { name: 'remote' })
    expect(text).toContain('waiting-browser')
    expect(text).toContain('https://auth.example/authorize?x=1')
    expect((ctx.get('mcpManager') as unknown as ReturnType<typeof managerStub>).startAuthorization).toHaveBeenCalledWith('remote')
  })

  it('requires confirmed=true before signing out', async () => {
    const ctx = context()
    registerMcpTools(ctx)
    await expect(run('mcp_server_sign_out', { name: 'remote', confirmed: false })).rejects.toThrow(/confirmed=true/)
    await run('mcp_server_sign_out', { name: 'remote', confirmed: true })
    expect((ctx.get('mcpManager') as unknown as ReturnType<typeof managerStub>).signOut).toHaveBeenCalledWith('remote')
  })

  it('names the missing host service instead of failing silently', async () => {
    registerMcpTools(context({ settings: false, manager: false }))
    await expect(run('mcp_server_list', {})).rejects.toThrow(/settings/)
    await expect(run('mcp_server_probe', { name: 'github' })).rejects.toThrow(/mcpManager/)
  })
})
