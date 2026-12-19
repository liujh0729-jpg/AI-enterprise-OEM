import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import {
  FEISHU_APP_SECRET_CREDENTIAL,
  FeishuError,
  FeishuService,
  defaultFeishuSettings,
  type FeishuCredentialStore,
  type FeishuServiceOptions,
} from '../../src/feishu/service.ts'
import {
  MemoryCredentialStore,
  cleanupTempDirs,
  fakeFetch,
  fakeSpawn,
  tempRoot,
  touchBinary,
  versionFromPath,
  versionText,
  type FakeSpawn,
  type SpawnCall,
  type SpawnPlan,
} from './fake.ts'

afterEach(() => {
  cleanupTempDirs()
})

const NOW = 1_700_000_000_000

interface ServiceFixture {
  root: string
  binary: string
  credentials: MemoryCredentialStore
  spawn: FakeSpawn
  service: FeishuService
  dataDir: string
}

function makeService(
  handler: (call: SpawnCall) => SpawnPlan | Promise<SpawnPlan>,
  options: {
    root?: string
    withCli?: boolean
    configure?: boolean
    credentials?: FeishuCredentialStore
    fetch?: FeishuServiceOptions['fetch']
    checksumProvider?: FeishuServiceOptions['checksumProvider']
    withBundled?: boolean
    now?: () => number
  } = {},
): ServiceFixture {
  const root = options.root ?? tempRoot()
  const binary = join(root, 'bin', 'lark-cli.exe')
  if (options.withCli !== false) touchBinary(binary)
  if (options.withBundled) touchBinary(join(root, 'pkg', 'runtime', 'vendor', 'lark-cli', 'lark-cli.exe'), 'bundled-binary')
  const credentials = options.credentials instanceof MemoryCredentialStore ? options.credentials : new MemoryCredentialStore()
  const baseHandler = (call: SpawnCall): SpawnPlan | Promise<SpawnPlan> => {
    if (call.args.includes('--version')) return { code: 0, stdout: versionText(versionFromPath(call.binary)) }
    return handler(call)
  }
  const spawn = fakeSpawn(baseHandler)
  const dataDir = join(root, 'data')
  const service = new FeishuService({
    credentials,
    dataDir,
    packageRoot: join(root, 'pkg'),
    explicitCliPath: binary,
    platform: 'win32',
    arch: 'x64',
    env: { PATH: '' },
    spawn: spawn.spawn,
    now: options.now ?? (() => NOW),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.checksumProvider ? { checksumProvider: options.checksumProvider } : {}),
  })
  if (options.configure !== false) {
    credentials.set(FEISHU_APP_SECRET_CREDENTIAL, 's3cr3t-app-secret-value')
    mkdirSync(join(dataDir, 'feishu'), { recursive: true })
    writeFileSync(join(dataDir, 'feishu', 'settings.json'), JSON.stringify({ version: 1, appId: 'cli_testapp', brand: 'feishu', settings: defaultFeishuSettings() }))
  }
  return { root, binary, credentials, spawn, service, dataDir }
}

const okEnvelope = (data: unknown): SpawnPlan => ({ code: 0, stdout: JSON.stringify({ ok: true, identity: 'user', data }) })

const authStatusPayload = {
  appId: 'cli_testapp',
  brand: 'feishu',
  identity: 'user',
  identities: {
    user: { available: true, status: 'ready', userName: '测试用户', openId: 'ou_user1', scope: 'im:message:send im:message' },
    bot: { available: true, status: 'ready' },
  },
}

