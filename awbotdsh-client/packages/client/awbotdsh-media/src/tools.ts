import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ParameterPropertySpec, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { basename } from 'node:path'
import type { CreationService } from './service.js'
import type { CreationSettings } from './types.js'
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

/** 工具结果的单项上限：长文本、长列表与深层对象先按结构裁剪。 */
const MAX_TEXT_CHARS = 4000
const MAX_ARRAY_ITEMS = 100
const MAX_OBJECT_KEYS = 200
const MAX_DEPTH = 6
const MAX_RESULT_CHARS = 24_000

/**
 * 结构化裁剪：字符串截断、数组与对象限量、深度封顶。
 *
 * 只用于工具结果这一层，不改变服务返回的原始数据；裁剪标记写在值里，
 * 调用方仍能看出「被截断」而不是拿到半个单词。
 */
function boundValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    return value.length > MAX_TEXT_CHARS ? `${value.slice(0, MAX_TEXT_CHARS)}…[truncated]` : value
  }
  if (value === null || typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '[truncated: depth]'
  if (Array.isArray(value)) {
    const rows = value.slice(0, MAX_ARRAY_ITEMS).map(item => boundValue(item, depth + 1))
    if (value.length > MAX_ARRAY_ITEMS) rows.push(`[truncated: ${value.length - MAX_ARRAY_ITEMS} more]`)
    return rows
  }
  const source = value as Record<string, unknown>
  const entries = Object.entries(source).slice(0, MAX_OBJECT_KEYS)
  const out: Record<string, unknown> = {}
  for (const [key, item] of entries) out[key] = boundValue(item, depth + 1)
  const dropped = Object.keys(source).length - entries.length
  if (dropped > 0) out.truncatedKeys = dropped
  return out
}

/**
 * 有界 JSON 文本结果：先做结构化裁剪，再兜底限制总长度。
 *
 * 兜底仍是合法 JSON（`{ truncated, preview }`），模型解析不会拿到半截文本。
 */
function boundedJson(value: unknown): string {
  const text = json(boundValue(value))
  if (text.length <= MAX_RESULT_CHARS) return text
  return json({ truncated: true, preview: text.slice(0, MAX_RESULT_CHARS) })
}

/** 解析 JSON 文本参数；不是合法 JSON 时给出带参数名的错误。 */
function jsonArg(args: Record<string, unknown>, key: string, label = key): unknown {
  const raw = text(args, key)
  if (raw === '') throw new Error(`${label} 必填：需要合法的 JSON`)
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new Error(`${label} 不是合法 JSON`)
  }
}

