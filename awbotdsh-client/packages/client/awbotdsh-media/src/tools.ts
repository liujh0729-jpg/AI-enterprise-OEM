import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ParameterPropertySpec, ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { CreationService } from './service.js'
import { scrub } from './api/job-events.js'
import { modelToolView, resolveDirectoryModel, type CapabilityCatalogPayload } from './models/model-catalog.js'
import { MODEL_TOOL_ALIAS, type ContextToolAlias } from './toolbox/spec.js'
import { stripInternalPaths } from './toolbox/result.js'
import type { ToolMediaKind } from './toolbox/models.js'

const tool: typeof defineTool = defineTool

// schema 的 type 与 render 的块类型必须是字面量，否则被推断成 string 后无法满足 ValueSchemaSpec / ContentBlock。
const output = {
  schema: { type: 'string' } as const,
  render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }],
}

function json(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

function text(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value.trim() : ''
}

function numberOr(args: Record<string, unknown>, key: string): number | undefined {
  const value = Number(args[key])
  return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined
}

/** 任务视图里可能夹带本机路径的文本字段；字段名与状态保持不变。 */
const JOB_TEXT_KEYS = new Set(['detail', 'log', 'error'])

/**
 * 任务结果的结果裁剪：`detail` / `log` / `error` 里的盘符与 POSIX 绝对路径
 * 一律替换为 `<path>`，与 HTTP 边界共用 {@link scrub} 这一条规则；
 * 其余字段原样保留，任务状态与字段名都不改。
 */
function redactJobText(value: unknown, redact = false): unknown {
  if (typeof value === 'string') return redact ? scrub(value) : value
  if (Array.isArray(value)) return value.map(item => redactJobText(item, redact))
  if (value === null || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) out[key] = redactJobText(item, redact || JOB_TEXT_KEYS.has(key))
  return out
}

/**
 * 按上下文暴露的别名动作：只把 `action` 翻译成既有工具及其 `action`。
 *
 * 执行直接复用目标工具的 `execute`，结果与旧名逐字相同；不复制任何模型/项目逻辑。
 */
interface ContextToolRoute {
  /** 别名上的 action 值。 */
  readonly action: string
  /** 目标工具名（`drama_*`）。 */
  readonly tool: string
  /** 目标工具的 action；省略表示目标工具没有 action 参数。 */
  readonly targetAction?: string
}

interface ContextToolSpec {
  readonly name: ContextToolAlias
  readonly description: string
  readonly parameters: Readonly<Record<string, ParameterPropertySpec>>
  readonly routes: readonly ContextToolRoute[]
}

function actionParameter(actions: readonly string[]): ParameterPropertySpec {
  return { type: 'string', enum: [...actions], required: true, description: `操作：${actions.join(' / ')}` }
}

const requiredProjectId: ParameterPropertySpec = { type: 'string', required: true, description: '项目 id（必填）' }

/** 上下文别名 → 既有 `drama_*` 工具与 action；旧名继续独立注册。 */
const CONTEXT_TOOL_SPECS: readonly ContextToolSpec[] = [
  {
    name: 'creation_project',
    description: '创作项目（creation_project）：list 列项目；create 新建（可带 source）；import 从本机 txt/md 导入；detail/source/save_source/export/delete 针对单个项目。等价于 drama_projects / drama_project，结果一致；旧名保留。',
    parameters: {
      action: actionParameter(['list', 'create', 'import', 'detail', 'source', 'save_source', 'export', 'delete']),
      projectId: { type: 'string', description: '项目 id；list/create/import 可省略' },
      title: { type: 'string', description: '项目标题' },
      source: { type: 'string', description: 'create 时可选的小说正文' },
      path: { type: 'string', description: 'import 时的本机小说文件路径，只支持 .txt / .md / .markdown / .text' },
      targetEpisodes: { type: 'integer', description: '目标集数' },
      text: { type: 'string', description: 'save_source 时的正文' },
      confirm: { type: 'boolean', description: 'delete 时必须为 true' },
    },
    routes: [
      { action: 'list', tool: 'drama_projects', targetAction: 'list' },
      { action: 'create', tool: 'drama_projects', targetAction: 'create' },
      { action: 'import', tool: 'drama_projects', targetAction: 'import' },
      { action: 'detail', tool: 'drama_project', targetAction: 'detail' },
      { action: 'source', tool: 'drama_project', targetAction: 'source' },
      { action: 'save_source', tool: 'drama_project', targetAction: 'save_source' },
      { action: 'export', tool: 'drama_project', targetAction: 'export' },
      { action: 'delete', tool: 'drama_project', targetAction: 'delete' },
    ],
  },
  {
    name: 'creation_story',
    description: '创作故事（creation_story）：ingest 解析小说、episodes 分集、story 分集故事、script 剧本、plan 人物/场景/道具、prompts 提示词。等价于 drama_ingest / drama_episodes / drama_story / drama_script / drama_plan / drama_prompts，结果一致。',
    parameters: {
      action: actionParameter(['ingest', 'episodes', 'story', 'script', 'plan', 'prompts']),
      projectId: requiredProjectId,
      episode: { type: 'integer', description: '集数，从 1 开始' },
      count: { type: 'integer', description: 'episodes 时的集数' },
      notes: { type: 'string', description: 'story 时的优化要求' },
      story: { type: 'string', description: 'story 时直接保存的故事正文' },
      beats: { type: 'integer', description: 'script 时的目标 beat 数' },
      kind: { type: 'string', enum: ['characters', 'scenes', 'props'], description: 'plan 时的规划类型' },
    },
    routes: [
      { action: 'ingest', tool: 'drama_ingest' },
      { action: 'episodes', tool: 'drama_episodes' },
      { action: 'story', tool: 'drama_story' },
      { action: 'script', tool: 'drama_script' },
      { action: 'plan', tool: 'drama_plan' },
      { action: 'prompts', tool: 'drama_prompts' },
    ],
  },
  {
    name: 'creation_canvas',
    description: '创作画布（creation_canvas）：detail 读取项目画布位置与节点配置。等价于 drama_project(action=detail)，结果一致。',
    parameters: {
      action: actionParameter(['detail']),
      projectId: requiredProjectId,
    },
    routes: [
      { action: 'detail', tool: 'drama_project', targetAction: 'detail' },
    ],
  },
  {
    name: 'creation_generate',
    description: '生成任务（creation_generate）：media 生成定妆照/场景图/首帧/视频/配音/合成/增强（kind 必填），run 一键生产。等价于 drama_media / drama_run，结果一致。',
    parameters: {
      action: actionParameter(['media', 'run']),
      projectId: requiredProjectId,
      kind: { type: 'string', enum: ['portraits', 'scenes', 'frames', 'videos', 'audio', 'compose', 'enhance'], description: 'media 时的媒体阶段' },
      episode: { type: 'integer', description: '只处理某一集；省略处理全部' },
      force: { type: 'boolean', description: 'true 表示覆盖已有产物' },
      resolution: { type: 'string', description: '仅 enhance：目标短边' },
      engine: { type: 'string', enum: ['auto', 'volc', 'local'], description: '仅 enhance：引擎' },
      through: { type: 'string', enum: ['text', 'media', 'final'], description: 'run 跑到哪一步，默认 text' },
      targetEpisodes: { type: 'integer', description: 'run 覆盖目标集数' },
      targetBeats: { type: 'integer', description: 'run 覆盖每集 beat 数' },
    },
    routes: [
      { action: 'media', tool: 'drama_media' },
      { action: 'run', tool: 'drama_run' },
    ],
  },
  {
    name: 'creation_job',
    description: '任务（creation_job）：status 查询任务或项目状态，cancel 取消任务。等价于 drama_status / drama_cancel，结果一致。',
    parameters: {
      action: actionParameter(['status', 'cancel']),
      projectId: { type: 'string', description: '项目 id；status 时只看该项目' },
      jobId: { type: 'string', description: '任务 id' },
    },
    routes: [
      { action: 'status', tool: 'drama_status' },
      { action: 'cancel', tool: 'drama_cancel' },
    ],
  },
  {
    name: 'creation_library',
    description: '素材与产物（creation_library）：assets 列出项目产物；tos_status / tos_test / tos_upload 走火山 TOS。等价于 drama_assets / drama_tos，结果一致。',
    parameters: {
      action: actionParameter(['assets', 'tos_status', 'tos_test', 'tos_upload']),
      projectId: { type: 'string', description: '项目 id；assets 与 tos_upload 必填' },
      relative: { type: 'string', description: 'tos_upload 时的项目内相对路径' },
      path: { type: 'string', description: 'tos_upload 时的项目内相对路径（与 relative 相同）；本机绝对路径会被拒绝' },
      key: { type: 'string', description: 'tos_upload 时可选的对象 key' },
    },
    routes: [
      { action: 'assets', tool: 'drama_assets' },
      { action: 'tos_status', tool: 'drama_tos', targetAction: 'status' },
      { action: 'tos_test', tool: 'drama_tos', targetAction: 'test' },
      { action: 'tos_upload', tool: 'drama_tos', targetAction: 'upload' },
    ],
  },
]

/** 别名只做路由：把 action 换成目标工具的 action 后调用其 `execute`。 */
function contextTool(spec: ContextToolSpec, targets: ReadonlyMap<string, ToolDefinition>): ToolDefinition {
  const routes = new Map(spec.routes.map(route => [route.action, route]))
  return tool({
    name: spec.name,
    description: spec.description,
    parameters: { ...spec.parameters },
    output,
    async execute(rawArgs, exec) {
      // 参数表按 unknown 校验：宿主可能传 null 或数组，都不能当成参数对象。
      const raw = rawArgs as unknown
      const args = raw !== null && typeof raw === 'object' && !Array.isArray(raw)
        ? raw as Record<string, unknown>
        : {}
      const action = text(args, 'action')
      const route = routes.get(action)
      if (route === undefined) throw new Error(`action 只能是 ${spec.routes.map(item => item.action).join(' / ')}`)
      const target = targets.get(route.tool)
      if (target === undefined) throw new Error(`未知工具：${route.tool}`)
      // 只替换 action，其余参数原样转发；目标工具的结果形状因此保持不变。
      const forwarded: Record<string, unknown> = { ...args }
      delete forwarded.action
      if (route.targetAction !== undefined) forwarded.action = route.targetAction
      // 目标工具的 output 同为 string 文本结果，别名不再二次裁剪或改写。
      return await target.execute(forwarded, exec) as string
    },
  })
}

export function dramaTools(service: CreationService): ToolDefinition[] {
  const legacy: ToolDefinition[] = [
    tool({
      name: 'drama_check',
      description: '检查「创作」插件：宿主文本模型、媒体网关、工作区与项目数量。媒体网关未接入时，图片/视频/语音阶段不会执行，文本主链不受影响。',
      parameters: {},
      output,
      async execute() {
        // 只去掉工作区等内部绝对路径；状态与渠道信息保留。
        return json(stripInternalPaths(await service.check()))
      },
    }),
    tool({
      name: 'drama_projects',
      description: '项目管理：list 列出项目；create 默认创建空项目（只填标题即可）；create 同时给 source、或 import 从本机导入 txt/md 小说时，会一并保存小说。import 只接受文本/Markdown（≤8MB），拒绝符号链接与凭据/配置目录。创建后可在「创作」画布继续，或先导入小说再 drama_ingest。',
      parameters: {
        action: { type: 'string', enum: ['list', 'create', 'import'], description: '操作，默认 list' },
        projectId: { type: 'string', description: '项目 id；create 时可省略，默认从标题生成' },
        title: { type: 'string', description: '项目标题' },
        source: { type: 'string', description: 'create 时可选的小说正文；留空即创建空项目' },
        path: { type: 'string', description: 'import 时的本机小说文件路径，只支持 .txt / .md / .markdown / .text' },
        targetEpisodes: { type: 'integer', description: '目标集数' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const action = text(args, 'action') || 'list'
        if (action === 'list') return json({ projects: await service.projects() })
        const project = action === 'import'
          ? await service.importFromPath(args)
          : await service.create(args)
        return json({
          project,
          next: project.sourceChars > 0
            ? '项目已创建并保存小说；下一步可用 drama_ingest 解析，或先打开画布调整'
            : '项目已创建；可在「创作」画布继续，或导入小说后再 drama_ingest',
        })
      },
    }),
    tool({
      name: 'drama_project',
      description: '单个项目：detail 查看详情与任务；source 读取原文与章节；save_source 保存原文；export 导出 Markdown 项目包；delete 删除项目（必须 confirm=true）。',
      parameters: {
        action: { type: 'string', enum: ['detail', 'source', 'save_source', 'export', 'delete'], description: '操作' },
        projectId: { type: 'string', required: true, description: '项目 id' },
        text: { type: 'string', description: 'save_source 时的正文' },
        confirm: { type: 'boolean', description: 'delete 时必须为 true' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const action = text(args, 'action') || 'detail'
        const id = text(args, 'projectId')
        if (!id) throw new Error('请提供 projectId')
        if (action === 'source') return json(await service.sourceOf(id))
        if (action === 'save_source') return json(await service.saveSourceOf(id, text(args, 'text')))
        if (action === 'export') {
          // 导出目录是本机绝对路径：只回项目相对目录与文件名，导出本身不变。
          const exported = { ...await service.exportProject(id) }
          delete exported.dir
          return json(stripInternalPaths(exported))
        }
        if (action === 'delete') return json(await service.deleteProject(id, args.confirm === true))
        return json(await service.projectDetail(id))
      },
    }),
    tool({
      name: 'drama_ingest',
      description: '解析小说：分段提取摘要，合并成设定集、人物与章节。项目还没有小说正文时先提示导入。后台任务，返回 jobId；用 drama_status 查询。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- tool execute 契约返回 Promise，同步实现由 async 包装
      async execute(args: Record<string, unknown>) {
        return json({ job:  service.startIngest(text(args, 'projectId')) })
      },
    }),
    tool({
      name: 'drama_episodes',
      description: '把设定集拆成影视分集。后台任务，返回 jobId；用 drama_status 查询。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
        count: { type: 'integer', description: '集数；省略用项目设置' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- tool execute 契约返回 Promise，同步实现由 async 包装
      async execute(args: Record<string, unknown>) {
        return json({ job:  service.startEpisodes(text(args, 'projectId'), numberOr(args, 'count')) })
      },
    }),
    tool({
      name: 'drama_story',
      description: '分集故事：省略 episode 时处理所有集；传 notes 时按 notes 优化；传 story 时直接保存该集故事（同步）。其余情况后台生成，返回 jobId。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
        episode: { type: 'integer', description: '集数，从 1 开始' },
        notes: { type: 'string', description: '优化要求；填写即走故事优化' },
        story: { type: 'string', description: '直接保存的故事正文' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const id = text(args, 'projectId')
        const episode = numberOr(args, 'episode')
        const story = text(args, 'story')
        if (story) {
          if (!episode) throw new Error('保存故事需要 episode')
          return json(await service.saveStoryText(id, episode, story))
        }
        return json({ job:  service.startStory(id, episode, text(args, 'notes') || undefined) })
      },
    }),
    tool({
      name: 'drama_script',
      description: '把故事稿写成 beat 分镜剧本（含台词、首帧提示词、视频提示词）。省略 episode 时处理所有集。后台任务，返回 jobId。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
        episode: { type: 'integer', description: '集数；省略处理所有集' },
        beats: { type: 'integer', description: '目标 beat 数；省略用项目设置' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- tool execute 契约返回 Promise，同步实现由 async 包装
      async execute(args: Record<string, unknown>) {
        return json({ job:  service.startScript(text(args, 'projectId'), numberOr(args, 'episode'), numberOr(args, 'beats')) })
      },
    }),
    tool({
      name: 'drama_plan',
      description: '规划人物卡 characters、场景 scenes 或道具 props。需要已有小说解析或剧本。后台任务，返回 jobId。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
        kind: { type: 'string', enum: ['characters', 'scenes', 'props'], description: '规划类型' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- tool execute 契约返回 Promise，同步实现由 async 包装
      async execute(args: Record<string, unknown>) {
        const kind = text(args, 'kind') as 'characters' | 'scenes' | 'props'
        if (!['characters', 'scenes', 'props'].includes(kind)) throw new Error('kind 只能是 characters / scenes / props')
        return json({ job:  service.startPlan(text(args, 'projectId'), kind) })
      },
    }),
    tool({
      name: 'drama_prompts',
      description: '为所有已生成的 beat 补齐首帧提示词与视频提示词，并回写 script.json/script.md。后台任务，返回 jobId。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- tool execute 契约返回 Promise，同步实现由 async 包装
      async execute(args: Record<string, unknown>) {
        return json({ job:  service.startPrompts(text(args, 'projectId')) })
      },
    }),
    tool({
      name: 'drama_media',
      description: '媒体生成：portraits 人物定妆照、scenes 场景图、frames 首帧、videos 逐镜视频、audio 配音+字幕、compose 合成成片、enhance 成片增强（默认优先火山 MediaKit 超分，没有火山 Key 时用本机 ffmpeg 放大+锐化到目标短边）。图片/视频/语音走 AWBotDSH AIPDD 多模态插件网关。后台任务，返回 jobId；已存在的产物默认跳过，force=true 重做。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
        kind: { type: 'string', enum: ['portraits', 'scenes', 'frames', 'videos', 'audio', 'compose', 'enhance'], required: true, description: '媒体阶段' },
        episode: { type: 'integer', description: '只处理某一集；省略处理全部' },
        force: { type: 'boolean', description: 'true 表示覆盖已有产物' },
        resolution: { type: 'string', description: '仅 enhance：目标短边，如 1080p/1440p，默认 1080p' },
        engine: { type: 'string', enum: ['auto', 'volc', 'local'], description: '仅 enhance：auto 有火山 Key 走 MediaKit 否则本机 ffmpeg；volc 强制云端超分；local 强制本机放大+锐化' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- tool execute 契约返回 Promise，同步实现由 async 包装
      async execute(args: Record<string, unknown>) {
        const kind = text(args, 'kind')
        if (!kind) throw new Error('请提供 kind')
        const episode = numberOr(args, 'episode')
        const resolution = text(args, 'resolution')
        const engine = text(args, 'engine')
        const options: { episode?: number; force?: boolean; resolution?: string; engine?: string } = {}
        if (episode) options.episode = episode
        if (args.force === true) options.force = true
        if (resolution) options.resolution = resolution
        if (engine) options.engine = engine
        return json({ job:  service.startMedia(text(args, 'projectId'), kind, options) })
      },
    }),
    tool({
      name: 'drama_run',
      description: '一键生产：自动补齐小说解析、分集、故事、剧本、人物/场景/道具、提示词；through=media 继续生成定妆照/场景图/首帧/视频/配音，through=final 再合成成片。默认 through=text，不消耗图片/视频/语音额度。媒体阶段走 AIPDD 多模态插件网关。返回 jobId。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
        through: { type: 'string', enum: ['text', 'media', 'final'], description: '跑到哪一步，默认 text' },
        force: { type: 'boolean', description: 'true 表示重做已有阶段/产物（会产生模型费用）' },
        targetEpisodes: { type: 'integer', description: '覆盖目标集数（仅在没有分集或 force 时生效）' },
        targetBeats: { type: 'integer', description: '覆盖每集 beat 数（仅在重做剧本时生效）' },
      },
      output,
      // oxlint-disable-next-line typescript/require-await -- tool execute 契约返回 Promise，同步实现由 async 包装
      async execute(args: Record<string, unknown>) {
        const through = text(args, 'through') || 'text'
        if (!['text', 'media', 'final'].includes(through)) throw new Error('through 只能是 text / media / final')
        const options: { through: 'text' | 'media' | 'final'; force?: boolean; targetEpisodes?: number; targetBeats?: number } = {
          through: through as 'text' | 'media' | 'final',
        }
        if (args.force === true) options.force = true
        const targetEpisodes = numberOr(args, 'targetEpisodes')
        const targetBeats = numberOr(args, 'targetBeats')
        if (targetEpisodes) options.targetEpisodes = targetEpisodes
        if (targetBeats) options.targetBeats = targetBeats
        return json({ job:  service.startRun(text(args, 'projectId'), options) })
      },
    }),
    tool({
      name: 'drama_assets',
      description: '列出项目的产物相对路径：原文、故事、剧本、字幕、定妆照、场景图、首帧、视频、配音、成片与 compose.json。所有媒体都在本地项目目录，可直接用 relative 传给 drama_tos 上传。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        // 产物用项目相对路径作为稳定 id；本机绝对路径不回给模型。
        return json(stripInternalPaths(await service.assetsOf(text(args, 'projectId'))))
      },
    }),
    tool({
      name: 'drama_models',
      description: '列出 DSH 文本模型选择，以及 AIPDD 多模态插件当前网关可用的图片/视频/语音模型（按 kind 分组），供选择显式 model。',
      parameters: {},
      output,
      async execute() {
        // 旧字段 `selected` 是设置快照，只在 HTTP 面板响应里保留，工具结果不外泄。
        const { selected: _selected, ...catalog } = await service.mediaModels()
        return json(catalog)
      },
    }),
    tool({
      name: MODEL_TOOL_ALIAS,
      description: '创作模型目录分组（creation_models）：列出宿主「设置 → 模型」里的渠道、模型、能力与依据，以及创作/全局默认。传 kind 时按「显式 → 创作默认 → 全局默认」解析该能力的模型；没有任何默认时报错并指向「设置 → 模型」。旧名 drama_models 保留兼容。',
      parameters: {
        kind: {
          type: 'string',
          enum: ['image', 'video', 'audio', 'music', 'asr', 'vision'],
          description: '需要解析的能力；省略只列目录',
        },
        model: { type: 'string', description: '显式模型 id；省略按创作/全局默认解析' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const catalog = await service.capabilityCatalog() as CapabilityCatalogPayload
        const view = modelToolView(catalog)
        const kind = text(args, 'kind')
        const explicit = text(args, 'model')
        if (!kind) {
          return json({ artifactIds: [], warnings: [], ...view })
        }
        const resolved = resolveDirectoryModel(catalog, kind as ToolMediaKind, explicit || undefined)
        return json({
          artifactIds: [],
          warnings: [],
          choice: resolved.choice,
          resolvedModel: resolved.resolvedModel,
          ...view,
        })
      },
    }),
    tool({
      name: 'drama_tos',
      description: '火山 TOS 对象存储：status 查看配置；test 上传并删除测试对象；upload 只上传项目工作区内的素材（projectId + relative），拒绝本机绝对路径、符号链接逃逸与凭据/配置目录，返回预签名 URL/公有 URL。AK/SK 只能在设置页填写，不能通过工具传入。',
      parameters: {
        action: { type: 'string', enum: ['status', 'test', 'upload'], description: '操作，默认 status' },
        projectId: { type: 'string', description: 'upload 时的项目 id（必填）' },
        relative: { type: 'string', description: 'upload 时的项目内相对路径，例如 ep001/videos/beat_001.mp4' },
        path: { type: 'string', description: 'upload 时的项目内相对路径（与 relative 相同）；本机绝对路径会被拒绝' },
        key: { type: 'string', description: 'upload 时可选的自定义对象 key' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const action = text(args, 'action') || 'status'
        if (action === 'test') return json(await service.tosTest())
        if (action === 'upload') return json(await service.tosUpload({
          projectId: text(args, 'projectId'),
          relative: text(args, 'relative'),
          path: text(args, 'path'),
          key: text(args, 'key'),
        }))
        return json(await service.tosStatus())
      },
    }),
    tool({
      name: 'drama_research',
      description: '选题调研：按关键词搜索小红书/抖音/微信公众号的公开内容，返回标题、作者、互动量与来源链接，供选题、故事与台词参考。中文：只读公开内容，按次计费（空结果同样计费）；不下载素材、不判断版权，改编或使用前需自行确认授权。英文: Read-only topic research across Xiaohongshu/Douyin/WeChat; billed per query, no asset download.',
      parameters: {
        platform: { type: 'string', required: true, enum: ['xhs', 'dy', 'wx'], description: 'xhs=小红书，dy=抖音，wx=微信公众号' },
        keyword: { type: 'string', required: true, description: '选题/题材关键词' },
        maxResults: { type: 'number', description: '返回条数 1-10，默认 5' },
        billing: { type: 'string', enum: ['points', 'awcoin'], description: '付费通道覆盖：points=平台积分，awcoin=用户自己的上游 Key；省略取用户默认通道' },
      },
      output,
      timeoutMs: 120_000,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        return json(await service.researchMedia({
          platform: args.platform,
          keyword: args.keyword,
          maxResults: args.maxResults,
          billing: args.billing,
          signal: exec.signal,
        }))
      },
    }),
    tool({
      name: 'creation_stage',
      description: '3D导演台（白模预演）：list/get 查看；create 新建；save 保存整份文档；plan 用自然语言搭建场景（人物、机位、时长）；addShot/duplicateShot/deleteShot 管理镜头（最多 30 个）；addActor 加白模人物或几何体；cameraKey 记录相机关键帧；setTimeline 改帧率与时长。文档在项目 stage/<stageId>.json。',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: ['list', 'get', 'create', 'save', 'addShot', 'duplicateShot', 'deleteShot', 'addActor', 'cameraKey', 'setTimeline', 'renameActor', 'plan'],
          description: '操作',
        },
        projectId: { type: 'string', description: '项目 id；list 及以上写操作必填' },
        stageId: { type: 'string', description: '导演台 id；get 与增量操作必填' },
        title: { type: 'string', description: 'create 时的标题' },
        document: { type: 'object', additionalProperties: true, description: 'save 时的完整 StageDocument（JSON 对象）' },
        actorType: { type: 'string', enum: ['humanoid', 'primitive'], description: 'addActor 的白模类型' },
        actorId: { type: 'string', description: 'renameActor 的目标角色 id' },
        name: { type: 'string', description: 'renameActor 的新名称' },
        frame: { type: 'integer', description: 'cameraKey 的帧号' },
        fps: { type: 'integer', description: 'setTimeline 的帧率（24/25/30）' },
        durationSeconds: { type: 'integer', description: 'setTimeline 的时长（1-60 秒）' },
        prompt: { type: 'string', description: 'plan 时的场景描述，例如「两人对峙，镜头环绕」' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const action = text(args, 'action') || 'list'
        const projectId = text(args, 'projectId')
        if (action === 'list') return json(await service.stageList(projectId))
        if (!projectId) throw new Error('请提供 projectId')
        if (action === 'create') return json({ stage: await service.createStage(projectId, text(args, 'title')) })
        const stageId = text(args, 'stageId')
        if (!stageId) throw new Error('请提供 stageId')
        if (action === 'get') return json({ stage: await service.stageOf(projectId, stageId) })
        if (action === 'save') return json({ stage: await service.saveStage(args.document) })
        if (action === 'plan') return json(await service.planStage(projectId, stageId, text(args, 'prompt')))
        return json(await service.editStage(projectId, stageId, {
          addShot: 'add-shot', duplicateShot: 'duplicate-shot', deleteShot: 'delete-shot',
          addActor: 'add-actor', cameraKey: 'camera-key', setTimeline: 'set-timeline', renameActor: 'rename-actor',
        }[action] ?? action, args))
      },
    }),
    tool({
      name: 'drama_status',
      description: '查询任务或项目状态：传 jobId 查单个任务；传 projectId 查该项目任务；都不传查最近任务。',
      parameters: {
        projectId: { type: 'string', description: '项目 id' },
        jobId: { type: 'string', description: '任务 id' },
      },
      output,
      // defineTool 的 execute 固定返回 Promise；这里的服务查询是同步的，直接包一层。
      execute(args: Record<string, unknown>): Promise<string> {
        const result = service.status(text(args, 'projectId') || undefined, text(args, 'jobId') || undefined)
        return Promise.resolve(json(redactJobText(result)))
      },
    }),
    tool({
      name: 'drama_cancel',
      description: '取消一个正在运行的影视任务。',
      parameters: {
        jobId: { type: 'string', required: true, description: '任务 id' },
      },
      output,
      // 同上：取消任务是同步操作，包成 Promise 满足 execute 的返回类型。
      execute(args: Record<string, unknown>): Promise<string> {
        return Promise.resolve(json(redactJobText(service.cancelJob(text(args, 'jobId')))))
      },
    }),
  ]
  // 别名解析目标工具一次：注册表与 execute 仍是同一份旧实现。
  const targets = new Map(legacy.map(definition => [definition.name, definition]))
  return [...legacy, ...CONTEXT_TOOL_SPECS.map(spec => contextTool(spec, targets))]
}
