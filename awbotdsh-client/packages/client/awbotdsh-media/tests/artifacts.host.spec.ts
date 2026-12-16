import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureCloudAssets, syncArtifact, syncToolArtifacts } from '../src/library/artifact-sync.ts'
import { listLibrary, upsertEntry } from '../src/assets/library.ts'
import { defaultSettings, normalizeSettings } from '../src/settings.ts'

/** 注入台账写回失败：其余台账函数保持真实实现。 */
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

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-artifacts-'))
  ledgerGate.failWrites = 0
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

  it('云资产未就绪时阻断，并给出数字资产配置入口', async () => {
    const notReady = fakeCtx({ status: async () => ({ storageReady: false, detail: '存储未配置' }) })
    await expect(ensureCloudAssets(notReady)).rejects.toThrow(/存储未配置.*设置 → 应用设置 → 数字资产/)
    const ready = fakeCtx({ status: async () => ({ storageReady: true, detail: '' }) })
    await expect(ensureCloudAssets(ready)).resolves.toBeUndefined()
  })

  it('数字资产服务未启用时阻断并提示启用 awbotdsh-api-link', async () => {
    await expect(ensureCloudAssets(fakeCtx())).rejects.toThrow(/数字资产服务不可用：请在插件管理中启用 awbotdsh-api-link/)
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
    const ctx = fakeCtx({ status: async () => ({ storageReady: true, detail: '' }), upload: async () => { throw new Error('网络失败') } })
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

  it('平台未绑定时云目标跳过，不报错也不上传', async () => {
    const path = await artifact('local-only.mp4')
    const uploaded: string[] = []
    const ctx = fakeCtx({
      status: async () => ({ storageReady: false, detail: '还没有绑定平台' }),
      upload: async (input) => { uploaded.push(input.path); return { id: 1, url: 'https://cdn.example.com/x' } },
    })
    const outcome = await syncArtifact(ctx, {
      workspaceDir: workspace,
      projectId: 'p1',
      filePath: path,
      relative: 'toolbox/assets/local-only.mp4',
      targets: { project: false, local: true, cloud: true },
    })
    expect(outcome).toMatchObject({ local: 'done', cloud: 'skipped' })
    expect(uploaded).toEqual([])
  })

  it('对象已上传但台账写回失败：标 pending 待重试，如实报告 failed', async () => {
    const path = await artifact('cloud-lost.png')
    await upsertEntry(workspace, 'p1', { name: 'cloud-lost.png', relative: 'toolbox/assets/cloud-lost.png', kind: 'uploads' })
    const ctx = fakeCtx({ status: async () => ({ storageReady: true, detail: '' }), upload: async () => ({ id: 42, url: 'https://cdn.example.com/42.png' }) })
    ledgerGate.failWrites = 1

    const outcome = await syncArtifact(ctx, {
      workspaceDir: workspace,
      projectId: 'p1',
      filePath: path,
      relative: 'toolbox/assets/cloud-lost.png',
      targets: { project: false, local: false, cloud: true },
    })

    expect(outcome.cloud).toBe('failed')
    expect(outcome.messages.join('')).toMatch(/资产 42.*待重试/)
    // 对象已上传：台账只留 pending 与对象 key，不留看似可用的外链。
    const entry = (await listLibrary(workspace, 'p1')).entries[0]
    expect(entry?.externalPending).toBe(true)
    expect(entry?.externalKey).toBe('42')
    expect(entry?.externalUrl).toBeUndefined()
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
