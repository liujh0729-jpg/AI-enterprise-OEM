/**
 * 通道判定断言：默认值、本次覆盖、缺凭据时的拒绝与「绝不静默换通道」。
 */
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { channelReadiness, pickAutoChannel, resolveChannel } from '../src/media-api/billing.ts'
import { API_PLAZA_KEY_REF, awcoinMediaBase, PlazaProbe, readLinkProfile } from '../src/media-api/plaza.ts'

const EK = `ek_${'a'.repeat(40)}`
const SK = `sk-${'b'.repeat(48)}`
let home = ''
let previousHome: string | undefined

function contextWith(values: Record<string, string>): Context {
  const ctx = new Context()
  ctx.provide('credentials', {
    resolve: async (ref: string) => (values[ref] === undefined ? undefined : { value: values[ref], source: 'file' }),
    describe: async (ref: string) => ({ configured: values[ref] !== undefined, writable: true }),
    set: async () => undefined,
    unset: async () => undefined,
  } as never)
  return ctx
}

/** 把 awbotdsh-link 的配对档案与广场缓存写到临时 DSH_HOME，模拟不同平台状态。 */
async function seed(input: { paired: boolean; plaza?: Record<string, unknown> }): Promise<void> {
  await mkdir(join(home, 'awbotdsh-link'), { recursive: true })
  await writeFile(join(home, 'awbotdsh-link', 'link.json'), JSON.stringify(input.paired
    ? { baseUrl: 'https://platform.test', userToken: 'user-token', token: 'bot-token', siteName: '测试站' }
    : { baseUrl: '', userToken: '', token: '' }), 'utf8')
  const directory = join(home, 'awbotdsh-media-api')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'plaza.json'), JSON.stringify(input.plaza ?? {}), 'utf8')
}

const ENABLED_PLAZA = {
  paired: true,
  enabled: true,
  baseUrl: 'https://platform.test/v1',
  reason: '',
  keyConfigured: true,
  masked: 'ek_****aaaa',
  syncedAt: new Date().toISOString(),
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'awbotdsh-media-api-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
})

afterEach(async () => {
  delete process.env.AWBOTDSH_MEDIA_AWCOIN_BASE_URL
  await rm(join(home, 'awbotdsh-media-api'), { recursive: true, force: true })
})

afterAll(() => {
  // 还原而非删除：同一进程里后续 spec 仍需要测试专用目录，绝不能退回真实用户目录。
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
})

beforeEach(() => {
  delete process.env.AWBOTDSH_MEDIA_AWCOIN_BASE_URL
})

