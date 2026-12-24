/**
 * 「本地算力」的三张卡片：本机诊断、Docker 运行时、ComfyUI 自定义节点。
 *
 * 参照 AIPDD 桌面端 `pages/local-server/LocalServerPage.vue`（Docker 镜像区、
 * 容器日志弹窗）、`pages/capability/CapabilityDetailPanel.vue`（Custom Nodes 小节、
 * Docker 镜像小节）与 `CapabilityCenterPage.css` 的设计语言：白底卡片、#edf0f5 边框、
 * 8px 圆角、`0 12px 30px rgba(20,30,50,.06)` 阴影、15px/650 标题、#667085 12px 灰字。
 *
 * 只依赖 react：组件是纯展示，数据与动作全部由宿主通过 props 传入；
 * 文案放在本文件的 DIAGNOSTICS_CARDS_ZH / DIAGNOSTICS_CARDS_EN 字典里，不改 locales.ts。
 */
import { useState, type CSSProperties, type ReactElement } from 'react'

/** 卡片共用的翻译函数签名：与宿主 Translate 兼容，不认识本文件的键时回退本地字典。 */
export type CardTranslate = (key: string, params?: Record<string, unknown>) => string

/** 端口占用的一行：监听地址、端口与占用进程。 */
export interface PortUsageRow {
  /** 端口号。 */
  readonly port: number
  /** 占用进程；读不到时为 null。 */
  readonly pid: number | null
  /** 监听地址，如 127.0.0.1:11434。 */
  readonly address: string
}

/** 数据目录的存储占用。 */
export interface StorageUsage {
  /** 数据目录的绝对路径。 */
  readonly path: string
  /** 已占用字节数。 */
  readonly bytes: number
  /** 文件数量。 */
  readonly files: number
}

/** Docker 环境概况：不可用时带原因。 */
export interface DockerInfoModel {
  /** Docker 是否可用。 */
  readonly available: boolean
  /** 服务端版本号；可用时才可能提供。 */
  readonly version?: string
  /** 不可用的原因（原始命令错误摘要）。 */
  readonly reason?: string
}

/** 容器或镜像的一行。 */
export interface DockerRowModel {
  /** 短 id，作为列表 key。 */
  readonly id: string
  /** 容器名或镜像名。 */
  readonly name: string
  /** 状态：容器的 `Up 3 hours` / `Exited (0)`，镜像的大小文本。 */
  readonly status: string
}

/** 节点安装表单的取值。 */
export interface NodeFormValue {
  /** 仓库地址（https）。 */
  readonly repoUrl: string
  /** 节点目录名。 */
  readonly name: string
}

const zhText = {
  diagTitle: '本机诊断',
  diagPorts: '端口占用',
  diagNoPorts: '受关注端口（11434 / 8188 / 8190）均未被占用。',
  diagStorage: '插件数据目录',
  diagStoragePath: '路径',
  diagStorageSize: '占用',
  diagStorageFiles: '文件数',
  diagFiles: '{count} 个文件',
  diagLogs: '系统日志',
  diagNoLogs: '暂无日志。',
  diagClear: '清理缓存',
  refresh: '刷新',
  dockerTitle: 'Docker 运行时',
  dockerUnavailable: '未安装或未启动 Docker。',
  dockerVersion: '版本',
  dockerContainers: '容器',
  dockerImages: '镜像',
  dockerEmpty: '无',
  online: '在线',
  offline: '未运行',
  start: '启动',
  stop: '停止',
  nodeTitle: 'ComfyUI 自定义节点',
  nodeDir: '安装目录',
  nodeDirMissing: '尚未配置 ComfyUI 安装目录，无法安装节点（请在「算力配置」中先配置 ComfyUI）。',
  nodeRepo: '仓库地址（https）',
  nodeName: '节点目录名',
  nodeInstall: '安装',
  nodeRemove: '移除',
  nodeInstalling: '安装中…',
  nodeAdd: '安装节点',
  nodeCollapse: '收起',
  nodeSimpleHint: '安装第三方 ComfyUI 节点扩展，安装后重启 ComfyUI 生效。',
  nodeRemoving: '移除中…',
} as const

/** 本地字典的键集合：中英文案一一对应。 */
type CardKey = keyof typeof zhText

