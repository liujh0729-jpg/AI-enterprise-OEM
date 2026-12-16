/**
 * AIPDD 能力中心「筛选栏 + 能力表」的 DSH 复刻。
 *
 * 参照 AIPDD 桌面端（Tauri + Vue3 + TDesign）的 CapabilityCenterPage 模板
 * （filter-bar、segmented、filter-requirement-card、capability-table、table-head、
 * ability-row、虚拟列表、加载遮罩与空态）以及 CapabilityScriptRow 的行结构。
 * 只依赖 react：视觉全部用内联样式（DSH 主题变量 + AIPDD 兜底 hex），
 * 深浅色由宿主主题变量负责。
 */
import { useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'

const zhText = {
  tabComfyui: 'ComfyUI',
  tabVectcut: 'VectCutAPI',
  tabFunasr: 'FunASR',
  tabLightx2v: 'LightX2V',
  tabLlm: 'LLM 推理',
  minimumOnly: '只显示满足最低要求的能力',
  colAbility: '能力',
  colInstall: '安装状态',
  colRequirement: '最低要求',
  colState: '能力状态',
  colAccept: '接单',
  colPrice: '设备收益',
  colActions: '操作',
  installed: '已安装',
  notInstalled: '未安装',
  requirementSatisfied: '已满足',
  requirementBlocked: '未满足',
  stateReady: '可接单',
  stateBlocked: '不可接单',
  detail: '详情',
  check: '检测',
  checking: '检测中…',
  empty: '暂无匹配的能力包',
  llmEmpty: '还没有本地模型',
  loading: '正在检测本机算力…',
  priceFallback: 'AWcoin',
  priceHint: '收益由平台按任务计算，插件不展示具体积分。',
  acceptOn: '已加入接单',
  acceptOff: '未加入接单',
} as const

/** 本地字典的键集合：中英文案一一对应。 */
type CapabilityTableKey = keyof typeof zhText

const enText: Record<CapabilityTableKey, string> = {
  tabComfyui: 'ComfyUI',
  tabVectcut: 'VectCutAPI',
  tabFunasr: 'FunASR',
  tabLightx2v: 'LightX2V',
  tabLlm: 'LLM inference',
  minimumOnly: 'Only capabilities meeting minimum requirements',
  colAbility: 'Capability',
  colInstall: 'Install state',
  colRequirement: 'Min requirements',
  colState: 'State',
  colAccept: 'Accepting',
  colPrice: 'Device reward',
  colActions: 'Actions',
  installed: 'Installed',
  notInstalled: 'Not installed',
  requirementSatisfied: 'Satisfied',
  requirementBlocked: 'Not satisfied',
  stateReady: 'Can accept',
  stateBlocked: 'Cannot accept',
  detail: 'Details',
  check: 'Check',
  checking: 'Checking…',
  empty: 'No matching capability package',
  llmEmpty: 'No local model yet',
  loading: 'Checking local compute…',
  priceFallback: 'AWcoin',
  priceHint: 'Rewards are computed by the platform; the plugin never shows point amounts.',
  acceptOn: 'Serving',
  acceptOff: 'Not serving',
}

/** 筛选栏与能力表使用的中英文字典；不修改宿主的 locales 文件。 */
export const capabilityTableLocale: { zh: Record<CapabilityTableKey, string>; en: Record<CapabilityTableKey, string> } = {
  zh: zhText,
  en: enText,
}

/**
 * 按语言取本地文案。
 * @param lang - 语言：`zh` 或 `en`。
 * @param key - 字典键。
 * @returns 文案；未知键原样返回。
 */
export function capabilityTableText(lang: 'zh' | 'en', key: string): string {
  const table: Record<string, string> = capabilityTableLocale[lang]
  return table[key] ?? key
}

/** 先问宿主，宿主不认识这个键时回退本地中文文案。 */
type Text = (key: string) => string

/**
 * 绑定宿主翻译函数。
 * @param t - 宿主翻译函数。
 * @returns 带本地兜底的文案函数。
 */
function bindText(t: (key: string) => string): Text {
  return (key) => {
    const fromHost = t(key)
    return fromHost && fromHost !== key ? fromHost : capabilityTableText('zh', key)
  }
}

// ---- 样式常量（对齐 AIPDD CapabilityCenterPage.css） ----

/** 七列宽度变量：与参考实现的 --capability-table-columns 一致。 */
const COLUMNS = 'minmax(160px,1.15fr) minmax(112px,.72fr) minmax(128px,.82fr) minmax(96px,.58fr) 86px 98px minmax(150px,.82fr)'
const GAP = 6
/** 行高与虚拟化预留的行数：与参考实现的 VIRTUAL_ROW_HEIGHT / VIRTUAL_OVERSCAN 一致。 */
const ROW_HEIGHT = 88
const OVERSCAN = 6
/** 虚拟窗口至少渲染的行数：视口高度未知时的兜底。 */
const MIN_WINDOW = 20

const muted: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary,#98a2b3)', fontSize: 12, lineHeight: '16px',
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
}

