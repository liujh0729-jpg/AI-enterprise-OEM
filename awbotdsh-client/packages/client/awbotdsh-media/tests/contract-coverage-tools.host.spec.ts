/**
 * Agent 工具表驱动契约覆盖（ARCHITECTURE.md §5.2、docs/CONTRACT.md §2）。
 *
 * 只断言稳定字段：工具名、必填参数、结果里的稳定 ID/告警/模型引用，
 * 以及 `creation_models` / `creation_tools` 分组别名的目录形状。
 * 不锁定描述文案与实现顺序。
 */
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { isToolResult } from '../src/contract/model.ts'
import type { CapabilityCatalogPayload } from '../src/models/model-catalog.ts'
import { CreationService } from '../src/service.ts'
import { toolboxTools } from '../src/toolbox/agent-tools.ts'
import { EXECUTORS } from '../src/toolbox/registry.ts'
import { TOOLS, agentToolName, CONTEXT_TOOL_ALIASES, TOOL_CONTEXTS } from '../src/toolbox/spec.ts'
import { dramaTools } from '../src/tools.ts'

type JsonSchema = {
  type?: string
  properties?: Record<string, { type?: string; enum?: readonly string[] }>
  required?: string[]
}

function schemaOf(definition: ToolDefinition): JsonSchema {
  return definition.parameters
}

function requiredOf(definition: ToolDefinition): string[] {
  return [...(schemaOf(definition).required ?? [])].sort()
}

const ABSOLUTE = /(?:^|[^A-Za-z0-9])(?:[A-Za-z]:[\\/]|\\\\[A-Za-z0-9]|\/(?:Users|home|root|tmp|var|Volumes|private)\/)/u

function expectNoAbsolutePaths(value: unknown, where = '$'): void {
  if (typeof value === 'string') { expect(value, where).not.toMatch(ABSOLUTE); return }
  if (Array.isArray(value)) { value.forEach((item, index) =>{  expectNoAbsolutePaths(item, `${where}[${String(index)}]`) }); return }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) expectNoAbsolutePaths(item, `${where}.${key}`)
  }
}

const CATALOG = {
  channels: [{ id: 'host', name: '宿主', modelCount: 1 }],
  models: [{
    id: 'host|seedream-4.0',
    modelId: 'seedream-4.0',
    name: 'Seedream 4.0',
    provider: 'host',
    channel: '宿主',
    inputModalities: [],
    capabilities: ['image'],
    capabilityBasis: ['model-id'],
    source: 'host',
  }],
  categories: [{ kind: 'image', label: '图片', modelIds: ['host|seedream-4.0'] }],
  modelDefaults: { global: {}, creation: { image: 'host|seedream-4.0' } },
  defaults: { global: {}, creation: { image: 'host|seedream-4.0' } },
  resolutionOptions: { image: [], video: [] },
  imageSizeOptions: [],
  qualityOptions: [],
  optionSource: 'default',
  pickers: { image: [], video: [], audio: [], music: [], asr: [], vision: [] },
  textModels: [],
  textSelection: null,
} as unknown as CapabilityCatalogPayload

const JOB = { id: 'job_1', status: 'running' }

