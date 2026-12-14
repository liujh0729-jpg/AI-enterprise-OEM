/** 首次使用引导：已有任意 API Key 或平台账号时不再拦截；按钮直达聚合设置与设备绑定。 */
import { useEffect, useRef, useState } from 'react'

const SEEN_KEY = 'awbotdsh.welcome.seen.v1'

export interface WelcomeProps {
  complete: () => void
  openSection: (id: string) => void
  t: (key: 'welcome.title' | 'welcome.body' | 'welcome.addKey' | 'welcome.device') => string
}

function seen (): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === '1'
  } catch {
    return false
  }
}

function markSeen (): void {
  try {
    localStorage.setItem(SEEN_KEY, '1')
  } catch {
    /* 隐私模式禁用 localStorage 时只在本次会话生效 */
  }
}

async function keyState (): Promise<'yes' | 'no' | 'unknown'> {
  try {
    const response = await fetch('/api/awbotdsh/welcome', { cache: 'no-store' })
    if (!response.ok) return 'unknown'
    const data: unknown = await response.json().catch(() => null)
    const configured = typeof data === 'object' && data !== null && 'keyConfigured' in data
      ? (data as { keyConfigured?: unknown }).keyConfigured
      : undefined
    if (typeof configured !== 'boolean') return 'unknown'
    return configured ? 'yes' : 'no'
  } catch {
    return 'unknown'
  }
}

export function Welcome ({ complete, openSection, t }: WelcomeProps) {
  const [phase, setPhase] = useState<'checking' | 'show' | 'done' | 'hidden'>('checking')
  const completed = useRef(false)
  const finish = (): void => {
    markSeen()
    if (completed.current) return
    completed.current = true
    complete()
    setPhase('done')
  }

  useEffect(() => {
    let alive = true
    const isAlive = (): boolean => alive
    let attempt = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const check = async (): Promise<void> => {
      if (!isAlive()) return
      if (seen()) {
        finish()
        return
      }
      const state = await keyState()
      if (!isAlive()) return
      if (state === 'yes') {
        finish()
        return
      }
      if (state === 'no') {
        setPhase('show')
        return
      }
      // Host 连接还没就绪：继续探测，不把未知状态当成“未配置”。
      if (attempt++ < 8 && timer === null) {
        timer = setTimeout(() => {
          timer = null
          void check()
        }, attempt < 4 ? 400 : 1200)
      } else if (attempt > 8) {
        setPhase('hidden')
      }
    }
    void check()
    return () => {
      alive = false
      if (timer !== null) clearTimeout(timer)
    }
  }, [])

  if (phase !== 'show') return null
  const go = (section: string): void => {
    finish()
    openSection(section)
  }
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 2147483000, background: 'var(--dsw-alias-bg-mask-3,rgba(15,23,42,.48))', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <div style={{ width: 'min(460px, 100%)', background: 'var(--dsw-alias-bg-layer-2,#fff)', color: 'var(--dsw-alias-label-primary,#111827)', borderRadius: 14, padding: 24, boxShadow: '0 18px 50px rgba(15,23,42,.3)', display: 'flex', flexDirection: 'column', gap: 16, border: '1px solid var(--dsw-alias-border-l2,#d1d5db)' }}>
        <div style={{ fontSize: 18, fontWeight: 650 }}>{t('welcome.title')}</div>
        <div style={{ fontSize: 14, lineHeight: 1.7, color: 'var(--dsw-alias-label-secondary,#374151)' }}>{t('welcome.body')}</div>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
          <button
            type="button"
            style={{ border: '1px solid var(--dsw-alias-border-l2,#d1d5db)', background: 'var(--dsw-alias-bg-layer-3,#fff)', color: 'inherit', borderRadius: 8, padding: '8px 14px', font: 'inherit', cursor: 'pointer' }}
            onClick={() => { go('app-settings') }}
          >{t('welcome.addKey')}</button>
          <button
            type="button"
            style={{ border: '0', background: 'var(--dsw-alias-button-primary-fill,#111827)', color: 'var(--dsw-alias-label-primary-inverted,#fff)', borderRadius: 8, padding: '8px 14px', font: 'inherit', cursor: 'pointer' }}
            onClick={() => { go('account') }}
          >{t('welcome.device')}</button>
        </div>
      </div>
    </div>
  )
}
