/**
 * AIPDD「接单面板」的 DSH 复刻：设备名称、最近心跳、本机接单状态三项事实格，
 * 以及设备分、信誉分两张分数卡。
 *
 * 只依赖 react；视觉全部用内联样式（DSH 主题变量 + AIPDD 兜底色），
 * 深浅色由宿主主题变量负责。
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactElement, type RefObject } from 'react'

/** 面板对外契约：数据、状态与回调都由宿主传入。 */
export interface AcceptancePanelProps {
  /** 宿主的翻译函数；不认识本文件的键时回退到本地字典。 */
  t: (key: string, params?: Record<string, unknown>) => string
  /** 设备名称；空值显示 '-'。 */
  deviceName: string
  /** 已格式化的最近心跳时间，未知时为 '-'。 */
  lastHeartbeat: string
  /** 心跳确认结果：正常、确认中（⟳ 旋转）、失败（红色文案 + 重试）。 */
  heartbeatState: 'ok' | 'confirming' | 'failed'
  /** 接单会话阶段：closed | key-ready | registered | session-up | accepting | failed。 */
  sessionPhase: string
  /** 会话异常原因；非空时显示在状态行下方。 */
  sessionReason: string
  /** 接单总闸当前值。 */
  accepting: boolean
  /** 总闸切换是否进行中；进行中时开关禁用。 */
  acceptingBusy: boolean
  /** 设备分；null 表示暂无数据。 */
  deviceScore: number | null
  /** 信誉分；null 表示暂无数据。 */
  reputationScore: number | null
  /** 设备分卡的补充说明（11px meta 行）；省略或空串不渲染。 */
  deviceScoreMeta?: string
  /** 信誉分卡的补充说明（11px meta 行）；省略或空串不渲染。 */
  reputationScoreMeta?: string
  /** 用户拨动总闸时回调目标值。 */
  onToggleAccepting: (next: boolean) => void
  /** 点击刷新/重试时回调。 */
  onRefresh: () => void
  /** 刷新是否进行中；进行中时刷新按钮禁用。 */
  refreshBusy: boolean
}

const zhText = {
  title: '能力控制面板',
  deviceName: '设备名称',
  lastHeartbeat: '最近心跳',
  session: '本机接单状态',
  sessionError: '接单状态异常',
  acceptanceSwitch: '开启共享算力接单',
  retry: '重试',
  refreshAcceptance: '刷新能力',
  confirmingLatestState: '正在确认最新状态…',
  confirmationFailed: '确认失败 · 保留当前状态',
  confirmationFailedAt: '确认失败 · 状态截至 {time}',
  switchBusyReason: '正在同步接单状态，请稍候',
  sessionRunning: '运行中',
  sessionStopped: '未启动',
  sessionPending: '状态确认中',
  sessionStarting: '会话启动中',
  sessionStartingWaitingCloud: '等待云端确认',
  sessionConnecting: '正在连接',
  sessionReconnecting: '正在重连',
  sessionFailed: '启动失败',
  deviceScore: '设备分',
  reputationScore: '信誉分',
  deviceScoreExplainTitle: '设备分公式',
  deviceScoreExplain: '设备分 = 心跳新鲜度(0-30) + 可靠性(0-40) + 接单(0-15) + 在线(0-15)，满分 100',
  deviceScoreFormulaItem1: '心跳新鲜度(0-30)：心跳有效且 ≤ 60s 得 30，≤ 300s 得 22，≤ 900s 得 10，否则 0',
  deviceScoreFormulaItem2: '执行可靠性(0-40)：成功数 × 40 ÷ 总次数 − 扣分(失败 × 2 + 超时 × 3 + 校验失败 × 5)，无记录默认 25',
  deviceScoreFormulaItem3: '接单加分(0-15)：已开启接单可得 15 分',
  deviceScoreFormulaItem4: '在线加分(0-15)：设备在线可得 15 分',
  reputationScoreExplainTitle: '信誉分公式',
  reputationScoreExplain: '信誉分 = 100（初始）+ 累计事件变化，范围 0-100',
  reputationScoreFormulaItem1: '事件计分：成功 +1，失败 −2，超时 −3，校验失败 −5，投诉 −4',
  reputationScoreFormulaItem2: '信誉 ≥ 60 收益即时发放，< 60 收益延迟 24 小时',
  scoreHelp: '查看{label}说明',
} as const

