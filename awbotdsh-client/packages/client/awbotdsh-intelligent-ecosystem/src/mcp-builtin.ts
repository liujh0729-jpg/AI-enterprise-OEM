/**
 * 内置 MCP 服务：把智慧生态的知识检索、文档纲要与表格视图注册进已有的 mcpManager，
 * 供任意 MCP 客户端经 stdio 调用。
 *
 * 不新建插件：本文件只在生态插件的 apply 里注册一个 mcpManager 条目；
 * 工具实现复用知识库服务与本地多维表格，不复制第二套逻辑。
 */
import type { Context } from '@deepseek-ai/cordis'
import { fileURLToPath } from 'node:url'
import type { KnowledgeService } from './knowledge/service.js'
import { outlineOf, parseMarkdownBlocks, sectionOf } from './knowledge/doc-markdown.js'
import { summarizeMarkdownBlocks } from './shared/markdown-blocks.ts'
import { runView, type AggregateOp, type ViewFilter, type ViewSort } from './daily/data-view.js'
import type { LocalTableStore } from './daily/local-tables.js'
import type { PresentationService } from './daily/presentation/service.js'
import { SearchService } from './knowledge/search-service.js'
import type { Entry } from './knowledge/types.js'
import { record, records, strOf } from './shared/narrow.js'
import { OFFICE_MCP_TOOLS, callOfficeMcpBridge } from './office-mcp-tools.js'
import type { PdfService } from './daily/pdf/service.js'
import { pdfOutline, pdfPageNumbers, pdfSectionText } from './daily/pdf/outline.js'
import { mermaidBlocks, mermaidKind, mermaidToFlow, mermaidToOutline } from './daily/mermaid.js'
import { FlowchartService } from './daily/flowchart/service.js'

/** 本内置服务的 MCP server 名称：工具以 mcp__awbotdsh-ecosystem__* 出现。 */
export const BUILTIN_MCP_SERVER = 'awbotdsh-ecosystem'

/** 子进程入口文件名：构建后与 index.js 同目录。 */
const WORKER_FILE = 'mcp-builtin-worker.js'

/** 注册内置 MCP 依赖的实现句柄；由 apply 传入，worker 进程侧另建一份。 */
export interface BuiltinMcpDeps {
  knowledge: KnowledgeService
  tables: LocalTableStore
  presentation: PresentationService
  pdf: PdfService
  flowchart: FlowchartService
}

interface ToolSpec {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

/** 会议工具的动作：主持人动作 + 受会话令牌约束的成员动作。 */
const MEETING_ACTIONS = ['state', 'identity', 'create', 'invite', 'revoke', 'join-self', 'kick', 'end', 'resolve', 'poll', 'signal', 'share', 'leave'] as const

/** 会议工具：主持人动作经路由分发；poll/signal/share/leave 需带入会得到的 token。 */
export const MEETING_MCP_TOOL: ToolSpec = {
  name: 'meeting_admin',
  description: 'Inspect or run this machine\'s invited-only meeting room (video / screen / voice). Host actions: state, identity, create (type, optional title / ttlSec / iceServers), invite, revoke (inviteId), join-self (name), kick (peerId), end. Guest actions: resolve (meetingId + code) finds the host address on the P2P network, then join happens over HTTP with a signed join message; poll (token, after) fetches new signals and the member list; signal (token, toPeerId, kind, payload) forwards offer/answer/ice/leave; share (token, on) claims screen sharing; leave (token) exits. 中文：查看或操作本机邀请制会议室（视频/投屏/语音）。主持人动作：state、identity、create（type，可选 title / ttlSec / iceServers）、invite、revoke（inviteId）、join-self（name）、kick（peerId）、end。受邀者动作：resolve（meetingId + code）在 P2P 网络查找主持人地址，再用签名加入消息经 HTTP 入会；poll（token、after）取新信令与成员列表；signal（token、toPeerId、kind、payload）转发 offer/answer/ice/leave；share（token、on）占投屏位；leave（token）离开。',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...MEETING_ACTIONS], description: '要执行的动作。' },
      type: { type: 'string', enum: ['video', 'screen', 'voice'], description: 'create：会议类型。' },
      title: { type: 'string', description: 'create：会议标题。' },
      ttlSec: { type: 'number', description: 'create：会议有效期秒数（600 .. 86400）。' },
      iceServers: { type: 'array', items: { type: 'object' }, description: 'create：STUN/TURN 配置。' },
      inviteId: { type: 'string', description: 'revoke：邀请 id。' },
      name: { type: 'string', description: 'join-self：显示名。' },
      peerId: { type: 'string', description: 'kick：成员 peer id。' },
      meetingId: { type: 'string', description: 'resolve：会议号。' },
      code: { type: 'string', description: 'resolve：邀请码。' },
      token: { type: 'string', description: 'poll / signal / share / leave：入会令牌。' },
      after: { type: 'number', description: 'poll：上次返回的游标。' },
      toPeerId: { type: 'string', description: 'signal：目标成员。' },
      kind: { type: 'string', enum: ['offer', 'answer', 'ice', 'leave'], description: 'signal：信令类型。' },
      payload: { type: 'object', description: 'signal：信令内容（SDP / candidate）。' },
      on: { type: 'boolean', description: 'share：true 占位，false 释放。' },
    },
    required: ['action'],
    additionalProperties: false,
  },
}