const mono: CSSProperties = { ...muted, fontFamily: '"Cascadia Mono", Consolas, monospace' }

/** 普通按钮：小号描边按钮。 */
const smallButton: CSSProperties = {
  padding: '2px 8px', borderRadius: 6, cursor: 'pointer', font: 'inherit', fontSize: 12,
  color: 'inherit', background: 'var(--dsw-alias-bg-layer-3,#fff)',
  border: '1px solid var(--dsw-alias-border-l2,#d1d5db)',
}

const disabledButton: CSSProperties = { ...smallButton, opacity: 0.55, cursor: 'not-allowed' }

const filterBarStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
  gap: 12, padding: 12, background: 'var(--dsw-alias-bg-layer-2,#fff)',
  border: '1px solid var(--dsw-alias-border-l1,#edf0f5)', borderRadius: 8,
}

const segmentedStyle: CSSProperties = {
  display: 'flex', gap: 4, padding: 4, background: 'var(--dsw-alias-bg-layer-3,#f2f4f7)', borderRadius: 8,
}

const segmentedButtonStyle: CSSProperties = {
  minHeight: 30, padding: '0 12px', color: 'var(--dsw-alias-label-secondary,#475467)',
  background: 'transparent', border: 0, borderRadius: 6, cursor: 'pointer', font: 'inherit', fontSize: 13,
}

const segmentedActiveStyle: CSSProperties = {
  ...segmentedButtonStyle, color: 'var(--dsw-alias-label-primary,#1d2939)',
  background: 'var(--dsw-alias-bg-layer-2,#fff)', boxShadow: '0 2px 8px rgba(20,30,50,.08)',
}

const filterActionsStyle: CSSProperties = {
  display: 'flex', flex: '0 0 auto', alignItems: 'center', justifyContent: 'flex-end', gap: 10, minWidth: 0,
}

const requirementCardStyle: CSSProperties = {
  display: 'flex', flex: '0 0 auto', alignItems: 'center', gap: 6, minHeight: 38, padding: '4px 12px',
  background: 'var(--dsw-alias-bg-layer-3,#f8fafc)',
  border: '1px solid var(--dsw-alias-border-l1,#eef1f5)', borderRadius: 8, fontSize: 13,
}

const tableCardStyle: CSSProperties = {
  // flex-basis 用 auto 而不是 0：放在高度自适应的面板列里时，0 基线会把整张表压成 0 高，
  // 行看起来就是「空的」。
  display: 'flex', flex: '1 1 auto', flexDirection: 'column', minHeight: 0, overflow: 'hidden',
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
  border: '1px solid var(--dsw-alias-border-l1,#edf0f5)', borderRadius: 8,
  boxShadow: '0 12px 30px rgba(20,30,50,.06)',
}

const headStyle: CSSProperties = {
  display: 'grid', gridTemplateColumns: COLUMNS, alignItems: 'center', gap: GAP,
  minHeight: 42, padding: '0 12px', color: 'var(--dsw-alias-label-tertiary,#667085)',
  background: 'var(--dsw-alias-bg-layer-3,#f8fafc)',
  borderBottom: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
  fontSize: 12, fontWeight: 700, textAlign: 'center',
}

const headCellStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: 0, textAlign: 'center',
}

