/**
 * MCP Hub：在「技能-MCP」页管理 MCP 服务器。
 *
 * 数据面全部来自宿主既有服务，不新增接口：
 * - 配置（增删改、启停）走 settings Remote 的 MCP 配置命名空间（`mcp` 或 `mcp-manager` 等，含 mcp-manager 的 config.servers）；
 * - 运行状态、测试、重启走 mcpManager Remote。
 *
 * 组件不接触 ctx：apply 构造 {@link McpHubFace}（普通数据与回调），经槽位 inject 传入。
 */
import { createElement as h, useEffect, useState, type ReactNode } from 'react'

/** 一条已配置的 MCP 服务器（列表展示用）。 */
export interface McpServerRow {
  readonly name: string
  readonly transport: string
  /** stdio 原始启动命令；http 为空串。 */
  readonly command: string
  /** stdio 原始参数数组；http 为空数组。 */
  readonly args: readonly string[]
  /** stdio 显示命令，http 显示 URL。 */
  readonly target: string
  readonly enabled: boolean
  /** 运行状态摘要；未连接时为 null。 */
  readonly status: string | null
  /** 由插件注册（内置）的行：不能在 Hub 里停用或删除，只随插件生命周期存在。 */
  readonly managed?: boolean
  /** 配置了 OAuth：只有这些服务器才显示授权/退出授权。 */
  readonly hasOAuth?: boolean
  /** 最近一次 OAuth 授权进度的可读摘要（有授权尝试时）。 */
  readonly authorization?: string
}

/** 一个由 MCP 服务器注册到宿主的工具（详情展示用）。 */
export interface McpToolRow {
  /** 宿主注册的公开名，形如 `mcp__<server>__<tool>`。 */
  readonly name: string
  /** 模型可见的描述。 */
  readonly description: string
  /** 参数的 JSON Schema（对象）。 */
  readonly parameters: Readonly<Record<string, unknown>>
}

/** 新增/编辑表单的输入。 */
export interface McpServerInput {
  readonly name: string
  readonly transport: 'stdio' | 'streamable-http'
  readonly command: string
  readonly args: readonly string[]
  readonly url: string
  readonly enabled: boolean
}

/** MCP Hub 需要的全部能力。 */
export interface McpHubFace {
  /** 读配置列表与运行状态。 */
  readonly load: () => Promise<{ servers: readonly McpServerRow[]; note: string }>
  /** 读某个服务器已注册到宿主的工具；未连接时为空数组。 */
  readonly tools: (server: string) => Promise<readonly McpToolRow[]>
  /** 新增或覆盖一条服务器；返回提示语。 */
  readonly save: (input: McpServerInput) => Promise<string>
  /** 删除一条服务器。 */
  readonly remove: (name: string) => Promise<string>
  /** 启用/停用。 */
  readonly setEnabled: (name: string, enabled: boolean) => Promise<string>
  /** 连接测试。 */
  readonly probe: (name: string) => Promise<string>
  /** 重启。 */
  readonly restart: (name: string) => Promise<string>
  /** 从粘贴的配置文本批量导入；返回逐条结果。 */
  readonly importText: (text: string, options: { readonly fallbackName: string; readonly overwrite: boolean }) => Promise<string>
  /** 开始 OAuth 授权；返回进度与授权页 URL。 */
  readonly authorize: (name: string) => Promise<string>
  /** 退出授权并删除本地凭据。 */
  readonly signOut: (name: string) => Promise<string>
}

/** Hub 组件属性。 */
export interface McpHubProps {
  readonly face: McpHubFace
}

type Draft = McpServerInput & { readonly editing: boolean }

const EMPTY_DRAFT: Draft = { name: '', transport: 'stdio', command: '', args: [], url: '', enabled: true, editing: false }

const fieldStyle = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 } as const
const labelStyle = { color: 'var(--dsw-alias-label-secondary,#6b7280)' } as const
const codeStyle = {
  margin: 0,
  padding: '8px 10px',
  borderRadius: 8,
  fontSize: 12,
  lineHeight: '18px',
  overflow: 'auto',
  whiteSpace: 'pre',
  background: 'var(--dsw-alias-bg-module-platform,#f3f4f6)',
  color: 'var(--dsw-alias-label-primary,inherit)',
} as const
const toolNameStyle = { fontFamily: 'ui-monospace,SFMono-Regular,Menlo,monospace', fontSize: 12, flex: 'none' } as const

