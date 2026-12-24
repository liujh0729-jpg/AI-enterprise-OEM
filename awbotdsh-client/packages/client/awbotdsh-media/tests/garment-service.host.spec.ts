/**
 * 3D 服装设计（GarmentService）服务级用例：内置版型模板、款式 CRUD、
 * 内置引擎环境报告、宿主端 PBD 布料模拟与导出（GLB/GLTF/OBJ/STL/DXF/版型 JSON/快照。
 *
 * 不依赖任何外部 Style3D 或 UE 安装：全部由插件自身实现。
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DramaDeps } from '../src/app/deps.ts'
import { GarmentService } from '../src/app/garment-service.ts'
import { JobProjects } from '../src/jobs-adapters.ts'
import { defaultSettings } from '../src/settings.ts'
import { createProject, projectDir } from '../src/store.ts'

const PROJECT_ID = 'prj_garment_service'

let workspace = ''

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'awbotdsh-garment-service-'))
  await createProject(workspace, {
    id: PROJECT_ID,
    title: '服装设计服务',
    source: '',
    aspectRatio: '16:9',
    targetEpisodes: 1,
    targetBeats: 1,
  })
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

function deps(ctx: Partial<Context> = {}): DramaDeps {
  return {
    ctx: ctx as Context,
    jobs: null,
    jobProjects: new JobProjects(),
    llm: {} as DramaDeps['llm'],
    toolbox: {} as DramaDeps['toolbox'],
    currentSettings: () => ({ ...defaultSettings(), workspaceDir: workspace }),
    replaceSettings: () => undefined,
    host: {} as DramaDeps['host'],
  }
}

function service(ctx: Partial<Context> = {}): GarmentService {
  return new GarmentService(deps(ctx))
}

/** 最小 GLB 字节：魔数 glTF + 版本 2。 */
function sampleGlb(): Uint8Array {
  const bytes = new Uint8Array(16)
  bytes[0] = 0x67
  bytes[1] = 0x6c
  bytes[2] = 0x54
  bytes[3] = 0x46
  new DataView(bytes.buffer).setUint32(4, 2, true)
  return bytes
}

const PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgo='

/** 带 DSH 模型网关假实现的宿主 Context（3D 生成走它）。 */
interface FakeGatewayOptions {
  readonly reply?: string
  readonly modelDefaults?: Record<string, { provider: string; model: string } | null>
}

