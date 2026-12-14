/**
 * Beat / 角色 / 场景 产物绑定回归。
 *
 * 约束（docs/ARCHITECTURE.md §4.3、§5.4）：
 * - 绑定只存 `groupId` / `primaryArtifactId`，旧路径字段继续作为主产物路径镜像（读旧写新）；
 * - 单个产物不可删除：移出候选组只改组成员与主选，其他版本的文件保持原样；
 * - 删除项目走 `ArtifactStore.purge()`，并清理整个项目目录。
 */
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DramaDeps } from '../src/app/deps.ts'
import { ProjectService } from '../src/app/project-service.ts'
import {
  bindCardArtifact,
  purgeProjectArtifacts,
  removeArtifactFromGroup,
} from '../src/assets/artifact-bindings.ts'
import { beatContextOf, patchBeats } from '../src/story/beat-context.ts'
import { JobProjects } from '../src/jobs-adapters.ts'
import type { Provenance } from '../src/contract/artifact.ts'
import { newJobId, newJobStepId, type ArtifactGroupId, type ArtifactId, type ProjectId } from '../src/contract/ids.ts'
import { ArtifactLibrary } from '../src/library/artifact-library.ts'
import { defaultSettings } from '../src/settings.ts'
import { createProject, loadProject, projectDir, saveProject } from '../src/store.ts'
import { defaultEpisodeStages, type ProjectState } from '../src/types.ts'

const PROJECT_ID = 'prj_bind'
/** 合法的最小 1x1 PNG（探测要求签名、IHDR 与 IEND 齐全）。 */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'drama-beat-bindings-'))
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

/** 两集一集两 beat 的最小项目；`beatId` 由 loadProject 补齐。 */
async function seedProject(id = PROJECT_ID): Promise<ProjectState> {
  const created = await createProject(workspace, {
    id,
    title: '绑定测试',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 2,
  })
  const now = new Date().toISOString()
  created.episodes.push({
    index: 1,
    title: '第一集',
    summary: '',
    hook: '',
    keyEvents: [],
    story: '',
    beats: [1, 2].map(index => ({
      index,
      title: `Beat ${String(index)}`,
      scene: '雨巷',
      characters: ['阿青'],
      action: '',
      dialogue: [],
      narration: '',
      imagePrompt: '',
      videoPrompt: '',
      durationSec: 5,
    })),
    stages: defaultEpisodeStages(),
    createdAt: now,
    updatedAt: now,
  })
  await saveProject(workspace, created)
  return loadProject(workspace, id)
}

interface Fixture {
  project: ProjectState
  beatId: string
  library: ArtifactLibrary
  groupId: ArtifactGroupId
  first: ArtifactId
  second: ArtifactId
}

async function fixture(id = PROJECT_ID): Promise<Fixture> {
  const project = await seedProject(id)
  const beatId = project.episodes[0]?.beats[0]?.beatId ?? ''
  const library = await ArtifactLibrary.open({ projectDir: projectDir(workspace, id) })
  const first = await library.createArtifact({ projectId: id as ProjectId, kind: 'image', provenance: provenance(), bytes: PNG })
  const second = await library.createArtifact({ projectId: id as ProjectId, kind: 'image', provenance: provenance(), bytes: PNG })
  const grouped = await library.group({
    projectId: id as ProjectId,
    slot: 'firstFrame',
    artifactIds: [first.artifactId, second.artifactId],
    primaryArtifactId: first.artifactId,
  })
  return { project, beatId, library, groupId: grouped.group.groupId, first: first.artifactId, second: second.artifactId }
}