describe('channel resolution', () => {
  it('refuses everything while the master switch is off', async () => {
    await seed({ paired: true, plaza: ENABLED_PLAZA })
    const ctx = contextWith({ [API_PLAZA_KEY_REF]: EK, AIPDD_API_KEY: SK })
    const plaza = new PlazaProbe(ctx)
    await expect(resolveChannel(ctx, { enabled: false, preference: 'points', plaza }, undefined))
      .rejects.toThrow('接口能力已关闭')
    await expect(resolveChannel(ctx, { enabled: false, preference: 'awcoin', plaza }, undefined))
      .rejects.toThrow('接口能力已关闭')
  })

  it('takes the platform points channel when the default setting says points', async () => {
    await seed({ paired: true, plaza: ENABLED_PLAZA })
    const ctx = contextWith({ [API_PLAZA_KEY_REF]: EK })
    const source = await resolveChannel(ctx, { enabled: true, preference: 'points', plaza: new PlazaProbe(ctx) })
    expect(source).toMatchObject({ channel: 'points', baseUrl: 'https://platform.test/v1', keyRef: API_PLAZA_KEY_REF })
    expect(source.key).toBe(EK)
  })

  it('lets a per-call billing argument override the default without changing it', async () => {
    await seed({ paired: true, plaza: ENABLED_PLAZA })
    const ctx = contextWith({ [API_PLAZA_KEY_REF]: EK, AIPDD_API_KEY: SK })
    const plaza = new PlazaProbe(ctx)
    const source = await resolveChannel(ctx, { enabled: true, preference: 'points', plaza }, 'awcoin')
    expect(source).toMatchObject({ channel: 'awcoin', key: SK, keyRef: 'AIPDD_API_KEY' })
    expect(await resolveChannel(ctx, { enabled: true, preference: 'points', plaza }, undefined)).toMatchObject({ channel: 'points' })
  })

  it('rejects an unknown billing value instead of silently picking a channel', async () => {
    await seed({ paired: true, plaza: ENABLED_PLAZA })
    const ctx = contextWith({ [API_PLAZA_KEY_REF]: EK, AIPDD_API_KEY: SK })
    await expect(resolveChannel(ctx, { enabled: true, preference: 'points', plaza: new PlazaProbe(ctx) }, 'free'))
      .rejects.toThrow('billing 只接受 points')
  })

  it('refuses the points channel when unpaired and never falls back to awcoin', async () => {
    await seed({ paired: false })
    const ctx = contextWith({ AIPDD_API_KEY: SK })
    const plaza = new PlazaProbe(ctx)
    await expect(resolveChannel(ctx, { enabled: true, preference: 'points', plaza }, undefined))
      .rejects.toThrow(/积分通道不可用[\s\S]*配对/)
  })

  it('refuses the points channel when the platform omits the apiPlaza section', async () => {
    await seed({ paired: true, plaza: { paired: true, enabled: false, baseUrl: '', keyConfigured: true, masked: 'ek_****aaaa', reason: '' } })
    const ctx = contextWith({ [API_PLAZA_KEY_REF]: EK, AIPDD_API_KEY: SK })
    const error = await resolveChannel(ctx, { enabled: true, preference: 'points', plaza: new PlazaProbe(ctx) }, undefined)
      .then(() => null, (reason: unknown) => reason as Error)
    expect(error?.message).toMatch(/积分通道不可用/)
    expect(error?.message).toMatch(/不会擅自改用 AIPDD 直连/)
    expect(error?.message).not.toContain(EK)
  })

  it('refuses the points channel when no ek_ credential exists even though the plaza is enabled', async () => {
    await seed({ paired: true, plaza: { ...ENABLED_PLAZA, keyConfigured: false, masked: '' } })
    const ctx = contextWith({})
    await expect(resolveChannel(ctx, { enabled: true, preference: 'points', plaza: new PlazaProbe(ctx) }, 'points'))
      .rejects.toThrow(/缺少平台签发的 ek_ Key[\s\S]*API Key 管理/)
  })

  it('accepts the in-site lk_ grant the pairing flow already stores as the points credential', async () => {
    await seed({ paired: true, plaza: ENABLED_PLAZA })
    const ctx = contextWith({ AWBOTDSH_PLATFORM_KEY: `lk_${'c'.repeat(40)}` })
    const source = await resolveChannel(ctx, { enabled: true, preference: 'points', plaza: new PlazaProbe(ctx) }, 'points')
    expect(source.key).toMatch(/^lk_/)
  })

  it('refuses awcoin without a bound sk- key and does not fall back to points', async () => {
    await seed({ paired: true, plaza: ENABLED_PLAZA })
    const ctx = contextWith({ [API_PLAZA_KEY_REF]: EK })
    const error = await resolveChannel(ctx, { enabled: true, preference: 'awcoin', plaza: new PlazaProbe(ctx) }, undefined)
      .then(() => null, (reason: unknown) => reason as Error)
    expect(error?.message).toMatch(/AIPDD 直连不可用[\s\S]*sk- AIPDD Key[\s\S]*API 聚合设置/)
    expect(error?.message).not.toContain(EK)
  })

  it('keeps outbound awcoin traffic on the upstream gateway, overridable only by configuration', async () => {
    await seed({ paired: true, plaza: ENABLED_PLAZA })
    const ctx = contextWith({ AIPDD_API_KEY: SK })
    const plaza = new PlazaProbe(ctx)
    expect(awcoinMediaBase()).toBe('https://app.aipdd.work/v1')
    expect((await resolveChannel(ctx, { enabled: true, preference: 'awcoin', plaza })).baseUrl).toBe('https://app.aipdd.work/v1')
    process.env.AWBOTDSH_MEDIA_AWCOIN_BASE_URL = 'https://gateway.internal.test/base/v1'
    expect((await resolveChannel(ctx, { enabled: true, preference: 'awcoin', plaza })).baseUrl).toBe('https://gateway.internal.test/base/v1')
    process.env.AWBOTDSH_MEDIA_AWCOIN_BASE_URL = 'ftp://nope.test'
    await expect(resolveChannel(ctx, { enabled: true, preference: 'awcoin', plaza })).rejects.toThrow('不是合法的 http(s) 地址')
  })

  it('auto prefers the platform when paired and both channels are configured', async () => {
    await seed({ paired: true, plaza: ENABLED_PLAZA })
    const ctx = contextWith({ [API_PLAZA_KEY_REF]: EK, AIPDD_API_KEY: SK })
    const source = await resolveChannel(ctx, { enabled: true, preference: 'auto', plaza: new PlazaProbe(ctx) })
    expect(source.channel).toBe('points')
  })

  it('auto prefers AIPDD when the account is not paired', async () => {
    await seed({ paired: false })
    const ctx = contextWith({ AIPDD_API_KEY: SK })
    const source = await resolveChannel(ctx, { enabled: true, preference: 'auto', plaza: new PlazaProbe(ctx) })
    expect(source.channel).toBe('awcoin')
  })

  it('auto uses the only configured channel when the other is missing', async () => {
    await seed({ paired: true, plaza: ENABLED_PLAZA })
    const ctx = contextWith({ [API_PLAZA_KEY_REF]: EK })
    // 已配对、只配了平台凭据：AIPDD 灰显，auto 选平台。
    const readiness = await channelReadiness(ctx, new PlazaProbe(ctx))
    expect(readiness.awcoin.ready).toBe(false)
    expect(pickAutoChannel(readiness)).toBe('points')
  })

  it('reports both channels unavailable when nothing is configured', async () => {
    await seed({ paired: false })
    const ctx = contextWith({})
    const readiness = await channelReadiness(ctx, new PlazaProbe(ctx))
    expect(readiness.points.ready).toBe(false)
    expect(readiness.awcoin.ready).toBe(false)
    expect(pickAutoChannel(readiness)).toBeNull()
  })

  it('an explicit preference outranks auto even when the other channel is ready', async () => {
    await seed({ paired: true, plaza: ENABLED_PLAZA })
    const ctx = contextWith({ [API_PLAZA_KEY_REF]: EK, AIPDD_API_KEY: SK })
    const source = await resolveChannel(ctx, { enabled: true, preference: 'awcoin', plaza: new PlazaProbe(ctx) })
    expect(source.channel).toBe('awcoin')
  })

  it('reads pairing state from the awbotdsh-link profile without rewriting it', async () => {
    await seed({ paired: true, plaza: ENABLED_PLAZA })
    const link = await readLinkProfile()
    expect(link).toMatchObject({ baseUrl: 'https://platform.test', paired: true, loggedIn: true, siteName: '测试站' })
  })
})
