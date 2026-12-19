/**
 * 云端资产来源的单一通道：数字资产管理优先，TOS 只是其中可显式选择的对象存储来源。
 *
 * - 平台数字资产就绪时，上传默认走平台接口，不再触网对象存储；
 * - 未就绪时给出统一可操作提示（指向数字资产设置页，不含本机路径）；
 * - TOS 仍可用，但前提是用户在数字资产管理里显式选择它；
 * - `tosStatus` 回显已保存字段，并用 `effective` 标注是否为当前生效来源。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DramaDeps } from '../src/app/deps.ts'
import { ProjectService } from '../src/app/project-service.ts'
import { SystemService } from '../src/app/system-service.ts'
import { JobProjects } from '../src/jobs-adapters.ts'
import { tosStatus } from '../src/media/tos.ts'
import { defaultSettings } from '../src/settings.ts'
import { createProject, projectDir } from '../src/store.ts'
import type { CreationSettings } from '../src/types.ts'

const PROJECT_ID = 'prj_cloud_source'
const FRAME_RELATIVE = 'ep001/frames/beat_001.png'
const HINT = '数字资产管理未配置云端资产来源：请到「设置 → 应用设置 → 数字资产」配置，或在平台绑定后使用。'

let workspace = ''
let settings: CreationSettings
let platform: { upload: ReturnType<typeof vi.fn>; status?: () => Promise<{ storageReady: boolean; detail: string }> } | undefined
let system: SystemService

function build(assets?: typeof platform): SystemService {
  let project: ProjectService
  const ctx = {
    get: (name: string) => (name === 'awbotdshPlatformAssets' ? assets : undefined),
    credentials: { resolve: async () => ({ value: 'test-credential' }) },
  } as unknown as Context
  const deps: DramaDeps = {
    ctx,
    jobs: null,
    jobProjects: new JobProjects(),
    llm: {} as DramaDeps['llm'],
    toolbox: {} as DramaDeps['toolbox'],
    currentSettings: () => settings,
    replaceSettings: () => undefined,
    host: {
      getSettings: () => settings,
      getSettingsWarnings: () => [],
      updateSettings: async () => settings,
      create: (input: Record<string, unknown>) => project.create(input),
      researchMedia: async () => ({}),
      mediaFilePath: (id: string, rel: string) => project.mediaFilePath(id, rel),
    },
  }
  project = new ProjectService(deps)
  return new SystemService(deps)
}

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-cloud-source-'))
  settings = {
    ...defaultSettings(),
    workspaceDir: workspace,
    assetChannel: 'tos',
    tosEnabled: true,
    tosBucket: 'bucket-test',
    tosRegion: 'cn-beijing',
    tosEndpoint: 'https://tos-s3-cn-beijing.volces.com',
  }
  platform = undefined
  system = build()
  const created = await createProject(workspace, {
    id: PROJECT_ID,
    title: '云端来源测试',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 1,
  })
  const frame = join(projectDir(workspace, created.id), FRAME_RELATIVE)
  await mkdir(join(frame, '..'), { recursive: true })
  await writeFile(frame, 'frame-bytes')
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(workspace, { recursive: true, force: true })
})

describe('上传默认走数字资产管理', () => {
  it('平台就绪时优先平台数字资产，不触网对象存储', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    platform = {
      upload: vi.fn(async () => ({ id: 21, url: 'https://cdn.example.com/21.png' })),
      status: async () => ({ storageReady: true, detail: '' }),
    }
    system = build(platform)

    const result = await system.tosUpload({ projectId: PROJECT_ID, relative: FRAME_RELATIVE })

    expect(result).toMatchObject({ channel: 'platform', key: '21', url: 'https://cdn.example.com/21.png' })
    expect(platform.upload).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('既无平台资产也未显式选择 TOS 时提示去配置数字资产', async () => {
    settings = { ...settings, assetChannel: 'local' }
    system = build()
    const fetchMock = vi.fn(async () => new Response('', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(system.tosUpload({ projectId: PROJECT_ID, relative: FRAME_RELATIVE })).rejects.toThrow(HINT)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('TOS 为显式来源时仍可上传', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    system = build()

    const result = await system.tosUpload({ projectId: PROJECT_ID, relative: FRAME_RELATIVE })
    expect(result.key).toBe(`${settings.tosPrefix}${PROJECT_ID}/${FRAME_RELATIVE}`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('tosStatus 回显并标注是否生效', () => {
  it('显式选择 TOS 且配置齐全时 effective 为 true', async () => {
    const status = await tosStatus(
      { credentials: { resolve: async () => ({ value: 'test-credential' }) } } as unknown as Context,
      settings,
    )
    expect(status).toMatchObject({ ready: true, effective: true, bucket: 'bucket-test' })
  })

  it('未选择 TOS 时仍回显已保存字段，但 effective 为 false', async () => {
    const status = await tosStatus(
      { credentials: { resolve: async () => ({ value: 'test-credential' }) } } as unknown as Context,
      { ...settings, assetChannel: 'local' },
    )
    expect(status).toMatchObject({ ready: false, effective: false, bucket: 'bucket-test', hasAccessKey: true })
    expect(status.detail).toContain('不是生效来源')
    expect(status.detail).not.toContain(workspace)
  })

  it('没有任何保存字段时给出统一的可操作提示', async () => {
    const status = await tosStatus(
      { credentials: { resolve: async () => null } } as unknown as Context,
      { ...defaultSettings(), assetChannel: 'local' },
    )
    expect(status.effective).toBe(false)
    expect(status.detail).toBe(HINT)
  })
})