/** 本地字典的键集合：中英文案必须一一对应。 */
type AcceptanceKey = keyof typeof zhText

const enText: Record<AcceptanceKey, string> = {
  title: 'Capability Control Panel',
  deviceName: 'Device Name',
  lastHeartbeat: 'Latest Heartbeat',
  session: 'Local Acceptance Status',
  sessionError: 'Acceptance Status Error',
  acceptanceSwitch: 'Enable shared compute accepting',
  retry: 'Retry',
  refreshAcceptance: 'Refresh Capabilities',
  confirmingLatestState: 'Confirming latest status…',
  confirmationFailed: 'Confirmation failed · Keeping current status',
  confirmationFailedAt: 'Confirmation failed · Status as of {time}',
  switchBusyReason: 'Syncing acceptance state, please wait',
  sessionRunning: 'Running',
  sessionStopped: 'Stopped',
  sessionPending: 'Checking status',
  sessionStarting: 'Starting session',
  sessionStartingWaitingCloud: 'Waiting for cloud',
  sessionConnecting: 'Connecting',
  sessionReconnecting: 'Reconnecting',
  sessionFailed: 'Start failed',
  deviceScore: 'Device Score',
  reputationScore: 'Reputation Score',
  deviceScoreExplainTitle: 'Device Score Formula',
  deviceScoreExplain: 'Device Score = Freshness(0-30) + Reliability(0-40) + Accepting(0-15) + Online(0-15), max 100',
  deviceScoreFormulaItem1: 'Freshness(0-30): heartbeat valid & ≤ 60s → 30, ≤ 300s → 22, ≤ 900s → 10, else 0',
  deviceScoreFormulaItem2: 'Reliability(0-40): success × 40 ÷ total − penalty(fail × 2 + timeout × 3 + verify fail × 5), default 25 with no history',
  deviceScoreFormulaItem3: 'Accepting bonus(0-15): +15 when accepting orders',
  deviceScoreFormulaItem4: 'Online bonus(0-15): +15 when device is online',
  reputationScoreExplainTitle: 'Reputation Score Formula',
  reputationScoreExplain: 'Reputation Score = 100 (initial) + cumulative events, range 0-100',
  reputationScoreFormulaItem1: 'Event scoring: success +1, fail −2, timeout −3, verify fail −5, complaint −4',
  reputationScoreFormulaItem2: 'Reputation ≥ 60 instant reward release, < 60 reward delayed 24 hours',
  scoreHelp: 'Show {label} explanation',
}

/** 面板内使用的中英文字典；不修改宿主的 locales 文件。 */
export const acceptanceLocale: { zh: Record<AcceptanceKey, string>; en: Record<AcceptanceKey, string> } = {
  zh: zhText,
  en: enText,
}

/**
 * 按语言取本地文案，并替换 `{name}` 占位符。
 * @param lang - 语言：`zh` 或 `en`。
 * @param key - 字典键。
 * @param params - 占位符取值。
 * @returns 已替换占位符的文案；未知键原样返回。
 */
export function acceptanceText(lang: 'zh' | 'en', key: string, params?: Record<string, unknown>): string {
  const table: Record<string, string> = acceptanceLocale[lang]
  const template = table[key] ?? key
  if (!params) return template
  return Object.entries(params).reduce(
    (acc, [name, value]) => acc.split(`{${name}}`).join(String(value)),
    template,
  )
}

/** 会话阶段到文案键的映射：覆盖运行中、未启动、确认中、启动中、等待云端、连接、重连、失败。 */
const SESSION_PHASE_KEYS: Record<string, AcceptanceKey> = {
  'closed': 'sessionStopped',
  'stopped': 'sessionStopped',
  'key-ready': 'sessionPending',
  'pending': 'sessionPending',
  'registered': 'sessionConnecting',
  'connecting': 'sessionConnecting',
  'starting': 'sessionStarting',
  'starting-waiting-cloud': 'sessionStartingWaitingCloud',
  'reconnecting': 'sessionReconnecting',
  'session-up': 'sessionRunning',
  'accepting': 'sessionRunning',
  'running': 'sessionRunning',
  'failed': 'sessionFailed',
}

