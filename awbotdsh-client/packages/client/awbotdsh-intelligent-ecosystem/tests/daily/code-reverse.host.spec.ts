import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildReversePrompt,
  findExecutable,
  normalizeReverseMode,
  REVERSE_MCP_SERVER_NAME,
  reverseMcpEntry,
  ReverseMcpService,
  resolveReaLaunch,
  type ReverseMcpEntry,
  type ReverseMcpManagerLike,
  type ReverseMcpManagerView,
} from '../../src/daily/code/reverse.ts'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'code-reverse-'))
  directories.push(dir)
  return dir
}

function managerStub(options: {
  initial?: ReverseMcpManagerView[]
  failRegister?: Error
  status?: unknown
} = {}) {
  let rows: ReverseMcpManagerView[] = [...(options.initial ?? [])]
  const dispose = vi.fn()
  const register = vi.fn((name: string, _entry: ReverseMcpEntry) => {
    if (options.failRegister) throw options.failRegister
    rows = [...rows.filter(row => row.name !== name), {
      name,
      configured: true,
      status: options.status ?? { state: 'connected', toolCount: 7 },
    }]
    return dispose
  })
  const probe = vi.fn(async () => ({ ok: true, toolNames: ['binary_session'] }))
  const restart = vi.fn(async () => undefined)
  const manager: ReverseMcpManagerLike = {
    register,
    list: () => rows,
    probe,
    restart,
  }
  return { manager, register, dispose, probe, restart }
}

describe('REA launch resolution', () => {
  it('finds executables in PATH with Windows suffixes', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'npx.cmd'), '@echo off\n')
    expect(findExecutable('npx', { PATH: dir }, 'win32')).toBe(join(dir, 'npx.cmd'))
    expect(findExecutable('missing', { PATH: dir }, 'win32')).toBeUndefined()
    expect(findExecutable('npx', { PATH: dir }, 'linux')).toBeUndefined()
  })

  it('prefers REA_MCP_COMMAND, then local rea, then pinned npx', async () => {
    const dir = await tempDir()
    const env: NodeJS.ProcessEnv = { PATH: dir }
    expect(resolveReaLaunch({ ...env, REA_MCP_COMMAND: 'C:\\tools\\rea.exe' }, 'win32')).toEqual({
      command: 'C:\\tools\\rea.exe', args: ['mcp'], source: 'env',
    })
    await writeFile(join(dir, 'rea.exe'), '')
    expect(resolveReaLaunch(env, 'win32')).toEqual({
      command: join(dir, 'rea.exe'), args: ['mcp'], source: 'local',
    })
    const npxDir = await tempDir()
    await writeFile(join(npxDir, 'npx.cmd'), '')
    expect(resolveReaLaunch({ PATH: npxDir }, 'win32')).toEqual({
      command: join(npxDir, 'npx.cmd'),
      args: ['-y', 'rea-agents@7.1.0', 'mcp'],
      source: 'npx',
    })
    expect(resolveReaLaunch({ PATH: '' }, 'linux')).toEqual({
      command: 'npx', args: ['-y', 'rea-agents@7.1.0', 'mcp'], source: 'npx',
    })
  })

  it('builds a DSH-compatible on-demand stdio MCP entry', () => {
    const entry = reverseMcpEntry({ command: 'rea', args: ['mcp'], source: 'local' })
    expect(entry).toMatchObject({
      transport: 'stdio',
      command: 'rea',
      args: ['mcp'],
      env: {},
      toolLoading: 'on-demand',
      startupTimeoutMs: 30_000,
      toolCallTimeoutMs: 600_000,
    })
    expect(entry.cwd).toContain('awbotdsh-ecosystem')
  })
})

