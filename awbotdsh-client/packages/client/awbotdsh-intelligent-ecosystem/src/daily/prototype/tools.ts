/**
 * 原型卡片的 Agent 工具面：列表、读取、创建、导入、增量修改、文字补丁与导出。
 * 全部延迟加载；写入带版本保护；导出返回本机路径与下载地址。
 */
import { readFile } from 'node:fs/promises'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { PrototypeExportOptions, PrototypeFormat, PrototypeOp, TextChange } from './types.ts'
import type { PrototypeService } from './service.ts'
import type { PrototypeDesigner } from './designer.ts'

function json(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&]/gu, character => ({ '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' })[character] ?? character)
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

function opsOf(value: unknown): PrototypeOp[] {
  return Array.isArray(value) ? value as PrototypeOp[] : []
}

/** 单条工具结果的体积上限：超过时只回摘要与本机路径，避免整份文档挤占上下文。 */
const MAX_INLINE_JSON = 60_000

function sizeOf(value: unknown): number {
  return JSON.stringify(value).length
}

function changesOf(value: unknown): TextChange[] {
  return Array.isArray(value) ? value as TextChange[] : []
}

function summaryOf(doc: Awaited<ReturnType<PrototypeService['get']>>): unknown {
  return {
    id: doc.id,
    title: doc.title,
    revision: doc.revision,
    source: doc.source ?? null,
    canvas: doc.canvas,
    counts: doc.importReport?.counts ?? null,
    pages: doc.pages.map(page => ({
      id: page.id,
      name: page.name,
      folder: page.folder ?? [],
      width: page.width,
      height: page.height,
      notes: page.notes ?? null,
    })),
  }
}

