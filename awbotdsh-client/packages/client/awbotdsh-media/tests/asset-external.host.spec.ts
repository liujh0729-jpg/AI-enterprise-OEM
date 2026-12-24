import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, PassThrough } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachExternalOrRollback, ExternalAttachError, signedLibrary, signEntryExternal } from '../src/assets/external.ts'
import { saveUploadStream } from '../src/assets/files.ts'
import { attachExternal, listLibrary, upsertEntry } from '../src/assets/library.ts'
import { assetChannelStatus } from '../src/media/asset-oss.ts'
import { defaultSettings } from '../src/settings.ts'

/** 注入台账写回失败：只包一层 attachExternal，其余台账函数保持真实实现。 */
const ledgerGate = vi.hoisted(() => ({ failWrites: 0 }))

vi.mock('../src/assets/library.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/assets/library.ts')>()
  return {
    ...actual,
    attachExternal: async (...args: Parameters<typeof actual.attachExternal>) => {
      if (ledgerGate.failWrites > 0) {
        ledgerGate.failWrites -= 1
        throw new Error('EIO: 注入的台账写入失败')
      }
      return actual.attachExternal(...args)
    },
  }
})

let workspace = ''
const savedEnv: Record<string, string | undefined> = {}
const ENV_KEYS = [
  'ALIYUN_OSS_ACCESS_KEY_ID',
  'ALIYUN_OSS_ACCESS_KEY_SECRET',
  'ALIYUN_OSS_SECURITY_TOKEN',
  'TENCENT_COS_SECRET_ID',
  'TENCENT_COS_SECRET_KEY',
  'TENCENT_COS_SESSION_TOKEN',
  'VOLC_TOS_ACCESS_KEY_ID',
  'VOLC_TOS_SECRET_ACCESS_KEY',
  'VOLC_TOS_SESSION_TOKEN',
]

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-external-'))
  ledgerGate.failWrites = 0
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    Reflect.deleteProperty(process.env, key)
  }
})

afterEach(async () => {
  vi.unstubAllGlobals()
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) Reflect.deleteProperty(process.env, key)
    else process.env[key] = savedEnv[key]
  }
  await rm(workspace, { recursive: true, force: true })
})

/** 最小 ctx：凭据服务不可用，通道凭据走环境变量回退；可选注入数字资产服务。 */
function fakeCtx(platformAssets?: {
  upload: (input: { path: string; filename?: string }) => Promise<{ id: number; url: string }>
  status?: () => Promise<{ storageReady: boolean; detail: string }>
}): Context {
  const services: Record<string, unknown> = {}
  if (platformAssets !== undefined) services.awbotdshPlatformAssets = platformAssets
  return {
    credentials: { resolve: async () => null },
    get: (name: string) => services[name],
    logger: { warn: () => undefined },
  } as unknown as Context
}

/** 数字资产服务：上传成功、存储就绪，资产 id 固定。 */
function platformCtx(): Context {
  return fakeCtx({
    upload: async () => ({ id: 11, url: 'https://cdn.example.com/11.png' }),
    status: async () => ({ storageReady: true, detail: '' }),
  })
}

function libraryFile(projectId: string): string {
  return join(workspace, projectId, 'assets', 'library.json')
}

const PRESIGNED_URL =
  'https://demo.oss-cn-hangzhou.aliyuncs.com/drama-assets/p1/a.png'
  + '?OSSAccessKeyId=AKID&Expires=1900000000&Signature=QUJDRA%3D%3D&security-token=TEMP-SECRET-TOKEN'

