/**
 * 「共享算力接单」面板：把随包 AIPDD CLI 的状态、能力、试单与接单
 * 集中在一个简洁区块里。执行、状态、日志与收益都由 CLI 负责，
 * 本组件只做展示与按钮转发，不重复计价或实现接单逻辑。
 */
import type { CSSProperties, ReactElement } from 'react'

/** CLI 能力目录的一行。 */
export interface AipddCliCapabilityView {
  capability: string
  taskType: string
  executor: string
  localReady: boolean
  localCode: string
  localMessage: string
  localMissing: string[]
  localPython: string
  localModel: string
  localDataDir: string
  trial: string
  trialId: string | null
}

/** CLI 状态（与主机服务 AipddCliStatus 对齐）。 */
export interface AipddCliView {
  available: boolean
  reason: string
  version: string
  platform: string
  loggedIn: boolean
  /** CLI 当前登录账号（掩码）。 */
  account: string
  /** CLI 已注册的设备 ID。 */
  deviceId: string
  /** CLI 当前接单能力代码。 */
  capability: string
  /** CLI 报告的接单阶段。 */
  phase: string
  running: boolean
  /** CLI 最近一次心跳联系时间（ISO 8601）。 */
  lastContact: string
  processStatus: string
  error: string
  /** CLI 报告的最近一次接单错误（如 HUB_UNAVAILABLE）。 */
  lastError: string
  capabilities: AipddCliCapabilityView[]
  /** CLI 最近事件（来自 logs --json）。 */
  events: readonly { phase: string; taskId: string; time: string; code: string }[]
  /** 本地模型 P2P 做种状态。 */
  modelP2P: {
    available: boolean
    seeding: boolean
    acceptingCapability: string
    eligibleCapabilities: string[]
    files: Array<{ capability: string; relativePath: string; name: string; fileSha256: string; size: number }>
    lastSyncAt: string
    error: string
  }
  dataDir: string
}

/** 面板属性：状态与动作回调全部由宿主传入。 */
export interface AipddCliPanelProps {
  status: AipddCliView | null
  busy: string
  selected: string
  /** 接单总闸：打开即接单，关闭即停止。 */
  accepting: boolean
  onAccepting: (accepting: boolean) => void
  onSelect: (capability: string) => void
  onTest: (capability: string) => void
  onSetup: (capability: string) => void
  onStart: (capability: string) => void
  onStop: () => void
  onEarnings: () => void
  onLogs: () => void
  onRefresh: () => void
  earningsText?: string
  logsText?: string
  /** 最近一次动作的错误；就地显示在卡片里，而不是页面最底部。 */
  errorText?: string
  t: (key: string, params?: Record<string, unknown>) => string
}

const card: CSSProperties = {
  display: 'flex', flexDirection: 'column', gap: 10, padding: 16, borderRadius: 12,
  border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-2,#fff)',
}
const row: CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }
const muted: CSSProperties = { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
const title: CSSProperties = { fontSize: 16, fontWeight: 600 }
const button: CSSProperties = {
  border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)',
  color: 'inherit', borderRadius: 8, padding: '6px 12px', font: 'inherit', fontSize: 13, cursor: 'pointer',
}
const pill = (tone: 'ok' | 'off' | 'warn'): CSSProperties => ({
  display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, lineHeight: 1, padding: '4px 8px', borderRadius: 999,
  color: tone === 'ok' ? 'var(--dsw-alias-state-success-primary,#15803d)' : tone === 'warn' ? 'var(--dsw-alias-state-warn-primary,#b45309)' : 'var(--dsw-alias-label-tertiary,#6b7280)',
  background: tone === 'ok' ? 'var(--dsw-alias-state-success-bg,#ecfdf5)' : tone === 'warn' ? 'var(--dsw-alias-state-warn-bg,#fffbeb)' : 'var(--dsw-alias-bg-layer-3,#f3f4f6)',
  border: `1px solid ${tone === 'ok' ? 'var(--dsw-alias-state-success-border,#bbf7d0)' : tone === 'warn' ? 'var(--dsw-alias-state-warn-border,#fde68a)' : 'var(--dsw-alias-border-l2,#e5e7eb)'}`,
})
const errorText: CSSProperties = {
  fontSize: 12, color: 'var(--dsw-alias-state-error-primary,#b42318)',
  background: 'var(--dsw-alias-state-error-bg,#fff6f5)',
  border: '1px solid var(--dsw-alias-state-error-border,#fecdca)',
  borderRadius: 6, padding: '8px 10px',
}
const preStyle: CSSProperties = {
  margin: 0, maxHeight: 180, overflow: 'auto', fontSize: 12, lineHeight: 1.5,
  background: 'var(--dsw-alias-bg-layer-3,#f8fafc)', border: '1px solid var(--dsw-alias-border-l1,#eef1f5)',
  borderRadius: 8, padding: 10, whiteSpace: 'pre-wrap', wordBreak: 'break-all',
}

