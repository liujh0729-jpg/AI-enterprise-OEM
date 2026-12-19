import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LARK_CLI_VERSION,
  LarkCliRunner,
  extractBinaryFromArchive,
  parseChecksumsText,
  redactSecrets,
  type FeishuFetch,
  type LarkCliSpawn,
} from '../../src/feishu/cli.ts'
import {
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

function makeRunner(root: string, spawn: LarkCliSpawn, options: {
  fetch?: FeishuFetch
  explicitPath?: string
  timeoutMs?: number
  maxOutputBytes?: number
  checksumProvider?: (version: string, assetName: string) => Promise<string>
  platform?: NodeJS.Platform
  arch?: string
  version?: string
} = {}): LarkCliRunner {
  return new LarkCliRunner({
    packageRoot: root,
    dataRoot: join(root, 'data'),
    dshHome: join(root, 'home'),
    platform: options.platform ?? 'win32',
    arch: options.arch ?? 'x64',
    env: { PATH: '' },
    spawn,
    now: () => 1_700_000_000_000,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.explicitPath ? { explicitPath: options.explicitPath } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
    ...(options.checksumProvider ? { checksumProvider: options.checksumProvider } : {}),
    ...(options.version ? { version: options.version } : {}),
  })
}

const versionHandler = (call: SpawnCall): SpawnPlan => {
  if (call.args.includes('--version')) return { code: 0, stdout: versionText(versionFromPath(call.binary)) }
  return { code: 0, stdout: JSON.stringify({ ok: true, data: { echoed: call.args } }) }
}

describe('LarkCliRunner 二进制发现', () => {
  it('按 显式路径 > 内置 > 自管 > PATH 的顺序查找，并校验 --version', async () => {
    const root = tempRoot()
    const explicit = join(root, 'custom', 'lark-cli.exe')
    const bundled = join(root, 'runtime', 'vendor', 'lark-cli', 'lark-cli.exe')
    const managed = join(root, 'data', 'feishu', 'bin', LARK_CLI_VERSION, 'lark-cli.exe')
    const pathDir = join(root, 'path-bin')
    touchBinary(explicit)
    touchBinary(bundled)
    touchBinary(managed)
    touchBinary(join(pathDir, 'lark-cli.exe'))
    const spawn = fakeSpawn(versionHandler)

    const fromExplicit = makeRunner(root, spawn.spawn, { explicitPath: explicit })
    const explicitResolution = await fromExplicit.resolve()
    expect(explicitResolution.available).toBe(true)
    expect(explicitResolution.source).toBe('explicit')
    expect(explicitResolution.version).toBe('1.0.101')

    const fromBundled = makeRunner(root, spawn.spawn)
    const bundledResolution = await fromBundled.resolve()
    expect(bundledResolution.source).toBe('bundled')
    expect(bundledResolution.bundled).toBe(true)

    // PATH 只保留 pathBin：在独立根里验证落到 PATH 候选。
    const rootPathOnly = tempRoot()
    const pathBin = join(rootPathOnly, 'bin')
    touchBinary(join(pathBin, 'lark-cli.exe'))
    const pathOnly = new LarkCliRunner({
      packageRoot: rootPathOnly,
      dataRoot: join(rootPathOnly, 'data'),
      platform: 'win32',
      env: { PATH: pathBin },
      spawn: spawn.spawn,
    })
    const pathResolution = await pathOnly.resolve()
    expect(pathResolution.source).toBe('path')
    expect(pathResolution.available).toBe(true)
  })

  it('版本不匹配的候选被跳过，继续查找下一个；全部不可用时不抛错', async () => {
    const root = tempRoot()
    const bundled = join(root, 'runtime', 'vendor', 'lark-cli', 'lark-cli.exe')
    const managed = join(root, 'data', 'feishu', 'bin', LARK_CLI_VERSION, 'lark-cli.exe')
    touchBinary(bundled)
    touchBinary(managed)
    const spawn = fakeSpawn((call) => {
      if (call.args.includes('--version')) {
        if (call.binary === bundled) return { code: 0, stdout: 'lark-cli version 0.0.1\n' }
        return { code: 0, stdout: versionText(versionFromPath(call.binary)) }
      }
      return { code: 0, stdout: '{"ok":true,"data":{}}' }
    })
    const runner = makeRunner(root, spawn.spawn)
    const resolution = await runner.resolve()
    expect(resolution.available).toBe(true)
    expect(resolution.source).toBe('managed')
    expect(resolution.path).toBe(managed)

    const emptyRoot = tempRoot()
    const empty = makeRunner(emptyRoot, fakeSpawn(versionHandler).spawn)
    const missing = await empty.resolve()
    expect(missing.available).toBe(false)
    expect(missing.source).toBe('none')
    expect(missing.lastError).toContain('1.0.101')
    const runResult = await empty.run(['auth', 'status', '--json'])
    expect(runResult.ok).toBe(false)
    expect(runResult.errorCode).toBe('CLI_NOT_FOUND')
  })

  it('自管目录优先读取 active.json 记录的新版本，并标记 updateAvailable 来自缓存', async () => {
    const root = tempRoot()
    const binRoot = join(root, 'data', 'feishu', 'bin')
    touchBinary(join(binRoot, '1.0.102', 'lark-cli.exe'))
    mkdirSync(binRoot, { recursive: true })
    writeFileSync(join(binRoot, 'active.json'), JSON.stringify({ version: '1.0.102', previousVersion: '1.0.101' }))
    const spawn = fakeSpawn(versionHandler)
    const fetch = fakeFetch(() => ({ json: { version: '1.0.102' } }))
    const runner = makeRunner(root, spawn.spawn, { fetch: fetch.fetch })
    const resolution = await runner.resolve()
    expect(resolution.source).toBe('managed')
    expect(resolution.version).toBe('1.0.102')
    expect(resolution.expectedVersion).toBe(LARK_CLI_VERSION)
    const info = await runner.checkUpdate()
    expect(info.available).toBe(false)
    expect(runner.cachedUpdate()?.latestVersion).toBe('1.0.102')
  })
})

describe('LarkCliRunner 调用与解析', () => {
  it('shortcut 自动补 --format json、--as 与 --dry-run，凭据只走环境变量并设置独立配置目录', async () => {
    const root = tempRoot()
    const explicit = join(root, 'lark-cli.exe')
    touchBinary(explicit)
    const spawn = fakeSpawn((call) => {
      if (call.args.includes('--version')) return { code: 0, stdout: versionText('1.0.101') }
      return { code: 0, stdout: JSON.stringify({ ok: true, identity: 'user', data: { items: [1, 2] }, meta: { count: 2 } }) }
    })
    const runner = makeRunner(root, spawn.spawn, { explicitPath: explicit })
    const secret = 's3cr3t-app-secret'
    const result = await runner.run(['im', '+messages-search', '--query', 'hi'], {
      credentials: { appId: 'cli_test', appSecret: secret, brand: 'feishu', defaultIdentity: 'user' },
      identity: 'user',
      dryRun: true,
    })
    expect(result.ok).toBe(true)
    expect(result.code).toBe(0)
    expect(result.errorCode).toBe('')
    expect(result.data).toEqual({ items: [1, 2] })
    const call = spawn.last()
    expect(call.args).toEqual(['im', '+messages-search', '--query', 'hi', '--format', 'json', '--dry-run', '--as', 'user'])
    expect(call.options.shell).toBe(false)
    expect(call.options.windowsHide).toBe(true)
    expect(call.options.stdio[0]).toBe('ignore')
    expect(call.options.env.LARKSUITE_CLI_CONFIG_DIR).toBe(join(root, 'data', 'feishu', 'account'))
    expect(call.options.env.LARKSUITE_CLI_APP_ID).toBe('cli_test')
    expect(call.options.env.LARKSUITE_CLI_APP_SECRET).toBe(secret)
    expect(call.options.env.LARKSUITE_CLI_BRAND).toBe('feishu')
    expect(call.options.env.LARKSUITE_CLI_DEFAULT_AS).toBe('user')
    expect(call.args.join(' ')).not.toContain(secret)
  })

  it('非 shortcut 的 auth 命令不自动补 --format/--as；原始对象作为 data 返回', async () => {
    const root = tempRoot()
    const explicit = join(root, 'lark-cli.exe')
    touchBinary(explicit)
    const spawn = fakeSpawn((call) => {
      if (call.args.includes('--version')) return { code: 0, stdout: versionText('1.0.101') }
      return { code: 0, stdout: JSON.stringify({ appId: 'cli_test', identity: 'user', identities: { user: { available: true, userName: 'Tester' } } }) }
    })
    const runner = makeRunner(root, spawn.spawn, { explicitPath: explicit })
    const result = await runner.run(['auth', 'status', '--json'], { identity: 'user' })
    expect(result.ok).toBe(true)
    const data = result.data as Record<string, unknown>
    expect(data.identity).toBe('user')
    expect(spawn.last().args).toEqual(['auth', 'status', '--json'])
  })

  it('失败信封解析 type/subtype/code/hint/missing_scopes', async () => {
    const root = tempRoot()
    const explicit = join(root, 'lark-cli.exe')
    touchBinary(explicit)
    const spawn = fakeSpawn((call) => {
      if (call.args.includes('--version')) return { code: 0, stdout: versionText('1.0.101') }
      return {
        code: 3,
        stderr: JSON.stringify({
          ok: false,
          identity: 'user',
          error: {
            type: 'authorization',
            subtype: 'missing_scope',
            code: 99991679,
            message: 'missing scope `im:message:send`',
            hint: 'run auth login --scope ...',
            missing_scopes: ['im:message:send'],
          },
        }),
      }
    })
    const runner = makeRunner(root, spawn.spawn, { explicitPath: explicit })
    const result = await runner.run(['im', '+messages-send', '--chat-id', 'oc_1', '--text', 'hi'])
    expect(result.ok).toBe(false)
    expect(result.code).toBe(3)
    expect(result.errorCode).toBe('missing_scope')
    expect(result.errorType).toBe('authorization')
    expect(result.upstreamCode).toBe(99991679)
    expect(result.missingScopes).toEqual(['im:message:send'])
    expect(result.hint).toContain('auth login')
    expect(result.confirmationRequired).toBe(false)
  })

  it('退出码 10 识别为 CONFIRMATION_REQUIRED 并给出确认提示', async () => {
    const root = tempRoot()
    const explicit = join(root, 'lark-cli.exe')
    touchBinary(explicit)
    const spawn = fakeSpawn((call) => {
      if (call.args.includes('--version')) return { code: 0, stdout: versionText('1.0.101') }
      return {
        code: 10,
        stderr: JSON.stringify({ ok: false, error: { type: 'confirmation', subtype: 'confirmation_required', message: 'drive +delete requires confirmation', hint: 'add --yes to confirm' } }),
      }
    })
    const runner = makeRunner(root, spawn.spawn, { explicitPath: explicit })
    const result = await runner.run(['drive', '+delete', '--token', 'x'])
    expect(result.ok).toBe(false)
    expect(result.confirmationRequired).toBe(true)
    expect(result.errorCode).toBe('CONFIRMATION_REQUIRED')
    expect(result.hint).toContain('confirm')
  })

  it('日志与错误文本脱敏：appSecret 不会出现在 stdout/stderr/error/hint', async () => {
    const root = tempRoot()
    const explicit = join(root, 'lark-cli.exe')
    touchBinary(explicit)
    const secret = 'very-secret-app-value'
    const spawn = fakeSpawn((call) => {
      if (call.args.includes('--version')) return { code: 0, stdout: versionText('1.0.101') }
      return {
        code: 1,
        stdout: `echo ${secret}`,
        stderr: JSON.stringify({ ok: false, error: { type: 'api', subtype: 'invalid', message: `bad secret ${secret}`, hint: `use ${secret}`, code: 123 } }),
      }
    })
    const runner = makeRunner(root, spawn.spawn, { explicitPath: explicit })
    const result = await runner.run(['im', '+messages-search'], { credentials: { appSecret: secret } })
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain(secret)
    expect(result.error).toContain('***')
    expect(result.hint).not.toContain(secret)
    expect(result.stderr).not.toContain(secret)
    expect(result.stdout).not.toContain(secret)
    expect(redactSecrets('authorization: Bearer abcdefgh12345678', [])).toBe('authorization: Bearer ***')
  })

  it('支持 stdin 输入、超时 kill 与输出上限截断', async () => {
    const root = tempRoot()
    const explicit = join(root, 'lark-cli.exe')
    touchBinary(explicit)
    const stdinSpawn = fakeSpawn((call) => {
      if (call.args.includes('--version')) return { code: 0, stdout: versionText('1.0.101') }
      return { code: 0, stdout: JSON.stringify({ ok: true, data: { file_path: '/tmp/x.png' } }) }
    })
    const runner = makeRunner(root, stdinSpawn.spawn, { explicitPath: explicit })
    await runner.run(['docs', '+create', '--content', '-'], { stdin: '# 标题\n正文' })
    const call = stdinSpawn.last()
    expect(call.options.stdio[0]).toBe('pipe')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(call.stdinText).toBe('# 标题\n正文')

    const hangSpawn = fakeSpawn((call) => {
      if (call.args.includes('--version')) return { code: 0, stdout: versionText('1.0.101') }
      return { keepOpen: true }
    })
    const hangRunner = makeRunner(root, hangSpawn.spawn, { explicitPath: explicit, timeoutMs: 25 })
    const timeoutResult = await hangRunner.run(['im', '+chat-list'])
    expect(timeoutResult.ok).toBe(false)
    expect(timeoutResult.errorCode).toBe('CLI_TIMEOUT')
    expect(hangSpawn.last().killed || hangSpawn.calls.some(item => item.killed)).toBe(true)

    const bigSpawn = fakeSpawn((call) => {
      if (call.args.includes('--version')) return { code: 0, stdout: versionText('1.0.101') }
      return { code: 0, stdout: 'x'.repeat(200) }
    })
    const bigRunner = makeRunner(root, bigSpawn.spawn, { explicitPath: explicit, maxOutputBytes: 32 })
    const limitResult = await bigRunner.run(['im', '+chat-list'])
    expect(limitResult.ok).toBe(false)
    expect(limitResult.errorCode).toBe('CLI_OUTPUT_LIMIT')
    expect(limitResult.truncated).toBe(true)
  })
})

describe('LarkCliRunner 升级', () => {
  function setupUpdateFixture(options: { archiveBytes?: Uint8Array; stagedVersion?: string; checksum?: string } = {}): {
    root: string
    runner: LarkCliRunner
    calls: ReturnType<typeof fakeSpawn>
    archive: Uint8Array
  } {
    const root = tempRoot()
    touchBinary(join(root, 'data', 'feishu', 'bin', '1.0.101', 'lark-cli.exe'))
    writeFileSync(join(root, 'data', 'feishu', 'bin', 'active.json'), JSON.stringify({ version: '1.0.101' }))
    const newBinary = new TextEncoder().encode('new-binary-1.0.102')
    const archive = options.archiveBytes ?? zipSync({ 'lark-cli.exe': newBinary })
    const calls = fakeSpawn((call) => {
      if (call.args.includes('--version')) {
        if (call.binary.includes('.staging-') && options.stagedVersion) return { code: 0, stdout: versionText(options.stagedVersion) }
        return { code: 0, stdout: versionText(versionFromPath(call.binary)) }
      }
      return { code: 0, stdout: '{"ok":true,"data":{}}' }
    })
    const fetch = fakeFetch((url) => {
      if (url === 'https://registry.npmjs.org/@larksuite/cli/latest') return { json: { version: '1.0.102' } }
      if (url.startsWith('https://github.com/larksuite/cli/releases/download/v1.0.102/')) return { bytes: archive }
      return { status: 404, body: 'not found' }
    })
    const checksum = options.checksum ?? createHash('sha256').update(archive).digest('hex')
    const runner = makeRunner(root, calls.spawn, {
      fetch: fetch.fetch,
      explicitPath: join(root, 'missing-lark-cli.exe'),
      checksumProvider: async () => checksum,
    })
    return { root, runner, calls, archive }
  }

  it('checkUpdate 查询 npm 最新版并给出平台资产名', async () => {
    const { runner } = setupUpdateFixture()
    const info = await runner.checkUpdate()
    expect(info.ok).toBe(true)
    expect(info.available).toBe(true)
    expect(info.currentVersion).toBe('1.0.101')
    expect(info.latestVersion).toBe('1.0.102')
    expect(info.asset).toBe('lark-cli-1.0.102-windows-amd64.zip')
    expect(info.url).toBe('https://github.com/larksuite/cli/releases/download/v1.0.102/lark-cli-1.0.102-windows-amd64.zip')
  })

  it('下载 → 校验和 → 暂存验证 → 原子切换，保留旧版本并可解析到新版本', async () => {
    const { root, runner } = setupUpdateFixture()
    const info = await runner.checkUpdate()
    const staged = await runner.stageUpgrade(info)
    expect(staged.ok).toBe(true)
    expect(staged.stagedBinary).toBeTruthy()
    expect(existsSync(staged.stagedBinary!)).toBe(true)
    expect(readFileSync(staged.stagedBinary!).toString('utf8')).toBe('new-binary-1.0.102')

    const applied = await runner.applyStagedUpgrade(staged)
    expect(applied.ok).toBe(true)
    expect(applied.updated).toBe(true)
    expect(applied.version).toBe('1.0.102')
    expect(applied.previousVersion).toBe('1.0.101')
    expect(existsSync(join(root, 'data', 'feishu', 'bin', '1.0.102', 'lark-cli.exe'))).toBe(true)
    expect(existsSync(join(root, 'data', 'feishu', 'bin', '1.0.101', 'lark-cli.exe'))).toBe(true)
    expect(existsSync(staged.stageDir!)).toBe(false)
    const active = JSON.parse(readFileSync(join(root, 'data', 'feishu', 'bin', 'active.json'), 'utf8')) as { version: string; previousVersion: string }
    expect(active.version).toBe('1.0.102')
    expect(active.previousVersion).toBe('1.0.101')

    const resolution = await runner.resolve()
    expect(resolution.source).toBe('managed')
    expect(resolution.version).toBe('1.0.102')
  })

  it('校验和不匹配时不落新版本、不破坏 active', async () => {
    const { root, runner } = setupUpdateFixture({ checksum: '0'.repeat(64) })
    const info = await runner.checkUpdate()
    const staged = await runner.stageUpgrade(info)
    expect(staged.ok).toBe(false)
    expect(staged.error).toContain('SHA-256')
    expect(existsSync(join(root, 'data', 'feishu', 'bin', '1.0.102'))).toBe(false)
    const active = JSON.parse(readFileSync(join(root, 'data', 'feishu', 'bin', 'active.json'), 'utf8')) as { version: string }
    expect(active.version).toBe('1.0.101')
  })

  it('暂存二进制 --version 不匹配时中止并清理暂存目录', async () => {
    const { root, runner } = setupUpdateFixture({ stagedVersion: '0.0.1' })
    const info = await runner.checkUpdate()
    const staged = await runner.stageUpgrade(info)
    expect(staged.ok).toBe(false)
    expect(staged.error).toContain('校验失败')
    expect(existsSync(join(root, 'data', 'feishu', 'bin', '1.0.102'))).toBe(false)
    expect(existsSync(join(root, 'data', 'feishu', 'bin', 'active.json'))).toBe(true)
  })

  it('检查更新失败只返回结构化错误，不影响当前版本', async () => {
    const root = tempRoot()
    touchBinary(join(root, 'data', 'feishu', 'bin', '1.0.101', 'lark-cli.exe'))
    writeFileSync(join(root, 'data', 'feishu', 'bin', 'active.json'), JSON.stringify({ version: '1.0.101' }))
    const spawn = fakeSpawn(versionHandler)
    const fetch = fakeFetch(() => ({ status: 500, body: 'boom' }))
    const runner = makeRunner(root, spawn.spawn, { fetch: fetch.fetch })
    const info = await runner.checkUpdate()
    expect(info.ok).toBe(false)
    expect(info.available).toBe(false)
    expect(info.currentVersion).toBe('1.0.101')
    expect(info.error).toContain('500')
    const resolution = await runner.resolve()
    expect(resolution.available).toBe(true)
  })

  it('默认校验和来源可从 npm tarball 的 checksums.txt 读取，tar.gz 发行包可解出可执行文件', async () => {
    const archiveBytes = new TextEncoder().encode('tar-binary-content')
    const tar = makeTar([{ name: 'lark-cli', data: archiveBytes }, { name: 'package/checksums.txt', data: new TextEncoder().encode(`${'a'.repeat(64)}  lark-cli-1.0.102-linux-amd64.tar.gz\n`) }])
    expect(extractBinaryFromArchive(gzipSync(tar), 'lark-cli-1.0.102-linux-amd64.tar.gz', 'lark-cli')).toEqual(archiveBytes)
    expect(parseChecksumsText(`${'a'.repeat(64)}  lark-cli-1.0.102-linux-amd64.tar.gz\n`, 'lark-cli-1.0.102-linux-amd64.tar.gz')).toBe('a'.repeat(64))
    expect(() => parseChecksumsText('bad line', 'missing')).toThrow(/未找到/)
  })

  it('installBundled 复制内置二进制到自管目录并写入 active', async () => {
    const root = tempRoot()
    touchBinary(join(root, 'runtime', 'vendor', 'lark-cli', 'lark-cli.exe'), 'bundled-bytes')
    const spawn = fakeSpawn(versionHandler)
    const runner = makeRunner(root, spawn.spawn)
    const installed = await runner.installBundled()
    expect(installed.ok).toBe(true)
    expect(installed.copied).toBe(true)
    expect(installed.path).toBe(join(root, 'data', 'feishu', 'bin', '1.0.101', 'lark-cli.exe'))
    expect(existsSync(installed.path)).toBe(true)
    expect(readFileSync(installed.path, 'utf8')).toBe('bundled-bytes')
    const active = JSON.parse(readFileSync(join(root, 'data', 'feishu', 'bin', 'active.json'), 'utf8')) as { version: string }
    expect(active.version).toBe('1.0.101')
  })
})

/** 生成仅含普通文件的 ustar 归档，供 tar.gz 解析测试使用。 */
function makeTar(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const blocks: Uint8Array[] = []
  for (const file of files) {
    const header = new Uint8Array(512)
    const nameBytes = new TextEncoder().encode(file.name)
    header.set(nameBytes.subarray(0, 100), 0)
    header.set(new TextEncoder().encode('0000644\0'), 100)
    header.set(new TextEncoder().encode('0000000\0'), 108)
    header.set(new TextEncoder().encode('0000000\0'), 116)
    header.set(new TextEncoder().encode(`${file.data.byteLength.toString(8).padStart(11, '0')}\0`), 124)
    header.set(new TextEncoder().encode('00000000000\0'), 136)
    header.set(new TextEncoder().encode('        '), 148)
    header[156] = 0x30
    header.set(new TextEncoder().encode('ustar\0'), 257)
    header.set(new TextEncoder().encode('00'), 263)
    let checksum = 0
    for (const byte of header) checksum += byte
    header.set(new TextEncoder().encode(`${checksum.toString(8).padStart(6, '0')}\0 `), 148)
    blocks.push(header)
    blocks.push(file.data)
    const padding = (512 - (file.data.byteLength % 512)) % 512
    if (padding > 0) blocks.push(new Uint8Array(padding))
  }
  blocks.push(new Uint8Array(1024))
  const total = blocks.reduce((sum, block) => sum + block.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const block of blocks) {
    out.set(block, offset)
    offset += block.byteLength
  }
  return out
}
