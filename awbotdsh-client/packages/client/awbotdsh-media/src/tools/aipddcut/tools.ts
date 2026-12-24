import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { LlmRunner } from '../../llm.js'
import { saveProjectDraft } from './draft.js'
import { installSavedDraft } from './install.js'
import { editorTargets } from './editor.js'
import { probeMedia } from './media.js'
import {
  buildAutomationDraft,
  normalizeAutomationInput,
  normalizePlan,
  planAutomation,
  probeAutomationAssets,
  replanSegment,
  type PlanAutomationOptions,
} from './automation.js'
import {
  deleteDraft,
  duplicateDraft,
  importDraft,
  inspectDraft,
  installLibraryDraft,
  listDrafts,
  renameDraft,
} from './library.js'
import {
  applyPreset,
  createPresetFromProject,
  deletePreset,
  inspectPreset,
  listPresets,
  renamePreset,
} from './presets.js'
import { listTemplates } from './templates.js'
import {
  addEditorClip,
  exportEditorDraft,
  listEditorDocuments,
  loadEditorDocument,
  normalizeEditorDocument,
  removeEditorClip,
  saveEditorDocument,
  splitEditorClip,
  updateEditorClip,
} from './editor-persist.js'
import {
  addClip,
  addEffect,
  addSticker,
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
} from './project.js'
import type { AIPDDCutProfile } from './types.js'
import { exportNle, fromAipddCutProject, NLE_EXTENSIONS, type NleFormat } from './nle-export.js'

export interface AipddCutToolBridge {
  readonly llm?: LlmRunner
  readonly aspectRatio?: () => string
  /** 配置了视觉模型时的素材看图理解；缺省时规划只用文本素材清单。 */
  readonly describeAssets?: PlanAutomationOptions['describeAssets']
}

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

function profile(value: unknown): AIPDDCutProfile | undefined {
  if (value === undefined || value === '') return undefined
  if (value === 'jianying_pro_10' || value === 'jianying_legacy' || value === 'capcut_legacy') return value
  throw new Error('profile 只能是 jianying_pro_10、jianying_legacy 或 capcut_legacy')
}

function editor(value: unknown): 'auto' | 'jianying' | 'capcut' | undefined {
  if (value === undefined || value === '') return undefined
  if (value === 'auto' || value === 'jianying' || value === 'capcut') return value
  throw new Error('editor 只能是 auto、jianying 或 capcut')
}