/** 事实格与分数卡的固定高度（与参考设计一致）。 */
const CARD_HEIGHT = 64
/** 分数卡「?」帮助图标尺寸。 */
const HELP_SIZE = 18

const panelStyle: CSSProperties = {
  display: 'flex',
  boxSizing: 'border-box',
  flexDirection: 'column',
  gap: 10,
  padding: 14,
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
  border: '1px solid var(--dsw-alias-border-l1,#edf0f5)',
  borderRadius: 8,
  boxShadow: '0 12px 30px rgba(20, 30, 50, 0.06)',
  minWidth: 0,
}

const titleStyle: CSSProperties = {
  margin: 0,
  color: 'var(--dsw-alias-label-primary,#111827)',
  fontSize: 18,
  fontWeight: 780,
  lineHeight: '24px',
}

const factsStyle: CSSProperties = { display: 'grid', alignItems: 'stretch', gap: 10, minWidth: 0 }

const factsCell: CSSProperties = {
  display: 'flex',
  boxSizing: 'border-box',
  flexDirection: 'column',
  justifyContent: 'flex-start',
  minWidth: 0,
  height: CARD_HEIGHT,
  minHeight: CARD_HEIGHT,
  padding: '7px 10px',
  overflow: 'hidden',
  background: 'var(--dsw-alias-bg-layer-3,#f8fafc)',
  border: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
  borderRadius: 8,
}

const cellLabel: CSSProperties = {
  display: 'block',
  color: 'var(--dsw-alias-label-tertiary,#667085)',
  fontSize: 12,
  lineHeight: '16px',
}

const cellValue: CSSProperties = {
  display: 'block',
  marginTop: 5,
  overflow: 'hidden',
  color: 'var(--dsw-alias-label-primary,#18202f)',
  fontSize: 13,
  lineHeight: '18px',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis',
}

const cardTop: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 8,
  minWidth: 0,
}

const textButton: CSSProperties = {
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

const sessionStateRow: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 10,
  marginTop: 2,
  minWidth: 0,
}

const switchControl: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 8,
  color: 'var(--dsw-alias-label-tertiary,#667085)',
  fontSize: 12,
  fontWeight: 700,
  whiteSpace: 'nowrap',
  flex: '0 0 auto',
}

const switchLabel: CSSProperties = { lineHeight: '16px' }

const switchInput: CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  margin: 0,
  opacity: 0,
  cursor: 'inherit',
}

/** 接单开关的轨道尺寸：与参考实现的 t-switch 默认尺寸（40×20，圆点 16）一致。 */
const SWITCH_WIDTH = 40
const SWITCH_HEIGHT = 20
const SWITCH_KNOB = 16

const scoreValue: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: 4,
  marginTop: 4,
  color: 'var(--dsw-alias-label-primary,#101828)',
  fontSize: 22,
  fontWeight: 760,
  lineHeight: '26px',
  whiteSpace: 'nowrap',
}

const scoreSuffix: CSSProperties = {
  color: 'var(--dsw-alias-label-tertiary,#98a2b3)',
  fontStyle: 'normal',
  fontSize: 12,
  fontWeight: 600,
}

/** 分数卡底部的补充说明行（与参考设计的 11px meta 行一致）。 */
const scoreMeta: CSSProperties = {
  margin: 0,
  overflow: 'hidden',
  color: 'var(--dsw-alias-label-tertiary,#667085)',
  fontSize: 11,
  lineHeight: '15px',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis',
}

const tooltipStyle: CSSProperties = {
  position: 'absolute',
  top: 'calc(100% + 6px)',
  right: 0,
  zIndex: 20,
  width: 320,
  boxSizing: 'border-box',
  padding: '10px 12px',
  background: 'var(--dsw-alias-bg-layer-2,#fff)',
  border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)',
  borderRadius: 8,
  boxShadow: '0 12px 30px rgba(20, 30, 50, 0.16)',
  color: 'var(--dsw-alias-label-primary,#1f2937)',
  whiteSpace: 'normal',
  textAlign: 'left',
  fontWeight: 400,
}