/** Agent 可直接调用的 MCP 管理工具：与 Host 半 src/mcp-tools.ts 一一对应。 */
const AGENT_TOOLS: ReadonlyArray<{ readonly name: string; readonly summary: string }> = [
  { name: 'mcp_server_list', summary: '列出已配置与运行中的服务器，含传输方式、目标、启用状态和运行状态。' },
  { name: 'mcp_server_get', summary: '按名称读取一个服务器的完整配置；env / headers 中的敏感值会被掩码。' },
  { name: 'mcp_server_save', summary: '新增或更新服务器，只写显式给出的字段，未给出的字段保持原值。' },
  { name: 'mcp_server_remove', summary: '删除服务器；必须显式传 confirmed=true。' },
  { name: 'mcp_server_enable', summary: '启用服务器（enabled=true），由 MCP 管理器立即挂载。' },
  { name: 'mcp_server_disable', summary: '停用服务器（enabled=false），保留配置但不再连接。' },
  { name: 'mcp_server_probe', summary: '连接测试：解析模板、连接、列出工具后关闭，不影响运行中的实例。' },
  { name: 'mcp_server_restart', summary: '重启服务器：销毁现有实例并按当前配置重新挂载，重置重连预算。' },
  { name: 'mcp_server_import', summary: '从粘贴的配置文本批量导入：mcpServers JSON、mcp add 命令、启动命令或 URL；同名默认跳过。' },
  { name: 'mcp_server_authorize', summary: '为已配置 OAuth 的服务器开始授权，返回进度与授权页 URL。' },
  { name: 'mcp_server_sign_out', summary: '退出 OAuth 授权并删除本地凭据；必须显式传 confirmed=true。' },
]

/** 两个有代表性的调用示例，与工具参数名一致。 */
const AGENT_TOOL_EXAMPLES: ReadonlyArray<{ readonly tool: string; readonly payload: string }> = [
  {
    tool: 'mcp_server_save',
    payload: JSON.stringify({
      name: 'github',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_TOKEN: '${credential:github}' },
    }, null, 2),
  },
  {
    tool: 'mcp_server_probe',
    payload: JSON.stringify({ name: 'github', timeoutMs: 15000 }, null, 2),
  },
]

