/**
 * 左下角账户行：以设备绑定的平台账户状态替换内核的 DeepSeek 登录入口
 * （single 槽位按最低 priority 渲染，本注册以 priority -1 覆盖账号菜单）。
 * 登录后显示用户名；右侧固定消息小铃铛与提建议灯泡，任意界面只有一份。
 * 折叠轨道里纵向堆叠，三个入口仍可达。
 */
import { useCallback, useRef, useState, type ReactNode } from 'react'
import {
  IconCloseOutlineRegular, IconSettingsOutlineRegular, IconUserOutlineRegular, Menu, Toast,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the settings shell's launcher slot declaration.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { LinkBrandSnapshot } from './brand.tsx'
import type { MessageCenterSnapshot } from '../../inbox/types.ts'
import { MessageCenterBell } from '../inbox/message-center.tsx'
import { FeedbackButton } from '../settings/feedback.tsx'
import css from './account-row.module.css'

/** Read share of the account row: bound identity plus the message snapshot source. */
export interface LinkAccountInjected {
  hooks: { linkBrand: HostObservable<LinkBrandSnapshot>; messages: HostObservable<MessageCenterSnapshot> }
  refresh: () => void
}

export type LinkAccountRowProps = PropsRuntime<'settings.launcher'>
  & PropsLocale<'awbotdshApiLink'>
  & InjectFace<LinkAccountInjected>

/**
 * @param props - launcher geometry, link account and message sources, and the locale seat.
 * @returns the bottom-left row: bound account with the bell and feedback trigger beside it.
 */
export function LinkAccountRow({
  wide, settingsShortcut, openSettings, useLinkBrand, useMessages, refresh, usePanelInfo, t,
}: LinkAccountRowProps): ReactNode {
  const brand = useLinkBrand(value => value)
  const panelId = usePanelInfo(info => info.activePanelId)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ text: string; key: number } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const noticeSeq = useRef(0)
  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const dismissNotice = useCallback((): void => { setNotice(null) }, [])
  const unbind = async (): Promise<void> => {
    setBusy(true)
    try {
      const response = await fetch('/api/platform/link/unbind', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'unbind' }),
      })
      const data: unknown = await response.json().catch((): null => null)
      const error = typeof data === 'object' && data !== null ? (data as { error?: unknown }).error : undefined
      if (!response.ok || error) throw new Error(typeof error === 'string' ? error : `HTTP ${response.status}`)
      window.dispatchEvent(new Event('awbotdsh-link-changed'))
      noticeSeq.current += 1
      setNotice({ text: t('account.unbindDone'), key: noticeSeq.current })
    } catch {
      noticeSeq.current += 1
      setNotice({ text: t('account.unbindFailed'), key: noticeSeq.current })
    } finally {
      setBusy(false)
    }
  }
  const selectMenuItem = useCallback((id: string): void => {
    if (id === 'settings') { setOpen(false); trigger.current?.focus(); openSettings() }
    else if (id === 'bind') { setOpen(false); openSettings('account') }
    else if (id === 'unbind') { setOpen(false); void unbind() }
  }, [openSettings])
  return (
    <div className={css.root} data-wide={wide}>
      {notice !== null && <Toast key={notice.key} text={notice.text} onDone={dismissNotice} />}
      <Menu open={open} side="top" portal autoFocus className={css.anchor}
        anchor={<button ref={trigger} type="button" className={css.account} aria-label={t('account.menu')}
          aria-haspopup="menu" aria-expanded={open} onClick={() => { setOpen(value => !value) }}>
          {brand.avatarUrl !== ''
            ? <img className={css.avatar} src={brand.avatarUrl} alt="" />
            : <span className={css.avatarFallback}><IconUserOutlineRegular size={14} /></span>}
          {wide && <span className={css.label}>{brand.loggedIn ? brand.username || t('account.bound') : t('account.unbound')}</span>}
        </button>}
        items={[
          { id: 'bind', label: t('account.bind'), icon: <IconUserOutlineRegular size={14} /> },
          { id: 'settings', label: t('account.settings'), icon: <IconSettingsOutlineRegular size={14} />,
            ...(settingsShortcut === undefined ? {} : { shortcut: settingsShortcut }) },
          ...(brand.loggedIn ? [{ id: 'unbind', label: t('account.unbind'), icon: <IconCloseOutlineRegular size={14} />, disabled: busy }] : []),
        ]}
        onClose={closeMenu}
        onSelect={selectMenuItem} />
      <div className={css.actions}>
        <MessageCenterBell useMessages={useMessages} refresh={refresh} t={t} floating />
        <FeedbackButton t={t} initialModule={panelId ?? ''} />
      </div>
    </div>
  )
}
