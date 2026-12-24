/**
 * StageService 服务级用例：新建、列表、读取、保存、删除、增量编辑与导出的安全规则。
 *
 * 依赖只搭实际用到的部分：`currentSettings().workspaceDir` 决定工作区，
 * 其余 deps 字段对这条路径无作用，用最小替身补齐。
 */
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DramaDeps } from '../src/app/deps.ts'
import { StageService } from '../src/app/stage-service.ts'
import type { StageDocument } from '../src/contract/stage.ts'
import { JobProjects } from '../src/jobs-adapters.ts'
import { defaultSettings } from '../src/settings.ts'
import { createProject, projectDir } from '../src/store.ts'

const PROJECT_ID = 'prj_stage_service'

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-stage-service-'))
  await createProject(workspace, {
    id: PROJECT_ID,
    title: '导演台服务',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 1,
  })
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

function service(ctx: unknown = { get: () => undefined }): StageService {
  const deps: DramaDeps = {
    ctx: ctx as Context,
    jobs: null,
    jobProjects: new JobProjects(),
    llm: {} as DramaDeps['llm'],
    toolbox: {} as DramaDeps['toolbox'],
    currentSettings: () => ({ ...defaultSettings(), workspaceDir: workspace }),
    replaceSettings: () => undefined,
    host: {} as DramaDeps['host'],
  }
  return new StageService(deps)
}

