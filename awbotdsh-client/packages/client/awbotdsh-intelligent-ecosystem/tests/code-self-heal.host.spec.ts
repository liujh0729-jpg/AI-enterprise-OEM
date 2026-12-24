import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildRepairPrompt, CodeSelfHealService, repairablePluginPackages, type SelfHealCode, type SelfHealDeps } from '../src/daily/code/self-heal.ts'
import { codeTools } from '../src/daily/code/tools.ts'
import { CodeService } from '../src/daily/code/service.ts'
import { CodeStore } from '../src/daily/code/store.ts'
import { removeTree } from './helpers/cleanup.host.ts'
import type { DeviceBinding } from '../src/shared/device-binding.ts'
import type { CodeState } from '../src/daily/code/types.ts'

const UNBOUND: DeviceBinding = { baseUrl: '', userToken: '', username: '', siteName: '', hostToken: '' }
const BOUND: DeviceBinding = { baseUrl: 'https://example.com', userToken: 'token-1', username: 'u', siteName: 's', hostToken: 'h' }

const codeState: CodeState = {
  projects: [],
  runs: [
    { id: 1, projectId: 1, kind: 'build', command: 'npm run build', cwd: '/tmp/a', status: 'failed', exitCode: 1, startedAt: '2026-01-01T00:00:00.000Z', logPath: '/tmp/a.log' },
    { id: 2, projectId: 1, kind: 'dev', command: 'npm run dev', cwd: '/tmp/a', status: 'completed', exitCode: 0, startedAt: '2026-01-01T00:00:00.000Z', logPath: '/tmp/b.log' },
  ],
  env: [
    { id: 'code-git', status: 'missing', required: true, detail: { zh: 'Git', en: 'Git' } },
    { id: 'code-node', status: 'ok', required: true, version: '24.0.0', detail: { zh: 'Node', en: 'Node' } },
  ],
  capabilities: { shell: true, env: true },
}

const fakeCode: SelfHealCode = {
  capabilities: () => ({ shell: true, env: true }),
  state: async () => codeState,
}

let dir = ''

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'awbotdsh-self-heal-'))
})

afterEach(async () => {
  await removeTree(dir)
})

function createService (binding: DeviceBinding, platformCall?: SelfHealDeps['platformCall']): CodeSelfHealService {
  return new CodeSelfHealService({
    code: fakeCode,
    dataDir: dir,
    binding: async () => binding,
    ...(platformCall ? { platformCall } : {}),
  })
}