describe('FeishuService 配置与凭据', () => {
  it('saveConfig 校验 AppID/brand，AppSecret 只写宿主凭据服务且不落 settings.json', async () => {
    const fixture = makeService((call) => {
      if (call.args.includes('auth') && call.args.includes('status')) return { code: 0, stdout: JSON.stringify(authStatusPayload) }
      return okEnvelope({})
    }, { configure: false })
    const saved = await fixture.service.saveConfig({ appId: 'cli_newapp', appSecret: 'super-secret-value', brand: 'lark' })
    expect(saved).toEqual({ ok: true, configured: true, appId: 'cli_newapp', brand: 'lark', appSecretSaved: true })
    expect(JSON.stringify(saved)).not.toContain('super-secret-value')
    expect(fixture.credentials.values.get(FEISHU_APP_SECRET_CREDENTIAL)).toBe('super-secret-value')
    const settingsText = readFileSync(join(fixture.dataDir, 'feishu', 'settings.json'), 'utf8')
    expect(settingsText).toContain('cli_newapp')
    expect(settingsText).toContain('lark')
    expect(settingsText).not.toContain('super-secret-value')
    expect(settingsText).not.toContain('appSecret')

    // 不带 appSecret 的二次保存不会清空已有密钥，也不会回显。
    const updated = await fixture.service.saveConfig({ brand: 'feishu' })
    expect(updated.configured).toBe(true)
    expect(updated.appId).toBe('cli_newapp')
    expect(fixture.credentials.values.get(FEISHU_APP_SECRET_CREDENTIAL)).toBe('super-secret-value')

    await expect(fixture.service.saveConfig({ appId: 'not-a-cli-id' })).rejects.toMatchObject({ code: 'FEISHU_INVALID_APP_ID' })
    await expect(fixture.service.saveConfig({ appId: 'cli_okapp', brand: 'wechat' })).rejects.toMatchObject({ code: 'FEISHU_INVALID_BRAND' })
  })

  it('clearConfig 清凭据与配置并可同时 logout', async () => {
    const fixture = makeService((call) => {
      if (call.args.includes('logout')) return okEnvelope({ loggedOut: true })
      return okEnvelope({})
    })
    const cleared = await fixture.service.clearConfig()
    expect(cleared.ok).toBe(true)
    expect(cleared.logout?.ok).toBe(true)
    expect(fixture.credentials.values.has(FEISHU_APP_SECRET_CREDENTIAL)).toBe(false)
    const settingsText = readFileSync(join(fixture.dataDir, 'feishu', 'settings.json'), 'utf8')
    expect(settingsText).toContain('"appId": ""')
    expect(fixture.spawn.find(call => call.args.includes('logout'))?.args).toContain('--json')
    const status = await fixture.service.status()
    expect(status.configured).toBe(false)
    expect(status.appId).toBe('')
  })
})

