/**
 * AI 邮箱面板（React）：账号、自动化、分身绑定、处理记录与回信草稿。
 *
 * 全部读写走本插件自己的 Host 路由 `/api/intelligent-work/mail`（POST，`{ mailAction, ...input }`）；
 * 口令由 Host 写入宿主凭据服务，面板只提交一次、不读回。
 */
import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS as InsightNS } from './locales.ts'
import { MAIL_PROVIDER_PRESETS, type MailProviderPreset } from './mail-providers.ts'

const API = '/api/intelligent-work/mail'

interface MailAccount {
  id: string
  name: string
  email: string
  protocol: string
  enabled: boolean
  status: string
  imapHost: string | null
  imapPort: number | null
  smtpHost: string | null
  smtpPort: number | null
  encryption: string
  lastErrorCode: string | null
  lastErrorText?: string | null
  processed24h?: number
}
interface MailRecord {
  id: string
  subject: string
  fromAddress: string
  action: string
  status: string
  summary?: string | null
  errorCode?: string | null
  receivedAt: string
}
interface MailDraft { id: string; subject: string; body: string; toAddress: string; status: string }
interface MailAutomation { id: string; autoRead: boolean; unreadOnly: boolean; actions: string[]; intervalMinutes: number }
interface MailPage { list: MailRecord[]; total: number; page: number; pageSize: number; hasMore: boolean }
interface MailBinding { id: string; twinId: string; twin?: { name: string } | null }

const EMPTY_PAGE: MailPage = { list: [], total: 0, page: 1, pageSize: 10, hasMore: false }
const EMPTY_FORM = { name: '', email: '', secret: '', imapHost: '', imapPort: '993', smtpHost: '', smtpPort: '465', encryption: 'SSL', protocol: 'IMAP', provider: '' }

async function mail<T>(action: string, input: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mailAction: action, ...input }),
  })
  const data = await response.json().catch(() => null) as { error?: string } & T | null
  if (!data || data.error) throw new Error(data?.error || `请求失败（HTTP ${response.status}）`)
  return data
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
    <span style={{ color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>{label}</span>
    {children}
  </label>
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: 16, borderRadius: 'var(--dsw-radius-md,10px)', border: '1px dashed var(--dsw-alias-border-l2,#d1d5db)', color: 'var(--dsw-alias-label-tertiary,#6b7280)', fontSize: 13 }}>{children}</div>
}

const card = { padding: 16, borderRadius: 'var(--dsw-radius-lg,12px)', border: '1px solid var(--dsw-alias-border-l2,#e5e7eb)', background: 'var(--dsw-alias-bg-layer-2,#fff)', display: 'flex', flexDirection: 'column' as const, gap: 12 }
const row = { display: 'flex', gap: 8, alignItems: 'center' as const, flexWrap: 'wrap' as const }
const sectionTitle = { margin: 0, fontSize: 14, fontWeight: 600 as const }

/**
 * 邮箱主面板：左侧账号列表，右侧当前账号的自动化、分身绑定、处理记录与草稿。
 * @param props - 插件的本地化 props（`t`）与可选的初始账号。
 */