/** 只装配本文件需要的方法；执行器自身的 schema/映射仍走真实代码。 */
function serviceStub(): CreationService {
  const service = Object.create(CreationService.prototype) as CreationService
  const methods: Record<string, unknown> = {
    check: vi.fn(async () => ({ ok: true, host: { text: 'deepseek-v4' }, workspace: 'C:\\Users\\me\\.dsh' })),
    projects: vi.fn(async () => [{ id: 'prj-a', title: 'A' }]),
    create: vi.fn(async () => ({ id: 'prj-a', title: 'A', sourceChars: 3 })),
    importFromPath: vi.fn(async () => ({ id: 'prj-a', title: 'A', sourceChars: 3 })),
    projectDetail: vi.fn(async () => ({ project: { id: 'prj-a' }, detail: {}, canvas: {}, configs: {}, jobs: [] })),
    sourceOf: vi.fn(async () => ({ project: { id: 'prj-a' }, source: '雨夜。', chapters: [] })),
    saveSourceOf: vi.fn(async () => ({ project: { id: 'prj-a' }, chapters: [] })),
    exportProject: vi.fn(async () => ({ dir: 'C:\\work\\prj-a\\export', relativeDir: 'export', files: ['README.md'] })),
    deleteProject: vi.fn(async () => ({ ok: true, id: 'prj-a', artifacts: 2 })),
    startIngest: vi.fn(() => JOB),
    startEpisodes: vi.fn(() => JOB),
    startStory: vi.fn(() => JOB),
    startScript: vi.fn(() => JOB),
    startPlan: vi.fn(() => JOB),
    startPrompts: vi.fn(() => JOB),
    startMedia: vi.fn(() => JOB),
    startRun: vi.fn(() => JOB),
    assetsOf: vi.fn(async () => ({
      root: 'C:\\work\\prj-a',
      text: { source: { relative: 'source.txt', path: 'C:\\work\\prj-a\\source.txt' } },
      media: {},
    })),
    mediaModels: vi.fn(async () => ({ selected: { apiKey: 'sk-secret' }, providers: [], text: null, media: { groups: {} } })),
    capabilityCatalog: vi.fn(async () => CATALOG),
    tosStatus: vi.fn(async () => ({ enabled: true, bucket: 'b', endpoint: '' })),
    tosTest: vi.fn(async () => ({ ok: true })),
    tosUpload: vi.fn(async () => ({ ok: true, key: 'k', url: 'https://example.test/k' })),
    researchMedia: vi.fn(async () => ({ platform: 'xhs', items: [{ title: 't' }] })),
    status: vi.fn(() => ({
      job: {
        id: 'job_1',
        projectId: 'prj-a',
        status: 'running',
        progress: '1/2',
        detail: '导出到 C:\\work\\prj-a\\export\\README.md',
        log: 'D:\\logs\\job_1.log',
        error: 'ENOENT: /Users/me/prj-a/out.log',
      },
    })),
    cancelJob: vi.fn(() => ({
      job: { id: 'job_1', status: 'running', cancel: 'requested', detail: '已停止：C:\\work\\prj-a\\out\\v.mp4' },
    })),
    resumeJob: vi.fn(() => ({ job: { id: 'job_2', status: 'running', resumedFrom: 'job_1' } })),
    toolboxRunNow: vi.fn(async () => ({ relative: 'out/result.bin', warnings: ['ok'], resolvedModels: ['seedream-4.0'] })),
    toolboxImport: vi.fn(async () => ({ relative: 'uploads/in.png', url: '/drama-media/prj-a/uploads/in.png' })),
    saveStyleOf: vi.fn(async () => ({ project: { id: 'prj-a' }, style: { aspectRatio: '9:16', targetEpisodes: 3, targetBeats: 8, genre: '悬疑' } })),
    promptPresets: vi.fn(async () => ({ projectId: 'prj-a', items: [{ key: 'story.style', group: 'text', default: 'd', value: 'v', isOverridden: true }] })),
    savePromptPreset: vi.fn(async () => ({ projectId: 'prj-a', items: [] })),
    beatContextOf: vi.fn(async () => ({ beatContext: { projectId: 'prj-a', episode: 1, beat: 1, title: '开场' } })),
    saveBeatContextOf: vi.fn(async () => ({ beatContext: { projectId: 'prj-a', episode: 1, beat: 1, title: '开场' } })),
    patchBeatsOf: vi.fn(async () => ({ projectId: 'prj-a', applied: [{ episode: 1, beat: 1 }], episodes: [], updatedAt: 'now' })),
    reorderBeatsOf: vi.fn(async () => ({ projectId: 'prj-a', episode: { index: 1, beats: [] }, removed: [] })),
    assetLink: vi.fn(async () => ({ url: 'https://example.test/a.png', channel: 'platform', entry: { id: 'asset-1' } })),
    syncAssets: vi.fn(async () => ({ synced: 2 })),
    createAssetFolder: vi.fn(async () => ({ id: 'folder-1', name: '参考图' })),
    deleteAssetFolder: vi.fn(async () => ({ removed: 1 })),
    removeAsset: vi.fn(async () => ({ removed: { id: 'asset-1' } })),
    listNodeAssetsOf: vi.fn(async () => ({ projectId: 'prj-a', entries: [{ id: 'node-asset-1', file: 'node-assets/n1/a.png' }] })),
    removeNodeAssetOf: vi.fn(async () => ({ projectId: 'prj-a', removed: { id: 'node-asset-1' } })),
    updateSettings: vi.fn(async () => ({ workspaceDir: 'C:\\Users\\me\\.dsh', aspectRatio: '16:9' })),
    getSettings: vi.fn(() => ({ workspaceDir: 'C:\\Users\\me\\.dsh', aspectRatio: '16:9' })),
    state: vi.fn(async () => ({ workspaceDir: 'C:\\Users\\me\\.dsh', projects: [], jobs: [], settings: { assetPublicBaseUrl: '' } })),
    saveAssetChannel: vi.fn(async () => ({ settings: { assetChannel: 'local' }, channel: { platform: { ready: true } } })),
    assetChannelTest: vi.fn(async () => ({ ok: true, channel: 'local', reachable: true, url: 'http://[240e::1]:3080/drama-asset/t' })),
    saveMediaKit: vi.fn(async () => ({ configured: true, masked: 'sk-****abcd', source: '本机凭据库' })),
    clearMediaKit: vi.fn(async () => ({ configured: false, masked: '', source: '' })),
    stageList: vi.fn(async () => ({ stages: [], broken: [] })),
    deleteStage: vi.fn(async () => ({ deleted: 'stage_1' })),
    exportStage: vi.fn(async () => ({ file: 'stage/render/a.mp4', url: '/drama-media/prj-a/stage/render/a.mp4', asset: { id: 'white-1' } })),
    importBlend: vi.fn(async () => ({ file: 'stage/models/a.glb', elapsedMs: 120 })),
    blenderStatus: vi.fn(async () => ({ available: true, version: '4.2' })),
    garmentEnv: vi.fn(async () => ({
      checkedAt: '2026-01-01T00:00:00.000Z',
      engineReady: true,
      viewportReady: true,
      simulationReady: true,
      detail: '',
      ready: true,
    })),
    garmentTemplates: vi.fn(() => [{ id: 'dress', name: '连衣裙', nameEn: 'Dress', pieceCount: 4 }]),
    model3dCatalog: vi.fn(async () => ({
      defaultModel: { provider: 'dsh', model: 'hy3d-2.1' },
      options: [{ id: 'dsh|hy3d-2.1', label: 'DSH / Hunyuan3D 2.1', provider: 'dsh', isDefault: true }],
    })),
    garmentGenerate3d: vi.fn(async () => ({
      ok: true,
      model: { provider: 'dsh', model: 'hy3d-2.1' },
      artifact: { file: 'stage/models/img3d-1.glb', url: '/drama-media/prj-a/stage/models/img3d-1.glb', format: 'glb', bytes: 16 },
      garment: { schemaVersion: 1, id: 'garment_1', projectId: 'prj-a', title: '图片生成款式', createdAt: 'now', updatedAt: 'now', pieces: [], sewings: [], fabrics: [], artifacts: [] },
    })),
    stageGenerate3d: vi.fn(async () => ({
      ok: true,
      model: { provider: 'dsh', model: 'hy3d-2.1' },
      artifact: { file: 'stage/models/img3d-1.glb', url: '/drama-media/prj-a/stage/models/img3d-1.glb', format: 'glb', bytes: 16 },
      stage: { id: 'stage_1', projectId: 'prj-a', title: '3D', shots: [] },
      actor: { id: 'model-1', name: '模型', kind: 'model' },
    })),
    garmentList: vi.fn(async () => ({ garments: [{ id: 'garment_1', title: '连衣裙', updatedAt: 'now', artifactCount: 0, pieceCount: 4 }], broken: [] })),
    garmentOf: vi.fn(async () => ({ schemaVersion: 1, id: 'garment_1', projectId: 'prj-a', title: '连衣裙', createdAt: 'now', updatedAt: 'now', pieces: [], sewings: [], fabrics: [], artifacts: [] })),
    createGarment: vi.fn(async () => ({ schemaVersion: 1, id: 'garment_2', projectId: 'prj-a', title: '新建', createdAt: 'now', updatedAt: 'now', pieces: [], sewings: [], fabrics: [], artifacts: [] })),
    saveGarment: vi.fn(async () => ({ schemaVersion: 1, id: 'garment_1', projectId: 'prj-a', title: '保存', createdAt: 'now', updatedAt: 'now', pieces: [], sewings: [], fabrics: [], artifacts: [] })),
    deleteGarment: vi.fn(async () => ({ deleted: 'garment_1' })),
    exportGarment: vi.fn(async () => ({ file: 'garment/garment_1/glb-1.glb', url: '/drama-media/prj-a/garment/garment_1/glb-1.glb', format: 'glb', source: '导出 GLB', createdAt: 'now' })),
    simulateGarment: vi.fn(async () => ({ ok: true, frames: 60, pieces: 4, vertices: 960 })),
    listWhiteModels: vi.fn(async () => ({ projectId: 'prj-a', whiteModels: [{ id: 'white-1', name: '预演', file: 'white-model/a.mp4', createdAt: 'now' }] })),
    importWhiteModel: vi.fn(async () => ({ asset: { id: 'white-1', name: '预演', file: 'white-model/a.mp4', createdAt: 'now' }, duplicated: false })),
    removeWhiteModel: vi.fn(async () => ({ removed: { id: 'white-1', name: '预演', file: 'white-model/a.mp4', createdAt: 'now' } })),
    planAipddCutAutomation: vi.fn(async () => ({ plan: { title: '开场', segments: [] } })),
    batchAipddCutAutomation: vi.fn(async () => ({ count: 2, automationIds: ['auto-1', 'auto-2'] })),
    cancelAipddCutAutomation: vi.fn(async () => ({ automation: { id: 'auto-1', status: 'cancelled' }, cancel: { ok: true } })),
    resumeAipddCutAutomation: vi.fn(async () => ({ job: JOB, automationId: 'auto-1' })),
    aipddcutAutomationPreview: vi.fn(async () => 'C:\\Users\\me\\.dsh\\awbotdsh-aipddcut\\automation\\auto-1\\preview.mp4'),
    openAipddCutEditor: vi.fn(async () => ({ id: 'jianying', name: '剪映专业版', path: 'C:\\Program Files\\JianyingPro\\JianyingPro.exe' })),
    aipddcutTemplateAction: vi.fn(async () => ({ ok: true, template: { id: 'tpl-1', name: '口播模板' } })),
    aipddcutPresetAction: vi.fn(async () => ({ ok: true, preset: { id: 'pre-1', name: '开场' } })),
    aipddcutDraftAction: vi.fn(async () => ({ ok: true, draft: { id: 'draft-1', installed: true } })),
    toolboxTasks: vi.fn(() => ({ tasks: [{ id: 'task_1', kind: 'image-generate', status: 'running' }] })),
    toolboxCancel: vi.fn(() => ({ task: { id: 'task_1', kind: 'image-generate', status: 'cancelled' } })),
  }
  Object.assign(service as unknown as Record<string, unknown>, methods)
  return service
}

