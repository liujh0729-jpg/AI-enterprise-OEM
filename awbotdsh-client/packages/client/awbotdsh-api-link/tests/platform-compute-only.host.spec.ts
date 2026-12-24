/**
 * `platformComputeOnly` 与分类默认：
 *
 * ① 平台 model-config 新增 `platformComputeOnly`，缺省 false，并持久化到
 *    model-providers.json 与本插件设置命名空间（仅值变化时写）。
 * ② 为 true 时不再注册/保留 AIPDD 行，但用户已存的 AIPDD 凭据必须保留；
 *    为 false 时恢复原有行为。
 * ③ `awbotdshModelDefaults.get(kind)` 从同一命名空间的 `modelDefaults` 读取。
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { apply, inject, name } from '../src/compose.ts'
import { ModelChannelSync } from '../src/models/channels.ts'
import { MODEL_DEFAULT_KINDS, modelDefaultsOf } from '../src/models/types.ts'

let home = ''
let previousHome: string | undefined

beforeAll(async () => {
  previousHome = process.env.DSH_HOME
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-compute-only-'))
  process.env.DSH_HOME = home
})

afterAll(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(home, { recursive: true, force: true })
})

beforeEach(async () => {
  await rm(join(home, 'awbotdsh-link'), { recursive: true, force: true })
})

interface Harness {
  sync: ModelChannelSync
  settings: { providers: Record<string, Record<string, unknown>>; ns: Record<string, unknown> }
  mutations: Array<{ ns: string; ops: unknown[] }>
  credentials: Map<string, string>
}

/** Minimal host: one llm-pi-ai namespace plus this plugin's own namespace. */
function harness(modelConfig: Record<string, unknown>, options: { aipddKey?: string; aipddRow?: boolean } = {}): Harness {
  const settings: Harness['settings'] = {
    providers: options.aipddRow === false
      ? {}
      : { aipdd: { displayName: 'AIPDD（AIworkin）', apiKeyEnv: 'AIPDD_API_KEY', baseURL: 'https://app.aipdd.work/v1', models: [{ id: 'aipdd-chat' }] } },
    ns: { platformComputeOnly: false, modelDefaults: {} },
  }
  const mutations: Harness['mutations'] = []
  const credentials = new Map<string, string>()
  if (options.aipddKey !== undefined) credentials.set('AIPDD_API_KEY', options.aipddKey)
  const host = {
    settings: {
      describe: () => [
        { ns: 'llm-pi-ai', value: { providers: settings.providers } },
        { ns: 'awbotdsh-api-link', value: settings.ns },
      ],
      mutate: async (ns: string, ops: Array<{ op: 'set' | 'unset'; path: string[]; value?: unknown }>) => {
        mutations.push({ ns, ops })
        if (ns === 'awbotdsh-api-link') {
          for (const op of ops) {
            const key = op.path[0]
            if (op.op === 'set' && key !== undefined) settings.ns[key] = op.value
          }
        }
        if (ns === 'llm-pi-ai') {
          for (const op of ops) {
            const [, id] = op.path
            if (op.path[0] !== 'providers' || id === undefined) continue
            if (op.op === 'set') settings.providers[id] = op.value as Record<string, unknown>
            else delete settings.providers[id]
          }
        }
      },
    },
    credentials: {
      describe: async (ref: string) => ({ configured: credentials.has(ref), writable: true }),
      set: async (ref: string, value: string) => { credentials.set(ref, value) },
      unset: async (ref: string) => { credentials.delete(ref) },
    },
  } as unknown as Context
  const account = {
    session: () => ({ baseUrl: 'https://platform.test', hostToken: 'host-token', siteName: '测试站' }),
    botCall: async () => modelConfig,
  }
  const sync = new ModelChannelSync({
    account: account as never,
    services: () => host,
    logger: { warn: () => undefined },
  })
  return { sync, settings, mutations, credentials }
}

async function writeGrant(grant: Record<string, unknown>): Promise<void> {
  const { mkdir } = await import('node:fs/promises')
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
  await writeFile(join(home, 'awbotdsh-link', 'model.json'), JSON.stringify(grant), 'utf8')
}

describe('platformComputeOnly parsing', () => {
  it('缺省为 false 并持久化到 manifest', async () => {
    const { sync } = harness({ channels: [] })
    const status = await sync.sync(true)
    expect(status.platformComputeOnly).toBe(false)
    const manifest = JSON.parse(await readFile(join(home, 'awbotdsh-link', 'model-providers.json'), 'utf8')) as Record<string, unknown>
    expect(manifest.platformComputeOnly).toBe(false)
  })

  it('平台下发 true 时写入状态、manifest 与设置命名空间', async () => {
    const { sync, settings, mutations } = harness({ channels: [], platformComputeOnly: true })
    const status = await sync.sync(true)
    expect(status.platformComputeOnly).toBe(true)
    expect(settings.ns.platformComputeOnly).toBe(true)
    expect(mutations.some(row => row.ns === 'awbotdsh-api-link')).toBe(true)
    const manifest = JSON.parse(await readFile(join(home, 'awbotdsh-link', 'model-providers.json'), 'utf8')) as Record<string, unknown>
    expect(manifest.platformComputeOnly).toBe(true)
    // 值未变化时不再重复写。
    await sync.sync(true)
    const nsWrites = mutations.filter(row => row.ns === 'awbotdsh-api-link').length
    expect(nsWrites).toBe(1)
  })
})