/** JSON 文本参数必须是对象（`fieldsJson` / `patchJson` 这类）。 */
function jsonObjectArg(args: Record<string, unknown>, key: string, label = key): Record<string, unknown> {
  const value = jsonArg(args, key, label)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} 必须是 JSON 对象`)
  return value as Record<string, unknown>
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
    description: '任务（creation_job）：status 查询任务或项目状态，cancel 取消任务，resume 断点恢复失败任务（只重跑失败且可重试的步骤）。等价于 drama_status / drama_cancel / drama_resume，结果一致。Job control: status, cancel, and resume (retry only failed, retryable steps).',
    parameters: {
      action: actionParameter(['status', 'cancel', 'resume']),
      projectId: { type: 'string', description: '项目 id；status 时只看该项目' },
      jobId: { type: 'string', description: '任务 id；cancel / resume 必填' },
    },
    routes: [
      { action: 'status', tool: 'drama_status' },
      { action: 'cancel', tool: 'drama_cancel' },
      { action: 'resume', tool: 'drama_resume' },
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
      description: '3D（白模预演，基础设施：生成结果可供画布、图像创作等使用）：list/get 查看；create 新建；save 保存整份文档；plan 用自然语言搭建场景（人物、机位、时长）；addShot/duplicateShot/deleteShot 管理镜头（最多 30 个）；addActor 加白模人物或几何体；cameraKey 记录相机关键帧；setTimeline 改帧率与时长；delete 删除 3D 场景（需 confirm）；export 导出渲染文件（base64，登记为白模素材）；import_blend 把 .blend 转 GLB；blender_status 检查本机 Blender；generate3d 上传图片经 DSH 模型网关的 3D 模型生成 GLB 并加入当前镜头。3D director stage: list/get/create/save, shot and actor edits, plan, delete, export, import_blend, blender_status and image-to-3D generation.',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: ['list', 'get', 'create', 'save', 'addShot', 'duplicateShot', 'deleteShot', 'addActor', 'cameraKey', 'setTimeline', 'renameActor', 'plan', 'delete', 'export', 'import_blend', 'blender_status', 'generate3d'],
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
        confirm: { type: 'boolean', description: 'delete 时必须为 true' },
        shotId: { type: 'string', description: 'export 时的镜头 id；省略用活动镜头' },
        mime: { type: 'string', enum: ['video/mp4', 'video/webm', 'application/zip'], description: 'export 时的文件类型' },
        base64: { type: 'string', description: 'export 时的文件内容（base64）' },
        frames: { type: 'integer', description: 'export 时的帧数（只写进素材备注）' },
        codec: { type: 'string', description: 'export 时的编码名（只写进素材备注）' },
        path: { type: 'string', description: 'import_blend 时 .blend 文件的本机绝对路径' },
        blenderBin: { type: 'string', description: 'import_blend / blender_status 时的 Blender 可执行文件路径；省略自动探测' },
        imageBase64: { type: 'string', description: 'generate3d 时的输入图片（data URL 或裸 base64，PNG/JPEG/WebP）' },
        garmentModel: { type: 'string', description: 'generate3d 时显式指定的 3D 模型（provider|model 或模型 id）；省略用「设置 → 模型 → 3D 模型」默认' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const action = text(args, 'action') || 'list'
        const projectId = text(args, 'projectId')
        if (action === 'list') return json(await service.stageList(projectId))
        if (action === 'blender_status') return json(await service.blenderStatus(text(args, 'blenderBin') || undefined))
        if (!projectId) throw new Error('请提供 projectId')
        if (action === 'create') return json({ stage: await service.createStage(projectId, text(args, 'title')) })
        const stageId = text(args, 'stageId')
        if (action === 'generate3d') {
          if (!stageId) throw new Error('generate3d 需要 stageId')
          const imageBase64 = text(args, 'imageBase64')
          if (!imageBase64) throw new Error('generate3d 需要 imageBase64（输入图片）')
          const model = text(args, 'garmentModel')
          return boundedJson(await service.stageGenerate3d({
            projectId,
            stageId,
            imageBase64,
            ...(text(args, 'mime') ? { mime: text(args, 'mime') } : {}),
            ...(text(args, 'prompt') ? { prompt: text(args, 'prompt') } : {}),
            ...(model ? { model } : {}),
          }))
        }
        if (action === 'import_blend') {
          return json(await service.importBlend(projectId, text(args, 'path'), text(args, 'blenderBin') || undefined))
        }
        if (!stageId) throw new Error('请提供 stageId')
        if (action === 'get') return json({ stage: await service.stageOf(projectId, stageId) })
        if (action === 'save') return json({ stage: await service.saveStage(args.document) })
        if (action === 'plan') return json(await service.planStage(projectId, stageId, text(args, 'prompt')))
        if (action === 'delete') return json(await service.deleteStage(projectId, stageId, args.confirm === true))
        if (action === 'export') {
          const mime = text(args, 'mime')
          if (!mime) throw new Error('export 需要 mime（video/mp4 / video/webm / application/zip）')
          const base64 = typeof args.base64 === 'string' ? args.base64 : ''
          if (!base64) throw new Error('export 需要 base64 文件内容')
          const frames = numberOr(args, 'frames')
          const fps = numberOr(args, 'fps')
          const codec = text(args, 'codec')
          const shotId = text(args, 'shotId')
          const exported = await service.exportStage({
            projectId,
            stageId,
            ...(shotId ? { shotId } : {}),
            mime,
            base64,
            ...(frames ? { frames } : {}),
            ...(fps ? { fps } : {}),
            ...(codec ? { codec } : {}),
          })
          return boundedJson(exported)
        }
        return json(await service.editStage(projectId, stageId, {
          addShot: 'add-shot', duplicateShot: 'duplicate-shot', deleteShot: 'delete-shot',
          addActor: 'add-actor', cameraKey: 'camera-key', setTimeline: 'set-timeline', renameActor: 'rename-actor',
        }[action] ?? action, args))
      },
    }),
    tool({
      name: 'creation_garment',
      description: '3D 服装设计（3D garment design，专业服务，内置引擎，不依赖外部 Style3D / UE）：内置版型模板、缝合、面料、人体体型、3D 试衣、布料模拟（PBD）与导出（GLB / GLTF / OBJ / STL / DXF / 版型 JSON），并支持上传图片经 DSH 模型网关的 3D 模型生成 3D。action：env 环境状态（内置引擎始终就绪）；templates 内置版型模板；catalog3d 图片生成 3D 可用的模型目录；list/get 查看项目款式；create 新建款式（可按 templateId 选模板）；save 保存款式文档；delete 删除款式（需 confirm）；simulate 运行布料模拟；export 导出模型/纸样并登记产物（snapshot/previewVideo 需由 3D 工作台渲染后上传）；generate3d 上传图片生成 3D 模型并登记到款式（不传 garmentId 时新建款式）。产物写入项目 garment/ 目录，可供画布「3D 服装素材」节点与 AI 图像创作使用。3D garment design with a built-in engine plus image-to-3D generation through the DSH model gateway: env/templates/catalog3d/list/get/create/save/delete/simulate/export/generate3d.',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: ['env', 'templates', 'list', 'get', 'create', 'save', 'delete', 'simulate', 'export', 'catalog3d', 'generate3d'],
          description: '操作',
        },
        projectId: { type: 'string', description: '项目 id；env/templates 以外均必填' },
        garmentId: { type: 'string', description: '款式 id；get/save/delete/simulate/export 时使用；create 后返回' },
        templateId: { type: 'string', description: 'create 时的版型模板 id（dress/tee/shirt/trousers/skirt，省略用 dress）' },
        title: { type: 'string', description: 'create 时的标题' },
        document: { type: 'object', additionalProperties: true, description: 'save 时的完整 GarmentDocument（JSON 对象）' },
        confirm: { type: 'boolean', description: 'delete 时必须为 true' },
        frames: { type: 'number', description: 'simulate/export 时的布料模拟帧数（默认 0 导出，simulate 默认 60）' },
        format: { type: 'string', enum: ['glb', 'gltf', 'obj', 'stl', 'dxf', 'patternJson'], description: 'export 时的导出格式' },
        base64: { type: 'string', description: 'export snapshot/previewVideo 时由 3D 工作台渲染后传入的内容' },
        imageBase64: { type: 'string', description: 'generate3d 时的输入图片（data URL 或裸 base64，PNG/JPEG/WebP）' },
        garmentModel: { type: 'string', description: 'generate3d 时显式指定的 3D 模型（provider|model 或模型 id）；省略用「设置 → 模型 → 3D 模型」默认' },
      },
      output,
      timeoutMs: 30 * 60_000,
      async execute(args: Record<string, unknown>) {
        const action = text(args, 'action') || 'env'
        if (action === 'env') return json(await service.garmentEnv())
        if (action === 'templates') return json({ templates: service.garmentTemplates() })
        if (action === 'catalog3d') return json(await service.model3dCatalog())
        const projectId = text(args, 'projectId')
        if (!projectId) throw new Error('请提供 projectId')
        if (action === 'generate3d') {
          const imageBase64 = text(args, 'imageBase64')
          if (!imageBase64) throw new Error('generate3d 需要 imageBase64（输入图片）')
          const garmentId = text(args, 'garmentId')
          const model = text(args, 'garmentModel')
          return boundedJson(await service.garmentGenerate3d({
            projectId,
            ...(garmentId ? { garmentId } : {}),
            imageBase64,
            ...(text(args, 'mime') ? { mime: text(args, 'mime') } : {}),
            ...(text(args, 'prompt') ? { prompt: text(args, 'prompt') } : {}),
            ...(model ? { model } : {}),
          }))
        }
        if (action === 'list') return json(await service.garmentList(projectId))
        if (action === 'create') {
          return json({ garment: await service.createGarment(projectId, text(args, 'title'), text(args, 'templateId')) })
        }
        if (action === 'save') return json({ garment: await service.saveGarment(args.document) })
        const garmentId = text(args, 'garmentId')
        if (action === 'get') {
          if (!garmentId) throw new Error('get 需要 garmentId')
          return json({ garment: await service.garmentOf(projectId, garmentId) })
        }
        if (action === 'delete') {
          if (!garmentId) throw new Error('delete 需要 garmentId')
          return json(await service.deleteGarment(projectId, garmentId, args.confirm === true))
        }
        if (action === 'simulate') {
          if (!garmentId) throw new Error('simulate 需要 garmentId')
          const frames = typeof args.frames === 'number' && Number.isFinite(args.frames) ? args.frames : undefined
          return boundedJson(await service.simulateGarment({
            projectId,
            garmentId,
            ...(frames === undefined ? {} : { frames }),
          }))
        }
        if (action === 'export') {
          const format = text(args, 'format')
          if (!format) throw new Error('export 需要 format（glb / gltf / obj / stl / dxf / patternJson）')
          if (!garmentId) throw new Error('export 需要 garmentId')
          const frame = typeof args.frames === 'number' && Number.isFinite(args.frames) ? args.frames : undefined
          const exported = await service.exportGarment({
            projectId,
            garmentId,
            format: format as 'glb' | 'gltf' | 'obj' | 'stl' | 'dxf' | 'patternJson',
            ...(frame === undefined ? {} : { frame }),
            ...(text(args, 'base64') ? { base64: text(args, 'base64') } : {}),
          })
          return boundedJson(exported)
        }
        throw new Error(`未知 action：${action}`)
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
    tool({
      name: 'drama_resume',
      description: '断点恢复一个失败的任务：只重跑失败且可重试的步骤，已成功提交的步骤直接跳过（不重复扣费、不重复落产物）。任务仍在运行、已取消或没有可恢复步骤时会被拒绝并说明原因。Resume a failed job: retry only failed, retryable steps.',
      parameters: {
        jobId: { type: 'string', required: true, description: '要恢复的任务 id' },
      },
      output,
      // 恢复在注册表里同步提交新任务，同样包成 Promise。
      execute(args: Record<string, unknown>): Promise<string> {
        return Promise.resolve(json(redactJobText(service.resumeJob(text(args, 'jobId')))))
      },
    }),

    tool({
      name: 'drama_canvas',
      description: '读取或编辑项目画布图（创作里的节点编排）。read：返回节点位置 positions、连线 edges 与节点配置 configs，是发现所有节点 id 的入口。place：按 nodeId 新增或移动节点到 (x,y)，保留现有连线。remove：删除节点并从连线中移除它。connect/disconnect：在已有显式连线时增删一条 from→to 的边。set_edges：整体覆盖连线，edgesJson 为 [[from,to],…] 或 null（null 回到默认主链）。典型流程：read → place 新视频节点 → drama_node_config 设置模型/参数 → connect 把上游脚本节点接到视频节点。中文：读取或编辑创作画布：read 看节点/连线/配置；place 增移节点；remove 删节点；connect/disconnect 连断线；set_edges 覆盖连线。英文：Read or edit the creation canvas graph: read lists positions, edges and configs; place upserts a node position; remove deletes a node and its edges; connect/disconnect edits one edge when explicit edges exist; set_edges replaces all edges (array or null for the default chain).',
      parameters: {
        action: actionParameter(['read', 'place', 'remove', 'connect', 'disconnect', 'set_edges']),
        projectId: requiredProjectId,
        nodeId: { type: 'string', description: '节点 id（place / remove 必填）。' },
        x: { type: 'number', description: 'place 的横坐标。' },
        y: { type: 'number', description: 'place 的纵坐标。' },
        from: { type: 'string', description: '连线的起点节点 id（connect / disconnect）。' },
        to: { type: 'string', description: '连线的终点节点 id（connect / disconnect）。' },
        edgesJson: { type: 'string', description: 'set_edges 的连线 JSON：[[from,to],…] 或 null。' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const projectId = text(args, 'projectId')
        if (!projectId) throw new Error('projectId 必填')
        const action = text(args, 'action')
        const canvas = await service.canvasOf(projectId)
        const positions = (canvas.positions && typeof canvas.positions === 'object' ? canvas.positions : {}) as Record<string, { x: number, y: number }>
        const edges = Array.isArray(canvas.edges) ? canvas.edges as unknown[] : null
        const nodeId = text(args, 'nodeId')
        if (action === 'read') return json({ ...canvas, configs: await service.configsOf(projectId) })
        if (action === 'place') {
          if (!nodeId) throw new Error('nodeId 必填')
          const x = Number(args.x)
          const y = Number(args.y)
          if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('x / y 必须是数字')
          positions[nodeId] = { x, y }
          return json(await service.saveCanvasOf(projectId, positions))
        }
        if (action === 'remove') {
          if (!nodeId) throw new Error('nodeId 必填')
          delete positions[nodeId]
          const nextEdges = edges === null ? undefined : edges.filter(entry => {
            const pair = Array.isArray(entry) ? entry : [entry && typeof entry === 'object' ? (entry as Record<string, unknown>).from : undefined, entry && typeof entry === 'object' ? (entry as Record<string, unknown>).to : undefined]
            return pair[0] !== nodeId && pair[1] !== nodeId
          })
          return json(await service.saveCanvasOf(projectId, positions, undefined, nextEdges))
        }
        if (action === 'connect' || action === 'disconnect') {
          const from = text(args, 'from')
          const to = text(args, 'to')
          if (!from || !to) throw new Error('from / to 必填')
          if (edges === null) throw new Error('画布当前使用默认主链：先用 set_edges 显式化连线，再增删')
          const nextEdges = action === 'connect'
            ? [...edges, [from, to]]
            : edges.filter(entry => {
              const pair = Array.isArray(entry) ? entry : [entry && typeof entry === 'object' ? (entry as Record<string, unknown>).from : undefined, entry && typeof entry === 'object' ? (entry as Record<string, unknown>).to : undefined]
              return !(pair[0] === from && pair[1] === to)
            })
          return json(await service.saveCanvasOf(projectId, positions, undefined, nextEdges))
        }
        if (action === 'set_edges') {
          const raw = text(args, 'edgesJson')
          if (raw === '') throw new Error('edgesJson 必填：[[from,to],…] 或 null')
          let parsed: unknown
          try { parsed = JSON.parse(raw) } catch { throw new Error('edgesJson 不是合法 JSON') }
          if (parsed !== null && !Array.isArray(parsed)) throw new Error('edgesJson 必须是数组或 null')
          return json(await service.saveCanvasOf(projectId, positions, undefined, parsed))
        }
        throw new Error(`未知 action：${action}`)
      },
    }),
    tool({
      name: 'drama_node_config',
      description: '读取或修改画布节点的参数配置（节点模型、提示词、分辨率、开关等）。read：返回全部节点配置。set：写入一个值，路径为 nodeId → kind → key；valueJson 先按 JSON 解析（数字/布尔/对象），失败则按字符串保存，例如 valueJson="seedance-1.5-pro" 或 "0.7"。unset：删除一个键。节点 id 与现有参数名先用 drama_canvas(action=read) 的 configs 发现，不要猜。中文：读写画布节点参数；read 全量、set 单键、unset 删除；先 read 发现 nodeId/kind/key。英文：Read or write one canvas node setting (model, prompt, resolution, flags); read returns all, set writes nodeId/kind/key with JSON-parsed value, unset removes it; discover ids with drama_canvas read first.',
      parameters: {
        action: actionParameter(['read', 'set', 'unset']),
        projectId: requiredProjectId,
        nodeId: { type: 'string', description: '节点 id（set / unset 必填）。' },
        kind: { type: 'string', description: '参数分组（set / unset 必填），例如节点类型名。' },
        key: { type: 'string', description: '参数名（set / unset 必填）。' },
        valueJson: { type: 'string', description: 'set 的值：合法 JSON 按 JSON 存储，否则按字符串。' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const projectId = text(args, 'projectId')
        if (!projectId) throw new Error('projectId 必填')
        const action = text(args, 'action')
        const configs = (await service.configsOf(projectId)).configs as Record<string, Record<string, Record<string, string | number | boolean>>> | undefined
        const document = configs && typeof configs === 'object' ? structuredClone(configs) : {}
        if (action === 'read') return json({ projectId, configs: document })
        const nodeId = text(args, 'nodeId')
        const kind = text(args, 'kind')
        const key = text(args, 'key')
        if (!nodeId || !kind || !key) throw new Error('nodeId / kind / key 必填')
        if (action === 'set') {
          let value: string | number | boolean = text(args, 'valueJson')
          try {
            const parsed: unknown = JSON.parse(value as string)
            if (typeof parsed === 'string' || typeof parsed === 'number' || typeof parsed === 'boolean') value = parsed
          } catch { /* 非 JSON 一律按字符串保存。 */ }
          document[nodeId] = { ...(document[nodeId] ?? {}), [kind]: { ...(document[nodeId]?.[kind] ?? {}), [key]: value } }
        } else if (action === 'unset') {
          const node = document[nodeId]
          if (node?.[kind]) {
            delete node[kind][key]
            if (Object.keys(node[kind]).length === 0) delete node[kind]
            if (Object.keys(node).length === 0) delete document[nodeId]
          }
        } else {
          throw new Error(`未知 action：${action}`)
        }
        return json(await service.saveConfigsOf(projectId, document))
      },
    }),
    tool({
      name: 'creation_style',
      description: '项目风格（creation_style）：get 读取项目风格与摘要；save 更新画面比例、目标集数、每集 beat 数与题材（未出现的字段保持原值）。Project style: read it, or save aspect ratio, target episodes, beats per episode and genre.',
      parameters: {
        action: actionParameter(['get', 'save']),
        projectId: requiredProjectId,
        styleJson: { type: 'string', description: 'save 时的风格 JSON 对象：{aspectRatio, targetEpisodes, targetBeats, genre}；也可直接传 {style:{…}}。' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const projectId = text(args, 'projectId')
        const action = text(args, 'action')
        if (action === 'get') {
          const detail = await service.projectDetail(projectId)
          return json({ project: detail.project, style: detail.detail && typeof detail.detail === 'object' ? (detail.detail as Record<string, unknown>).style : undefined })
        }
        if (action !== 'save') throw new Error(`未知 action：${action}`)
        const parsed = jsonObjectArg(args, 'styleJson')
        const style = parsed.style !== null && typeof parsed.style === 'object' && !Array.isArray(parsed.style)
          ? parsed.style as Record<string, unknown>
          : parsed
        return json(await service.saveStyleOf(projectId, { ...style, projectId }))
      },
    }),
    tool({
      name: 'creation_prompt_preset',
      description: '提示词预设（creation_prompt_preset）：list 列出全部内置预设与当前生效值；save 保存一个预设的覆盖值（key + valueJson）；reset 删除覆盖值回到内置默认。Prompt presets: list, save an override, or reset it to the built-in default.',
      parameters: {
        action: actionParameter(['list', 'save', 'reset']),
        projectId: requiredProjectId,
        key: { type: 'string', description: '预设 key（save/reset 必填），例如 story.style / firstFrame.style；以 list 结果为准。' },
        valueJson: { type: 'string', description: 'save 时的预设文本：合法 JSON 字符串按内容保存，否则按原文保存。' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const projectId = text(args, 'projectId')
        const action = text(args, 'action')
        if (action === 'list') return json(await service.promptPresets(projectId))
        const key = text(args, 'key')
        if (!key) throw new Error('key 必填：先用 action=list 查看可用的预设 key')
        if (action === 'reset') return json(await service.savePromptPreset(projectId, key, undefined, true))
        if (action !== 'save') throw new Error(`未知 action：${action}`)
        const raw = text(args, 'valueJson')
        if (raw === '') throw new Error('valueJson 必填：预设文本不能为空')
        let value: unknown = raw
        try {
          const parsed: unknown = JSON.parse(raw)
          if (typeof parsed === 'string') value = parsed
        } catch { /* 非 JSON 一律按原文保存。 */ }
        return json(await service.savePromptPreset(projectId, key, value, false))
      },
    }),
    tool({
      name: 'creation_beat',
      description: '分镜 Beat（creation_beat）：context 读取一个 Beat 的上下文（文案/场景/时间/角色/绑定）；save_context 更新单个 Beat 的允许字段；patch 批量写回多个 Beat（fieldsJson=[{episode,beat,fields}]）；reorder 重排或删除一集的 Beat（orderJson 必须是本集序号的完整排列，removedJson 为删除项）。Beat editing: read one beat, update it, batch-patch, or reorder/remove.',
      parameters: {
        action: actionParameter(['context', 'save_context', 'patch', 'reorder']),
        projectId: requiredProjectId,
        episode: { type: 'integer', description: '集数，从 1 开始（context / save_context / reorder 必填）。' },
        beat: { type: 'integer', description: 'beat 序号，与 context / save_context 的 beat.index 一致。' },
        fieldsJson: { type: 'string', description: 'save_context 时单个 Beat 的字段对象；patch 时为数组 [{episode, beat, fields}]（最多 200 条）。' },
        orderJson: { type: 'string', description: 'reorder 时的序号数组，必须是本集现有 beat 序号的完整排列。' },
        removedJson: { type: 'string', description: 'reorder 时可选：要删除的序号数组，不能与 order 重复。' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const projectId = text(args, 'projectId')
        const action = text(args, 'action')
        const episode = numberOr(args, 'episode')
        if (action === 'context') return json(await service.beatContextOf(projectId, episode, numberOr(args, 'beat')))
        if (action === 'save_context') {
          if (!episode) throw new Error('save_context 需要 episode')
          const beat = numberOr(args, 'beat')
          const fields = jsonObjectArg(args, 'fieldsJson')
          return json(await service.saveBeatContextOf(projectId, { ...fields, episode, ...(beat ? { beat } : {}) }))
        }
        if (action === 'patch') {
          const raw = jsonArg(args, 'fieldsJson')
          const patches = Array.isArray(raw)
            ? raw
            : (raw !== null && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).patches) ? (raw as Record<string, unknown>).patches : null)
          if (patches === null) throw new Error('fieldsJson 必须是 [{episode, beat, fields}] 数组')
          return boundedJson(await service.patchBeatsOf(projectId, { patches }))
        }
        if (action === 'reorder') {
          if (!episode) throw new Error('reorder 需要 episode')
          const order = jsonArg(args, 'orderJson')
          if (!Array.isArray(order)) throw new Error('orderJson 必须是序号数组')
          const removed = text(args, 'removedJson') === '' ? undefined : jsonArg(args, 'removedJson')
          if (removed !== undefined && !Array.isArray(removed)) throw new Error('removedJson 必须是序号数组')
          return boundedJson(await service.reorderBeatsOf(projectId, {
            episode,
            order,
            ...(removed === undefined ? {} : { removed }),
          }))
        }
        throw new Error(`未知 action：${action}`)
      },
    }),
    tool({
      name: 'creation_asset',
      description: '项目素材（creation_asset）：link 为项目内已有文件建外链并登记台账（relative 必填）；sync 把主链产物同步到素材库；create_folder / delete_folder 管理素材文件夹（name / id）；remove 删除一条素材（id）；node_assets 列出某节点的产物（nodeId）；remove_node_asset 删除节点产物（nodeId + assetId）。上传类动作需要原始请求体，不在工具里提供。Asset library: link, sync, folders, remove, node assets.',
      parameters: {
        action: actionParameter(['link', 'sync', 'create_folder', 'delete_folder', 'remove', 'node_assets', 'remove_node_asset']),
        projectId: requiredProjectId,
        relative: { type: 'string', description: 'link 时的项目内相对路径，例如 uploads/in.png' },
        name: { type: 'string', description: 'link 时的显示名；create_folder 时的文件夹名。' },
        folderId: { type: 'string', description: 'link 时可选：归入的素材文件夹 id。' },
        kind: { type: 'string', enum: ['uploads', 'references'], description: 'link 时的素材种类；省略按目录推断。' },
        id: { type: 'string', description: 'delete_folder / remove 时的目标 id。' },
        nodeId: { type: 'string', description: 'node_assets / remove_node_asset 的节点 id。' },
        assetId: { type: 'string', description: 'remove_node_asset 时的节点产物 id。' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const projectId = text(args, 'projectId')
        const action = text(args, 'action')
        if (action === 'link') {
          return boundedJson(await service.assetLink({
            projectId,
            relative: text(args, 'relative'),
            ...(text(args, 'name') ? { name: text(args, 'name') } : {}),
            ...(text(args, 'folderId') ? { folderId: text(args, 'folderId') } : {}),
            ...(text(args, 'kind') ? { kind: text(args, 'kind') } : {}),
          }))
        }
        if (action === 'sync') return boundedJson(await service.syncAssets(projectId))
        if (action === 'create_folder') return json(await service.createAssetFolder(projectId, text(args, 'name')))
        if (action === 'delete_folder') return json(await service.deleteAssetFolder(projectId, text(args, 'id')))
        if (action === 'remove') return json(await service.removeAsset(projectId, text(args, 'id')))
        if (action === 'node_assets') return boundedJson(await service.listNodeAssetsOf(projectId, text(args, 'nodeId')))
        if (action === 'remove_node_asset') {
          return json(await service.removeNodeAssetOf(projectId, text(args, 'nodeId'), text(args, 'assetId')))
        }
        throw new Error(`未知 action：${action}`)
      },
    }),
    tool({
      name: 'creation_settings',
      description: '创作设置（creation_settings）：get 读取当前设置与状态；update 合并一份设置补丁（patchJson）；asset_channel_save 保存资产通道配置（patchJson）；asset_channel_test 测试资产通道；mediakit_save 保存火山 MediaKit Key（patchJson.key）；mediakit_clear 清除已保存的 MediaKit Key。凭据只能由用户在本机保存，工具不回显明文。Creation settings: read, patch, asset channel, MediaKit key.',
      parameters: {
        action: actionParameter(['get', 'update', 'asset_channel_save', 'asset_channel_test', 'mediakit_save', 'mediakit_clear']),
        patchJson: { type: 'string', description: 'update / asset_channel_save 的设置补丁 JSON 对象；mediakit_save 时为 {"key":"…"}。' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const action = text(args, 'action')
        if (action === 'get') return boundedJson({
          settings: stripInternalPaths(service.getSettings()),
          state: stripInternalPaths(await service.state()),
        })
        if (action === 'asset_channel_test') return boundedJson(await service.assetChannelTest())
        if (action === 'mediakit_clear') return json(await service.clearMediaKit())
        if (action === 'update') return boundedJson(stripInternalPaths(await service.updateSettings(jsonObjectArg(args, 'patchJson') as Partial<CreationSettings>)))
        if (action === 'asset_channel_save') return boundedJson(await service.saveAssetChannel(jsonObjectArg(args, 'patchJson')))
        if (action === 'mediakit_save') {
          const patch = jsonObjectArg(args, 'patchJson')
          const key = typeof patch.key === 'string' ? patch.key : ''
          if (!key.trim()) throw new Error('patchJson 需要 key：{"key":"<MediaKit API Key>"}')
          return json(await service.saveMediaKit({ key }))
        }
        throw new Error(`未知 action：${action}`)
      },
    }),
    tool({
      name: 'creation_white_model',
      description: '白模素材（creation_white_model）：list 列出项目的白模 / Previz 视频；import 导入本机视频文件（path 必须是本机绝对路径，复制到项目内）；remove 删除白模记录与项目内副本（id）。本机来源路径不会返回。White-model assets: list, import a local video, or remove one.',
      parameters: {
        action: actionParameter(['list', 'import', 'remove']),
        projectId: requiredProjectId,
        path: { type: 'string', description: 'import 时的本机视频绝对路径（mp4/mov/webm/mkv，≤2GB）。' },
        name: { type: 'string', description: 'import 时的显示名；省略取文件名。' },
        note: { type: 'string', description: 'import 时的备注（≤500 字）。' },
        id: { type: 'string', description: 'remove 时的白模资产 id。' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const projectId = text(args, 'projectId')
        const action = text(args, 'action')
        if (action === 'list') return json(await service.listWhiteModels(projectId))
        if (action === 'import') {
          const path = text(args, 'path')
          if (!path) throw new Error('import 需要 path：白模视频的本机绝对路径')
          return json(await service.importWhiteModel(projectId, {
            path,
            ...(text(args, 'name') ? { name: text(args, 'name') } : {}),
            ...(text(args, 'note') ? { note: text(args, 'note') } : {}),
          }))
        }
        if (action === 'remove') {
          const id = text(args, 'id')
          if (!id) throw new Error('remove 需要 id：白模资产 id')
          return json(await service.removeWhiteModel(projectId, id))
        }
        throw new Error(`未知 action：${action}`)
      },
    }),
    tool({
      name: 'creation_aipddcut_automation',
      description: 'AI 剪映自动化（creation_aipddcut_automation）：主题 → 分镜 → 剪映/CapCut 草稿的后台任务入口。'
        + 'plan 只规划分镜（不出媒体、不写草稿，参数 brief 必填，可带 mediaPaths/templateId/aspect/style/targetDurationSec/profile）；'
        + 'batch 用同一模板批量出片，payloadJson 里给 briefs 数组，每条独立任务，单条失败不影响其余；'
        + 'cancel 停止一条自动化记录关联的后台任务（automationId 必填）；resume 断点恢复，只重跑未完成的步骤（已完成/运行中会被拒绝）；'
        + 'preview 读取已渲染的预览视频，只回文件名；open_editor 拉起本机剪映或 CapCut（editor=auto/jianying/capcut）；'
        + 'template / preset / draft 分别管理「我的模板」、预设库与草稿库，子动作写在 payloadJson.action。'
        + '复杂参数一律放 payloadJson（JSON 对象），原样并入服务请求。典型示例：'
        + '{"action":"plan","brief":"秋季新品开场","templateId":"hook-3s"}；'
        + '{"action":"batch","payloadJson":"{\\"briefs\\":[\\"A 主题\\",\\"B 主题\\"]}"}；'
        + '{"action":"draft","payloadJson":"{\\"action\\":\\"install\\",\\"id\\":\\"draft-1\\",\\"editor\\":\\"jianying\\"}"}。'
        + '要一条龙生成并安装草稿请用 aipddcut_generate_draft；只做时间线增删改请用 aipddcut_* 工具。\n\n'
        + 'English: AI AIPDDCut automation bridge. plan a storyboard from a brief (no media generated), batch-produce drafts from many briefs, '
        + 'cancel or resume one automation record, read the rendered preview file, launch the local Jianying/CapCut editor, and manage '
        + 'custom templates, presets and the draft library. Put sub-actions and complex parameters in payloadJson, e.g. '
        + '{"action":"template","payloadJson":"{\\"action\\":\\"rename\\",\\"id\\":\\"tpl-1\\",\\"name\\":\\"新名\\"}"}. '
        + 'Use aipddcut_generate_draft to build and install a draft end to end, and aipddcut_* tools for plain timeline edits.',
      parameters: {
        action: actionParameter(['plan', 'batch', 'cancel', 'resume', 'preview', 'open_editor', 'template', 'preset', 'draft']),
        automationId: { type: 'string', description: '自动化记录 id：cancel / resume / preview 必填（也可放在 payloadJson.id）。' },
        brief: { type: 'string', description: 'plan 时的主题、口播稿或营销活动；与 payloadJson.brief 等效，顶层优先。' },
        editor: { type: 'string', enum: ['auto', 'jianying', 'capcut'], description: 'open_editor 时要拉起的剪辑器；默认 auto。' },
        payloadJson: {
          type: 'string',
          description: '复杂参数的 JSON 对象，按 action 并入服务请求：plan 用 {brief, mediaPaths, templateId, aspect, style, targetDurationSec, profile}；'
            + 'batch 用 {briefs, mediaPaths, templateId…}；template / preset / draft 用 {action, id, name, presetId, replacements…}。',
        },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const action = text(args, 'action')
        const payload = text(args, 'payloadJson') === '' ? {} : jsonObjectArg(args, 'payloadJson')
        const id = text(args, 'automationId') || (typeof payload.id === 'string' ? payload.id.trim() : '')
        const requireId = (): string => {
          if (!id) throw new Error(`${action} 需要 automationId：一条自动化记录 id（aipddcut automation 列表或面板可见）`)
          return id
        }
        if (action === 'plan') {
          const brief = text(args, 'brief')
          return boundedJson(await service.planAipddCutAutomation({ ...payload, ...(brief === '' ? {} : { brief }) }))
        }
        if (action === 'batch') {
          const brief = text(args, 'brief')
          const briefs = Array.isArray(payload.briefs) ? payload.briefs : brief === '' ? undefined : [brief]
          if (briefs === undefined) throw new Error('batch 需要 payloadJson.briefs：主题数组（或顶层 brief）')
          return boundedJson(await service.batchAipddCutAutomation({ ...payload, briefs }))
        }
        if (action === 'cancel') return boundedJson(await service.cancelAipddCutAutomation(requireId()))
        if (action === 'resume') return boundedJson(await service.resumeAipddCutAutomation(requireId()))
        if (action === 'preview') {
          const target = requireId()
          const file = await service.aipddcutAutomationPreview(target)
          // 预览是本机绝对路径：只回文件名，完整路径留在面板。
          return json({ automationId: target, file: basename(file) })
        }
        if (action === 'open_editor') {
          const launched = await service.openAipddCutEditor(text(args, 'editor') || 'auto')
          // 剪辑器安装路径是本机绝对路径，只回身份与名称。
          return json({ ok: true, editor: { id: launched.id, name: launched.name } })
        }
        if (action === 'template' || action === 'preset' || action === 'draft') {
          if (text(payload, 'action') === '') {
            throw new Error(`${action} 需要 payloadJson.action：${action === 'draft'
              ? 'rename / duplicate / delete / install / import / reveal'
              : action === 'preset' ? 'create_from_automation / create / apply / apply_draft / delete / rename' : 'create / delete / rename'}`)
          }
          const result = action === 'template'
            ? await service.aipddcutTemplateAction(payload)
            : action === 'preset' ? await service.aipddcutPresetAction(payload) : await service.aipddcutDraftAction(payload)
          return boundedJson(result)
        }
        throw new Error(`未知 action：${action}`)
      },
    }),
  ]
  // 别名解析目标工具一次：注册表与 execute 仍是同一份旧实现。
  const targets = new Map(legacy.map(definition => [definition.name, definition]))
  return [...legacy, ...CONTEXT_TOOL_SPECS.map(spec => contextTool(spec, targets))]
}