describe('Beat 绑定', () => {
  it('写入绑定后固定主选，并把主产物路径镜像到旧字段', async () => {
    const fix = await fixture()
    const result = await patchBeats(workspace, PROJECT_ID, {
      patches: [{ episode: 1, beat: 1, fields: { bindings: { firstFrame: { groupId: fix.groupId } } } }],
    })
    const saved = await loadProject(workspace, PROJECT_ID)
    const beat = saved.episodes[0]?.beats[0]
    expect(beat?.bindings?.firstFrame).toEqual({ groupId: fix.groupId, primaryArtifactId: fix.first })
    expect(beat?.frameFile).toBe(`artifacts/files/${fix.first}-v1.png`)
    expect(await fix.library.readBinding(`${fix.beatId}:firstFrame`)).toEqual({
      groupId: fix.groupId,
      primaryArtifactId: fix.first,
    })
    const summary = result.episodes[0]?.beats[0]
    expect(summary?.bindings.firstFrame?.primaryArtifactId).toBe(fix.first)
    expect(summary?.frameFile).toBe(`artifacts/files/${fix.first}-v1.png`)
    const context = beatContextOf(saved, 1, 1)
    expect(context.bindings.firstFrame?.groupId).toBe(fix.groupId)
    expect(context.frameFile).toBe(`artifacts/files/${fix.first}-v1.png`)
  })

  it('主选切换不漂移：省略主选时跟随组，显式主选时固定到该版本', async () => {
    const fix = await fixture()
    const fields = { bindings: { firstFrame: { groupId: fix.groupId } } }
    await patchBeats(workspace, PROJECT_ID, { patches: [{ episode: 1, beat: 1, fields }] })
    await fix.library.setPrimary(fix.groupId, fix.second)
    // 已写入的绑定记录显式固定了旧主选，不会因组主选变化而漂移。
    expect((await fix.library.readBinding(`${fix.beatId}:firstFrame`))?.primaryArtifactId).toBe(fix.first)

    // 省略主选重新绑定 → 跟随组当前主选。
    await patchBeats(workspace, PROJECT_ID, { patches: [{ episode: 1, beat: 1, fields }] })
    let saved = await loadProject(workspace, PROJECT_ID)
    expect(saved.episodes[0]?.beats[0]?.bindings?.firstFrame?.primaryArtifactId).toBe(fix.second)
    expect(saved.episodes[0]?.beats[0]?.frameFile).toBe(`artifacts/files/${fix.second}-v1.png`)

    // 显式主选 → 固定到指定版本。
    await patchBeats(workspace, PROJECT_ID, {
      patches: [{ episode: 1, beat: 1, fields: { bindings: { firstFrame: { groupId: fix.groupId, primaryArtifactId: fix.first } } } }],
    })
    saved = await loadProject(workspace, PROJECT_ID)
    expect(saved.episodes[0]?.beats[0]?.bindings?.firstFrame?.primaryArtifactId).toBe(fix.first)
    expect(saved.episodes[0]?.beats[0]?.frameFile).toBe(`artifacts/files/${fix.first}-v1.png`)
  })

  it('清除绑定删除镜像；只写旧路径字段的组合仍可用（读旧写新）', async () => {
    const fix = await fixture()
    await patchBeats(workspace, PROJECT_ID, {
      patches: [{ episode: 1, beat: 1, fields: { bindings: { firstFrame: { groupId: fix.groupId } } } }],
    })
    await patchBeats(workspace, PROJECT_ID, {
      patches: [{ episode: 1, beat: 1, fields: { bindings: { firstFrame: null } } }],
    })
    let saved = await loadProject(workspace, PROJECT_ID)
    expect(saved.episodes[0]?.beats[0]?.bindings).toBeUndefined()
    expect(saved.episodes[0]?.beats[0]?.frameFile).toBeUndefined()
    expect(await fix.library.readBinding(`${fix.beatId}:firstFrame`)).toBeUndefined()

    // 旧节点仍按相对路径写回；镜像字段与绑定互不覆盖。
    const relative = `artifacts/files/${fix.first}-v1.png`
    await patchBeats(workspace, PROJECT_ID, { patches: [{ episode: 1, beat: 1, fields: { frameFile: relative } }] })
    saved = await loadProject(workspace, PROJECT_ID)
    expect(saved.episodes[0]?.beats[0]?.frameFile).toBe(relative)
    expect(saved.episodes[0]?.beats[0]?.bindings).toBeUndefined()
  })

  it('无效绑定整批拒绝并带 patches 索引', async () => {
    const fix = await fixture()
    await expect(patchBeats(workspace, PROJECT_ID, {
      patches: [{ episode: 1, beat: 1, fields: { bindings: { firstFrame: { groupId: 'agrp_missing000000' } } } }],
    })).rejects.toThrow(/patches\[0\].*候选组不存在/)
    await expect(patchBeats(workspace, PROJECT_ID, {
      patches: [{ episode: 1, beat: 1, fields: { bindings: { firstFrame: { groupId: fix.groupId, primaryArtifactId: 'art_missing000000' } } } }],
    })).rejects.toThrow(/patches\[0\].*不在候选组/)
    await expect(patchBeats(workspace, PROJECT_ID, {
      patches: [{ episode: 1, beat: 1, fields: { bindings: { poster: { groupId: fix.groupId } } } }],
    })).rejects.toThrow(/不支持的绑定槽位/)
    // 整批拒绝后不落盘。
    const saved = await loadProject(workspace, PROJECT_ID)
    expect(saved.episodes[0]?.beats[0]?.bindings).toBeUndefined()
  })

  it('角色与场景绑定同样写候选组并把主产物路径镜像到旧字段', async () => {
    const project = await seedProject()
    project.characters.push({
      name: '阿青',
      aliases: [],
      role: '主角',
      age: '20',
      appearance: '青衫',
      personality: '沉静',
      facePrompt: '',
      portraitPrompt: '',
      voiceHint: '',
    })
    project.scenes.push({ name: '雨巷', description: '', imagePrompt: '', reversePrompt: '' })
    await saveProject(workspace, project)

    const library = await ArtifactLibrary.open({ projectDir: projectDir(workspace, PROJECT_ID) })
    const portrait = await library.createArtifact({ projectId: PROJECT_ID as ProjectId, kind: 'image', provenance: provenance(), bytes: PNG })
    const portraitGroup = await library.group({
      projectId: PROJECT_ID as ProjectId,
      slot: 'firstFrame',
      artifactIds: [portrait.artifactId],
      primaryArtifactId: portrait.artifactId,
    })
    const bound = await bindCardArtifact({
      workspaceDir: workspace,
      projectId: PROJECT_ID,
      kind: 'character',
      name: '阿青',
      ref: { groupId: portraitGroup.group.groupId },
    })
    expect(bound.relative).toBe(`artifacts/files/${portrait.artifactId}-v1.png`)
    const saved = await loadProject(workspace, PROJECT_ID)
    expect(saved.characters[0]?.portraitBinding).toEqual({
      groupId: portraitGroup.group.groupId,
      primaryArtifactId: portrait.artifactId,
    })
    expect(saved.characters[0]?.portraitFile).toBe(`artifacts/files/${portrait.artifactId}-v1.png`)
    expect(await library.readBinding(`character:阿青:portrait`)).toEqual({
      groupId: portraitGroup.group.groupId,
      primaryArtifactId: portrait.artifactId,
    })

    await bindCardArtifact({ workspaceDir: workspace, projectId: PROJECT_ID, kind: 'character', name: '阿青', ref: null })
    const cleared = await loadProject(workspace, PROJECT_ID)
    expect(cleared.characters[0]?.portraitBinding).toBeUndefined()
    expect(cleared.characters[0]?.portraitFile).toBeUndefined()
    expect(await library.readBinding('character:阿青:portrait')).toBeUndefined()
  })
})

