/**
 * 上传/导入的本机路径边界（docs/ARCHITECTURE.md §9）。
 *
 * - `drama_tos upload` 只读项目工作区内的相对路径：绝对路径、越界、符号链接逃逸、
 *   敏感目录一律拒绝，正常项目素材照常上传；
 * - `importFromPath` 只接受文本/Markdown、有大小上限，拒绝符号链接与凭据/配置目录。
 */
import { mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DramaDeps } from '../src/app/deps.ts'
import { ProjectService } from '../src/app/project-service.ts'
import { SystemService } from '../src/app/system-service.ts'
import { JobProjects } from '../src/jobs-adapters.ts'
import { uploadTosFile } from '../src/media/tos.ts'
import { defaultSettings } from '../src/settings.ts'
import { createProject, projectDir } from '../src/store.ts'
import type { CreationSettings } from '../src/types.ts'

const PROJECT_ID = 'prj_upload'
const FRAME_RELATIVE = 'ep001/videos/beat_001.mp4'
const FRAME_BYTES = Buffer.from('frame-bytes')

let workspace = ''
let project: ProjectService
let system: SystemService
let settings: CreationSettings

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-upload-import-'))
  settings = {
    ...defaultSettings(),
    workspaceDir: workspace,
    // TOS 只有在数字资产管理里被显式选为对象存储来源时才生效。
    assetChannel: 'tos',
    tosEnabled: true,
    tosBucket: 'bucket-test',
    tosRegion: 'cn-beijing',
    tosEndpoint: 'https://tos-s3-cn-beijing.volces.com',
  }
  const host = {
    getSettings: () => settings,
    getSettingsWarnings: () => [],
    updateSettings: async () => settings,
    create: (input: Record<string, unknown>) => project.create(input),
    researchMedia: async () => ({}),
    mediaFilePath: (id: string, rel: string) => project.mediaFilePath(id, rel),
  }
  const deps: DramaDeps = {
    ctx: {
      get: () => undefined,
      credentials: { resolve: async () => ({ value: 'test-credential' }) },
    } as unknown as Context,
    jobs: null,
    jobProjects: new JobProjects(),
    llm: {} as DramaDeps['llm'],
    toolbox: {} as DramaDeps['toolbox'],
    currentSettings: () => settings,
    replaceSettings: () => undefined,
    host,
  }
  project = new ProjectService(deps)
  system = new SystemService(deps)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(workspace, { recursive: true, force: true })
})

async function seedProject(): Promise<string> {
  const created = await createProject(workspace, {
    id: PROJECT_ID,
    title: '上传测试',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 1,
  })
  return created.id
}

async function seedFrame(id: string): Promise<string> {
  const file = join(projectDir(workspace, id), FRAME_RELATIVE)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, FRAME_BYTES)
  return file
}

