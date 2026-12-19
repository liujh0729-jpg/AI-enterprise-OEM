/**
 * 本地根目录与数字资产服务的编排断言：
 * 单一根目录扫描与迁移、路径越界防护、来源查看与切换保留旧配置、
 * OSS 保存与平台来源切换、P2P 开通门禁与下载落盘位置。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { assetTypeOf, LocalAssetService, normalizeRoot, rootLabel } from '../src/assets/local.ts'
import { AssetsService } from '../src/assets/service.ts'
import type { DigitalAssetsConfig, P2PAssetOps, PlatformAssetOps } from '../src/assets/service.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'assets-local-'))
  dirs.push(dir)
  return dir
}

/** 一个不依赖真实 cordis 的最小 Context：只实现 assets 服务用到的 get。 */
function fakeCtx(credentials?: { set: (ref: unknown, value: string) => Promise<void> }): Context {
  const store = new Map<string, unknown>()
  if (credentials) store.set('credentials', credentials)
  return { get: (name: string) => store.get(name) } as unknown as Context
}

function fakePlatform(ready = true): PlatformAssetOps & { removed: number[]; uploaded: string[] } {
  const removed: number[] = []
  const uploaded: string[] = []
  return {
    removed,
    uploaded,
    ready: () => ready,
    upload: async (input) => { uploaded.push(input.path); return { id: 1, url: 'https://platform/1.png' } },
    list: async () => ({ list: [{ id: 1, name: 'a.png' }], total: 1 }),
    remove: async (id) => { removed.push(id) },
  }
}

function fakeP2P(
  overrides: Partial<P2PAssetOps> = {},
): P2PAssetOps & { downloads: Array<{ sha: string; destination: string }>; published: string[] } {
  const downloads: Array<{ sha: string; destination: string }> = []
  const published: string[] = []
  return {
    downloads,
    published,
    node: () => ({ peerId: 'peer-1', peers: 3 }),
    search: async keyword => keyword === '没有' ? [] : [{ fileSha256: 'a'.repeat(64), name: `${keyword}.mp4`, version: 1, size: 8, endpoint: 'http://[2001:db8::9]:47654', publisher: 'peer-2', expiresAt: Date.now() + 60_000, matched: 1 }],
    find: async fileSha256 => [{ endpoint: 'http://[2001:db8::9]:47654', publisher: 'peer-2', name: '片子.mp4', version: 1, size: 8, fileSha256 }],
    download: async (hit, destination) => { downloads.push({ sha: hit.fileSha256, destination }); return { ok: true, bytes: 8, name: '片子.mp4' } },
    publish: async (input) => { published.push(input.name); return { fileSha256: 'b'.repeat(64), version: 1 } },
    ...overrides,
  }
}

/** 测试用的设置读写面：保留当前配置并记录每次写入。 */
interface FakeSettings {
  config: DigitalAssetsConfig
  writes: Array<{ path: readonly string[]; value: unknown }>
  read: () => DigitalAssetsConfig
  write: (path: readonly string[], value: unknown) => Promise<void>
}

function reader(initial: DigitalAssetsConfig): FakeSettings {
  const holder = { config: initial, writes: [] as Array<{ path: readonly string[]; value: unknown }> }
  return {
    ...holder,
    read: () => holder.config,
    write: async (path, value) => { holder.writes.push({ path, value }) },
  }
}

function config(over: Partial<DigitalAssetsConfig> = {}): DigitalAssetsConfig {
  return { localRoot: '', p2pEnabled: false, cloudSource: 'platform', oss: {}, ...over }
}

