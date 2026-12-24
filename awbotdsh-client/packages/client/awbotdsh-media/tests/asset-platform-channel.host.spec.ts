/**
 * 数字资产管理是资产主通道。
 *
 * 判定来源只有平台数字资产服务（`awbotdshPlatformAssets`）本身：
 * - 服务存在且就绪：上传只调平台接口，台账只存稳定事实（资产 id / 稳定地址）；
 * - 服务存在但未就绪：抛出带 detail 的可操作错误，不回退本地 OSS 字段；
 * - 服务缺失（未启用 api-link）：明确提示启用插件；
 * - 旧对象存储条目仍可读：签名器不可用时给出可操作提示，platform 条目照常读取。
 */
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssetService } from '../src/app/asset-service.ts'
import type { DramaDeps } from '../src/app/deps.ts'
import { attachExternalOrRollback, signedLibrary } from '../src/assets/external.ts'
import { attachExternal, listLibrary, removeEntry, upsertEntry } from '../src/assets/library.ts'
import { JobProjects } from '../src/jobs-adapters.ts'
import {
  assetChannelStatus,
  DIGITAL_ASSETS_UNAVAILABLE,
  uploadAssetExternal,
} from '../src/media/asset-oss.ts'
import { defaultSettings } from '../src/settings.ts'
import { createProject, projectDir } from '../src/store.ts'
import type { DramaSettings } from '../src/types.ts'

let workspace = ''
const ENV_KEYS = ['ALIYUN_OSS_ACCESS_KEY_ID', 'ALIYUN_OSS_ACCESS_KEY_SECRET', 'ALIYUN_OSS_SECURITY_TOKEN']
const savedEnv: Record<string, string | undefined> = {}

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-platform-assets-'))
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

interface UploadCall { path: string; filename?: string }

/** 平台服务的最小形状：上传与状态探测。 */
interface FakePlatform {
  upload: (input: { path: string; filename?: string }) => Promise<{ id: number; url: string }>
  status?: () => Promise<{ storageReady: boolean; detail: string }>
}

/** 最小平台服务：记录上传调用，可配置就绪状态与失败。 */
function platform(options: {
  ready?: boolean
  detail?: string
  calls?: UploadCall[]
  fail?: Error
} = {}): FakePlatform {
  const calls = options.calls ?? []
  return {
    upload: async (input) => {
      calls.push(input)
      if (options.fail !== undefined) throw options.fail
      return { id: 7, url: 'https://cdn.example.com/digital/7.png' }
    },
    status: async () => ({ storageReady: options.ready ?? true, detail: options.detail ?? '' }),
  }
}

function deps(settings: Partial<DramaSettings>, services: Record<string, unknown> = {}): DramaDeps {
  const current = { ...defaultSettings(), workspaceDir: workspace, ...settings }
  return {
    ctx: { get: (name: string) => services[name] } as unknown as Context,
    jobs: null,
    jobProjects: new JobProjects(),
    llm: {} as DramaDeps['llm'],
    toolbox: {} as DramaDeps['toolbox'],
    currentSettings: () => current,
    replaceSettings: () => undefined,
    host: {
      mediaFilePath: async (projectId: string, relative: string) => join(projectDir(workspace, projectId), relative),
    } as unknown as DramaDeps['host'],
  }
}

/** 只读 ctx：没有平台服务，凭据服务不可用。 */
function bareCtx(logger?: { warn: (line: string) => void }): Context {
  return {
    credentials: { resolve: async () => null },
    get: () => undefined,
    logger: logger ?? { warn: () => undefined },
  } as unknown as Context
}

function body(text: string): IncomingMessage {
  return Readable.from([Buffer.from(text)]) as unknown as IncomingMessage
}

async function project(): Promise<string> {
  const created = await createProject(workspace, { id: 'p1', title: '平台资产', source: '', aspectRatio: '16:9', targetEpisodes: 1, targetBeats: 1 })
  return created.id
}

function ledgerFile(projectId = 'p1'): string {
  return join(workspace, projectId, 'assets', 'library.json')
}

