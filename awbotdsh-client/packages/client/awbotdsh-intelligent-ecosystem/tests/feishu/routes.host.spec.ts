import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { feishuAction, feishuErrorBody } from '../../src/feishu/routes.ts'
import { FEISHU_APP_SECRET_CREDENTIAL, FeishuError, FeishuService, defaultFeishuSettings } from '../../src/feishu/service.ts'
import {
  MemoryCredentialStore,
  cleanupTempDirs,
  fakeFetch,
  fakeSpawn,
  tempRoot,
  touchBinary,
  versionFromPath,
  versionText,
  type SpawnCall,
  type SpawnPlan,
} from './fake.ts'

afterEach(() => {
  cleanupTempDirs()
})

interface RouteFixture {  root: string
  binary: string
  credentials: MemoryCredentialStore
  spawn: ReturnType<typeof fakeSpawn>
  service: FeishuService
}

const authStatusPayload = {
  appId: 'cli_routeapp',
  brand: 'feishu',
  identity: 'user',
  identities: {
    user: { available: true, status: 'ready', userName: '路由用户', openId: 'ou_route1', scope: 'im:message:send' },
    bot: { available: true, status: 'ready' },
  },
}

function okEnvelope(data: unknown): SpawnPlan {
  return { code: 0, stdout: JSON.stringify({ ok: true, identity: 'user', data }) }
}

