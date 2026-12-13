/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- 设置页表单数量固定，行内回调按字段绑定 */
import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import { Button, Input, SegmentedControl, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS } from '../locales.ts'
import { worldRequest, type WorldStatus } from './api.ts'
import styles from './settings.module.css'

type ThemeState = { themes: Array<{ id: string; name: { zh: string; en: string } }>; activeId: string }

export function WorldSettings(props: PropsLocale<typeof NS>) {
  const { t } = props
  const [status, setStatus] = useState<WorldStatus>()
  const [themes, setThemes] = useState<ThemeState>()
  const [result, setResult] = useState<unknown>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState('')
  const [name, setName] = useState('AWBotDSH')
  const [visibility, setVisibility] = useState('PUBLIC')
  const [backupPath, setBackupPath] = useState('')
  const [backupPassword, setBackupPassword] = useState('')
  const [restoreFile, setRestoreFile] = useState('')
  const [restorePassword, setRestorePassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [exportPath, setExportPath] = useState('')

  const refresh = useCallback(async () => {
    setBusy(true); setError('')
    try {
      const data = await worldRequest()
      setStatus(data.status)
      const themed = await worldRequest('themes').catch(() => null)
      if (themed?.result) setThemes(themed.result as ThemeState)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const run = async (action: string, input: Record<string, unknown> = {}) => {
    setBusy(true); setError(''); setResult(undefined)
    try {
      const data = await worldRequest(action, input)
      setResult(data.result)
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally { setBusy(false) }
  }

  const chooseTheme = (id: string) => { void run('theme-set', { id }) }
  const downloadTemplate = () => {
    void (async () => {
      try {
        const data = await worldRequest('theme-template')
        const blob = new Blob([`${JSON.stringify(data.result, null, 2)}\n`], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = 'small-world-theme-template.json'
        document.body.append(link)
        link.click()
        link.remove()
        setTimeout(() => { URL.revokeObjectURL(url) }, 10000)
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    })()
  }

  return <div className={styles.panel} aria-busy={busy}>
    {error && <div className={styles.error} role="alert">{error}</div>}
    <section className={styles.card}>
      <div className={styles.head}>
        <h2>{t('world.status')}</h2>
        <Tag tone={status?.open ? 'success' : 'neutral'}>{status?.open ? t('world.opened') : t('world.closed')}</Tag>
      </div>
      <dl className={styles.facts}>
        <div><dt>{t('world.address')}</dt><dd>{status?.baseUrl || '—'}</dd></div>
        <div><dt>{t('world.dataDir')}</dt><dd>{status?.dataDir || '—'}</dd></div>
      </dl>
      <div className={styles.actions}>
        <Button size="sm" disabled={busy} onClick={() => void run('open')}>{t('world.open')}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run('close')}>{t('world.close')}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run('ipv6')}>{t('world.settingsDiagnose')}</Button>
      </div>
    </section>

    <section className={styles.card}>
      <h2>{t('world.settingsPair')}</h2>
      <div className={styles.form}>
        <Input value={code} inputMode="numeric" maxLength={6} placeholder="000000" aria-label={t('world.code')} onChange={(event: ChangeEvent<HTMLInputElement>) => { setCode(event.target.value) }} />
        <Input value={name} maxLength={80} aria-label={t('world.name')} onChange={(event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }} />
        <Button size="sm" disabled={busy || !/^\d{6}$/.test(code)} onClick={() => void run('pair', { code, name })}>{t('world.settingsPairAction')}</Button>
      </div>
      <SegmentedControl
        id="world-settings-visibility"
        value={visibility}
        label={t('world.settingsVisibility')}
        options={[{ value: 'PUBLIC', label: t('world.visibility_PUBLIC') }, { value: 'FOLLOWERS', label: t('world.visibility_FOLLOWERS') }, { value: 'FRIENDS', label: t('world.visibility_FRIENDS') }]}
        onChange={(value: string) => { setVisibility(value); void run('visibility', { visibility: value }) }}
      />
    </section>

    <section className={styles.card}>
      <h2>{t('world.settingsBackup')}</h2>
      <div className={styles.form}>
        <Input value={backupPath} placeholder={t('world.settingsDestination')} aria-label={t('world.settingsDestination')} onChange={(event: ChangeEvent<HTMLInputElement>) => { setBackupPath(event.target.value) }} />
        <Input type="password" value={backupPassword} placeholder={t('world.settingsPassword')} aria-label={t('world.settingsPassword')} onChange={(event: ChangeEvent<HTMLInputElement>) => { setBackupPassword(event.target.value) }} />
        <Button size="sm" disabled={busy || !backupPath || backupPassword.length < 10} onClick={() => void run('backup', { destination: backupPath, password: backupPassword })}>{t('world.settingsCreateBackup')}</Button>
      </div>
      <div className={styles.form}>
        <Input value={restoreFile} placeholder={t('world.settingsFilename')} aria-label={t('world.settingsFilename')} onChange={(event: ChangeEvent<HTMLInputElement>) => { setRestoreFile(event.target.value) }} />
        <Input type="password" value={restorePassword} placeholder={t('world.settingsPassword')} aria-label={t('world.settingsPassword')} onChange={(event: ChangeEvent<HTMLInputElement>) => { setRestorePassword(event.target.value) }} />
        <Input value={confirmation} placeholder={t('world.settingsConfirmation')} aria-label={t('world.settingsConfirmation')} onChange={(event: ChangeEvent<HTMLInputElement>) => { setConfirmation(event.target.value) }} />
        <Button size="sm" variant="outline" disabled={busy || !restoreFile || restorePassword.length < 10} onClick={() => void run('restore-inspect', { filename: restoreFile, password: restorePassword })}>{t('world.settingsInspect')}</Button>
        <Button size="sm" variant="outline" disabled={busy || !restoreFile || restorePassword.length < 10 || !confirmation} onClick={() => void run('restore', { filename: restoreFile, password: restorePassword, confirmation })}>{t('world.settingsRestoreAction')}</Button>
      </div>
    </section>

    <section className={styles.card}>
      <div className={styles.head}>
        <h2>{t('world.appearance')}</h2>
        <Button size="sm" variant="ghost" disabled={busy} onClick={downloadTemplate}>{t('world.settingsTemplate')}</Button>
      </div>
      <div className={styles.themes}>
        {themes?.themes.map(theme => <button key={theme.id} type="button" className={theme.id === themes.activeId ? styles.themeActive : styles.theme} disabled={busy} onClick={() => { chooseTheme(theme.id) }}>
          {theme.name.zh}
        </button>)}
      </div>
    </section>

    <section className={styles.card}>
      <h2>{t('world.settingsSource')}</h2>
      <div className={styles.form}>
        <Input value={exportPath} placeholder={t('world.settingsExportPath')} aria-label={t('world.settingsExportPath')} onChange={(event: ChangeEvent<HTMLInputElement>) => { setExportPath(event.target.value) }} />
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run('source-state')}>{t('world.settingsSourceState')}</Button>
        <Button size="sm" disabled={busy || !exportPath} onClick={() => void run('source-export', { destination: exportPath })}>{t('world.settingsExportSource')}</Button>
      </div>
    </section>

    {result !== undefined && <pre className={styles.pre}>{JSON.stringify(result, null, 2)}</pre>}
  </div>
}