function stubUpload(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async () => new Response('', { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('drama_tos upload 只读项目工作区', () => {
  it('正常项目素材用相对路径上传', async () => {
    const id = await seedProject()
    await seedFrame(id)
    const fetchMock = stubUpload()

    const result = await system.tosUpload({ projectId: id, relative: FRAME_RELATIVE })

    expect(result.key).toBe(`${settings.tosPrefix}${id}/${FRAME_RELATIVE}`)
    expect(String(result.url)).toContain('X-Amz-Signature')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(Buffer.from(init.body as Uint8Array).equals(FRAME_BYTES)).toBe(true)
  })

  it('兼容的 path 别名也按项目内相对路径解析', async () => {
    const id = await seedProject()
    await seedFrame(id)
    stubUpload()

    const result = await system.tosUpload({ projectId: id, path: FRAME_RELATIVE })
    expect(result.key).toBe(`${settings.tosPrefix}${id}/${FRAME_RELATIVE}`)
  })

  it.each([
    ['项目内的绝对路径', () => join(projectDir(workspace, PROJECT_ID), FRAME_RELATIVE)],
    ['系统绝对路径', () => '/etc/passwd'],
    ['盘符路径', () => 'C:\\Windows\\win.ini'],
  ])('拒绝%s', async (_case, absolute) => {
    const id = await seedProject()
    await seedFrame(id)
    const fetchMock = stubUpload()

    await expect(system.tosUpload({ projectId: id, path: absolute() })).rejects.toThrow('不接受本机绝对路径')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('拒绝越出项目目录的相对路径', async () => {
    const id = await seedProject()
    await writeFile(join(workspace, 'secret.txt'), 'secret')
    stubUpload()

    await expect(system.tosUpload({ projectId: id, relative: '../secret.txt' })).rejects.toThrow('.. 路径段')
    // 归一化后仍在项目内的 `..` 也不接受，避免对象 key 与真实文件不一致。
    await expect(system.tosUpload({ projectId: id, relative: 'ep001/../secret.txt' })).rejects.toThrow('.. 路径段')
  })

  it('拒绝项目内指向外部的符号链接', async () => {
    const id = await seedProject()
    const outside = join(workspace, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'secret.mp4'), 'secret')
    await symlink(outside, join(projectDir(workspace, id), 'linked'), 'junction')
    stubUpload()

    await expect(system.tosUpload({ projectId: id, relative: 'linked/secret.mp4' })).rejects.toThrow('媒体路径越界')
  })

  it('拒绝凭据与配置目录', async () => {
    const id = await seedProject()
    const keyFile = join(projectDir(workspace, id), '.ssh', 'id_rsa')
    await mkdir(join(keyFile, '..'), { recursive: true })
    await writeFile(keyFile, 'private-key')
    stubUpload()

    await expect(system.tosUpload({ projectId: id, relative: '.ssh/id_rsa' })).rejects.toThrow('敏感路径')
  })

  it('缺少 projectId 时给出可操作提示', async () => {
    stubUpload()
    await expect(system.tosUpload({ relative: FRAME_RELATIVE })).rejects.toThrow('请提供 projectId')
  })

  it('tos.ts 的根目录校验拒绝根目录外的源文件', async () => {
    const id = await seedProject()
    await seedFrame(id)
    const outside = join(workspace, 'outside.mp4')
    await writeFile(outside, 'outside')
    stubUpload()

    await expect(uploadTosFile(
      { get: () => undefined, credentials: { resolve: async () => ({ value: 'test-credential' }) } } as unknown as Context,
      settings,
      {
        filePath: outside,
        rootDir: await realpath(projectDir(workspace, id)),
        projectId: id,
        relative: FRAME_RELATIVE,
      },
    )).rejects.toThrow('上传源文件越界')
  })
})

describe('importFromPath 只导入白名单文本', () => {
  it('正常 txt 小说照常导入', async () => {
    const novel = join(workspace, 'novel.txt')
    await writeFile(novel, '第一章 开端\n正文内容。\n')

    const created = await project.importFromPath({ path: novel, title: '导入小说' })
    expect(created.title).toBe('导入小说')
    expect(created.sourceChars).toBeGreaterThan(0)
  })

  it('Markdown 小说也可导入', async () => {
    const novel = join(workspace, 'novel.md')
    await writeFile(novel, '# 第一章\n正文。\n')

    const created = await project.importFromPath({ path: novel })
    expect(created.title).toBe('novel')
  })

  it('拒绝非文本扩展名', async () => {
    const binary = join(workspace, 'novel.exe')
    await writeFile(binary, 'MZ')

    await expect(project.importFromPath({ path: binary })).rejects.toThrow('不支持')
  })

  it('拒绝凭据/配置目录', async () => {
    const dir = join(workspace, '.ssh')
    await mkdir(dir)
    const novel = join(dir, 'novel.txt')
    await writeFile(novel, '正文')

    await expect(project.importFromPath({ path: novel })).rejects.toThrow('敏感路径')
  })

  it('拒绝超过大小上限的文件', async () => {
    const novel = join(workspace, 'huge.txt')
    await writeFile(novel, '')
    await truncate(novel, 8 * 1024 * 1024 + 1)

    await expect(project.importFromPath({ path: novel })).rejects.toThrow('8MB')
  })

  it('拒绝符号链接', async () => {
    const target = join(workspace, 'target')
    await mkdir(target)
    const link = join(workspace, 'linked.txt')
    await symlink(target, link, 'junction')

    await expect(project.importFromPath({ path: link })).rejects.toThrow('符号链接')
  })
})