/** AI 会议助手：把会议转写整理成纪要，并可导出 Word。 */
export const MEETING_MINUTES_MCP_TOOL: ToolSpec = {
  name: 'meeting_minutes',
  description: 'AI meeting assistant: turn a meeting transcript into structured minutes (summary, key discussion, decisions, action items, risks) and export them as a Word document. Actions: generate (transcript required; optional title / meetingId / type), list, get (id), remove (id), export-word (id; returns the DOCX as base64). The transcript usually comes from recording the meeting and running speech-to-text first. Model use goes through the host gateway; the Word file is built by the plugin\'s own DOCX generator. 中文：AI 会议助手，把会议转写整理成结构化纪要（概要、关键讨论、决议、待办、风险）并可导出 Word。动作：generate（必填 transcript，可带 title / meetingId / type）、list、get（id）、remove（id）、export-word（id，返回 base64 的 DOCX）。转写一般来自会议录音再做语音识别。',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['generate', 'list', 'get', 'remove', 'export-word'], description: '要执行的动作。' },
      transcript: { type: 'string', description: 'generate：会议转写文本。' },
      title: { type: 'string', description: 'generate：会议标题。' },
      meetingId: { type: 'string', description: 'generate：关联的会议号。' },
      type: { type: 'string', description: 'generate：会议类型（video/screen/voice）。' },
      id: { type: 'string', description: 'get / remove / export-word：纪要 id。' },
    },
    required: ['action'],
    additionalProperties: false,
  },
}