const enText: Record<CardKey, string> = {
  diagTitle: 'Machine diagnostics',
  diagPorts: 'Port usage',
  diagNoPorts: 'None of the watched ports (11434 / 8188 / 8190) is in use.',
  diagStorage: 'Plugin data directory',
  diagStoragePath: 'Path',
  diagStorageSize: 'Used',
  diagStorageFiles: 'Files',
  diagFiles: '{count} files',
  diagLogs: 'System log',
  diagNoLogs: 'No log yet.',
  diagClear: 'Clear cache',
  refresh: 'Refresh',
  dockerTitle: 'Docker runtime',
  dockerUnavailable: 'Docker is not installed or not running.',
  dockerVersion: 'Version',
  dockerContainers: 'Containers',
  dockerImages: 'Images',
  dockerEmpty: 'None',
  online: 'Online',
  offline: 'Not running',
  start: 'Start',
  stop: 'Stop',
  nodeTitle: 'ComfyUI custom nodes',
  nodeDir: 'Install directory',
  nodeDirMissing: 'No ComfyUI install directory configured; configure ComfyUI under "Compute setup" first.',
  nodeRepo: 'Repository URL (https)',
  nodeName: 'Node directory name',
  nodeInstall: 'Install',
  nodeRemove: 'Remove',
  nodeInstalling: 'Installing…',
  nodeAdd: 'Install node',
  nodeCollapse: 'Collapse',
  nodeSimpleHint: 'Install third-party ComfyUI node extensions; restart ComfyUI afterwards.',
  nodeRemoving: 'Removing…',
}

/** 三张卡片的中英文字典；不改宿主的 locales 文件。 */
export const diagnosticsCardsLocale: { zh: Record<CardKey, string>; en: Record<CardKey, string> } = {
  zh: zhText,
  en: enText,
}

/**
 * 取本地文案：先问宿主，宿主不认识该键时回退中文，再回退键名。
 * @param t - 宿主翻译函数。
 * @param key - 字典键。
 * @param params - 占位符取值。
 * @returns 文案。
 */
function text(t: CardTranslate, key: CardKey, params?: Record<string, unknown>): string {
  const fromHost = t(key, params)
  const template = fromHost && fromHost !== key ? fromHost : zhText[key] ?? key
  if (!params) return template
  return Object.entries(params).reduce(
    (acc, [name, value]) => acc.split(`{${name}}`).join(String(value)),
    template,
  )
}

/** 字节数转成带单位的人类可读文本。 */
function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** 徽标语气：成功、危险（异常）、警告、中性。 */
type Tone = 'success' | 'danger' | 'warning' | 'default'

/** 语气色对应的文字色、底色与边框（AIPDD 兜底色，DSH 变量优先）。 */
const TONE_COLORS: Record<Tone, { fg: string; bg: string; border: string }> = {
  success: { fg: 'var(--dsw-alias-state-success-primary,#067647)', bg: '#ecfdf3', border: '#abefc6' },
  danger: { fg: 'var(--dsw-alias-state-error-primary,#b42318)', bg: '#fff1f3', border: '#fecdca' },
  warning: { fg: 'var(--dsw-alias-state-warn-primary,#b45309)', bg: '#fffbeb', border: '#fedf89' },
  default: { fg: 'var(--dsw-alias-label-tertiary,#667085)', bg: '#f2f4f7', border: '#e4e7ec' },
}

const cardStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
  padding: 16,
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
  border: '1px solid var(--dsw-alias-border-l1,#edf0f5)',
  borderRadius: 8,
  boxShadow: '0 12px 30px rgba(20,30,50,.06)',
}

const headRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  flexWrap: 'wrap',
  minWidth: 0,
}

const titleStyle: CSSProperties = {
  margin: 0,
  color: 'var(--dsw-alias-label-primary,#18202f)',
  fontSize: 15,
  fontWeight: 650,
  lineHeight: '22px',
}

const mutedStyle: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary,#667085)',
  fontSize: 12,
  lineHeight: '18px',
}

const monoStyle: CSSProperties = {
  fontFamily: '"Cascadia Mono", Consolas, monospace',
}

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  flexWrap: 'wrap',
  minWidth: 0,
}

const listRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
  padding: '7px 10px',
  background: 'var(--dsw-alias-bg-layer-3,#f8fafc)',
  border: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
  borderRadius: 8,
  fontSize: 13,
}

const factBoxStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
  minWidth: 0,
  padding: '7px 10px',
  background: 'var(--dsw-alias-bg-layer-3,#f8fafc)',
  border: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
  borderRadius: 8,
}

const factLabelStyle: CSSProperties = { ...mutedStyle, fontSize: 11 }

