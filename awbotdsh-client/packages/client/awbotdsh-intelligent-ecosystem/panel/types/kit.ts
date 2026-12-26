/**
 * 面板脚本之间的共享类型：app.ts 把绘制与请求能力包成 kit 交给子视图。
 * 面板脚本最终以浏览器脚本加载（module: none），因此只用类型层面的 ES module 语法。
 */

/** 面板请求：GET 动作；params 会拼进查询串。 */
export type ApiGet = (action: string, params?: Record<string, unknown>) => Promise<any>

/** 面板请求：POST 动作；body 省略时退化为 GET。 */
export type Api = (action: string, body?: unknown) => Promise<any>

/** 创建 DOM 节点：h('div', { class: 'x', onclick: fn }, child1, child2)。 */
// 返回的元素带自由属性（value/checked/selected 等随标签而定），因此是 any，不是 HTMLElement。
export type H = (tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]) => any

/** 取当前语言文案并做 {name} 占位替换。 */
export type T = (key: string, vars?: Record<string, unknown>) => string

export interface TableColumn {
  title: string
  key?: string
  render?: (row: any) => unknown
  class?: string
}

/** 渲染表格；没有行时显示 emptyText。 */
export type Table = (columns: TableColumn[], rows: any[], emptyText?: string) => HTMLElement

export type Toast = (message: string, kind?: string) => void
export type ReportError = (error: unknown) => void
export type FormatTime = (value: unknown) => string
export type Render = () => void

export interface ModalAction {
  label: string
  kind?: string
  disabled?: boolean
  /** 拿到关闭函数后自行决定何时关闭（例如等请求完成）。 */
  onClick?: (close: () => void) => void
}

/** 弹窗：返回关闭句柄；不传 actions 时给一个「关闭」按钮。 */
export type ShowModal = (title: string, body: unknown, actions?: ModalAction[] | null, wide?: boolean) => { close: () => void }

export interface ConfirmOptions {
  title?: string
  confirmLabel?: string
  cancelLabel?: string
  /** 危险动作确认键使用危险色（默认 true）。 */
  danger?: boolean
}

/** 统一样式确认框：确认返回 true，取消 / 关闭返回 false。 */
export type ConfirmDialog = (message: unknown, options?: ConfirmOptions) => Promise<boolean>

/** app.ts 提供给 analysis-views / daily-views 的能力包。 */
export interface PanelKit {
  h: H
  t: T
  api: Api
  apiGet: ApiGet
  table: Table
  toast: Toast
  reportError: ReportError
  formatTime: FormatTime
  render: Render
  showModal: ShowModal
  /** 统一样式确认框：破坏性操作确认用。 */
  confirmDialog: ConfirmDialog
  /** 可绑定的技能目录（日常工作用）。 */
  skills?: () => Array<{ name: string; description: string }>
  /** 可绑定的知识库项目（日常工作用）。 */
  knowledgeProjects?: () => Array<{ name: string; count: number }>
  /** 当前工具页的洞察状态（分析视图用）。 */
  state?: () => any
  /** 读写忙碌标记：busy()(next) 设置，busy() 读取（分析视图用）。 */
  busy?: () => (next?: boolean) => boolean | void
  /** 重取当前范围状态并刷新（分析视图用）。 */
  reload?: () => Promise<unknown>
  /** 历史列表读取（分析视图用）。 */
  history?: (kind: 'fde' | 'consulting') => any[]
  /** 跳到宿主的 AI 邮箱面板（日常工作用）；宿主未接线时卡片不出现。 */
  openMail?: () => void
  /**
   * 打开宿主的三栏 AI Agent（右栏为当前功能页）并预填提示词。
   * 独立打开面板（没有宿主）时返回 false，调用方可退回页内 AI 侧栏。
   */
  askAiAgent?: (input: { kind: string; title?: string; prompt: string; what?: string; id?: number }) => boolean
  /**
   * 带选区/指令的 AI 编辑：打开对应 AI 处理面并把指令与选中内容预填进对话。
   * 返回 false 表示没有宿主（独立打开面板时退回页内 AI 助手）。
   */
  askAiAgentEdit?: (input: AiAgentEditInput) => boolean
  /** 数据采集页：视图内部请求切换页签（如监控页的「配置本地微信通道」跳到采集设置）。 */
  onTabChange?: (key: string) => void
}

/** 带选区/指令的 AI 编辑输入：功能页 id、标题、文档类型与 id、修改要求与选中内容。 */
export interface AiAgentEditInput {
  kind: string
  title?: string
  what?: string
  id?: number | string
  instruction: string
  selection?: string
}

/** 子视图模块：挂到 window 命名空间上的安装函数。 */
export interface PanelExtension {
  install(kit: PanelKit): unknown
}