const formulaSummary: CSSProperties = {
  margin: '6px 0 0',
  color: 'var(--dsw-alias-label-primary,#1f2937)',
  fontWeight: 650,
  fontSize: 13,
  lineHeight: '22px',
}

const formulaList: CSSProperties = {
  margin: '8px 0 0',
  padding: '0 0 0 18px',
  listStyle: 'disc',
  color: 'var(--dsw-alias-label-tertiary,#667085)',
  fontSize: 12,
  lineHeight: '20px',
}

const spinKeyframes = '@keyframes acceptance-panel-spin{to{transform:rotate(360deg)}}'

/**
 * 按容器宽度决定事实格列数：宽屏 5 列，<1180 为 3 列，<820 为 2 列。
 * @param width - 容器像素宽度；null 或 0 表示尚未测得。
 * @returns 列数。
 */
function columnsForWidth(width: number | null): number {
  if (width === null || width <= 0) return 5
  if (width < 820) return 2
  if (width < 1180) return 3
  return 5
}

/**
 * 观察元素宽度（容器查询的等价实现）。
 * @param ref - 目标元素引用。
 * @returns 元素内容宽度；尚未测得时为 null。
 */
function useContainerWidth(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    setWidth(element.getBoundingClientRect().width)
    // 老浏览器或测试环境没有 ResizeObserver：保留首测宽度即可。
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) setWidth(entry.contentRect.width)
    })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [ref])
  return width
}

/**
 * 分数文案：null 或非有限数显示 '-'，否则四舍五入取整（与参考实现 formatScore 一致）。
 * @param value - 分数。
 * @returns 展示文本。
 */
function formatScore(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '-'
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(value)
}

/**
 * 分数后缀：无有效分数时不显示单位。
 * @param value - 分数。
 * @returns '/100' 或空串。
 */
function scoreSuffixOf(value: number | null): string {
  return value === null || !Number.isFinite(value) ? '' : '/100'
}

/** 分数卡的内部属性。 */
interface ScoreCardProps {
  /** 卡片种类，用于区分设备分与信誉分。 */
  kind: 'device' | 'reputation'
  /** 卡片标题。 */
  label: string
  /** 右上「?」的无障碍说明。 */
  helpLabel: string
  /** 分数；null 表示无数据。 */
  value: number | null
  /** 提示框标题。 */
  explainTitle: string
  /** 提示框摘要公式。 */
  explainSummary: string
  /** 提示框公式条目。 */
  explainItems: string[]
  /** 分数下方的补充说明；空串不渲染。 */
  meta?: string | undefined
}

/**
 * 一张分数卡：标题 + 「?」帮助图标 + 大号分数；hover/focus 时显示公式提示框。
 * @param props - 卡片属性。
 * @returns 分数卡元素。
 */
