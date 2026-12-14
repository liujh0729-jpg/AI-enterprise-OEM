import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, PassThrough } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attachExternalOrRollback, signedLibrary, signEntryExternal } from '../src/assets/external.ts'
import { saveUploadStream } from '../src/assets/files.ts'
import { attachExternal, listLibrary, upsertEntry } from '../src/assets/library.ts'
import { assetChannelStatus } from '../src/media/asset-oss.ts'
import { defaultSettings } from '../src/settings.ts'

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

/** 最小 ctx：凭据服务不可用，通道凭据走环境变量回退。 */
function fakeCtx(): Context {
  return {
    credentials: { resolve: async () => null },
    get: () => undefined,
  } as unknown as Context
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
  it('上传成功后写台账；外链失败时删除新文件与台账条目', async () => {
    const dir = join(workspace, 'p1', 'assets', 'uploads')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'x.png')
    await writeFile(file, 'bytes')
    const entry = await upsertEntry(workspace, 'p1', { name: 'x.png', relative: 'assets/uploads/x.png', kind: 'uploads' })
    // TOS 已启用但缺少 AK/SK：上传在读取凭据后立即失败，不触网。
    const settings = { ...defaultSettings(), assetChannel: 'tos' as const, tosEnabled: true, tosBucket: 'demo' }

    await expect(attachExternalOrRollback({
      ctx: fakeCtx(),
      settings,
      workspaceDir: workspace,
      projectId: 'p1',
      entry,
      filePath: file,
      createdFile: true,
      createdEntry: true,
    })).rejects.toThrow(/TOS/)

    expect(await readdir(dir)).toEqual([])
    expect((await listLibrary(workspace, 'p1')).entries).toHaveLength(0)
  })

  it('外链成功时返回现签 URL，台账仍不落 URL', async () => {
    process.env.ALIYUN_OSS_ACCESS_KEY_ID = 'AKID'
    process.env.ALIYUN_OSS_ACCESS_KEY_SECRET = 'SECRET'
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
    const dir = join(workspace, 'p1', 'assets', 'uploads')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'y.png')
    await writeFile(file, 'bytes')
    const entry = await upsertEntry(workspace, 'p1', { name: 'y.png', relative: 'assets/uploads/y.png', kind: 'uploads' })
    const settings = { ...defaultSettings(), assetChannel: 'aliyun' as const, aliyunOssBucket: 'demo' }

    const result = await attachExternalOrRollback({
      ctx: fakeCtx(),
      settings,
      workspaceDir: workspace,
      projectId: 'p1',
      entry,
      filePath: file,
      createdFile: true,
      createdEntry: true,
    })

    expect(result.external.channel).toBe('aliyun')
    expect(result.external.url).toContain('Signature=')
    expect(result.entry.externalUrl).toBeUndefined()
    expect(result.entry.externalKey).toBe('drama-assets/p1/assets/uploads/y.png')
    const raw = await readFile(libraryFile('p1'), 'utf8')
    expect(raw).not.toContain('Signature=')
  })
})

describe('本地通道公开可达性', () => {
  it('没有公开地址时状态为未就绪并给出明确指引', async () => {
    const missing = await assetChannelStatus(fakeCtx(), { ...defaultSettings(), assetChannel: 'local', assetPublicBaseUrl: '' })
    expect(missing.ready).toBe(false)
    expect(String(missing.detail)).toContain('公开地址')

    const configured = await assetChannelStatus(fakeCtx(), {
      ...defaultSettings(),
      assetChannel: 'local',
      assetPublicBaseUrl: 'http://[::1]:3080',
    })
    expect(configured.ready).toBe(true)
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
})