describe('资产台账外链稳定事实', () => {
  it('对象存储通道只落 key/通道/过期策略，预签名 URL 与临时令牌不写盘', async () => {
    await upsertEntry(workspace, 'p1', { name: 'a.png', relative: 'assets/uploads/a.png', kind: 'uploads' })
    const entry = await attachExternal(workspace, 'p1', 'assets/uploads/a.png', {
      url: PRESIGNED_URL,
      key: 'drama-assets/p1/a.png',
      channel: 'aliyun',
      ttl: 3600,
    })
    expect(entry?.externalUrl).toBeUndefined()
    expect(entry?.externalKey).toBe('drama-assets/p1/a.png')
    expect(entry?.externalChannel).toBe('aliyun')
    expect(entry?.externalUrlTtl).toBe(3600)

    const raw = await readFile(libraryFile('p1'), 'utf8')
    expect(raw).not.toContain('TEMP-SECRET-TOKEN')
    expect(raw).not.toContain('Signature=')
    expect(raw).not.toContain('aliyuncs.com')
  })

  it('平台数字资产外链是稳定地址，仍按原样保存', async () => {
    await upsertEntry(workspace, 'p1', { name: 'b.png', relative: 'assets/uploads/b.png', kind: 'uploads' })
    await attachExternal(workspace, 'p1', 'assets/uploads/b.png', {
      url: 'https://cdn.example.com/b.png',
      key: '9',
      channel: 'platform',
    })
    const entry = (await listLibrary(workspace, 'p1')).entries[0]
    expect(entry?.externalUrl).toBe('https://cdn.example.com/b.png')
    expect(entry?.externalKey).toBe('9')
  })

  it('旧台账里已存的预签名 URL 读取时清理并回写，返回值按 key 现签', async () => {
    await mkdir(join(workspace, 'p1', 'assets'), { recursive: true })
    await writeFile(libraryFile('p1'), JSON.stringify({
      entries: [{
        id: 'e1',
        name: 'a.png',
        relative: 'assets/uploads/a.png',
        kind: 'uploads',
        folderId: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        externalUrl: PRESIGNED_URL,
        externalKey: 'drama-assets/p1/a.png',
        externalChannel: 'aliyun',
      }],
      folders: [],
    }))
    process.env.ALIYUN_OSS_ACCESS_KEY_ID = 'AKID'
    process.env.ALIYUN_OSS_ACCESS_KEY_SECRET = 'SECRET'
    const settings = { ...defaultSettings(), assetChannel: 'aliyun' as const, aliyunOssBucket: 'demo' }

    const library = await listLibrary(workspace, 'p1')
    const stored = library.entries[0]
    expect(stored?.externalUrl).toBeUndefined()
    expect(stored?.externalKey).toBe('drama-assets/p1/a.png')

    const raw = await readFile(libraryFile('p1'), 'utf8')
    expect(raw).not.toContain('TEMP-SECRET-TOKEN')
    expect(raw).not.toContain('Signature=')

    const signed = await signedLibrary(fakeCtx(), settings, workspace, 'p1')
    const url = new URL(signed.entries[0]?.externalUrl ?? '')
    expect(url.host).toBe('demo.oss-cn-hangzhou.aliyuncs.com')
    expect(url.pathname).toBe('/drama-assets/p1/a.png')
    expect(url.searchParams.get('Signature')).toBeTruthy()

    const single = await signEntryExternal(fakeCtx(), settings, stored!)
    expect(single?.url).toContain('Signature=')
    expect(single?.expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000))
  })

  it('通道配置缺失时单条现签明确报错，而不是回退过期地址', async () => {
    const settings = { ...defaultSettings(), assetChannel: 'tos' as const, tosEnabled: true, tosBucket: 'demo' }
    await expect(signEntryExternal(fakeCtx(), settings, {
      id: 'e1',
      name: 'a.png',
      relative: 'assets/uploads/a.png',
      kind: 'uploads',
      folderId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      externalKey: 'drama/uploads/p1/a.png',
      externalChannel: 'tos',
    })).rejects.toThrow(/TOS|重新签名/)
  })
})

