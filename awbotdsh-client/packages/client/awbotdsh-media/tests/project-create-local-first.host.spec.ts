/**
 * 建项目是本地动作：云数字资产/对象存储未配置不得阻断创建。
 *
 * 产品是本地优先：
 * - 未绑定平台、未配对象存储时项目照常创建，且不探测云端、不产生警告；
 * - 用户显式要求云资产（云同步开启且通道指向云端）而通道未就绪时只记一条警告，
 *   提示文案给出配置入口，且不泄漏本机路径；
 * - 平台存储就绪或用户对象存储通道已填写时照常创建、无警告。
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DramaDeps } from '../src/app/deps.ts'
import { ProjectService } from '../src/app/project-service.ts'
import { JobProjects } from '../src/jobs-adapters.ts'
import { defaultSettings } from '../src/settings.ts'
import { loadProject } from '../src/store.ts'
import type { DramaSettings } from '../src/types.ts'

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-project-create-'))
})
afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

interface AssetsProbe {
  status(): Promise<{ storageReady: boolean; detail: string }>
}

interface Harness {
  service: ProjectService
  warnings: string[]
  /** 平台存储状态被探测的次数：默认本地设置不应触发远端调用。 */
  probe: { calls: number }
}

/**
 * 最小宿主：`awbotdshPlatformAssets` 可缺席（未接入平台），warn 收进数组。
 * @param settings - 覆盖默认创作设置的字段。
 * @param options - `assets` 缺省表示平台数字资产服务未接入。
 */
function harness(settings: Partial<DramaSettings>, options: { assets?: AssetsProbe } = {}): Harness {
  const warnings: string[] = []
  const probe = { calls: 0 }
  const services: Record<string, unknown> = {}
  if (options.assets !== undefined) {
    services.awbotdshPlatformAssets = {
      upload: async () => ({ id: 1, url: 'https://cdn.example.com/a.png' }),
      status: () => { probe.calls += 1; return options.assets!.status() },
    }
  }
  const ctx = {
    get: (name: string) => services[name],
    logger: { warn: (line: string) => { warnings.push(line) }, info: () => undefined },
  } as unknown as Context
  const current = { ...defaultSettings(), workspaceDir: workspace, ...settings }
  const deps: DramaDeps = {
    ctx,
    jobs: null,
    jobProjects: new JobProjects(),
    llm: {} as DramaDeps['llm'],
    toolbox: {} as DramaDeps['toolbox'],
    currentSettings: () => current,
    replaceSettings: () => undefined,
    host: { mediaFilePath: async () => '' } as unknown as DramaDeps['host'],
  }
  return { service: new ProjectService(deps), warnings, probe }
}

describe('建项目不被云端资产硬拦', () => {
  it('未绑定平台、未配对象存储时照常创建本地项目', async () => {
    const { service, warnings, probe } = harness({})
    const created = await service.create({ title: '本地项目' })
    expect((await loadProject(workspace, created.id)).title).toBe('本地项目')
    // 默认本地直连不算“显式要求云资产”：不调用远端、不打扰用户。
    expect(probe.calls).toBe(0)
    expect(warnings).toEqual([])
  })

  it('平台已接入但存储未就绪时仍创建，只记一条可操作警告', async () => {
    const { service, warnings } = harness(
      { assetChannel: 'aliyun', artifactSync: { project: true, local: true, cloud: true } },
      { assets: { status: async () => ({ storageReady: false, detail: '存储未配置' }) } },
    )
    const created = await service.create({ title: '云通道待配' })
    expect((await loadProject(workspace, created.id)).id).toBe(created.id)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('项目已建在本地')
    expect(warnings[0]).toContain('数字资产管理未配置云端资产来源')
    expect(warnings[0]).toContain('设置 → 应用设置 → 数字资产')
    // 提示不含本机工作区路径。
    expect(warnings[0]).not.toContain(workspace)
  })

  it('平台存储就绪时创建成功且无警告', async () => {
    const { service, warnings } = harness(
      { assetChannel: 'aliyun' },
      { assets: { status: async () => ({ storageReady: true, detail: '' }) } },
    )
    const created = await service.create({ title: '云端就绪' })
    expect((await loadProject(workspace, created.id)).title).toBe('云端就绪')
    expect(warnings).toEqual([])
  })

  it('用户对象存储通道已填写时无警告，不依赖平台存储', async () => {
    const { service, warnings } = harness(
      {
        assetChannel: 'tos',
        tosBucket: 'bucket-test',
        artifactSync: { project: true, local: true, cloud: true },
      },
      { assets: { status: async () => ({ storageReady: false, detail: '存储未配置' }) } },
    )
    const created = await service.create({ title: '自有通道' })
    expect((await loadProject(workspace, created.id)).title).toBe('自有通道')
    expect(warnings).toEqual([])
  })

  it('云同步关闭时即使通道指向云端也不探测、不警告', async () => {
    const { service, warnings, probe } = harness(
      { assetChannel: 'aliyun', artifactSync: { project: true, local: true, cloud: false } },
    )
    await service.create({ title: '仅本地同步' })
    expect(probe.calls).toBe(0)
    expect(warnings).toEqual([])
  })
})