/** 服务声明的工具目录：与 worker 的分发一一对应。 */
export const BUILTIN_MCP_TOOLS: ToolSpec[] = [
  {
    name: 'knowledge_search',
    description: '搜索本地知识库，返回条目 id、标题、摘要与有效状态。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词。' },
        mode: { type: 'string', enum: ['exact', 'hybrid', 'deep'], description: '检索模式，默认 hybrid。' },
        limit: { type: 'number', minimum: 1, maximum: 50, description: '返回条数，默认 8。' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'knowledge_outline',
    description: '按 id 生成知识正文纲要（标题层级与每节字数），可传 section 只取一节。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '知识 id。' },
        section: { type: 'string', description: '纲要标题；传入时返回该节 Markdown。' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'knowledge_summary',
    description: '按 id 生成知识正文的抽取式摘要：按标题分节，给出每节字数与首句（不调用模型）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '知识 id。' },
        maxSections: { type: 'number', minimum: 0, maximum: 50, description: '最多节数，0 表示全部。' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'table_view',
    description: '对本地多维表格执行筛选、排序、分组与聚合，返回分页行与分组统计。',
    inputSchema: {
      type: 'object',
      properties: {
        tableId: { type: 'number', description: '表 id。' },
        view: { type: 'object', description: '{ filters, sorts, groupBy, aggregates }。' },
        limit: { type: 'number', minimum: 1, maximum: 500 },
        page: { type: 'number', minimum: 1 },
      },
      required: ['tableId'],
      additionalProperties: false,
    },
  },
  {
    name: 'presentation_outline',
    description: '列出演示画布的全部帧（放映顺序、标题、来源），并核对每帧的源是否可解析。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: '演示画布 id。' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'presentation_from_outline',
    description: '从 Markdown 大纲一键成帧：每个一级/二级标题一帧。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: '演示画布 id。' },
        outline: { type: 'string', description: 'Markdown 大纲。' },
        replace: { type: 'boolean', description: 'true 时先清空现有帧。' },
      },
      required: ['id', 'outline'],
      additionalProperties: false,
    },
  },
  {
    name: 'pdf_outline',
    description: '按章节纲要读取 AI PDF：传 page 返回该节全文，省略只返回纲要。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: 'PDF 文档 id。' },
        page: { type: 'number', description: '节的起始页（1 起）。' },
        maxSections: { type: 'number', description: '纲要最多节数，0 表示全部。' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'mermaid_diagrams',
    description: '扫描 Markdown 里的 Mermaid 代码块并转换：流程图转节点/连线，思维导图转大纲。',
    inputSchema: {
      type: 'object',
      properties: {
        markdown: { type: 'string', description: '含 mermaid 围栏的 Markdown 文本。' },
      },
      required: ['markdown'],
      additionalProperties: false,
    },
  },
  {
    name: 'prototype_design_reference',
    description: '读取原型设计库：设计系统（DESIGN.md 与 tokens.css）、页面模板（SKILL.md 与 example.html）、craft 设计规则、功能技能或图片/视频提示词模板；kind=list 时列出全部条目。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['list', 'system', 'template', 'craft', 'skill', 'prompt'], description: '默认 list。' },
        id: { type: 'string', description: 'system/template/craft/skill/prompt 的 id。' },
        mode: { type: 'string', description: 'list 时按模板模式过滤，如 prototype、deck。' },
        surface: { type: 'string', enum: ['image', 'video'], description: 'list 时只列该提示词类别。' },
        limit: { type: 'number', minimum: 500, maximum: 60000, description: '正文最多返回的字符数，默认 8000。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'prototype_design_list',
    description: '列出本机原型设计文档（id、标题、页面数、元素数、更新时间、来源）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'prototype_design_summary',
    description: '读取一份原型设计的摘要：画布尺寸、页面清单、设计系统/模板绑定与元素总数。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '文档 id，来自 prototype_design_list。' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'flowchart_list',
    description: '列出本机流程图（id、标题、节点/连线数、更新时间）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'flowchart_get',
    description: '按 id 读取流程图 JSON 文档（节点、连线、画布与语义字段）。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '流程图 id。' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'flowchart_apply',
    description: '增量修改流程图：ops 支持 addNode/updateNode/moveNode/removeNode/addEdge/updateEdge/removeEdge/setCanvas/autoLayout/setPhases/setGroups/setMainPath；失败整批回滚。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '流程图 id。' },
        ops: { type: 'array', items: { type: 'object' }, description: '操作数组。' },
        expectedRevision: { type: 'number', description: '从 get 得到的 revision，用于乐观锁。' },
      },
      required: ['id', 'ops'],
      additionalProperties: false,
    },
  },
  {
    name: 'flowchart_replace',
    description: '用完整文档整体替换流程图（保留 id 与创建时间）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '流程图 id。' },
        doc: { type: 'object', description: '完整 FlowDoc JSON。' },
        expectedRevision: { type: 'number', description: '从 get 得到的 revision，用于乐观锁。' },
      },
      required: ['id', 'doc'],
      additionalProperties: false,
    },
  },
  {
    name: 'flowchart_remove',
    description: '删除流程图（含缩略图与资源目录）。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '流程图 id。' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'flowchart_export',
    description: '导出流程图：json/svg/png/jpg/pdf/html（html 为可交互查看器）；二进制格式以 base64 返回。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '流程图 id。' },
        format: { type: 'string', enum: ['json', 'svg', 'png', 'jpg', 'pdf', 'html'], description: '导出格式。' },
        background: { type: 'string', enum: ['white', 'transparent'], description: '背景，默认 white。' },
      },
      required: ['id', 'format'],
      additionalProperties: false,
    },
  },
  {
    name: 'diagram_render',
    description: '把 Archify 原生图类型文档渲染成可交互查看器 HTML：type 支持 architecture/workflow/sequence/dataflow/lifecycle/erd/class/tree/timeline/waterfall，document 为该类型的 JSON-IR（含 meta.title 与 meta.output）。',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: '图类型。' },
        document: { type: 'object', description: 'Archify JSON-IR 文档。' },
      },
      required: ['type', 'document'],
      additionalProperties: false,
    },
  },
  ...OFFICE_MCP_TOOLS,
  MEETING_MCP_TOOL,
  MEETING_MINUTES_MCP_TOOL,
]

/**
 * 执行一个内置 MCP 工具。
 * @param deps - 知识库与本地表格句柄。
 * @param name - 工具名，必须是 {@link BUILTIN_MCP_TOOLS} 中的一项。
 * @param args - MCP 客户端传入的 JSON 参数。
 * @returns 可 JSON 化的结果对象。
 */
