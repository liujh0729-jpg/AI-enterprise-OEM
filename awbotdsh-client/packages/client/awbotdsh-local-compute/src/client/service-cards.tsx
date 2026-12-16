/**
 * AIPDD「本地服务器」页面的服务卡片区与详情抽屉复刻。
 *
 * 卡片网格：状态标签（8 态）、标题、描述、等宽地址、版本与按状态派生的主操作按钮；
 * 详情抽屉：右侧滑入、遮盖板、sticky 头部、6 行明细表、自动启动开关与操作按钮组。
 *
 * 只依赖 react；视觉全部用内联样式（DSH 主题变量 + AIPDD 兜底色）。
 */
import { useState, type CSSProperties, type ReactElement } from 'react'

/** 服务的 8 种展示状态。 */
export type ServiceState =
  | 'missing'
  | 'stopped'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'error'
  | 'external'
  | 'unhealthy'

/** 一张服务卡片的数据模型；只读，由宿主提供。 */
export interface ServiceCardModel {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly address: string
  readonly version: string
  readonly state: ServiceState
  readonly error: string
  readonly healthMessage: string
  readonly workDir: string
  readonly logPath: string
  readonly autoStart: boolean
}

/** 详情抽屉的操作种类。 */
export type ServiceAction = 'open' | 'start' | 'stop' | 'restart' | 'openDir' | 'remove'

const zhText = {
  title: '本地服务',
  stateMissing: '未安装',
  stateStopped: '已停止',
  stateStarting: '启动中',
  stateRunning: '运行中',
  stateStopping: '停止中',
  stateError: '异常',
  stateExternal: '外部运行',
  stateUnhealthy: '运行异常',
  detail: '详情',
  install: '安装',
  go: '前往',
  open: '打开',
  restart: '重启',
  start: '启动',
  stop: '停止',
  working: '处理中…',
  noAddress: '尚无地址',
  noServices: '暂无本地服务。',
  drawerLabel: '服务详情',
  close: '关闭',
  address: '地址',
  runtime: '运行时',
  installState: '安装状态',
  health: '健康检查',
  workDir: '工作目录',
  logs: '日志',
  installed: '已安装',
  notInstalled: '未安装',
  autoStart: '启动应用时自动运行',
  openDir: '打开目录',
  remove: '移除',
  removeConfirm: '确定移除“{name}”吗？',
  cancel: '取消',
  confirmRemove: '确定移除',
  emptyValue: '—',
} as const

/** 本地字典的键集合：中英文案一一对应。 */
type ServiceKey = keyof typeof zhText

const enText: Record<ServiceKey, string> = {
  title: 'Local services',
  stateMissing: 'Not installed',
  stateStopped: 'Stopped',
  stateStarting: 'Starting',
  stateRunning: 'Running',
  stateStopping: 'Stopping',
  stateError: 'Error',
  stateExternal: 'External',
  stateUnhealthy: 'Unhealthy',
  detail: 'Details',
  install: 'Install',
  go: 'Go to',
  open: 'Open',
  restart: 'Restart',
  start: 'Start',
  stop: 'Stop',
  working: 'Working…',
  noAddress: 'No address yet',
  noServices: 'No local service.',
  drawerLabel: 'Service details',
  close: 'Close',
  address: 'Address',
  runtime: 'Runtime',
  installState: 'Install state',
  health: 'Health check',
  workDir: 'Working directory',
  logs: 'Logs',
  installed: 'Installed',
  notInstalled: 'Not installed',
  autoStart: 'Run automatically when the app starts',
  openDir: 'Open folder',
  remove: 'Remove',
  removeConfirm: 'Remove “{name}”?',
  cancel: 'Cancel',
  confirmRemove: 'Remove',
  emptyValue: '—',
}

/** 卡片与抽屉使用的中英文字典；不修改宿主的 locales 文件。 */
export const serviceCardsLocale: { zh: Record<ServiceKey, string>; en: Record<ServiceKey, string> } = {
  zh: zhText,
  en: enText,
}