const exec = (): never => ({ signal: new AbortController().signal, agent: undefined }) as never

/** 图像能力：与编辑器「AI图像工具」同源，外加只在工具箱/MCP 暴露的图层拆分。 */
const IMAGE_KINDS: ReadonlySet<string> = new Set([
  'image-generate', 'image-edit', 'image-watermark', 'image-restore', 'image-smart-erase',
  'image-layer-split', 'image-cutout', 'image-expand', 'image-face-swap', 'image-outfit',
  'image-inpaint', 'image-style', 'image-bg-replace', 'image-describe', 'image-colorize',
  'image-product-shot', 'image-id-photo', 'image-sketch-to-image',
])

describe('drama_* 工具 schema', () => {
  const REQUIRED: ReadonlyArray<readonly [string, string[]]> = [
    ['drama_check', []],
    ['drama_projects', []],
    ['drama_project', ['projectId']],
    ['drama_ingest', ['projectId']],
    ['drama_episodes', ['projectId']],
    ['drama_story', ['projectId']],
    ['drama_script', ['projectId']],
    ['drama_plan', ['projectId']],
    ['drama_prompts', ['projectId']],
    ['drama_media', ['kind', 'projectId']],
    ['drama_run', ['projectId']],
    ['drama_assets', ['projectId']],
    ['drama_models', []],
    ['creation_models', []],
    ['drama_tos', []],
    ['drama_research', ['keyword', 'platform']],
    ['drama_status', []],
    ['drama_cancel', ['jobId']],
    ['drama_resume', ['jobId']],
    ['drama_canvas', ['action', 'projectId']],
    ['drama_node_config', ['action', 'projectId']],
    // 按上下文暴露的新别名：action 必填；projectId 只在底层操作需要时必填。
    ['creation_project', ['action']],
    ['creation_story', ['action', 'projectId']],
    ['creation_canvas', ['action', 'projectId']],
    ['creation_generate', ['action', 'projectId']],
    ['creation_job', ['action']],
    ['creation_library', ['action']],
    ['creation_stage', ['action']],
    ['creation_garment', ['action']],
    ['creation_style', ['action', 'projectId']],
    ['creation_prompt_preset', ['action', 'projectId']],
    ['creation_beat', ['action', 'projectId']],
    ['creation_asset', ['action', 'projectId']],
    ['creation_settings', ['action']],
    ['creation_white_model', ['action', 'projectId']],
    ['creation_aipddcut_automation', ['action']],
  ]

  it('名字集合稳定且每个 schema 都是对象', () => {
    const definitions = dramaTools(serviceStub())
    expect(definitions.map(definition => definition.name).sort()).toEqual(REQUIRED.map(([name]) => name).sort())
    for (const definition of definitions) {
      expect(definition.description.trim(), definition.name).not.toBe('')
      expect(schemaOf(definition).type, definition.name).toBe('object')
      expect(typeof schemaOf(definition).properties, definition.name).toBe('object')
    }
  })

  it.each(REQUIRED)('%s 的必填参数', (name, required) => {
    const definition = dramaTools(serviceStub()).find(item => item.name === name)
    expect(definition, name).toBeDefined()
    expect(requiredOf(definition!)).toEqual(required)
    for (const key of required) expect(schemaOf(definition!).properties?.[key], `${name}.${key}`).toBeDefined()
  })

  it('模型与工具箱分组枚举保持契约值', () => {
    const definitions = dramaTools(serviceStub())
    const models = schemaOf(definitions.find(item => item.name === 'creation_models')!)
    expect(models.properties?.kind?.enum).toEqual(['image', 'video', 'audio', 'music', 'asr', 'vision'])
  })
})

interface ExecuteCase {
  readonly case: string
  readonly tool: string
  readonly args?: Record<string, unknown>
  readonly keys: readonly string[]
  readonly exact?: readonly string[]
  readonly rejects?: RegExp
}

