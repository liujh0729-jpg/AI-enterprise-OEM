#!/usr/bin/env node
/**
 * REAL-composition driver：真实装载 api-link 后验证「平台模型设置」同步。
 * 覆盖的回归：冷启动时 settings/credentials 注入晚于首次同步，旧实现会缓存
 * 「本地模型配置服务未就绪」并一直显示在营销设置页；现在按调用惰性解析服务。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

interface ModelService {
  sync(force?: boolean): Promise<{ providers: Array<{ key: string }>; error: string }>
  status(): { providers: Array<{ key: string }>; error: string }
  platformComputeOnly(): boolean
}

interface ModelDefaults {
  get(kind: string): { provider: string; model: string } | null
  describe(): Record<string, { provider: string; model: string }>
}

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('link boot driver requires a config path')

const home = process.env.DSH_HOME
if (!home) throw new Error('link boot driver requires DSH_HOME')
// 预置配对状态：token 非空才会真正走同步分支。
await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
await writeFile(join(home, 'awbotdsh-link', 'link.json'), JSON.stringify({
  baseUrl: 'https://platform.test',
  token: 'host-token',
  active: 'https://platform.test',
  servers: { 'https://platform.test': { baseUrl: 'https://platform.test', token: 'host-token', userToken: '', hostId: 0 } },
  userToken: '',
  hostId: 0,
}, null, 2))

// 平台接口桩：模型设置返回一个可用渠道。
const realFetch = globalThis.fetch
const withAipdd = process.env.LINK_BOOT_AIPDD === '1'
const aipddGrantOnly = process.env.LINK_BOOT_AIPDD === 'grant'
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.includes('/api/public/awbotdsh/heartbeat')) {
    return new Response(JSON.stringify({
      ok: true,
      modelGrant: withAipdd || aipddGrantOnly
        ? { channelId: 0, baseUrl: 'https://api.aipdd.work/v1', protocol: 'openai', apiKey: 'sk-channel-aipdd', model: 'aipdd-chat', source: 'platform' }
        : null,
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (url.includes('/api/public/awbotdsh/model-config')) {
    return new Response(JSON.stringify({
      ok: true,
      channels: [
        ...withAipdd
          ? [{ key: 'aipdd', name: 'AIPDD', baseUrl: 'https://api.aipdd.work/v1', apiKey: 'sk-channel-aipdd', protocol: 'openai', models: ['aipdd-chat'] }]
          : [],
        { key: 'doubao', name: '豆包', baseUrl: 'https://ark.test/v1', apiKey: 'sk-test', protocol: 'openai', models: ['doubao-pro'] },
      ],
      defaults: { text: 'doubao-pro' },
      platformComputeOnly: process.env.LINK_BOOT_COMPUTE_ONLY === '1',
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return realFetch(input)
})

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

const ctx = await bootProductionProfile({
  binName: 'link-boot-e2e',
  profile: 'headless',
  overlayPaths: [resolveConfigPath(configPath, undefined)],
})

try {
  const model = ctx.get('awbotdshPlatformModel') as ModelService | undefined
  if (!model) throw new Error('awbotdshPlatformModel service is missing')
  // 启动后立刻读状态：旧实现会把冷启动时序问题缓存成「本地模型配置服务未就绪」。
  const initialError = model.status().error
  // 首次同步（等价于用户点「同步」）。
  const first = await model.sync(true)
  // 再同步一次走缓存/续同步路径。
  const second = await model.sync(true)
  const report: Record<string, unknown> = {
    initialError,
    firstProviderKeys: first.providers.map(row => row.key),
    firstError: first.error,
    secondProviderKeys: second.providers.map(row => row.key),
    secondError: second.error,
    statusError: model.status().error,
    platformComputeOnly: model.platformComputeOnly(),
  }
  const credentials = ctx.get('credentials') as {
    resolve(ref: string): Promise<{ value?: string } | undefined>
    set(ref: string, value: string): Promise<void>
  }
  const settings = ctx.get('settings') as {
    describe(): Array<{ ns: string; value: unknown }>
  }
  // 分类默认服务：本文件未预置分类默认，读回应为空；有值时由单元测试覆盖解析。
  const modelDefaults = ctx.get('awbotdshModelDefaults') as ModelDefaults | undefined
  report.modelDefaultText = modelDefaults?.get('text') ?? null
  report.modelDefaultUnknown = modelDefaults?.get('other') ?? null
  report.modelDefaultSnapshot = modelDefaults?.describe() ?? {}
  if (aipddGrantOnly) {
    // 心跳的工作台授权先到：没有 AIPDD 渠道时也应该填进内置 AIPDD Key。
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      report.aipddKeyFromGrant = (await credentials.resolve('AIPDD_API_KEY'))?.value ?? ''
      if (report.aipddKeyFromGrant) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  if (withAipdd) {
    report.aipddKeyOnFirstSync = (await credentials.resolve('AIPDD_API_KEY'))?.value ?? ''
    // 用户随后在 AIPDD Key 里改成自己的 Key：后续同步不得覆盖。
    await credentials.set('AIPDD_API_KEY', 'sk-user-kept')
    const third = await model.sync(true)
    report.aipddKeyAfterUserEdit = (await credentials.resolve('AIPDD_API_KEY'))?.value ?? ''
    report.thirdProviderKeys = third.providers.map(row => row.key)
    const descriptor = settings.describe().find(row => row.ns === 'llm-pi-ai')
    const providers = recordOf(recordOf(descriptor?.value).providers)
    const aipdd = recordOf(providers.aipdd)
    report.aipddDisplayName = typeof aipdd.displayName === 'string' ? aipdd.displayName : ''
    report.aipddApiKeyEnv = typeof aipdd.apiKeyEnv === 'string' ? aipdd.apiKeyEnv : ''
    report.aipddModels = Array.isArray(aipdd.models)
      ? aipdd.models.map(model => String(recordOf(model).id))
      : []
    report.hasWorkbenchRow = Object.hasOwn(providers, 'awbotdsh-platform')
    report.hasPlatformAipddRow = Object.hasOwn(providers, 'awbotdsh-platform-aipdd')
  }
  await writeFile('link-boot.json', `${JSON.stringify(report, null, 2)}\n`, 'utf8')
} finally {
  globalThis.fetch = realFetch
  await ctx.fiber.dispose()
}