function fakeGatewayCtx(options: FakeGatewayOptions = {}): Context {
  const reply = options.reply ?? `data:model/gltf-binary;base64,${Buffer.from(sampleGlb()).toString('base64')}`
  const savedImages: Array<{ data: Uint8Array; mediaType: string }> = []
  const ctx = {
    llm: {
      listProviders: () => [{ id: 'dsh', name: 'DSH' }],
      listModels: async (provider: string) => (provider === 'dsh' ? [{ id: 'hy3d-2.1', name: 'Hunyuan3D 2.1' }] : []),
      prepareCall: async (config: { provider: string; model: string }) => ({
        config,
        stream: async function* () {
          yield { type: 'text-delta', index: 0, text: reply }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    },
    get: (name: string) => {
      if (name === 'awbotdshModelDefaults') return { get: (kind: string) => options.modelDefaults?.[kind] ?? null }
      if (name === 'attachments') {
        return {
          saveImage: async (input: { data: Uint8Array; mediaType: string }) => {
            savedImages.push(input)
            return { id: `att-${savedImages.length}`, mediaType: input.mediaType, width: 8, height: 8, bytes: input.data.byteLength }
          },
        }
      }
      return undefined
    },
  } as unknown as Context
  return ctx
}

function garmentFile(id: string): string {
  return join(projectDir(workspace, PROJECT_ID), 'garment', `${id}.json`)
}

describe('GarmentService 款式管理（内置版型）', () => {
  it('envReport 始终就绪：内置引擎不依赖外部软件', async () => {
    const report = await service().envReport()
    expect(report).toMatchObject({ engineReady: true, viewportReady: true, simulationReady: true, detail: '', ready: true })
    expect(report.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('templates 列出 5 个内置版型模板，每个都带版片', () => {
    const templates = service().templates()
    expect(templates.map(item => item.id)).toEqual(['tee', 'dress', 'shirt', 'trousers', 'skirt'])
    for (const template of templates) {
      expect(template.pieceCount).toBeGreaterThan(0)
      expect(template.name).not.toBe('')
      expect(template.nameEn).not.toBe('')
    }
  })

  it('createGarment 在已有项目下落盘 garment/<id>.json，默认使用连衣裙模板并带面料/摆位/模拟参数', async () => {
    const document = await service().createGarment(PROJECT_ID, '')
    expect(document.title).toBe('未命名服装')
    expect(document.projectId).toBe(PROJECT_ID)
    expect(document.avatarPreset).toBe('female-m')
    expect(document.pieces.map(piece => piece.id)).toEqual(['piece_bodice', 'piece_skirt', 'piece_sleeve_l', 'piece_sleeve_r'])
    expect(document.sewings.length).toBe(3)
    expect(document.fabrics.length).toBeGreaterThanOrEqual(5)
    expect(document.activeFabricId).toBe('fabric_cotton')
    expect(document.arrangement).toMatchObject({ showAvatar: true, scale: 1, offsetY: 0 })
    expect(document.simulate).toMatchObject({ iterations: 80, gravity: 9.8 })
    expect(document.artifacts).toEqual([])
    const onDisk = JSON.parse(await readFile(garmentFile(document.id), 'utf8')) as { id: string; title: string; pieces: unknown[] }
    expect(onDisk.id).toBe(document.id)
    expect(onDisk.title).toBe('未命名服装')
    expect(onDisk.pieces.length).toBe(4)
  })

  it('createGarment 支持按模板新建（tee），未知模板报可操作错误', async () => {
    const document = await service().createGarment(PROJECT_ID, 'T恤', 'tee')
    expect(document.pieces.map(piece => piece.region)).toEqual(['torso', 'leftSleeve', 'rightSleeve'])
    await expect(service().createGarment(PROJECT_ID, '未知', 'nonexistent')).rejects.toThrow(/未知的版型模板/)
  })

  it('createGarment 对不存在的项目报错', async () => {
    await expect(service().createGarment('prj_missing', '幽灵')).rejects.toThrow(/不存在/)
  })

  it('listGarments 列出摘要（含版片数），getGarment 读回，saveGarment 更新版型与面料', async () => {
    const created = await service().createGarment(PROJECT_ID, '连衣裙')
    const listed = await service().listGarments(PROJECT_ID)
    expect(listed.garments).toHaveLength(1)
    expect(listed.garments[0]).toMatchObject({ id: created.id, title: '连衣裙', artifactCount: 0, pieceCount: 4 })
    const edited = {
      ...created,
      title: '连衣裙 v2',
      note: '加腰带',
      activeFabricId: 'fabric_silk',
      pieces: created.pieces.map(piece => (piece.id === 'piece_skirt' ? { ...piece, ease: 0.12 } : piece)),
    }
    const saved = await service().saveGarment(edited)
    expect(saved.title).toBe('连衣裙 v2')
    expect(saved.note).toBe('加腰带')
    expect(saved.activeFabricId).toBe('fabric_silk')
    const loaded = await service().getGarment(PROJECT_ID, created.id)
    expect(loaded.pieces.find(piece => piece.id === 'piece_skirt')?.ease).toBe(0.12)
  })

  it('旧版文档（只有 title/artifacts）读取时补齐默认版型，仍可 3D 试衣', async () => {
    const created = await service().createGarment(PROJECT_ID, '旧款式')
    const legacy = { schemaVersion: 1, id: created.id, projectId: PROJECT_ID, title: '旧款式', createdAt: created.createdAt, updatedAt: created.updatedAt, artifacts: [] }
    const saved = await service().saveGarment(legacy)
    expect(saved.pieces.length).toBe(4)
    expect(saved.fabrics.length).toBeGreaterThanOrEqual(5)
    expect(saved.avatarPreset).toBe('female-m')
  })

  it('deleteGarment 需要 confirm=true，删除后列表为空且产物目录一并清理', async () => {
    const created = await service().createGarment(PROJECT_ID, '待删除')
    await expect(service().deleteGarment(PROJECT_ID, created.id, false)).rejects.toThrow(/confirm=true/)
    await expect(service().deleteGarment(PROJECT_ID, created.id, true)).resolves.toEqual({ deleted: created.id })
    const listed = await service().listGarments(PROJECT_ID)
    expect(listed.garments).toEqual([])
  })

  it('getGarment 读取不存在的款式报可操作错误', async () => {
    await expect(service().getGarment(PROJECT_ID, 'garment_missing')).rejects.toThrow(/不存在/)
  })
})

describe('GarmentService 内置模拟与导出', () => {
  it('simulateGarment 在宿主端跑 PBD 解算并返回帧数/版片数/顶点数', async () => {
    const created = await service().createGarment(PROJECT_ID, '模拟测试')
    const summary = await service().simulateGarment({ projectId: PROJECT_ID, garmentId: created.id, frames: 20 })
    expect(summary.ok).toBe(true)
    expect(summary.frames).toBe(20)
    expect(summary.pieces).toBe(4)
    // 每片 (24+1)*(16+1)=425 个顶点。
    expect(summary.vertices).toBe(4 * 425)
  })

  it('exportGarment 生成 GLB 二进制文件并登记到款式文档', async () => {
    const created = await service().createGarment(PROJECT_ID, '导出测试')
    const artifact = await service().exportGarment({ projectId: PROJECT_ID, garmentId: created.id, format: 'glb' })
    expect(artifact.format).toBe('glb')
    expect(artifact.file).toMatch(new RegExp(`^garment/${created.id}/glb-[a-z0-9]+\\.glb$`))
    expect(artifact.url).toContain(`/drama-media/${PROJECT_ID}/garment/`)
    const bytes = await readFile(join(projectDir(workspace, PROJECT_ID), artifact.file))
    expect(bytes.subarray(0, 4).toString('ascii')).toBe('glTF')
    expect(bytes.readUInt32LE(4)).toBe(2)
    expect(artifact.bytes).toBe(bytes.length)
    const loaded = await service().getGarment(PROJECT_ID, created.id)
    expect(loaded.artifacts).toHaveLength(1)
    expect(loaded.artifacts[0]?.file).toBe(artifact.file)
  })

  it('exportGarment 支持 gltf/obj/stl/dxf/patternJson，并带可模拟帧数', async () => {
    const created = await service().createGarment(PROJECT_ID, '多格式')
    const gltf = await service().exportGarment({ projectId: PROJECT_ID, garmentId: created.id, format: 'gltf' })
    const gltfText = await readFile(join(projectDir(workspace, PROJECT_ID), gltf.file), 'utf8')
    expect(JSON.parse(gltfText)).toMatchObject({ asset: { version: '2.0' } })
    const obj = await service().exportGarment({ projectId: PROJECT_ID, garmentId: created.id, format: 'obj', frame: 5 })
    const objText = await readFile(join(projectDir(workspace, PROJECT_ID), obj.file), 'utf8')
    expect(objText).toContain('g piece_bodice')
    expect(objText).toContain('f ')
    const stl = await service().exportGarment({ projectId: PROJECT_ID, garmentId: created.id, format: 'stl' })
    const stlText = await readFile(join(projectDir(workspace, PROJECT_ID), stl.file), 'utf8')
    expect(stlText).toContain('facet normal')
    const dxf = await service().exportGarment({ projectId: PROJECT_ID, garmentId: created.id, format: 'dxf' })
    const dxfText = await readFile(join(projectDir(workspace, PROJECT_ID), dxf.file), 'utf8')
    expect(dxfText).toContain('POLYLINE')
    const json = await service().exportGarment({ projectId: PROJECT_ID, garmentId: created.id, format: 'patternJson' })
    const jsonText = await readFile(join(projectDir(workspace, PROJECT_ID), json.file), 'utf8')
    expect(JSON.parse(jsonText)).toMatchObject({ format: 'awbotdsh-garment-pattern', version: 1 })
    const loaded = await service().getGarment(PROJECT_ID, created.id)
    expect(loaded.artifacts).toHaveLength(5)
  })

  it('exportGarment 的 snapshot/previewVideo 需要渲染内容（base64），缺失时报可操作错误', async () => {
    const created = await service().createGarment(PROJECT_ID, '快照')
    await expect(service().exportGarment({ projectId: PROJECT_ID, garmentId: created.id, format: 'snapshot' }))
      .rejects.toThrow(/3D 视口渲染/)
    const artifact = await service().exportGarment({
      projectId: PROJECT_ID,
      garmentId: created.id,
      format: 'snapshot',
      base64: Buffer.from('png-bytes').toString('base64'),
    })
    expect(artifact.file).toMatch(new RegExp(`^garment/${created.id}/snapshot-[a-z0-9]+\\.png$`))
    expect(artifact.bytes).toBe('png-bytes'.length)
  })

  async function expectRejected(format: string): Promise<void> {
    const created = await service().createGarment(PROJECT_ID, '格式')
    await expect(service().exportGarment({ projectId: PROJECT_ID, garmentId: created.id, format: format as never }))
      .rejects.toThrow(/不支持的导出格式/)
  }

  it('exportGarment 拒绝不支持的格式', async () => {
    await expectRejected('unknown')
  })
})

describe('GarmentService 图片生成 3D', () => {
  it('model3dCatalog 返回模型网关里的模型与分类默认', async () => {
    const ctx = fakeGatewayCtx({ modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } } })
    const catalog = await service(ctx).model3dCatalog()
    expect(catalog.defaultModel).toEqual({ provider: 'dsh', model: 'hy3d-2.1' })
    expect(catalog.options).toEqual([
      { id: 'dsh|hy3d-2.1', label: 'DSH / Hunyuan3D 2.1', provider: 'dsh', isDefault: true },
    ])
  })

  it('generate3d 未配置 3D 模型时返回 ok=false 与可操作错误', async () => {
    const ctx = fakeGatewayCtx()
    const result = await service(ctx).generate3d({ projectId: PROJECT_ID, imageBase64: PNG_DATA_URL })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('3D 模型')
    expect(result.garment).toBeUndefined()
  })

  it('generate3d 不传 garmentId 时新建款式，并把模型登记为参考模型与产物', async () => {
    const ctx = fakeGatewayCtx({ modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } } })
    const result = await service(ctx).generate3d({ projectId: PROJECT_ID, imageBase64: PNG_DATA_URL, prompt: '连衣裙' })
    expect(result.ok).toBe(true)
    expect(result.model).toEqual({ provider: 'dsh', model: 'hy3d-2.1' })
    expect(result.artifact?.file).toMatch(/^stage\/models\/img3d-[a-z0-9]+\.glb$/)
    expect(result.garment).toBeDefined()
    expect(result.garment?.title).toBe('图片生成款式')
    expect(result.garment?.referenceModel).toMatchObject({ file: result.artifact?.file, format: 'glb', source: '图片生成 3D' })
    expect(result.garment?.artifacts[0]).toMatchObject({ file: result.artifact?.file, format: 'glb' })
    const loaded = await service(ctx).getGarment(PROJECT_ID, result.garment!.id)
    expect(loaded.referenceModel?.file).toBe(result.artifact?.file)
    expect(loaded.artifacts).toHaveLength(1)
  })

  it('generate3d 带 garmentId 时把模型登记到已有款式并保留原版型', async () => {
    const ctx = fakeGatewayCtx({ modelDefaults: { threeD: { provider: 'dsh', model: 'hy3d-2.1' } } })
    const created = await service(ctx).createGarment(PROJECT_ID, '连衣裙')
    const result = await service(ctx).generate3d({ projectId: PROJECT_ID, garmentId: created.id, imageBase64: PNG_DATA_URL })
    expect(result.ok).toBe(true)
    expect(result.garment?.id).toBe(created.id)
    expect(result.garment?.title).toBe('连衣裙')
    expect(result.garment?.pieces).toHaveLength(created.pieces.length)
    expect(result.garment?.referenceModel?.file).toBe(result.artifact?.file)
    const listed = await service(ctx).listGarments(PROJECT_ID)
    expect(listed.garments[0]).toMatchObject({ id: created.id, artifactCount: 1 })
  })
})

describe('GarmentService 导入 3D 模型', () => {
  it('importGarmentModel 把 GLB 写入 garment/<id>/ 并登记为舞台物件', async () => {
    const created = await service().createGarment(PROJECT_ID, '导入模型')
    expect(created.stageProps).toEqual([])
    const bytes = sampleGlb()
    const result = await service().importGarmentModel({
      projectId: PROJECT_ID,
      garmentId: created.id,
      base64: Buffer.from(bytes).toString('base64'),
      format: 'glb',
      name: 'chair.glb',
    })
    expect(result.prop.kind).toBe('model')
    expect(result.prop.name).toBe('chair')
    expect(result.prop.model?.format).toBe('glb')
    expect(result.prop.model?.file).toMatch(new RegExp(`^garment/${created.id}/model-[a-z0-9]+\.glb$`))
    expect(result.prop.model?.url).toContain(`/drama-media/${PROJECT_ID}/garment/`)
    expect(result.garment.stageProps).toHaveLength(1)
    expect(result.garment.stageProps?.[0]?.id).toBe(result.prop.id)
    const onDisk = await readFile(join(projectDir(workspace, PROJECT_ID), result.prop.model!.file))
    expect(Array.from(onDisk.subarray(0, 4))).toEqual([0x67, 0x6c, 0x54, 0x46])
    const loaded = await service().getGarment(PROJECT_ID, created.id)
    expect(loaded.stageProps?.[0]?.model?.file).toBe(result.prop.model?.file)
  })

  it('importGarmentModel 支持 gltf / fbx，拒绝不支持的格式、空内容与非法 base64', async () => {
    const created = await service().createGarment(PROJECT_ID, '格式校验')
    const gltf = await service().importGarmentModel({
      projectId: PROJECT_ID, garmentId: created.id, base64: 'Z2xURg==', format: 'GLTF', name: 'model.gltf',
    })
    expect(gltf.prop.model?.format).toBe('gltf')
    expect(gltf.prop.model?.file).toMatch(/\.gltf$/)
    const fbx = await service().importGarmentModel({
      projectId: PROJECT_ID, garmentId: created.id, base64: 'Z2xURg==', format: 'fbx', name: 'model.fbx',
    })
    expect(fbx.prop.model?.format).toBe('fbx')
    expect(fbx.garment.stageProps).toHaveLength(2)
    await expect(service().importGarmentModel({
      projectId: PROJECT_ID, garmentId: created.id, base64: 'Z2xURg==', format: 'obj',
    })).rejects.toThrow(/不支持的模型格式/)
    await expect(service().importGarmentModel({
      projectId: PROJECT_ID, garmentId: created.id, base64: '', format: 'glb',
    })).rejects.toThrow(/内容为空/)
    await expect(service().importGarmentModel({
      projectId: PROJECT_ID, garmentId: created.id, base64: '不是 base64', format: 'glb',
    })).rejects.toThrow(/base64/)
    await expect(service().importGarmentModel({
      projectId: PROJECT_ID, garmentId: 'garment_missing', base64: 'Z2xURg==', format: 'glb',
    })).rejects.toThrow(/不存在/)
  })
})