export async function callBuiltinMcpTool(deps: BuiltinMcpDeps, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name.startsWith('office_')) return await callOfficeMcpBridge(name, args)
  if (name === 'meeting_admin' || name === 'meeting_minutes') return await callMeetingTool(args)
  switch (name) {
    case 'knowledge_search': {
      const query = strOf(args.query).slice(0, 4000)
      if (!query.trim()) throw new Error('query 不能为空')
      const limit = Math.max(1, Math.min(50, Math.floor(Number(args.limit) || 8)))
      const mode = ['exact', 'hybrid', 'deep'].includes(strOf(args.mode)) ? strOf(args.mode) : 'hybrid'
      const page = await new SearchService(deps.knowledge.store).search(query, { mode, limit }) as { items: Entry[]; total?: number }
      return {
        total: page.total ?? page.items.length,
        items: page.items.map(entry => ({
          id: entry.id, title: entry.title, type: entry.type, project: entry.project,
          summary: entry.l0 ?? '', valid: !entry.invalidAt && !entry.archived, updatedAt: entry.updatedAt,
        })),
      }
    }
    case 'knowledge_outline': {
      const entry = deps.knowledge.store.read(strOf(args.id))
      const blocks = parseMarkdownBlocks(entry.body)
      const section = strOf(args.section)
      if (section) {
        const found = sectionOf(blocks, section)
        if (!found) throw new Error(`纲要中没有标题「${section}」`)
        return { id: entry.id, title: entry.title, section: found.title, level: found.level, markdown: found.markdown }
      }
      return { id: entry.id, title: entry.title, totalBlocks: blocks.length, outline: outlineOf(blocks) }
    }
    case 'knowledge_summary': {
      const entry = deps.knowledge.store.read(strOf(args.id))
      const blocks = parseMarkdownBlocks(entry.body)
      const limit = Math.max(0, Math.min(50, Math.floor(Number(args.maxSections) || 0)))
      return { id: entry.id, title: entry.title, totalBlocks: blocks.length, sections: summarizeMarkdownBlocks(blocks, limit) }
    }
    case 'table_view': {
      const table = deps.tables.get(Math.floor(Number(args.tableId) || 0))
      const all = deps.tables.rows(table.id, { page: 1, pageSize: 200 }).list
      const keys = new Set(table.fields.map(field => field.fieldKey))
      const input = record(args.view)
      const filters = records(input.filters).map(item => {
        const key = strOf(item.key)
        if (!keys.has(key)) throw new Error(`筛选列「${key}」不存在`)
        return { key, op: strOf(item.op) || 'is', ...(item.value !== undefined ? { value: item.value } : {}) } as ViewFilter
      })
      const sorts = records(input.sorts).map(item => {
        const key = strOf(item.key)
        if (!keys.has(key)) throw new Error(`排序列「${key}」不存在`)
        return { key, direction: item.direction === 'desc' ? 'desc' : 'asc' } as ViewSort
      })
      const groupBy = strOf(input.groupBy)
      if (groupBy && !keys.has(groupBy)) throw new Error(`分组列「${groupBy}」不存在`)
      const aggregates: Record<string, AggregateOp> = {}
      for (const [key, op] of Object.entries(record(input.aggregates))) {
        if (!keys.has(key)) throw new Error(`聚合列「${key}」不存在`)
        aggregates[key] = op as AggregateOp
      }
      const result = runView(table.fields, all, { filters, sorts, ...(groupBy ? { groupBy } : {}), aggregates })
      const limit = Math.max(1, Math.min(500, Math.floor(Number(args.limit) || 100)))
      const page = Math.max(1, Math.floor(Number(args.page) || 1))
      return {
        tableId: table.id, tableName: table.name, total: result.total, matched: result.matched,
        page, limit, rows: result.rows.slice((page - 1) * limit, page * limit), groups: result.groups,
      }
    }
    case 'flowchart_list':
      return deps.flowchart.list()
    case 'flowchart_get':
      return await deps.flowchart.get(strOf(args.id))
    case 'flowchart_apply': {
      const id = strOf(args.id)
      if (!id) throw new Error('id 不能为空')
      if (!Array.isArray(args.ops)) throw new Error('ops 必须是数组')
      const revision = Number.isFinite(Number(args.expectedRevision)) ? Number(args.expectedRevision) : undefined
      return await deps.flowchart.apply(id, args.ops as never, revision)
    }
    case 'flowchart_replace': {
      const revision = Number.isFinite(Number(args.expectedRevision)) ? Number(args.expectedRevision) : undefined
      return await deps.flowchart.replace(strOf(args.id), args.doc, revision)
    }
    case 'flowchart_remove': {
      const id = strOf(args.id)
      await deps.flowchart.remove(id)
      return { ok: true, id }
    }
    case 'flowchart_export': {
      const background = args.background === 'transparent' ? 'transparent' : 'white'
      const exported = await deps.flowchart.export(strOf(args.id), strOf(args.format) as never, { background })
      const text = typeof exported.body === 'string'
      return {
        filename: exported.filename,
        type: exported.type,
        encoding: text ? 'utf8' : 'base64',
        body: text ? exported.body : Buffer.from(exported.body).toString('base64'),
      }
    }
    case 'diagram_render':
      return await deps.flowchart.renderNative(strOf(args.type), args.document)
    case 'presentation_outline': {
      const deck = deps.presentation.get(Math.floor(Number(args.id) || 0))
      const checked = new Map((await deps.presentation.check(deck.id)).map(item => [item.frameId, item.ok]))
      const frames = [...deck.frames]
        .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
        .map(frame => ({
          id: frame.id, order: frame.order, title: frame.title, kind: frame.source.kind,
          hidden: frame.hidden === true, ok: checked.get(frame.id) === true,
        }))
      return { id: deck.id, title: deck.title, width: deck.width, height: deck.height, frames }
    }
    case 'presentation_from_outline':
      return await deps.presentation.fromOutline(Math.floor(Number(args.id) || 0), { outline: args.outline, replace: args.replace })
    case 'pdf_outline': {
      const { pages } = await deps.pdf.text(Math.floor(Number(args.id) || 0))
      const page = Number(args.page)
      if (Number.isFinite(page) && page > 0) return { page, text: pdfSectionText(pages, Math.floor(page)) }
      return { pages: pdfPageNumbers(pages), sections: pdfOutline(pages, Math.floor(Number(args.maxSections) || 0)) }
    }
    case 'mermaid_diagrams': {
      const diagrams = mermaidBlocks(strOf(args.markdown)).map(block => {
        const kind = mermaidKind(block.source)
        if (kind === 'flowchart') {
          try { return { ...block, kind, ...mermaidToFlow(block.source) } } catch (error) { return { ...block, kind, error: error instanceof Error ? error.message : String(error) } }
        }
        if (kind === 'mindmap') {
          try { return { ...block, kind, outline: mermaidToOutline(block.source) } } catch (error) { return { ...block, kind, error: error instanceof Error ? error.message : String(error) } }
        }
        return { ...block, kind }
      })
      return { count: diagrams.length, diagrams }
    }
    default:
      throw new Error(`未知工具：${name}`)
  }
}

