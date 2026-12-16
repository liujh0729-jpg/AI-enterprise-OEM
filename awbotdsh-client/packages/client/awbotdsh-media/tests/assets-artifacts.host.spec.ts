/**
 * 素材与产物分库回归。
 *
 * 约束（docs/ARCHITECTURE.md §3.1、§4.3）：
 * - 素材台账只登记用户素材；生成产物的行在读取时丢弃并回写；
 * - 产物由 ArtifactStore/ArtifactGroup 提供，`assetsOf` 分别返回素材分组与产物分组；
 * - DTO 只输出项目相对路径与 `/drama-media` URL，不含项目根目录与本机绝对路径。
 */
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AssetService } from '../src/app/asset-service.ts'
import type { DramaDeps } from '../src/app/deps.ts'
import { syncArtifact } from '../src/library/artifact-sync.ts'
import { artifactRelative } from '../src/assets/artifact-bindings.ts'
import { listLibrary, upsertEntry } from '../src/assets/library.ts'
import type { Provenance } from '../src/contract/artifact.ts'
import { newJobId, newJobStepId, type ProjectId } from '../src/contract/ids.ts'
import { ArtifactLibrary } from '../src/library/artifact-library.ts'
import { JobProjects } from '../src/jobs-adapters.ts'
import { defaultSettings } from '../src/settings.ts'
import { createProject, loadProject, projectDir, saveProject } from '../src/store.ts'

const PROJECT_ID = 'prj_assets'
/** 合法的最小 1x1 PNG（探测要求签名、IHDR 与 IEND 齐全）。 */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-assets-artifacts-'))
})
afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

function deps(): DramaDeps {
  const settings = { ...defaultSettings(), workspaceDir: workspace }
  return {
    ctx: { get: () => undefined } as unknown as Context,
    jobs: null,
    jobProjects: new JobProjects(),
    llm: {} as DramaDeps['llm'],
    toolbox: {} as DramaDeps['toolbox'],
    currentSettings: () => settings,
    replaceSettings: () => undefined,
    host: { mediaFilePath: async () => '' } as unknown as DramaDeps['host'],
  }
}

function provenance(): Provenance {
  return {
    provider: 'test',
    model: 'test-model',
    channel: 'host',
    paramsHash: 'params-hash',
    promptHash: 'prompt-hash',
    jobId: newJobId(),
    stepId: newJobStepId(),
  }
}

async function project(id: string): Promise<void> {
  await createProject(workspace, { id, title: '分离测试', source: '', aspectRatio: '16:9', targetEpisodes: 1, targetBeats: 1 })
}

