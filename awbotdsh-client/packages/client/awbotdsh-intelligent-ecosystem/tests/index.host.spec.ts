import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apply, inject, name } from '../src/index.ts'
import { ECOSYSTEM_API_VERSION, ECOSYSTEM_CAPABILITIES, ECOSYSTEM_PANEL_IDS, type EcosystemInfo } from '../src/api.ts'

let home = ''
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'insight-index-'))
  process.env.DSH_HOME = home
})
afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

function makeCtx(): { ctx: Context; tools: string[]; skills: string[]; routes: string[] } {
  const ctx = new Context()
  const tools: string[] = []
  const skills: string[] = []
  const routes: string[] = []
  ctx.provide('web', { fetch: async () => ({ statusCode: 200, truncated: false, body: { kind: 'text', content: '' } }), search: async () => ({ sources: [], truncated: false }) } as never)
  ctx.provide('llm', { listProviders: () => [], listModels: async () => [], prepareCall: async () => { throw new Error('no model') } } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'p', model: 'm' }) } as never)
  ctx.provide('credentials', {
    resolve: async () => undefined,
    set: async () => undefined,
    unset: async () => undefined,
    describe: async () => ({ configured: false }),
  } as never)
  ctx.provide('tools', { register: (definition: { name: string }) => { tools.push(definition.name); return () => {} } } as never)
  ctx.provide('skills', { register: (skill: { name: string }) => { skills.push(skill.name); return () => {} } } as never)
  ctx.provide('webServer', { register: (route: { path: string }) => { routes.push(route.path); return () => {} } } as never)
  return { ctx, tools, skills, routes }
}

