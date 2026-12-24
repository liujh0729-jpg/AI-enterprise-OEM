/**
 * 「手机与主机」卡片：只管主机↔手机（B↔C），渲染在账户页设备绑定卡下方，两卡各管一段关系。
 * 只有一个配对入口；主机已绑平台时配对回执自动带挂账号票据（D1，手机端确认），
 * 手机先行绑平台的场景收到绑定票据（D2），由用户点「绑定」后才走既有绑定码兑换。
 */
import { createElement as h, useEffect, useRef, useState } from 'react'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LinkKey } from '../locales.ts'
import { ConfirmDialog } from '../support/confirm-dialog.tsx'

/** 本卡片的文案键类型：账户页把绑定好的 t 传进来。 */
type TranslateLink = Translate<LinkKey>

/** 链路接口（/api/platform/link/*）返回的 JSON 对象；卡片只读它用到的字段。 */
type LinkRecord = Record<string, unknown>

/**
 * 把无类型的 JSON 收成对象。
 * @param value - 接口返回值。
 * @returns 对象本身；null、数组与非对象按空对象处理。
 */
function recordOf(value: unknown): LinkRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as LinkRecord : {}
}

/** 字段的文本值：字符串原样，数字与布尔转成文本，其余为空。 */
function textOf(value: unknown): string {
  return typeof value === 'string'
    ? value
    : typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : ''
}

/**
 * 调用一条链路接口。
 * @param t - 文案函数，用于兜底失败原因。
 * @param action - 接口动作名。
 * @param payload - 随请求体发送的参数。
 * @returns 成功时的 JSON 对象；失败时抛出带原因的 Error。
 */
async function api(t: TranslateLink, action: string, payload: Record<string, unknown> = {}): Promise<LinkRecord> {
  const res = await fetch('/api/platform/link/' + action, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method: action, ...payload }),
  })
  const data: unknown = await res.json().catch((): null => null)
  const fields = recordOf(data)
  if (!data || fields.error) throw new Error(textOf(fields.error) || t('account.requestFailed'))
  return fields
}

/** 接口失败的可读原因：Error 取 message，其余值按文本读取。 */
function failureOf(error: unknown): string {
  return error instanceof Error ? error.message : textOf(error)
}

/** 平台侧的投影：主机是否已绑平台（R_AB）与站点展示名。 */
type LinkStatus = { paired: boolean; site: string }

/** 下发给手机的任务在任务板里的状态口径；`key` 是文案键，`ended` 决定是否停止轮询。 */
const TASK_STATUS: Record<string, { key: LinkKey; ended: boolean }> = {
  queued: { key: 'account.phone.status.queued', ended: false },
  running: { key: 'account.phone.status.running', ended: false },
  paused: { key: 'account.phone.status.paused', ended: false },
  done: { key: 'account.phone.status.done', ended: true },
  failed: { key: 'account.phone.status.failed', ended: true },
  canceled: { key: 'account.phone.status.canceled', ended: true },
}

/**
 * 渲染「手机与主机」卡片：配对入口始终可用；平台手机台账与待确认票据按本机绑定状态出现。
 * @param props - 账户页传入的文案函数。
 * @returns 卡片内容。
 */