const EXECUTE: readonly ExecuteCase[] = [
  { case: 'drama_check 只回状态', tool: 'drama_check', keys: ['ok', 'host'] },
  { case: 'drama_projects list', tool: 'drama_projects', args: { action: 'list' }, keys: ['projects'] },
  { case: 'drama_projects create', tool: 'drama_projects', args: { action: 'create', title: 'A' }, keys: ['project', 'next'] },
  { case: 'drama_projects import', tool: 'drama_projects', args: { action: 'import', path: 'C:\\book.txt' }, keys: ['project', 'next'] },
  { case: 'drama_project detail', tool: 'drama_project', args: { action: 'detail', projectId: 'prj-a' }, keys: ['canvas', 'configs', 'jobs', 'project'] },
  { case: 'drama_project source', tool: 'drama_project', args: { action: 'source', projectId: 'prj-a' }, keys: ['chapters', 'project', 'source'] },
  { case: 'drama_project save_source', tool: 'drama_project', args: { action: 'save_source', projectId: 'prj-a', text: 'x' }, keys: ['chapters', 'project'] },
  // 导出只回项目相对目录与文件名；本机 `dir` 不再出现（见下方专项断言）。
  { case: 'drama_project export', tool: 'drama_project', args: { action: 'export', projectId: 'prj-a' }, keys: ['files', 'relativeDir'], exact: ['files', 'relativeDir'] },
  { case: 'drama_project delete', tool: 'drama_project', args: { action: 'delete', projectId: 'prj-a', confirm: true }, keys: ['artifacts', 'id', 'ok'] },
  { case: 'drama_ingest', tool: 'drama_ingest', args: { projectId: 'prj-a' }, keys: ['job'] },
  { case: 'drama_episodes', tool: 'drama_episodes', args: { projectId: 'prj-a', count: 2 }, keys: ['job'] },
  { case: 'drama_story', tool: 'drama_story', args: { projectId: 'prj-a', episode: 1 }, keys: ['job'] },
  { case: 'drama_script', tool: 'drama_script', args: { projectId: 'prj-a' }, keys: ['job'] },
  { case: 'drama_plan', tool: 'drama_plan', args: { projectId: 'prj-a', kind: 'characters' }, keys: ['job'] },
  { case: 'drama_prompts', tool: 'drama_prompts', args: { projectId: 'prj-a' }, keys: ['job'] },
  { case: 'drama_media', tool: 'drama_media', args: { projectId: 'prj-a', kind: 'frames' }, keys: ['job'] },
  { case: 'drama_run', tool: 'drama_run', args: { projectId: 'prj-a', through: 'text' }, keys: ['job'] },
  { case: 'drama_assets 去路径', tool: 'drama_assets', args: { projectId: 'prj-a' }, keys: ['media', 'text'] },
  { case: 'drama_models 不含 settings 快照', tool: 'drama_models', keys: ['media', 'providers', 'text'] },
  { case: 'drama_tos status', tool: 'drama_tos', args: { action: 'status' }, keys: ['bucket', 'enabled'] },
  { case: 'drama_tos test', tool: 'drama_tos', args: { action: 'test' }, keys: ['ok'] },
  { case: 'drama_tos upload', tool: 'drama_tos', args: { action: 'upload', projectId: 'prj-a', relative: 'a.png' }, keys: ['key', 'ok', 'url'] },
  { case: 'drama_research', tool: 'drama_research', args: { platform: 'xhs', keyword: '选题' }, keys: ['items', 'platform'] },
  { case: 'drama_status', tool: 'drama_status', args: { jobId: 'job_1' }, keys: ['job'] },
  { case: 'drama_cancel', tool: 'drama_cancel', args: { jobId: 'job_1' }, keys: ['job'] },
  { case: 'drama_resume', tool: 'drama_resume', args: { jobId: 'job_1' }, keys: ['job'] },
  { case: 'creation_stage create 缺 projectId 报错', tool: 'creation_stage', args: { action: 'create' }, keys: [], rejects: /projectId/u },
  { case: 'creation_stage delete', tool: 'creation_stage', args: { action: 'delete', projectId: 'prj-a', stageId: 'stage_1', confirm: true }, keys: ['deleted'] },
  { case: 'creation_stage blender_status', tool: 'creation_stage', args: { action: 'blender_status' }, keys: ['available', 'version'] },
  { case: 'creation_garment env', tool: 'creation_garment', args: { action: 'env' }, keys: ['checkedAt', 'engineReady', 'viewportReady', 'simulationReady', 'ready'] },
  { case: 'creation_garment templates', tool: 'creation_garment', args: { action: 'templates' }, keys: ['templates'] },
  { case: 'creation_garment catalog3d', tool: 'creation_garment', args: { action: 'catalog3d' }, keys: ['defaultModel', 'options'] },
  { case: 'creation_garment generate3d', tool: 'creation_garment', args: { action: 'generate3d', projectId: 'prj-a', imageBase64: 'data:image/png;base64,AAAA' }, keys: ['ok', 'model', 'artifact', 'garment'] },
  { case: 'creation_garment generate3d 缺 imageBase64 报错', tool: 'creation_garment', args: { action: 'generate3d', projectId: 'prj-a' }, keys: [], rejects: /imageBase64/u },
  { case: 'creation_stage generate3d', tool: 'creation_stage', args: { action: 'generate3d', projectId: 'prj-a', stageId: 'stage_1', imageBase64: 'data:image/png;base64,AAAA' }, keys: ['ok', 'model', 'artifact', 'stage', 'actor'] },
  { case: 'creation_stage generate3d 缺 stageId 报错', tool: 'creation_stage', args: { action: 'generate3d', projectId: 'prj-a', imageBase64: 'data:image/png;base64,AAAA' }, keys: [], rejects: /stageId/u },
  { case: 'creation_stage generate3d 缺 imageBase64 报错', tool: 'creation_stage', args: { action: 'generate3d', projectId: 'prj-a', stageId: 'stage_1' }, keys: [], rejects: /imageBase64/u },
  { case: 'creation_garment list', tool: 'creation_garment', args: { action: 'list', projectId: 'prj-a' }, keys: ['garments'] },
  { case: 'creation_garment create', tool: 'creation_garment', args: { action: 'create', projectId: 'prj-a', title: '新建' }, keys: ['garment'] },
  { case: 'creation_garment get', tool: 'creation_garment', args: { action: 'get', projectId: 'prj-a', garmentId: 'garment_1' }, keys: ['garment'] },
  { case: 'creation_garment save', tool: 'creation_garment', args: { action: 'save', projectId: 'prj-a', document: { id: 'garment_1', projectId: 'prj-a', title: '保存' } }, keys: ['garment'] },
  { case: 'creation_garment delete', tool: 'creation_garment', args: { action: 'delete', projectId: 'prj-a', garmentId: 'garment_1', confirm: true }, keys: ['deleted'] },
  { case: 'creation_garment export', tool: 'creation_garment', args: { action: 'export', projectId: 'prj-a', garmentId: 'garment_1', format: 'glb' }, keys: ['file', 'url', 'format'] },
  { case: 'creation_garment simulate', tool: 'creation_garment', args: { action: 'simulate', projectId: 'prj-a', garmentId: 'garment_1', frames: 30 }, keys: ['ok', 'frames', 'pieces', 'vertices'] },
  { case: 'creation_garment list 缺 projectId 报错', tool: 'creation_garment', args: { action: 'list' }, keys: [], rejects: /projectId/u },
  { case: 'creation_garment get 缺 garmentId 报错', tool: 'creation_garment', args: { action: 'get', projectId: 'prj-a' }, keys: [], rejects: /garmentId/u },
  { case: 'creation_garment export 缺 format 报错', tool: 'creation_garment', args: { action: 'export', projectId: 'prj-a' }, keys: [], rejects: /format/u },
  { case: 'creation_style get', tool: 'creation_style', args: { action: 'get', projectId: 'prj-a' }, keys: ['project'] },
  { case: 'creation_style save', tool: 'creation_style', args: { action: 'save', projectId: 'prj-a', styleJson: '{"aspectRatio":"9:16"}' }, keys: ['project', 'style'] },
  { case: 'creation_style save 缺 styleJson 报错', tool: 'creation_style', args: { action: 'save', projectId: 'prj-a' }, keys: [], rejects: /styleJson/u },
  { case: 'creation_prompt_preset list', tool: 'creation_prompt_preset', args: { action: 'list', projectId: 'prj-a' }, keys: ['items', 'projectId'] },
  { case: 'creation_prompt_preset save', tool: 'creation_prompt_preset', args: { action: 'save', projectId: 'prj-a', key: 'story.style', valueJson: '"更紧凑"' }, keys: ['items', 'projectId'] },
  { case: 'creation_beat context', tool: 'creation_beat', args: { action: 'context', projectId: 'prj-a', episode: 1, beat: 1 }, keys: ['beatContext'] },
  { case: 'creation_beat save_context', tool: 'creation_beat', args: { action: 'save_context', projectId: 'prj-a', episode: 1, beat: 1, fieldsJson: '{"title":"开场"}' }, keys: ['beatContext'] },
  { case: 'creation_beat patch', tool: 'creation_beat', args: { action: 'patch', projectId: 'prj-a', fieldsJson: '[{"episode":1,"beat":1,"fields":{"title":"x"}}]' }, keys: ['applied', 'episodes', 'projectId', 'updatedAt'] },
  { case: 'creation_beat reorder', tool: 'creation_beat', args: { action: 'reorder', projectId: 'prj-a', episode: 1, orderJson: '[2,1]' }, keys: ['episode', 'projectId', 'removed'] },
  { case: 'creation_asset link', tool: 'creation_asset', args: { action: 'link', projectId: 'prj-a', relative: 'uploads/in.png' }, keys: ['channel', 'entry', 'url'] },
  { case: 'creation_asset node_assets', tool: 'creation_asset', args: { action: 'node_assets', projectId: 'prj-a', nodeId: 'n1' }, keys: ['entries', 'projectId'] },
  { case: 'creation_settings get 去本机路径', tool: 'creation_settings', args: { action: 'get' }, keys: ['settings', 'state'] },
  { case: 'creation_settings update 去本机路径', tool: 'creation_settings', args: { action: 'update', patchJson: '{"aspectRatio":"16:9"}' }, keys: ['aspectRatio'] },
  { case: 'creation_settings mediakit_clear 只回掩码', tool: 'creation_settings', args: { action: 'mediakit_clear' }, keys: ['configured', 'masked', 'source'] },
  { case: 'creation_white_model list', tool: 'creation_white_model', args: { action: 'list', projectId: 'prj-a' }, keys: ['projectId', 'whiteModels'] },
  { case: 'creation_white_model import', tool: 'creation_white_model', args: { action: 'import', projectId: 'prj-a', path: '/tmp/a.mp4' }, keys: ['asset', 'duplicated'] },
  { case: 'creation_aipddcut_automation plan', tool: 'creation_aipddcut_automation', args: { action: 'plan', brief: '秋季新品' }, keys: ['plan'] },
  { case: 'creation_aipddcut_automation batch', tool: 'creation_aipddcut_automation', args: { action: 'batch', payloadJson: '{"briefs":["A","B"]}' }, keys: ['automationIds', 'count'] },
  { case: 'creation_aipddcut_automation cancel', tool: 'creation_aipddcut_automation', args: { action: 'cancel', automationId: 'auto-1' }, keys: ['automation', 'cancel'] },
  { case: 'creation_aipddcut_automation resume', tool: 'creation_aipddcut_automation', args: { action: 'resume', automationId: 'auto-1' }, keys: ['automationId', 'job'] },
  { case: 'creation_aipddcut_automation preview 只回文件名', tool: 'creation_aipddcut_automation', args: { action: 'preview', automationId: 'auto-1' }, keys: ['automationId', 'file'], exact: ['automationId', 'file'] },
  { case: 'creation_aipddcut_automation open_editor 去安装路径', tool: 'creation_aipddcut_automation', args: { action: 'open_editor', editor: 'jianying' }, keys: ['editor', 'ok'] },
  { case: 'creation_aipddcut_automation template', tool: 'creation_aipddcut_automation', args: { action: 'template', payloadJson: '{"action":"create","name":"口播"}' }, keys: ['ok', 'template'] },
  { case: 'creation_aipddcut_automation preset', tool: 'creation_aipddcut_automation', args: { action: 'preset', payloadJson: '{"action":"rename","presetId":"pre-1","name":"开场"}' }, keys: ['ok', 'preset'] },
  { case: 'creation_aipddcut_automation draft', tool: 'creation_aipddcut_automation', args: { action: 'draft', payloadJson: '{"action":"install","id":"draft-1"}' }, keys: ['draft', 'ok'] },
  { case: 'creation_aipddcut_automation cancel 缺 id 报错', tool: 'creation_aipddcut_automation', args: { action: 'cancel' }, keys: [], rejects: /automationId/u },
  { case: 'creation_aipddcut_automation draft 缺子动作报错', tool: 'creation_aipddcut_automation', args: { action: 'draft', payloadJson: '{}' }, keys: [], rejects: /payloadJson\.action/u },
  {
    case: 'creation_models 目录视图',
    tool: 'creation_models',
    keys: ['artifactIds', 'categories', 'channels', 'defaults', 'entries', 'textSelection', 'warnings'],
    exact: ['artifactIds', 'categories', 'channels', 'defaults', 'entries', 'textSelection', 'warnings'],
  },
  {
    case: 'creation_models 解析能力',
    tool: 'creation_models',
    args: { kind: 'image' },
    keys: ['artifactIds', 'choice', 'resolvedModel', 'warnings'],
  },
  { case: 'creation_models 缺默认模型报错', tool: 'creation_models', args: { kind: 'video' }, keys: [], rejects: /设置 → 模型/u },
  { case: 'drama_plan 未知 kind 报错', tool: 'drama_plan', args: { projectId: 'prj-a', kind: 'nope' }, keys: [], rejects: /invalid arguments|kind/u },
  { case: 'drama_assets 缺 projectId 报错', tool: 'drama_assets', args: {}, keys: [], rejects: /projectId/u },
]

