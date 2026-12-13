/**
 * 私域直播（最小实现）：读小世界状态与 OBS 推流信息，给出推流地址与观看地址。
 * 播放器不在这里做：观众在访客页里看，本面板只负责生成与结束推流。
 */
import { createElement as h, useCallback, useEffect, useState, type ChangeEvent } from 'react'
import { IconLoadingOutlineMedium, Input, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorldRequest, WorldStatus } from './api.ts'
import { Button } from './button.tsx'
import type { WorldTranslate } from './messages.ts'
import shared from './social.module.css'
import styles from './panel.module.css'

type IngestState = { active: boolean; sessionId: string | null }
type ObsSetup = { whipUrl?: string; viewerUrl?: string; active?: IngestState }

/** 宿主返回的推流会话状态可能缺失，按「未连接」处理，不让面板整体失败。 */
function readIngest(value: unknown): IngestState | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as { active?: unknown; sessionId?: unknown }
  return { active: record.active === true, sessionId: typeof record.sessionId === 'string' ? record.sessionId : null }
}

function copyText(value: string): void {
  // 非安全上下文里 navigator.clipboard 可能不存在，按可空处理再写入。
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard as Clipboard | undefined
  if (!clipboard?.writeText) return
  void clipboard.writeText(value).catch(() => {})
}

export function LivePanel({ request, t }: { request: WorldRequest; t: WorldTranslate }) {
  const [status, setStatus] = useState<WorldStatus>()
  const [setup, setSetup] = useState<ObsSetup | null>(null)
  const [ingest, setIngest] = useState<IngestState>({ active: false, sessionId: null })
  const [host, setHost] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState('')

  const load = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      const [state, whip] = await Promise.all([request(), request('small-world:whip-state')])
      setStatus(state.status)
      setIngest(readIngest(whip.result) ?? { active: false, sessionId: null })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [request])

  useEffect(() => { void load() }, [load])

  const prepare = useCallback(async () => {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const data = await request('small-world:live-obs', { host })
      const result = data.result as ObsSetup | undefined
      if (!result?.whipUrl) throw new Error(t('obsPrepareFailed'))
      setSetup(result)
      setIngest(result.active ?? { active: false, sessionId: null })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [host, request, t])

  const stop = useCallback(async () => {
    setBusy(true)
    setError('')
    try {
      await request('small-world:whip-stop')
      setSetup(null)
      setNotice(t('obsStopped'))
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [load, request, t])

  const onPrepare = useCallback(() => { void prepare() }, [prepare])
  const onStop = useCallback(() => { void stop() }, [stop])
  const onHostChange = useCallback((event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    setHost(event.currentTarget.value)
  }, [])
  const onCopy = useCallback((field: string, value: string | undefined) => {
    if (!value) return
    copyText(value)
    setCopied(field)
    window.setTimeout(() => { setCopied(current => current === field ? '' : current) }, 1500)
  }, [])
  // 地址只有两个且随 setup 变化，回调在渲染体外建好，不就地新建函数。
  const onCopyServer = useCallback(() => { onCopy('server', setup?.whipUrl) }, [onCopy, setup?.whipUrl])
  const onCopyViewer = useCallback(() => { onCopy('viewer', setup?.viewerUrl) }, [onCopy, setup?.viewerUrl])

  const live = ingest.active
  const pending = t('obsPrepareFirst')
  const addresses = [
    { field: 'server', label: t('obsServer'), value: setup?.whipUrl, empty: pending, onCopy: onCopyServer },
    { field: 'viewer', label: t('obsViewerUrl'), value: setup?.viewerUrl, empty: pending, onCopy: onCopyViewer },
  ]

  return h('section', { className: shared.card, 'aria-busy': busy },
    h('div', { className: styles.obsStatus, 'data-active': live ? 'true' : 'false' },
      h('span', { className: styles.liveDot, 'data-active': live ? 'true' : 'false', 'aria-hidden': true }),
      h('span', null, live ? t('obsLiveActive') : t('obsLiveIdle')),
      status ? h(Tag, { tone: status.open ? 'success' : 'neutral' }, status.open ? t('opened') : t('closed')) : null,
      setup || live
        ? h(Button, { size: 'sm', variant: 'outline', disabled: busy, onClick: onStop }, busy ? t('loading') : t('stopLive'))
        : h(Button, { size: 'sm', variant: 'primary', disabled: busy, onClick: onPrepare }, busy ? t('loading') : t('obsPrepare'))),
    h('p', { className: shared.hint }, t('obsIntro')),
    busy && h('div', { className: shared.progress, role: 'status' }, h(IconLoadingOutlineMedium, { size: 14 }), t('loading')),
    h('div', { className: styles.obsField },
      h('span', { className: shared.muted }, t('obsHostLabel')),
      h('div', { className: shared.actions },
        h(Input, { value: host, onChange: onHostChange, placeholder: t('obsHostPlaceholder'), 'aria-label': t('obsHostLabel') }),
        h(Button, { size: 'sm', variant: 'outline', disabled: busy || !setup, onClick: onPrepare }, t('obsRegenerate')))),
    h('dl', { className: shared.detailList }, addresses.map(address => h('div', { key: address.field },
      h('dt', null, address.label),
      h('dd', null, h('div', { className: styles.obsValue },
        h('code', { 'data-empty': address.value ? 'false' : 'true' }, address.value || address.empty),
        h(Button, {
          size: 'sm',
          variant: 'outline',
          disabled: !address.value,
          onClick: address.onCopy,
        }, copied === address.field ? t('copied') : t('copy'))))))),
    h('div', { className: styles.obsField },
      h('span', { className: shared.muted }, t('obsStreamKey')),
      h('div', { className: styles.obsValue }, h('code', { 'data-empty': 'true' }, t('obsStreamKeyEmpty')))),
    h('p', { className: shared.hint }, t('obsEncoderHint')),
    h('p', { className: shared.hint }, t('obsNetworkHint')),
    notice && h('div', { className: shared.notice, role: 'status' }, notice),
    error && h('div', { className: shared.error, role: 'alert' }, error))
}
