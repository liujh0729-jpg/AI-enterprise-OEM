/**
 * 平台接入工具组（platform-actions）：工具名字唯一、描述双语、必填参数生效、
 * 未知 action 返回可操作错误，Key/绑定码等敏感值永不回显。
 *
 * 用最小上下文与桩 LinkStore / AssetsService / DirectLink，不启动整条平台装配。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { LinkStore } from '../src/account/facade.ts'
import type { AssetsService } from '../src/assets/service.ts'
import type { DirectLink } from '../src/mobile/direct-link.ts'
import { platformActionTools } from '../src/tools/platform-actions.ts'

const KEY = `sk-${'c'.repeat(48)}`
const BIND_CODE = 'ABCD-1234'
const CHANNEL_SECRET = `pc-${'d'.repeat(32)}`

const NAMES = [
  'awbotdsh_account',
  'awbotdsh_message',
  'awbotdsh_feedback',
  'awbotdsh_key',
  'awbotdsh_asset',
  'awbotdsh_phone',
  'awbotdsh_model_channel',
]

type Exec = (args: Record<string, unknown>) => Promise<string>

function executor (definition: ToolDefinition | undefined): Exec {
  if (!definition) throw new Error('工具未定义')
  return (args: Record<string, unknown>) => (definition as unknown as { execute: Exec }).execute(args)
}

function stubContext (keyValue?: string): Context {
  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: async () => keyValue === undefined ? undefined : { value: keyValue, source: 'file' },
    describe: async () => ({ configured: keyValue !== undefined, ...keyValue === undefined ? {} : { source: 'file' }, writable: true }),
    set: async () => undefined,
    unset: async () => undefined,
  } as never)
  return ctx
}

function stubStore (): LinkStore {
  return {
    status: () => ({ paired: false, baseUrl: '' }),
    login: async () => ({ paired: false }),
    claim: async () => ({ paired: false }),
    switchServer: async () => ({ paired: false }),
    unbind: async () => ({ paired: false }),
    logout: async () => ({ paired: false }),
    createQr: async () => ({ ok: true }),
    phones: async () => ({ ok: true, list: [] }),
    sendPhone: async () => ({ ok: true }),
    deletePhone: async () => ({ ok: true }),
    suggest: async () => ({ accepted: true }),
    syncModelChannels: async () => modelStatus(),
    modelSyncStatus: () => modelStatus(),
    clearModelChannels: async () => undefined,
  } as unknown as LinkStore
}

/** 模型同步状态带一个渠道密钥字段：工具结果里不能出现它。 */
function modelStatus () {
  return {
    paired: true,
    syncedAt: '2026-12-01T00:00:00.000Z',
    providers: [{ id: 'platform-1', key: CHANNEL_SECRET, name: '平台 · 一号渠道', models: ['deepseek-chat'] }],
    defaults: { text: { provider: 'platform-1', model: 'deepseek-chat' } },
    platformComputeOnly: false,
    error: '',
  }
}

function stubAssets (): AssetsService {
  return {
    status: async () => ({ localRoot: '/tmp/assets', cloudSource: 'platform', platformReady: true }),
    listLocal: async () => [{ name: 'a.txt', path: '/tmp/assets/a.txt', kind: 'file', size: 3 }],
    listCloud: async () => ({ source: 'platform', items: [{ id: 7, name: 'a.txt', url: 'https://cdn.test/a.txt' }], total: 1 }),
    upload: async () => ({ target: 'platform', id: 8, url: 'https://cdn.test/b.txt' }),
    share: async () => ({ source: 'platform', url: 'https://cdn.test/a.txt' }),
    deleteCloud: async () => ({ deleted: true }),
    readLocal: async () => ({ path: '/tmp/assets/a.txt', text: 'abc' }),
    searchP2P: async (keyword: unknown) => {
      if (typeof keyword !== 'string' || !keyword.trim()) throw new Error('请输入搜索关键词')
      return { items: [{ fileSha256: 'a'.repeat(64), name: 'shared.txt', version: 1 }] }
    },
    downloadP2P: async (input: Record<string, unknown>) => ({ ok: true, path: `/tmp/assets/p2p-downloads/${String(input.fileSha256).slice(0, 8)}`, bytes: 3, name: 'shared.txt' }),
  } as unknown as AssetsService
}