export function aipddcutTools(bridge: AipddCutToolBridge = {}): ToolDefinition[] {
  const normalizeInput = (args: Record<string, unknown>) => {
    const aspect = bridge.aspectRatio?.()
    return normalizeAutomationInput(args, aspect === undefined ? {} : { aspectRatio: aspect })
  }
  return [
    tool({
      name: 'aipddcut_create_project',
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
      name: 'aipddcut_list_projects',
      description: '列出本机保存的 AIPDDCut 剪辑项目。',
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
      name: 'aipddcut_inspect_project',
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
      name: 'aipddcut_probe_media',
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
      name: 'aipddcut_add_clip',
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
        maskEffectId: { type: 'string', description: '蒙版资源 id（剪映自带蒙版）' },
        maskResourceId: { type: 'string', description: '蒙版 resource_id' },
        maskName: { type: 'string', description: '蒙版名称，如 圆形/矩形' },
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
          ...(typeof args.maskResourceId === 'string' && args.maskResourceId.trim() !== ''
            ? {
              mask: {
                effectId: text(args.maskEffectId),
                resourceId: text(args.maskResourceId),
                name: text(args.maskName) || 'mask',
                shape: 'circle' as const,
                centerX: 0,
                centerY: 0,
                width: 0.5,
                height: 0.5,
                feather: 0,
              },
            }
            : {}),
          track: typeof args.track === 'string' ? args.track : undefined,
        }, exec.signal)
        const durationMs = result.project.items.reduce((end, item) => Math.max(end, item.startUs + item.durationUs), 0) / 1000
        return json({ ok: true, item: itemSummary(result.item), durationMs })
      },
    }),
    tool({
      name: 'aipddcut_add_text',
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
        strokeColor: { type: 'string', description: '描边颜色 #RRGGBB' },
        strokeWidth: { type: 'number', description: '描边宽度 0-1' },
        shadowColor: { type: 'string', description: '阴影颜色 #RRGGBB' },
        shadowAlpha: { type: 'number', description: '阴影不透明度 0-1' },
        animationInEffectId: { type: 'string', description: '入场动画 effect_id（剪映自带文字动画）' },
        animationInResourceId: { type: 'string', description: '入场动画 resource_id' },
        animationInName: { type: 'string', description: '入场动画名称，如 弹入/卡拉OK' },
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
          strokeColor: typeof args.strokeColor === 'string' ? args.strokeColor : undefined,
          strokeWidth: args.strokeWidth === undefined ? undefined : Number(args.strokeWidth),
          shadowColor: typeof args.shadowColor === 'string' ? args.shadowColor : undefined,
          shadowAlpha: args.shadowAlpha === undefined ? undefined : Number(args.shadowAlpha),
          ...(typeof args.animationInResourceId === 'string' && args.animationInResourceId.trim() !== ''
            ? {
              animationIn: {
                effectId: text(args.animationInEffectId),
                resourceId: text(args.animationInResourceId),
                name: text(args.animationInName) || 'in',
                durationMs: 500,
              },
            }
            : {}),
          track: typeof args.track === 'string' ? args.track : undefined,
        })
        return json({ ok: true, item: itemSummary(result.item) })
      },
    }),
    tool({
      name: 'aipddcut_add_overlay',
      description: '在本地项目上添加独立轨道的特效或贴纸（只引用剪映自带资源 id，不携带素材文件）。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目标识' },
        kind: { type: 'string', enum: ['effect', 'sticker'], required: true, description: '特效或贴纸' },
        effectId: { type: 'string', required: true, description: '剪映资源的 effect_id' },
        resourceId: { type: 'string', required: true, description: '剪映资源的 resource_id' },
        name: { type: 'string', description: '资源名称，便于在剪映里辨认' },
        durationMs: { type: 'number', required: true, description: '持续时长' },
        startMs: { type: 'number', description: '开始位置；省略接在同类元素末尾' },
        track: { type: 'string', description: '指定轨道名' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const input = {
          effectId: text(args.effectId),
          resourceId: text(args.resourceId),
          name: text(args.name),
          durationMs: Number(args.durationMs),
          startMs: args.startMs === undefined ? undefined : Number(args.startMs),
          track: typeof args.track === 'string' ? args.track : undefined,
        }
        const result = args.kind === 'sticker'
          ? await addSticker(text(args.projectId), input)
          : await addEffect(text(args.projectId), input)
        return json({ ok: true, item: itemSummary(result.item) })
      },
    }),
    tool({
      name: 'aipddcut_import_subtitles',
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
      name: 'aipddcut_update_clip',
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
      name: 'aipddcut_update_text',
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
      name: 'aipddcut_remove_item',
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
      name: 'aipddcut_save_draft',
      description: '把本地项目写成剪映/CapCut 草稿；可选复制到本机编辑器草稿目录。只写本机磁盘。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目标识' },
        outputDir: { type: 'string', description: '草稿输出目录，默认 $DSH_HOME/awbotdsh-aipddcut/drafts' },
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
      name: 'aipddcut_export_nle',
      description: '把本地剪辑项目导出成其他剪辑软件可导入的工程文件（Premiere XML / FCPXML / EDL）。只在本机生成文本，不联网。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目标识' },
        format: { type: 'string', enum: ['premiere_xml', 'fcpxml', 'edl'], description: '导出格式，默认 premiere_xml' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const project = await loadProject(text(args.projectId))
        const format = (['premiere_xml', 'fcpxml', 'edl'].includes(text(args.format)) ? text(args.format) : 'premiere_xml') as NleFormat
        const timeline = fromAipddCutProject(project)
        const content = exportNle(timeline, format)
        return json({
          ok: true,
          projectId: project.id,
          format,
          extension: NLE_EXTENSIONS[format],
          tracks: timeline.tracks.map(track => ({ kind: track.kind, clips: track.clips.length })),
          content,
        })
      },
    }),
    tool({
      name: 'aipddcut_list_editors',
      description: '检测本机剪映专业版/CapCut 的草稿目录，不启动也不联网。',
      parameters: {},
      output,
      execute() {
        return json({ editors: editorTargets() })
      },
    }),
    tool({
      name: 'aipddcut_install_draft',
      description: '把已保存的本地草稿复制到本机剪映/CapCut 草稿目录。',
      parameters: {
        savedDraftDir: { type: 'string', required: true, description: 'aipddcut_save_draft 返回的草稿目录' },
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
    tool({
      name: 'aipddcut_list_templates',
      description: '列出内置的「精选模板」，每个模板带结构、时长、画幅和推荐风格；做同款时把 templateId 传给 aipddcut_plan_video 或 aipddcut_generate_draft。',
      parameters: {},
      output,
      execute() {
        return json({ templates: listTemplates() })
      },
    }),
    tool({
      name: 'aipddcut_plan_video',
      description: '按主题、本机素材和可选精选模板，让宿主文本模型生成可直接进时间线的分镜方案（不生成图片/视频）。',
      parameters: {
        brief: { type: 'string', required: true, description: '主题、口播稿或营销活动' },
        mediaPaths: { type: 'string', description: '本机素材绝对路径，多个用换行分隔；不接受 URL' },
        templateId: { type: 'string', description: '精选模板 id；省略则按 style 自由规划' },
        aspect: { type: 'string', description: '画幅，如 9:16 / 16:9 / 1:1' },
        style: { type: 'string', enum: ['voiceover', 'montage', 'storyboard'], description: '风格；模板有默认值' },
        targetDurationSec: { type: 'number', description: '目标时长秒；模板有默认值' },
        profile: { type: 'string', enum: ['jianying_pro_10', 'jianying_legacy', 'capcut_legacy'], description: '草稿格式' },
        model: { type: 'string', description: '文本模型（provider|model 或 model）；省略跟随创作/全局默认' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        if (bridge.llm === undefined) throw new Error('当前宿主没有可用的文本模型')
        const input = normalizeInput(args)
        const plan = await planAutomation(bridge.llm, input, exec.signal, { describeAssets: bridge.describeAssets })
        return json({ plan })
      },
    }),
    tool({
      name: 'aipddcut_replan_segment',
      description: '只重写分镜方案里的一段（其余段与素材分配保持不变），返回新方案；可把新方案传给 aipddcut_generate_draft 的 plan 参数重新生成草稿。',
      parameters: {
        plan: { type: 'object', additionalProperties: true, required: true, description: '当前分镜方案（aipddcut_plan_video 返回的 plan）' },
        segmentIndex: { type: 'number', required: true, description: '目标段序号，从 1 开始' },
        instruction: { type: 'string', required: true, description: '对这一段的改写要求，如“更短更口语”“字幕压到 10 字内”' },
        brief: { type: 'string', description: '原主题或口播稿；省略时用方案标题' },
        templateId: { type: 'string', description: '原模板 id，保持结构约束一致' },
        aspect: { type: 'string', description: '画幅' },
        style: { type: 'string', enum: ['voiceover', 'montage', 'storyboard'], description: '风格' },
        targetDurationSec: { type: 'number', description: '目标时长秒' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        if (bridge.llm === undefined) throw new Error('当前宿主没有可用的文本模型')
        const input = normalizeInput(args)
        const current = normalizePlan(args.plan, input, [])
        const index = Number(args.segmentIndex)
        const next = await replanSegment(bridge.llm, input, current, index, text(args.instruction), exec.signal)
        return json({ plan: next })
      },
    }),
    tool({
      name: 'aipddcut_generate_draft',
      description: '一条龙生成剪映/CapCut 草稿：按主题和素材规划分镜、组装时间线、保存草稿并复制到编辑器目录。可指定精选模板；也接受已确认的 plan 避免重复规划。',
      parameters: {
        brief: { type: 'string', required: true, description: '主题、口播稿或营销活动' },
        mediaPaths: { type: 'string', description: '本机素材绝对路径，多个用换行分隔；不接受 URL' },
        templateId: { type: 'string', description: '精选模板 id' },
        aspect: { type: 'string', description: '画幅' },
        style: { type: 'string', enum: ['voiceover', 'montage', 'storyboard'], description: '风格' },
        targetDurationSec: { type: 'number', description: '目标时长秒' },
        profile: { type: 'string', enum: ['jianying_pro_10', 'jianying_legacy', 'capcut_legacy'], description: '草稿格式' },
        install: { type: 'boolean', description: '保存后复制到剪映/CapCut 草稿目录，默认 true' },
        editor: { type: 'string', enum: ['auto', 'jianying', 'capcut'], description: '安装目标，默认 auto' },
        overwrite: { type: 'boolean', description: '允许覆盖同名草稿' },
        plan: { type: 'object', additionalProperties: true, description: '已确认的分镜方案；省略时现场调用文本模型规划' },
      },
      output,
      async execute(args: Record<string, unknown>, exec: { signal: AbortSignal }) {
        const input = normalizeInput(args)
        const probed = await probeAutomationAssets(input.mediaPaths, exec.signal)
        let plan
        if (args.plan !== undefined && args.plan !== null) {
          plan = normalizePlan(args.plan, input, probed.assets)
        } else {
          if (bridge.llm === undefined) throw new Error('当前宿主没有可用的文本模型；请传入 plan 或先在设置里绑定模型')
          plan = await planAutomation(bridge.llm, input, exec.signal)
        }
        const built = await buildAutomationDraft(plan, input)
        return json({
          ok: true,
          projectId: built.projectId,
          plan,
          draft: {
            name: built.draft.name,
            draftDir: built.draft.draftDir,
            profile: built.draft.profile,
            durationUs: built.draft.durationUs,
            itemCount: built.draft.itemCount,
            assetCount: built.draft.assetCount,
            installed: built.draft.installed,
            installError: built.draft.installError,
          },
          warnings: [...probed.warnings, ...plan.warnings, ...built.warnings],
        })
      },
    }),
    tool({
      name: 'aipddcut_list_drafts',
      description: '列出本地草稿库：名称、画幅、时长、轨道/素材数量、封面与更新时间。',
      parameters: {},
      output,
      async execute() {
        return json({ drafts: await listDrafts() })
      },
    }),
    tool({
      name: 'aipddcut_inspect_draft',
      description: '查看一份本地草稿的详细信息（只读磁盘，不打开剪映）。',
      parameters: {
        draftId: { type: 'string', required: true, description: '草稿目录名，即 aipddcut_list_drafts 返回的 id' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        return json({ draft: await inspectDraft(text(args.draftId)) })
      },
    }),
    tool({
      name: 'aipddcut_rename_draft',
      description: '重命名本地草稿（同时更新草稿元信息）。',
      parameters: {
        draftId: { type: 'string', required: true, description: '草稿 id' },
        name: { type: 'string', required: true, description: '新名称' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        return json({ ok: true, draft: await renameDraft(text(args.draftId), text(args.name)) })
      },
    }),
    tool({
      name: 'aipddcut_duplicate_draft',
      description: '复制一份本地草稿，用于做同款或保留原稿。',
      parameters: {
        draftId: { type: 'string', required: true, description: '草稿 id' },
        name: { type: 'string', description: '副本名称；省略自动加“副本”' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        return json({ ok: true, draft: await duplicateDraft(text(args.draftId), text(args.name) || undefined) })
      },
    }),
    tool({
      name: 'aipddcut_delete_draft',
      description: '删除本地草稿库中的一份草稿。不可恢复，调用前应向用户确认。',
      parameters: {
        draftId: { type: 'string', required: true, description: '草稿 id' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        return json(await deleteDraft(text(args.draftId)))
      },
    }),
    tool({
      name: 'aipddcut_install_library_draft',
      description: '把草稿库中的草稿复制到本机剪映/CapCut 草稿目录。',
      parameters: {
        draftId: { type: 'string', required: true, description: '草稿 id' },
        editor: { type: 'string', enum: ['auto', 'jianying', 'capcut'], description: '目标编辑器' },
        overwrite: { type: 'boolean', description: '允许覆盖同名草稿' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const editorId = editor(args.editor)
        const installed = await installLibraryDraft(text(args.draftId), {
          ...(editorId === undefined ? {} : { editor: editorId }),
          overwrite: args.overwrite === true,
        })
        return json({ ok: true, installed })
      },
    }),
    tool({
      name: 'aipddcut_import_draft',
      description: '把本机已有的剪映/CapCut 草稿目录导入草稿库统一管理。',
      parameters: {
        sourceDir: { type: 'string', required: true, description: '含 draft_content.json 或 draft_info.json 的绝对目录' },
        name: { type: 'string', description: '导入后的名称；省略用源目录名' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        return json({ ok: true, draft: await importDraft(text(args.sourceDir), text(args.name) || undefined) })
      },
    }),
    tool({
      name: 'aipddcut_list_presets',
      description: '列出本地预设库：可复用的片段组合（开场、字幕条、卖点卡等），带时长和可替换占位符数量。',
      parameters: {},
      output,
      async execute() {
        return json({ presets: await listPresets() })
      },
    }),
    tool({
      name: 'aipddcut_inspect_preset',
      description: '查看一份预设的占位符和片段结构，apply 前用来确认替换 key。',
      parameters: {
        presetId: { type: 'string', required: true, description: '预设 id' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        return json({ preset: await inspectPreset(text(args.presetId)) })
      },
    }),
    tool({
      name: 'aipddcut_create_preset',
      description: '从现有项目的时间段提取可复用预设；文字变成 textN 占位符，图片/视频/音频变成 imageN/videoN/audioN 占位符，素材会复制进预设目录。',
      parameters: {
        projectId: { type: 'string', required: true, description: '项目 id' },
        name: { type: 'string', description: '预设名称' },
        description: { type: 'string', description: '说明' },
        category: { type: 'string', description: '分类，默认自定义' },
        startMs: { type: 'number', description: '提取起点毫秒，默认 0' },
        endMs: { type: 'number', description: '提取终点毫秒，默认项目总时长' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const preset = await createPresetFromProject({
          projectId: text(args.projectId),
          name: text(args.name) || undefined,
          description: text(args.description) || undefined,
          category: text(args.category) || undefined,
          startMs: args.startMs === undefined ? undefined : Number(args.startMs),
          endMs: args.endMs === undefined ? undefined : Number(args.endMs),
        })
        return json({ ok: true, preset })
      },
    }),
    tool({
      name: 'aipddcut_apply_preset',
      description: '把预设应用到项目时间线；可用 replacements 把 text1/image1/video1/audio1 替换成新文案或本机绝对路径。轨道冲突时自动换轨。省略 projectId 会新建项目。',
      parameters: {
        presetId: { type: 'string', required: true, description: '预设 id' },
        projectId: { type: 'string', description: '目标项目 id；省略新建项目' },
        projectName: { type: 'string', description: '新建项目时的名称' },
        targetStartMs: { type: 'number', description: '放到时间线的开始毫秒，默认 0' },
        replacements: { type: 'object', additionalProperties: true, description: '占位符替换表，如 {"text1":"新标题","image1":"/abs/a.jpg"}' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const replacements = typeof args.replacements === 'object' && args.replacements !== null && !Array.isArray(args.replacements)
          ? Object.fromEntries(Object.entries(args.replacements as Record<string, unknown>).map(([key, value]) => [key, text(value)]))
          : undefined
        const result = await applyPreset({
          presetId: text(args.presetId),
          projectId: text(args.projectId) || undefined,
          projectName: text(args.projectName) || undefined,
          targetStartMs: args.targetStartMs === undefined ? undefined : Number(args.targetStartMs),
          replacements,
        })
        return json({ ok: true, ...result })
      },
    }),
    tool({
      name: 'aipddcut_rename_preset',
      description: '修改预设名称或说明。',
      parameters: {
        presetId: { type: 'string', required: true, description: '预设 id' },
        name: { type: 'string', required: true, description: '新名称' },
        description: { type: 'string', description: '新说明' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        return json({ ok: true, preset: await renamePreset(text(args.presetId), text(args.name), text(args.description) || undefined) })
      },
    }),
    tool({
      name: 'aipddcut_delete_preset',
      description: '删除一份本地预设。不可恢复，调用前应向用户确认。',
      parameters: {
        presetId: { type: 'string', required: true, description: '预设 id' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        return json(await deletePreset(text(args.presetId)))
      },
    }),
    tool({
      name: 'aipddcut_editor_list',
      description: '列出本机已保存的视频剪辑文档（id、片段数、时长、更新时间）。',
      parameters: {},
      output,
      async execute() {
        return json({ documents: await listEditorDocuments(20) })
      },
    }),
    tool({
      name: 'aipddcut_editor_get',
      description: '读取一份视频剪辑文档的完整内容（轨道、片段、播放头）。',
      parameters: { documentId: { type: 'string', required: true, description: '文档 id' } },
      output,
      async execute(args: Record<string, unknown>) {
        return json({ document: await loadEditorDocument(text(args.documentId)) })
      },
    }),
    tool({
      name: 'aipddcut_editor_create',
      description: '新建一份视频剪辑文档；省略尺寸时竖版 1080x1920、30fps。返回文档 id。',
      parameters: {
        width: { type: 'number', description: '画布宽' },
        height: { type: 'number', description: '画布高' },
        fps: { type: 'number', description: '帧率' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const saved = await saveEditorDocument(normalizeEditorDocument({ width: args.width, height: args.height, fps: args.fps }))
        return json({ ok: true, documentId: saved.id, document: saved })
      },
    }),
    tool({
      name: 'aipddcut_editor_add_clip',
      description: '往剪辑文档的视频/音频/文字轨道加一个片段；同层重叠会被拒绝。',
      parameters: {
        documentId: { type: 'string', required: true, description: '文档 id' },
        trackId: { type: 'string', required: true, description: '轨道 id（如 video-1、audio-1、text-1）' },
        name: { type: 'string', description: '片段名' },
        path: { type: 'string', description: '本机素材绝对路径；文字层留空' },
        kind: { type: 'string', enum: ['video', 'image', 'audio', 'text'], description: '片段类型，默认 video' },
        startUs: { type: 'number', description: '时间线起点（微秒）；省略接在末尾' },
        durationUs: { type: 'number', description: '时长（微秒），默认 3 秒' },
        trimStartUs: { type: 'number', description: '从素材开头裁掉多少微秒' },
        speed: { type: 'number', description: '速度 0.1-10' },
        volume: { type: 'number', description: '音量 0-2' },
        text: { type: 'string', description: '文字层内容' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const document = await loadEditorDocument(text(args.documentId))
        const next = addEditorClip(document, args)
        const saved = await saveEditorDocument(next)
        return json({ ok: true, document: saved })
      },
    }),
    tool({
      name: 'aipddcut_editor_update_clip',
      description: '修改剪辑文档里的一个片段（位置、时长、速度、音量、文案等）。',
      parameters: {
        documentId: { type: 'string', required: true, description: '文档 id' },
        clipId: { type: 'string', required: true, description: '片段 id' },
        patch: { type: 'object', additionalProperties: true, required: true, description: '要改的字段：name/text/startUs/durationUs/trimStartUs/speed/volume' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const document = await loadEditorDocument(text(args.documentId))
        const patch = args.patch !== null && typeof args.patch === 'object' && !Array.isArray(args.patch)
          ? args.patch as Record<string, unknown>
          : {}
        const saved = await saveEditorDocument(updateEditorClip(document, text(args.clipId), patch))
        return json({ ok: true, document: saved })
      },
    }),
    tool({
      name: 'aipddcut_editor_remove_clip',
      description: '删除剪辑文档里的一个片段。',
      parameters: {
        documentId: { type: 'string', required: true, description: '文档 id' },
        clipId: { type: 'string', required: true, description: '片段 id' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const document = await loadEditorDocument(text(args.documentId))
        const saved = await saveEditorDocument(removeEditorClip(document, text(args.clipId)))
        return json({ ok: true, document: saved })
      },
    }),
    tool({
      name: 'aipddcut_editor_split_clip',
      description: '在时间点把一个片段切成两段。',
      parameters: {
        documentId: { type: 'string', required: true, description: '文档 id' },
        clipId: { type: 'string', required: true, description: '片段 id' },
        positionUs: { type: 'number', required: true, description: '切割时间点（微秒，时间线绝对位置）' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const document = await loadEditorDocument(text(args.documentId))
        const saved = await saveEditorDocument(splitEditorClip(document, text(args.clipId), Number(args.positionUs)))
        return json({ ok: true, document: saved })
      },
    }),
    tool({
      name: 'aipddcut_editor_polish',
      description: '用 AWBotDSH 文本模型润色剪辑文档里的文字层与字幕文案（只改文案，不动时间线）。',
      parameters: {
        documentId: { type: 'string', required: true, description: '文档 id' },
        instruction: { type: 'string', description: '润色要求；省略时默认补标点、去口头禅' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const document = await loadEditorDocument(text(args.documentId))
        const entries = document.clips.filter(item => item.kind === 'text' || item.text !== '')
        if (entries.length === 0 || bridge.llm === undefined) return json({ ok: true, changed: 0, document })
        const instruction = text(args.instruction) || '润色文案：补全标点、去掉口头禅，保持原意和长度相近'
        const reply = await bridge.llm.complete({
          system: '你是剪辑文案编辑。按 JSON 返回 {"items":[{"id":"片段id","text":"改写后的文案"}]}，只改写给出的条目，不要新增。',
          user: `${instruction}\n\n${JSON.stringify(entries.map(item => ({ id: item.id, text: item.text || item.name })), null, 2)}`,
          maxTokens: 4000,
        })
        const parsed = JSON.parse(reply) as { items?: Array<{ id?: unknown; text?: unknown }> }
        let next = document
        let changed = 0
        for (const item of parsed.items ?? []) {
          if (typeof item.id !== 'string' || typeof item.text !== 'string') continue
          if (!next.clips.some(entry => entry.id === item.id)) continue
          next = updateEditorClip(next, item.id, { text: item.text.slice(0, 500) })
          changed += 1
        }
        const saved = changed === 0 ? document : await saveEditorDocument(next)
        return json({ ok: true, changed, document: saved })
      },
    }),
    tool({
      name: 'aipddcut_editor_export_draft',      description: '把剪辑文档导出为剪映/CapCut 草稿（可直接在剪映中打开），默认安装到编辑器草稿目录。',
      parameters: {
        documentId: { type: 'string', required: true, description: '文档 id' },
        name: { type: 'string', description: '草稿名；省略用文档名' },
        overwrite: { type: 'boolean', description: '允许覆盖同名草稿' },
        install: { type: 'boolean', description: '导出后安装到剪映/CapCut 草稿目录，默认 true' },
      },
      output,
      async execute(args: Record<string, unknown>) {
        const document = await loadEditorDocument(text(args.documentId))
        const result = await exportEditorDraft(document, {
          ...(text(args.name) === '' ? {} : { name: text(args.name) }),
          overwrite: args.overwrite === true,
          install: args.install !== false,
        })
        return json({ ok: true, ...result })
      },
    }),
  ]
}