const contentStyle: CSSProperties = {
  position: 'relative', display: 'flex', flex: '1 1 auto', flexDirection: 'column', minHeight: 0,
}

const bodyStyle: CSSProperties = {
  // 不设最小高度：表格放在面板滚动区里时，minHeight 会把滚动容器撑出可视区，
  // 行被裁掉。高度由 flex 分配，内容多时在这个容器内滚动。
  position: 'relative', flex: '1 1 auto', minHeight: 0, maxHeight: 560, overflow: 'auto',
}

const spacerStyle: CSSProperties = { position: 'relative', width: '100%', minHeight: '100%' }

const windowStyle: CSSProperties = { position: 'absolute', top: 0, right: 0, left: 0, willChange: 'transform' }

const loadingOverlayStyle: CSSProperties = {
  position: 'absolute', zIndex: 4, inset: 0, display: 'flex', alignItems: 'center',
  justifyContent: 'center', minHeight: 160, background: 'rgba(255,255,255,.78)',
}

const loadingBoxStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 10, minHeight: 40, padding: '10px 14px',
  color: 'var(--dsw-alias-label-secondary,#344054)', background: 'var(--dsw-alias-bg-layer-2,#fff)',
  border: '1px solid var(--dsw-alias-border-l2,#e6ebf2)', borderRadius: 8,
  boxShadow: '0 12px 30px rgba(20,30,50,.1)', fontSize: 13, fontWeight: 700,
}

const emptyStyle: CSSProperties = {
  display: 'flex', flex: '1 1 auto', flexDirection: 'column', alignItems: 'center',
  justifyContent: 'center', minHeight: 160, padding: '36px 0', textAlign: 'center',
}

const emptyIconStyle: CSSProperties = { fontSize: 28, opacity: 0.35 }

// ---- 基础元素 ----

/** 标签语气：对应 TDesign 的 success / danger / warning / default / primary。 */
type CapabilityTone = 'success' | 'danger' | 'warning' | 'default' | 'primary'

/** 语气色对应的文字色、底色与边框（DSH 变量 + AIPDD 兜底色）。 */
const TONE_COLORS: Record<CapabilityTone, { fg: string; bg: string; border: string }> = {
  success: { fg: 'var(--dsw-alias-state-success-primary,#067647)', bg: '#ecfdf3', border: '#abefc6' },
  danger: { fg: 'var(--dsw-alias-state-error-primary,#b42318)', bg: '#fff1f3', border: '#fecdca' },
  warning: { fg: 'var(--dsw-alias-state-warning-primary,#b54708)', bg: '#fffaeb', border: '#fedf89' },
  primary: { fg: 'var(--dsw-alias-button-primary-fill,#1d4ed8)', bg: '#eff4ff', border: '#c7d7fe' },
  default: { fg: 'var(--dsw-alias-label-tertiary,#667085)', bg: '#f2f4f7', border: '#e4e7ec' },
}

/**
 * 轻量标签：TDesign `t-tag variant="light"` 的等价物。
 * @param props - 文案、语气与悬停说明。
 * @returns 标签元素。
 */
function Tag({ text, tone, title }: { text: string; tone: CapabilityTone; title: string }): ReactElement {
  const colors = TONE_COLORS[tone]
  return (
    <span
      title={title}
      style={{
        display: 'inline-flex', alignItems: 'center', maxWidth: '100%', padding: '1px 8px',
        color: colors.fg, background: colors.bg, border: `1px solid ${colors.border}`,
        borderRadius: 4, fontSize: 12, lineHeight: '18px', whiteSpace: 'nowrap',
        overflow: 'hidden', textOverflow: 'ellipsis',
      }}
    >{text}</span>
  )
}

/**
 * 行内接单开关：隐藏的原生 checkbox 叠在自绘轨道上，与 LLM 行保持一致。
 * @param props - 当前值、禁用状态、无障碍名称与回调。
 * @returns 开关元素。
 */