describe('drama_* 工具结果形状', () => {
  it.each(EXECUTE)('$case', async (testCase) => {
    const definitions = dramaTools(serviceStub())
    const definition = definitions.find(item => item.name === testCase.tool)
    expect(definition, testCase.tool).toBeDefined()
    const run = definition!.execute(testCase.args ?? {}, exec())

    if (testCase.rejects !== undefined) {
      await expect(run).rejects.toThrow(testCase.rejects)
      return
    }
    const parsed = JSON.parse(await run as string) as Record<string, unknown>
    if (testCase.exact !== undefined) expect(Object.keys(parsed).sort()).toEqual([...testCase.exact].sort())
    else expect(Object.keys(parsed)).toEqual(expect.arrayContaining([...testCase.keys]))
    expectNoAbsolutePaths(parsed)
  })

  it('drama_models / creation_models 不外泄设置快照', async () => {
    const definitions = dramaTools(serviceStub())
    for (const name of ['drama_models', 'creation_models']) {
      const output = await definitions.find(item => item.name === name)!.execute({}, exec())
      expect(output).not.toContain('sk-secret')
      expect(JSON.parse(output as string)).not.toHaveProperty('selected')
    }
  })

  it('drama_project export 只回项目相对目录，导出能力不变', async () => {
    const definitions = dramaTools(serviceStub())
    const parsed = JSON.parse(await definitions.find(item => item.name === 'drama_project')!
      .execute({ action: 'export', projectId: 'prj-a' }, exec()) as string) as Record<string, unknown>
    expect(parsed).not.toHaveProperty('dir')
    expect(parsed.relativeDir).toBe('export')
    expect(parsed.files).toEqual(['README.md'])
    expectNoAbsolutePaths(parsed)
  })

  it('drama_status / drama_cancel 的 detail、log、error 统一脱敏且字段名不变', async () => {
    const definitions = dramaTools(serviceStub())
    const status = JSON.parse(await definitions.find(item => item.name === 'drama_status')!
      .execute({ jobId: 'job_1' }, exec()) as string) as { job: Record<string, unknown> }
    expect(status.job).toEqual({
      id: 'job_1',
      projectId: 'prj-a',
      status: 'running',
      progress: '1/2',
      detail: '导出到 <path>',
      log: '<path>',
      error: 'ENOENT: <path>',
    })
    expectNoAbsolutePaths(status)

    const cancelled = JSON.parse(await definitions.find(item => item.name === 'drama_cancel')!
      .execute({ jobId: 'job_1' }, exec()) as string) as { job: Record<string, unknown> }
    expect(cancelled.job).toEqual({
      id: 'job_1',
      status: 'running',
      cancel: 'requested',
      detail: '已停止：<path>',
    })
    expectNoAbsolutePaths(cancelled)
  })
})