export function prototypeTools(service: PrototypeService, prototypeDesigner: PrototypeDesigner): ToolDefinition[] {
  return [
    defineTool({
      name: 'daily_prototype_list',
      description: '列出本机原型文档。中文：先列出，再按 id 读取或修改。英文：List local prototype documents.',
      parameters: {},
      output,
      deferLoading: true,
      execute: () => Promise.resolve(jsonValue(service.list())),
    }),
    defineTool({
      name: 'daily_prototype_get',
      description: '读取一份原型。中文：summary 看页面结构；json 读规范源码（过大时只回摘要与本机路径）；text 读适合改文案的文字稿；report 看导入限制。英文：Read a prototype as summary, JSON source, text sheet, or import report; an oversized JSON returns a summary plus a local path.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '文档 id，来自 daily_prototype_list。' },
        format: { type: 'string' as const, enum: ['json', 'summary', 'text', 'report'], description: '默认 summary。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = textOf(args.id)
        const format = args.format === 'json' || args.format === 'text' || args.format === 'report' ? args.format : 'summary'
        if (format === 'text') return jsonValue(await service.textSheet(id))
        if (format === 'report') return jsonValue(await service.report(id))
        const doc = await service.get(id)
        if (format === 'summary') return jsonValue(summaryOf(doc))
        if (sizeOf(doc) <= MAX_INLINE_JSON) return jsonValue(doc)
        const exported = await service.export(id, 'json', {})
        const path = await service.saveExport(id, exported.filename, exported.body)
        return jsonValue({
          truncated: true,
          summary: summaryOf(doc),
          path,
          bytes: typeof exported.body === 'string' ? Buffer.byteLength(exported.body) : exported.body.byteLength,
          hint: '全文 JSON 已写入 path；改文案请用 format:"text" 加 daily_prototype_text_patch 做局部修改。',
        })
      },
    }),
    defineTool({
      name: 'daily_prototype_create',
      description: '创建空白原型。中文：标题必填；默认桌面画布 1440×900。英文：Create a blank prototype document.',
      parameters: {
        title: { type: 'string' as const, required: true, description: '文档标题。' },
        width: { type: 'number' as const, description: '画布宽度，默认 1440。' },
        height: { type: 'number' as const, description: '画布高度，默认 900。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const width = numOf(args.width)
        const height = numOf(args.height)
        return jsonValue(await service.create({
          title: textOf(args.title),
          ...(width !== undefined ? { width } : {}),
          ...(height !== undefined ? { height } : {}),
        }))
      },
    }),
    defineTool({
      name: 'daily_prototype_import',
      description: '导入 HTML 文件包（.zip：index.html + prototype.json + assets/）。中文：传 path 或 base64；导入后得到新的文档 id。英文：Import an HTML package (.zip) by path or base64 as a new document.',
      parameters: {
        path: { type: 'string' as const, description: '本机 .zip 路径。' },
        base64: { type: 'string' as const, description: '文件字节的 base64；与 path 二选一。' },
        title: { type: 'string' as const, description: '可选标题，默认沿用包内文档标题。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const path = textOf(args.path)
        let bytes: Uint8Array
        if (path) bytes = new Uint8Array(await readFile(path))
        else if (textOf(args.base64)) bytes = new Uint8Array(Buffer.from(textOf(args.base64), 'base64'))
        else throw new Error('导入需要 path 或 base64')
        const doc = await service.importPackage(bytes, {
          ...(textOf(args.title) ? { title: textOf(args.title) } : {}),
        })
        return jsonValue({
          id: doc.id,
          title: doc.title,
          revision: doc.revision,
          counts: doc.importReport?.counts ?? null,
          pages: doc.pages.length,
        })
      },
    }),
    defineTool({
      name: 'daily_prototype_design',
      description: '用 AI 设计原型。中文：给一句需求（可选 pageId 与选中元素），模型会直接在文档里增改元素与交互，并返回一句说明；操作带 revision 保护。英文：Design a prototype from a prompt; the model applies node and interaction edits directly and returns a short reply.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '文档 id。' },
        prompt: { type: 'string' as const, required: true, description: '设计需求，例如「加一个登录表单，含标题、两个输入框和提交按钮」。' },
        pageId: { type: 'string' as const, description: '目标页面 id，默认第一页。' },
        selectedNodeId: { type: 'string' as const, description: '可选：当前选中的元素 id，作为上下文。' },
        expectedRevision: { type: 'number' as const, description: '读取时拿到的 revision。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const result = await prototypeDesigner.turn(await service.get(textOf(args.id)), {
          prompt: textOf(args.prompt),
          ...(textOf(args.pageId) ? { pageId: textOf(args.pageId) } : {}),
          ...(textOf(args.selectedNodeId) ? { selectedNodeId: textOf(args.selectedNodeId) } : {}),
        })
        if (result.ops.length) {
          await service.apply(textOf(args.id), result.ops, numOf(args.expectedRevision))
        }
        return jsonValue({ reply: result.reply, ops: result.ops.length })
      },
    }),
    defineTool({
      name: 'daily_prototype_update',
      description: '修改原型标题。中文：写入带 expectedRevision；冲突时先重新读取。英文：Update a prototype title with revision protection.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '文档 id。' },
        title: { type: 'string' as const, description: '新标题。' },
        expectedRevision: { type: 'number' as const, description: '读取时拿到的 revision。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const expectedRevision = numOf(args.expectedRevision)
        return jsonValue(await service.update(textOf(args.id), {
          ...(textOf(args.title) ? { title: textOf(args.title) } : {}),
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        }))
      },
    }),
    defineTool({
      name: 'daily_prototype_apply',
      description: '对原型做增量结构/样式/位置修改。中文：一次最多 200 个操作；删除有子内容的节点必须显式 recursive。英文：Apply incremental node/structure operations.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '文档 id。' },
        ops: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, required: true, description: '操作数组：addPage/renamePage/removePage/addNode/updateNode/moveNode/removeNode/setPanelState/setVariable；按顺序执行，失败整批回滚。' },
        expectedRevision: { type: 'number' as const, description: '读取时拿到的 revision。' },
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
      name: 'daily_prototype_text_patch',
      description: '只修改指定节点的文字或备注，不动几何。中文：先用 get(format:"text") 读文字稿；一次最多 50 条。英文：Patch node text and notes by id.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '文档 id。' },
        changes: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true }, required: true, description: '[{nodeId, text?, note?}]。' },
        expectedRevision: { type: 'number' as const, description: '读取时拿到的 revision。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.textPatch(
        textOf(args.id),
        changesOf(args.changes),
        numOf(args.expectedRevision),
      )),
    }),
    defineTool({
      name: 'daily_prototype_export',
      description: '导出原型为 Markdown/HTML/ZIP/PNG/JPG/PDF/SVG/JSON/文字稿。中文：产物写入 exports 目录，只返回本地路径与文件元数据，不返回 base64。英文：Export a prototype and return its local path and file metadata.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '文档 id。' },
        format: { type: 'string' as const, required: true, enum: ['md', 'text', 'html', 'zip', 'svg', 'png', 'jpg', 'pdf', 'json'], description: '导出格式。' },
        page: { type: 'string' as const, description: '可选页面 id；图片/PDF 默认第一页，PDF 不传则全部页面。' },
        scale: { type: 'number' as const, description: '位图倍率 1-4，默认 2。' },
        background: { type: 'string' as const, enum: ['white', 'theme'], description: '位图背景。' },
        pageSize: { type: 'string' as const, enum: ['auto', 'a4', 'a3'], description: 'PDF 纸张。' },
        orientation: { type: 'string' as const, enum: ['auto', 'portrait', 'landscape'], description: 'PDF 方向。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = textOf(args.id)
        const format = textOf(args.format) as PrototypeFormat
        const scale = numOf(args.scale)
        const options: PrototypeExportOptions = {
          ...(textOf(args.page) ? { pageId: textOf(args.page) } : {}),
          ...(scale !== undefined ? { scale } : {}),
          ...(args.background === 'white' || args.background === 'theme' ? { background: args.background } : {}),
          ...(args.pageSize === 'auto' || args.pageSize === 'a4' || args.pageSize === 'a3' ? { pageSize: args.pageSize } : {}),
          ...(args.orientation === 'auto' || args.orientation === 'portrait' || args.orientation === 'landscape' ? { orientation: args.orientation } : {}),
        }
        const exported = await service.export(id, format, options)
        const path = await service.saveExport(id, exported.filename, exported.body)
        const bytes = typeof exported.body === 'string' ? Buffer.byteLength(exported.body) : exported.body.byteLength
        return jsonValue({ filename: exported.filename, mime: exported.type, bytes, path })
      },
    }),
  ]
}