function AcceptanceSwitch({ checked, disabled, label, onChange }: {
  checked: boolean
  disabled: boolean
  label: string
  onChange: (value: boolean) => void
}): ReactElement {
  return (
    <span style={{ position: 'relative', display: 'inline-flex', width: 34, height: 18, flex: '0 0 auto' }}>
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => { onChange(event.target.checked) }}
        style={{
          position: 'absolute', inset: 0, width: '100%', height: '100%', margin: 0, opacity: 0,
          cursor: disabled ? 'not-allowed' : 'pointer',
        }}
      />
      <span aria-hidden="true" style={{
        position: 'absolute', inset: 0, borderRadius: 9,
        background: checked ? 'var(--dsw-alias-state-success-primary,#22c55e)' : 'var(--dsw-alias-border-l2,#d1d5db)',
        opacity: disabled ? 0.5 : 1,
      }}>
        <span style={{
          position: 'absolute', top: 2, left: checked ? 18 : 2, width: 14, height: 14,
          borderRadius: '50%', background: '#fff', boxShadow: '0 1px 2px rgba(16,24,40,.2)',
        }} />
      </span>
    </span>
  )
}

// ---- 筛选栏 ----

/** 一个适配器页签：取值与展示文案由调用方给出（文案已经本地化）。 */
export interface CapabilityFilterTab {
  readonly value: string
  readonly label: string
}

/** 筛选栏属性。 */
export interface CapabilityFilterBarProps {
  /** 适配器页签。 */
  tabs: readonly CapabilityFilterTab[]
  /** 当前页签取值。 */
  activeTab: string
  /** 切换页签。 */
  onTab: (value: string) => void
  /** 是否只显示满足最低要求的能力。 */
  onlySatisfied: boolean
  /** 切换达标过滤。 */
  onOnlySatisfied: (value: boolean) => void
  /** 宿主翻译函数；不认识本文件的键时回退到本地字典。 */
  t: (key: string) => string
}

/**
 * 筛选栏：左侧页签组、右侧达标过滤卡片，是一张独立的白卡片。
 * @param props - 页签、过滤状态与回调。
 * @returns 筛选栏元素。
 */
export function CapabilityFilterBar(props: CapabilityFilterBarProps): ReactElement {
  const { tabs, activeTab, onTab, onlySatisfied, onOnlySatisfied, t } = props
  const text = bindText(t)
  return (
    <section style={filterBarStyle}>
      <div style={segmentedStyle}>
        {tabs.map(tab => (
          <button
            key={tab.value}
            type="button"
            aria-pressed={activeTab === tab.value}
            style={activeTab === tab.value ? segmentedActiveStyle : segmentedButtonStyle}
            onClick={() => { onTab(tab.value) }}
          >{tab.label}</button>
        ))}
      </div>
      <div style={filterActionsStyle}>
        <label style={requirementCardStyle}>
          <input
            type="checkbox"
            checked={onlySatisfied}
            onChange={(event) => { onOnlySatisfied(event.target.checked) }}
          />
          {text('minimumOnly')}
        </label>
      </div>
    </section>
  )
}

// ---- 能力表 ----

/** 能力表的一行：从面板快照提炼的最小字段集。 */
export interface CapabilityTableItem {
  /** 稳定键（能力键）。 */
  readonly key: string
  /** 展示名。 */
  readonly label: string
  /** 能力说明；显示在名称下方（对照源码 ability-description），缺省回退为能力编码。 */
  readonly description?: string
  /** 能力编码：等宽小字，显示在名称下方。 */
  readonly code: string
  /** 当前是否可用（运行时在线且最低要求满足）。 */
  readonly available: boolean
  /** 不可用原因；可用时为空串。 */
  readonly reason: string
  /** 任务类别。 */
  readonly kinds: readonly string[]
  /** 所属适配器页签。 */
  readonly adapter: string
  /** 设备收益展示文本；缺省显示收益单位 AWcoin。 */
  readonly price?: string
  /** 收益的悬停说明；缺省用本地字典的收益提示。 */
  readonly priceHint?: string
}