/** 状态标签的语气色。 */
type Tone = 'danger' | 'success' | 'primary' | 'default'

/** 8 态的标签文案键、语气色与主操作。 */
const STATE_META: Record<ServiceState, { label: ServiceKey; tone: Tone; primary: 'install' | 'open' | 'restart' | 'start' }> = {
  missing: { label: 'stateMissing', tone: 'danger', primary: 'install' },
  stopped: { label: 'stateStopped', tone: 'default', primary: 'start' },
  starting: { label: 'stateStarting', tone: 'primary', primary: 'start' },
  running: { label: 'stateRunning', tone: 'success', primary: 'open' },
  stopping: { label: 'stateStopping', tone: 'primary', primary: 'start' },
  error: { label: 'stateError', tone: 'danger', primary: 'restart' },
  external: { label: 'stateExternal', tone: 'success', primary: 'open' },
  unhealthy: { label: 'stateUnhealthy', tone: 'danger', primary: 'restart' },
}

/** 语气色对应的文字色、底色与边框。 */
const TONE_COLORS: Record<Tone, { fg: string; bg: string; border: string }> = {
  danger: { fg: 'var(--dsw-alias-state-error-primary,#b42318)', bg: '#fff1f3', border: '#fecdca' },
  success: { fg: 'var(--dsw-alias-state-success-primary,#067647)', bg: '#ecfdf3', border: '#abefc6' },
  primary: { fg: 'var(--dsw-alias-button-primary-fill,#1d4ed8)', bg: '#eff4ff', border: '#c7d7fe' },
  default: { fg: 'var(--dsw-alias-label-tertiary,#667085)', bg: '#f2f4f7', border: '#e4e7ec' },
}

/** 异常状态：卡片整体红底红边。 */
const ABNORMAL_STATES: readonly ServiceState[] = ['missing', 'error', 'unhealthy']

/** 主操作进行中或状态过渡时禁用按钮。 */
const BUSY_STATES: readonly ServiceState[] = ['starting', 'stopping']

const gridStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
  gap: 10,
  minWidth: 0,
}

const cardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  boxSizing: 'border-box',
  minWidth: 0,
  minHeight: 160,
  padding: 14,
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
  border: '1px solid #e7ebf2',
  borderRadius: 3,
  cursor: 'pointer',
  textAlign: 'left',
  font: 'inherit',
  color: 'inherit',
}

const abnormalCardStyle: CSSProperties = {
  background: '#fffafa',
  border: '1px solid #fecdca',
}

const toplineStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  minHeight: 24,
}

const tagStyle = (tone: Tone): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  flex: '0 0 auto',
  height: 22,
  padding: '0 8px',
  borderRadius: 4,
  border: `1px solid ${TONE_COLORS[tone].border}`,
  background: TONE_COLORS[tone].bg,
  color: TONE_COLORS[tone].fg,
  fontSize: 12,
  fontWeight: 600,
  lineHeight: '20px',
  whiteSpace: 'nowrap',
})

const textButtonStyle: CSSProperties = {
  flex: '0 0 auto',
  height: 22,
  padding: '0 8px',
  border: 0,
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--dsw-alias-button-primary-fill,#1d4ed8)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  fontFamily: 'inherit',
}

const titleStyle: CSSProperties = {
  margin: '12px 0 0',
  overflow: 'hidden',
  color: 'var(--dsw-alias-label-primary,#1f2937)',
  fontSize: 15,
  fontWeight: 680,
  lineHeight: '22px',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis',
}

const descriptionStyle: CSSProperties = {
  display: '-webkit-box',
  minHeight: 38,
  margin: '5px 0 10px',
  overflow: 'hidden',
  color: 'var(--dsw-alias-label-tertiary,#667085)',
  fontSize: 13,
  lineHeight: '19px',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
}

const metaStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  minHeight: 18,
  marginTop: 'auto',
  color: '#98a2b3',
  fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
  fontSize: 11,
  lineHeight: '16px',
}

const metaItemStyle: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis',
}

const actionRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  gap: 8,
  minHeight: 32,
  marginTop: 10,
}