describe('code self-heal', () => {
  it('未绑定时暂存本机并累计待上报数量', async () => {
    const service = createService(UNBOUND)
    const first = await service.report({ module: '模型设置', error: '失败' })
    expect(first).toEqual({ reported: false, queued: true, message: '设备未绑定，错误已暂存在本机，绑定后再上报', endpoint: '/api/backend/enterprise/client-errors' })
    expect(await service.pendingCount()).toBe(1)
    await service.report({ module: '模型设置', error: '失败2' })
    expect(await service.pendingCount()).toBe(2)
  })

  it('已绑定时 POST 到平台接口，成功后清空待上报', async () => {
    const calls: Array<{ pathname: string; method?: string | undefined; body: string }> = []
    const platformCall = vi.fn(async (pathname: string, init?: RequestInit) => {
      calls.push({ pathname, method: init?.method, body: typeof init?.body === 'string' ? init.body : '' })
      return { ok: true }
    })
    const service = createService(BOUND, platformCall)
    const result = await service.report({ module: '模型设置', error: '保存失败', detail: 'stack' })
    expect(result).toEqual({ reported: true, queued: false, message: '错误已上报到平台管理员', endpoint: '/api/backend/enterprise/client-errors' })
    expect(platformCall).toHaveBeenCalledTimes(1)
    expect(calls[0]?.pathname).toContain('/enterprise/client-errors')
    expect(calls[0]?.method).toBe('POST')
    const body = JSON.parse(calls[0]?.body ?? '{}') as Record<string, unknown>
    expect(body.module).toBe('模型设置')
    expect(body.content).toBe('保存失败')
    expect(typeof body.clientRequestId).toBe('string')
    expect(String(body.clientRequestId).length).toBeGreaterThan(0)
    expect(typeof body.clientVersion).toBe('string')
    expect(body.platform).toBe(process.platform)
    expect(body.detail).toBe('stack')
    expect(await service.pendingCount()).toBe(0)
  })

  it('先未绑定暂存，绑定后上报时补发队列里的条目', async () => {
    let binding: DeviceBinding = UNBOUND
    const platformCall = vi.fn(async (_pathname: string, _init?: RequestInit) => ({ ok: true }))
    const service = new CodeSelfHealService({
      code: fakeCode,
      dataDir: dir,
      binding: async () => binding,
      platformCall,
    })
    await service.report({ module: '模型设置', error: '第一条' })
    expect(await service.pendingCount()).toBe(1)
    binding = BOUND
    const result = await service.report({ module: '模型设置', error: '第二条' })
    expect(result.reported).toBe(true)
    expect(platformCall).toHaveBeenCalledTimes(2)
    const firstBody = JSON.parse(String(platformCall.mock.calls[0]?.[1]?.body)) as Record<string, unknown>
    const secondBody = JSON.parse(String(platformCall.mock.calls[1]?.[1]?.body)) as Record<string, unknown>
    expect(firstBody.content).toBe('第一条')
    expect(secondBody.content).toBe('第二条')
    expect(await service.pendingCount()).toBe(0)
  })

  it('平台上报失败时不抛错，暂存并提示原因', async () => {
    const platformCall = vi.fn(async () => {
      throw new Error('平台不可达')
    })
    const service = createService(BOUND, platformCall)
    const result = await service.report({ module: '模型设置', error: '保存失败' })
    expect(result.reported).toBe(false)
    expect(result.queued).toBe(true)
    expect(result.message).toContain('上报失败')
    expect(result.message).toContain('平台不可达')
    expect(await service.pendingCount()).toBe(1)
  })

  it('diagnose 汇总模块、错误、失败运行与环境缺失', async () => {
    const service = createService(UNBOUND)
    const result = await service.diagnose({ module: '模型设置', error: '保存失败' })
    expect(result.summary).toContain('模型设置')
    expect(result.summary).toContain('保存失败')
    expect(result.summary).toContain('诊断：')
    expect(result.summary).toContain('建议：')
    expect(result.module).toBe('模型设置')
    expect(result.error).toBe('保存失败')
    expect(result.diagnostics.envProblems).toContainEqual({ id: 'code-git', status: 'missing', version: '' })
    expect(result.diagnostics.failedRuns.map(run => run.id)).toEqual([1])
    expect(result.diagnostics.pendingReports).toBe(0)
  })

  it('repairablePluginPackages 返回同目录下的 awbotdsh 插件包', async () => {
    const packages = await repairablePluginPackages()
    expect(Array.isArray(packages)).toBe(true)
    if (packages.length > 0) {
      expect(packages.some(path => path.endsWith('awbotdsh-intelligent-ecosystem'))).toBe(true)
      expect(packages.every(path => path.includes('awbotdsh-'))).toBe(true)
    }
  })

  it('buildRepairPrompt 包含模块、错误、修复范围与每个插件包路径', () => {
    const packages = ['/avatar/packages/client/awbotdsh-api-link', '/avatar/packages/client/awbotdsh-intelligent-ecosystem']
    const prompt = buildRepairPrompt({ module: '模型设置', content: '连接失败', detail: 'stack' }, '诊断：最近失败运行 1 次', packages)
    expect(prompt).toContain('模型设置')
    expect(prompt).toContain('连接失败')
    expect(prompt).toContain('详情：stack')
    expect(prompt).toContain('诊断：最近失败运行 1 次')
    expect(prompt).toContain('只允许修改')
    for (const pkg of packages) expect(prompt).toContain(pkg)
  })

  it('buildRepairPrompt 没有可用插件包时给出说明', () => {
    const prompt = buildRepairPrompt({ module: '模型设置', content: '连接失败' }, '诊断摘要', [])
    expect(prompt).toContain('未找到可修复的插件包')
    expect(prompt).toContain('详情：无')
    expect(prompt).toContain('只允许修改')
  })
})

