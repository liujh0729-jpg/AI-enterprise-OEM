/**
 * 参考素材地址解析：
 * - 本机地址（`/drama-media/...`、`/drama-asset/...`、项目内相对路径）解析到项目内文件，越界返回 null；
 * - 图片模型直接读本机文件，不要求公网地址；
 * - 需要公网地址的模型接口：已有公网地址直接使用；本地素材自动上传换公网地址（平台 / TOS / 直连）；
 *   都没有时给出可操作的缺地址提示（新文案）。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createAssetToken, LOCAL_PUBLIC_URL_REQUIRED } from '../src/assets/link.ts'
import { attachExternal, listLibrary, upsertEntry } from '../src/assets/library.ts'
import { isPublicReferenceUrl, localReferenceFile, localReferenceTarget, resolvePublicReferenceUrl, resolvePublicReferenceUrls } from '../src/media/reference-urls.ts'
import { defaultSettings } from '../src/settings.ts'
import { createProject, projectDir } from '../src/store.ts'
import type { DramaSettings } from '../src/types.ts'

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-ref-urls-'))
})
afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function projectWithFile(relative: string, content = 'bytes'): Promise<string> {
  const projectId = 'p1'
  try {
    await createProject(workspace, { id: projectId, title: '参考素材', source: '', aspectRatio: '16:9', targetEpisodes: 1, targetBeats: 1 })
  } catch {
    // 同一用例里多次放文件：项目已存在时复用。
  }
  const file = join(projectDir(workspace, projectId), relative)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, content)
  return projectId
}

function settingsOf(patch: Partial<DramaSettings> = {}): DramaSettings {
  return { ...defaultSettings(), workspaceDir: workspace, ...patch }
}

function ctxOf(services: Record<string, unknown> = {}): Context {
  return {
    get: (name: string) => services[name],
    credentials: { resolve: async () => null },
    logger: { warn: () => undefined },
  } as unknown as Context
}

function platform(ready = true): {
  upload: (input: { path: string; filename?: string }) => Promise<{ id: number; url: string }>
  status: () => Promise<{ storageReady: boolean; detail: string }>
  calls: Array<{ path: string; filename?: string }>
} {
  const calls: Array<{ path: string; filename?: string }> = []
  return {
    calls,
    upload: async (input) => {
      calls.push(input)
      return { id: 11, url: 'https://cdn.example.com/digital/11.png' }
    },
    status: async () => ({ storageReady: ready, detail: '' }),
  }
}

describe('本机参考地址解析', () => {
  it('识别 /drama-media、/drama-asset 与相对路径，拒绝公网、协议与越界地址', async () => {
    const token = await createAssetToken('p1', 'references/a.png')
    expect(await localReferenceTarget('/drama-media/p1/references/a.png', 'p1')).toEqual({ projectId: 'p1', relative: 'references/a.png' })
    expect(await localReferenceTarget(`/drama-media/p1/${encodeURIComponent('参考 图.png')}`, 'p1')).toEqual({ projectId: 'p1', relative: '参考 图.png' })
    expect(await localReferenceTarget(`/drama-asset/${encodeURIComponent(token.token)}`, 'p1')).toEqual({ projectId: 'p1', relative: 'references/a.png' })
    expect(await localReferenceTarget('references/a.png', 'p1')).toEqual({ projectId: 'p1', relative: 'references/a.png' })
    expect(await localReferenceTarget('/drama-media/p1/a.png?v=1', 'p1')).toEqual({ projectId: 'p1', relative: 'a.png' })
    for (const bad of ['https://cdn.example.com/a.png', 'file:///etc/passwd', '/etc/passwd', '../secret.png', '', '/drama-media/p1', '/drama-asset/bad-token']) {
      expect(await localReferenceTarget(bad, 'p1'), bad).toBeNull()
    }
    expect(isPublicReferenceUrl('https://cdn.example.com/a.png')).toBe(true)
    expect(isPublicReferenceUrl('/drama-media/p1/a.png')).toBe(false)
  })

  it('解析到项目内真实文件；文件不存在或越出项目目录时返回 null', async () => {
    await projectWithFile('references/ref.png')
    const hit = await localReferenceFile(workspace, '/drama-media/p1/references/ref.png', 'p1')
    expect(hit?.projectId).toBe('p1')
    expect(hit?.relative).toBe('references/ref.png')
    expect(hit?.filePath.replace(/\\/g, '/').endsWith('references/ref.png')).toBe(true)
    expect(await localReferenceFile(workspace, '/drama-media/p1/references/missing.png', 'p1')).toBeNull()
    expect(await localReferenceFile(workspace, '../outside.png', 'p1')).toBeNull()
  })
})

describe('解析公网参考地址', () => {
  it('已有公网地址直接返回，不检查本机文件也不上传', async () => {
    const calls: unknown[] = []
    const ctx = ctxOf({
      awbotdshPlatformAssets: {
        upload: async (input: unknown) => {
          calls.push(input)
          return { id: 1, url: 'https://cdn.example.com/uploaded.png' }
        },
        status: async () => ({ storageReady: true, detail: '' }),
      },
    })
    expect(await resolvePublicReferenceUrl(ctx, settingsOf(), workspace, 'https://cdn.example.com/a.png', 'p1')).toBe('https://cdn.example.com/a.png')
    expect(calls).toEqual([])
  })

  it('本地素材且台账已有公网地址：直接复用，不重复上传', async () => {
    await projectWithFile('assets/uploads/cloud.png')
    await upsertEntry(workspace, 'p1', { name: 'cloud.png', relative: 'assets/uploads/cloud.png', kind: 'uploads' })
    await attachExternal(workspace, 'p1', 'assets/uploads/cloud.png', {
      key: '7',
      channel: 'platform',
      url: 'https://cdn.example.com/digital/7.png',
    })
    const service = platform()
    const url = await resolvePublicReferenceUrl(
      ctxOf({ awbotdshPlatformAssets: service }),
      settingsOf(),
      workspace,
      '/drama-media/p1/assets/uploads/cloud.png',
      'p1',
    )
    expect(url).toBe('https://cdn.example.com/digital/7.png')
    expect(service.calls).toEqual([])
  })

  it('本地素材且平台就绪：自动上传换取公网地址并写回台账', async () => {
    await projectWithFile('assets/uploads/local.png')
    await upsertEntry(workspace, 'p1', { name: 'local.png', relative: 'assets/uploads/local.png', kind: 'uploads' })
    const service = platform()
    const url = await resolvePublicReferenceUrl(
      ctxOf({ awbotdshPlatformAssets: service }),
      settingsOf(),
      workspace,
      '/drama-media/p1/assets/uploads/local.png',
      'p1',
    )
    expect(url).toBe('https://cdn.example.com/digital/11.png')
    expect(service.calls).toHaveLength(1)
    expect(service.calls[0]?.path.endsWith('local.png')).toBe(true)
    const entry = (await listLibrary(workspace, 'p1')).entries[0]
    expect(entry?.externalUrl).toBe('https://cdn.example.com/digital/11.png')
    expect(entry?.externalKey).toBe('11')
  })

  it('平台未就绪但有本机公开直连地址：生成带公开基址的本地外链', async () => {
    await projectWithFile('assets/uploads/local.png')
    const url = await resolvePublicReferenceUrl(
      ctxOf(),
      settingsOf({ assetChannel: 'local', assetPublicBaseUrl: 'http://[240e::1]:3080' }),
      workspace,
      '/drama-media/p1/assets/uploads/local.png',
      'p1',
    )
    expect(url.startsWith('http://[240e::1]:3080/drama-asset/')).toBe(true)
  })

  it('平台未就绪且没有公开地址：抛出修改后的可操作提示', async () => {
    await projectWithFile('assets/uploads/local.png')
    await expect(resolvePublicReferenceUrl(
      ctxOf(),
      settingsOf({ assetChannel: 'local', assetPublicBaseUrl: '' }),
      workspace,
      '/drama-media/p1/assets/uploads/local.png',
      'p1',
    )).rejects.toThrow(LOCAL_PUBLIC_URL_REQUIRED)
    expect(LOCAL_PUBLIC_URL_REQUIRED).toBe('本地直连缺少可用的公开地址：请在「设置 → 创作 → 数字资产」配置 OSS 或启动云端数字资产管理')
  })

  it('批量解析保持顺序并去重', async () => {
    await projectWithFile('assets/uploads/a.png')
    await projectWithFile('assets/uploads/b.png')
    const service = platform()
    let seq = 0
    service.upload = async (input) => {
      seq += 1
      return { id: seq, url: `https://cdn.example.com/digital/${seq}-${input.path.split(/[\\/]/).pop()}` }
    }
    const urls = await resolvePublicReferenceUrls(
      ctxOf({ awbotdshPlatformAssets: service }),
      settingsOf(),
      workspace,
      ['https://cdn.example.com/x.png', '/drama-media/p1/assets/uploads/a.png', '/drama-media/p1/assets/uploads/b.png', 'https://cdn.example.com/x.png'],
      'p1',
    )
    expect(urls).toEqual([
      'https://cdn.example.com/x.png',
      'https://cdn.example.com/digital/1-a.png',
      'https://cdn.example.com/digital/2-b.png',
    ])
  })
})