/** 「Agent 工具」说明卡：工具清单 + 调用示例。 */
function AgentToolsCard(): ReactNode {
  return h('div', { className: 'adm-card' },
    h('div', { className: 'adm-row' },
      h('span', { className: 'adm-name' }, 'Agent 工具'),
      h('span', { className: 'adm-badge' }, '可直接调用'),
      h('span', { className: 'adm-note' }, '对话中说「帮我加一个 MCP 服务器」即可')),
    h('div', { className: 'adm-desc' }, `Agent 通过下面 ${AGENT_TOOLS.length} 个工具管理 MCP 服务器，与上面的按钮等价；配置读写走 settings 的 MCP 配置命名空间，运行状态、测试、重启与授权走 mcpManager。`),
    ...AGENT_TOOLS.map(tool => h('div', { key: tool.name, style: { display: 'flex', gap: 8, alignItems: 'baseline', minWidth: 0 } },
      h('code', { style: toolNameStyle }, tool.name),
      h('span', { className: 'adm-desc', title: tool.summary }, tool.summary))),
    ...AGENT_TOOL_EXAMPLES.map(example => h('div', { key: example.tool, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
      h('span', { className: 'adm-note', style: { whiteSpace: 'normal' } }, `示例：${example.tool} 的参数`),
      h('pre', { style: codeStyle }, example.payload))),
  )
}

/** 详情弹层属性。 */
interface McpServerDetailProps {
  readonly server: McpServerRow
  readonly tools: readonly McpToolRow[]
  readonly toolsBusy: boolean
  readonly toolsError: string
  readonly toolDetail: McpToolRow | null
  readonly onOpenTool: (tool: McpToolRow) => void
  readonly onCloseTool: () => void
  readonly busy: string
  readonly onProbe: () => void
  readonly onRestart: () => void
  readonly onToggle: () => void
  readonly onEdit: () => void
  readonly onAuthorize: () => void
  readonly onSignOut: () => void
  readonly onClose: () => void
}

/** 一个工具参数的摘要行。 */
interface SchemaField {
  readonly name: string
  readonly type: string
  readonly required: boolean
  readonly description: string
}

/** 参数 schema 的属性摘要：名、类型、必填、说明。 */
function schemaFields(parameters: Readonly<Record<string, unknown>>): SchemaField[] {
  const props = parameters.properties
  if (typeof props !== 'object' || props === null || Array.isArray(props)) return []
  const required = Array.isArray(parameters.required) ? parameters.required.map(String) : []
  return Object.entries(props as Record<string, unknown>).map(([name, raw]) => {
    const node = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
    const type = typeof node.type === 'string' ? node.type : Array.isArray(node.enum) ? 'enum' : 'any'
    return { name, type, required: required.includes(name), description: typeof node.description === 'string' ? node.description : '' }
  })
}

/** 生成一条可直接交给 Agent 的调用示例。 */
function callExample(server: McpServerRow, tool: McpToolRow): string {
  const fields = schemaFields(tool.parameters)
  const args = Object.fromEntries(fields.map(field => [field.name,
    field.type === 'number' || field.type === 'integer' ? 0
      : field.type === 'boolean' ? false
        : field.type === 'array' ? []
          : field.type === 'object' ? {}
            : `<${field.name}>`]))
  const line = `调用 ${tool.name}${fields.length ? `，参数：${JSON.stringify(args)}` : '（无参数）'}`
  return server.target ? `${line}\n服务器：${server.name}（${server.transport === 'stdio' ? 'stdio' : 'http'} · ${server.target}）` : line
}

/**
 * MCP 服务器详情弹层：服务器介绍与操作，下面是已注册工具列表；
 * 点开单个工具查看参数与调用方式。
 * @param props - 服务器行、工具数据与回调。
 * @returns 弹层节点。
 */
function McpServerDetail(props: McpServerDetailProps): ReactNode {
  const { server } = props
  const fields = props.toolDetail === null ? [] : schemaFields(props.toolDetail.parameters)
  // Escape closes the tool detail first, then the server detail.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (props.toolDetail !== null) props.onCloseTool()
      else props.onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [props.toolDetail, props.onCloseTool, props.onClose])
  return h('div', { className: 'adm-modal-mask', onClick: (event: { target: unknown; currentTarget: unknown }) => {
    if (event.target === event.currentTarget) props.onClose()
  } },
  h('div', { className: 'adm-modal', role: 'dialog', 'aria-modal': true, 'aria-label': server.name },
    h('div', { className: 'adm-modal-head' },
      h('div', { className: 'adm-modal-ico' }, 'MCP'),
      h('div', { style: { flex: 1, minWidth: 0 } },
        h('div', { className: 'adm-modal-title' }, server.name),
        h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#9ca3af)', marginTop: 2 } },
          `${server.transport === 'stdio' ? 'stdio' : 'streamable-http'} · ${server.target || '（未配置目标）'}`)),
      h('button', { type: 'button', className: 'adm-modal-close', 'aria-label': '关闭', onClick: props.onClose }, '×')),
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
      h('span', { className: 'adm-badge' + (server.enabled ? '' : ' plain') }, server.enabled ? '已启用' : '已停用'),
      server.status === null ? null : h('span', { className: 'adm-note', style: { whiteSpace: 'normal' } }, `运行状态：${server.status}`)),
    h('div', { className: 'adm-modal-desc' },
      `该 MCP 服务器通过 ${server.target ? server.target : '未配置目标'} 提供工具。启用后，它的工具会注册为 mcp__${server.name}__<工具名>，Agent 在对话中即可直接调用。`),
    h('div', { className: 'adm-modal-actions' },
      h('button', { type: 'button', className: 'adm-btn primary', disabled: props.busy !== '', onClick: props.onProbe }, '测试连接'),
      server.managed === true
        ? h('span', { className: 'adm-note' }, '由插件注册：随插件启停，不在 Hub 中编辑')
        : h('button', { type: 'button', className: 'adm-btn', disabled: props.busy !== '', onClick: props.onEdit }, '编辑'),
      h('button', { type: 'button', className: 'adm-btn', disabled: props.busy !== '', onClick: props.onRestart }, '重启'),
      server.managed === true
        ? null
        : h('button', { type: 'button', className: 'adm-btn', disabled: props.busy !== '', onClick: props.onToggle }, server.enabled ? '停用' : '启用'),
      server.hasOAuth === true
        ? h('button', { type: 'button', className: 'adm-btn', disabled: props.busy !== '', onClick: props.onAuthorize }, '授权')
        : null,
      server.hasOAuth === true
        ? h('button', { type: 'button', className: 'adm-btn', disabled: props.busy !== '', onClick: props.onSignOut }, '退出授权')
        : null),
    server.hasOAuth === true
      ? h('div', { className: 'adm-note', style: { whiteSpace: 'normal' } },
        server.authorization === undefined
          ? '该服务器使用 OAuth：点「授权」在浏览器完成登录；凭据只保存在本机。'
          : `${server.authorization}。凭据只保存在本机；状态会随管理器刷新。`)
      : h('div', { className: 'adm-note', style: { whiteSpace: 'normal' } }, '该服务器不需要 OAuth；若它提供登录，请在其配置里填写请求头或环境变量。'),
    h('div', { style: { fontSize: 13, fontWeight: 500 } }, `工具${props.toolsBusy ? '' : `（${props.tools.length}）`}`),
    props.toolsBusy
      ? h('div', { className: 'adm-empty' }, '加载工具…')
      : props.toolsError
        ? h('div', { className: 'adm-empty' }, props.toolsError)
        : props.tools.length === 0
          ? h('div', { className: 'adm-empty' }, '暂无已注册工具：连接成功并启用后，这里会列出该服务器的工具。')
          : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            ...props.tools.map(tool => h('button', {
              key: tool.name, type: 'button', className: 'adm-menu-item', style: { height: 'auto', minHeight: 56 },
              onClick: () => { props.onOpenTool(tool) },
            },
            h('span', { className: 'adm-menu-title', style: { fontFamily: 'ui-monospace,SFMono-Regular,Menlo,monospace' } }, tool.name),
            h('span', { className: 'adm-menu-desc' }, tool.description || '（无描述）')))),
    props.toolDetail === null ? null : h('div', { className: 'adm-modal-mask', style: { position: 'fixed', zIndex: 130 }, onClick: (event: { target: unknown; currentTarget: unknown }) => {
      if (event.target === event.currentTarget) props.onCloseTool()
    } },
    h('div', { className: 'adm-modal', role: 'dialog', 'aria-modal': true, 'aria-label': props.toolDetail.name },
      h('div', { className: 'adm-modal-head' },
        h('div', { className: 'adm-modal-ico' }, '🔧'),
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { className: 'adm-modal-title', style: { fontFamily: 'ui-monospace,SFMono-Regular,Menlo,monospace', fontSize: 16 } }, props.toolDetail.name),
          h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#9ca3af)', marginTop: 2 } }, `服务器：${server.name}`)),
        h('button', { type: 'button', className: 'adm-modal-close', 'aria-label': '返回', onClick: props.onCloseTool }, '×')),
      h('div', { className: 'adm-modal-desc' }, props.toolDetail.description || '（无描述）'),
      h('div', { style: { fontSize: 13, fontWeight: 500 } }, '参数'),
      fields.length === 0
        ? h('div', { className: 'adm-note', style: { whiteSpace: 'normal' } }, '该工具不需要参数。')
        : h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          ...fields.map(field => h('div', { key: field.name, style: { display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' } },
            h('code', { style: toolNameStyle }, field.name),
            h('span', { className: 'adm-badge plain' }, field.type),
            field.required ? h('span', { className: 'adm-badge' }, '必填') : null,
            field.description ? h('span', { className: 'adm-desc', style: { flex: 1, minWidth: 120 } }, field.description) : null))),
      h('div', { style: { fontSize: 13, fontWeight: 500 } }, '如何调用'),
      h('pre', { style: codeStyle }, callExample(server, props.toolDetail)),
      h('div', { style: { fontSize: 13, fontWeight: 500 } }, '参数 Schema'),
      h('pre', { style: codeStyle }, JSON.stringify(props.toolDetail.parameters, null, 2))))))
}