describe('ReverseMcpService', () => {
  it('registers rea with mcpManager, reports connected state and supports probe/restart', async () => {
    const stub = managerStub({ status: { state: 'connected', toolCount: 5 } })
    const service = new ReverseMcpService(undefined, () => ({ command: '/opt/rea', args: ['mcp'], source: 'local' }))
    service.attach(stub.manager)
    expect(stub.register).toHaveBeenCalledTimes(1)
    expect(stub.register).toHaveBeenCalledWith(REVERSE_MCP_SERVER_NAME, expect.objectContaining({
      transport: 'stdio',
      command: '/opt/rea',
      args: ['mcp'],
      toolLoading: 'on-demand',
    }))
    const state = service.state()
    expect(state).toMatchObject({
      serverName: 'rea',
      managerAvailable: true,
      registered: true,
      external: false,
      configured: true,
      ready: true,
      statusState: 'connected',
      toolCount: 5,
      launchSource: 'local',
    })
    const probed = await service.probe()
    expect(probed.ok).toBe(true)
    expect(stub.probe).toHaveBeenCalledWith('rea', { timeoutMs: 30_000 })
    const restarted = await service.restart()
    expect(restarted.ok).toBe(true)
    expect(stub.restart).toHaveBeenCalledWith('rea')
    service.detach()
    expect(stub.dispose).toHaveBeenCalledTimes(1)
    expect(service.state()).toMatchObject({ managerAvailable: false, registered: false, ready: false })
  })

  it('reuses an existing rea server instead of registering a duplicate', () => {
    const stub = managerStub({
      initial: [{ name: 'rea', configured: true, status: { state: 'connected', toolCount: 3 } }],
    })
    const service = new ReverseMcpService(stub.manager, () => ({ command: 'rea', args: ['mcp'], source: 'local' }))
    expect(stub.register).not.toHaveBeenCalled()
    expect(service.state()).toMatchObject({
      registered: false,
      external: true,
      configured: true,
      ready: true,
      toolCount: 3,
    })
  })

  it('treats duplicate registration errors as external and surfaces other errors', () => {
    const duplicate = managerStub({ failRegister: new Error('mcp-manager: server "rea" is already configured or registered') })
    const first = new ReverseMcpService(duplicate.manager)
    expect(first.state().external).toBe(true)
    expect(first.state().registered).toBe(false)
    const failed = managerStub({ failRegister: new Error('boom') })
    const second = new ReverseMcpService(failed.manager)
    expect(second.state()).toMatchObject({ external: false, registered: false })
    expect(second.state().message).toContain('boom')
  })

  it('reports unavailable without an MCP manager and rejects probe/restart', async () => {
    const service = new ReverseMcpService(undefined, () => ({ command: 'rea', args: ['mcp'], source: 'local' }))
    const state = service.state()
    expect(state).toMatchObject({ managerAvailable: false, ready: false, statusState: 'unavailable' })
    expect(state.message).toContain('MCP 管理器不可用')
    await expect(service.probe()).rejects.toThrow(/MCP 管理器不可用/)
    await expect(service.restart()).rejects.toThrow(/MCP 管理器不可用/)
  })
})

describe('reverse task prompt', () => {
  it('normalizes unknown task modes to auto', () => {
    expect(normalizeReverseMode('android')).toBe('android')
    expect(normalizeReverseMode('bogus')).toBe('auto')
    expect(normalizeReverseMode(undefined)).toBe('auto')
  })

  it('includes target, question, MCP loading instructions, evidence rules and readiness note', () => {
    const prompt = buildReversePrompt({
      targetPath: 'C:/samples/demo.apk',
      question: '登录流程如何实现？',
      mode: 'android',
      projectPath: 'D:/code/shop',
      mcpReady: false,
      mcpDetail: 'connecting',
    })
    expect(prompt).toContain('C:/samples/demo.apk')
    expect(prompt).toContain('登录流程如何实现？')
    expect(prompt).toContain('D:/code/shop')
    expect(prompt).toContain('inspect_android_package')
    expect(prompt).toContain('mcp__rea__load_tools')
    expect(prompt).toContain('不可信数据')
    expect(prompt).toContain('观察到的证据 / 推断 / 未知')
    expect(prompt).toContain('尚未就绪（connecting）')
    expect(prompt).toContain('编程 → 逆向工程')
    const ready = buildReversePrompt({ targetPath: 'C:/app.dll', mode: 'native' })
    expect(ready).not.toContain('尚未就绪')
    expect(ready).toContain('任务类型：auto')
    expect(ready).toContain('open_binary')
  })
})