describe('本地资产扫描', () => {
  it('递归列出文件与目录，并按扩展名归类', async () => {
    const root = tempDir()
    mkdirSync(join(root, 'nested'))
    writeFileSync(join(root, 'a.png'), 'x')
    writeFileSync(join(root, 'nested', 'b.mp4'), 'x')
    writeFileSync(join(root, 'nested', 'c.md'), 'x')
    mkdirSync(join(root, 'node_modules'))
    writeFileSync(join(root, 'node_modules', 'skip.js'), 'x')
    const service = new LocalAssetService()
    service.setRoot(root)
    const items = await service.list()
    expect(items.filter(item => item.kind === 'file').map(item => item.rel).sort()).toEqual(['a.png', 'nested/b.mp4', 'nested/c.md'])
    expect(items.find(item => item.name === 'a.png')?.type).toBe('image')
    expect(items.find(item => item.name === 'b.mp4')?.type).toBe('video')
    expect(items.some(item => item.rel.startsWith('node_modules'))).toBe(false)
    expect(service.getRoot()).toBe(normalizeRoot(root))
    service.dispose()
  })

  it('未设置根目录时列表为空且检查为 null；非法路径清空，不可读目录给出原因', async () => {
    const root = tempDir()
    const service = new LocalAssetService()
    expect(service.getRoot()).toBe('')
    expect(await service.checkRoot()).toBeNull()
    expect(await service.list()).toEqual([])
    expect(service.setRoot('relative/path')).toBe('')
    service.setRoot(join(root, 'missing'))
    expect((await service.checkRoot())?.ok).toBe(false)
    service.dispose()
  })

  it('扩展名与根目录标签', () => {
    expect(assetTypeOf('x.flac')).toBe('audio')
    expect(assetTypeOf('x.pdf')).toBe('document')
    expect(assetTypeOf('x.bin')).toBe('file')
    expect(rootLabel(join('home', 'pics'))).toBe('pics')
  })
})