describe('platformComputeOnly gating', () => {
  it('开启时不注册 AIPDD 行，且保留用户已存的 AIPDD 凭据', async () => {
    await writeGrant({ channelId: 0, baseUrl: 'https://app.aipdd.work/v1', apiKey: 'sk-grant', model: 'aipdd-chat' })
    const { sync, settings, credentials } = harness({
      channels: [{ key: 'aipdd', name: 'AIPDD', baseUrl: 'https://app.aipdd.work/v1', apiKey: 'sk-channel', protocol: 'openai', models: ['aipdd-chat'] }],
      platformComputeOnly: true,
    }, { aipddKey: 'sk-user-kept' })
    const status = await sync.sync(true)
    expect(status.providers.map(row => row.id)).not.toContain('aipdd')
    expect(Object.hasOwn(settings.providers, 'aipdd')).toBe(false)
    expect(credentials.get('AIPDD_API_KEY')).toBe('sk-user-kept')
  })

  it('关闭时恢复原有 AIPDD 行注册', async () => {
    const { sync, settings } = harness({
      channels: [{ key: 'aipdd', name: 'AIPDD', baseUrl: 'https://app.aipdd.work/v1', apiKey: 'sk-channel', protocol: 'openai', models: ['aipdd-chat'] }],
      platformComputeOnly: false,
    })
    const status = await sync.sync(true)
    expect(status.providers.map(row => row.id)).toContain('aipdd')
    expect(settings.providers.aipdd?.apiKeyEnv).toBe('AIPDD_API_KEY')
  })
})

describe('model details', () => {
  it('把平台下发的 modelDetails 合并进提供商模型条目', async () => {
    const { sync, settings } = harness({
      channels: [{
        key: '7', name: '自定义渠道', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-x', protocol: 'openai',
        models: ['gpt-x', 'plain-y'],
        modelDetails: [
          { id: 'gpt-x', displayName: 'GPT X', contextWindow: 128000, maxOutputTokens: 8192, modalities: { input: ['text', 'image'] } },
        ],
      }],
    })
    await sync.sync(true)
    const row = Object.entries(settings.providers).find(([id]) => id !== 'aipdd')?.[1]
    expect(row?.models).toEqual([
      { id: 'gpt-x', name: 'GPT X', contextWindow: 128000, maxTokens: 8192, input: ['text', 'image'] },
      // 没有细节的模型只保留 id / name，不凭空补字段。
      { id: 'plain-y', name: 'plain-y' },
    ])
  })
})

describe('model defaults', () => {
  it('只保留平台分类键中的已设置值（忽略 other / threeD 等非平台键）', () => {
    expect(modelDefaultsOf({ text: 'a', vision: 'b', other: 'x', threeD: 'hy3d-2.1', asr: ' ' })).toEqual({ text: 'a', vision: 'b' })
  })

  it('分类默认键包含 threeD，且排在最末', () => {
    expect(MODEL_DEFAULT_KINDS).toContain('threeD')
    expect(MODEL_DEFAULT_KINDS[MODEL_DEFAULT_KINDS.length - 1]).toBe('threeD')
  })

  it('compose 提供的 awbotdshModelDefaults 能读到设置里的 modelDefaults.threeD，并忽略非法键', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, code: 0, data: {} }), { status: 200 })))
    const ctx = new Context()
    ctx.provide('webServer', { register: () => () => {} } as never)
    // compose 的 readModelDefaults 从 settings.describe() 里按入口 id 读命名空间值。
    ctx.provide('settings', {
      describe: () => [{
        ns: 'awbotdsh-api-link',
        value: {
          modelDefaults: {
            text: { provider: 'doubao', model: 'doubao-pro' },
            threeD: { provider: 'dsh', model: 'hy3d-2.1' },
            other: { provider: 'someone', model: 'something' },
          },
        },
      }],
      mutate: async () => undefined,
    } as never)
    ctx.provide('credentials', {
      resolve: async () => undefined, describe: async () => ({ configured: false, writable: true }), unset: async () => undefined,
    } as never)
    await ctx.plugin({ name, inject, apply }).await()
    try {
      const service = ctx.get('awbotdshModelDefaults') as {
        get(kind: string): { provider: string; model: string } | null
        describe(): Record<string, { provider: string; model: string }>
      } | undefined
      expect(service).toBeDefined()
      expect(service?.get('threeD')).toEqual({ provider: 'dsh', model: 'hy3d-2.1' })
      expect(service?.get('text')).toEqual({ provider: 'doubao', model: 'doubao-pro' })
      expect(service?.get('other')).toBeNull()
      expect(service?.get('bogus')).toBeNull()
      expect(service?.describe()).toEqual({
        text: { provider: 'doubao', model: 'doubao-pro' },
        threeD: { provider: 'dsh', model: 'hy3d-2.1' },
      })
    } finally {
      await ctx.fiber.dispose()
      vi.unstubAllGlobals()
    }
  })
})