/** 能力表属性。 */
export interface CapabilityTableProps {
  /** 全部能力行；按 adapter 过滤在组件内完成。 */
  items: readonly CapabilityTableItem[]
  /** 宿主翻译函数；不认识本文件的键时回退到本地字典。 */
  t: (key: string) => string
  /** 当前适配器页签；缺省不过滤。取 `llm` 时渲染 LLM 行。 */
  adapter?: string
  /** 只显示满足最低要求（available）的能力；与筛选栏的开关同值。 */
  onlySatisfied?: boolean
  /** LLM 页签的表格内容：由调用方渲染 LlmModelRow 列表。 */
  renderLlmRows?: () => ReactNode
  /** LLM 页签是否为空；缺省按 renderLlmRows 的返回值判断。 */
  llmEmpty?: boolean
  /** 点击「详情」。 */
  onDetail: (key: string) => void
  /** 点击「检测」。 */
  onCheck: (key: string) => void
  /** 每行的接单开关当前值。 */
  rowAccept: Readonly<Record<string, boolean>>
  /** 拨动行内接单开关。 */
  onToggleAccept: (key: string, value: boolean) => void
  /** 是否显示加载遮罩。 */
  loading?: boolean
  /** 加载遮罩文案；缺省用本地字典。 */
  loadingText?: string
  /** 是否有操作正在提交：禁用开关与检测按钮。 */
  busy?: boolean
  /** 正在检测的能力键：该行按钮显示「检测中…」。 */
  checkingKey?: string
}

/** 一行能力：七列网格，行高 88px。 */
function CapabilityRow(props: {
  item: CapabilityTableItem
  last: boolean
  accepted: boolean
  busy: boolean
  checking: boolean
  text: Text
  onDetail: (key: string) => void
  onCheck: (key: string) => void
  onToggleAccept: (key: string, value: boolean) => void
}): ReactElement {
  const { item, last, accepted, busy, checking, text, onDetail, onCheck, onToggleAccept } = props
  const codeTitle = [item.code, ...item.kinds].filter(Boolean).join(' · ')
  const detailLine = item.description || item.code
  const acceptLabel = `${text('colAccept')} - ${item.label}`
  return (
    <article
      role="row"
      style={{
        display: 'grid', gridTemplateColumns: COLUMNS, alignItems: 'center', gap: GAP,
        height: ROW_HEIGHT, padding: '10px 12px', overflow: 'hidden',
        borderBottom: last ? 0 : '1px solid var(--dsw-alias-border-l1,#eef1f5)',
        color: 'var(--dsw-alias-label-secondary,#344054)', fontSize: 13, textAlign: 'center',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0 }}>
        <strong
          title={item.label}
          style={{
            display: 'block', width: '100%', overflow: 'hidden',
            color: 'var(--dsw-alias-label-primary,#18202f)', fontSize: 14, fontWeight: 720,
            textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          }}
        >{item.label}</strong>
        <span title={codeTitle} style={{ ...mono, width: '100%', marginTop: 5 }}>{detailLine}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0 }}>
        <Tag
          text={item.available ? text('installed') : text('notInstalled')}
          tone={item.available ? 'success' : 'danger'}
          title={item.reason}
        />
        <span title={item.reason || text('installed')} style={{ ...muted, width: '100%', marginTop: 5 }}>
          {item.reason || text('installed')}
        </span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minWidth: 0 }}>
        <Tag
          text={item.available ? text('requirementSatisfied') : text('requirementBlocked')}
          tone={item.available ? 'success' : 'warning'}
          title={item.reason}
        />
        <span title={item.reason} style={{ ...muted, width: '100%', marginTop: 5 }}>
          {item.reason || text('requirementSatisfied')}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: 0 }}>
        <Tag
          text={item.available ? text('stateReady') : text('stateBlocked')}
          tone={item.available ? 'success' : 'danger'}
          title={item.reason}
        />
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minWidth: 0 }}>
        {item.available
          ? (
            <AcceptanceSwitch
              checked={accepted}
              disabled={busy}
              label={acceptLabel}
              onChange={(value) => { onToggleAccept(item.key, value) }}
            />
          )
          : <span style={mono}>-</span>}
      </div>
      <div
        title={item.priceHint || text('priceHint')}
        style={{
          overflow: 'hidden', color: 'var(--dsw-alias-state-success-primary,#2ba471)',
          fontWeight: 700, whiteSpace: 'nowrap', textOverflow: 'ellipsis',
        }}
      >{item.price || text('priceFallback')}</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 4, minWidth: 0 }}>
        <button type="button" style={smallButton} onClick={() => { onDetail(item.key) }}>{text('detail')}</button>
        <button
          type="button"
          style={busy || checking ? disabledButton : smallButton}
          disabled={busy || checking}
          onClick={() => { onCheck(item.key) }}
        >{checking ? text('checking') : text('check')}</button>
      </div>
    </article>
  )
}