const factValueStyle: CSSProperties = {
  overflow: 'hidden',
  color: 'var(--dsw-alias-label-primary,#18202f)',
  fontSize: 13,
  lineHeight: '18px',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const logStyle: CSSProperties = {
  boxSizing: 'border-box',
  maxHeight: 180,
  margin: 0,
  padding: 10,
  overflow: 'auto',
  background: 'var(--dsw-alias-bg-layer-3,#f8fafc)',
  border: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
  borderRadius: 8,
  color: 'var(--dsw-alias-label-secondary,#344054)',
  fontFamily: '"Cascadia Mono", Consolas, monospace',
  fontSize: 11,
  lineHeight: 1.6,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
}

const buttonStyle: CSSProperties = {
  flex: '0 0 auto',
  padding: '4px 12px',
  border: '1px solid var(--dsw-alias-border-l2,#d0d5dd)',
  borderRadius: 6,
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
  color: 'var(--dsw-alias-label-primary,#344054)',
  fontSize: 12,
  fontWeight: 600,
  fontFamily: 'inherit',
  cursor: 'pointer',
}

const disabledButtonStyle: CSSProperties = { ...buttonStyle, cursor: 'not-allowed', opacity: 0.55 }

const inputStyle: CSSProperties = {
  flex: '1 1 160px',
  minWidth: 140,
  boxSizing: 'border-box',
  padding: '5px 10px',
  border: '1px solid var(--dsw-alias-border-l2,#d0d5dd)',
  borderRadius: 6,
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
  color: 'inherit',
  font: 'inherit',
  fontSize: 12,
}

const warningStyle: CSSProperties = {
  margin: 0,
  padding: '8px 10px',
  color: 'var(--dsw-alias-state-warn-primary,#b45309)',
  background: 'var(--dsw-alias-state-warn-bg,#fffbeb)',
  border: '1px solid var(--dsw-alias-state-warn-border,#fedf89)',
  borderRadius: 6,
  fontSize: 12,
  lineHeight: '18px',
}
void warningStyle

/** 带语气的徽标，对应 AIPDD 的 `t-tag variant="light"`。 */
function Tag({ tone = 'default', children }: { tone?: Tone; children: string }): ReactElement {
  const colors = TONE_COLORS[tone]
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        flex: '0 0 auto',
        height: 22,
        padding: '0 8px',
        border: `1px solid ${colors.border}`,
        borderRadius: 4,
        background: colors.bg,
        color: colors.fg,
        fontSize: 12,
        fontWeight: 600,
        lineHeight: '20px',
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  )
}

/** 容器状态语气：运行中用成功色，已退出用中性色，其余用警告色。 */
function containerTone(status: string): Tone {
  if (/up/i.test(status) && !/exited/i.test(status)) return 'success'
  if (/exited|created/i.test(status)) return 'default'
  return 'warning'
}

/** 容器是否在运行：与 AIPDD 的启停按钮派生一致。 */
function containerRunning(status: string): boolean {
  return /up/i.test(status) && !/exited/i.test(status)
}

/**
 * 本机诊断卡：端口占用行（地址 · PID）、数据目录（路径 · 大小 · 文件数）与系统日志尾部。
 *
 * @param props.ports - 受关注端口的占用列表；空数组显示「均未被占用」。
 * @param props.storage - 数据目录占用；null 表示尚未读取。
 * @param props.logs - 日志行；只显示尾部 10 行。
 * @param props.busy - 是否有动作进行中；进行中禁用刷新与清理按钮。
 * @param props.onRefresh - 重新拉取端口、存储与日志。
 * @param props.onClearCache - 清理数据目录下的缓存。
 * @param props.t - 宿主翻译函数。
 * @returns 诊断卡片。
 */