const primaryButtonStyle = (tone: Tone, disabled: boolean): CSSProperties => ({
  minWidth: 88,
  height: 32,
  padding: '0 14px',
  border: '1px solid transparent',
  borderRadius: 4,
  background: tone === 'danger'
    ? 'var(--dsw-alias-state-error-primary,#d92d20)'
    : 'var(--dsw-alias-button-primary-fill,#5064ff)',
  color: '#fff',
  fontSize: 13,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: disabled ? 'not-allowed' : 'pointer',
  opacity: disabled ? 0.55 : 1,
})

const backdropStyle: CSSProperties = {
  position: 'fixed',
  zIndex: 1200,
  inset: 0,
  display: 'flex',
  justifyContent: 'flex-end',
  background: 'rgba(16, 24, 40, 0.35)',
}

const drawerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  width: 'min(480px, 92vw)',
  height: '100%',
  overflow: 'auto',
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
  boxShadow: '-16px 0 40px rgba(16, 24, 40, 0.18)',
}

const drawerHeaderStyle: CSSProperties = {
  position: 'sticky',
  top: 0,
  zIndex: 1,
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  gap: 16,
  margin: 0,
  padding: '20px 22px',
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
  borderBottom: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
}

const drawerTitleStyle: CSSProperties = {
  margin: '7px 0 0',
  color: 'var(--dsw-alias-label-primary,#18202f)',
  fontSize: 20,
  fontWeight: 720,
  lineHeight: '28px',
}

const closeButtonStyle: CSSProperties = {
  display: 'grid',
  flex: '0 0 auto',
  width: 30,
  height: 30,
  padding: 0,
  placeItems: 'center',
  border: 0,
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--dsw-alias-label-tertiary,#667085)',
  fontSize: 22,
  lineHeight: 1,
  cursor: 'pointer',
  fontFamily: 'inherit',
}

const tableStyle: CSSProperties = {
  width: 'calc(100% - 44px)',
  margin: '12px 22px 0',
  borderCollapse: 'collapse',
  tableLayout: 'fixed',
  fontSize: 13,
}

const thStyle: CSSProperties = {
  width: 88,
  padding: '10px 0',
  borderBottom: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
  color: 'var(--dsw-alias-label-tertiary,#667085)',
  fontWeight: 500,
  textAlign: 'left',
  verticalAlign: 'top',
}

const tdStyle: CSSProperties = {
  padding: '10px 0',
  borderBottom: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
  overflowWrap: 'anywhere',
  color: 'var(--dsw-alias-label-secondary,#344054)',
  verticalAlign: 'top',
}

const autoStartStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  margin: '18px 22px',
  color: 'var(--dsw-alias-label-secondary,#344054)',
  fontSize: 13,
}

const drawerActionsStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
  marginTop: 20,
  padding: '16px 22px 22px',
  borderTop: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
}

const outlineButtonStyle = (danger: boolean): CSSProperties => ({
  height: 28,
  padding: '0 12px',
  border: `1px solid ${danger ? '#fecdca' : 'var(--dsw-alias-border-l2,#d0d5dd)'}`,
  borderRadius: 4,
  background: 'transparent',
  color: danger ? 'var(--dsw-alias-state-error-primary,#b42318)' : 'var(--dsw-alias-label-primary,#344054)',
  fontSize: 12,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
})

const drawerPrimaryStyle: CSSProperties = {
  height: 28,
  padding: '0 12px',
  border: '1px solid transparent',
  borderRadius: 4,
  background: 'var(--dsw-alias-button-primary-fill,#5064ff)',
  color: '#fff',
  fontSize: 12,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
}

const confirmStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
  marginLeft: 'auto',
  padding: '6px 8px',
  border: '1px solid #fecdca',
  borderRadius: 6,
  background: '#fff6f5',
  color: 'var(--dsw-alias-state-error-primary,#b42318)',
  fontSize: 12,
}