describe('creation_* 上下文别名', () => {
  interface AliasCase {
    readonly alias: string
    readonly aliasArgs: Record<string, unknown>
    readonly legacy: string
    readonly legacyArgs: Record<string, unknown>
    readonly keys: readonly string[]
  }

  /** 每个别名动作都必须转发到对应旧工具，并保持结果逐字相同。 */
  const ALIAS: readonly AliasCase[] = [
    { alias: 'creation_project', aliasArgs: { action: 'list' }, legacy: 'drama_projects', legacyArgs: { action: 'list' }, keys: ['projects'] },
    { alias: 'creation_project', aliasArgs: { action: 'create', title: 'A' }, legacy: 'drama_projects', legacyArgs: { action: 'create', title: 'A' }, keys: ['project', 'next'] },
    { alias: 'creation_project', aliasArgs: { action: 'import', path: 'C:\\book.txt' }, legacy: 'drama_projects', legacyArgs: { action: 'import', path: 'C:\\book.txt' }, keys: ['project', 'next'] },
    { alias: 'creation_project', aliasArgs: { action: 'detail', projectId: 'prj-a' }, legacy: 'drama_project', legacyArgs: { action: 'detail', projectId: 'prj-a' }, keys: ['canvas', 'configs', 'jobs', 'project'] },
    { alias: 'creation_project', aliasArgs: { action: 'source', projectId: 'prj-a' }, legacy: 'drama_project', legacyArgs: { action: 'source', projectId: 'prj-a' }, keys: ['chapters', 'project', 'source'] },
    { alias: 'creation_project', aliasArgs: { action: 'save_source', projectId: 'prj-a', text: 'x' }, legacy: 'drama_project', legacyArgs: { action: 'save_source', projectId: 'prj-a', text: 'x' }, keys: ['chapters', 'project'] },
    { alias: 'creation_project', aliasArgs: { action: 'export', projectId: 'prj-a' }, legacy: 'drama_project', legacyArgs: { action: 'export', projectId: 'prj-a' }, keys: ['files', 'relativeDir'] },
    { alias: 'creation_project', aliasArgs: { action: 'delete', projectId: 'prj-a', confirm: true }, legacy: 'drama_project', legacyArgs: { action: 'delete', projectId: 'prj-a', confirm: true }, keys: ['artifacts', 'id', 'ok'] },
    { alias: 'creation_story', aliasArgs: { action: 'ingest', projectId: 'prj-a' }, legacy: 'drama_ingest', legacyArgs: { projectId: 'prj-a' }, keys: ['job'] },
    { alias: 'creation_story', aliasArgs: { action: 'episodes', projectId: 'prj-a', count: 2 }, legacy: 'drama_episodes', legacyArgs: { projectId: 'prj-a', count: 2 }, keys: ['job'] },
    { alias: 'creation_story', aliasArgs: { action: 'story', projectId: 'prj-a', episode: 1 }, legacy: 'drama_story', legacyArgs: { projectId: 'prj-a', episode: 1 }, keys: ['job'] },
    { alias: 'creation_story', aliasArgs: { action: 'script', projectId: 'prj-a' }, legacy: 'drama_script', legacyArgs: { projectId: 'prj-a' }, keys: ['job'] },
    { alias: 'creation_story', aliasArgs: { action: 'plan', projectId: 'prj-a', kind: 'characters' }, legacy: 'drama_plan', legacyArgs: { projectId: 'prj-a', kind: 'characters' }, keys: ['job'] },
    { alias: 'creation_story', aliasArgs: { action: 'prompts', projectId: 'prj-a' }, legacy: 'drama_prompts', legacyArgs: { projectId: 'prj-a' }, keys: ['job'] },
    { alias: 'creation_canvas', aliasArgs: { action: 'detail', projectId: 'prj-a' }, legacy: 'drama_project', legacyArgs: { action: 'detail', projectId: 'prj-a' }, keys: ['canvas', 'configs'] },
    { alias: 'creation_generate', aliasArgs: { action: 'media', projectId: 'prj-a', kind: 'frames' }, legacy: 'drama_media', legacyArgs: { projectId: 'prj-a', kind: 'frames' }, keys: ['job'] },
    { alias: 'creation_generate', aliasArgs: { action: 'run', projectId: 'prj-a', through: 'text' }, legacy: 'drama_run', legacyArgs: { projectId: 'prj-a', through: 'text' }, keys: ['job'] },
    { alias: 'creation_job', aliasArgs: { action: 'status', jobId: 'job_1' }, legacy: 'drama_status', legacyArgs: { jobId: 'job_1' }, keys: ['job'] },
    { alias: 'creation_job', aliasArgs: { action: 'cancel', jobId: 'job_1' }, legacy: 'drama_cancel', legacyArgs: { jobId: 'job_1' }, keys: ['job'] },
    { alias: 'creation_library', aliasArgs: { action: 'assets', projectId: 'prj-a' }, legacy: 'drama_assets', legacyArgs: { projectId: 'prj-a' }, keys: ['media', 'text'] },
    { alias: 'creation_library', aliasArgs: { action: 'tos_status' }, legacy: 'drama_tos', legacyArgs: { action: 'status' }, keys: ['bucket', 'enabled'] },
    { alias: 'creation_library', aliasArgs: { action: 'tos_test' }, legacy: 'drama_tos', legacyArgs: { action: 'test' }, keys: ['ok'] },
    { alias: 'creation_library', aliasArgs: { action: 'tos_upload', projectId: 'prj-a', relative: 'a.png' }, legacy: 'drama_tos', legacyArgs: { action: 'upload', projectId: 'prj-a', relative: 'a.png' }, keys: ['key', 'ok', 'url'] },
  ]

  it('别名 schema 声明 action 枚举', () => {
    const definitions = dramaTools(serviceStub())
    const enumOf = (name: string): readonly string[] | undefined =>
      schemaOf(definitions.find(item => item.name === name)!).properties?.action?.enum
    expect(enumOf('creation_project')).toEqual(['list', 'create', 'import', 'detail', 'source', 'save_source', 'export', 'delete'])
    expect(enumOf('creation_story')).toEqual(['ingest', 'episodes', 'story', 'script', 'plan', 'prompts'])
    expect(enumOf('creation_canvas')).toEqual(['detail'])
    expect(enumOf('creation_generate')).toEqual(['media', 'run'])
    expect(enumOf('creation_job')).toEqual(['status', 'cancel', 'resume'])
    expect(enumOf('creation_library')).toEqual(['assets', 'tos_status', 'tos_test', 'tos_upload'])
  })

  it.each(ALIAS)('$alias 与 $legacy 结果逐字相同', async (testCase) => {
    const definitions = dramaTools(serviceStub())
    const aliasDefinition = definitions.find(item => item.name === testCase.alias)
    const legacyDefinition = definitions.find(item => item.name === testCase.legacy)
    expect(aliasDefinition, testCase.alias).toBeDefined()
    expect(legacyDefinition, testCase.legacy).toBeDefined()
    const aliasOutput = await aliasDefinition!.execute(testCase.aliasArgs, exec())
    const legacyOutput = await legacyDefinition!.execute(testCase.legacyArgs, exec())
    // 结果不重新裁剪、不改写：旧工具的输出原样返回。
    expect(aliasOutput).toBe(legacyOutput)
    const parsed = JSON.parse(aliasOutput as string) as Record<string, unknown>
    expect(Object.keys(parsed)).toEqual(expect.arrayContaining([...testCase.keys]))
    expectNoAbsolutePaths(parsed)
  })

  it('未知 action 统一拒绝并给出合法集合', async () => {
    const definitions = dramaTools(serviceStub())
    for (const alias of CONTEXT_TOOL_ALIASES) {
      const definition = definitions.find(item => item.name === alias)!
      // schema 的 action 枚举先拒绝；枚举里再出现未知值由路由表兜底报错。
      await expect(definition.execute({ action: 'nope' }, exec()), alias).rejects.toThrow(/"action" must be one of/u)
    }
  })

  it('上下文元数据覆盖全部已注册工具且别名归入自身上下文', () => {
    const registered = [...dramaTools(serviceStub()), ...toolboxTools(serviceStub())].map(definition => definition.name)
    expect(new Set(registered).size).toBe(registered.length)
    for (const name of registered) expect(TOOL_CONTEXTS[name], name).toBeDefined()
    for (const alias of CONTEXT_TOOL_ALIASES) expect(TOOL_CONTEXTS[alias], alias).toBe(alias)
    expect(TOOL_CONTEXTS['drama_story']).toBe('creation_story')
    expect(TOOL_CONTEXTS['drama_media']).toBe('creation_generate')
    expect(TOOL_CONTEXTS['drama_status']).toBe('creation_job')
    expect(TOOL_CONTEXTS['drama_assets']).toBe('creation_library')
    expect(TOOL_CONTEXTS['aipdd_drama_image_generate']).toBe('creation_tools')
    expect(TOOL_CONTEXTS['creation_models']).toBe('creation_models')
  })
})

