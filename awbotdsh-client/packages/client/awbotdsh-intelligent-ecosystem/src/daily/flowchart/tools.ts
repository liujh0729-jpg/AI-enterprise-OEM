/**
 * 流程图 Agent 工具：与思维导图工具分开注册。
 */
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { FlowExportFormat, FlowOp } from './types.ts'
import type { FlowchartService } from './service.ts'
import { mermaidToFlow } from '../mermaid.ts'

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

function opsOf(value: unknown): FlowOp[] {
  return Array.isArray(value) ? value as FlowOp[] : []
}

export function flowchartTools(service: FlowchartService): ToolDefinition[] {
  return [
    defineTool({
      name: 'daily_flowchart_from_mermaid',
      description: '把 Mermaid 流程图文本转成本机流程图：解析节点与连线，新建文档后用 autoLayout 排版。中文：支持 A[标签] -->|文字| B 等写法；非流程图文本给出可行动错误。英文: Convert Mermaid flowchart text into a new laid-out flowchart document.',
      parameters: {
        source: { type: 'string' as const, required: true, description: 'Mermaid 文本（首行 flowchart 或 graph）。' },
        title: { type: 'string' as const, description: '文档标题。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const flow = mermaidToFlow(textOf(args.source))
        const doc = await service.create(textOf(args.title) || 'Mermaid 流程图')
        const ops: FlowOp[] = [
          ...flow.nodes.map((node, index) => ({
            op: 'addNode' as const,
            node: {
              id: node.id,
              shape: 'process' as const,
              x: 80 + (index % 4) * 220,
              y: 80 + Math.floor(index / 4) * 140,
              w: 180,
              h: 70,
              text: node.label,
            },
          })),
          ...flow.edges.map(edge => ({
            op: 'addEdge' as const,
            edge: { from: edge.from, to: edge.to, router: 'orthogonal' as const, ...(edge.label ? { label: edge.label } : {}) },
          })),
          { op: 'autoLayout' as const },
        ]
        return jsonValue(await service.apply(doc.id, ops))
      },
    }),
    defineTool({
      name: 'daily_flowchart_list',
      description: '列出本机流程图。英文：List local flowcharts.',
      parameters: {},
      output,
      deferLoading: true,
      // oxlint-disable-next-line typescript/require-await -- tool execute 契约返回 Promise，同步实现由 async 包装
      execute: async () => jsonValue(service.list()),
    }),
    defineTool({
      name: 'daily_flowchart_get',
      description: '读取流程图 JSON。英文：Read a flowchart document as JSON.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '流程图 id。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.get(textOf(args.id))),
    }),
    defineTool({
      name: 'daily_flowchart_create',
      description: '新建流程图（默认开始/处理/结束三步模板）。英文：Create a flowchart with a starter template.',
      parameters: {
        title: { type: 'string' as const, required: true, description: '标题。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.create(textOf(args.title))),
    }),
    defineTool({
      name: 'daily_flowchart_update',
      description: '修改流程图标题。英文：Rename a flowchart.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '流程图 id。' },
        title: { type: 'string' as const, required: true, description: '新标题。' },
        expectedRevision: { type: 'number' as const, description: '从 get 得到的 revision。' },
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
      name: 'daily_flowchart_apply',
      description: '增量修改流程图。中文：ops 支持 addNode/updateNode/moveNode/removeNode/addEdge/updateEdge/removeEdge/setCanvas/autoLayout（自动排版并按拓扑重算连线）。英文：Apply incremental flowchart operations, including autoLayout.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '流程图 id。' },
        ops: { type: 'array' as const, items: { type: 'object' as const, additionalProperties: true } as const, required: true, description: '操作数组，失败整批回滚。' },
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
      name: 'daily_diagram_render',
      description: '把 Archify 原生图类型文档渲染成可交互查看器 HTML。中文：type 支持 architecture/workflow/sequence/dataflow/lifecycle/erd/class/tree/timeline/waterfall，document 为该类型的 JSON-IR（含 meta.title 与 meta.output）。英文：Render a native Archify diagram document to interactive viewer HTML.',
      parameters: {
        type: { type: 'string' as const, required: true, description: '图类型。' },
        document: { type: 'object' as const, additionalProperties: true, required: true, description: 'Archify JSON-IR 文档。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => jsonValue(await service.renderNative(textOf(args.type), args.document)),
    }),
    defineTool({
      name: 'daily_flowchart_export',
      description: '导出流程图。中文：支持 json/svg/png/jpg/pdf/html（html 为可交互查看器），返回本机路径与下载地址。英文：Export a flowchart and return a local path plus download URL.',
      parameters: {
        id: { type: 'string' as const, required: true, description: '流程图 id。' },
        format: { type: 'string' as const, enum: ['json', 'svg', 'png', 'jpg', 'pdf', 'html'], required: true, description: '导出格式。' },
        scale: { type: 'number' as const, description: '图片/PDF 倍率 1-4。' },
        background: { type: 'string' as const, enum: ['white', 'transparent'], description: '背景，默认 white。' },
      },
      output,
      deferLoading: true,
      execute: async (args: Record<string, unknown>) => {
        const id = textOf(args.id)
        const format = textOf(args.format) as FlowExportFormat
        const scale = numOf(args.scale)
        const written = await service.writeExport(id, format, {
          ...(scale === undefined ? {} : { scale }),
          ...(textOf(args.background) ? { background: textOf(args.background) as never } : {}),
        })
        return jsonValue({
          ...written,
          downloadUrl: `/api/intelligent-work/daily/download?what=flowchart&id=${encodeURIComponent(id)}&format=${encodeURIComponent(format)}`,
          hint: '把 path 或 downloadUrl 交给用户；PNG/JPG/PDF 需要桌面端的 sharp。',
        })
      },
    }),
  ]
}