/**
 * 能力表：表头七列固定，表体按页签过滤；普通能力行走虚拟窗口，LLM 页签交给 renderLlmRows。
 * @param props - 能力行、过滤状态、行回调与加载状态。
 * @returns 能力表元素。
 */
export function CapabilityTable(props: CapabilityTableProps): ReactElement {
  const {
    items, t, adapter, onlySatisfied = false, renderLlmRows, llmEmpty, onDetail, onCheck,
    rowAccept, onToggleAccept, loading = false, loadingText, busy = false, checkingKey,
  } = props
  const text = bindText(t)
  const [scroll, setScroll] = useState({ top: 0, height: 0 })

  const llmMode = adapter === 'llm'
  const filtered = items.filter(item =>
    (!adapter || item.adapter === adapter) && (!onlySatisfied || item.available))

  /** LLM 页签只渲染模型行，通用表格行与虚拟窗口都不参与。 */
  const genericRows = llmMode ? [] : filtered

  const start = Math.max(0, Math.floor(scroll.top / ROW_HEIGHT) - OVERSCAN)
  const visibleCount = Math.ceil(scroll.height / ROW_HEIGHT) + OVERSCAN * 2
  const end = Math.min(genericRows.length, start + Math.max(visibleCount, MIN_WINDOW))
  const windowRows = genericRows.slice(start, end)

  const llmContent = llmMode && renderLlmRows ? renderLlmRows() : null
  const showEmpty = !loading && (llmMode ? llmEmpty === true : genericRows.length === 0)

  const columns: readonly string[] = [
    text('colAbility'), text('colInstall'), text('colRequirement'),
    text('colState'), text('colAccept'), text('colPrice'), text('colActions'),
  ]

  return (
    <section style={tableCardStyle} role="table" aria-label={text('colAbility')}>
      <div style={headStyle} role="row">
        {columns.map(column => (
          <span key={column} role="columnheader" style={headCellStyle}>{column}</span>
        ))}
      </div>
      <div style={contentStyle}>
        {llmContent != null
          ? <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>{llmContent}</div>
          : null}
        {genericRows.length > 0
          ? (
            <div
              style={bodyStyle}
              onScroll={(event) => {
                const target = event.currentTarget
                setScroll({ top: target.scrollTop, height: target.clientHeight })
              }}
            >
              <div style={{ ...spacerStyle, height: genericRows.length * ROW_HEIGHT }}>
                <div style={{ ...windowStyle, transform: `translateY(${start * ROW_HEIGHT}px)` }}>
                  {windowRows.map((item, index) => (
                    <CapabilityRow
                      key={item.key}
                      item={item}
                      last={start + index === genericRows.length - 1}
                      accepted={Boolean(rowAccept[item.key])}
                      busy={busy}
                      checking={checkingKey === item.key}
                      text={text}
                      onDetail={onDetail}
                      onCheck={onCheck}
                      onToggleAccept={onToggleAccept}
                    />
                  ))}
                </div>
              </div>
            </div>
          )
          : null}
        {showEmpty
          ? (
            <div style={emptyStyle}>
              <div style={emptyIconStyle} aria-hidden="true">◇</div>
              <div style={{ ...muted, marginTop: 6 }}>
                {llmMode ? text('llmEmpty') : text('empty')}
              </div>
            </div>
          )
          : null}
        {loading
          ? (
            <div style={loadingOverlayStyle} aria-live="polite">
              <div style={loadingBoxStyle}>
                <span style={{
                  width: 14, height: 14, borderRadius: '50%', border: '2px solid #d0d5dd',
                  borderTopColor: 'var(--dsw-alias-button-primary-fill,#1d4ed8)',
                }} aria-hidden="true" />
                <span>{loadingText || text('loading')}</span>
              </div>
            </div>
          )
          : null}
      </div>
    </section>
  )
}