describe('daily_code_self_heal tool', () => {
  const exec = { signal: new AbortController().signal } as never

  async function createRealService (): Promise<CodeService> {
    const service = new CodeService({ store: new CodeStore(join(dir, 'code.json'), join(dir, 'code-logs')) })
    await service.init()
    return service
  }

  it('工具面包含 daily_code_self_heal 且参数齐全、延迟加载', () => {
    const tools = codeTools({} as never)
    const tool = tools.find(item => item.name === 'daily_code_self_heal')
    expect(tool).toBeDefined()
    expect(tool?.deferLoading).toBe(true)
    const properties = (tool?.parameters as { properties?: Record<string, unknown> }).properties ?? {}
    expect(Object.keys(properties).sort()).toEqual(['action', 'detail', 'error', 'module', 'projectId'])
    const required = (tool?.parameters as { required?: string[] }).required ?? []
    expect(required.sort()).toEqual(['action', 'error'])
    const moduleSchema = properties.module as { type?: string; required?: boolean } | undefined
    expect(moduleSchema?.type).toBe('string')
    expect(moduleSchema?.required).not.toBe(true)
    const actionSchema = properties.action as { enum?: string[] } | undefined
    expect(actionSchema?.enum).toEqual(['report', 'diagnose', 'fix'])
  })

  it('action=diagnose 返回包含模块与错误的中文摘要', async () => {
    const service = await createRealService()
    try {
      const tool = codeTools(service).find(item => item.name === 'daily_code_self_heal')
      const result = await tool?.execute({ action: 'diagnose', module: '模型设置', error: '连接失败' }, exec) as { summary: string; module: string; error: string }
      expect(result.summary).toContain('模型设置')
      expect(result.summary).toContain('连接失败')
      expect(result.summary).toContain('诊断：')
      expect(result.summary).toContain('建议：')
      expect(result.module).toBe('模型设置')
      expect(result.error).toBe('连接失败')
    } finally {
      service.dispose()
    }
  })

  it('action=report 在未绑定时暂存本机并返回提示', async () => {
    const service = await createRealService()
    const report = vi.fn(async () => ({ reported: false, queued: true, message: '设备未绑定，错误已暂存在本机，绑定后再上报', endpoint: '/api/backend/enterprise/client-errors' }))
    service.selfHeal.report = report
    try {
      const tool = codeTools(service).find(item => item.name === 'daily_code_self_heal')
      const result = await tool?.execute({ action: 'report', module: '模型设置', error: '连接失败' }, exec) as { reported: boolean; queued: boolean }
      expect(result).toMatchObject({ reported: false, queued: true })
      expect(report).toHaveBeenCalledWith({ module: '模型设置', error: '连接失败' })
    } finally {
      service.dispose()
    }
  })

  it('action=fix 在无活动 Agent 时返回失败与修复提示词', async () => {
    const service = await createRealService()
    try {
      const tool = codeTools(service).find(item => item.name === 'daily_code_self_heal')
      const result = await tool?.execute({ action: 'fix', module: '模型设置', error: '连接失败' }, exec) as { ok: boolean; message: string; prompt: string; pluginPackages: string[] }
      expect(result.ok).toBe(false)
      expect(result.message).toContain('没有活动的 Agent 会话')
      expect(result.prompt).toContain('模型设置')
      expect(result.prompt).toContain('连接失败')
      expect(Array.isArray(result.pluginPackages)).toBe(true)
    } finally {
      service.dispose()
    }
  })

  it('action=fix 把修复提示词作为用户消息追加给当前 Agent', async () => {
    const service = await createRealService()
    try {
      const messages: unknown[] = []
      const agentExec = { signal: new AbortController().signal, agent: { followup: (message: unknown) => { messages.push(message) } } }
      const tool = codeTools(service).find(item => item.name === 'daily_code_self_heal')
      const result = await tool?.execute({ action: 'fix', module: '模型设置', error: '连接失败', detail: 'stack' }, agentExec as never) as { ok: boolean; message: string; prompt: string }
      expect(result.ok).toBe(true)
      expect(result.message).toContain('已把修复任务发送给当前 Agent')
      expect(messages).toHaveLength(1)
      const message = messages[0] as { role?: string; content?: Array<{ type?: string; text?: string }> }
      expect(message.role).toBe('user')
      expect(message.content?.[0]?.type).toBe('text')
      expect(message.content?.[0]?.text).toBe(result.prompt)
    } finally {
      service.dispose()
    }
  })
})
