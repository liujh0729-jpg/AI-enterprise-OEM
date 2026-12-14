import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ensureCloudAssets, syncArtifact, syncToolArtifacts } from '../src/library/artifact-sync.ts'
import { listLibrary } from '../src/assets/library.ts'
import { defaultSettings, normalizeSettings } from '../src/settings.ts'

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-artifacts-'))
})
afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

/** 最小 ctx：只实现 artifacts 读到的 `ctx.get`，按名字返回平台数字资产服务。 */
function fakeCtx(assets?: {
  upload?: (input: { path: string }) => Promise<{ id: number; url: string }>
  status?: () => Promise<{ storageReady: boolean; detail: string }>
}): Context {
  const services: Record<string, unknown> = {}
  if (assets !== undefined) services.awbotdshPlatformAssets = assets
  return { get: (name: string) => services[name] } as unknown as Context
}

async function artifact(name: string): Promise<string> {
  const dir = join(workspace, 'gen')
  await mkdir(dir, { recursive: true })
  const path = join(dir, name)
  await writeFile(path, 'bytes')
  return path
}

describe('产物同步', () => {
  it('默认三个目标全开，用户可逐项关闭', () => {
    expect(defaultSettings().artifactSync).toEqual({ project: true, local: true, cloud: true })
    expect(normalizeSettings({ artifactSync: { cloud: false } }).artifactSync).toEqual({ project: true, local: true, cloud: false })
    // 非布尔值不生效，回落到已有配置，避免一次坏请求把所有目标关掉
    expect(normalizeSettings({ artifactSync: { project: 'no' } }).artifactSync).toEqual({ project: true, local: true, cloud: true })
  })

  it('云资产未就绪时阻断，并给出配置入口', async () => {
    const notReady = fakeCtx({ status: async () => ({ storageReady: false, detail: '存储未配置' }) })
    await expect(ensureCloudAssets(notReady)).rejects.toThrow(/存储未配置.*平台管理后台/)
    const ready = fakeCtx({ status: async () => ({ storageReady: true, detail: '' }) })
    await expect(ensureCloudAssets(ready)).resolves.toBeUndefined()
  })

  it('生成产物不写素材台账：项目目标缺 provenance 时跳过，本地与云端照常', async () => {
    const path = await artifact('shot.png')
    const uploaded: string[] = []
    const ctx = fakeCtx({ upload: async (input) => { uploaded.push(input.path); return { id: 7, url: 'https://cdn.example.com/shot.png' } } })
    const outcome = await syncArtifact(ctx, {
      workspaceDir: workspace,
      projectId: 'p1',
      filePath: path,
      relative: 'toolbox/assets/shot.png',
      targets: { project: true, local: true, cloud: true },
    })
    expect(outcome).toMatchObject({ project: 'skipped', local: 'done', cloud: 'done' })
    expect(uploaded).toEqual([path])
    // 素材台账只登记用户素材：生成产物既不新增行，也不因云端上传得到台账外链。
    expect((await listLibrary(workspace, 'p1')).entries).toEqual([])
    expect(outcome.messages.join('')).toContain('provenance')
    expect(await readdir(join(workspace, '_digital-assets'))).toEqual(['shot.png'])
  })

  it('单个目标失败不影响其它目标', async () => {
    const path = await artifact('clip.mp4')
    const ctx = fakeCtx({ upload: async () => { throw new Error('网络失败') } })
    const outcome = await syncArtifact(ctx, {
      workspaceDir: workspace,
      projectId: 'p1',
      filePath: path,
      relative: 'toolbox/assets/clip.mp4',
      targets: { project: true, local: true, cloud: true },
    })
    expect(outcome).toMatchObject({ project: 'skipped', local: 'done', cloud: 'failed' })
    expect(outcome.messages.join('')).toContain('网络失败')
  })

  it('从工具结果里收集落盘文件并逐个同步', async () => {
    const path = await artifact('frame.png')
    const rows = await syncToolArtifacts(fakeCtx(), {
      workspaceDir: workspace,
      projectId: 'p1',
      settings: { ...defaultSettings(), artifactSync: { project: true, local: false, cloud: false } },
      result: { images: [{ relative: 'toolbox/assets/frame.png', path, url: '/drama-media/p1/toolbox/assets/frame.png' }] },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.file).toBe('toolbox/assets/frame.png')
    expect(rows[0]?.outcome).toMatchObject({ project: 'skipped', local: 'skipped', cloud: 'skipped' })
  })
})