describe('数字资产服务', () => {
  it('拒绝读写本地根目录之外的文件', async () => {
    const root = tempDir()
    const service = new AssetsService(fakeCtx(), reader(config({ localRoot: root })), fakePlatform())
    service.init()
    await expect(service.readLocal({ path: join(root, '..', 'escape.txt') })).rejects.toThrow('不在本地根文件夹内')
    await expect(service.readLocal({ rel: '../escape.txt' })).rejects.toThrow('不在本地根文件夹内')
    service.dispose()
  })

  it('未选择根目录时上传报可行动原因', async () => {
    const service = new AssetsService(fakeCtx(), reader(config()), fakePlatform())
    service.init()
    await expect(service.upload({ rel: 'a.png' })).rejects.toThrow('请先在「设置」里选择本地根文件夹')
    service.dispose()
  })

  it('保存根目录时校验并落盘', async () => {
    const root = tempDir()
    const source = reader(config())
    const service = new AssetsService(fakeCtx(), source, fakePlatform())
    service.init()
    await service.saveRoot(root)
    expect(source.writes).toEqual([{ path: ['localRoot'], value: normalizeRoot(root) }])
    await expect(service.saveRoot('relative')).rejects.toThrow('绝对路径')
    // 空串表示清除根目录
    await service.saveRoot('')
    expect((await service.status()).localRoot).toBe('')
    service.dispose()
  })

  it('开通 P2P 并保存根目录后，根目录文件被发布为可做种记录', async () => {
    const root = tempDir()
    writeFileSync(join(root, 'a.png'), 'x')
    writeFileSync(join(root, 'b.md'), 'x')
    const p2p = fakeP2P()
    const service = new AssetsService(fakeCtx(), reader(config({ p2pEnabled: true })), fakePlatform(), p2p,
      () => 'http://127.0.0.1:50090', () => undefined)
    service.init()
    const saved = await service.saveRoot(root)
    expect(saved.published).toBe(2)
    expect(p2p.published.sort()).toEqual(['a.png', 'b.md'])
    service.dispose()
  })

  it('切换云端来源不清掉其它来源的 OSS 配置', async () => {
    const source = reader(config({
      cloudSource: 'aliyun',
      oss: { aliyun: { region: 'cn-hangzhou', endpoint: '', bucket: 'b', prefix: 'p', accessKeyId: 'ak' } },
    }))
    const service = new AssetsService(fakeCtx(), source, fakePlatform())
    await service.setCloudSource('volcengine')
    expect(source.writes).toEqual([{ path: ['cloudSource'], value: 'volcengine' }])
    const status = await service.status()
    expect(status.cloudSource).toBe('volcengine')
    expect(status.oss.aliyun?.bucket).toBe('b')
    await expect(service.setCloudSource('dropbox')).rejects.toThrow('云端来源只支持')
    service.dispose()
  })

  it('云端列表按来源查看，不改生效配置', async () => {
    const source = reader(config({
      cloudSource: 'platform',
      oss: { tencent: { region: 'ap-guangzhou', endpoint: 'https://cos.ap-guangzhou.myqcloud.com', bucket: 'b', prefix: '', accessKeyId: 'ak' } },
    }))
    const p2p = fakeP2P()
    const service = new AssetsService(fakeCtx(), source, fakePlatform(), p2p)
    service.init()
    const platformView = await service.listCloud({})
    expect(platformView.source).toBe('platform')
    // 查看未配 Secret 的 OSS 来源：报出该来源缺项，说明确实按指定来源走，而不是当前生效来源
    await expect(service.listCloud({ source: 'tencent' })).rejects.toThrow('AccessKeySecret')
    expect(source.writes).toEqual([])
    await expect(service.listCloud({ source: 'dropbox' })).rejects.toThrow('云端来源只支持')
    service.dispose()
  })

  it('保存 OSS 配置时 endpoint 留空按地域推导，Secret 只进凭据库', async () => {
    const secrets: Array<{ ref: string; value: string }> = []
    const ctx = fakeCtx({ set: async (ref, value) => { secrets.push({ ref: String(ref), value }) } })
    const source = reader(config())
    const service = new AssetsService(ctx, source, fakePlatform())
    await service.saveOss('tencent', { region: 'ap-guangzhou', bucket: 'b', accessKeyId: 'ak', secretAccessKey: 'sk', endpoint: '', prefix: '/x/' })
    expect(secrets).toEqual([{ ref: 'AWBOTDSH_OSS_TENCENT_SECRET_KEY', value: 'sk' }])
    expect(source.writes[0]).toEqual({
      path: ['oss', 'tencent'],
      value: { region: 'ap-guangzhou', endpoint: 'https://cos.ap-guangzhou.myqcloud.com', bucket: 'b', prefix: 'x', accessKeyId: 'ak' },
    })
    await expect(service.saveOss('tencent', { region: '', bucket: 'b', accessKeyId: 'ak' })).rejects.toThrow('地域')
    await expect(service.saveOss('platform', {})).rejects.toThrow('请选择阿里云、腾讯云或火山云')
    service.dispose()
  })

  it('平台来源未绑定时给出可操作的原因', async () => {
    const service = new AssetsService(fakeCtx(), reader(config()), fakePlatform(false))
    await expect(service.listCloud()).rejects.toThrow('还没有绑定平台账号')
    await expect(service.testCloud('platform')).rejects.toThrow('还没有绑定平台账号')
    service.dispose()
  })

  it('平台来源的列表、上传与删除转给平台操作面', async () => {
    const platform = fakePlatform(true)
    const root = tempDir()
    const file = join(root, 'pic.png')
    writeFileSync(file, 'x')
    const service = new AssetsService(fakeCtx(), reader(config({ localRoot: root })), platform)
    service.init()
    expect((await service.listCloud()).total).toBe(1)
    const uploaded = await service.upload({ rel: 'pic.png' })
    expect(uploaded).toMatchObject({ target: 'platform', id: 1 })
    expect(platform.uploaded).toEqual([file])
    await service.deleteCloud({ id: 1 })
    expect(platform.removed).toEqual([1])
    await expect(service.deleteCloud({ id: 0 })).rejects.toThrow('平台资产 id')
    service.dispose()
  })
})

