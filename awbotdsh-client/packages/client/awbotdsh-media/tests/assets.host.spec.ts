import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createProject } from '../src/store.ts'
import { createAssetToken, localAssetReachable, localAssetUrl, normalizeAssetPublicBaseUrl, verifyAssetToken, ASSET_PUBLIC_URL_INVALID, LOCAL_PUBLIC_URL_REQUIRED } from '../src/assets/link.ts'
import { createFolder, deleteFolder, listLibrary, syncMainline, upsertEntry } from '../src/assets/library.ts'
import { mediaParamsOf } from '../src/service.ts'

let workspace = ''
let previousHome: string | undefined

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-assets-'))
  previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = workspace
})
afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await rm(workspace, { recursive: true, force: true })
})

async function project() {
  const created = await createProject(workspace, { title: '资产测试', source: '', aspectRatio: '16:9', targetEpisodes: 1, targetBeats: 4 })
  created.characters.push({ name: '阿青', portraitFile: 'characters/aqing.png' } as never)
  created.scenes.push({ name: '雨巷', imageFile: 'scenes/alley.png' } as never)
  created.episodes.push({
    index: 1,
    title: '第一集',
    beats: [{ title: '开场', scene: '雨巷', frameFile: 'ep001/frames/beat_001.png' }],
  } as never)
  return created
}

describe('本地资产库', () => {
  it('素材台账不登记生成产物，只保留用户素材', async () => {
    const state = await project()
    const first = await syncMainline(workspace, state)
    // 人物/场景/首帧等主线产物由 ArtifactStore 管理，不再进入素材台账。
    expect(first.entries).toEqual([])
    await upsertEntry(workspace, state.id, { name: 'ref.png', relative: 'references/ref.png', kind: 'references' })
    const second = await syncMainline(workspace, state)
    expect(second.entries.map(entry => entry.kind)).toEqual(['references'])
  })

  it('旧台账里的生成产物行读取时丢弃并回写', async () => {
    await mkdir(join(workspace, 'p1', 'assets'), { recursive: true })
    await writeFile(join(workspace, 'p1', 'assets', 'library.json'), JSON.stringify({
      entries: [
        { id: 'a1', name: '上传', relative: 'assets/uploads/a.png', kind: 'uploads', folderId: null, createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'a2', name: '首帧', relative: 'ep001/frames/1.png', kind: 'frames', folderId: null, createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'a3', name: '立绘', relative: 'characters/aqing.png', kind: 'portraits', folderId: null, createdAt: '2026-01-01T00:00:00.000Z' },
      ],
      folders: [],
    }))
    const library = await listLibrary(workspace, 'p1')
    expect(library.entries.map(entry => entry.relative)).toEqual(['assets/uploads/a.png'])
    const raw = JSON.parse(await readFile(join(workspace, 'p1', 'assets', 'library.json'), 'utf8')) as { entries: unknown[] }
    expect(raw.entries).toHaveLength(1)
    // 生成产物种类不能写进素材台账。
    await expect(upsertEntry(workspace, 'p1', { name: 'x', relative: 'ep001/frames/2.png', kind: 'frames' as never })).rejects.toThrow(/ArtifactStore/)
  })

  it('新建与删除文件夹，素材保留但不归属文件夹', async () => {
    const folder = await createFolder(workspace, 'p1', '参考')
    await upsertEntry(workspace, 'p1', { name: 'x.png', relative: 'assets/uploads/x.png', kind: 'uploads', folderId: folder.id })
    expect((await listLibrary(workspace, 'p1')).entries[0]?.folderId).toBe(folder.id)
    await deleteFolder(workspace, 'p1', folder.id)
    const library = await listLibrary(workspace, 'p1')
    expect(library.folders).toEqual([])
    expect(library.entries[0]?.folderId).toBeNull()
  })

  it('本地外链令牌可校验、篡改失败；无公开地址时拒绝给出相对地址', async () => {
    const link = await createAssetToken('p1', 'references/a.png')
    expect((await verifyAssetToken(link.token)).relative).toBe('references/a.png')
    await expect(verifyAssetToken(`${link.token}x`)).rejects.toThrow()
    expect(localAssetUrl('http://[::1]:3080', link.token)).toMatch(/^http:\/\/\[::1\]:3080\/drama-asset\//)
    // 相对地址外部模型不可达：宁可报错，也不返回看似可用的 `/drama-asset/...`
    expect(() => localAssetUrl('', link.token)).toThrow(LOCAL_PUBLIC_URL_REQUIRED)
    expect(localAssetReachable('')).toBe(false)
    expect(localAssetReachable('https://example.com')).toBe(true)
  })

  it('公开地址只接受 http/https、带主机、无查询/片段/凭据；IPv6 需方括号', () => {
    // 合法：IPv6 字面量（带端口 / 不带端口）、域名、https、带路径。
    expect(normalizeAssetPublicBaseUrl('http://[240e::1]:3080')).toBe('http://[240e::1]:3080')
    expect(normalizeAssetPublicBaseUrl('http://[::1]')).toBe('http://[::1]')
    expect(normalizeAssetPublicBaseUrl('https://assets.example.com/')).toBe('https://assets.example.com')
    expect(normalizeAssetPublicBaseUrl('https://example.com/base/')).toBe('https://example.com/base')
    expect(normalizeAssetPublicBaseUrl('  http://[240e::1]:3080/  ')).toBe('http://[240e::1]:3080')
    // 空值：关闭直连，不是错误。
    expect(normalizeAssetPublicBaseUrl('')).toBe('')
    expect(normalizeAssetPublicBaseUrl('   ')).toBe('')
    expect(normalizeAssetPublicBaseUrl(undefined)).toBe('')
    // 非法：漏方括号的 IPv6、缺协议/主机、非 http(s)、查询、片段、凭据。
    for (const bad of ['http://240e::1:3080', '240e::1', 'example.com', 'http://', 'ftp://example.com', 'http://example.com?x=1', 'http://example.com#top', 'http://user:pass@example.com', 'http://[240e::1']) {
      expect(() => normalizeAssetPublicBaseUrl(bad), bad).toThrow(ASSET_PUBLIC_URL_INVALID)
      expect(localAssetReachable(bad), bad).toBe(false)
    }
    expect(localAssetReachable('http://[240e::1]:3080')).toBe(true)
    expect(localAssetReachable('https://example.com')).toBe(true)
  })

  it('参考图 URL 进入生成参数白名单，非法值被丢弃', () => {
    const params = mediaParamsOf({
      references: ['https://cdn.example.com/a.png', '/drama-asset/xyz', { url: 'https://cdn.example.com/b.png', name: 'b' }, 'file:///etc/passwd', 42],
    })
    expect(params.references).toEqual(['https://cdn.example.com/a.png', '/drama-asset/xyz', 'https://cdn.example.com/b.png'])
  })

  it('本机参考素材地址（/drama-media 与项目内相对路径）同样进入白名单，越界相对路径被丢弃', () => {
    const params = mediaParamsOf({
      references: [
        '/drama-media/p1/references/a.png',
        'references/b.png',
        '../secret.png',
        'file:///etc/passwd',
        { url: '/drama-media/p1/assets/uploads/c.mp4', name: 'c' },
      ],
    })
    expect(params.references).toEqual([
      '/drama-media/p1/references/a.png',
      'references/b.png',
      '/drama-media/p1/assets/uploads/c.mp4',
    ])
  })
})