/**
 * 取本地文案：先问宿主，宿主不认识该键时回退本地字典。
 * @param t - 宿主翻译函数。
 * @param lang - 回退语言。
 * @param key - 字典键。
 * @param params - 占位符取值。
 * @returns 文案。
 */
function text(
  t: (key: string, params?: Record<string, unknown>) => string,
  lang: 'zh' | 'en',
  key: ServiceKey,
  params?: Record<string, unknown>,
): string {
  const fromHost = t(key, params)
  const template = fromHost && fromHost !== key ? fromHost : serviceCardsLocale[lang][key] ?? key
  if (!params) return template
  return Object.entries(params).reduce(
    (acc, [name, value]) => acc.split(`{${name}}`).join(String(value)),
    template,
  )
}

/**
 * 卡片描述：异常时优先错误原因，其次健康检查信息，最后回退到描述。
 * @param service - 服务模型。
 * @returns 描述文本。
 */
function descriptionOf(service: ServiceCardModel): string {
  if (ABNORMAL_STATES.includes(service.state)) {
    return service.error || service.healthMessage || service.description
  }
  return service.description
}

/**
 * 服务卡片网格。
 * @param props - 服务列表、翻译函数与两个回调。
 * @returns 网格元素。
 */
export function ServiceGrid(props: {
  services: readonly ServiceCardModel[]
  t: (key: string, params?: Record<string, unknown>) => string
  onOpenDetail: (id: string) => void
  onPrimaryAction: (id: string) => void
}): ReactElement {
  const { services, t, onOpenDetail, onPrimaryAction } = props
  if (!services.length) {
    return (
      <section style={{ ...gridStyle, display: 'block', padding: 20, color: 'var(--dsw-alias-label-tertiary,#667085)', fontSize: 13 }} aria-label={text(t, 'zh', 'title')}>
        {text(t, 'zh', 'noServices')}
      </section>
    )
  }
  return (
    <section style={gridStyle} aria-label={text(t, 'zh', 'title')}>
      {services.map((service) => {
        const meta = STATE_META[service.state]
        const abnormal = ABNORMAL_STATES.includes(service.state)
        const busy = BUSY_STATES.includes(service.state)
        const primaryLabel = busy ? text(t, 'zh', 'working') : text(t, 'zh', meta.primary)
        return (
          <article
            key={service.id}
            role="button"
            tabIndex={0}
            aria-label={service.name}
            style={{ ...cardStyle, ...(abnormal ? abnormalCardStyle : {}) }}
            onClick={() => { onOpenDetail(service.id) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                onOpenDetail(service.id)
              }
            }}
          >
            <div style={toplineStyle}>
              <span style={tagStyle(meta.tone)}>{text(t, 'zh', meta.label)}</span>
              <button
                type="button"
                style={textButtonStyle}
                onClick={(event) => { event.stopPropagation(); onOpenDetail(service.id) }}
              >
                {text(t, 'zh', 'detail')}
              </button>
            </div>
            <h3 style={titleStyle} title={service.name}>{service.name}</h3>
            <p style={descriptionStyle}>{descriptionOf(service)}</p>
            <div style={metaStyle}>
              <span style={metaItemStyle} title={service.address}>
                {service.address || text(t, 'zh', 'noAddress')}
              </span>
              <span style={metaItemStyle} title={service.version}>{service.version}</span>
            </div>
            <div style={actionRowStyle}>
              <button
                type="button"
                style={primaryButtonStyle(meta.tone, busy)}
                disabled={busy}
                onClick={(event) => { event.stopPropagation(); onPrimaryAction(service.id) }}
              >
                {primaryLabel}
              </button>
            </div>
          </article>
        )
      })}
    </section>
  )
}

/**
 * 服务详情抽屉：右侧滑入、遮盖板点击关闭、sticky 头部、明细表、自动启动开关与操作按钮组。
 * @param props - 当前服务（null 时不渲染抽屉）、翻译函数与回调。
 * @returns 抽屉元素；无选中服务时返回空片段。
 */