describe('素材与产物分库', () => {
  it('assetsOf 分开返回素材与产物分组，且不泄漏根目录与绝对路径', async () => {
    await project(PROJECT_ID)
    const library = await ArtifactLibrary.open({ projectDir: projectDir(workspace, PROJECT_ID) })
    const artifact = await library.createArtifact({
      projectId: PROJECT_ID as ProjectId,
      kind: 'image',
      provenance: provenance(),
      bytes: PNG,
    })
    const group = await library.group({
      projectId: PROJECT_ID as ProjectId,
      slot: 'firstFrame',
      artifactIds: [artifact.artifactId],
      primaryArtifactId: artifact.artifactId,
    })
    await upsertEntry(workspace, PROJECT_ID, { name: 'ref.png', relative: 'references/ref.png', kind: 'references' })

    const payload = await new AssetService(deps()).assetsOf(PROJECT_ID)
    expect(payload.root).toBeUndefined()
    const body = JSON.stringify(payload)
    expect(body).not.toContain(workspace.replace(/\\/g, '\\\\'))
    expect(body).not.toContain('"path"')
    expect(body).not.toContain('"root"')

    const assets = payload.assets as { uploads: unknown[]; references: Array<Record<string, unknown>> }
    expect(assets.uploads).toEqual([])
    expect(assets.references).toHaveLength(1)
    expect(assets.references[0]?.url).toBe(`/drama-media/${PROJECT_ID}/references/ref.png`)

    const artifacts = payload.artifacts as {
      bySlot: Record<string, Array<Record<string, unknown>>>
      groups: Array<Record<string, unknown>>
      ungrouped: unknown[]
    }
    const row = artifacts.bySlot.firstFrame?.[0]
    const relative = `artifacts/files/${artifact.artifactId}-v1.png`
    expect(row).toMatchObject({
      artifactId: artifact.artifactId,
      kind: 'image',
      slot: 'firstFrame',
      groupId: group.group.groupId,
      primary: true,
      relative,
      url: `/drama-media/${PROJECT_ID}/${relative}`,
    })
    expect(artifacts.groups).toHaveLength(1)
    expect(artifacts.ungrouped).toEqual([])
    // 素材台账里没有任何产物行。
    const ledger = await listLibrary(workspace, PROJECT_ID)
    expect(ledger.entries.map(entry => entry.kind)).toEqual(['references'])
  })

  it('artifactsOf 只返回产物视图与项目摘要，不含本机路径', async () => {
    await project(PROJECT_ID)
    const library = await ArtifactLibrary.open({ projectDir: projectDir(workspace, PROJECT_ID) })
    const artifact = await library.createArtifact({
      projectId: PROJECT_ID as ProjectId,
      kind: 'image',
      provenance: provenance(),
      bytes: PNG,
    })
    const group = await library.group({
      projectId: PROJECT_ID as ProjectId,
      slot: 'firstFrame',
      artifactIds: [artifact.artifactId],
      primaryArtifactId: artifact.artifactId,
    })

    const view = await new AssetService(deps()).artifactsOf(PROJECT_ID)
    expect(view.project).toMatchObject({ id: PROJECT_ID })
    expect(view.assets).toBeUndefined()
    const body = JSON.stringify(view)
    expect(body).not.toContain(workspace.replace(/\\/g, '\\\\'))
    expect(body).not.toContain('"path"')
    const groups = view.groups as Array<Record<string, unknown>>
    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ groupId: group.group.groupId, slot: 'firstFrame' })
  })

  it('带 provenance 的同步把产物提交进产物库，不写素材台账', async () => {
    await project(PROJECT_ID)
    const source = join(workspace, 'gen')
    await mkdir(source, { recursive: true })
    const filePath = join(source, 'shot.png')
    await writeFile(filePath, PNG)

    const outcome = await syncArtifact({ get: () => undefined } as unknown as Context, {
      workspaceDir: workspace,
      projectId: PROJECT_ID,
      filePath,
      relative: 'gen/shot.png',
      targets: { project: true, local: true, cloud: false },
      provenance: provenance(),
    })
    expect(outcome.project).toBe('done')
    expect((await listLibrary(workspace, PROJECT_ID)).entries).toEqual([])

    const library = await ArtifactLibrary.open({ projectDir: projectDir(workspace, PROJECT_ID) })
    const artifacts = await library.listArtifacts()
    expect(artifacts).toHaveLength(1)
    expect(artifacts[0]?.kind).toBe('image')
    const stored = await library.read(artifacts[0]!.artifactId)
    expect(Buffer.from(stored.bytes).equals(PNG)).toBe(true)
    expect(await stat(join(projectDir(workspace, PROJECT_ID), artifactRelative(artifacts[0]!)))).toBeTruthy()
  })

  it('白模仍归素材域，DTO 只给项目相对路径不给本机来源路径', async () => {
    await project(PROJECT_ID)
    const state = await loadProject(workspace, PROJECT_ID)
    state.whiteModels = [{
      id: 'w1',
      name: '白模',
      file: 'white-model/a.mp4',
      createdAt: '2026-01-01T00:00:00.000Z',
      sourcePath: 'C:/clips/a.mp4',
    }]
    await saveProject(workspace, state)

    const list = await new AssetService(deps()).listWhiteModels(PROJECT_ID)
    expect(list.whiteModels).toHaveLength(1)
    expect(list.whiteModels[0]?.file).toBe('white-model/a.mp4')
    expect(list.whiteModels[0]?.sourcePath).toBeUndefined()
    expect(JSON.stringify(list)).not.toContain('clips')
    // 存储层仍保留来源路径，便于溯源。
    expect((await loadProject(workspace, PROJECT_ID)).whiteModels?.[0]?.sourcePath).toBe('C:/clips/a.mp4')
  })
})