function stubDirect (): DirectLink {
  return {
    code: async () => ({ code: BIND_CODE, expiresAt: '2026-12-01T00:10:00.000Z', payload: { host: { endpoint: ['http://192.168.1.2:47655'] } }, image: 'data:image/png;base64,AA' }),
    list: () => [{ id: 'peer-1', name: '手机', online: true, outbox: 0, inbox: 0 }],
    revoke: async () => true,
    enqueue: (id: string, text: string) => ({ id: 'm1', at: '2026-12-01T00:00:00.000Z', text: `${id}:${text}` }),
    messages: () => [{ id: 'm2', at: '2026-12-01T00:00:00.000Z', text: 'hi' }],
    listClaims: () => [{ id: 'peer-1', site: 'https://platform.test', at: '2026-12-01T00:00:00.000Z' }],
    claimOf: () => undefined,
    dropClaim: () => true,
  } as unknown as DirectLink
}

function tools (ctx: Context = stubContext()): ToolDefinition[] {
  return platformActionTools(ctx, stubStore(), { assets: stubAssets(), directLink: stubDirect() })
}

function byName (name: string, ctx?: Context): ToolDefinition | undefined {
  return tools(ctx).find(definition => definition.name === name)
}

describe('platform action tools', () => {
  let home = ''
  let previousHome: string | undefined

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'awbotdsh-platform-actions-'))
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
  })

  afterAll(async () => {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await rm(home, { recursive: true, force: true })
  })

  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  it('注册七个工具且名字唯一', () => {
    const names = tools().map(definition => definition.name)
    expect(names).toEqual(NAMES)
    expect(new Set(names).size).toBe(names.length)
  })

  it('每个工具的描述同时包含中文段与英文段', () => {
    for (const definition of tools()) {
      expect(definition.description).toContain('中文：')
      // 英文段：中文标记之前必须有拉丁句子。
      const [english] = definition.description.split('中文：')
      expect(english?.trim().length ?? 0).toBeGreaterThan(60)
      expect(english).toMatch(/[A-Za-z]{3,}/)
    }
  })

  it('action 是必填参数，feedback 的 module/content 必填', async () => {
    for (const name of ['awbotdsh_account', 'awbotdsh_message', 'awbotdsh_key', 'awbotdsh_asset', 'awbotdsh_phone', 'awbotdsh_model_channel']) {
      const definition = byName(name)
      const parameters = definition?.parameters as unknown as { properties: Record<string, Record<string, unknown>>; required?: string[] }
      expect(parameters.properties.action).toMatchObject({ enum: expect.any(Array) as unknown })
      expect(parameters.required).toContain('action')
      await expect(executor(definition)({})).rejects.toThrow(/action/)
    }
    const feedback = byName('awbotdsh_feedback')
    const parameters = feedback?.parameters as unknown as { properties: Record<string, unknown>; required?: string[] }
    expect(parameters.required).toEqual(expect.arrayContaining(['module', 'content']))
    await expect(executor(feedback)({ module: 'browser' })).rejects.toThrow(/content/)
  })

  it('未知 action 被参数校验拦下并列出可用值；read 缺 id 给出可操作提示', async () => {
    // action 是枚举参数：未知值在进入 execute 之前就被拒绝，错误里带完整可用列表。
    await expect(executor(byName('awbotdsh_account'))({ action: 'nope' })).rejects.toThrow(/status.*phone_delete/)
    await expect(executor(byName('awbotdsh_message'))({ action: 'nope' })).rejects.toThrow(/list.*read_all/)
    await expect(executor(byName('awbotdsh_key', stubContext()))({ action: 'nope' })).rejects.toThrow(/status.*balance/)
    await expect(executor(byName('awbotdsh_asset'))({ action: 'nope' })).rejects.toThrow(/status.*p2p_download/)
    await expect(executor(byName('awbotdsh_phone'))({ action: 'nope' })).rejects.toThrow(/code.*claim_reject/)
    await expect(executor(byName('awbotdsh_model_channel'))({ action: 'nope' })).rejects.toThrow(/sync.*clear/)

    // 合法 action 缺必填字段：由 execute 里的分发返回错误对象而不是抛出。
    const read = JSON.parse(await executor(byName('awbotdsh_message'))({ action: 'read' })) as Record<string, unknown>
    expect(read).toMatchObject({ ok: false, action: 'read' })
    expect(String(read.error)).toContain('id')
  })

  it('Key 工具只返回掩码，明文既不在成功结果也不在错误里', async () => {
    const ctx = stubContext(KEY)
    const tool = executor(byName('awbotdsh_key', ctx))
    const status = await tool({ action: 'status' })
    expect(status).not.toContain(KEY)
    expect(JSON.parse(status)).toMatchObject({ configured: true, masked: 'sk-****cccc' })

    // 无效格式的 Key：错误信息同样不能回显明文（含掩码值被拒绝的分支）。
    const rejected = await tool({ action: 'save', key: `bad ${KEY}` })
    expect(rejected).not.toContain(KEY)
    expect(JSON.parse(rejected)).toMatchObject({ ok: false })
  })

  it('账号工具不再支持账号密码登录，只保留绑定码', async () => {
    const definition = byName('awbotdsh_account')
    if (!definition) throw new Error('awbotdsh_account 工具未定义')
    const parameters = definition.parameters as { properties?: Record<string, unknown> } | undefined
    expect(JSON.stringify(parameters?.properties?.action)).not.toContain('login')
    expect(parameters?.properties).not.toHaveProperty('username')
    expect(parameters?.properties).not.toHaveProperty('password')
    await expect(executor(definition)({ action: 'login', baseUrl: 'https://platform.test', username: 'u', password: 'super-secret-password' }))
      .rejects.toThrow(/must be one of/)
  })

  it('手机工具不回显绑定码与设备令牌', async () => {
    const code = await executor(byName('awbotdsh_phone'))({ action: 'code' })
    expect(code).not.toContain('tokenHash')
    expect(code).not.toContain('publicKey')
    expect(JSON.parse(code)).toMatchObject({ code: BIND_CODE })

    const claims = await executor(byName('awbotdsh_phone'))({ action: 'claims' })
    expect(claims).not.toContain('bindCode')
    expect(JSON.parse(claims)).toMatchObject({ list: [{ id: 'peer-1', site: 'https://platform.test' }] })

    // 缺 id：accept 走 claim 流程并在票据不存在时给出可操作错误，而不是静默成功。
    const accept = JSON.parse(await executor(byName('awbotdsh_phone'))({ action: 'claim_accept' })) as Record<string, unknown>
    expect(accept).toMatchObject({ ok: false, action: 'claim_accept' })
    expect(String(accept.error)).toContain('重新发起')
  })

  it('模型渠道工具只回传供应商与模型 id，渠道密钥不出现在结果里', async () => {
    const status = await executor(byName('awbotdsh_model_channel'))({ action: 'status' })
    expect(status).not.toContain(CHANNEL_SECRET)
    expect(JSON.parse(status)).toMatchObject({ paired: true, providers: [{ id: 'platform-1', models: ['deepseek-chat'] }] })
    const defaults = JSON.parse(await executor(byName('awbotdsh_model_channel'))({ action: 'defaults' })) as Record<string, unknown>
    expect(defaults).toMatchObject({ defaults: { text: { provider: 'platform-1' } } })
  })

  it('资产工具缺必填字段时返回可操作错误', async () => {
    const search = JSON.parse(await executor(byName('awbotdsh_asset'))({ action: 'p2p_search' })) as Record<string, unknown>
    expect(search).toMatchObject({ ok: false, action: 'p2p_search' })
    expect(String(search.error)).toContain('关键词')
  })
})