export function MailboxPanel(props: PropsLocale<typeof InsightNS> & { initialAccountId?: string }): React.ReactNode {
  const { t } = props
  const [accounts, setAccounts] = useState<MailAccount[]>([])
  const [selected, setSelected] = useState(props.initialAccountId ?? '')
  const [records, setRecords] = useState<MailPage>(EMPTY_PAGE)
  const [drafts, setDrafts] = useState<MailDraft[]>([])
  const [bindings, setBindings] = useState<MailBinding[]>([])
  const [automation, setAutomation] = useState<MailAutomation | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  /** 正在编辑的账号 id；空表示新增。 */
  const [editingId, setEditingId] = useState('')
  const [form, setForm] = useState<Record<string, string>>(EMPTY_FORM)
  const [draftEdit, setDraftEdit] = useState<MailDraft | null>(null)
  const [twinDraft, setTwinDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const rows = await mail<MailAccount[]>('accounts')
      setAccounts(rows)
      const id = rows.some(item => item.id === selected) ? selected : rows[0]?.id || ''
      setSelected(id)
      if (id) {
        const [recordPage, draftRows, bindingRows, automationRow] = await Promise.all([
          mail<MailPage>('records', { accountId: id, page: '1', pageSize: '10' }),
          mail<MailDraft[]>('drafts', { accountId: id }),
          mail<MailBinding[]>('bindings', { id }),
          // 引擎返回单个设置对象；兼容早期返回数组的宿主。
          mail<MailAutomation | MailAutomation[]>('automation', { id }),
        ])
        setRecords(recordPage); setDrafts(draftRows); setBindings(bindingRows)
        setAutomation(Array.isArray(automationRow) ? (automationRow[0] ?? null) : (automationRow ?? null))
      } else {
        setRecords(EMPTY_PAGE); setDrafts([]); setBindings([]); setAutomation(null)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [selected])

  useEffect(() => { void load() }, [load])

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true); setError(''); setNotice('')
    try { await action(); setNotice(t('mailSuccess')); await load() }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }

  const account = accounts.find(item => item.id === selected)

  /** 测试连接：把收信/发信两端的实际结果直接显示给用户，而不是只留错误码。 */
  const testAccount = async (item: MailAccount) => {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await mail('test-account', { id: item.id }) as {
        incoming: boolean; incomingMessage: string; outgoing: boolean; outgoingMessage: string
      }
      const lines = [
        `${result.incoming ? '✓' : '✗'} ${t('imapHost')}：${result.incomingMessage}`,
        `${result.outgoing ? '✓' : '✗'} ${t('smtpHost')}：${result.outgoingMessage}`,
      ]
      // 先刷新列表再写提示：load() 会清空提示，顺序反了用户就看不到结果。
      await load()
      if (result.incoming && result.outgoing) setNotice(lines.join('　'))
      else setError(lines.join('　'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }

  /** 预填表单进入编辑态；口令不回显，留空即不改动。 */
  const startEdit = (item: MailAccount) => {
    setEditingId(item.id)
    setShowCreate(true)
    setForm({
      ...EMPTY_FORM, id: item.id, provider: '', name: item.name, email: item.email,
      imapHost: item.imapHost ?? '', imapPort: item.imapPort === null ? '' : String(item.imapPort),
      smtpHost: item.smtpHost ?? '', smtpPort: item.smtpPort === null ? '' : String(item.smtpPort),
      encryption: item.encryption, protocol: item.protocol,
    })
  }

  /** 删除账号：二次确认后连口令一起清理。 */
  const removeAccount = async (item: MailAccount) => {
    if (!window.confirm(t('mailDeleteConfirm'))) return
    await run(() => mail('remove-account', { id: item.id }))
    if (selected === item.id) setSelected('')
  }
  const set = (key: string, value: string) => { setForm(current => ({ ...current, [key]: value })) }

  // 表单只有一个加密字段：任一服务是 STARTTLS 就统一 STARTTLS 并用明文端口，否则统一 SSL。
  const applyPreset = (preset: MailProviderPreset | null) => {
    if (!preset) { set('provider', ''); return }
    const starttls = preset.imap.security === 'starttls' || preset.smtp.security === 'starttls'
    setForm(current => ({
      ...current,
      provider: preset.id,
      protocol: preset.protocol,
      encryption: starttls ? 'STARTTLS' : 'SSL',
      imapHost: preset.imap.host,
      imapPort: String(starttls ? preset.imap.plainPort : preset.imap.sslPort),
      smtpHost: preset.smtp.host,
      smtpPort: String(starttls ? preset.smtp.plainPort : preset.smtp.sslPort),
    }))
  }
  const preset: MailProviderPreset | undefined = MAIL_PROVIDER_PRESETS.find(item => item.id === form.provider)

  const accountList = accounts.map(item =>
    <button key={item.id} type="button" aria-pressed={item.id === selected}
      onClick={() => { setSelected(item.id) }}
      style={{
        display: 'grid', gap: 4, padding: 12, textAlign: 'left', cursor: 'pointer', font: 'inherit',
        borderRadius: 'var(--dsw-radius-lg,12px)', border: 0,
        background: item.id === selected ? 'var(--dsw-alias-bg-layer-2,#fff)' : 'transparent',
        boxShadow: item.id === selected ? 'inset 3px 0 var(--dsw-alias-state-business-primary,#2563eb)' : 'none',
        color: 'inherit',
      }}>
      <strong>{item.name}</strong>
      <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary,#6b7280)' }}>{item.email}</span>
      <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#9ca3af)' }}>{`${item.status} · ${item.processed24h || 0} / 24h`}</span>
      <span style={{ ...row, gap: 6 }} onClick={(event) => { event.stopPropagation() }}>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { startEdit(item) }}>{t('edit')}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void removeAccount(item) }}>{t('delete')}</Button>
      </span>
    </button>)

  const draftList = drafts.map(draft =>
    <article key={draft.id} style={{ ...card, padding: 12 }}>
      <strong>{draft.subject || t('mailNoSubject')}</strong>
      <p style={{ margin: 0, fontSize: 12 }}>{`${draft.toAddress} · ${draft.status}`}</p>
      <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{draft.body}</p>
      {draft.status === 'DRAFT' && <div style={row}>
        <Button size="sm" onClick={() => { setDraftEdit(draft) }}>{t('edit')}</Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => mail('send-draft', { id: draft.id }))}>{t('send')}</Button>
        <Button size="sm" disabled={busy} onClick={() => void run(() => mail('delete-draft', { id: draft.id }))}>{t('delete')}</Button>
      </div>}
    </article>)

  let content: React.ReactNode = <Empty>{t('mailNoAccounts')}</Empty>
  if (loading) content = <div style={{ fontSize: 13, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>{t('loading')}</div>
  else if (accounts.length && account) {
    content = <div style={{ display: 'grid', gridTemplateColumns: '220px minmax(0,1fr)', gap: 16, alignItems: 'start' }}>
      <aside style={{ display: 'grid', gap: 6 }} aria-label={t('mailAccounts')}>{accountList}</aside>
      <div style={{ ...card, gap: 16 }}>
        <div style={{ ...row, justifyContent: 'space-between' }}>
          <div><h3 style={sectionTitle}>{account.name}</h3><p style={{ margin: 0, fontSize: 12 }}>{account.email}</p></div>
          <div style={row}>
            <Button size="sm" disabled={busy} onClick={() => void testAccount(account)}>{t('testMail')}</Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => mail('sync', { id: account.id }))}>{t('syncMail')}</Button>
          </div>
        </div>
        {(account.lastErrorText || account.lastErrorCode) && <p style={{ margin: 0, color: 'var(--dsw-alias-state-error-primary,#b91c1c)', fontSize: 12 }}>{account.lastErrorText || account.lastErrorCode}</p>}

        <section style={{ display: 'grid', gap: 8, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2,#e5e7eb)' }}>
          <div style={{ ...row, justifyContent: 'space-between' }}>
            <h3 style={sectionTitle}>{t('mailAutomation')}</h3>
            <Button size="sm" disabled={busy} onClick={() => void run(async () => {
              const next = automation
                ? { ...automation, id: account.id, autoRead: !automation.autoRead }
                : { autoRead: true, unreadOnly: true, actions: ['DRAFT', 'SUMMARY'], intervalMinutes: 15 }
              await mail('save-automation', { id: account.id, ...next })
            })}>{automation?.autoRead ? t('mailAutoOn') : t('mailAutoOff')}</Button>
          </div>
          <p style={{ margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>{t('mailAutoHint')}</p>
          {automation && <div style={row}>
            <label><input type="checkbox" checked={automation.unreadOnly}
              onChange={(event: ChangeEvent<HTMLInputElement>) => void run(() => mail('save-automation', { ...automation, id: account.id, unreadOnly: event.target.checked }))} /> {t('unreadOnly')}</label>
            <label><input type="checkbox" checked={automation.actions.includes('SUMMARY')}
              onChange={(event: ChangeEvent<HTMLInputElement>) => void run(() => mail('save-automation', { ...automation, id: account.id, actions: event.target.checked ? ['DRAFT', 'SUMMARY'] : ['DRAFT'] }))} /> {t('mailSummary')}</label>
            <label><input type="checkbox" checked={automation.actions.includes('DRAFT')}
              onChange={(event: ChangeEvent<HTMLInputElement>) => void run(() => mail('save-automation', { ...automation, id: account.id, actions: event.target.checked ? ['DRAFT', 'SUMMARY'] : ['SUMMARY'] }))} /> {t('mailDraft')}</label>
          </div>}
        </section>

        <section style={{ display: 'grid', gap: 8, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2,#e5e7eb)' }}>
          <h3 style={sectionTitle}>{t('mailAiBinding')}</h3>
          <p style={{ margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>{t('mailBindingHint')}</p>
          {bindings.length
            ? bindings.map(binding => <p key={binding.id} style={{ margin: 0 }}>{binding.twin?.name || binding.twinId}</p>)
            : <p style={{ margin: 0, fontSize: 12 }}>{t('mailNoBinding')}</p>}
          <div style={row}>
            <Input aria-label={t('twinId')} placeholder={t('twinId')} value={twinDraft}
              onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => { setTwinDraft(event.target.value) }} />
            <Button size="sm" disabled={busy || !twinDraft.trim()} onClick={() => void run(async () => {
              await mail('save-binding', { id: account.id, twinId: twinDraft.trim() }); setTwinDraft('')
            })}>{t('save')}</Button>
          </div>
        </section>

        <section style={{ display: 'grid', gap: 8, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2,#e5e7eb)' }}>
          <h3 style={sectionTitle}>{`${t('mailRecords')} · ${records.total}`}</h3>
          {records.list.length
            ? records.list.map(record => <article key={record.id} style={{ ...card, padding: 12 }}>
              <strong>{record.subject || t('mailNoSubject')}</strong>
              <p style={{ margin: 0, fontSize: 12 }}>{`${record.fromAddress} · ${record.action} · ${record.status}`}</p>
              {record.summary && <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{record.summary}</p>}
              {record.errorCode && <p style={{ margin: 0, color: 'var(--dsw-alias-state-error-primary,#b91c1c)', fontSize: 12 }}>{record.errorCode}</p>}
            </article>)
            : <Empty>{t('mailNoRecords')}</Empty>}
        </section>

        <section style={{ display: 'grid', gap: 8, paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l2,#e5e7eb)' }}>
          <h3 style={sectionTitle}>{`${t('mailDrafts')} · ${drafts.length}`}</h3>
          {draftList.length ? draftList : <Empty>{t('mailNoDrafts')}</Empty>}
        </section>
      </div>
    </div>
  }

  return <section style={{ display: 'grid', gap: 16, padding: 16, maxWidth: 1080 }}>
    <div style={{ ...row, justifyContent: 'space-between' }}>
      <div>
        <h2 style={{ margin: 0, fontSize: 17 }}>{t('mailbox')}</h2>
        <p style={{ margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>{t('mailboxHint')}</p>
      </div>
      <div style={row}>
        <Button size="sm" disabled={busy || loading} onClick={() => void run(load)}>{t('refresh')}</Button>
        <Button size="sm" variant="primary" onClick={() => { setShowCreate(value => { if (value) { setEditingId(''); setForm(EMPTY_FORM) } return !value }) }}>{showCreate ? t('cancel') : t('addMailAccount')}</Button>
      </div>
    </div>
    {error && <p role="alert" style={{ margin: 0, color: 'var(--dsw-alias-state-error-primary,#b91c1c)', fontSize: 13 }}>{error}</p>}
    {notice && <p role="status" style={{ margin: 0, color: 'var(--dsw-alias-state-success-primary,#047857)', fontSize: 13 }}>{notice}</p>}

    {showCreate && <form style={card} onSubmit={(event) => {
      event.preventDefault()
      void run(async () => {
        await mail('create-account', form)
        setShowCreate(false)
        setEditingId('')
        setForm(EMPTY_FORM)
      })
    }}>
      <h3 style={{ margin: 0, fontSize: 14 }}>{editingId ? t('mailEditAccount') : t('addMailAccount')}</h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 12 }}>
        <Field label={t('mailProvider')}>
          <select value={form.provider || '__custom__'} onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            applyPreset(MAIL_PROVIDER_PRESETS.find(item => item.id === event.target.value) ?? null)
          }}>
            {(['personal', 'business'] as const).map(group =>
              <optgroup key={group} label={t(group === 'personal' ? 'mailProviderPersonal' : 'mailProviderBusiness')}>
                {MAIL_PROVIDER_PRESETS.filter(item => item.group === group).map(item =>
                  <option key={item.id} value={item.id}>{item.label}</option>)}
              </optgroup>)}
            <option value="__custom__">{t('mailProviderCustom')}</option>
          </select>
        </Field>
        {([['name', 'mailName'], ['email', 'mailEmail'], ['secret', 'mailSecret'], ['imapHost', 'imapHost'], ['imapPort', 'imapPort'], ['smtpHost', 'smtpHost'], ['smtpPort', 'smtpPort']] as const).map(([key, label]) =>
          <Field key={key} label={t(label)}>
            <Input type={key === 'secret' ? 'password' : key.endsWith('Port') ? 'number' : 'text'} value={form[key]}
              onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => { set(key, event.target.value) }} />
          </Field>)}
        <Field label={t('protocol')}>
          <select value={form.protocol} onChange={(event: ChangeEvent<HTMLSelectElement>) => { set('protocol', event.target.value) }}>
            <option value="IMAP">IMAP</option>
          </select>
        </Field>
        <Field label={t('encryption')}>
          <select value={form.encryption} onChange={(event: ChangeEvent<HTMLSelectElement>) => { set('encryption', event.target.value) }}>
            {['SSL', 'STARTTLS'].map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </Field>
      </div>
      {preset && <p style={{ margin: 0, fontSize: 12, color: 'var(--dsw-alias-label-tertiary,#6b7280)' }}>{preset.hint}</p>}
      <div style={row}><Button type="submit" disabled={busy}>{t('saveMailAccount')}</Button></div>
    </form>}

    {content}

    {draftEdit && <div style={card}>
      <h3 style={sectionTitle}>{t('editDraft')}</h3>
      <Field label={t('subject')}>
        <Input value={draftEdit.subject} onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => { setDraftEdit({ ...draftEdit, subject: event.target.value }) }} />
      </Field>
      <Field label={t('body')}>
        <textarea value={draftEdit.body} onChange={(event: ChangeEvent<HTMLTextAreaElement>) => { setDraftEdit({ ...draftEdit, body: event.target.value }) }}
          style={{ minHeight: 160, padding: '8px 10px', border: '1px solid var(--dsw-alias-border-l3,#d1d5db)', borderRadius: 'var(--dsw-radius-md,8px)', background: 'var(--dsw-alias-bg-layer-1,#fff)', color: 'inherit', font: 'inherit' }} />
      </Field>
      <div style={row}>
        <Button disabled={busy} onClick={() => void run(async () => {
          await mail('update-draft', { id: draftEdit.id, subject: draftEdit.subject, body: draftEdit.body })
          setDraftEdit(null)
        })}>{t('save')}</Button>
        <Button onClick={() => { setDraftEdit(null) }}>{t('cancel')}</Button>
      </div>
    </div>}
  </section>
}