describe('FeishuService 状态', () => {
  it('无 CLI 时 status 不抛错，给出 available=false 与可行动错误', async () => {
    const fixture = makeService(() => okEnvelope({}), { withCli: false })
    // 把显式路径指向不存在的文件，且 PATH 为空、无内置/自管。
    const service = new FeishuService({
      credentials: fixture.credentials,
      dataDir: fixture.dataDir,
      packageRoot: join(fixture.root, 'empty-pkg'),
      explicitCliPath: join(fixture.root, 'missing', 'lark-cli.exe'),
      platform: 'win32',
      env: { PATH: '' },
      spawn: fixture.spawn.spawn,
      now: () => NOW,
    })
    const status = await service.status()
    expect(status.cli.available).toBe(false)
    expect(status.cli.expectedVersion).toBe('1.0.101')
    expect(status.cli.lastError).toContain('1.0.101')
    expect(status.auth).toEqual({ loggedIn: false, identity: 'none' })
    expect(status.configured).toBe(true)
    expect(status.pendingAuth).toBeNull()
    expect(status.auditCount).toBe(0)
    expect(status.settings).toEqual(defaultFeishuSettings())
  })

  it('有 CLI 时解析 auth status 并记录审计；缓存更新信息反映到 updateAvailable', async () => {
    const fetch = fakeFetch(() => ({ json: { version: '1.0.102' } }))
    const fixture = makeService((call) => {
      if (call.args.includes('auth') && call.args.includes('status')) return { code: 0, stdout: JSON.stringify(authStatusPayload) }
      return okEnvelope({})
    }, { fetch: fetch.fetch })
    const status = await fixture.service.status()
    expect(status.cli.available).toBe(true)
    expect(status.cli.version).toBe('1.0.101')
    expect(status.cli.bundled).toBe(false)
    expect(status.cli.source).toBe('explicit')
    expect(status.auth.loggedIn).toBe(true)
    expect(status.auth.identity).toBe('user')
    expect(status.auth.userName).toBe('测试用户')
    expect(status.auth.openId).toBe('ou_user1')
    expect(status.auth.scopes).toEqual(['im:message:send', 'im:message'])
    expect(status.appSecretSaved).toBe(true)
    expect(status.configured).toBe(true)
    expect(status.auditCount).toBe(1)
    expect(status.cli.updateAvailable).toBeUndefined()

    const update = await fixture.service.upgradeCli({ checkOnly: true })
    expect(update.ok).toBe(true)
    expect(update.available).toBe(true)
    expect(update.updated).toBe(false)
    const after = await fixture.service.status()
    expect(after.cli.updateAvailable).toBe(true)
  })

  it('auth status 失败时 status 仍返回结构化授权状态', async () => {
    const fixture = makeService((call) => {
      if (call.args.includes('auth') && call.args.includes('status')) {
        return { code: 3, stderr: JSON.stringify({ ok: false, error: { type: 'authentication', subtype: 'token_missing', message: 'not logged in', hint: 'run auth login' } }) }
      }
      return okEnvelope({})
    })
    const status = await fixture.service.status()
    expect(status.auth.loggedIn).toBe(false)
    expect(status.auth.identity).toBe('none')
    expect(status.auth.error).toContain('not logged in')
  })
})