/**
 * MCP Hub 页签内容。
 * @param props - 注入的能力面。
 * @returns 列表 + 新增/编辑表单。
 */
export function McpHub({ face }: McpHubProps): ReactNode {
  const [servers, setServers] = useState<readonly McpServerRow[]>([])
  const [note, setNote] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  /** 导入面板的粘贴文本、名称兜底与覆盖选项；null 表示面板关闭。 */
  const [importing, setImporting] = useState<{ text: string; fallbackName: string; overwrite: boolean } | null>(null)

  const reload = async (): Promise<void> => {
    setBusy('load')
    try {
      const state = await face.load()
      setServers(state.servers)
      setNote(state.note)
      setMessage('')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy('')
    }
  }

  useEffect(() => { void reload() }, [])

  const run = async (key: string, task: () => Promise<string>): Promise<void> => {
    setBusy(key)
    setMessage('')
    try {
      setMessage(await task())
      const state = await face.load()
      setServers(state.servers)
      setNote(state.note)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy('')
    }
  }

  const submit = (): void => {
    if (draft === null) return
    const input = draft
    void run('save', async () => {
      const text = await face.save(input)
      setDraft(null)
      return text
    })
  }

  const [detail, setDetail] = useState<string | null>(null)
  const [tools, setTools] = useState<readonly McpToolRow[]>([])
  const [toolsBusy, setToolsBusy] = useState(false)
  const [toolsError, setToolsError] = useState('')
  const [toolDetail, setToolDetail] = useState<McpToolRow | null>(null)

  useEffect(() => {
    setToolDetail(null)
    setTools([])
    setToolsError('')
    if (detail === null) return
    let cancelled = false
    setToolsBusy(true)
    void face.tools(detail)
      .then((list) => { if (!cancelled) setTools(list) })
      .catch((error: unknown) => { if (!cancelled) setToolsError(error instanceof Error ? error.message : String(error)) })
      .finally(() => { if (!cancelled) setToolsBusy(false) })
    return () => { cancelled = true }
  }, [detail])

  const detailServer = detail === null ? undefined : servers.find(server => server.name === detail)

  const row = (server: McpServerRow): ReactNode => h('div', { key: server.name, className: 'adm-card' },
    h('div', { className: 'adm-row' },
      h('button', { type: 'button', className: 'adm-name-btn', title: server.name, onClick: () => { setDetail(server.name) } }, server.name),
      h('span', { className: 'adm-badge' + (server.enabled ? '' : ' plain') }, server.enabled ? '已启用' : '已停用'),
      server.status === null ? null : h('span', { className: 'adm-note', title: server.status }, server.status)),
    h('div', { className: 'adm-desc', title: server.target }, `${server.transport === 'stdio' ? 'stdio' : 'http'} · ${server.target || '（未配置目标）'}`),
    h('div', { className: 'adm-foot' },
      h('button', { type: 'button', className: 'adm-btn', disabled: busy !== '', onClick: () => { void run(`probe:${server.name}`, () => face.probe(server.name)) } }, '测试'),
      server.managed === true
        ? h('span', { className: 'adm-note' }, '由插件注册')
        : h('button', { type: 'button', className: 'adm-btn', disabled: busy !== '', onClick: () => { void run(`toggle:${server.name}`, () => face.setEnabled(server.name, !server.enabled)) } }, server.enabled ? '停用' : '启用'),
      h('button', { type: 'button', className: 'adm-btn', onClick: () => { setDetail(server.name) } }, '详情')))

  const form = draft === null ? null : h('div', { className: 'adm-card', style: { gap: 10 } },
    h('div', { className: 'adm-row' },
      h('span', { className: 'adm-name' }, draft.editing ? `编辑 ${draft.name}` : '添加 MCP 服务器')),
    h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 10 } },
      h('label', { style: fieldStyle }, h('span', { style: labelStyle }, '名称'), h('input', {
        className: 'adm-input', value: draft.name, disabled: draft.editing,
        placeholder: '例如 github',
        onChange: (event: { currentTarget: { value: string } }) => { setDraft({ ...draft, name: event.currentTarget.value }) },
      })),
      h('label', { style: fieldStyle }, h('span', { style: labelStyle }, '传输方式'), h('select', {
        className: 'adm-input', value: draft.transport,
        onChange: (event: { currentTarget: { value: string } }) => { setDraft({ ...draft, transport: event.currentTarget.value === 'streamable-http' ? 'streamable-http' : 'stdio' }) },
      }, h('option', { value: 'stdio' }, 'stdio（本机命令）'), h('option', { value: 'streamable-http' }, 'streamable-http（URL）'))),
      draft.transport === 'stdio'
        ? h('label', { style: fieldStyle }, h('span', { style: labelStyle }, '命令'), h('input', {
          className: 'adm-input', value: draft.command, placeholder: 'npx',
          onChange: (event: { currentTarget: { value: string } }) => { setDraft({ ...draft, command: event.currentTarget.value }) },
        }))
        : h('label', { style: fieldStyle }, h('span', { style: labelStyle }, 'URL'), h('input', {
          className: 'adm-input', value: draft.url, placeholder: 'https://mcp.example.com/mcp',
          onChange: (event: { currentTarget: { value: string } }) => { setDraft({ ...draft, url: event.currentTarget.value }) },
        })),
      draft.transport === 'stdio'
        ? h('label', { style: fieldStyle }, h('span', { style: labelStyle }, '参数（空格分隔）'), h('input', {
          className: 'adm-input', value: draft.args.join(' '), placeholder: '-y @modelcontextprotocol/server-github',
          onChange: (event: { currentTarget: { value: string } }) => {
            setDraft({ ...draft, args: event.currentTarget.value.split(/\s+/).filter(Boolean) })
          },
        }))
        : null,
      h('label', { style: { ...fieldStyle, flexDirection: 'row', alignItems: 'center', gap: 6 } }, h('input', {
        type: 'checkbox', checked: draft.enabled,
        onChange: (event: { currentTarget: { checked: boolean } }) => { setDraft({ ...draft, enabled: event.currentTarget.checked }) },
      }), '保存后立即启用')),
    h('div', { className: 'adm-foot' },
      h('button', { type: 'button', className: 'adm-btn', onClick: () => { setDraft(null) } }, '取消'),
      h('button', {
        type: 'button', className: 'adm-btn primary', disabled: busy !== '' || draft.name.trim() === '',
        onClick: submit,
      }, busy === 'save' ? '保存中…' : '保存')))

  const importPanel = importing === null ? null : h('div', { className: 'adm-card', style: { gap: 10 } },
    h('div', { className: 'adm-row' },
      h('span', { className: 'adm-name' }, '导入 MCP 配置')),
    h('div', { className: 'adm-desc', style: { display: 'block' } },
      '粘贴 mcpServers JSON 块、mcp add 命令、启动命令或 URL，一次导入多个服务器。'),
    h('textarea', {
      className: 'adm-input', value: importing.text, rows: 6,
      style: { fontFamily: 'ui-monospace,SFMono-Regular,Menlo,monospace', minHeight: 96, resize: 'vertical' },
      placeholder: '{\n  "mcpServers": {\n    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] }\n  }\n}',
      onChange: (event: { currentTarget: { value: string } }) => { setImporting({ ...importing, text: event.currentTarget.value }) },
    }),
    h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 10, alignItems: 'end' } },
      h('label', { style: fieldStyle }, h('span', { style: labelStyle }, '名称（URL / 裸命令时使用）'), h('input', {
        className: 'adm-input', value: importing.fallbackName, placeholder: '例如 github',
        onChange: (event: { currentTarget: { value: string } }) => {
          setImporting({ ...importing, fallbackName: event.currentTarget.value })
        },
      })),
      h('label', { style: { ...fieldStyle, flexDirection: 'row', alignItems: 'center', gap: 6 } }, h('input', {
        type: 'checkbox', checked: importing.overwrite,
        onChange: (event: { currentTarget: { checked: boolean } }) => {
          setImporting({ ...importing, overwrite: event.currentTarget.checked })
        },
      }), '覆盖已存在的同名服务器')),
    h('div', { className: 'adm-foot' },
      h('button', { type: 'button', className: 'adm-btn', onClick: () => { setImporting(null) } }, '取消'),
      h('button', {
        type: 'button', className: 'adm-btn primary', disabled: busy !== '' || importing.text.trim() === '',
        onClick: () => {
          const options = { fallbackName: importing.fallbackName, overwrite: importing.overwrite }
          const text = importing.text
          void run('import', async () => {
            const result = await face.importText(text, options)
            setImporting(null)
            return result
          })
        },
      }, busy === 'import' ? '导入中…' : '导入')))

  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
    h('div', { className: 'adm-row' },
      h('div', { style: { flex: 1, minWidth: 0 } },
        h('div', { style: { fontSize: 14, fontWeight: 500 } }, 'MCP Hub'),
        h('div', { className: 'adm-desc' }, '添加、导入、启用或测试 MCP 服务器；保存后由 MCP 管理器立即挂载。')),
      h('button', { type: 'button', className: 'adm-btn primary', disabled: busy !== '', onClick: () => { setDraft({ ...EMPTY_DRAFT }) } }, '+ 添加 MCP'),
      h('button', { type: 'button', className: 'adm-btn', disabled: busy !== '', onClick: () => { setImporting({ text: '', fallbackName: '', overwrite: false }) } }, '导入'),
      h('button', { type: 'button', className: 'adm-btn', disabled: busy !== '', onClick: () => { void reload() } }, busy === 'load' ? '刷新中…' : '刷新')),
    note ? h('div', { className: 'adm-note' }, note) : null,
    message ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary,#6b7280)', whiteSpace: 'pre-wrap' } }, message) : null,
    form,
    importPanel,
    // 内置分组：DSH 工具已由内核经 /mcp 自动暴露给外部 MCP 客户端，不重复写进 servers。
    h('div', { className: 'adm-card' },
      h('div', { className: 'adm-row' },
        h('span', { className: 'adm-name' }, 'AWBotDSH 内置工具'),
        h('span', { className: 'adm-badge' }, '内置'),
        h('span', { className: 'adm-note' }, '全部已启用')),
      h('div', { className: 'adm-desc' }, 'streamable-http · ' + (typeof location === 'undefined' ? '/mcp' : location.origin + '/mcp')),
      h('div', { className: 'adm-note' }, '智慧分析、日常工作、创作（画布 / 节点配置 / 桌面软件 ComfyUI、OBS）、营销、小世界、共享算力等已注册工具都由内核直接暴露，无需在 Hub 重复添加。')),
    h(AgentToolsCard),
    servers.length === 0
      ? h('div', { className: 'adm-empty' }, busy === 'load' ? '加载中…' : '还没有 MCP 服务器，点「添加 MCP」开始。')
      : h('div', { className: 'adm-grid' }, ...servers.map(row)),
    detailServer === undefined ? null : h(McpServerDetail, {
      server: detailServer,
      tools,
      toolsBusy,
      toolsError,
      toolDetail,
      onOpenTool: (tool: McpToolRow) => { setToolDetail(tool) },
      onCloseTool: () => { setToolDetail(null) },
      busy,
      onProbe: () => { void run(`probe:${detailServer.name}`, () => face.probe(detailServer.name)) },
      onRestart: () => { void run(`restart:${detailServer.name}`, () => face.restart(detailServer.name)) },
      onToggle: () => { void run(`toggle:${detailServer.name}`, () => face.setEnabled(detailServer.name, !detailServer.enabled)) },
      onAuthorize: () => { void run(`auth:${detailServer.name}`, () => face.authorize(detailServer.name)) },
      onSignOut: () => {
        if (!window.confirm(`退出「${detailServer.name}」的 OAuth 授权并删除本地凭据？`)) return
        void run(`signout:${detailServer.name}`, () => face.signOut(detailServer.name))
      },
      onEdit: () => {
        const server = detailServer
        setDetail(null)
        setDraft({ name: server.name, transport: server.transport === 'stdio' ? 'stdio' : 'streamable-http', command: server.transport === 'stdio' ? server.command : '', args: server.transport === 'stdio' ? [...server.args] : [], url: server.transport === 'stdio' ? '' : server.target, enabled: server.enabled, editing: true })
      },
      onClose: () => { setDetail(null) },
    }))
}