describe('外链失败回滚', () => {
  it('平台未就绪时上传失败：删除新文件与台账条目，错误可操作', async () => {
    const dir = join(workspace, 'p1', 'assets', 'uploads')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'x.png')
    await writeFile(file, 'bytes')
    const entry = await upsertEntry(workspace, 'p1', { name: 'x.png', relative: 'assets/uploads/x.png', kind: 'uploads' })
    const notReady: Context = fakeCtx({
      upload: async () => { throw new Error('不应调用上传') },
      status: async () => ({ storageReady: false, detail: '存储未配置' }),
    })

    await expect(attachExternalOrRollback({
      ctx: notReady,
      settings: defaultSettings(),
      workspaceDir: workspace,
      projectId: 'p1',
      entry,
      filePath: file,
      createdFile: true,
      createdEntry: true,
    })).rejects.toThrow(/存储未配置/)

    expect(await readdir(dir)).toEqual([])
    expect((await listLibrary(workspace, 'p1')).entries).toHaveLength(0)
  })

  it('外链成功时返回平台稳定地址，台账按平台通道保存', async () => {
    const dir = join(workspace, 'p1', 'assets', 'uploads')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'y.png')
    await writeFile(file, 'bytes')
    const entry = await upsertEntry(workspace, 'p1', { name: 'y.png', relative: 'assets/uploads/y.png', kind: 'uploads' })

    const result = await attachExternalOrRollback({
      ctx: platformCtx(),
      settings: defaultSettings(),
      workspaceDir: workspace,
      projectId: 'p1',
      entry,
      filePath: file,
      createdFile: true,
      createdEntry: true,
    })

    expect(result.external.channel).toBe('platform')
    expect(result.external.key).toBe('11')
    expect(result.entry.externalUrl).toBe('https://cdn.example.com/11.png')
    const raw = await readFile(libraryFile('p1'), 'utf8')
    expect(raw).not.toContain('Signature=')
  })
})

