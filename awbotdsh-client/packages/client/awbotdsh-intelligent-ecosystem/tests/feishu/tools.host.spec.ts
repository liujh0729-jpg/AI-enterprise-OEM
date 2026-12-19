import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it } from 'vitest'
import { feishuTools } from '../../src/feishu/tools.ts'
import { FEISHU_APP_SECRET_CREDENTIAL, FeishuService, defaultFeishuSettings } from '../../src/feishu/service.ts'
import {
  MemoryCredentialStore,
  cleanupTempDirs,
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

const exec = { signal: new AbortController().signal } as never

interface ToolFixture {
  root: string
  binary: string
  credentials: MemoryCredentialStore
  spawn: ReturnType<typeof fakeSpawn>
  service: FeishuService
  tools: ToolDefinition[]
}

const authStatusPayload = {
  appId: 'cli_toolapp',
  brand: 'feishu',
  identity: 'user',
  identities: {
    user: { available: true, status: 'ready', userName: '测试用户', openId: 'ou_tool1', scope: 'im:message:send' },
    bot: { available: true, status: 'ready' },
  },
}

function okEnvelope(data: unknown): SpawnPlan {
  return { code: 0, stdout: JSON.stringify({ ok: true, identity: 'user', data }) }
}

function makeFixture(handler?: (call: SpawnCall) => SpawnPlan, options: { configure?: boolean } = {}): ToolFixture {
  const root = tempRoot()
  const binary = join(root, 'bin', 'lark-cli.exe')
  touchBinary(binary)
  const credentials = new MemoryCredentialStore()
  const spawn = fakeSpawn((call) => {
    if (call.args.includes('--version')) return { code: 0, stdout: versionText(versionFromPath(call.binary)) }
    if (call.args.includes('auth') && call.args.includes('status')) return { code: 0, stdout: JSON.stringify(authStatusPayload) }
    if (handler) {
      const custom = handler(call)
      if (custom) return custom
    }
    if (call.args.includes('+messages-send')) return okEnvelope({ message_id: 'om_1' })
    if (call.args.includes('+create')) return okEnvelope({ document_id: 'doxcn_1' })
    if (call.args.includes('+messages-search')) return okEnvelope({ items: [{ id: 'om_1' }] })
    if (call.args.includes('+record-batch-create')) return okEnvelope({ created: 1 })
    if (call.args.includes('+delete')) return okEnvelope({ deleted: true })
    return okEnvelope({})
  })
  const dataDir = join(root, 'data')
  if (options.configure !== false) {
    credentials.set(FEISHU_APP_SECRET_CREDENTIAL, 'tool-secret-value')
    mkdirSync(join(dataDir, 'feishu'), { recursive: true })
    writeFileSync(join(dataDir, 'feishu', 'settings.json'), JSON.stringify({ version: 1, appId: 'cli_toolapp', brand: 'feishu', settings: defaultFeishuSettings() }))
  }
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
  return { root, binary, credentials, spawn, service, tools: feishuTools(service) }
}

function toolOf(tools: ToolDefinition[], name: string): ToolDefinition {
  const found = tools.find(tool => tool.name === name)
  if (!found) throw new Error(`missing tool: ${name}`)
  return found
}

function hasBilingualDescription(description: string): boolean {
  if (!/[\u4e00-\u9fff]/.test(description)) return false
  return /英文[:：]\s*[A-Za-z]/.test(description) || /^[A-Za-z][\s\S]*中文[:：]/.test(description)
}

describe('feishuTools 工具面', () => {
  it('注册 11 个唯一命名、中英双语、全部延迟加载的工具，输出 JSON 安全转义', () => {
    const fixture = makeFixture()
    const names = fixture.tools.map(tool => tool.name)
    expect(names).toEqual([
      'feishu_status', 'feishu_im', 'feishu_docs', 'feishu_drive', 'feishu_base', 'feishu_calendar',
      'feishu_meeting', 'feishu_mail', 'feishu_task', 'feishu_whiteboard', 'feishu_cli',
    ])
    expect(new Set(names).size).toBe(names.length)
    for (const tool of fixture.tools) {
      expect(tool.deferLoading).toBe(true)
      expect(hasBilingualDescription(tool.description), tool.name).toBe(true)
    }
    const im = toolOf(fixture.tools, 'feishu_im')
    const rendered = im.output.render({}, { html: '<script>alert(1)</script>&' })
    expect(rendered).toEqual([{ type: 'text', text: '{"html":"\\u003cscript\\u003ealert(1)\\u003c/script\\u003e\\u0026"}' }])
  })

  it('feishu_status 返回状态；未配置时其他工具返回可行动 JSON 错误而非抛错', async () => {
    const fixture = makeFixture()
    const status = await toolOf(fixture.tools, 'feishu_status').execute({}, exec) as Record<string, unknown>
    expect((status.cli as { available: boolean }).available).toBe(true)
    expect((status.auth as { loggedIn: boolean }).loggedIn).toBe(true)
    expect(status.configured).toBe(true)

    const unconfigured = makeFixture(undefined, { configure: false })
    const result = await toolOf(unconfigured.tools, 'feishu_im').execute({ action: 'send', chatId: 'oc_1', text: 'hi', confirm: true }, exec) as Record<string, unknown>
    expect(result.ok).toBe(false)
    expect(result.code).toBe('FEISHU_NOT_CONFIGURED')
    expect(typeof result.hint).toBe('string')
  })
})

describe('feishuTools 动作分发与确认', () => {
  it('feishu_im send：未确认 → CONFIRMATION_REQUIRED；dryRun 预览；confirm 真正发送', async () => {
    const fixture = makeFixture()
    const im = toolOf(fixture.tools, 'feishu_im')
    const gated = await im.execute({ action: 'send', chatId: 'oc_abcdef', text: '你好' }, exec) as Record<string, unknown>
    expect(gated.ok).toBe(false)
    expect(gated.confirmationRequired).toBe(true)
    expect(gated.code).toBe('CONFIRMATION_REQUIRED')
    expect(fixture.spawn.find(call => call.args.includes('+messages-send'))).toBeUndefined()

    const preview = await im.execute({ action: 'send', chatId: 'oc_abcdef', text: '你好', dryRun: true }, exec) as Record<string, unknown>
    expect(preview.ok).toBe(true)
    expect(fixture.spawn.find(call => call.args.includes('+messages-send'))?.args).toContain('--dry-run')

    const sent = await im.execute({ action: 'send', chatId: 'oc_abcdef', text: '你好', confirm: true, as: 'bot' }, exec) as Record<string, unknown>
    expect(sent.ok).toBe(true)
    const sendCall = fixture.spawn.find(call => call.args.includes('+messages-send') && !call.args.includes('--dry-run'))
    expect(sendCall?.args).toEqual(expect.arrayContaining(['im', '+messages-send', '--text', '你好', '--chat-id', 'oc_abcdef', '--as', 'bot']))
  })

  it('feishu_im 参数校验：search 裁剪 page-size，history 需要 chatId 或 userId', async () => {
    const fixture = makeFixture()
    const im = toolOf(fixture.tools, 'feishu_im')
    const search = await im.execute({ action: 'search', query: '周报', limit: 999 }, exec) as Record<string, unknown>
    expect(search.ok).toBe(true)
    const searchCall = fixture.spawn.find(call => call.args.includes('+messages-search'))
    expect(searchCall?.args).toEqual(expect.arrayContaining(['--query', '周报', '--page-size', '50']))
    const historyMissing = await im.execute({ action: 'history' }, exec) as Record<string, unknown>
    expect(historyMissing.ok).toBe(false)
    expect(historyMissing.code).toBe('FEISHU_INVALID_ARGUMENT')
  })

  it('feishu_docs create：校验标题/内容，正文经 stdin 以 markdown 创建', async () => {
    const fixture = makeFixture()
    const docs = toolOf(fixture.tools, 'feishu_docs')
    const empty = await docs.execute({ action: 'create' }, exec) as Record<string, unknown>
    expect(empty.ok).toBe(false)
    expect(empty.code).toBe('FEISHU_INVALID_ARGUMENT')
    const created = await docs.execute({ action: 'create', title: '周报', content: '# 周报\n内容', parentToken: 'fld_1', confirm: true }, exec) as Record<string, unknown>
    expect(created.ok).toBe(true)
    const call = fixture.spawn.find(item => item.args.includes('+create'))
    expect(call?.args).toEqual(expect.arrayContaining(['docs', '+create', '--doc-format', 'markdown', '--title', '周报', '--content', '-', '--parent-token', 'fld_1']))
    expect(call?.options.stdio[0]).toBe('pipe')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(call?.stdinText).toBe('# 周报\n内容')
  })

  it('feishu_base create 校验 JSON 并映射到 record-batch-create；写操作仍受确认闸门约束', async () => {
    const fixture = makeFixture()
    const base = toolOf(fixture.tools, 'feishu_base')
    const gated = await base.execute({ action: 'create', baseToken: 'bascn_1', tableId: 'tbl_1', json: '{"create_records":[]}' }, exec) as Record<string, unknown>
    expect(gated.confirmationRequired).toBe(true)
    expect(fixture.spawn.find(call => call.args.includes('+record-batch-create'))).toBeUndefined()

    const bad = await base.execute({ action: 'create', baseToken: 'bascn_1', tableId: 'tbl_1', json: 'not-json', confirm: true }, exec) as Record<string, unknown>
    expect(bad.ok).toBe(false)
    expect(bad.code).toBe('FEISHU_INVALID_ARGUMENT')
    expect(typeof bad.error).toBe('string')

    const created = await base.execute({ action: 'create', baseToken: 'bascn_1', tableId: 'tbl_1', json: '{"create_records":[{"Name":"A"}]}', confirm: true }, exec) as Record<string, unknown>
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true })
    const call = fixture.spawn.find(item => item.args.includes('+record-batch-create'))
    expect(call?.args).toEqual(expect.arrayContaining(['base', '+record-batch-create', '--base-token', 'bascn_1', '--table-id', 'tbl_1', '--json', '{"create_records":[{"Name":"A"}]}']))
  })

  it('feishu_drive upload 使用 base64 上传（临时文件自动清理），download 同类型参数互斥校验', async () => {
    const fixture = makeFixture()
    const drive = toolOf(fixture.tools, 'feishu_drive')
    const base64 = Buffer.from('hello').toString('base64')
    const uploaded = await drive.execute({ action: 'upload', base64, name: 'note', mime: 'text/plain', confirm: true }, exec) as Record<string, unknown>
    expect(uploaded.ok).toBe(true)
    const uploadCall = fixture.spawn.find(call => call.args.includes('+upload'))
    expect(uploadCall?.args).toEqual(expect.arrayContaining(['drive', '+upload', '--name', 'note.txt']))
    const downloadMissing = await drive.execute({ action: 'download', output: '/tmp/x' }, exec) as Record<string, unknown>
    expect(downloadMissing.ok).toBe(false)
    expect(downloadMissing.code).toBe('FEISHU_INVALID_ARGUMENT')
  })

  it('feishu_mail send 默认草稿，send=true 追加 --confirm-send；feishu_meeting 只读不需确认', async () => {
    const fixture = makeFixture()
    const mail = toolOf(fixture.tools, 'feishu_mail')
    const draft = await mail.execute({ action: 'send', to: 'a@example.com,b@example.com', subject: 'Hi', body: '<p>hello</p>', confirm: true }, exec) as Record<string, unknown>
    expect(draft.ok).toBe(true)
    const draftCall = fixture.spawn.find(call => call.args.includes('+send'))
    expect(draftCall?.args).toEqual(expect.arrayContaining(['mail', '+send', '--to', 'a@example.com', '--to', 'b@example.com', '--subject', 'Hi', '--body', '<p>hello</p>']))
    expect(draftCall?.args).not.toContain('--confirm-send')

    const sent = await mail.execute({ action: 'send', to: 'a@example.com', subject: 'Hi', body: 'hello', send: true, confirm: true }, exec) as Record<string, unknown>
    expect(sent.ok).toBe(true)
    const sentCall = fixture.spawn.find(call => call.args.includes('+send') && call.args.includes('--confirm-send'))
    expect(sentCall?.args).toContain('--confirm-send')

    const meeting = toolOf(fixture.tools, 'feishu_meeting')
    const active = await meeting.execute({ action: 'active' }, exec) as Record<string, unknown>
    expect(active.ok).toBe(true)
    expect(fixture.spawn.find(call => call.args.includes('+meeting-list-active'))?.args).toContain('vc')
  })

  it('feishu_cli：白名单校验、保留参数拒绝、高风险写需确认并在确认后补 --yes', async () => {
    const fixture = makeFixture()
    const cli = toolOf(fixture.tools, 'feishu_cli')
    const badCommand = await cli.execute({ service: 'im', command: 'api', params: '{}' }, exec) as Record<string, unknown>
    expect(badCommand.ok).toBe(false)
    expect(badCommand.code).toBe('FEISHU_COMMAND_NOT_ALLOWED')
    const notAllowed = await cli.execute({ service: 'im', command: '+nonexistent', params: '{}' }, exec) as Record<string, unknown>
    expect(notAllowed.code).toBe('FEISHU_COMMAND_NOT_ALLOWED')
    const reserved = await cli.execute({ service: 'im', command: '+messages-search', params: '{"as":"user"}' }, exec) as Record<string, unknown>
    expect(reserved.ok).toBe(false)
    expect(reserved.code).toBe('FEISHU_INVALID_ARGUMENT')

    const searched = await cli.execute({ service: 'im', command: '+messages-search', params: '{"query":"周报","page-size":5}', confirm: true }, exec) as Record<string, unknown>
    expect(searched.ok).toBe(true)
    const searchCall = fixture.spawn.find(call => call.args.includes('+messages-search'))
    expect(searchCall?.args).toEqual(expect.arrayContaining(['im', '+messages-search', '--query', '周报', '--page-size', '5']))
    expect(searchCall?.args).not.toContain('api')

    const highRiskGated = await cli.execute({ service: 'drive', command: '+delete', params: '{"token":"x"}' }, exec) as Record<string, unknown>
    expect(highRiskGated.confirmationRequired).toBe(true)
    expect(fixture.spawn.find(call => call.args.includes('+delete'))).toBeUndefined()
    const highRiskPreview = await cli.execute({ service: 'drive', command: '+delete', params: '{"token":"x"}', dryRun: true }, exec) as Record<string, unknown>
    expect(highRiskPreview.ok).toBe(true)
    const previewCall = fixture.spawn.find(call => call.args.includes('+delete'))
    expect(previewCall?.args).toContain('--dry-run')
    expect(previewCall?.args).not.toContain('--yes')
    const highRiskConfirmed = await cli.execute({ service: 'drive', command: '+delete', params: '{"token":"x"}', confirm: true }, exec) as Record<string, unknown>
    expect(highRiskConfirmed.ok).toBe(true)
    const confirmedCall = fixture.spawn.find(call => call.args.includes('+delete') && !call.args.includes('--dry-run'))
    expect(confirmedCall?.args).toContain('--yes')
  })

  it('超长结果裁剪并标注 truncated；未启用的业务域返回 FEISHU_DOMAIN_DISABLED', async () => {
    const fixture = makeFixture((call) => {
      if (call.args.includes('+messages-search')) return okEnvelope({ items: ['x'.repeat(70_000)] })
      return okEnvelope({})
    })
    const im = toolOf(fixture.tools, 'feishu_im')
    const bounded = await im.execute({ action: 'search', query: 'big' }, exec) as Record<string, unknown>
    expect(bounded.truncated).toBe(true)
    expect(typeof bounded.note).toBe('string')
    expect(String(bounded.preview).length).toBeLessThanOrEqual(60_000)

    await fixture.service.saveSettings({ enabledDomains: ['mail'] })
    const imResult = await im.execute({ action: 'search', query: 'x' }, exec) as Record<string, unknown>
    expect(imResult.ok).toBe(false)
    expect(imResult.code).toBe('FEISHU_DOMAIN_DISABLED')

    await fixture.service.saveSettings({ writeConfirm: false, enabledDomains: ['im'] })
    const openWrite = await im.execute({ action: 'send', chatId: 'oc_123', text: 'hi' }, exec) as Record<string, unknown>
    expect(openWrite.ok).toBe(true)
  })
})