describe('资产通道：数字资产管理是唯一入口', () => {
  it('服务就绪时上传只调平台接口，台账只存稳定事实', async () => {
    await project()
    const calls: UploadCall[] = []
    const service = new AssetService(deps({}, { awbotdshPlatformAssets: platform({ calls }) }))
    const result = await service.uploadAsset(body('cloud-bytes'), 'p1', 'b.png', '')
    expect(result.channel).toBe('platform')
    expect(calls).toHaveLength(1)
    const entry = (await listLibrary(workspace, 'p1')).entries[0]
    expect(entry?.externalChannel).toBe('platform')
    expect(entry?.externalKey).toBe('7')
    expect(entry?.externalUrl).toBe('https://cdn.example.com/digital/7.png')
    // 稳定地址之外不落任何签名参数。
    const raw = await readFile(ledgerFile(), 'utf8')
    expect(raw).not.toContain('Signature=')
    expect(raw).not.toContain('security-token')
    expect(raw).not.toContain('OSSAccessKeyId')
  })

  it('服务未就绪时抛出带 detail 的可操作错误，不上传也不留台账条目', async () => {
    await project()
    const calls: UploadCall[] = []
    const service = new AssetService(deps({}, {
      awbotdshPlatformAssets: platform({ ready: false, detail: '存储未配置', calls }),
    }))
    await expect(service.uploadAsset(body('bytes'), 'p1', 'c.png', ''))
      .rejects.toThrow(/存储未配置.*设置 → 应用设置 → 数字资产/)
    expect(calls).toEqual([])
    expect((await listLibrary(workspace, 'p1')).entries).toEqual([])
    expect(await readdir(join(workspace, 'p1', 'assets', 'uploads')).catch(() => [])).toEqual([])
  })

  it('服务缺失时外链上传明确提示启用 awbotdsh-api-link', async () => {
    const dir = join(workspace, 'gen')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'd.png')
    await writeFile(file, 'bytes')
    await expect(uploadAssetExternal(bareCtx(), { filePath: file, projectId: 'p1', relative: 'gen/d.png' }))
      .rejects.toThrow(DIGITAL_ASSETS_UNAVAILABLE)
  })

  it('不再回退对象存储字段：通道指向 aliyun 且凭据齐备时仍只认平台服务', async () => {
    process.env.ALIYUN_OSS_ACCESS_KEY_ID = 'AKID'
    process.env.ALIYUN_OSS_ACCESS_KEY_SECRET = 'SECRET'
    const fetchMock = vi.fn(async () => new Response('', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const dir = join(workspace, 'gen')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'shot.png')
    await writeFile(file, 'bytes')
    const settings = { ...defaultSettings(), assetChannel: 'aliyun' as const, aliyunOssBucket: 'demo' }

    await expect(uploadAssetExternal(bareCtx(), { filePath: file, projectId: 'p1', relative: 'gen/shot.png' }))
      .rejects.toThrow(DIGITAL_ASSETS_UNAVAILABLE)
    expect(fetchMock).not.toHaveBeenCalled()
    void settings
  })

  it('上传源仍被限制在项目目录内', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'drama-outside-'))
    try {
      const file = join(outside, 'secret.txt')
      await writeFile(file, 'secret')
      const ctx = {
        credentials: { resolve: async () => null },
        get: () => platform(),
      } as unknown as Context
      await expect(uploadAssetExternal(ctx, {
        filePath: file,
        projectId: 'p1',
        relative: 'secret.txt',
        rootDir: join(workspace, 'p1'),
      })).rejects.toThrow(/越界/)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('资产通道状态在服务存在时报告 platform 及其就绪状态，OSS 字段只回显未使用', async () => {
    const service = new AssetService(deps({}, { awbotdshPlatformAssets: platform({ ready: false, detail: '未登录' }) }))
    const status = await service.assetChannel()
    expect(status.channel).toBe('platform')
    expect(status.ready).toBe(false)
    expect(String(status.detail)).toContain('未登录')
    expect((status.aliyun as { unused?: boolean }).unused).toBe(true)
    expect(String((status.aliyun as { note?: string }).note)).toContain('未使用（数字资产管理优先）')
  })

  it('服务缺失时通道状态不回显对象存储为生效来源', async () => {
    const settings = { ...defaultSettings(), assetChannel: 'tos' as const, tosEnabled: true, tosBucket: 'demo' }
    const status = await assetChannelStatus(bareCtx(), settings)
    expect(status.channel).toBe('local')
    expect(status.ready).toBe(false)
    expect(String(status.detail)).toContain('awbotdsh-api-link')
    expect((status.tos as { unused?: boolean }).unused).toBe(true)
  })
})

