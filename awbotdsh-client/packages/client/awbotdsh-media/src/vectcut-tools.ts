import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { saveProjectDraft } from './vectcut-draft.js'
import { installSavedDraft, editorTargets } from './vectcut-install.js'
import { probeMedia } from './vectcut-media.js'
import {
  addClip,
  addText,
  createProject,
  defaultClipKindHint,
  importSubtitles,
  itemSummary,
  listProjects,
  loadProject,
  projectSummary,
  removeItem,
  updateClip,
  updateText,
} from './vectcut-project.js'
import type { VectCutProfile } from './vectcut-types.js'

const output = {
  schema: { type: 'string' },
  render: (_args: unknown, value: string) => [{ type: 'text', text: value }],
}

interface ToolOptions {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (args: Record<string, unknown>, exec: { signal: AbortSignal }) => Promise<string> | string
}

// defineTool enforces the schema at runtime; this thin wrapper keeps the per-tool call sites free of
// repeated generic arguments while still returning the registry's ToolDefinition type.
const tool = defineTool as unknown as (options: ToolOptions & { output: typeof output }) => ToolDefinition

function json(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

/** Read a tool argument as text; non-scalars become the empty string. */
function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function profile(value: unknown): VectCutProfile | undefined {
  if (value === undefined || value === '') return undefined
  if (value === 'jianying_pro_10' || value === 'jianying_legacy' || value === 'capcut_legacy') return value
  throw new Error('profile 只能是 jianying_pro_10、jianying_legacy 或 capcut_legacy')
}

function editor(value: unknown): 'auto' | 'jianying' | 'capcut' | undefined {
  if (value === undefined || value === '') return undefined
  if (value === 'auto' || value === 'jianying' || value === 'capcut') return value
  throw new Error('editor 只能是 auto、jianying 或 capcut')
}

export function vectcutTools(): ToolDefinition[] {
  return [
    tool({
      name: 'vectcut_create_project',
      description: '创建一个纯本地的视频剪辑项目。默认剪映专业版 1080x1920/30fps；不联网。',
      parameters: {
        name: { type: 'string', description: '项目名' },
        width: { type: 'number', description: '画布宽度像素，默认 1080' },
        height: { type: 'number', description: '画布高度像素，默认 1920' },
        fps: { type: 'number', description: '帧率，默认 30' },
        profile: { type: 'string', enum: ['jianying_pro_10', 'jianying_legacy', 'capcut_legacy'], description: '草稿格式；默认 jianying_pro_10' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const project = await createProject({
          name: typeof args.name === 'string' ? args.name : undefined,
          width: Number(args.width) || undefined,
          height: Number(args.height) || undefined,
          fps: Number(args.fps) || undefined,
          profile: profile(args.profile),
        })
        return json({ ok: true, project: projectSummary(project) })
      },
    }),
    tool({
      name: 'vectcut_list_projects',
      description: '列出本机保存的 AIPDD-VectCut 剪辑项目。',
      parameters: {
        limit: { type: 'number', description: '最多返回条数，默认 50' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const projects = await listProjects(Number(args.limit) || 50)
        return json({ projects: projects.map(project => ({
          id: project.id,
          name: project.name,
          profile: project.profile,
          width: project.width,
          height: project.height,
          fps: project.fps,
          itemCount: project.items.length,
          updatedAt: project.updatedAt,
        })) })
      },
    }),
    tool({
      name: 'vectcut_inspect_project',
      description: '查看本地剪辑项目的全部片段、时长、轨道和文字。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目标识' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        return json(projectSummary(await loadProject(text(args.projectId))))
      },
    }),
    tool({
      name: 'vectcut_probe_media',
      description: '读取本机视频/图片/音频的时长与尺寸，用于添加片段前确认素材信息；只读本地文件。',
      parameters: {
        path: { type: 'string', required: true, description: '本机绝对路径，不接受 URL' },
        kind: { type: 'string', enum: ['video', 'image', 'audio'], description: '素材类型；默认按扩展名判断' },
        durationMs: { type: 'number', description: '容器读不出时长时手工提供' },
        width: { type: 'number', description: '手工提供宽度' },
        height: { type: 'number', description: '手工提供高度' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const probe = await probeMedia(text(args.path), {
          kind: defaultClipKindHint(args.kind),
          durationMs: Number(args.durationMs) || undefined,
          width: Number(args.width) || undefined,
          height: Number(args.height) || undefined,
        }, exec.signal)
        return json({
          path: probe.path,
          name: probe.name,
          kind: probe.kind,
          durationMs: probe.durationUs / 1000,
          width: probe.width,
          height: probe.height,
          size: probe.size,
          durationSource: probe.durationSource,
        })
      },
    }),
    tool({
      name: 'vectcut_add_clip',
      description: '把本机视频、图片或音频加入本地项目时间线；可裁剪、调速、调音量、缩放和移动。重叠时自动换轨道。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目标识' },
        path: { type: 'string', required: true, description: '本机素材绝对路径' },
        kind: { type: 'string', enum: ['video', 'image', 'audio'], description: '素材类型；默认按扩展名判断' },
        mediaDurationMs: { type: 'number', description: '容器读不出时长时，手工提供素材总时长' },
        startMs: { type: 'number', description: '时间线开始位置；省略则接在同类素材末尾' },
        durationMs: { type: 'number', description: '片段时长；省略则用素材剩余时长' },
        trimStartMs: { type: 'number', description: '从素材开头裁掉多少毫秒' },
        volume: { type: 'number', description: '音量 0-2，默认 1' },
        speed: { type: 'number', description: '速度 0.1-10，默认 1' },
        fadeInMs: { type: 'number', description: '音频淡入时长' },
        fadeOutMs: { type: 'number', description: '音频淡出时长' },
        scale: { type: 'number', description: '等比缩放，默认 1' },
        scaleX: { type: 'number', description: '横向缩放' },
        scaleY: { type: 'number', description: '纵向缩放' },
        transformX: { type: 'number', description: '水平位置，-2 到 2' },
        transformY: { type: 'number', description: '垂直位置，-2 到 2' },
        rotation: { type: 'number', description: '旋转角度' },
        track: { type: 'string', description: '指定轨道名；省略自动选择' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const result = await addClip(text(args.projectId), {
          path: text(args.path),
          kind: defaultClipKindHint(args.kind),
          mediaDurationMs: Number(args.mediaDurationMs) || undefined,
          startMs: args.startMs === undefined ? undefined : Number(args.startMs),
          durationMs: Number(args.durationMs) || undefined,
          trimStartMs: Number(args.trimStartMs) || undefined,
          volume: args.volume === undefined ? undefined : Number(args.volume),
          speed: args.speed === undefined ? undefined : Number(args.speed),
          fadeInMs: args.fadeInMs === undefined ? undefined : Number(args.fadeInMs),
          fadeOutMs: args.fadeOutMs === undefined ? undefined : Number(args.fadeOutMs),
          scale: args.scale === undefined ? undefined : Number(args.scale),
          scaleX: args.scaleX === undefined ? undefined : Number(args.scaleX),
          scaleY: args.scaleY === undefined ? undefined : Number(args.scaleY),
          transformX: args.transformX === undefined ? undefined : Number(args.transformX),
          transformY: args.transformY === undefined ? undefined : Number(args.transformY),
          rotation: args.rotation === undefined ? undefined : Number(args.rotation),
          track: typeof args.track === 'string' ? args.track : undefined,
        }, exec.signal)
        const durationMs = result.project.items.reduce((end, item) => Math.max(end, item.startUs + item.durationUs), 0) / 1000
        return json({ ok: true, item: itemSummary(result.item), durationMs })
      },
    }),
    tool({
      name: 'vectcut_add_text',
      description: '在本地项目时间线上添加文字或标题。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目标识' },
        text: { type: 'string', required: true, description: '文字内容' },
        startMs: { type: 'number', description: '开始位置；省略则接在文字末尾' },
        durationMs: { type: 'number', required: true, description: '显示时长' },
        fontSize: { type: 'number', description: '字号 1-100，默认 8' },
        color: { type: 'string', description: '#RRGGBB，默认白色' },
        bold: { type: 'boolean', description: '是否粗体' },
        backgroundColor: { type: 'string', description: '#RRGGBB 文字背景' },
        backgroundAlpha: { type: 'number', description: '背景不透明度 0-1' },
        transformX: { type: 'number', description: '水平位置，-2 到 2' },
        transformY: { type: 'number', description: '垂直位置，-2 到 2' },
        scale: { type: 'number', description: '缩放' },
        track: { type: 'string', description: '指定文字轨道' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const result = await addText(text(args.projectId), {
          text: text(args.text),
          startMs: args.startMs === undefined ? undefined : Number(args.startMs),
          durationMs: Number(args.durationMs),
          fontSize: Number(args.fontSize) || undefined,
          color: typeof args.color === 'string' ? args.color : undefined,
          bold: args.bold === true,
          backgroundColor: typeof args.backgroundColor === 'string' ? args.backgroundColor : undefined,
          backgroundAlpha: args.backgroundAlpha === undefined ? undefined : Number(args.backgroundAlpha),
          transformX: args.transformX === undefined ? undefined : Number(args.transformX),
          transformY: args.transformY === undefined ? undefined : Number(args.transformY),
          scale: args.scale === undefined ? undefined : Number(args.scale),
          track: typeof args.track === 'string' ? args.track : undefined,
        })
        return json({ ok: true, item: itemSummary(result.item) })
      },
    }),
    tool({
      name: 'vectcut_import_subtitles',
      description: '把本机 SRT/VTT 字幕文件导入本地项目，生成逐条文字片段。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目标识' },
        path: { type: 'string', required: true, description: '本机字幕绝对路径' },
        offsetMs: { type: 'number', description: '整体时间偏移，可为负数' },
        fontSize: { type: 'number', description: '字幕字号，默认 8' },
        color: { type: 'string', description: '#RRGGBB' },
        bold: { type: 'boolean', description: '是否粗体' },
        backgroundColor: { type: 'string', description: '#RRGGBB 背景色' },
        backgroundAlpha: { type: 'number', description: '背景不透明度' },
        track: { type: 'string', description: '统一放到指定文字轨道' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const result = await importSubtitles(text(args.projectId), {
          path: text(args.path),
          offsetMs: args.offsetMs === undefined ? undefined : Number(args.offsetMs),
          fontSize: Number(args.fontSize) || undefined,
          color: typeof args.color === 'string' ? args.color : undefined,
          bold: args.bold === true,
          backgroundColor: typeof args.backgroundColor === 'string' ? args.backgroundColor : undefined,
          backgroundAlpha: args.backgroundAlpha === undefined ? undefined : Number(args.backgroundAlpha),
          track: typeof args.track === 'string' ? args.track : undefined,
        })
        const durationMs = result.project.items.reduce((end, item) => Math.max(end, item.startUs + item.durationUs), 0) / 1000
        return json({ ok: true, count: result.count, durationMs })
      },
    }),
    tool({
      name: 'vectcut_update_clip',
      description: '修改已有视频/图片/音频片段的开始时间、时长、裁剪点、音量、速度或画面位置。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目标识' },
        itemId: { type: 'string', required: true, description: '片段标识' },
        startMs: { type: 'number', description: '新的开始位置' },
        durationMs: { type: 'number', description: '新的时长' },
        trimStartMs: { type: 'number', description: '新的素材裁剪起点' },
        volume: { type: 'number', description: '音量 0-2' },
        speed: { type: 'number', description: '速度 0.1-10' },
        fadeInMs: { type: 'number', description: '淡入时长' },
        fadeOutMs: { type: 'number', description: '淡出时长' },
        scale: { type: 'number', description: '等比缩放' },
        scaleX: { type: 'number', description: '横向缩放' },
        scaleY: { type: 'number', description: '纵向缩放' },
        transformX: { type: 'number', description: '水平位置' },
        transformY: { type: 'number', description: '垂直位置' },
        rotation: { type: 'number', description: '旋转角度' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const value = (key: string): number | undefined => args[key] === undefined ? undefined : Number(args[key])
        const result = await updateClip(text(args.projectId), text(args.itemId), {
          startMs: value('startMs'),
          durationMs: value('durationMs'),
          trimStartMs: value('trimStartMs'),
          volume: value('volume'),
          speed: value('speed'),
          fadeInMs: value('fadeInMs'),
          fadeOutMs: value('fadeOutMs'),
          scale: value('scale'),
          scaleX: value('scaleX'),
          scaleY: value('scaleY'),
          transformX: value('transformX'),
          transformY: value('transformY'),
          rotation: value('rotation'),
        })
        return json({ ok: true, item: itemSummary(result.item) })
      },
    }),
    tool({
      name: 'vectcut_update_text',
      description: '修改已有文字片段的内容、时间、样式或位置。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目标识' },
        itemId: { type: 'string', required: true, description: '文字片段标识' },
        text: { type: 'string', description: '新文字' },
        startMs: { type: 'number', description: '新的开始位置' },
        durationMs: { type: 'number', description: '新的显示时长' },
        fontSize: { type: 'number', description: '字号' },
        color: { type: 'string', description: '#RRGGBB' },
        bold: { type: 'boolean', description: '是否粗体' },
        backgroundColor: { type: 'string', description: '#RRGGBB' },
        backgroundAlpha: { type: 'number', description: '背景不透明度' },
        transformX: { type: 'number', description: '水平位置' },
        transformY: { type: 'number', description: '垂直位置' },
        scale: { type: 'number', description: '缩放' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const value = (key: string): number | undefined => args[key] === undefined ? undefined : Number(args[key])
        const result = await updateText(text(args.projectId), text(args.itemId), {
          text: typeof args.text === 'string' ? args.text : undefined,
          startMs: value('startMs'),
          durationMs: value('durationMs'),
          fontSize: value('fontSize'),
          color: typeof args.color === 'string' ? args.color : undefined,
          bold: typeof args.bold === 'boolean' ? args.bold : undefined,
          backgroundColor: typeof args.backgroundColor === 'string' ? args.backgroundColor : undefined,
          backgroundAlpha: value('backgroundAlpha'),
          transformX: value('transformX'),
          transformY: value('transformY'),
          scale: value('scale'),
        })
        return json({ ok: true, item: itemSummary(result.item) })
      },
    }),
    tool({
      name: 'vectcut_remove_item',
      description: '从本地项目删除一个片段。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目标识' },
        itemId: { type: 'string', required: true, description: '片段标识' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const project = await removeItem(text(args.projectId), text(args.itemId))
        return json({ ok: true, itemCount: project.items.length })
      },
    }),
    tool({
      name: 'vectcut_save_draft',
      description: '把本地项目写成剪映/CapCut 草稿；可选复制到本机编辑器草稿目录。只写本机磁盘。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目标识' },
        outputDir: { type: 'string', description: '草稿输出目录，默认 $DSH_HOME/awbotdsh-vectcut/drafts' },
        name: { type: 'string', description: '草稿名称；省略用项目名' },
        overwrite: { type: 'boolean', description: '允许覆盖同名草稿' },
        install: { type: 'boolean', description: '保存后复制到本机剪映/CapCut 草稿目录' },
        editor: { type: 'string', enum: ['auto', 'jianying', 'capcut'], description: '安装目标；默认 auto' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const project = await loadProject(text(args.projectId))
        const result = await saveProjectDraft(project, {
          outputDir: typeof args.outputDir === 'string' ? args.outputDir : undefined,
          name: typeof args.name === 'string' ? args.name : undefined,
          overwrite: args.overwrite === true,
          install: args.install === true,
          editor: editor(args.editor),
        }, exec.signal)
        return json({
          ok: true,
          projectId: result.projectId,
          name: result.name,
          profile: result.profile,
          draftDir: result.draftDir,
          durationMs: result.durationUs / 1000,
          itemCount: result.itemCount,
          assetCount: result.assetCount,
          editors: result.editors,
          installed: result.installed,
          installError: result.installError,
        })
      },
    }),
    tool({
      name: 'vectcut_list_editors',
      description: '检测本机剪映专业版/CapCut 的草稿目录，不启动也不联网。',
      parameters: {},
      output,
      execute() {
        return json({ editors: editorTargets() })
      },
    }),
    tool({
      name: 'vectcut_install_draft',
      description: '把已保存的本地草稿复制到本机剪映/CapCut 草稿目录。',
      parameters: {
        savedDraftDir: { type: 'string', required: true, description: 'vectcut_save_draft 返回的草稿目录' },
        editor: { type: 'string', enum: ['auto', 'jianying', 'capcut'], description: '目标编辑器；默认 auto' },
        overwrite: { type: 'boolean', description: '允许覆盖编辑器里的同名草稿' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const installed = await installSavedDraft(text(args.savedDraftDir), {
          editor: editor(args.editor),
          overwrite: args.overwrite === true,
        })
        return json({ ok: true, ...installed })
      },
    }),
  ]
}