export function DiagnosticsCard(props: {
  ports: readonly PortUsageRow[]
  storage: StorageUsage | null
  logs: readonly string[]
  busy: boolean
  onRefresh: () => void
  onClearCache: () => void
  t: CardTranslate
}): ReactElement {
  const { ports, storage, logs, busy, onRefresh, onClearCache, t } = props
  const tail = logs.slice(-10)
  return (
    <section style={cardStyle} aria-label={text(t, 'diagTitle')}>
      <div style={headRowStyle}>
        <h3 style={titleStyle}>{text(t, 'diagTitle')}</h3>
        <button type="button" style={busy ? disabledButtonStyle : buttonStyle} disabled={busy} onClick={onRefresh}>
          {text(t, 'refresh')}
        </button>
      </div>

      <div style={mutedStyle}>{text(t, 'diagPorts')}</div>
      {ports.length === 0
        ? <div style={mutedStyle}>{text(t, 'diagNoPorts')}</div>
        : ports.map(port => (
          <div style={{ ...listRowStyle, ...monoStyle, fontSize: 12 }} key={`${port.port}-${port.pid ?? 'x'}`}>
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {port.address}
            </span>
            <span style={{ ...mutedStyle, ...monoStyle }}>· PID {port.pid ?? '—'}</span>
          </div>
        ))}

      <div style={mutedStyle}>{text(t, 'diagStorage')}</div>
      {storage ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
          <div style={factBoxStyle}>
            <span style={factLabelStyle}>{text(t, 'diagStoragePath')}</span>
            <span style={{ ...factValueStyle, ...monoStyle }} title={storage.path}>{storage.path}</span>
          </div>
          <div style={factBoxStyle}>
            <span style={factLabelStyle}>{text(t, 'diagStorageSize')}</span>
            <span style={factValueStyle}>{formatSize(storage.bytes)}</span>
          </div>
          <div style={factBoxStyle}>
            <span style={factLabelStyle}>{text(t, 'diagStorageFiles')}</span>
            <span style={factValueStyle}>{text(t, 'diagFiles', { count: storage.files })}</span>
          </div>
        </div>
      ) : <div style={mutedStyle}>—</div>}

      <div style={rowStyle}>
        <button type="button" style={busy ? disabledButtonStyle : buttonStyle} disabled={busy} onClick={onClearCache}>
          {text(t, 'diagClear')}
        </button>
      </div>

      <div style={mutedStyle}>{text(t, 'diagLogs')}</div>
      {tail.length === 0
        ? <div style={mutedStyle}>{text(t, 'diagNoLogs')}</div>
        : <pre style={logStyle}>{tail.join('\n')}</pre>}
    </section>
  )
}

/**
 * Docker 运行时卡：不可用时只显示提示；可用时列出容器（带状态徽标与启停）与镜像。
 *
 * @param props.info - Docker 概况；null 表示尚未读取。
 * @param props.containers - 容器行（含已停止）。
 * @param props.images - 镜像行。
 * @param props.busy - 是否有动作进行中；进行中禁用启停。
 * @param props.onControl - 启停容器：id 为容器名，op 为 start / stop。
 * @param props.t - 宿主翻译函数。
 * @returns Docker 卡片。
 */
export function DockerCard(props: {
  info: DockerInfoModel | null
  containers: readonly DockerRowModel[]
  images: readonly DockerRowModel[]
  busy: boolean
  onControl: (id: string, op: 'start' | 'stop') => void
  t: CardTranslate
}): ReactElement {
  const { info, containers, images, busy, onControl, t } = props
  const available = info?.available === true
  return (
    <section style={cardStyle} aria-label={text(t, 'dockerTitle')}>
      <div style={headRowStyle}>
        <h3 style={titleStyle}>{text(t, 'dockerTitle')}</h3>
        {info ? <Tag tone={available ? 'success' : 'danger'}>{available ? info.version ?? text(t, 'online') : text(t, 'offline')}</Tag> : null}
      </div>

      {info && !available ? (
        <>
          <div style={mutedStyle}>{text(t, 'dockerUnavailable')}</div>
          {info.reason ? <pre style={{ ...logStyle, maxHeight: 96 }}>{info.reason}</pre> : null}
        </>
      ) : null}

      {available ? (
        <>
          <div style={mutedStyle}>{text(t, 'dockerContainers')}</div>
          {containers.length === 0 ? <div style={mutedStyle}>{text(t, 'dockerEmpty')}</div> : null}
          {containers.map(container => {
            const running = containerRunning(container.status)
            return (
              <div style={listRowStyle} key={container.id}>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  <strong style={{ color: 'var(--dsw-alias-label-primary,#18202f)', fontSize: 13 }}>{container.name}</strong>
                  <span style={{ ...mutedStyle, ...monoStyle, marginLeft: 6 }}>{container.status}</span>
                </span>
                <Tag tone={containerTone(container.status)}>{container.status.split(' ')[0] ?? container.status}</Tag>
                <button
                  type="button"
                  style={busy ? disabledButtonStyle : buttonStyle}
                  disabled={busy}
                  onClick={() => { onControl(container.name, running ? 'stop' : 'start') }}
                >
                  {running ? text(t, 'stop') : text(t, 'start')}
                </button>
              </div>
            )
          })}

          <div style={mutedStyle}>{text(t, 'dockerImages')}</div>
          {images.length === 0 ? <div style={mutedStyle}>{text(t, 'dockerEmpty')}</div> : null}
          {images.map(image => (
            <div style={listRowStyle} key={image.id}>
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {image.name}
              </span>
              <span style={{ ...mutedStyle, ...monoStyle }}>{image.status}</span>
            </div>
          ))}
        </>
      ) : null}
    </section>
  )
}