describe('P2P 网络资产', () => {
  it('未开通时搜索与下载都给出「人人为我，我为人人」的开通指引', async () => {
    const service = new AssetsService(fakeCtx(), reader(config()), fakePlatform(), fakeP2P())
    await expect(service.searchP2P('片子')).rejects.toThrow('人人为我，我为人人')
    await expect(service.downloadP2P({ fileSha256: 'a'.repeat(64) })).rejects.toThrow('人人为我，我为人人')
    service.dispose()
  })

  it('P2P 服务未就绪时状态报离线，搜索报未就绪', async () => {
    const source = reader(config({ p2pEnabled: true }))
    const service = new AssetsService(fakeCtx(), source, fakePlatform(), fakeP2P({ node: () => null }))
    service.init()
    expect((await service.status()).p2p).toEqual({ enabled: true, online: false, peers: 0 })
    await expect(service.searchP2P('片子')).resolves.toHaveProperty('items')
    const offline = new AssetsService(fakeCtx(), reader(config({ p2pEnabled: true })), fakePlatform())
    await expect(offline.searchP2P('片子')).rejects.toThrow('P2P 服务未就绪')
    service.dispose()
    offline.dispose()
  })

  it('下载落在根目录的 p2p-downloads 子文件夹，端点只来自主记录', async () => {
    const root = tempDir()
    const p2p = fakeP2P()
    const service = new AssetsService(fakeCtx(), reader(config({ localRoot: root, p2pEnabled: true })), fakePlatform(), p2p)
    service.init()
    const result = await service.downloadP2P({ fileSha256: 'a'.repeat(64), version: 1 })
    expect(result.ok).toBe(true)
    expect(p2p.downloads[0]?.destination).toBe(join(normalizeRoot(root), 'p2p-downloads', '片子.mp4'))
    service.dispose()
  })

  it('下载文件名做平台无关净化：非法字符、保留名与结尾点号', async () => {
    const root = tempDir()
    const cases: Array<[string, string]> = [
      ['report:final?.mp4', 'report_final_.mp4'],
      ['CON', '_CON'],
      ['nul.txt', '_nul.txt'],
      ['COM1', '_COM1'],
      ['报告.', '报告'],
      ['   ', 'aaaaaaaaaaaa'],
    ]
    for (const [raw, expected] of cases) {
      const p2p = fakeP2P({ find: async fileSha256 => [{ endpoint: 'http://[2001:db8::9]:47654', publisher: 'peer-2', name: raw, version: 1, size: 8, fileSha256 }] })
      const service = new AssetsService(fakeCtx(), reader(config({ localRoot: root, p2pEnabled: true })), fakePlatform(), p2p)
      service.init()
      await service.downloadP2P({ fileSha256: 'a'.repeat(64), version: 1 })
      expect(p2p.downloads[0]?.destination).toBe(join(normalizeRoot(root), 'p2p-downloads', expected))
      service.dispose()
    }
  })

  it('下载拒绝会逃出 p2p-downloads 的资产名', async () => {
    const root = tempDir()
    for (const raw of ['../evil.mp4', '/abs.mp4', 'C:/x.mp4', 'a//b.mp4', 'a\u0000b.mp4']) {
      const p2p = fakeP2P({ find: async fileSha256 => [{ endpoint: 'http://[2001:db8::9]:47654', publisher: 'peer-2', name: raw, version: 1, size: 8, fileSha256 }] })
      const service = new AssetsService(fakeCtx(), reader(config({ localRoot: root, p2pEnabled: true })), fakePlatform(), p2p)
      service.init()
      await expect(service.downloadP2P({ fileSha256: 'a'.repeat(64), version: 1 })).rejects.toThrow('越界路径')
      expect(p2p.downloads).toEqual([])
      service.dispose()
    }
  })

  it('下载要求先有可用的本地根目录', async () => {
    const service = new AssetsService(fakeCtx(), reader(config({ p2pEnabled: true })), fakePlatform(), fakeP2P())
    service.init()
    await expect(service.downloadP2P({ fileSha256: 'a'.repeat(64) })).rejects.toThrow('请先在「设置」里选择本地根文件夹')
    service.dispose()
  })

  it('开通开关只写 p2pEnabled', async () => {
    const source = reader(config())
    const service = new AssetsService(fakeCtx(), source, fakePlatform(), fakeP2P())
    expect((await service.setP2PEnabled(true)).p2pEnabled).toBe(true)
    expect(source.writes).toEqual([{ path: ['p2pEnabled'], value: true }])
    service.dispose()
  })
})