describe('产物删除与项目清理', () => {
  it('单个产物只移出候选组：其他版本文件保留，主选重定向绑定', async () => {
    const fix = await fixture()
    const key = `${fix.beatId}:firstFrame`
    await patchBeats(workspace, PROJECT_ID, {
      patches: [{ episode: 1, beat: 1, fields: { bindings: { firstFrame: { groupId: fix.groupId } } } }],
    })

    const removed = await removeArtifactFromGroup({
      workspaceDir: workspace,
      projectId: PROJECT_ID,
      groupId: fix.groupId,
      artifactId: fix.first,
    })
    expect(removed.remainingArtifactIds).toEqual([fix.second])
    expect(removed.newPrimaryArtifactId).toBe(fix.second)
    expect(removed.groupRemoved).toBe(false)
    const group = await fix.library.readGroup(fix.groupId)
    expect(group?.group.primaryArtifactId).toBe(fix.second)
    expect((await fix.library.readBinding(key))?.primaryArtifactId).toBe(fix.second)
    // 被移出的版本文件仍在，可以继续读取。
    const bytes = await fix.library.read(fix.first)
    expect(Buffer.from(bytes.bytes).equals(PNG)).toBe(true)

    const emptied = await removeArtifactFromGroup({
      workspaceDir: workspace,
      projectId: PROJECT_ID,
      groupId: fix.groupId,
      artifactId: fix.second,
    })
    expect(emptied.groupRemoved).toBe(true)
    expect(emptied.unbound).toEqual([key])
    expect(await fix.library.readGroup(fix.groupId)).toBeUndefined()
    expect(await fix.library.readBinding(key)).toBeUndefined()
    expect((await fix.library.read(fix.first)).artifact.artifactId).toBe(fix.first)
    expect((await fix.library.read(fix.second)).artifact.artifactId).toBe(fix.second)
  })

  it('删除项目调用 ArtifactStore.purge 并删除项目目录', async () => {
    const fix = await fixture()
    const unbound = await fix.library.readGroup(fix.groupId)
    expect(unbound).not.toBeUndefined()
    expect(await purgeProjectArtifacts(workspace, PROJECT_ID)).toEqual({ artifacts: 2, groups: 1, bindings: 0 })

    const service = new ProjectService(deps())
    const result = await service.deleteProject(PROJECT_ID, true)
    expect(result).toMatchObject({ ok: true, id: PROJECT_ID, artifacts: { artifacts: 0, groups: 0, bindings: 0 } })
    expect(await stat(projectDir(workspace, PROJECT_ID)).catch(() => null)).toBeNull()
  })

  it('没有产物目录的项目删除时返回零计数，不创建目录', async () => {
    await seedProject('prj_empty')
    const service = new ProjectService(deps())
    const result = await service.deleteProject('prj_empty', true)
    expect(result.artifacts).toEqual({ artifacts: 0, groups: 0, bindings: 0 })
    expect(await stat(projectDir(workspace, 'prj_empty')).catch(() => null)).toBeNull()
  })
})