describe('creation_tools / aipdd_drama_* 工具', () => {
  it('每个 kind 都有 aipdd_drama_* 且声明 projectId', () => {
    const definitions = toolboxTools(serviceStub())
    const aipdd = definitions.filter(definition => definition.name.startsWith('aipdd_drama_'))
    expect([...aipdd.map(definition => definition.name)].sort()).toEqual(TOOLS.map(tool => agentToolName(tool.kind)).sort())
    for (const definition of aipdd) {
      expect(definition.description.trim(), definition.name).not.toBe('')
      expect(schemaOf(definition).type, definition.name).toBe('object')
      expect(schemaOf(definition).properties?.projectId?.type, definition.name).toBe('string')
    }
  })

  it('缺 projectId 在 schema 校验阶段统一拒绝', async () => {
    const definitions = toolboxTools(serviceStub())
    for (const definition of definitions.filter(item => item.name.startsWith('aipdd_drama_'))) {
      const run = definition.execute({}, exec())
      await expect(run, definition.name).rejects.toThrow(/invalid arguments/u)
      await expect(run, definition.name).rejects.toThrow(/projectId/u)
    }
  })

  it('aipdd_drama_* schema 把 projectId 标为必填', () => {
    for (const definition of toolboxTools(serviceStub()).filter(item => item.name.startsWith('aipdd_drama_'))) {
      expect(schemaOf(definition).required, definition.name).toContain('projectId')
      expect(requiredOf(definition), definition.name).toContain('projectId')
    }
  })

  it.each(TOOLS.map(tool => [tool.kind, agentToolName(tool.kind)] as const))(
    '%s 执行结果收敛为 ToolResult',
    async (kind, name) => {
      const definitions = toolboxTools(serviceStub())
      // 图像能力的 schema 与编辑器面板同源：源图与模型必填（见 image-abilities.host.spec.ts）。
      const args: Record<string, unknown> = IMAGE_KINDS.has(kind)
        ? { projectId: 'prj-a', model: 'host|seedream-4.0', prompt: 'p', images: ['toolbox/uploads/a.png'] }
        : { projectId: 'prj-a' }
      const raw = await definitions.find(item => item.name === name)!.execute(args, exec()) as string
      const parsed = JSON.parse(raw) as Record<string, unknown>
      expect(isToolResult(parsed)).toBe(true)
      expect(parsed.artifactIds).toEqual(['out/result.bin'])
      expect(parsed.warnings).toEqual(['ok'])
      expect(parsed.resolvedModel).toEqual({ provider: 'aipdd', model: 'seedream-4.0' })
      expect(kind).toBeTruthy()
      expectNoAbsolutePaths(parsed)
    },
  )

  it('creation_tools list / describe 目录形状', async () => {
    const definitions = toolboxTools(serviceStub())
    const alias = definitions.find(item => item.name === 'creation_tools')
    expect(alias).toBeDefined()
    const schema = schemaOf(alias!)
    expect(schema.properties?.action?.enum).toEqual(['list', 'describe'])
    expect(requiredOf(alias!)).toEqual([])

    const listed = JSON.parse(await alias!.execute({ action: 'list' }, exec()) as string) as Record<string, unknown>
    expect(Object.keys(listed).sort()).toEqual(['artifactIds', 'context', 'contexts', 'tools', 'warnings'])
    const tools = listed.tools as Array<Record<string, unknown>>
    expect(tools.map(entry => entry.tool)).toEqual(TOOLS.map(tool => agentToolName(tool.kind)))
    for (const entry of tools) expect(Object.keys(entry).sort()).toEqual(['available', 'context', 'kind', 'modelKind', 'modelRequired', 'tool'])
    // 旁路上下文表列出全部已注册工具（旧名 + 上下文别名）；工具箱工具仍归 creation_tools。
    const contexts = listed.contexts as Array<{ tool: string; context: string }>
    expect(contexts.map(entry => entry.tool)).toEqual([...contexts.map(entry => entry.tool)].sort())
    for (const aliasName of CONTEXT_TOOL_ALIASES) expect(contexts.find(entry => entry.tool === aliasName)?.context).toBe(aliasName)
    expect(contexts.find(entry => entry.tool === 'aipdd_drama_image_generate')?.context).toBe('creation_tools')
    expect(contexts.find(entry => entry.tool === 'drama_story')?.context).toBe('creation_story')
    for (const entry of tools) expect(contexts.find(item => item.tool === entry.tool)?.context).toBe('creation_tools')

    const described = JSON.parse(await alias!.execute({ action: 'describe', kind: 'image-generate' }, exec()) as string) as Record<string, unknown>
    expect(Object.keys(described).sort()).toEqual([
      'artifactIds', 'context', 'fields', 'kind', 'modelKind', 'modelRequired', 'tool', 'warnings',
    ])
    expect(described.tool).toBe('aipdd_drama_image_generate')
    expect(described.context).toBe('creation_tools')
    expect(described.modelRequired).toBe(true)
    await expect(alias!.execute({ action: 'describe', kind: 'nope' }, exec())).rejects.toThrow(/未知工具/u)

    // tool 参数可直接查旧名/别名的上下文。
    const legacy = JSON.parse(await alias!.execute({ action: 'describe', tool: 'drama_story' }, exec()) as string) as Record<string, unknown>
    expect(legacy).toEqual({ artifactIds: [], warnings: [], tool: 'drama_story', context: 'creation_story' })
    const aliasContext = JSON.parse(await alias!.execute({ action: 'describe', tool: 'creation_project' }, exec()) as string) as Record<string, unknown>
    expect(aliasContext).toEqual({ artifactIds: [], warnings: [], tool: 'creation_project', context: 'creation_project' })
    await expect(alias!.execute({ action: 'describe', tool: 'nope' }, exec())).rejects.toThrow(/未知工具/u)
  })

  it('creation_toolbox_task list / cancel', async () => {
    const definitions = toolboxTools(serviceStub())
    const taskTool = definitions.find(item => item.name === 'creation_toolbox_task')
    expect(taskTool).toBeDefined()
    expect(requiredOf(taskTool!)).toEqual([])
    expect(schemaOf(taskTool!).properties?.action?.enum).toEqual(['list', 'cancel'])

    const listed = JSON.parse(await taskTool!.execute({ action: 'list', projectId: 'prj-a' }, exec()) as string) as { tasks: Array<Record<string, unknown>> }
    expect(listed.tasks.map(task => task.id)).toEqual(['task_1'])
    const cancelled = JSON.parse(await taskTool!.execute({ action: 'cancel', taskId: 'task_1' }, exec()) as string) as { task: Record<string, unknown> }
    expect(cancelled.task.status).toBe('cancelled')
    await expect(taskTool!.execute({ action: 'cancel' }, exec())).rejects.toThrow(/taskId/u)
    // schema 的 action 枚举先拒绝未知值；执行体只做兜底。
    await expect(taskTool!.execute({ action: 'nope' }, exec())).rejects.toThrow(/"action" must be one of/u)
  })

  it('EXECUTORS 覆盖全部声明 kind（目录与执行器同源）', () => {
    expect(Object.keys(EXECUTORS).sort()).toEqual(TOOLS.map(tool => tool.kind).sort())
  })
})
