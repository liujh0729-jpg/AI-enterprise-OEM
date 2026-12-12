import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { DramaService } from './service.js'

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

export function dramaTools(service: DramaService): ToolDefinition[] {
  return [
    tool({
      name: 'drama_check',
      description: '检查「创作」插件：宿主文本模型、媒体网关、工作区与项目数量。媒体网关未接入时，图片/视频/语音阶段不会执行，文本主链不受影响。',
      parameters: {},
      output,
      async execute() {
        return json(await service.check())
      },
    }),
    tool({
      name: 'drama_projects',
      description: '项目管理：list 列出项目；create 默认创建空项目（只填标题即可）；create 同时给 source、或 import 从本机 txt/md 导入时，会一并保存小说。创建后可在「创作」画布继续，或先导入小说再 drama_ingest。',
      parameters: {
        action: { type: 'string', enum: ['list', 'create', 'import'], description: '操作，默认 list' },
        projectId: { type: 'string', description: '项目 id；create 时可省略，默认从标题生成' },
        title: { type: 'string', description: '项目标题' },
        source: { type: 'string', description: 'create 时可选的小说正文；留空即创建空项目' },
        path: { type: 'string', description: 'import 时的本机小说绝对路径' },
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
        if (action === 'export') return json(await service.exportProject(id))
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
      async execute(args: Record<string, unknown>) {
        return json({ job: await service.startIngest(text(args, 'projectId')) })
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
      async execute(args: Record<string, unknown>) {
        return json({ job: await service.startEpisodes(text(args, 'projectId'), numberOr(args, 'count')) })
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
        return json({ job: await service.startStory(id, episode, text(args, 'notes') || undefined) })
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
      async execute(args: Record<string, unknown>) {
        return json({ job: await service.startScript(text(args, 'projectId'), numberOr(args, 'episode'), numberOr(args, 'beats')) })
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
      async execute(args: Record<string, unknown>) {
        const kind = text(args, 'kind') as 'characters' | 'scenes' | 'props'
        if (!['characters', 'scenes', 'props'].includes(kind)) throw new Error('kind 只能是 characters / scenes / props')
        return json({ job: await service.startPlan(text(args, 'projectId'), kind) })
      },
    }),
    tool({
      name: 'drama_prompts',
      description: '为所有已生成的 beat 补齐首帧提示词与视频提示词，并回写 script.json/script.md。后台任务，返回 jobId。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        return json({ job: await service.startPrompts(text(args, 'projectId')) })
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
        return json({ job: await service.startMedia(text(args, 'projectId'), kind, options) })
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
        return json({ job: await service.startRun(text(args, 'projectId'), options) })
      },
    }),
    tool({
      name: 'drama_assets',
      description: '列出项目的本地产物路径：原文、故事、剧本、字幕、定妆照、场景图、首帧、视频、配音、成片与 compose.json。所有媒体都在本地项目目录。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        return json(await service.assetsOf(text(args, 'projectId')))
      },
    }),
    tool({
      name: 'drama_models',
      description: '列出 DSH 文本模型选择，以及 AIPDD 多模态插件当前网关可用的图片/视频/语音模型（按 kind 分组），供选择显式 model。',
      parameters: {},
      output,
      async execute() {
        return json(await service.mediaModels())
      },
    }),
    tool({
      name: 'drama_tos',
      description: '火山 TOS 对象存储：status 查看配置；test 上传并删除测试对象；upload 把项目内产物（relative）或本机文件（path）上传到 TOS，返回预签名 URL/公有 URL。AK/SK 只能在设置页填写，不能通过工具传入。',
      parameters: {
        action: { type: 'string', enum: ['status', 'test', 'upload'], description: '操作，默认 status' },
        projectId: { type: 'string', description: 'upload 时的项目 id' },
        relative: { type: 'string', description: 'upload 时的项目内相对路径，例如 ep001/videos/beat_001.mp4' },
        path: { type: 'string', description: 'upload 时的本机绝对路径' },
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
      name: 'drama_status',
      description: '查询任务或项目状态：传 jobId 查单个任务；传 projectId 查该项目任务；都不传查最近任务。',
      parameters: {
        projectId: { type: 'string', description: '项目 id' },
        jobId: { type: 'string', description: '任务 id' },
      },
      output,
      // defineTool 的 execute 固定返回 Promise；这里的服务查询是同步的，直接包一层。
      execute(args: Record<string, unknown>): Promise<string> {
        return Promise.resolve(json(service.status(text(args, 'projectId') || undefined, text(args, 'jobId') || undefined)))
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
        return Promise.resolve(json(service.cancelJob(text(args, 'jobId'))))
      },
    }),
  ]
}