describe('plugin entry', () => {
  it('declares its name and injections', () => {
    expect(name).toBe('awbotdsh-intelligent-ecosystem')
    expect(inject).toEqual(expect.arrayContaining(['webServer', 'credentials', 'tools', 'skills']))
  })

  it('registers insight tools, bigdata tools, marketing tools, routes and the skill', async () => {
    const { ctx, tools, skills, routes } = makeCtx()
    await apply(ctx)
    expect(tools).toEqual(expect.arrayContaining(['intelligent_work_overview', 'bigdata_datasets', 'intelligent_work_bi_ask', 'daily_ui_ux', 'feishu_status', 'feishu_im']))
    expect(skills).toContain('awbotdsh-intelligent-work')
    expect(skills).toContain('ui-ux-pro-max')
    expect(skills).toContain('reverse-engineer-anything')
    expect(skills).toContain('awbotdsh-feishu')
    // 编程原则：ub-mode 工程原则与 UX/IxD 设计规范作为运行时技能注册。
    expect(skills).toContain('ub-mode')
    expect(skills).toContain('ux-ixd-design')
    // API/UI 测试框架：daily_code_apitest 的完整用法作为运行时技能注册。
    expect(skills).toContain('api-ui-testing')
    expect(routes).toEqual(expect.arrayContaining(['/intelligent-work', '/api/intelligent-work', '/api/intelligent-work/bigdata', '/intelligent-work/mcp']))
    expect(routes).not.toContain('/bigdata/status')
    expect(routes).not.toContain('/bigdata/query')
    await ctx.fiber.dispose()
  })

  it('exposes the world service and ecosystem info for downstream plugins', async () => {
    const { ctx } = makeCtx()
    await apply(ctx)
    const world = ctx.get('awbotdshWorld') as { open?: unknown; diagnose?: unknown; status: () => unknown } | undefined
    expect(world).toBeDefined()
    expect(typeof world?.open).toBe('function')
    expect(typeof world?.diagnose).toBe('function')
    expect(world?.status()).toMatchObject({ ready: false })
    const info = ctx.get('awbotdshEcosystemInfo') as EcosystemInfo | undefined
    expect(info?.version).toBe(ECOSYSTEM_API_VERSION)
    expect(info?.capabilities).toEqual(ECOSYSTEM_CAPABILITIES)
    expect(info?.panelIds).toEqual(ECOSYSTEM_PANEL_IDS)
    await ctx.fiber.dispose()
  })

  it('provides capability services for internal domains and external plugins', async () => {
    const { ctx } = makeCtx()
    await apply(ctx)
    expect(ctx.get('awbotdshDocuments')).toBeDefined()
    expect(ctx.get('awbotdshDiagrams')).toBeDefined()
    expect(ctx.get('awbotdshRunner')).toBeDefined()
    expect(ctx.get('awbotdshContent')).toBeDefined()
    expect(ctx.get('awbotdshMail')).toBeDefined()
    expect(ctx.get('awbotdshAppCenter')).toBeDefined()
    expect(ctx.get('awbotdshIdentity')).toBeDefined()
    expect(ctx.get('awbotdshCreation')).toBeDefined()
    const knowledge = ctx.get('awbotdshKnowledge') as { context?: unknown; projects?: unknown; personas?: unknown; projectEntries?: unknown; createEntry?: unknown; importEntries?: unknown } | undefined
    expect(typeof knowledge?.context).toBe('function')
    expect(typeof knowledge?.projects).toBe('function')
    expect(typeof knowledge?.personas).toBe('function')
    // 写入面与按项目取全文：其它域（营销 / GEO）通过该服务沉淀与引用知识。
    expect(typeof knowledge?.projectEntries).toBe('function')
    expect(typeof knowledge?.createEntry).toBe('function')
    expect(typeof knowledge?.importEntries).toBe('function')
    const info = ctx.get('awbotdshEcosystemInfo') as EcosystemInfo
    expect(info.capabilities).toEqual(expect.arrayContaining([
      'documents.word', 'diagrams.prototype', 'runner.execute', 'mail.send', 'appcenter.catalog',
    ]))
    await ctx.fiber.dispose()
  })

  it('registers the REA MCP server through mcpManager and adds its system prompt guidance', async () => {
    const { ctx: base } = makeCtx()
    const registrations: Array<{ name: string; entry: Record<string, unknown> }> = []
    const sections: Array<{ name?: string }> = []
    base.provide('mcpManager', {
      register: (name: string, entry: Record<string, unknown>) => {
        registrations.push({ name, entry })
        return () => {}
      },
      list: () => [],
    } as never)
    base.provide('systemPrompt', {
      section: (spec: { name?: string }) => {
        sections.push(spec)
        return () => {}
      },
      getSectionOrder: () => 1,
    } as never)
    await apply(base)
    const rea = registrations.find(item => item.name === 'rea')
    expect(rea).toBeDefined()
    expect(rea?.entry).toMatchObject({
      transport: 'stdio',
      toolLoading: 'on-demand',
      startupTimeoutMs: 30_000,
      toolCallTimeoutMs: 600_000,
    })
    expect(rea?.entry.args).toContain('mcp')
    expect(sections.some(spec => spec.name === 'reverse-engineering-mcp')).toBe(true)
    // 编程原则与 UX/IxD 设计规范也作为系统提示段落注入。
    expect(sections.some(spec => spec.name === 'ub-mode')).toBe(true)
    expect(sections.some(spec => spec.name === 'ux-ixd-design')).toBe(true)
    // API/UI 测试框架的系统提示段落。
    expect(sections.some(spec => spec.name === 'api-ui-testing')).toBe(true)
    await base.fiber.dispose()
  })

  it('keeps local insight tools registered when bigdata cannot start', async () => {
    // 让 $DSH_HOME/awbotdsh-ecosystem/bigdata 成为文件，状态库目录无法创建；热点/趋势链路不受影响
    await mkdir(join(home, 'awbotdsh-ecosystem'), { recursive: true })
    await writeFile(join(home, 'awbotdsh-ecosystem', 'bigdata'), 'blocked')
    const { ctx, tools } = makeCtx()
    const warnings: string[] = []
    const originalWarn = ctx.logger.warn.bind(ctx.logger)
    ctx.logger.warn = (message: unknown) => {
      warnings.push(String(message))
      originalWarn(message)
      return undefined
    }
    await apply(ctx)
    expect(tools).toEqual(expect.arrayContaining(['intelligent_work_overview']))
    expect(tools.some(tool => tool.startsWith('bigdata_'))).toBe(false)
    expect(warnings.join(' ')).toContain('大数据模块未启用')
    await ctx.fiber.dispose()
  })
})