/**
 * 渲染共享算力接单面板。
 * @param props - CLI 状态、选中能力和动作回调。
 * @returns 面板元素。
 */
export function AipddCliPanel(props: AipddCliPanelProps): ReactElement {
  const { status, busy, selected, accepting, onAccepting, onSelect, onTest, onSetup, onStart, onStop, onEarnings, onLogs, onRefresh, earningsText, logsText, errorText: actionError, t } = props
  const blocked = busy !== ''
  const local = status?.capabilities.find(item => item.capability === selected) ?? null
  return (
    <div style={card} data-role="aipdd-cli">
      <div style={row}>
        <strong style={title}>{t('lc.cli.title')}</strong>
        {status === null
          ? <span style={pill('off')}>{t('lc.loading')}</span>
          : !status.available
            ? <span style={pill('warn')}>{t('lc.cli.unavailable')}</span>
            : <>
                {status.loggedIn
                  ? <span style={pill('ok')}>{status.account ? `${t('lc.cli.loggedIn')} · ${status.account}` : t('lc.cli.loggedIn')}</span>
                  : <span style={pill('warn')}>{t('lc.cli.notLoggedIn')}</span>}
                {status.running
                  ? <span style={pill('ok')}>{t('lc.cli.running')}</span>
                  : <span style={pill('off')}>{t('lc.cli.stopped')}</span>}
              </>}
      </div>
      <div style={muted}>{t('lc.cli.hint')}</div>
      {status !== null ? (
        <div style={muted} data-role="model-p2p">
          {t('lc.cli.p2pHint')}
          {status.modelP2P.seeding
            ? ` ${t('lc.cli.p2pSeeding', { capability: status.modelP2P.acceptingCapability, count: status.modelP2P.files.length })}`
            : status.modelP2P.acceptingCapability && status.modelP2P.error
              ? ` ${t('lc.cli.p2pNotSeeding', { reason: status.modelP2P.error })}`
              : ''}
        </div>
      ) : null}
      {/* 接单总闸：一个开关控制开始/停止，所选能力显示在旁边。 */}
      <div style={{ ...row, justifyContent: 'space-between', gap: 12, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--dsw-alias-border-l1,#eef1f5)', background: 'var(--dsw-alias-bg-layer-3,#f8fafc)' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <strong style={{ fontSize: 13 }}>{t('lc.cli.acceptingSwitch')}</strong>
          <span style={muted}>{accepting
            ? t('lc.cli.acceptingOn', { capability: selected || '-' })
            : t('lc.cli.acceptingOff')}</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={accepting}
          aria-label={t('lc.cli.acceptingSwitch')}
          data-cli-action="accepting"
          disabled={!status?.available}
          onClick={() => { onAccepting(!accepting) }}
          style={{
            width: 44, height: 24, borderRadius: 999, padding: 2, border: 'none', cursor: status?.available ? 'pointer' : 'not-allowed',
            background: accepting ? 'var(--dsw-alias-state-success-primary,#2ba471)' : 'var(--dsw-alias-border-l3,#d0d5dd)',
            display: 'inline-flex', justifyContent: accepting ? 'flex-end' : 'flex-start', alignItems: 'center', flex: '0 0 auto',
          }}
        >
          <span style={{ width: 20, height: 20, borderRadius: '50%', background: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,.2)' }} />
        </button>
      </div>
      {status && !status.available ? <div style={errorText}>{status.reason}</div> : null}
      {status?.error ? <div style={errorText}>{status.error}</div> : null}
      {status?.lastError && !status.running ? (
        <div style={errorText} data-role="aipdd-cli-last-error">
          {t('lc.cli.lastError', { error: status.lastError })}
        </div>
      ) : null}
      {actionError ? <div style={errorText} data-role="aipdd-cli-error">{actionError}</div> : null}
      {status?.processStatus ? <div style={muted}>{status.processStatus}</div> : null}
      {status?.dataDir ? <div style={muted}>{t('lc.cli.dataDir', { dir: status.dataDir })}</div> : null}
      {status?.version ? <div style={muted}>{t('lc.cli.version', { version: status.version, platform: status.platform })}</div> : null}

      {status?.available ? (
        <>
          <div style={row}>
            <button type="button" data-cli-action="earnings" style={button} disabled={blocked} onClick={onEarnings}>
              {busy === 'aipddCliEarnings' ? t('lc.cli.loadingEarnings') : t('lc.cli.earnings')}
            </button>
            <button type="button" data-cli-action="logs" style={button} disabled={blocked} onClick={onLogs}>
              {busy === 'aipddCliLogs' ? t('lc.cli.loadingLogs') : t('lc.cli.logs')}
            </button>
            <button type="button" data-cli-action="refresh" style={button} disabled={blocked} onClick={onRefresh}>
              {busy === 'refresh' ? t('lc.loading') : t('lc.refresh')}
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <strong style={{ fontSize: 13 }}>{t('lc.cli.capabilities')}</strong>
            {status.capabilities.length === 0 ? <div style={muted}>{t('lc.cli.noCapabilities')}</div> : null}
            {status.capabilities.map(item => {
              const active = selected === item.capability
              return (
                <div
                  key={item.capability}
                  data-cli-capability={item.capability}
                  style={{
                    display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '8px 10px', borderRadius: 8,
                    border: `1px solid ${active ? 'var(--dsw-alias-state-info-border,#bfdbfe)' : 'var(--dsw-alias-border-l1,#eef1f5)'}`,
                    background: active ? 'var(--dsw-alias-state-info-bg,#eff6ff)' : 'transparent',
                  }}
                >
                  <button
                    type="button"
                    style={{ ...button, padding: '2px 8px', background: 'transparent', border: 'none', fontWeight: active ? 700 : 500 }}
                    aria-pressed={active}
                    onClick={() => { onSelect(item.capability) }}
                  >{item.capability}</button>
                  {item.taskType ? <span style={muted}>{item.taskType}</span> : null}
                  <span style={pill(item.localReady ? 'ok' : 'warn')}>
                    {item.localReady ? t('lc.cli.localReady') : t('lc.cli.localBlocked')}
                  </span>
                  {/* 该模型自己的接单状态：运行中显示阶段，停止时显示阶段/最近错误，其余显示未接单。 */}
                  <span
                    data-role="cli-model-status"
                    data-capability={item.capability}
                    style={pill(status.running && status.capability === item.capability ? 'ok' : 'off')}
                  >
                    {status.running && status.capability === item.capability
                      ? t('lc.cli.modelAccepting', { phase: status.phase || t('lc.cli.running') })
                      : status.capability === item.capability && status.phase && status.phase !== '已停止'
                        ? t('lc.cli.modelPhase', { phase: status.phase })
                        : t('lc.cli.modelIdle')}
                  </span>
                  {item.localMessage ? <span style={{ ...muted, flex: 1, minWidth: 160 }}>{item.localMessage}</span> : <span style={{ flex: 1 }} />}
                  {!item.localReady ? (
                    <button type="button" style={button} disabled={blocked || !status.loggedIn} onClick={() => { onSetup(item.capability) }}>
                      {busy === 'aipddCliSetup' ? t('lc.cli.settingUp') : t('lc.cli.setup')}
                    </button>
                  ) : null}
                  <button type="button" style={button} disabled={blocked || !status.loggedIn || !item.localReady} onClick={() => { onTest(item.capability) }}>
                    {busy === 'aipddCliTest' ? t('lc.cli.testing') : t('lc.cli.test')}
                  </button>
                  {status.running && status.capability === item.capability ? (
                    <button type="button" style={button} disabled={blocked} onClick={onStop}>
                      {busy === 'aipddCliStop' ? t('lc.cli.stopping') : t('lc.cli.stop')}
                    </button>
                  ) : (
                    <button type="button" style={button} disabled={blocked || !status.loggedIn || !item.localReady} onClick={() => { onStart(item.capability) }}>
                      {busy === 'aipddCliStart' ? t('lc.cli.starting') : t('lc.cli.start')}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <div style={muted}>
            {status.loggedIn
              ? selected
                ? local?.localReady
                  ? t('lc.cli.readyHint', { capability: selected })
                  : t('lc.cli.blockedHint', { capability: selected, reason: local?.localMessage || local?.localCode || '' })
                : t('lc.cli.selectHint')
              : t('lc.cli.loginHint')}
          </div>
        </>
      ) : null}
      {earningsText ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <strong style={{ fontSize: 13 }}>{t('lc.cli.earnings')}</strong>
          <pre style={preStyle}>{earningsText}</pre>
        </div>
      ) : null}
      {logsText ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <strong style={{ fontSize: 13 }}>{t('lc.cli.logs')}</strong>
          <pre style={preStyle}>{logsText}</pre>
        </div>
      ) : null}
    </div>
  )
}
