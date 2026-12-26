/**
 * 创作域的 Agent 工具面（全部延迟加载）：设置、项目列表 / 详情 / 新建、分集与分镜、
 * 提示词预设与故事提示词。由 `dailyTools()` 拼接，工具名统一 `daily_creation_*` 前缀。
 * @module @aipdd/dsh-awbotdsh-intelligent-ecosystem/creations/tools
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { CreationService } from './service.ts'
import { loadProject } from './projects.ts'
import { scriptPromptFor, storyPromptFor } from './story.ts'
import { creationToolboxTools } from './toolbox/tools.ts'
import { creationImageTools } from './image-actions.ts'

function jsonValue (value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value) }],
}

function text (value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function idOf (value: unknown): number {
  const parsed = Math.floor(Number(value) || 0)
  return parsed > 0 ? parsed : 0
}

/**
 * 创作域工具定义。
 * @param service - 创作域服务。
 * @returns 工具定义列表。
 */
export function creationTools (service: CreationService): ToolDefinition[] {
  return [
    ...creationToolboxTools(service),
    ...creationImageTools(service),
    defineTool({
      name: 'daily_creation_settings',
      description: '读取或保存创作域设置（画幅、分辨率、模型选择、并发与目标集数/分镜数等），数据在 $DSH_HOME/awbotdsh-ecosystem/creations/settings.json。' +
        ' 英文：Read or save creation-domain settings (aspect ratio, video resolution, model selections, concurrency, target episodes and beats).',
      parameters: {
        patch: { type: 'string' as const, description: '要保存的设置补丁 JSON 对象字符串（只认已知字段）；省略时只读取当前设置。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const rawPatch = text(args.patch).trim()
        if (!rawPatch) return jsonValue(service.settings())
        let parsedPatch: unknown
        try { parsedPatch = JSON.parse(rawPatch) } catch { throw new Error('patch 必须是合法的 JSON 对象字符串') }
        if (!parsedPatch || typeof parsedPatch !== 'object' || Array.isArray(parsedPatch)) throw new Error('patch 必须是 JSON 对象')
        return jsonValue(await service.saveSettings(parsedPatch))
      },
    }),
    defineTool({
      name: 'daily_creation_projects',
      description: '列出智慧生态里的全部创作项目（影视/小说/短剧项目摘要，按更新时间倒序），并返回无法读取项目的警告。' +
        ' 英文：List all creation projects in the ecosystem with summaries and read warnings.',
      parameters: {},
      output,
      deferLoading: true,
      execute: async () => jsonValue(await service.listProjects()),
    }),
    defineTool({
      name: 'daily_creation_project',
      description: '读取一个创作项目的完整信息：摘要、项目详情（风格、阶段、章节、角色/场景/分集）与当前原文。' +
        ' 英文：Get one creation project by id, including summary, detail and source text.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '创作项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.getProject(text(args.id))),
    }),
    defineTool({
      name: 'daily_creation_create',
      description: '新建一个创作项目；未指定的画幅、目标集数与目标分镜数取自创作设置。英文：Create a creation project; unspecified style fields come from creation settings.',
      parameters: {
        title: { type: 'string' as const, required: true, description: '项目标题（缺省 id 时也用作 id）。' },
        id: { type: 'string' as const, description: '可选项目 id；省略时按标题生成。' },
        source: { type: 'string' as const, description: '可选的小说/剧本文本。' },
        aspectRatio: { type: 'string' as const, description: '可选画幅，如 9:16 / 16:9 / 1:1。' },
        targetEpisodes: { type: 'number' as const, description: '可选目标集数（1-200）。' },
        targetBeats: { type: 'number' as const, description: '可选目标分镜数（4-80）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.createProject({
        ...(text(args.id) ? { id: text(args.id) } : {}),
        title: text(args.title),
        ...(text(args.source) ? { source: text(args.source) } : {}),
        ...(text(args.aspectRatio) ? { aspectRatio: text(args.aspectRatio) } : {}),
        ...(idOf(args.targetEpisodes) ? { targetEpisodes: idOf(args.targetEpisodes) } : {}),
        ...(idOf(args.targetBeats) ? { targetBeats: idOf(args.targetBeats) } : {}),
      })),
    }),
    defineTool({
      name: 'daily_creation_episodes',
      description: '列出某创作项目的全部分集（按集数升序，含每集标题、大纲、钩子、故事稿与分镜数）与项目摘要。' +
        ' 英文：List all episodes of a creation project in ascending order with the project summary.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '创作项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.episodes(text(args.id))),
    }),
    defineTool({
      name: 'daily_creation_episode_save',
      description: '新建或更新某创作项目的一集：只接受 title / summary / keyEvents / hook / story / script / stages / beats，未传字段保持原值。' +
        ' 英文：Create or update one episode of a creation project; unknown fields are ignored and omitted fields keep their value.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '创作项目 id。' },
        episode: { type: 'number' as const, required: true, description: '集数（1-200 的整数）。' },
        title: { type: 'string' as const, description: '可选分集标题。' },
        summary: { type: 'string' as const, description: '可选分集大纲。' },
        hook: { type: 'string' as const, description: '可选结尾悬念。' },
        story: { type: 'string' as const, description: '可选故事稿。' },
        script: { type: 'string' as const, description: '可选剧本。' },
        keyEvents: { type: 'json' as const, description: '可选关键事件字符串数组。' },
        stages: { type: 'json' as const, description: '可选阶段状态对象，如 { story: "done" }。' },
        beats: { type: 'json' as const, description: '可选分镜数组。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const input: Record<string, unknown> = {}
        for (const key of ['title', 'summary', 'hook', 'story', 'script', 'keyEvents', 'stages', 'beats']) {
          if (args[key] !== undefined) input[key] = args[key]
        }
        return jsonValue(await service.saveEpisode(text(args.id), args.episode, input))
      },
    }),
    defineTool({
      name: 'daily_creation_episode_remove',
      description: '删除某创作项目的指定一集（其余分集的集数保持不变）。英文：Remove one episode from a creation project; other episode indexes stay unchanged.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '创作项目 id。' },
        episode: { type: 'number' as const, required: true, description: '集数（1-200 的整数）。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.removeEpisode(text(args.id), args.episode)),
    }),
    defineTool({
      name: 'daily_creation_prompts',
      description: '列出某创作项目的提示词预设（内置默认 + 项目覆盖）。英文：List prompt presets of a creation project.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '创作项目 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.promptPresets(text(args.id))),
    }),
    defineTool({
      name: 'daily_creation_story_prompt',
      description: '为某创作项目的指定集构建故事稿提示词与分镜提示词（纯本地，不调用模型）。英文：Build the story and script prompts for one episode of a creation project without calling a model.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '创作项目 id。' },
        episode: { type: 'number' as const, description: '集数，从 1 开始；默认 1。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const project = await loadProject(text(args.id))
        const episodeIndex = idOf(args.episode) || 1
        return jsonValue({
          storyPrompt: storyPromptFor(project, episodeIndex),
          scriptPrompt: scriptPromptFor(project, episodeIndex),
        })
      },
    }),
  ]
}