/** 带 DSH 模型网关假实现的宿主 Context（图片生成 3D 走它）。 */
function gatewayCtx(): Context {
  const glb = new Uint8Array(16)
  glb[0] = 0x67
  glb[1] = 0x6c
  glb[2] = 0x54
  glb[3] = 0x46
  new DataView(glb.buffer).setUint32(4, 2, true)
  const reply = `data:model/gltf-binary;base64,${Buffer.from(glb).toString('base64')}`
  return {
    llm: {
      listProviders: () => [{ id: 'dsh', name: 'DSH' }],
      listModels: async () => [{ id: 'hy3d-2.1', name: 'Hunyuan3D 2.1' }],
      prepareCall: async (config: { provider: string; model: string }) => ({
        config,
        stream: async function* () {
          yield { type: 'text-delta', index: 0, text: reply }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    },
    get: (name: string) => {
      if (name === 'awbotdshModelDefaults') return { get: (kind: string) => (kind === 'threeD' ? { provider: 'dsh', model: 'hy3d-2.1' } : null) }
      if (name === 'attachments') return { saveImage: async () => ({ id: 'att-1', mediaType: 'image/png', width: 8, height: 8, bytes: 16 }) }
      return undefined
    },
  } as unknown as Context
}

function stageFile(stageId: string): string {
  return join(projectDir(workspace, PROJECT_ID), 'stage', `${stageId}.json`)
}

/** 项目内 `stage/render` 下的文件名；目录不存在时为空数组。 */
async function renderFiles(): Promise<string[]> {
  try {
    return await readdir(join(projectDir(workspace, PROJECT_ID), 'stage', 'render'))
  } catch {
    return []
  }
}

describe('StageService 导演台服务', () => {
  it('createStage 在已有项目下落盘 stage/<id>.json，默认一个镜头', async () => {
    const document = await service().createStage(PROJECT_ID, '第一台')
    expect(document.title).toBe('第一台')
    expect(document.projectId).toBe(PROJECT_ID)
    expect(document.shots).toHaveLength(1)
    expect(document.activeShotId).toBe(document.shots[0]!.id)
    const onDisk = JSON.parse(await readFile(stageFile(document.id), 'utf8')) as StageDocument
    expect(onDisk.id).toBe(document.id)
    expect(onDisk.shots).toHaveLength(1)
  })

  it('createStage 对不存在的项目报错且不落盘', async () => {
    await expect(service().createStage('prj_missing', '幽灵')).rejects.toThrow(/不存在/)
    await expect(stat(join(workspace, 'prj_missing'))).rejects.toThrow()
  })

  it('listStages 列表带标题与镜头数，getStage 读取文档', async () => {
    const first = await service().createStage(PROJECT_ID, '甲')
    await service().createStage(PROJECT_ID, '乙')
    const listed = await service().listStages(PROJECT_ID) as {
      stages: Array<{ id: string; title: string; shotCount: number }>
      broken: string[]
    }
    expect(listed.stages.map(entry => entry.title).sort()).toEqual(['乙', '甲'])
    expect(listed.stages.every(entry => entry.shotCount === 1)).toBe(true)
    expect(listed.broken).toEqual([])
    await expect(service().getStage(PROJECT_ID, first.id)).resolves.toMatchObject({ id: first.id, title: '甲' })
  })

  it('getStage 对不存在的导演台报错', async () => {
    await expect(service().getStage(PROJECT_ID, 'stage_none')).rejects.toThrow('导演台 stage_none 不存在')
  })

  it('listStages 把坏 JSON 文件列为 broken', async () => {
    await service().createStage(PROJECT_ID, '正常')
    await mkdir(join(projectDir(workspace, PROJECT_ID), 'stage'), { recursive: true })
    await writeFile(join(projectDir(workspace, PROJECT_ID), 'stage', 'stage_bad.json'), '{not json')
    const listed = await service().listStages(PROJECT_ID) as { stages: unknown[]; broken: string[] }
    expect(listed.broken).toEqual(['stage_bad'])
    expect(listed.stages).toHaveLength(1)
    await expect(service().getStage(PROJECT_ID, 'stage_bad')).rejects.toThrow(/不是合法 JSON/)
  })

  it('saveStage 规范化不规范文档（缺字段、NaN、镜头超上限），schemaVersion 由服务端写死', async () => {
    const shots = [
      { id: 'shot-a', camera: { focalLength: Number.NaN }, timeline: { fps: 24, durationSeconds: 5 } },
      ...Array.from({ length: 30 }, (_, index) => ({ id: `shot-extra-${index}` })),
    ]
    const saved = await service().saveStage({
      schemaVersion: 1,
      id: 'stage_raw',
      projectId: PROJECT_ID,
      shots,
    })
    expect(saved.schemaVersion).toBe(2)
    expect(saved.title).toBe('未命名 3D')
    expect(saved.shots).toHaveLength(30)
    expect(saved.activeShotId).toBe('shot-a')
    expect(saved.shots[0]!.name).toBe('镜头')
    expect(saved.shots[0]!.camera.focalLength).toBe(42)
    const onDisk = JSON.parse(await readFile(stageFile('stage_raw'), 'utf8')) as StageDocument
    expect(onDisk.schemaVersion).toBe(2)
    expect(onDisk.shots).toHaveLength(30)
    expect(onDisk.shots[0]!.camera.focalLength).toBe(42)
  })

  it('editStage add-actor 增加角色并落盘', async () => {
    const created = await service().createStage(PROJECT_ID, '角色')
    const result = await service().editStage(PROJECT_ID, created.id, 'add-actor', { actorType: 'humanoid' }) as { stage: StageDocument }
    const actors = result.stage.shots[0]!.actors
    expect(actors).toHaveLength(1)
    expect(actors[0]!.kind).toBe('humanoid')
    expect(actors[0]!.name).toBe('人物')
    const reloaded = await service().getStage(PROJECT_ID, created.id)
    expect(reloaded.shots[0]!.actors).toHaveLength(1)
  })

  it('editStage set-timeline 缩短到容不下关键帧时抛错', async () => {
    const created = await service().createStage(PROJECT_ID, '时间轴')
    await service().editStage(PROJECT_ID, created.id, 'camera-key', { frame: 300 })
    await expect(service().editStage(PROJECT_ID, created.id, 'set-timeline', { durationSeconds: 1 }))
      .rejects.toThrow('时长容不下最后一个关键帧：至少需要 13 秒')
  })

  it('editStage 未知 action 抛错', async () => {
    const created = await service().createStage(PROJECT_ID, '未知')
    await expect(service().editStage(PROJECT_ID, created.id, 'explode-shot', {}))
      .rejects.toThrow('未知的导演台操作：explode-shot')
  })

  it('deleteStage 未确认时抛错，确认后删除文件', async () => {
    const created = await service().createStage(PROJECT_ID, '待删')
    await expect(service().deleteStage(PROJECT_ID, created.id, false))
      .rejects.toThrow('删除导演台需要确认：请传 confirm=true')
    await expect(stat(stageFile(created.id))).resolves.toBeDefined()
    await expect(service().deleteStage(PROJECT_ID, created.id, true)).resolves.toEqual({ deleted: created.id })
    await expect(stat(stageFile(created.id))).rejects.toThrow()
  })

  it('exportStage 对不属于该导演台的 shotId 抛错且不写文件', async () => {
    const created = await service().createStage(PROJECT_ID, '导出')
    await expect(service().exportStage({
      projectId: PROJECT_ID,
      stageId: created.id,
      shotId: 'shot-99',
      mime: 'video/mp4',
      base64: Buffer.from('video').toString('base64'),
    })).rejects.toThrow(`镜头 shot-99 不属于导演台 ${created.id}`)
    expect(await renderFiles()).toEqual([])
  })

  it('exportStage 对 application/zip 抛错且不写文件', async () => {
    const created = await service().createStage(PROJECT_ID, '压缩包')
    await expect(service().exportStage({
      projectId: PROJECT_ID,
      stageId: created.id,
      mime: 'application/zip',
      base64: Buffer.from('zip').toString('base64'),
    })).rejects.toThrow(/不能登记为白模素材/)
    expect(await renderFiles()).toEqual([])
  })

  it('generate3d 生成 GLB 并以 model actor 加入活动镜头', async () => {
    const created = await service(gatewayCtx()).createStage(PROJECT_ID, '图片生成')
    const result = await service(gatewayCtx()).generate3d({
      projectId: PROJECT_ID,
      stageId: created.id,
      imageBase64: 'data:image/png;base64,iVBORw0KGgo=',
      prompt: '一把椅子',
    })
    expect(result.ok).toBe(true)
    expect(result.artifact?.file).toMatch(/^stage\/models\/img3d-[a-z0-9]+\.glb$/)
    expect(result.actor?.kind).toBe('model')
    expect(result.stage?.shots[0]?.actors).toHaveLength(1)
    const actor = result.stage?.shots[0]?.actors[0]
    expect(actor?.kind).toBe('model')
    expect(actor?.name).toBe('一把椅子')
    expect(actor?.modelRef).toEqual({ type: 'file', file: result.artifact?.file })
    const reloaded = await service(gatewayCtx()).getStage(PROJECT_ID, created.id)
    expect(reloaded.shots[0]?.actors).toHaveLength(1)
    expect(reloaded.shots[0]?.actors[0]?.modelRef).toEqual({ type: 'file', file: result.artifact?.file })
  })

  it('generate3d 未配置 3D 模型时返回 ok=false，不修改导演台', async () => {
    const created = await service().createStage(PROJECT_ID, '未配置')
    const result = await service().generate3d({
      projectId: PROJECT_ID,
      stageId: created.id,
      imageBase64: 'data:image/png;base64,iVBORw0KGgo=',
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('3D 模型')
    expect(result.stage).toBeUndefined()
    const reloaded = await service().getStage(PROJECT_ID, created.id)
    expect(reloaded.shots[0]?.actors).toHaveLength(0)
  })
})