describe('FeishuService 授权流程', () => {
  function authFixture(override?: (call: SpawnCall) => SpawnPlan | Promise<SpawnPlan>): ServiceFixture {
    return makeService((call) => {
      const joined = call.args.join(' ')
      if (joined.includes('auth login --no-wait')) {
        return {
          code: 0,
          stdout: JSON.stringify({ verification_url: 'https://example.com/verify?code=1', device_code: 'dev-code-1', expires_in: 240, hint: 'open url' }),
        }
      }
      if (joined.includes('auth qrcode')) {
        const outputIndex = call.args.indexOf('--output')
        const fileName = call.args[outputIndex + 1] ?? 'qr.png'
        writeFileSync(join(call.options.cwd ?? process.cwd(), fileName), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
        return { code: 0, stdout: JSON.stringify({ ok: true, file_path: fileName }) }
      }
      if (joined.includes('auth login --device-code')) {
        if (override) return override(call)
        return {
          code: 0,
          stdout: JSON.stringify({ event: 'authorization_complete', user_open_id: 'ou_user1', user_name: '测试用户', scope: 'im:message:send', granted: ['im:message:send'], missing: [] }),
        }
      }
      if (joined.includes('auth status')) return { code: 0, stdout: JSON.stringify(authStatusPayload) }
      if (joined.includes('auth logout')) return okEnvelope({ loggedOut: true })
      return okEnvelope({})
    })
  }

  it('startLogin 发起 no-wait 授权并生成 PNG 二维码；pollLogin 成功后清 pending 并刷新授权', async () => {
    const fixture = authFixture()
    const pending = await fixture.service.startLogin({ scope: 'im:message:send' })
    expect(pending.deviceCode).toBe('dev-code-1')
    expect(pending.verificationUrl).toBe('https://example.com/verify?code=1')
    expect(pending.qrDataUrl?.startsWith('data:image/png;base64,')).toBe(true)
    expect(pending.expiresAt).toBe(NOW + 240_000)
    const loginCall = fixture.spawn.find(call => call.args.includes('--no-wait'))
    expect(loginCall?.args).toEqual(['auth', 'login', '--no-wait', '--json', '--scope', 'im:message:send'])
    expect(loginCall?.options.env.LARKSUITE_CLI_APP_ID).toBe('cli_testapp')
    expect(loginCall?.options.env.LARKSUITE_CLI_APP_SECRET).toBe('s3cr3t-app-secret-value')
    // QR 临时文件已清理。
    const qrDir = join(fixture.dataDir, 'feishu', 'qrcode')
    expect(existsSync(qrDir) ? readdirSync(qrDir) : []).toEqual([])

    const statusPending = await fixture.service.status()
    expect(statusPending.pendingAuth?.deviceCode).toBe('dev-code-1')

    const polled = await fixture.service.pollLogin()
    expect(polled.ok).toBe(true)
    expect(polled.status).toBe('authorized')
    expect(polled.pendingAuth).toBeNull()
    expect(polled.missingScopes).toEqual([])
    expect(polled.auth?.loggedIn).toBe(true)
    expect(polled.auth?.userName).toBe('测试用户')
    const pollCall = fixture.spawn.find(call => call.args.includes('--device-code'))
    expect(pollCall?.args).toContain('dev-code-1')
    expect(pollCall?.args).toContain('--json')
    const statusAfter = await fixture.service.status()
    expect(statusAfter.pendingAuth).toBeNull()
  })

  it('pollLogin 超时视为仍在等待并保留 pending；授权失败清 pending', async () => {
    const timeoutFixture = authFixture(() => ({ keepOpen: true }))
    await timeoutFixture.service.startLogin({ recommend: true })
    const pendingResult = await timeoutFixture.service.pollLogin(undefined, { timeoutMs: 25 })
    expect(pendingResult.ok).toBe(true)
    expect(pendingResult.status).toBe('pending')
    expect(pendingResult.code).toBe('CLI_TIMEOUT')
    expect(pendingResult.pendingAuth?.deviceCode).toBe('dev-code-1')

    const failedFixture = authFixture(() => ({
      code: 3,
      stderr: JSON.stringify({ ok: false, error: { type: 'authentication', subtype: 'access_denied', message: '用户拒绝授权', hint: '请重新发起授权' } }),
    }))
    await failedFixture.service.startLogin()
    const failed = await failedFixture.service.pollLogin()
    expect(failed.ok).toBe(false)
    expect(failed.status).toBe('failed')
    expect(failed.pendingAuth).toBeNull()
    expect(failed.code).toBe('access_denied')
    expect((await failedFixture.service.status()).pendingAuth).toBeNull()
  })

  it('logout 调用 auth logout 并清 pending；startLogin 未配置时给出可行动错误', async () => {
    const fixture = authFixture()
    await fixture.service.startLogin()
    const loggedOut = await fixture.service.logout()
    expect(loggedOut).toEqual({ ok: true, loggedOut: true })
    expect((await fixture.service.status()).pendingAuth).toBeNull()
    expect(fixture.spawn.find(call => call.args.includes('logout'))?.args).toEqual(['auth', 'logout', '--json'])

    const unconfigured = makeService(() => okEnvelope({}), { configure: false })
    await expect(unconfigured.service.startLogin()).rejects.toMatchObject({ code: 'FEISHU_NOT_CONFIGURED' })
    const unauthorized = await unconfigured.service.logout()
    expect(unauthorized.ok).toBe(true)
    expect(unauthorized.loggedOut).toBe(false)
  })
})

describe('FeishuService 设置与审计', () => {
  it('saveSettings 严格校验并持久化；新实例能读回', async () => {
    const fixture = makeService(() => okEnvelope({}))
    const saved = await fixture.service.saveSettings({
      defaultIdentity: 'bot',
      enabledDomains: ['im', 'docs', 'im'],
      writeConfirm: false,
      auditRetentionDays: 7,
      autoUpgrade: true,
    })
    expect(saved).toEqual({
      defaultIdentity: 'bot',
      enabledDomains: ['im', 'docs'],
      writeConfirm: false,
      auditRetentionDays: 7,
      autoUpgrade: true,
    })
    await expect(fixture.service.saveSettings({ defaultIdentity: 'auto' })).rejects.toMatchObject({ code: 'FEISHU_INVALID_SETTINGS' })
    await expect(fixture.service.saveSettings({ enabledDomains: ['unknown'] })).rejects.toMatchObject({ code: 'FEISHU_INVALID_SETTINGS' })
    await expect(fixture.service.saveSettings({ auditRetentionDays: 0 })).rejects.toMatchObject({ code: 'FEISHU_INVALID_SETTINGS' })
    await expect(fixture.service.saveSettings({ writeConfirm: 'yes' })).rejects.toMatchObject({ code: 'FEISHU_INVALID_SETTINGS' })

    const reloaded = new FeishuService({
      credentials: fixture.credentials,
      dataDir: fixture.dataDir,
      packageRoot: join(fixture.root, 'pkg'),
      explicitCliPath: fixture.binary,
      platform: 'win32',
      env: { PATH: '' },
      spawn: fixture.spawn.spawn,
      now: () => NOW,
    })
    const status = await reloaded.status()
    expect(status.settings.defaultIdentity).toBe('bot')
    expect(status.settings.enabledDomains).toEqual(['im', 'docs'])
    expect(status.settings.writeConfirm).toBe(false)
    expect(status.settings.auditRetentionDays).toBe(7)
    expect(status.settings.autoUpgrade).toBe(true)
  })

  it('停用的业务域拒绝调用并返回 FEISHU_DOMAIN_DISABLED', async () => {
    const fixture = makeService(() => okEnvelope({}))
    await fixture.service.saveSettings({ enabledDomains: ['im'] })
    const result = await fixture.service.publishMarkdownDoc({ title: '标题', markdown: '# 内容', confirm: true })
    expect(result.ok).toBe(false)
    expect(result.code).toBe('FEISHU_DOMAIN_DISABLED')
    expect(fixture.spawn.find(call => call.args.includes('docs'))).toBeUndefined()
  })

  it('audit 记录动作/域/身份/成功/错误码/耗时且不含消息内容或密钥；支持 limit、clear 与保留天数清理', async () => {
    const fixture = makeService((call) => {
      if (call.args.includes('+chat-list')) return okEnvelope({ chats: [{ chat_id: 'oc_1' }] })
      if (call.args.includes('+messages-send')) {
        return { code: 3, stderr: JSON.stringify({ ok: false, error: { type: 'authorization', subtype: 'missing_scope', message: 'missing', missing_scopes: ['im:message:send'] } }) }
      }
      return okEnvelope({})
    })
    await fixture.service.runShortcut({ service: 'im', command: '+chat-list', flags: { 'page-size': 5 } })
    await fixture.service.runShortcut({ service: 'im', command: '+messages-send', flags: { 'chat-id': 'oc_1', text: '机密正文 s3cr3t-app-secret-value' }, confirm: true })
    const entries = await fixture.service.audit(10)
    expect(entries.length).toBe(2)
    expect(entries[0]?.action).toBe('im +messages-send')
    expect(entries[0]?.ok).toBe(false)
    expect(entries[0]?.code).toBe('missing_scope')
    expect(entries[0]?.domain).toBe('im')
    expect(entries[0]?.identity).toBe('user')
    expect(entries[0]?.durationMs).toBeGreaterThanOrEqual(0)
    expect(entries[1]?.action).toBe('im +chat-list')
    expect(entries[1]?.ok).toBe(true)
    const serialized = JSON.stringify(entries)
    expect(serialized).not.toContain('机密正文')
    expect(serialized).not.toContain('s3cr3t-app-secret-value')
    expect(serialized).not.toContain('oc_1')

    expect((await fixture.service.audit(1)).length).toBe(1)
    await fixture.service.clearAudit()
    expect(await fixture.service.audit()).toEqual([])

    // 保留天数清理：写入一条 3 天前的旧记录，audit 时应被清掉。
    await fixture.service.saveSettings({ auditRetentionDays: 1 })
    const recent = { ts: NOW - 1000, iso: new Date(NOW - 1000).toISOString(), action: 'recent', domain: 'im', identity: 'user', ok: true, code: '', durationMs: 1 }
    const old = { ts: NOW - 3 * 86_400_000, iso: new Date(NOW - 3 * 86_400_000).toISOString(), action: 'old', domain: 'im', identity: 'user', ok: true, code: '', durationMs: 1 }
    writeFileSync(fixture.service.auditFile(), `${JSON.stringify(old)}\n${JSON.stringify(recent)}\n`)
    const pruned = await fixture.service.audit(10)
    expect(pruned.map(entry => entry.action)).toEqual(['recent'])
  })
})

describe('FeishuService 业务调用与确认闸门', () => {
  it('sendTextMessage：未确认返回 CONFIRMATION_REQUIRED；dryRun 预览；confirm 后真实发送', async () => {
    const fixture = makeService((call) => {
      if (call.args.includes('+messages-send')) return okEnvelope({ message_id: 'om_1' })
      return okEnvelope({})
    })
    const gated = await fixture.service.sendTextMessage({ chatId: 'oc_abcdef', text: '你好' })
    expect(gated).toMatchObject({
      ok: false,
      dryRun: false,
      confirmationRequired: true,
      code: 'CONFIRMATION_REQUIRED',
      data: null,
      error: '写操作需要用户确认：im +messages-send',
      missingScopes: [],
    })
    expect(gated.hint).toContain('dryRun=true')
    expect(fixture.spawn.find(call => call.args.includes('+messages-send'))).toBeUndefined()

    const preview = await fixture.service.sendTextMessage({ chatId: 'oc_abcdef', text: '你好', dryRun: true })
    expect(preview.ok).toBe(true)
    const previewCall = fixture.spawn.find(call => call.args.includes('+messages-send'))
    expect(previewCall?.args).toContain('--dry-run')
    expect(previewCall?.args).toContain('--format')
    expect(previewCall?.args).toContain('--as')

    const sent = await fixture.service.sendTextMessage({ chatId: 'oc_abcdef', text: '你好', confirm: true })
    expect(sent.ok).toBe(true)
    expect(sent.data).toEqual({ message_id: 'om_1' })
    const sendCall = fixture.spawn.find(call => call.args.indexOf('+messages-send') !== -1 && !call.args.includes('--dry-run'))
    expect(sendCall?.args).toContain('--text')
    expect(sendCall?.args).toContain('你好')
    expect(sendCall?.args).toContain('--chat-id')

    await expect(fixture.service.sendTextMessage({ chatId: 'oc_1', userId: 'ou_1', text: 'x' })).rejects.toMatchObject({ code: 'FEISHU_INVALID_ARGUMENT' })
    await expect(fixture.service.sendTextMessage({ chatId: 'bad', text: 'x' })).rejects.toMatchObject({ code: 'FEISHU_INVALID_ARGUMENT' })
    await expect(fixture.service.sendTextMessage({ chatId: 'oc_1', text: '   ' })).rejects.toMatchObject({ code: 'FEISHU_INVALID_ARGUMENT' })
  })

  it('publishMarkdownDoc 走 docs +create --doc-format markdown，正文经 stdin 传入', async () => {
    const fixture = makeService((call) => {
      if (call.args.includes('+create')) return okEnvelope({ document_id: 'doxcn_1' })
      return okEnvelope({})
    })
    const gated = await fixture.service.publishMarkdownDoc({ title: '周报', markdown: '# 周报\n内容' })
    expect(gated.code).toBe('CONFIRMATION_REQUIRED')
    const result = await fixture.service.publishMarkdownDoc({ title: '周报', markdown: '# 周报\n内容', folderToken: 'fldcn_1', confirm: true })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ document_id: 'doxcn_1' })
    const call = fixture.spawn.find(item => item.args.includes('+create'))
    expect(call?.args).toEqual(expect.arrayContaining(['docs', '+create', '--doc-format', 'markdown', '--title', '周报', '--content', '-', '--parent-token', 'fldcn_1']))
    expect(call?.options.stdio[0]).toBe('pipe')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(call?.stdinText).toBe('# 周报\n内容')
  })

  it('uploadFile 支持 path 与 base64（临时落盘后清理），并校验互斥参数', async () => {
    const fixture = makeService((call) => {
      if (call.args.includes('+upload')) return okEnvelope({ file_token: 'boxcn_1' })
      return okEnvelope({})
    })
    const fromPath = await fixture.service.uploadFile({ path: '/tmp/report.pdf', name: '报告.pdf', confirm: true })
    expect(fromPath.ok).toBe(true)
    const pathCall = fixture.spawn.find(call => call.args.includes('+upload'))
    expect(pathCall?.args).toEqual(expect.arrayContaining(['drive', '+upload', '--file', '/tmp/report.pdf', '--name', '报告.pdf']))

    const base64 = Buffer.from('hello base64').toString('base64')
    const fromBase64 = await fixture.service.uploadFile({ base64, name: 'note', mime: 'text/plain', folderToken: 'fld_1', confirm: true })
    expect(fromBase64.ok).toBe(true)
    const base64Call = fixture.spawn.find(call => call.args.includes('+upload') && call.args.includes('--folder-token'))
    expect(base64Call?.args).toEqual(expect.arrayContaining(['--name', 'note.txt', '--folder-token', 'fld_1']))
    const fileIndex = base64Call?.args.indexOf('--file') ?? -1
    const localName = base64Call?.args[fileIndex + 1] ?? ''
    expect(localName).toMatch(/^up-[0-9a-f]+-note\.txt$/)
    expect(base64Call?.options.cwd).toBe(join(fixture.dataDir, 'feishu', 'uploads'))
    expect(readdirSync(join(fixture.dataDir, 'feishu', 'uploads'))).toEqual([])

    await expect(fixture.service.uploadFile({ confirm: true })).rejects.toMatchObject({ code: 'FEISHU_INVALID_ARGUMENT' })
    await expect(fixture.service.uploadFile({ path: 'a', base64: 'aGVsbG8=', confirm: true })).rejects.toMatchObject({ code: 'FEISHU_INVALID_ARGUMENT' })
    await expect(fixture.service.uploadFile({ base64: '!!!not-base64!!!', confirm: true })).rejects.toMatchObject({ code: 'FEISHU_INVALID_ARGUMENT' })
  })

  it('runShortcut 拒绝非白名单命令、保留参数名与未配置状态', async () => {
    const fixture = makeService(() => okEnvelope({}))
    await expect(fixture.service.runShortcut({ service: 'im', command: '+nonexistent' })).rejects.toMatchObject({ code: 'FEISHU_COMMAND_NOT_ALLOWED' })
    await expect(fixture.service.runShortcut({ service: 'im', command: '+chat-list', flags: { as: 'user' } })).rejects.toMatchObject({ code: 'FEISHU_INVALID_ARGUMENT' })
    await expect(fixture.service.runShortcut({ service: 'im', command: '+chat-list', flags: { 'Bad Flag': 'x' } })).rejects.toMatchObject({ code: 'FEISHU_INVALID_ARGUMENT' })

    const unconfigured = makeService(() => okEnvelope({}), { configure: false })
    await expect(unconfigured.service.runShortcut({ service: 'im', command: '+chat-list' })).rejects.toMatchObject({ code: 'FEISHU_NOT_CONFIGURED' })
  })

  it('writeConfirm=false 时写操作不需 confirm 直接执行', async () => {
    const fixture = makeService((call) => {
      if (call.args.includes('+messages-send')) return okEnvelope({ message_id: 'om_2' })
      return okEnvelope({})
    })
    await fixture.service.saveSettings({ writeConfirm: false })
    const result = await fixture.service.sendTextMessage({ chatId: 'oc_abcdef', text: '直接发送' })
    expect(result.ok).toBe(true)
    expect(result.confirmationRequired).toBe(false)
  })
})