function ScoreCard(props: ScoreCardProps): ReactElement {
  const { kind, label, helpLabel, value, explainTitle, explainSummary, explainItems, meta } = props
  const [open, setOpen] = useState(false)
  const suffix = scoreSuffixOf(value)
  return (
    <div
      data-score-card={kind}
      style={{
        ...factsCell,
        overflow: 'visible',
        position: 'relative',
        justifyContent: 'space-between',
        gap: 4,
      }}
    >
      <div style={cardTop}>
        <span style={{ ...cellLabel, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
        <span style={{ position: 'relative', display: 'inline-flex', flex: '0 0 auto' }}>
          <span
            role="img"
            tabIndex={0}
            aria-label={helpLabel}
            onMouseEnter={() => { setOpen(true) }}
            onMouseLeave={() => { setOpen(false) }}
            onFocus={() => { setOpen(true) }}
            onBlur={() => { setOpen(false) }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: HELP_SIZE,
              height: HELP_SIZE,
              borderRadius: '50%',
              background: open ? 'rgba(152,162,179,0.32)' : 'rgba(152,162,179,0.18)',
              color: open ? 'var(--dsw-alias-label-secondary,#344054)' : 'var(--dsw-alias-label-tertiary,#667085)',
              fontSize: 11,
              fontWeight: 700,
              lineHeight: 1,
              cursor: 'help',
              userSelect: 'none',
              transition: 'background 0.15s, color 0.15s',
            }}
          >
            ?
          </span>
          {open
            ? (
              <div role="tooltip" style={tooltipStyle}>
                <strong style={{ display: 'block', fontSize: 13, lineHeight: '20px' }}>{explainTitle}</strong>
                <p style={formulaSummary}>{explainSummary}</p>
                <ul style={formulaList}>
                  {explainItems.map((item, index) => (
                    <li
                      key={item}
                      style={{ marginBottom: index === explainItems.length - 1 ? 0 : 4 }}
                    >{item}</li>
                  ))}
                </ul>
              </div>
            )
            : null}
        </span>
      </div>
      <strong style={scoreValue}>
        {formatScore(value)}
        {suffix ? <em style={scoreSuffix}>{suffix}</em> : null}
      </strong>
      {meta ? <p style={scoreMeta} title={meta}>{meta}</p> : null}
    </div>
  )
}

/**
 * 接单面板：事实格（设备、心跳、接单状态）+ 两张分数卡。
 * @param props - 面板数据、状态与回调。
 * @returns 面板元素。
 */
export function AcceptancePanel(props: AcceptancePanelProps): ReactElement {
  const {
    t, deviceName, lastHeartbeat, heartbeatState, sessionPhase, sessionReason,
    accepting, acceptingBusy, deviceScore, reputationScore,
    deviceScoreMeta, reputationScoreMeta,
    onToggleAccepting, onRefresh, refreshBusy,
  } = props
  const panelRef = useRef<HTMLElement | null>(null)
  const width = useContainerWidth(panelRef)

  /** 先问宿主，宿主不认识这个键时回退本地中文文案。 */
  const text = (key: AcceptanceKey, params?: Record<string, unknown>): string => {
    const fromHost = t(key, params)
    return fromHost && fromHost !== key ? fromHost : acceptanceText('zh', key, params)
  }

  const columns = columnsForWidth(width)
  const gridTemplateColumns = columns === 5
    ? 'repeat(3, minmax(156px, 1fr)) minmax(104px, 0.72fr) minmax(110px, 0.76fr)'
    : `repeat(${columns}, minmax(0, 1fr))`

  const nameText = deviceName.trim() || '-'
  /** 心跳格的文案：确认中显示进度提示，失败保留最近一次时间并标注。 */
  let heartbeatText = lastHeartbeat || '-'
  if (heartbeatState === 'confirming') {
    heartbeatText = text('confirmingLatestState')
  } else if (heartbeatState === 'failed') {
    heartbeatText = lastHeartbeat && lastHeartbeat !== '-'
      ? text('confirmationFailedAt', { time: lastHeartbeat })
      : text('confirmationFailed')
  }

  const sessionStatus = text(SESSION_PHASE_KEYS[sessionPhase] ?? 'sessionStopped')
  const switchDisabled = acceptingBusy
  const switchTitle = switchDisabled ? text('switchBusyReason') : text('acceptanceSwitch')

  return (
    <section ref={panelRef} style={panelStyle} aria-label={text('title')}>
      <style>{spinKeyframes}</style>
      <h1 style={titleStyle}>{text('title')}</h1>
      <div style={{ ...factsStyle, gridTemplateColumns }}>
        <div style={factsCell}>
          <span style={cellLabel}>{text('deviceName')}</span>
          <strong title={nameText} style={cellValue}>{nameText}</strong>
        </div>
        <div style={{ ...factsCell }}>
          <div style={cardTop}>
            <span style={{ ...cellLabel, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {text('lastHeartbeat')}
            </span>
            {heartbeatState === 'failed'
              ? (
                <button type="button" style={textButton} onClick={onRefresh} disabled={refreshBusy}>
                  {text('retry')}
                </button>
              )
              : null}
          </div>
          <strong
            title={heartbeatText}
            style={{
              ...cellValue,
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              color: heartbeatState === 'failed'
                ? 'var(--dsw-alias-state-error-primary,#b42318)'
                : heartbeatState === 'confirming'
                  ? 'var(--dsw-alias-state-warning-primary,#b54708)'
                  : cellValue.color,
            }}
          >
            {heartbeatState === 'confirming'
              ? <span aria-hidden="true" style={{ flex: '0 0 auto', animation: 'acceptance-panel-spin 1s linear infinite' }}>⟳</span>
              : null}
            <span style={{ minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{heartbeatText}</span>
          </strong>
        </div>
        <div style={factsCell}>
          <div style={cardTop}>
            <span style={{ ...cellLabel, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {text('session')}
            </span>
            {heartbeatState !== 'failed'
              ? (
                <button type="button" style={textButton} onClick={onRefresh} disabled={refreshBusy} aria-busy={refreshBusy}>
                  {refreshBusy
                    ? (
                      <>
                        <span aria-hidden="true" style={{ display: 'inline-block', animation: 'acceptance-panel-spin 1s linear infinite' }}>⟳</span>
                        {' '}
                        {text('refreshAcceptance')}
                      </>
                    )
                    : `⟳ ${text('refreshAcceptance')}`}
                </button>
              )
              : null}
          </div>
          <div style={sessionStateRow}>
            <strong style={{ ...cellValue, flex: '1 1 auto', marginTop: 0 }}>{sessionStatus}</strong>
            <div style={{ ...switchControl, cursor: switchDisabled ? 'help' : 'default' }} title={switchTitle}>
              <span style={switchLabel}>{text('acceptanceSwitch')}</span>
              <span style={{ position: 'relative', display: 'inline-flex', width: SWITCH_WIDTH, height: SWITCH_HEIGHT, flex: '0 0 auto' }}>
                <input
                  type="checkbox"
                  role="switch"
                  aria-checked={accepting}
                  aria-label={text('acceptanceSwitch')}
                  checked={accepting}
                  aria-busy={switchDisabled}
                  aria-disabled={switchDisabled}
                  onChange={(event) => { onToggleAccepting(event.target.checked) }}
                  style={{ ...switchInput, cursor: switchDisabled ? 'help' : 'pointer' }}
                />
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    inset: 0,
                    borderRadius: SWITCH_HEIGHT / 2,
                    background: accepting
                      ? 'var(--dsw-alias-state-success-primary,#22c55e)'
                      : 'var(--dsw-alias-border-l2,#d1d5db)',
                    opacity: switchDisabled ? 0.55 : 1,
                    transition: 'background 0.15s',
                  }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      top: (SWITCH_HEIGHT - SWITCH_KNOB) / 2,
                      left: accepting ? SWITCH_WIDTH - SWITCH_KNOB - 2 : 2,
                      width: SWITCH_KNOB,
                      height: SWITCH_KNOB,
                      borderRadius: '50%',
                      background: '#fff',
                      boxShadow: '0 1px 2px rgba(16,24,40,0.2)',
                      transition: 'left 0.15s',
                    }}
                  />
                </span>
              </span>
            </div>
          </div>
          {sessionReason.trim()
            ? (
              <span
                title={sessionReason}
                style={{
                  display: 'block',
                  marginTop: 3,
                  overflow: 'hidden',
                  color: 'var(--dsw-alias-state-error-primary,#b42318)',
                  fontSize: 11,
                  lineHeight: '15px',
                  whiteSpace: 'nowrap',
                  textOverflow: 'ellipsis',
                }}
              >
                {text('sessionError')}：{sessionReason}
              </span>
            )
            : null}
        </div>
        <ScoreCard
          kind="device"
          label={text('deviceScore')}
          helpLabel={text('scoreHelp', { label: text('deviceScore') })}
          value={deviceScore}
          explainTitle={text('deviceScoreExplainTitle')}
          explainSummary={text('deviceScoreExplain')}
          explainItems={[
            text('deviceScoreFormulaItem1'),
            text('deviceScoreFormulaItem2'),
            text('deviceScoreFormulaItem3'),
            text('deviceScoreFormulaItem4'),
          ]}
          meta={deviceScoreMeta}
        />
        <ScoreCard
          kind="reputation"
          label={text('reputationScore')}
          helpLabel={text('scoreHelp', { label: text('reputationScore') })}
          value={reputationScore}
          explainTitle={text('reputationScoreExplainTitle')}
          explainSummary={text('reputationScoreExplain')}
          explainItems={[
            text('reputationScoreFormulaItem1'),
            text('reputationScoreFormulaItem2'),
          ]}
          meta={reputationScoreMeta}
        />
      </div>
    </section>
  )
}