/**
 * ComfyUI 自定义节点卡：安装目录事实格、仓库地址与节点名输入、安装与移除按钮。
 *
 * `form` 是表单初值；组件内部持有编辑状态，提交时回调 trim 后的取值。
 *
 * @param props.comfyuiDir - ComfyUI 安装目录；空串表示未配置，安装被禁用。
 * @param props.form - 表单初值（仓库地址与节点目录名）。
 * @param props.busy - 是否有动作进行中；进行中禁用两个按钮。
 * @param props.onInstall - 提交安装：仓库地址与节点名。
 * @param props.onRemove - 按节点目录名移除。
 * @param props.t - 宿主翻译函数。
 * @returns 自定义节点卡片。
 */
export function CustomNodesCard(props: {
  comfyuiDir: string
  form: NodeFormValue
  busy: boolean
  /** 嵌入其它卡片时去掉外层边框、阴影与内边距。 */
  embedded?: boolean
  onInstall: (value: NodeFormValue) => void
  onRemove: (name: string) => void
  t: CardTranslate
}): ReactElement {
  const { comfyuiDir, form, busy, embedded = false, onInstall, onRemove, t } = props
  const [expanded, setExpanded] = useState(false)
  const [repoUrl, setRepoUrl] = useState(form.repoUrl)
  const [name, setName] = useState(form.name)
  const trimmedRepo = repoUrl.trim()
  const trimmedName = name.trim()
  const canInstall = comfyuiDir !== '' && trimmedRepo !== '' && trimmedName !== '' && !busy
  const canRemove = trimmedName !== '' && !busy
  return (
    <section style={embedded ? { ...cardStyle, padding: 0, border: 'none', boxShadow: 'none', background: 'transparent' } : cardStyle} aria-label={text(t, 'nodeTitle')}>
      <div style={headRowStyle}>
        <h3 style={titleStyle}>{text(t, 'nodeTitle')}</h3>
        <button
          type="button"
          style={buttonStyle}
          aria-expanded={expanded}
          onClick={() => { setExpanded(value => !value) }}
        >{expanded ? text(t, 'nodeCollapse') : text(t, 'nodeAdd')}</button>
      </div>
      <p style={{ margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#667085)' }}>
        {comfyuiDir ? text(t, 'nodeSimpleHint') : text(t, 'nodeDirMissing')}
      </p>
      {!expanded ? null : (
        <>
          <div style={factBoxStyle}>
            <span style={factLabelStyle}>{text(t, 'nodeDir')}</span>
            <span style={{ ...factValueStyle, ...monoStyle }} title={comfyuiDir}>{comfyuiDir || '—'}</span>
          </div>
          <div style={rowStyle}>
            <input
              style={inputStyle}
              value={repoUrl}
              placeholder={text(t, 'nodeRepo')}
              aria-label={text(t, 'nodeRepo')}
              onChange={(event) => { setRepoUrl(event.target.value) }}
            />
            <input
              style={{ ...inputStyle, flex: '0 1 180px' }}
              value={name}
              placeholder={text(t, 'nodeName')}
              aria-label={text(t, 'nodeName')}
              onChange={(event) => { setName(event.target.value) }}
            />
            <button
              type="button"
              style={canInstall ? buttonStyle : disabledButtonStyle}
              disabled={!canInstall}
              onClick={() => { onInstall({ repoUrl: trimmedRepo, name: trimmedName }) }}
            >
              {busy ? text(t, 'nodeInstalling') : text(t, 'nodeInstall')}
            </button>
            <button
              type="button"
              style={canRemove ? { ...buttonStyle, border: '1px solid #fecdca', color: 'var(--dsw-alias-state-error-primary,#b42318)' } : disabledButtonStyle}
              disabled={!canRemove}
              onClick={() => { onRemove(trimmedName) }}
            >
              {busy ? text(t, 'nodeRemoving') : text(t, 'nodeRemove')}
            </button>
          </div>
        </>
      )}
    </section>
  )
}
