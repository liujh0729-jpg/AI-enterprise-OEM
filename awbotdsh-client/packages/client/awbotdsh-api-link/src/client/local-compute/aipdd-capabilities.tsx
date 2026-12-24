/**
 * 「接单能力」表：全部数据来自随包 AIPDD CLI 的能力目录（`aipdd list --json`）。
 *
 * - 页签由 CLI 返回的能力归类动态生成，不写死任何能力/执行器；
 *   CLI 没有返回的（例如当前目录没有 AIPDDCutAPI）就不会出现。
 * - 每项显示：本机环境是否就绪、试单状态、该模型接单状态与操作。
 */
import type { CSSProperties, ReactElement } from 'react'

/** CLI 能力目录的一行（与主机 AipddCliCapability 对齐）。 */
export interface AipddCliCapabilityRow {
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

/** 主机 CLI 状态中本表需要的部分。 */
export interface AipddCliTableStatus {
  available: boolean
  reason: string
  loggedIn: boolean
  capability: string
  phase: string
  running: boolean
  error: string
  lastError: string
}

export interface AipddCapabilitiesTableProps {
  status: AipddCliTableStatus | null
  capabilities: readonly AipddCliCapabilityRow[]
  /** 当前选中的归类页签（空串表示第一个）。 */
  group: string
  onGroup: (group: string) => void
  busy: string
  onTrial: (capability: string) => void
  onSetup: (capability: string) => void
  onStart: (capability: string) => void
  onStop: () => void
  onRefresh: () => void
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
const codeStyle: CSSProperties = { fontFamily: 'ui-monospace,Consolas,monospace', fontSize: 12 }

/**
 * 能力归类：优先使用 CLI 的 capability 前缀（如 funasr、comfyui、lightx2v、llm、aipddcut），
 * 仅用于页签分组与显示名称，不决定能力是否存在。
 */
export function capabilityGroupOf(item: Pick<AipddCliCapabilityRow, 'capability' | 'executor'>): string {
  const source = `${item.capability} ${item.executor}`.toLowerCase()
  if (source.includes('comfy')) return 'comfyui'
  if (source.includes('aipddcut')) return 'aipddcut'
  if (source.includes('funasr')) return 'funasr'
  if (source.includes('lightx2v')) return 'lightx2v'
  if (source.includes('llm') || source.includes('ollama') || source.includes('chat')) return 'llm'
  return item.capability.toLowerCase()
}

/**
 * 渲染接单能力表。
 * @param props - CLI 状态与动作回调。
 * @returns 表格元素。
 */
export function AipddCapabilitiesTable(props: AipddCapabilitiesTableProps): ReactElement {
  const {
    status, capabilities, group, onGroup, busy, onTrial, onSetup, onStart, onStop, onRefresh, t,
  } = props
  const blocked = busy !== ''
  const groups = [...new Set(capabilities.map(item => capabilityGroupOf(item)))]
  const activeGroup = group && groups.includes(group) ? group : (groups[0] ?? '')
  const visible = capabilities.filter(item => capabilityGroupOf(item) === activeGroup)
  const groupLabel = (value: string): string => {
    const key = `lc.caps.tab.${value}`
    const label = t(key)
    return label && label !== key ? label : value
  }
  const trialLabel = (value: string): string => {
    if (value === 'passed') return t('lc.caps.trialPassed')
    if (value === 'failed') return t('lc.caps.trialFailed')
    if (!value || value === 'untested') return t('lc.caps.trialUntested')
    return value
  }
  const localDetail = (item: AipddCliCapabilityRow): string => {
    if (item.localReady) return t('lc.caps.localReady')
    if (item.localMessage) return item.localMessage
    if (item.localMissing.length > 0) return t('lc.caps.localMissing', { list: item.localMissing.join('、') })
    if (item.localCode) return item.localCode
    return t('lc.caps.localBlocked')
  }
  return (
    <div style={card} data-role="aipdd-capabilities">
      <div style={row}>
        <strong style={title}>{t('lc.caps.title')}</strong>
        {status === null
          ? <span style={pill('off')}>{t('lc.loading')}</span>
          : !status.available
            ? <span style={pill('warn')}>{t('lc.cli.unavailable')}</span>
            : status.running
              ? <span style={pill('ok')}>{t('lc.cli.running')}</span>
              : <span style={pill('off')}>{t('lc.cli.stopped')}</span>}
      </div>
      <div style={muted}>{t('lc.caps.cliSourceHint')}</div>
      {status && !status.available ? <div style={errorText}>{status.reason}</div> : null}
      {status?.error ? <div style={errorText}>{status.error}</div> : null}
      {status?.lastError && !status.running ? (
        <div style={errorText}>{t('lc.cli.lastError', { error: status.lastError })}</div>
      ) : null}
      {status && !status.loggedIn ? (
        <div style={pill('warn')}>{t('lc.caps.cliLoginRequired')}</div>
      ) : null}

      <div style={row} role="tablist" aria-label={t('lc.caps.groupLabel')}>
        {groups.map(value => {
          const active = value === activeGroup
          return (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={active}
              data-cap-group={value}
              style={{
                ...button,
                borderColor: active ? 'var(--dsw-alias-state-info-primary,#2563eb)' : undefined,
                background: active ? 'var(--dsw-alias-state-info-bg,#eff6ff)' : button.background,
                fontWeight: active ? 600 : 500,
              }}
              onClick={() => { onGroup(value) }}
            >{groupLabel(value)}</button>
          )
        })}
        <button type="button" style={button} disabled={blocked} onClick={onRefresh}>{t('lc.refresh')}</button>
      </div>

      {capabilities.length === 0 ? (
        <div style={muted}>{status?.loggedIn
          ? t('lc.caps.cliEmpty')
          : t('lc.caps.cliLoginRequired')}</div>
      ) : null}

      {visible.map(item => {
        const accepting = status?.running === true && status.capability === item.capability
        return (
          <div
            key={item.capability}
            data-cli-cap-row={item.capability}
            style={{
              display: 'flex', flexDirection: 'column', gap: 6, padding: '10px 12px', borderRadius: 8,
              border: `1px solid ${accepting ? 'var(--dsw-alias-state-success-border,#bbf7d0)' : 'var(--dsw-alias-border-l1,#eef1f5)'}`,
              background: accepting ? 'var(--dsw-alias-state-success-bg,#ecfdf5)' : 'transparent',
            }}
          >
            <div style={row}>
              <strong style={{ fontSize: 14 }}>{item.capability}</strong>
              <span style={codeStyle}>{item.executor || '—'}</span>
              <span style={muted}>{item.taskType || '—'}</span>
              <span style={pill(item.localReady ? 'ok' : 'warn')}>
                {item.localReady ? t('lc.caps.localReady') : t('lc.caps.localBlocked')}
              </span>
              <span style={pill(item.trial === 'passed' ? 'ok' : item.trial === 'failed' ? 'warn' : 'off')}>
                {t('lc.caps.trialLabel', { trial: trialLabel(item.trial) })}
              </span>
              <span style={{ flex: 1 }} />
              <span data-role="cli-model-status" data-capability={item.capability} style={pill(accepting ? 'ok' : 'off')}>
                {accepting
                  ? t('lc.cli.modelAccepting', { phase: status.phase || t('lc.cli.running') })
                  : t('lc.cli.modelIdle')}
              </span>
            </div>
            <div style={muted}>
              {localDetail(item)}
              {item.localModel ? ` · ${t('lc.caps.modelPath', { path: item.localModel })}` : ''}
              {item.localPython ? ` · ${t('lc.caps.pythonPath', { path: item.localPython })}` : ''}
            </div>
            <div style={row}>
              {!item.localReady ? (
                <button
                  type="button"
                  data-cli-cap-action={`setup:${item.capability}`}
                  style={button}
                  disabled={blocked || status?.loggedIn !== true}
                  onClick={() => { onSetup(item.capability) }}
                >{busy === 'aipddCliSetup' ? t('lc.cli.settingUp') : t('lc.cli.setup')}</button>
              ) : null}
              <button
                type="button"
                data-cli-cap-action={`test:${item.capability}`}
                style={button}
                disabled={blocked || status?.loggedIn !== true || !item.localReady}
                onClick={() => { onTrial(item.capability) }}
              >{busy === 'aipddCliTest' ? t('lc.cli.testing') : t('lc.cli.test')}</button>
              {accepting ? (
                <button type="button" style={button} disabled={blocked} onClick={onStop}>
                  {busy === 'aipddCliStop' ? t('lc.cli.stopping') : t('lc.cli.stop')}
                </button>
              ) : (
                <button
                  type="button"
                  data-cli-cap-action={`start:${item.capability}`}
                  style={button}
                  disabled={blocked || status?.loggedIn !== true || !item.localReady}
                  onClick={() => { onStart(item.capability) }}
                >{busy === 'aipddCliStart' ? t('lc.cli.starting') : t('lc.cli.start')}</button>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