export function PhoneBindingCard({ t }: { t: TranslateLink }): ReturnType<typeof h> {
  const [link, setLink] = useState<LinkStatus | null>(null)
  const [phones, setPhones] = useState<LinkRecord[]>([])
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [command, setCommand] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [direct, setDirect] = useState<{ code: string; expiresAt: string; image: string; endpoints: string[] } | null>(null)
  const [peers, setPeers] = useState<LinkRecord[]>([])
  const [claims, setClaims] = useState<LinkRecord[]>([])
  const [now, setNow] = useState(() => Date.now())
  const [outbound, setOutbound] = useState<{ id: string; label: string } | null>(null)
  const [outboundTask, setOutboundTask] = useState<LinkRecord | null>(null)
  const [phoneLog, setPhoneLog] = useState<LinkRecord[]>([])
  const [pendingDelete, setPendingDelete] = useState<{ id: number; name: string } | null>(null)
  /** 平台手机请求的代次：先发后到的旧响应不能覆盖手动刷新的结果。 */
  const phonesSeq = useRef(0)

  /** 任务状态文案：未知状态原样显示。 */
  const statusText = (status: string): string => {
    const state = TASK_STATUS[status]
    return state === undefined ? status : t(state.key)
  }

  const loadDirectPeers = async (): Promise<LinkRecord[]> => {
    try {
      const data = await api(t, 'direct-peers')
      const list = Array.isArray(data.list) ? data.list.map(entry => recordOf(entry)) : []
      setPeers(list)
      return list
    } catch (reason) {
      setError(failureOf(reason))
      return []
    }
  }

  const loadStatus = async (): Promise<void> => {
    try {
      const data = await api(t, 'status')
      setLink({ paired: data.paired === true, site: textOf(data.siteName) || textOf(data.baseUrl) })
    } catch (reason) {
      setError(failureOf(reason))
    }
  }

  const loadClaims = async (): Promise<void> => {
    try {
      const data = await api(t, 'direct-claims')
      setClaims(Array.isArray(data.list) ? data.list.map(entry => recordOf(entry)) : [])
    } catch (reason) {
      setError(failureOf(reason))
    }
  }

  // 待确认票据经直连通道随时到达，卡片没有推送通道：挂载时读取，之后靠广播事件与轮询刷新。
  useEffect(() => {
    void loadDirectPeers()
    void loadStatus()
    void loadClaims()
    const refresh = (): void => { void loadStatus(); void loadClaims(); void loadDirectPeers() }
    window.addEventListener('awbotdsh-link-changed', refresh)
    const timer = setInterval(refresh, 10_000)
    return () => {
      window.removeEventListener('awbotdsh-link-changed', refresh)
      clearInterval(timer)
    }
  }, [])

  // 展示中的配对码要有倒计时，过期时给出明确状态而不是让用户扫一张废码。
  useEffect(() => {
    if (!direct) return
    const timer = setInterval(() => { setNow(Date.now()) }, 1_000)
    return () => { clearInterval(timer) }
  }, [direct])

  // 插件重启或码过期后，面板里的二维码会与主机当前码对不上：定期同步，码变了就换新图。
  useEffect(() => {
    if (!direct) return
    let alive = true
    const syncCode = async (): Promise<void> => {
      try {
        const data = await api(t, 'direct-code')
        if (!alive) return
        const payload = recordOf(data.payload)
        const host = recordOf(payload.host)
        const endpoints = Array.isArray(host.endpoint) ? host.endpoint.map(entry => textOf(entry)).filter(Boolean) : []
        const next = { code: textOf(data.code), expiresAt: textOf(data.expiresAt), image: textOf(data.image), endpoints }
        setDirect(current => (current && current.code === next.code ? current : next))
      } catch {
        // 同步失败保留现有二维码；配对能否用由手机侧的报错给出。
      }
    }
    const timer = setInterval(() => { void syncCode() }, 15_000)
    return () => { alive = false; clearInterval(timer) }
  }, [direct?.code])

  // 最近的双向会话：任务板里来源「手机」是手机发来的指令，来源「发给手机」是电脑下发的。
  useEffect(() => {
    let alive = true
    const pull = async (): Promise<void> => {
      try {
        const data = await api(t, 'tasks')
        if (!alive) return
        const list = Array.isArray(data.list) ? data.list.map(entry => recordOf(entry)) : []
        setPhoneLog(list.filter((entry) => {
          const source = textOf(entry.sourceLabel)
          return source === '手机' || source === '发给手机'
        }).slice(0, 5))
      } catch {
        // 任务板暂时不可读：保留上一份列表。
      }
    }
    const timer = setInterval(() => { void pull() }, 5_000)
    void pull()
    return () => { alive = false; clearInterval(timer) }
  }, [])

  // 最近一次直连下发在手机侧执行到哪一步：面板直接显示，不用去任务列表里找。
  useEffect(() => {
    if (!outbound) return
    const messageId = outbound.id
    let alive = true
    const pull = async (): Promise<void> => {
      try {
        const data = await api(t, 'tasks')
        if (!alive) return
        const list = Array.isArray(data.list) ? data.list.map(entry => recordOf(entry)) : []
        const task = list.find(entry => textOf(entry.commandCode) === messageId) ?? null
        if (task) setOutboundTask(task)
        if (task && TASK_STATUS[textOf(task.status)]?.ended === true) {
          alive = false
          clearInterval(timer)
        }
      } catch {
        // 下一轮再问；面板其余部分不受影响。
      }
    }
    const timer = setInterval(() => { void pull() }, 2_500)
    void pull()
    return () => { alive = false; clearInterval(timer) }
  }, [outbound?.id])

  const createDirectCode = async (): Promise<void> => {
    setBusy('direct'); setError(''); setMessage(''); setDirect(null)
    try {
      const data = await api(t, 'direct-code')
      const payload = recordOf(data.payload)
      const host = recordOf(payload.host)
      const endpoints = Array.isArray(host.endpoint) ? host.endpoint.map(entry => textOf(entry)).filter(Boolean) : []
      setDirect({ code: textOf(data.code), expiresAt: textOf(data.expiresAt), image: textOf(data.image), endpoints })
    } catch (reason) {
      setError(failureOf(reason))
    } finally {
      setBusy('')
    }
  }

  const revokePeer = async (id: string): Promise<void> => {
    setBusy('revoke'); setError('')
    try {
      await api(t, 'direct-revoke', { id })
      await loadDirectPeers()
    } catch (reason) {
      setError(failureOf(reason))
    } finally {
      setBusy('')
    }
  }

  const loadPhones = async (options: { retryMs?: number } = {}): Promise<LinkRecord[]> => {
    const seq = ++phonesSeq.current
    const read = async (): Promise<LinkRecord[]> => {
      const data = await api(t, 'phones')
      return Array.isArray(data.list) ? data.list.map(entry => recordOf(entry)) : []
    }
    try {
      let list = await read()
      // 平台刚连上的手机可能还没写进设备台账：手动刷新时短暂重试，避免“点了没反应”。
      const retryMs = options.retryMs ?? 0
      for (let attempt = 0; attempt < 2 && retryMs > 0; attempt += 1) {
        await new Promise((resolve) => { setTimeout(resolve, retryMs) })
        if (seq !== phonesSeq.current) return []
        list = await read()
      }
      if (seq !== phonesSeq.current) return []
      setPhones(list)
      setError('')
      return list
    } catch (reason) {
      if (seq === phonesSeq.current) setError(failureOf(reason))
      return []
    }
  }

  // 平台手机台账要 bot 令牌：本机完成设备绑定（R_AB）后才读取。
  // 手机兑换邀请、平台落台账可能晚几秒，绑定后端自动刷新，用户不用反复点按钮。
  useEffect(() => {
    if (!link?.paired) return
    void loadPhones()
    const timer = setInterval(() => { void loadPhones() }, 15_000)
    return () => { clearInterval(timer) }
  }, [link?.paired])

  /** 下发目标：直连手机与平台手机合成一张表，按来源走各自的通道。 */
  type Target = { key: string; kind: 'direct' | 'platform'; id: string; label: string; online: boolean }
  /** 手机展示名：台账名称优先，缺省用「手机 #id」。 */
  const deviceName = (name: string, id: string): string => name || t('account.phone.deviceDefault', { id })
  const targets: Target[] = [
    ...peers.map((peer): Target | null => {
      const id = textOf(peer.id)
      return id
        ? { key: `direct:${id}`, kind: 'direct', id, label: `${deviceName(textOf(peer.name), id)}${t('account.phone.directSuffix')}`, online: peer.online === true }
        : null
    }),
    ...phones.map((phone): Target | null => {
      const id = Number(phone.id) || 0
      return id > 0
        ? { key: `platform:${String(id)}`, kind: 'platform', id: String(id), label: `${deviceName(textOf(phone.name), String(id))}${t('account.phone.platformSuffix')}`, online: phone.online === true }
        : null
    }),
  ].filter((row): row is Target => row !== null)

  const sendCommand = async (): Promise<void> => {
    const content = command.trim()
    if (!content) { setError(t('account.phone.needContent')); return }
    const chosen = targets.filter(entry => selected.includes(entry.key))
    if (!chosen.length) { setError(t('account.phone.needTarget')); return }
    setBusy('send'); setError(''); setMessage('')
    const failures: string[] = []
    const sent: Target[] = []
    for (const target of chosen) {
      try {
        if (target.kind === 'direct') {
          const data = await api(t, 'direct-send', { id: target.id, text: content })
          const id = textOf(data.id)
          if (chosen.length === 1 && id) {
            setOutbound({ id, label: target.label })
            setOutboundTask(null)
          }
          sent.push(target)
        } else {
          await api(t, 'phone-send', { hostId: Number(target.id), text: content })
          sent.push(target)
        }
      } catch (reason) {
        failures.push(`${target.label}：${failureOf(reason)}`)
      }
    }
    if (chosen.length !== 1 || chosen[0]?.kind !== 'direct') {
      setOutbound(null)
      setOutboundTask(null)
    }
    if (sent.length && !failures.length) {
      setMessage(t('account.phone.sent', {
        count: sent.length,
        offline: sent.some(entry => !entry.online) ? t('account.phone.offlineNote') : '',
      }))
      setCommand('')
      setSelected([])
    }
    if (failures.length) setError(t('account.phone.sendPartial', { failures: failures.join('；') }))
    try {
      if (link?.paired) await loadPhones()
    } catch {
      // 平台台账刷新失败不影响已发出的指令。
    }
    setBusy('')
  }

  const deletePhone = async (id: number): Promise<void> => {
    setBusy('delete'); setError(''); setMessage('')
    try {
      await api(t, 'phone-delete', { hostId: id })
      setMessage(t('account.phone.deleted'))
      await loadPhones()
    } catch (reason) {
      setError(failureOf(reason))
    } finally {
      setBusy('')
    }
  }

  const acceptClaim = async (id: string): Promise<void> => {
    setBusy('claim'); setError(''); setMessage('')
    try {
      const data = await api(t, 'direct-claim-accept', { id })
      const site = textOf(data.siteName) || textOf(data.baseUrl)
      setMessage(site ? t('account.phone.claimedSite', { site }) : t('account.phone.claimed'))
      // 与设备绑定面板共用同一条广播：账号行、其它卡片随之刷新为新身份。
      window.dispatchEvent(new Event('awbotdsh-link-changed'))
      await loadStatus()
      await loadDirectPeers()
    } catch (reason) {
      setError(failureOf(reason))
    } finally {
      setBusy('')
      await loadClaims()
    }
  }

  const rejectClaim = async (id: string): Promise<void> => {
    setBusy('claim'); setError('')
    try {
      await api(t, 'direct-claim-reject', { id })
    } catch (reason) {
      setError(failureOf(reason))
    } finally {
      setBusy('')
      await loadClaims()
    }
  }

  const row = { display: 'flex', gap: 8, alignItems: 'center' as const, flexWrap: 'wrap' as const }
  const button = {
    border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)',
    color: 'inherit', borderRadius: 8, padding: '6px 12px', font: 'inherit', fontSize: 13, cursor: 'pointer',
  }
  const primary = {
    ...button, background: 'var(--dsw-alias-button-primary-fill,#111827)',
    color: 'var(--dsw-alias-label-primary-inverted,#fff)', borderColor: 'transparent',
  }
  const muted = { fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }
  const input = {
    flex: 1, minWidth: 0, borderRadius: 8, padding: '7px 10px', font: 'inherit', fontSize: 13,
    border: '1px solid var(--dsw-alias-border-l2,#d1d5db)',
    background: 'var(--dsw-alias-bg-layer-3,#fff)', color: 'inherit',
  }
  const divider = { ...row, borderTop: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', paddingTop: 10 }
  const codeExpiresAt = direct ? Date.parse(direct.expiresAt) : 0
  const codeRemaining = Number.isFinite(codeExpiresAt) ? codeExpiresAt - now : 0
  const codeClock = `${String(Math.floor(codeRemaining / 60_000))}:${String(Math.floor(codeRemaining / 1_000) % 60).padStart(2, '0')}`
  const expiresText = codeRemaining > 0
    ? t('account.phone.expiresLine', { clock: codeClock })
    : t('account.phone.expiresExpired')
  const outboundStatus = outboundTask ? textOf(outboundTask.status) : ''
  const outboundDetail = outboundTask ? (textOf(outboundTask.detail) || textOf(outboundTask.progress)).slice(0, 80) : ''
  const outboundText = outbound
    ? t('account.phone.outbound', {
      label: outbound.label,
      state: outboundTask
        ? `${statusText(outboundStatus)}${outboundDetail ? t('account.phone.detailSuffix', { detail: outboundDetail }) : ''}`
        : t('account.phone.waiting'),
    })
    : ''
  const outboundColor = outboundStatus === 'failed'
    ? 'var(--dsw-alias-state-error-primary,#b91c1c)'
    : outboundStatus === 'done'
      ? 'var(--dsw-alias-state-success-primary,#047857)'
      : 'var(--dsw-alias-label-tertiary,#6b7280)'

  return h(
    'div',
    {
      style: {
        display: 'flex', flexDirection: 'column', gap: 10, maxWidth: 680, padding: 16, borderRadius: 12,
        border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-2,#fff)',
      },
    },
    h('div', { style: row },
      h('strong', { style: { fontSize: 16 } }, t('account.phone.title')),
      h('span', { style: muted }, t('account.phone.hint'))),
    // 配对：同一局域网或主机对外地址可达时都能连，不依赖平台。
    h('div', { style: divider },
      h('span', { style: muted }, t('account.phone.pair')),
      h('button', { type: 'button', style: primary, disabled: !!busy, onClick: () => void createDirectCode() },
        busy === 'direct' ? t('account.phone.generating') : direct ? t('account.phone.regenerate') : t('account.phone.generate'))),
    direct
      ? h('div', { style: { ...row, alignItems: 'flex-start' as const } },
        h('img', { src: direct.image, alt: t('account.phone.qrAlt'), width: 180, height: 180 }),
        h('div', { style: { display: 'flex', flexDirection: 'column' as const, gap: 6 } },
          h('div', { style: muted }, t('account.phone.scanHint')),
          h('div', { style: muted }, t('account.phone.codeLabel'), h('code', null, direct.code)),
          h('div', { style: muted }, direct.expiresAt ? expiresText : ''),
          h('div', { style: muted }, codeRemaining > 0 ? '' : t('account.phone.staleCodeHint')),
          direct.endpoints.map(endpoint => h('div', { key: endpoint, style: muted }, t('account.phone.endpoint', { url: endpoint })))))
      : null,
    h('div', { style: { ...divider, flexDirection: 'column' as const, alignItems: 'stretch' as const, gap: 6 } },
      h('span', { style: muted }, peers.length
        ? t('account.phone.peers', { count: peers.length })
        : t('account.phone.noPeers')),
      ...peers.map((entry) => {
        const id = textOf(entry.id)
        return h('div', { key: id, style: row },
          h('span', { style: { flex: 1, minWidth: 0 } },
            t('account.phone.peerLine', {
              name: deviceName(textOf(entry.name), id),
              platform: textOf(entry.platform) || t('account.phone.unknownPlatform'),
              device: textOf(entry.deviceCode) ? t('account.phone.deviceLine', { code: textOf(entry.deviceCode) }) : '',
              state: t('account.phone.stateLine', { state: entry.online === true ? t('account.phone.online') : t('account.phone.offline') }),
            })),
          h('button', { type: 'button', style: button, disabled: !!busy, onClick: () => void revokePeer(id) }, t('account.phone.revoke')))
      })),
    // D2：手机递交的主机绑定票据，等待用户确认；确认后走既有绑定码兑换。
    ...claims.map((entry) => {
      const id = textOf(entry.id)
      return h('div', {
        key: id,
        style: {
          ...row, borderRadius: 8, padding: 8,
          border: '1px solid var(--dsw-alias-state-success-primary,#047857)',
          background: 'var(--dsw-alias-bg-layer-3,#fff)',
        },
      },
      h('span', { style: { flex: 1, minWidth: 0 } }, t('account.phone.claimLine', { id: id.slice(0, 8), site: textOf(entry.site) })),
      h('button', { type: 'button', style: primary, disabled: !!busy, onClick: () => void acceptClaim(id) },
        busy === 'claim' ? t('account.phone.processing') : t('account.phone.accept')),
      h('button', { type: 'button', style: button, disabled: !!busy, onClick: () => void rejectClaim(id) }, t('account.phone.ignore')))
    }),
    // 平台相关：主机已绑平台（R_AB）才可读台账；下发目标合并直连与平台两路，按来源走各自通道。
    h('div', { style: divider },
      h('span', { style: muted }, link?.paired
        ? t('account.phone.targets', { total: targets.length, direct: peers.length, platform: phones.length })
        : t('account.phone.targetsUnpaired', { total: targets.length })),
      link?.paired
        ? h('button', {
          type: 'button',
          style: button,
          disabled: !!busy,
          onClick: () => {
            setBusy('phones')
            setMessage('')
            void (async () => {
              const direct = await loadDirectPeers()
              const list = await loadPhones({ retryMs: 1_500 })
              if (list.length) setMessage(t('account.phone.refreshed', { count: list.length }))
              else if (direct.length) setMessage(t('account.phone.refreshedDirectOnly', { count: direct.length }))
              else setMessage(t('account.phone.refreshedEmpty'))
            })().finally(() => { setBusy('') })
          },
        }, busy === 'phones' ? t('account.phone.refreshing') : t('account.phone.refreshPlatform'))
        : null),
    link?.paired && phones.length
      ? phones.map((entry) => {
        const id = Number(entry.id) || 0
        const online = entry.online === true
        return h('div', { key: `platform-${String(id)}`, style: row },
          h('span', { style: { flex: 1, minWidth: 0 } }, t('account.phone.peerLine', {
            name: deviceName(textOf(entry.name), String(id)),
            platform: textOf(entry.platform) || t('account.phone.unknownPlatform'),
            device: '',
            state: '',
          })),
          h('span', {
            style: { fontSize: 12, color: online ? 'var(--dsw-alias-state-success-primary,#047857)' : 'var(--dsw-alias-label-tertiary,#6b7280)' },
          }, online ? t('account.phone.online') : t('account.phone.offline')),
          h('button', {
            type: 'button',
            style: { ...button, color: 'var(--dsw-alias-state-error-primary,#b91c1c)' },
            disabled: !!busy,
            onClick: () => { if (!busy) setPendingDelete({ id, name: textOf(entry.name) }) },
          }, t('account.phone.delete')))
      })
      : link?.paired ? h('div', { style: muted }, t('account.phone.noPlatformPhones')) : null,
    targets.length
      ? h('div', { style: { display: 'flex', flexDirection: 'column' as const, gap: 8 } },
        h('span', { style: muted }, t('account.phone.selectTargets')),
        h('div', {
          style: {
            display: 'flex', flexDirection: 'column' as const, gap: 2, maxHeight: 180, overflow: 'auto',
            border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', borderRadius: 8, padding: 4,
          },
        }, ...targets.map(entry => h('label', {
          key: entry.key,
          style: { display: 'flex', alignItems: 'center' as const, gap: 8, padding: '4px 6px', cursor: 'pointer', fontSize: 13 },
        },
        h('input', {
          type: 'checkbox',
          checked: selected.includes(entry.key),
          onChange: (event: { target: { checked: boolean } }) => {
            setSelected(current => event.target.checked
              ? (current.includes(entry.key) ? current : [...current, entry.key])
              : current.filter(key => key !== entry.key))
          },
        }),
        h('span', null, `${entry.label} · ${entry.online ? t('account.phone.online') : t('account.phone.offline')}`)))),
        h('div', { style: row },
          h('input', {
            style: input, value: command, placeholder: t('account.phone.commandPlaceholder'),
            onChange: (event: { target: { value: string } }) => { setCommand(event.target.value) },
          }),
          h('button', { type: 'button', style: primary, disabled: !!busy, onClick: () => void sendCommand() },
            busy === 'send' ? t('account.phone.sending') : t('account.phone.sendTo', { count: selected.length || 0 }))))
      : h('div', { style: muted }, t('account.phone.noTargets')),
    link?.paired ? null : h('div', { style: divider },
      h('span', { style: muted }, t('account.phone.notPaired'))),
    message ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-success-primary,#047857)' } }, message) : null,
    outboundText ? h('div', { style: { fontSize: 12, color: outboundColor } }, outboundText) : null,
    // 双向会话：手机发来的指令与电脑下发的指令都在这里，PC 端不再只能去任务板里找。
    phoneLog.length ? h('div', { style: { ...divider, flexDirection: 'column' as const, alignItems: 'stretch' as const } },
      h('span', { style: muted }, t('account.phone.recent')),
      ...phoneLog.map((task) => {
        const status = textOf(task.status)
        const detail = (textOf(task.detail) || textOf(task.progress)).slice(0, 80)
        return h('div', { key: textOf(task.id), style: row },
          h('span', { style: { ...muted, flex: '0 0 auto' } },
            textOf(task.sourceLabel) === '手机' ? t('account.phone.fromPhone') : t('account.phone.fromComputer')),
          h('span', { style: { flex: 1, minWidth: 0, fontSize: 12 } },
            t('account.phone.taskLine', {
              title: textOf(task.title) || t('account.phone.untitled'),
              detail: detail ? t('account.phone.detailSuffix', { detail }) : '',
            })),
          h('span', {
            style: {
              fontSize: 12,
              color: status === 'failed'
                ? 'var(--dsw-alias-state-error-primary,#b91c1c)'
                : 'var(--dsw-alias-label-tertiary,#6b7280)',
            },
          }, statusText(status)))
      })) : null,
    error ? h('div', { style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary,#b91c1c)' } }, error) : null,
    h(ConfirmDialog, {
      open: pendingDelete !== null,
      title: t('account.phone.deleteTitle'),
      description: pendingDelete === null
        ? ''
        : t('account.phone.deleteConfirm', { name: deviceName(pendingDelete.name, String(pendingDelete.id)) }),
      confirmLabel: t('account.phone.delete'),
      cancelLabel: t('confirm.cancel'),
      closeLabel: t('confirm.close'),
      onConfirm: () => {
        const pending = pendingDelete
        setPendingDelete(null)
        if (pending !== null) void deletePhone(pending.id)
      },
      onCancel: () => { setPendingDelete(null) },
    }),
  )
}
