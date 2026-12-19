/**
 * 思维导图的 Agent 工具面：列表、读取、创建、增量修改、导出与导入。
 * 全部延迟加载；所有写入都带版本保护，错误给出可执行的下一步。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { MindMapExportFormat, MindMapOp } from './types.ts'
import type { MindMapService } from './service.ts'
import { mermaidToOutline } from '../mermaid.ts'

function json(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/g, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
}

function jsonValue(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

const output = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: json(value) }],
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function numOf(value: unknown): number | undefined {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function opsOf(value: unknown): MindMapOp[] {
  return Array.isArray(value) ? value as MindMapOp[] : []
}

/**
 * 思维导图工具：读大纲后做最小增量修改；导出返回本机路径与下载地址；
 * 导入只读取用户给定的 .xmind 文件，不做网络请求。
 */
export function mindmapTools(service: MindMapService): ToolDefinition[] {
  return [
    defineTool({
      name: 'daily_mindmap_from_mermaid',
      description: '把 Mermaid 文本转成思维导图：mindmap 文本转成大纲后新建文档；非 mindmap 时给出可行动错误。中文：转换不渲染，只产出结构化大纲。英文: Convert Mermaid mindmap text into a new mind-map document.',
      parameters: {
        source: { type: 'string' as const, required: true, description: 'Mermaid 文本（首行 mindmap）。' },
        title: { type: 'string' as const, description: '文档标题。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const outline = mermaidToOutline(textOf(args.source))
        return jsonValue(await service.create({ title: textOf(args.title) || 'Mermaid 思维导图', outline }))
      },
    }),
    defineTool({
      name: 'daily_mindmap_list',
      description: '列出本机思维导图文档。中文：先列出再按 id 读取或修改。英文：List local mind-map documents.',
      parameters: {},
      output,
      deferLoading: true,
      // oxlint-disable-next-line typescript/require-await -- tool execute 契约返回 Promise，同步实现由 async 包装
      execute: async () => jsonValue(service.list()),
    }),
    defineTool({
      name: 'daily_mindmap_get',
      description: '读取一份思维导图。中文：format=json 返回规范文档，outline 返回适合修改的 Markdown 大纲，md 返回阅读版。英文：Read a mind map as JSON, editable outline, or Markdown.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '文档 id，来自 daily_mindmap_list。' },
        format: { type: 'string' as const, enum: ['json', 'outline', 'md'], description: '默认 json。' },
        sheet: { type: 'string' as const, description: '可选工作表 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const doc = await service.get(textOf(args.id))
        const format = args.format === 'outline' ? 'outline' : args.format === 'md' ? 'md' : 'json'
        if (format === 'json') return jsonValue(doc)
        return jsonValue(await service.export(textOf(args.id), format, textOf(args.sheet) ? { sheetId: textOf(args.sheet) } : {}))
      },
    }),
    defineTool({
      name: 'daily_mindmap_create',
      description: '创建思维导图。中文：标题必填；可一次传入 Markdown 大纲（# 根节点，- 子节点，#id 可选）。英文：Create a mind map, optionally from a Markdown outline.',
      parameters: {
        title: { type: 'string' as const, required: true, description: '文档标题。' },
        structure: {
          type: 'string' as const,
          enum: ['mindmap', 'unbalanced', 'logic-right', 'logic-left', 'org-down', 'org-up', 'tree-right', 'tree-left', 'brace-right', 'timeline-vertical', 'timeline-horizontal', 'fishbone-left'],
          description: '默认 logic-right。',
        },
        outline: { type: 'string' as const, description: '可选 Markdown 大纲。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.create({
        title: textOf(args.title),
        ...(textOf(args.structure) ? { structure: textOf(args.structure) as never } : {}),
        ...(textOf(args.outline) ? { outline: textOf(args.outline) } : {}),
      })),
    }),
    defineTool({
      name: 'daily_mindmap_update',
      description: '修改思维导图标题。中文：内容修改请用 daily_mindmap_apply 或 daily_mindmap_outline_save。英文：Rename a mind map.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '文档 id。' },
        title: { type: 'string' as const, required: true, description: '新标题。' },
        expectedRevision: { type: 'number' as const, description: '从 get 得到的 revision，用于冲突保护。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const revision = numOf(args.expectedRevision)
        return jsonValue(await service.update(textOf(args.id), {
          title: textOf(args.title),
          ...(revision === undefined ? {} : { expectedRevision: revision }),
        }))
      },
    }),
    defineTool({
      name: 'daily_mindmap_apply',
      description: '对思维导图做增量操作。中文：ops 支持 add/update/move/remove/setPosition/setStructure/setTheme/addRelationship/removeRelationship；remove 只允许叶子节点，禁止递归删除。英文：Apply incremental mind-map operations; recursive delete is forbidden.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '文档 id。' },
        ops: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true } as const, required: true, description: '操作数组，按顺序执行，失败整批回滚。' },
        expectedRevision: { type: 'number' as const, description: '从 get 得到的 revision。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.apply(
        textOf(args.id),
        opsOf(args.ops),
        numOf(args.expectedRevision),
      )),
    }),
    defineTool({
      name: 'daily_mindmap_outline_save',
      description: '用 Markdown 大纲整体更新思维导图。中文：只改文本/层级/备注/标签/图标/链接/折叠/宽度；关系线、边界、摘要、图片原样保留。英文：Replace the map tree from a Markdown outline while preserving non-outline fields.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '文档 id。' },
        outline: { type: 'string' as const, required: true, description: 'Markdown 大纲；# 根节点，- 子节点，每级 2 空格。' },
        expectedRevision: { type: 'number' as const, description: '从 get 得到的 revision。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.saveOutline(
        textOf(args.id),
        textOf(args.outline),
        numOf(args.expectedRevision),
      )),
    }),
    defineTool({
      name: 'daily_mindmap_export',
      description: '导出思维导图。中文：支持 md/svg/png/jpg/pdf/xmind/json/outline；返回本机路径和下载地址，不要把 base64 原样复述给用户。英文：Export a mind map and return a local path plus download URL.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '文档 id。' },
        format: {
          type: 'string' as const,
          enum: ['md', 'svg', 'png', 'jpg', 'pdf', 'xmind', 'json', 'outline'],
          required: true,
          description: '导出格式。',
        },
        sheet: { type: 'string' as const, description: '可选工作表 id。' },
        scale: { type: 'number' as const, description: '图片/PDF 倍率 1-4，默认图片 2、PDF 3。' },
        background: { type: 'string' as const, enum: ['theme', 'white', 'transparent'], description: '背景；JPG 始终不透明。' },
        includeNotes: { type: 'boolean' as const, description: 'Markdown 是否包含备注，默认 true。' },
        pageSize: { type: 'string' as const, enum: ['auto', 'a4', 'a3'], description: 'PDF 纸张，默认 a4。' },
        orientation: { type: 'string' as const, enum: ['auto', 'portrait', 'landscape'], description: 'PDF 方向，默认 auto。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = textOf(args.id)
        const format = textOf(args.format) as MindMapExportFormat
        const scale = numOf(args.scale)
        const written = await service.writeExport(id, format, {
          ...(textOf(args.sheet) ? { sheetId: textOf(args.sheet) } : {}),
          ...(scale === undefined ? {} : { scale }),
          ...(textOf(args.background) ? { background: textOf(args.background) as never } : {}),
          ...(typeof args.includeNotes === 'boolean' ? { includeNotes: args.includeNotes } : {}),
          ...(textOf(args.pageSize) ? { pageSize: textOf(args.pageSize) as never } : {}),
          ...(textOf(args.orientation) ? { orientation: textOf(args.orientation) as never } : {}),
        })
        return jsonValue({
          ...written,
          downloadUrl: `/api/intelligent-work/daily/download?what=mindmap&id=${encodeURIComponent(id)}&format=${encodeURIComponent(format)}`,
          hint: '把 path 或 downloadUrl 交给用户；图片/PDF 需要桌面端的图像渲染组件。',
        })
      },
    }),
    defineTool({
      name: 'daily_mindmap_import',
      description: '导入 .xmind 文件。中文：只接受本机路径，文件需为未加密的 .xmind；导入后返回新文档。英文：Import an unencrypted .xmind file from a local path.',
      parameters: {
        path: { type: 'string' as const, required: true, description: '本机 .xmind 绝对路径。' },
        title: { type: 'string' as const, description: '可选新标题。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.importXmindFile(
        textOf(args.path),
        textOf(args.title) || undefined,
      )),
    }),
  ]
}