function makeFixture(handler?: (call: SpawnCall) => SpawnPlan): RouteFixture {
  const root = tempRoot()
  const binary = join(root, 'bin', 'lark-cli.exe')
  touchBinary(binary)
  const credentials = new MemoryCredentialStore()
  credentials.set(FEISHU_APP_SECRET_CREDENTIAL, 'route-secret-value')
  const dataDir = join(root, 'data')
  mkdirSync(join(dataDir, 'feishu'), { recursive: true })
  writeFileSync(join(dataDir, 'feishu', 'settings.json'), JSON.stringify({ version: 1, appId: 'cli_routeapp', brand: 'feishu', settings: defaultFeishuSettings() }))
  const spawn = fakeSpawn((call) => {
    if (call.args.includes('--version')) return { code: 0, stdout: versionText(versionFromPath(call.binary)) }
    const joined = call.args.join(' ')
    if (joined.includes('auth status')) return { code: 0, stdout: JSON.stringify(authStatusPayload) }
    if (joined.includes('auth login --no-wait')) {
      return { code: 0, stdout: JSON.stringify({ verification_url: 'https://example.com/verify?code=2', device_code: 'route-device-1', expires_in: 240 }) }
    }
    if (joined.includes('auth qrcode')) {
      const index = call.args.indexOf('--output')
      const fileName = call.args[index + 1] ?? 'qr.png'
      writeFileSync(join(call.options.cwd ?? process.cwd(), fileName), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      return { code: 0, stdout: JSON.stringify({ ok: true, file_path: fileName }) }
    }
    if (joined.includes('auth login --device-code')) {
      return { code: 0, stdout: JSON.stringify({ event: 'authorization_complete', user_open_id: 'ou_route1', user_name: '路由用户', scope: 'im:message:send', missing: [] }) }
    }
    if (joined.includes('auth logout')) return okEnvelope({ loggedOut: true })
    if (handler) return handler(call)
    if (joined.includes('+messages-send')) return okEnvelope({ message_id: 'om_route1' })
    if (joined.includes('+create')) return okEnvelope({ document_id: 'doxcn_route1' })
    return okEnvelope({})
  })
  const service = new FeishuService({
    credentials,
    dataDir,
    packageRoot: join(root, 'pkg'),
    explicitCliPath: binary,
    platform: 'win32',
    env: { PATH: '' },
    spawn: spawn.spawn,
    now: () => 1_700_000_000_000,
  })
  return { root, binary, credentials, spawn, service }
}

describe('feishuAction 路由分发', () => {
  it('GET status / audit 返回可序列化结果', async () => {
    const fixture = makeFixture()
    const status = await feishuAction(fixture.service, 'GET', 'status') as Record<string, unknown>
    expect(status.configured).toBe(true)
    expect((status.cli as { available: boolean }).available).toBe(true)
    expect((status.auth as { loggedIn: boolean }).loggedIn).toBe(true)
    expect(JSON.stringify(status)).not.toContain('route-secret-value')

    const audit = await feishuAction(fixture.service, 'GET', 'audit', {}, new URLSearchParams({ limit: '1' })) as { entries: unknown[] }
    expect(Array.isArray(audit.entries)).toBe(true)
    expect(audit.entries.length).toBeLessThanOrEqual(1)
  })

  it('POST config 不回显密钥且密钥不落盘；settings 与 audit/clear 生效', async () => {
    const fixture = makeFixture()
    const configured = await feishuAction(fixture.service, 'POST', 'config', { appId: 'cli_routeapp', appSecret: 'new-route-secret', brand: 'lark' }) as Record<string, unknown>
    expect(configured.ok).toBe(true)
    expect(configured.brand).toBe('lark')
    expect(configured.appSecretSaved).toBe(true)
    expect(JSON.stringify(configured)).not.toContain('new-route-secret')
    const settingsText = readFileSync(join(fixture.root, 'data', 'feishu', 'settings.json'), 'utf8')
    expect(settingsText).not.toContain('new-route-secret')

    const settings = await feishuAction(fixture.service, 'POST', 'settings', { defaultIdentity: 'bot', auditRetentionDays: 10 }) as Record<string, unknown>
    expect(settings.defaultIdentity).toBe('bot')
    expect(settings.auditRetentionDays).toBe(10)

    const cleared = await feishuAction(fixture.service, 'POST', 'audit/clear', {}) as Record<string, unknown>
    expect(cleared).toEqual({ ok: true })
    const audit = await feishuAction(fixture.service, 'GET', 'audit') as { entries: unknown[] }
    expect(audit.entries).toEqual([])

    const clearedConfig = await feishuAction(fixture.service, 'POST', 'config/clear', { logout: false }) as Record<string, unknown>
    expect(clearedConfig.ok).toBe(true)
    expect(fixture.credentials.values.has(FEISHU_APP_SECRET_CREDENTIAL)).toBe(false)
  })

  it('POST auth/start → GET auth/poll(deviceCode) → POST auth/logout；POST auth/poll 同样可用', async () => {
    const fixture = makeFixture()
    const pending = await feishuAction(fixture.service, 'POST', 'auth/start', { scope: 'im:message:send', domains: ['im'] }) as Record<string, unknown>
    expect(pending.deviceCode).toBe('route-device-1')
    expect(pending.verificationUrl).toBe('https://example.com/verify?code=2')
    expect(String(pending.qrDataUrl)).toMatch(/^data:image\/png;base64,/)

    const polled = await feishuAction(fixture.service, 'GET', 'auth/poll', {}, new URLSearchParams({ deviceCode: 'route-device-1' })) as Record<string, unknown>
    expect(polled.ok).toBe(true)
    expect(polled.status).toBe('authorized')
    expect((polled.auth as { loggedIn: boolean }).loggedIn).toBe(true)

    await feishuAction(fixture.service, 'POST', 'auth/start', { recommend: true })
    const polledBody = await feishuAction(fixture.service, 'POST', 'auth/poll', { deviceCode: 'route-device-1' }) as Record<string, unknown>
    expect(polledBody.status).toBe('authorized')

    const logout = await feishuAction(fixture.service, 'POST', 'auth/logout', {}) as Record<string, unknown>
    expect(logout).toEqual({ ok: true, loggedOut: true })
  })

  it('POST publish/message 与 publish/doc 受确认闸门约束，确认后执行且不泄露密钥', async () => {
    const fixture = makeFixture()
    const gatedMessage = await feishuAction(fixture.service, 'POST', 'publish/message', { chatId: 'oc_route1', text: '通知' }) as Record<string, unknown>
    expect(gatedMessage.ok).toBe(false)
    expect(gatedMessage.confirmationRequired).toBe(true)
    const sent = await feishuAction(fixture.service, 'POST', 'publish/message', { chatId: 'oc_route1', text: '通知', confirm: true }) as Record<string, unknown>
    expect(sent.ok).toBe(true)
    expect(sent.data).toEqual({ message_id: 'om_route1' })
    expect(JSON.stringify(sent)).not.toContain('route-secret-value')

    const gatedDoc = await feishuAction(fixture.service, 'POST', 'publish/doc', { title: '路由文档', markdown: '# 正文' }) as Record<string, unknown>
    expect(gatedDoc.confirmationRequired).toBe(true)
    const doc = await feishuAction(fixture.service, 'POST', 'publish/doc', { title: '路由文档', markdown: '# 正文', folderToken: 'fld_route', confirm: true }) as Record<string, unknown>
    expect(doc.ok).toBe(true)
    expect(doc.data).toEqual({ document_id: 'doxcn_route1' })
    const createCall = fixture.spawn.find(call => call.args.includes('+create'))
    expect(createCall?.args).toEqual(expect.arrayContaining(['docs', '+create', '--doc-format', 'markdown', '--title', '路由文档', '--content', '-', '--parent-token', 'fld_route']))
  })

  it('POST cli/install 与 cli/upgrade(checkOnly) 走 mock fetch；未知动作抛 404 FeishuError', async () => {
    const root = tempRoot()
    const binary = join(root, 'bin', 'lark-cli.exe')
    touchBinary(binary)
    const credentials = new MemoryCredentialStore()
    credentials.set(FEISHU_APP_SECRET_CREDENTIAL, 'x-secret')
    const fetch = fakeFetch(() => ({ json: { version: '1.0.101' } }))
    const spawn = fakeSpawn((call) => {
      if (call.args.includes('--version')) return { code: 0, stdout: versionText('1.0.101') }
      return okEnvelope({})
    })
    const service = new FeishuService({
      credentials,
      dataDir: join(root, 'data'),
      packageRoot: join(root, 'pkg'),
      explicitCliPath: binary,
      platform: 'win32',
      env: { PATH: '' },
      spawn: spawn.spawn,
      fetch: fetch.fetch,
      now: () => 1_700_000_000_000,
    })
    await service.saveConfig({ appId: 'cli_routeapp', appSecret: 'x-secret' })
    const upgrade = await feishuAction(service, 'POST', 'cli/upgrade', { checkOnly: true }) as Record<string, unknown>
    expect(upgrade.ok).toBe(true)
    expect(upgrade.available).toBe(false)
    const install = await feishuAction(service, 'POST', 'cli/install', {}) as Record<string, unknown>
    expect(install.ok).toBe(true)
    expect(install.available).toBe(true)

    await expect(feishuAction(service, 'GET', 'does-not-exist')).rejects.toMatchObject({ code: 'FEISHU_NOT_FOUND', status: 404 })
    await expect(feishuAction(service, 'POST', 'does-not-exist', {})).rejects.toMatchObject({ code: 'FEISHU_NOT_FOUND', status: 404 })
    await expect(feishuAction(service, 'POST', 'settings', { defaultIdentity: 'auto' })).rejects.toBeInstanceOf(FeishuError)
  })

  it('feishuErrorBody 映射 FeishuError 的 status/code/hint/missingScopes，未知错误兜底 500', () => {
    const shaped = feishuErrorBody(new FeishuError('missing_scope', '缺少权限', { hint: '重新授权', missingScopes: ['im:message'], status: 403 }))
    expect(shaped).toEqual({ status: 403, body: { ok: false, code: 'missing_scope', error: '缺少权限', hint: '重新授权', missingScopes: ['im:message'] } })
    const fallback = feishuErrorBody(new Error('boom'))
    expect(fallback.status).toBe(500)
    expect(fallback.body.code).toBe('FEISHU_FAILED')
    expect(fallback.body.error).toBe('boom')
  })
})