describe('旧外链条目读取', () => {
  it('签名器不可用时列表保留条目并记警告，单条读取给出可操作提示', async () => {
    await project()
    await upsertEntry(workspace, 'p1', { name: 'a.png', relative: 'assets/uploads/a.png', kind: 'uploads' })
    await attachExternal(workspace, 'p1', 'assets/uploads/a.png', {
      key: 'drama-assets/p1/a.png',
      channel: 'aliyun',
      ttl: 3600,
    })
    const warnings: string[] = []
    const library = await signedLibrary(bareCtx({ warn: line => { warnings.push(line) } }), defaultSettings(), workspace, 'p1')
    expect(library.entries).toHaveLength(1)
    expect(library.entries[0]?.externalUrl).toBeUndefined()
    expect(warnings.join('')).toContain('aliyun')

    const { signEntryExternal } = await import('../src/assets/external.ts')
    await expect(signEntryExternal(bareCtx(), defaultSettings(), library.entries[0]!))
      .rejects.toThrow(/签名器不可用.*资产外链/)
  })

  it('platform 条目仍可读：稳定地址原样保留，不需要签名器', async () => {
    await project()
    await upsertEntry(workspace, 'p1', { name: 'b.png', relative: 'assets/uploads/b.png', kind: 'uploads' })
    await attachExternal(workspace, 'p1', 'assets/uploads/b.png', {
      url: 'https://cdn.example.com/b.png',
      key: '9',
      channel: 'platform',
    })
    const library = await signedLibrary(bareCtx(), defaultSettings(), workspace, 'p1')
    expect(library.entries[0]?.externalUrl).toBe('https://cdn.example.com/b.png')
  })
})

describe('上传与台账的一致性', () => {
  it('平台上传失败时不留下空条目', async () => {
    await project()
    const service = new AssetService(deps({}, { awbotdshPlatformAssets: platform({ fail: new Error('网络失败') }) }))
    await expect(service.uploadAsset(body('bytes'), 'p1', 'c.png', '')).rejects.toThrow(/网络失败/)
    expect((await listLibrary(workspace, 'p1')).entries).toEqual([])
    expect(await readdir(join(workspace, 'p1', 'assets', 'uploads')).catch(() => [])).toEqual([])
  })

  it('上传成功后台账写回失败：不留空条目，既有文件不误删', async () => {
    await project()
    const entry = await upsertEntry(workspace, 'p1', { name: 'lost.png', relative: 'assets/uploads/lost.png', kind: 'uploads' })
    const dir = join(workspace, 'p1', 'assets', 'uploads')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'lost.png')
    await writeFile(file, 'bytes')
    // 平台上传成功，但在上传期间条目被并发删除：写回时找不到条目。
    const ctx = {
      get: () => ({
        upload: async () => {
          await removeEntry(workspace, 'p1', entry.id, { deleteFile: false })
          return { id: 9, url: 'https://cdn.example.com/9.png' }
        },
        status: async () => ({ storageReady: true, detail: '' }),
      }),
    } as unknown as Context

    await expect(attachExternalOrRollback({
      ctx,
      settings: defaultSettings(),
      workspaceDir: workspace,
      projectId: 'p1',
      entry,
      filePath: file,
    })).rejects.toThrow(/台账里已没有/)

    expect((await listLibrary(workspace, 'p1')).entries).toEqual([])
    // 本次没有新建文件：既有文件保留。
    expect(await readdir(dir)).toEqual(['lost.png'])
  })

  it('pending 条目只保留 key，不落 URL，读取时不签名', async () => {
    await project()
    await upsertEntry(workspace, 'p1', { name: 'd.png', relative: 'assets/uploads/d.png', kind: 'uploads' })
    await attachExternal(workspace, 'p1', 'assets/uploads/d.png', {
      key: 'drama-assets/p1/hash.png',
      channel: 'aliyun',
      pending: true,
    })
    const raw = await readFile(ledgerFile(), 'utf8')
    expect(raw).toMatch(/"externalPending":\s*true/)
    expect(raw).not.toContain('externalUrl')
    const entry = (await listLibrary(workspace, 'p1')).entries[0]
    expect(entry?.externalKey).toBe('drama-assets/p1/hash.png')
    expect(entry?.externalUrl).toBeUndefined()

    const signed = await signedLibrary(bareCtx(), defaultSettings(), workspace, 'p1')
    expect(signed.entries[0]?.externalUrl).toBeUndefined()

    // 重试成功写回后清除 pending 标记。
    await attachExternal(workspace, 'p1', 'assets/uploads/d.png', {
      key: 'drama-assets/p1/hash.png',
      channel: 'aliyun',
      ttl: 3600,
    })
    expect((await listLibrary(workspace, 'p1')).entries[0]?.externalPending).toBeUndefined()
  })
})