describe('外链失败补偿（对象已上传、台账写回失败）', () => {
  /** 断言失败并取回带补偿结果的错误；成功返回时直接让测试失败。 */
  async function attachExpectingFailure(input: Parameters<typeof attachExternalOrRollback>[0]): Promise<ExternalAttachError> {
    try {
      await attachExternalOrRollback(input)
    } catch (error) {
      if (error instanceof ExternalAttachError) return error
      throw error
    }
    throw new Error('预期外链写回失败，但调用成功了')
  }

  /** 平台服务已就绪的上传夹具：对象 key 就是平台资产 id。 */
  async function aliyunFixture(name: string): Promise<{ file: string; settings: ReturnType<typeof defaultSettings> }> {
    const dir = join(workspace, 'p1', 'assets', 'uploads')
    await mkdir(dir, { recursive: true })
    const file = join(dir, name)
    await writeFile(file, 'bytes')
    return { file, settings: defaultSettings() }
  }

  it('本次新建条目的台账写回失败：删除条目与文件，并如实报告 removed', async () => {
    const { file, settings } = await aliyunFixture('x.png')
    const entry = await upsertEntry(workspace, 'p1', { name: 'x.png', relative: 'assets/uploads/x.png', kind: 'uploads' })
    ledgerGate.failWrites = 1 // 只让第一次写回失败；回滚必须成功

    const error = await attachExpectingFailure({
      ctx: platformCtx(),
      settings,
      workspaceDir: workspace,
      projectId: 'p1',
      entry,
      filePath: file,
      createdFile: true,
      createdEntry: true,
    })

    expect(error.compensation).toBe('removed')
    expect(error.external?.key).toBe('11')
    expect(await readdir(join(workspace, 'p1', 'assets', 'uploads'))).toEqual([])
    expect((await listLibrary(workspace, 'p1')).entries).toEqual([])
  })

  it('既有条目的台账写回失败：保留 key 并标 pending，不落 URL', async () => {
    const { file, settings } = await aliyunFixture('y.png')
    await upsertEntry(workspace, 'p1', { name: 'y.png', relative: 'assets/uploads/y.png', kind: 'uploads' })
    const entry = (await listLibrary(workspace, 'p1')).entries[0]!
    ledgerGate.failWrites = 1 // 只让第一次写回失败；pending 标记必须成功

    const error = await attachExpectingFailure({
      ctx: platformCtx(),
      settings,
      workspaceDir: workspace,
      projectId: 'p1',
      entry,
      filePath: file,
    })

    expect(error.compensation).toBe('pending')
    const pending = error.pendingEntry
    expect(pending?.externalPending).toBe(true)
    expect(pending?.externalKey).toBe('11')
    const raw = await readFile(libraryFile('p1'), 'utf8')
    expect(raw).toMatch(/"externalPending":\s*true/)
    expect(raw).not.toContain('Signature=')
    expect(raw).not.toContain('externalUrl')
  })

  it('重试 pending 的旧对象存储条目幂等：只补写台账、不重复上传，也不产生重复行', async () => {
    const { file } = await aliyunFixture('z.png')
    await upsertEntry(workspace, 'p1', { name: 'z.png', relative: 'assets/uploads/z.png', kind: 'uploads' })
    // 旧台账遗留：预签名通道的 pending 行只存 key，可重新签名即可完成，无需再上传。
    await attachExternal(workspace, 'p1', 'assets/uploads/z.png', {
      key: 'drama-assets/p1/hash.png',
      channel: 'aliyun',
      pending: true,
    })
    const pending = (await listLibrary(workspace, 'p1')).entries[0]!
    process.env.ALIYUN_OSS_ACCESS_KEY_ID = 'AKID'
    process.env.ALIYUN_OSS_ACCESS_KEY_SECRET = 'SECRET'
    const fetchMock = vi.fn(async () => new Response('', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const settings = { ...defaultSettings(), assetChannel: 'aliyun' as const, aliyunOssBucket: 'demo' }

    const retried = await attachExternalOrRollback({
      ctx: fakeCtx(),
      settings,
      workspaceDir: workspace,
      projectId: 'p1',
      entry: pending,
      filePath: file,
    })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(retried.entry.externalPending).toBeUndefined()
    expect(retried.entry.externalKey).toBe(pending.externalKey)
    expect((await listLibrary(workspace, 'p1')).entries).toHaveLength(1)
  })

  it('正常成功保留条目，不做任何回滚', async () => {
    const { file, settings } = await aliyunFixture('w.png')
    await upsertEntry(workspace, 'p1', { name: 'w.png', relative: 'assets/uploads/w.png', kind: 'uploads' })
    const entry = (await listLibrary(workspace, 'p1')).entries[0]!

    const result = await attachExternalOrRollback({
      ctx: platformCtx(),
      settings,
      workspaceDir: workspace,
      projectId: 'p1',
      entry,
      filePath: file,
    })

    expect(result.entry.externalPending).toBeUndefined()
    expect(result.entry.externalKey).toBe('11')
    expect(await readdir(join(workspace, 'p1', 'assets', 'uploads'))).toEqual(['w.png'])
    expect((await listLibrary(workspace, 'p1')).entries).toHaveLength(1)
  })
})

describe('本地通道公开可达性', () => {
  const statusOf = (assetPublicBaseUrl: string): Promise<Record<string, unknown>> =>
    assetChannelStatus(fakeCtx(), { ...defaultSettings(), assetChannel: 'local', assetPublicBaseUrl })

  it('没有公开地址时状态为未就绪并给出明确指引', async () => {
    const missing = await statusOf('')
    expect(missing.ready).toBe(false)
    expect(String(missing.detail)).toContain('IPv6 直连缺少公开地址')
  })

  it('合法 IPv6 / 域名地址时状态就绪，detail 明确已配置', async () => {
    for (const address of ['http://[::1]:3080', 'http://[240e::1]:3080/', 'https://assets.example.com']) {
      const configured = await statusOf(address)
      expect(configured.ready, address).toBe(true)
      expect(String(configured.detail), address).toContain('IPv6 直连已配置')
    }
  })

  it('地址非法时状态为未就绪，detail 指出地址无效而不是已配置', async () => {
    const invalid = await statusOf('http://240e::1:3080')
    expect(invalid.ready).toBe(false)
    expect(String(invalid.detail)).toContain('IPv6 直连地址无效')
    expect(String(invalid.detail)).not.toContain('已配置')
    // 原始值仍回显，方便用户看到自己填了什么并修正。
    expect(invalid.publicBaseUrl).toBe('http://240e::1:3080')
  })
})

describe('上传流失败清理', () => {
  it('请求中断时删除半成品文件', async () => {
    const dir = join(workspace, 'uploads')
    const interrupted = Readable.from((async function* () {
      yield Buffer.from('partial')
      throw new Error('ECONNRESET')
    })())
    await expect(saveUploadStream(
      interrupted as unknown as IncomingMessage,
      dir,
      'assets/uploads',
      'broken.png',
      1024,
    )).rejects.toThrow()
    expect(await readdir(dir)).toEqual([])
  })

  it('请求连接中断（destroy）时删除半成品文件', async () => {
    const dir = join(workspace, 'uploads')
    const req = new PassThrough()
    const pending = saveUploadStream(
      req as unknown as IncomingMessage,
      dir,
      'assets/uploads',
      'aborted.png',
      1024,
    )
    req.write(Buffer.from('partial'))
    await new Promise(resolve => setTimeout(resolve, 10))
    req.destroy(new Error('aborted'))
    await expect(pending).rejects.toThrow()
    expect(await readdir(dir)).toEqual([])
  })

  it('超出大小上限时删除半成品文件', async () => {
    const dir = join(workspace, 'uploads')
    const oversized = Readable.from((async function* () {
      yield Buffer.alloc(64)
      yield Buffer.alloc(64)
    })())
    await expect(saveUploadStream(
      oversized as unknown as IncomingMessage,
      dir,
      'assets/uploads',
      'big.png',
      100,
    )).rejects.toThrow(/超过/)
    expect(await readdir(dir)).toEqual([])
  })

  it('完整上传保留文件并返回相对路径', async () => {
    const dir = join(workspace, 'uploads')
    const body = Readable.from((async function* () {
      yield Buffer.from('ok')
    })())
    const saved = await saveUploadStream(
      body as unknown as IncomingMessage,
      dir,
      'assets/uploads',
      'good.png',
      1024,
    )
    expect(saved.bytes).toBe(2)
    expect(saved.relative).toMatch(/^assets\/uploads\/[0-9a-f-]+\.png$/)
    expect(await readdir(dir)).toHaveLength(1)
  })

  it('超出大小上限时按 MB 口径报错并清理半成品（1MB 上限）', async () => {
    const dir = join(workspace, 'uploads')
    const oversized = Readable.from((async function* () {
      yield Buffer.alloc(600 * 1024)
      yield Buffer.alloc(600 * 1024)
    })())
    await expect(saveUploadStream(
      oversized as unknown as IncomingMessage,
      dir,
      'assets/uploads',
      'huge.mp4',
      1024 * 1024,
    )).rejects.toThrow('上传文件超过 1MB')
    expect(await readdir(dir)).toEqual([])
  })

  it('formatUploadLimit：1024MB 及以上显示 GB，其它显示 MB', async () => {
    const { formatUploadLimit } = await import('../src/assets/files.ts')
    expect(formatUploadLimit(1024 * 1024 * 1024)).toBe('1GB')
    expect(formatUploadLimit(2 * 1024 * 1024 * 1024)).toBe('2GB')
    expect(formatUploadLimit(100 * 1024 * 1024)).toBe('100MB')
    expect(formatUploadLimit(100)).toBe('0MB')
  })
})