/** 会议工具分发：经桥接回调主进程的 MeetingService，worker 不另建会议状态。 */
async function callMeetingTool(args: Record<string, unknown>): Promise<unknown> {
  const url = process.env.AWBOT_MEETING_BRIDGE_URL || ''
  const token = process.env.AWBOT_MEETING_BRIDGE_TOKEN || ''
  if (!url || !token) throw new Error('会议 MCP 桥接未配置：请从智慧生态宿主进程启动该 MCP server')
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-awbotdsh-mcp-token': token },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(60_000),
  })
  const data = await response.json().catch(() => null) as { ok?: boolean; result?: unknown; error?: string; code?: string } | null
  if (!data) throw new Error(`会议桥接响应无效（HTTP ${response.status}）`)
  if (data.ok !== true) throw new Error(`${data.code ?? 'meeting.failed'}：${data.error ?? '会议操作失败'}`)
  return data.result
}

/**
 * 把内置 MCP 服务注册进已有 mcpManager。
 *
 * 服务以 stdio 子进程运行：子进程入口是本包构建产物里的 {@link WORKER_FILE}，
 * 由同一 Node 可执行文件启动，读取同一 DSH_HOME 下的知识库与表格数据。
 * 注册随 mcpManager 作用域回收，不新增插件条目。
 * @param ctx - 插件 context，只在调用时读取 mcpManager。
 */
export function registerBuiltinMcp(ctx: Context, extraEnv: Record<string, string> = {}): void {
  ctx.inject(['mcpManager'], child => {
    child.effect(() => {
      const manager = child.get('mcpManager') as {
        register(name: string, entry: Record<string, unknown>): () => void
      }
      const worker = fileURLToPath(new URL(`./${WORKER_FILE}`, import.meta.url))
      return manager.register(BUILTIN_MCP_SERVER, {
        transport: 'stdio',
        command: process.execPath,
        args: [worker],
        env: extraEnv,
        cwd: '',
        headers: {},
        startupTimeoutMs: 30_000,
        toolLoading: 'on-demand',
      })
    }, 'awbotdsh-intelligent-ecosystem: 内置 MCP')
  })
}