describe('资产通道保存：IPv6 直连不只是前端开关', () => {
  /** 记录 updateSettings 的补丁；getSettings 返回最后一次写入后的设置。 */
  function saveDeps(initial: Partial<DramaSettings> = {}) {
    let current = { ...defaultSettings(), workspaceDir: workspace, ...initial }
    const patches: Array<Partial<DramaSettings>> = []
    const base = deps(initial)
    const host = {
      ...base.host,
      getSettings: () => current,
      updateSettings: async (patch: Partial<DramaSettings>) => {
        patches.push(patch)
        current = { ...current, ...patch }
        return current
      },
    } as unknown as DramaDeps['host']
    return { service: new AssetService({ ...base, host, currentSettings: () => current }), patches }
  }

  it('合法 IPv6 地址规范化后保存（去掉末尾斜杠）', async () => {
    const { service, patches } = saveDeps()
    await service.saveAssetChannel({ assetChannel: 'local', assetPublicBaseUrl: ' http://[240e::1]:3080/ ' })
    expect(patches).toEqual([{ assetChannel: 'local', assetPublicBaseUrl: 'http://[240e::1]:3080' }])
  })

  it('域名地址原样保存（https、无末尾斜杠）', async () => {
    const { service, patches } = saveDeps()
    await service.saveAssetChannel({ assetChannel: 'local', assetPublicBaseUrl: 'https://assets.example.com/' })
    expect(patches).toEqual([{ assetChannel: 'local', assetPublicBaseUrl: 'https://assets.example.com' }])
  })

  it('空地址表示关闭直连：允许保存为空', async () => {
    const { service, patches } = saveDeps({ assetPublicBaseUrl: 'http://[240e::1]:3080' })
    const result = await service.saveAssetChannel({ assetChannel: 'local', assetPublicBaseUrl: '' })
    expect(patches).toEqual([{ assetChannel: 'local', assetPublicBaseUrl: '' }])
    expect((result.channel as Record<string, unknown>).ready).toBe(false)
  })

  it('非法地址给出可操作错误，且不写任何设置', async () => {
    const { service, patches } = saveDeps({ assetPublicBaseUrl: 'http://[240e::1]:3080' })
    // 漏方括号的 IPv6：错误里点名正确写法。
    await expect(service.saveAssetChannel({ assetChannel: 'local', assetPublicBaseUrl: 'http://240e::1:3080' }))
      .rejects.toThrow(/IPv6 地址需写成 http:\/\/\[地址\]:端口/)
    for (const bad of ['example.com', 'ftp://example.com', 'http://example.com?a=1', 'http://example.com#x', 'http://user:pass@example.com']) {
      await expect(service.saveAssetChannel({ assetChannel: 'local', assetPublicBaseUrl: bad }), bad).rejects.toThrow(/格式无效/)
    }
    expect(patches).toEqual([])
  })
})

describe('本地参考素材：没有公网地址也能先保存和引用', () => {
  const noPublic = { assetChannel: 'local' as const, assetPublicBaseUrl: '' }

  it('上传参考文件在本地通道没有公开地址时成功，并返回项目内媒体地址', async () => {
    await project()
    const service = new AssetService(deps(noPublic))
    const result = await service.uploadReference(body('ref-bytes'), 'p1', 'ref.png')
    expect(result.channel).toBe('local')
    expect(String(result.url)).toMatch(/^\/drama-media\/p1\/references\//)
    expect((await listLibrary(workspace, 'p1')).entries.map(entry => entry.kind)).toEqual(['references'])
  })

  it('assetLink 带 allowLocal：没有平台也没有公开地址时返回项目内媒体地址，不报错', async () => {
    await project()
    const relative = 'references/local.png'
    await mkdir(join(workspace, 'p1', 'references'), { recursive: true })
    await writeFile(join(workspace, 'p1', relative), 'bytes')
    const service = new AssetService(deps(noPublic))
    const result = await service.assetLink({ projectId: 'p1', relative, name: 'local.png', allowLocal: true })
    expect(result.channel).toBe('local')
    expect(result.url).toBe('/drama-media/p1/references/local.png')
  })

  it('assetLink 不带 allowLocal（复制外链用途）仍明确报缺公开地址，并回滚新建条目', async () => {
    await project()
    const relative = 'references/local.png'
    await mkdir(join(workspace, 'p1', 'references'), { recursive: true })
    await writeFile(join(workspace, 'p1', relative), 'bytes')
    const service = new AssetService(deps(noPublic))
    await expect(service.assetLink({ projectId: 'p1', relative, name: 'local.png' }))
      .rejects.toThrow('本地直连缺少可用的公开地址：请在「设置 → 创作 → 数字资产」配置 OSS 或启动云端数字资产管理')
    expect((await listLibrary(workspace, 'p1')).entries).toEqual([])
  })

  it('assetLink 有公开直连地址时仍返回公网可访问的本地外链', async () => {
    await project()
    const relative = 'references/local.png'
    await mkdir(join(workspace, 'p1', 'references'), { recursive: true })
    await writeFile(join(workspace, 'p1', relative), 'bytes')
    const service = new AssetService(deps({ assetChannel: 'local', assetPublicBaseUrl: 'http://[240e::1]:3080' }))
    const result = await service.assetLink({ projectId: 'p1', relative, name: 'local.png', allowLocal: true })
    expect(String(result.url).startsWith('http://[240e::1]:3080/drama-asset/')).toBe(true)
  })
})