export function ServiceDetailDrawer(props: {
  service: ServiceCardModel | null
  t: (key: string, params?: Record<string, unknown>) => string
  onClose: () => void
  onAction: (id: string, action: ServiceAction) => void
  onToggleAutoStart: (id: string, value: boolean) => void
}): ReactElement {
  const { service, t, onClose, onAction, onToggleAutoStart } = props
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  if (!service) return <></>
  const meta = STATE_META[service.state]
  const running = service.state === 'running' || service.state === 'external'
  const busy = BUSY_STATES.includes(service.state)
  const rows: ReadonlyArray<{ label: ServiceKey; value: string }> = [
    { label: 'address', value: service.address },
    { label: 'runtime', value: service.version },
    { label: 'installState', value: service.state === 'missing' ? text(t, 'zh', 'notInstalled') : text(t, 'zh', 'installed') },
    { label: 'health', value: service.healthMessage },
    { label: 'workDir', value: service.workDir },
    { label: 'logs', value: service.logPath },
  ]
  return (
    <div
      style={backdropStyle}
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <aside style={drawerStyle} role="dialog" aria-modal="true" aria-label={text(t, 'zh', 'drawerLabel')}>
        <header style={drawerHeaderStyle}>
          <div>
            <span style={tagStyle(meta.tone)}>{text(t, 'zh', meta.label)}</span>
            <h2 style={drawerTitleStyle}>{service.name}</h2>
          </div>
          <button type="button" style={closeButtonStyle} aria-label={text(t, 'zh', 'close')} onClick={onClose}>×</button>
        </header>
        <table style={tableStyle}>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}>
                <th style={thStyle}>{text(t, 'zh', row.label)}</th>
                <td style={tdStyle}>{row.value || text(t, 'zh', 'emptyValue')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <label style={autoStartStyle}>
          <input
            type="checkbox"
            checked={service.autoStart}
            disabled={busy}
            onChange={(event) => { onToggleAutoStart(service.id, event.target.checked) }}
          />
          {text(t, 'zh', 'autoStart')}
        </label>
        <div style={drawerActionsStyle}>
          {running
            ? (
              <button type="button" style={drawerPrimaryStyle} onClick={() => { onAction(service.id, 'open') }}>
                {text(t, 'zh', 'open')}
              </button>
            )
            : (
              <button type="button" style={drawerPrimaryStyle} disabled={busy} onClick={() => { onAction(service.id, 'start') }}>
                {text(t, 'zh', 'start')}
              </button>
            )}
          {running
            ? (
              <button type="button" style={outlineButtonStyle(false)} disabled={busy} onClick={() => { onAction(service.id, 'stop') }}>
                {text(t, 'zh', 'stop')}
              </button>
            )
            : null}
          <button type="button" style={outlineButtonStyle(false)} disabled={busy} onClick={() => { onAction(service.id, 'restart') }}>
            {text(t, 'zh', 'restart')}
          </button>
          <button type="button" style={outlineButtonStyle(false)} disabled={busy} onClick={() => { onAction(service.id, 'openDir') }}>
            {text(t, 'zh', 'openDir')}
          </button>
          {confirmingRemove
            ? (
              <span style={confirmStyle}>
                {text(t, 'zh', 'removeConfirm', { name: service.name })}
                <button type="button" style={{ ...outlineButtonStyle(true), height: 24 }} onClick={() => { setConfirmingRemove(false) }}>
                  {text(t, 'zh', 'cancel')}
                </button>
                <button
                  type="button"
                  style={{ ...outlineButtonStyle(true), height: 24, background: 'var(--dsw-alias-state-error-primary,#d92d20)', color: '#fff' }}
                  onClick={() => { setConfirmingRemove(false); onAction(service.id, 'remove') }}
                >
                  {text(t, 'zh', 'confirmRemove')}
                </button>
              </span>
            )
            : (
              <button
                type="button"
                style={{ ...outlineButtonStyle(true), marginLeft: 'auto' }}
                disabled={busy}
                onClick={() => { setConfirmingRemove(true) }}
              >
                {text(t, 'zh', 'remove')}
              </button>
            )}
        </div>
      </aside>
    </div>
  )
}