describe('FeishuService CLI 安装与升级', () => {
  it('installCli 复制内置 CLI；没有内置且无可用版本时抛可行动错误', async () => {
    const fixture = makeService(() => okEnvelope({}), { withBundled: true, withCli: false })
    const installed = await fixture.service.installCli()
    expect(installed.ok).toBe(true)
    expect(installed.copied).toBe(true)
    expect(installed.available).toBe(true)
    expect(installed.source).toBe('managed')
    expect(existsSync(installed.path)).toBe(true)

    const bare = makeService(() => okEnvelope({}), { withCli: false })
    const service = new FeishuService({
      credentials: bare.credentials,
      dataDir: bare.dataDir,
      packageRoot: join(bare.root, 'empty-pkg'),
      explicitCliPath: join(bare.root, 'missing', 'lark-cli.exe'),
      platform: 'win32',
      env: { PATH: '' },
      spawn: bare.spawn.spawn,
      now: () => NOW,
    })
    await expect(service.installCli()).rejects.toBeInstanceOf(FeishuError)
    await expect(service.installCli()).rejects.toMatchObject({ code: 'FEISHU_CLI_UNAVAILABLE' })
  })

  it('upgradeCli 检查/完整升级走 mock fetch 与校验和；下载失败不破坏现有版本', async () => {
    const root = tempRoot()
    const binRoot = join(root, 'data', 'feishu', 'bin')
    touchBinary(join(binRoot, '1.0.101', 'lark-cli.exe'))
    writeFileSync(join(binRoot, 'active.json'), JSON.stringify({ version: '1.0.101' }))
    const archive = zipSync({ 'lark-cli.exe': new TextEncoder().encode('upgraded-binary') })
    const manifestHash = createHash('sha256').update(archive).digest('hex')
    const fetch = fakeFetch((url) => {
      if (url === 'https://registry.npmjs.org/@larksuite/cli/latest') return { json: { version: '1.0.102' } }
      return { bytes: archive }
    })
    const fixture = makeService(() => okEnvelope({}), {
      root,
      withCli: false,
      fetch: fetch.fetch,
      checksumProvider: async () => manifestHash,
    })
    const checked = await fixture.service.upgradeCli({ checkOnly: true })
    expect(checked).toMatchObject({ ok: true, checkOnly: true, available: true, updated: false, currentVersion: '1.0.101', latestVersion: '1.0.102' })
    const upgraded = await fixture.service.upgradeCli()
    expect(upgraded.ok).toBe(true)
    expect(upgraded.updated).toBe(true)
    expect(upgraded.version).toBe('1.0.102')
    expect(upgraded.previousVersion).toBe('1.0.101')
    expect(existsSync(join(binRoot, '1.0.102', 'lark-cli.exe'))).toBe(true)
    expect(existsSync(join(binRoot, '1.0.101', 'lark-cli.exe'))).toBe(true)
    const status = await fixture.service.status()
    expect(status.cli.version).toBe('1.0.102')
    expect(status.cli.source).toBe('managed')

    const brokenRoot = tempRoot()
    const brokenBin = join(brokenRoot, 'data', 'feishu', 'bin')
    touchBinary(join(brokenBin, '1.0.101', 'lark-cli.exe'))
    writeFileSync(join(brokenBin, 'active.json'), JSON.stringify({ version: '1.0.101' }))
    const failingFetch = fakeFetch(() => ({ status: 503, body: 'unavailable' }))
    const broken = makeService(() => okEnvelope({}), {
      root: brokenRoot,
      withCli: false,
      fetch: failingFetch.fetch,
      checksumProvider: async () => manifestHash,
    })
    const failed = await broken.service.upgradeCli()
    expect(failed.ok).toBe(false)
    expect(failed.updated).toBe(false)
    expect(failed.error).toBeTruthy()
    const brokenStatus = await broken.service.status()
    expect(brokenStatus.cli.available).toBe(true)
    expect(brokenStatus.cli.version).toBe('1.0.101')
  })
})
