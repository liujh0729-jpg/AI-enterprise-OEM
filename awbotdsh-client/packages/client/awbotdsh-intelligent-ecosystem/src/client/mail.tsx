/**
 * AI 邮箱面板（React）：统一收件箱与会话、账号、写信、规则、模板、通讯录、文件夹与附件。
 *
 * 全部读写走本插件自己的 Host 路由 `/api/intelligent-work/mail`（POST，`{ mailAction, ...input }`）；
 * 口令由 Host 写入宿主凭据服务，面板只提交一次、不读回。正文只在打开邮件时实时读取。
 */
import { useCallback, useEffect, useState, type ChangeEvent } from 'react'
import { Button, Checkbox, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS as InsightNS } from './locales.ts'
import { MAIL_PROVIDER_PRESETS, type MailProviderPreset } from './mail-providers.ts'
import css from './mail.module.css'

const API = '/api/intelligent-work/mail'
const ALL = '__all__'
const PAGE = 100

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
  signature?: string
  unreadCount?: number
  autoSend?: boolean
  autoSendDailyLimit?: number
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
interface MailDraft {
  id: string
  subject: string
  body: string
  toAddress: string
  cc?: string
  bcc?: string
  sendAt?: string | null
  status: string
}
interface MailAutomation { id: string; autoRead: boolean; unreadOnly: boolean; actions: string[]; intervalMinutes: number }
interface MailPage { list: MailRecord[]; total: number; page: number; pageSize: number; hasMore: boolean }
interface MailBinding { id: string; twinId: string; twin?: { name: string } | null }
interface MailIndexItem {
  accountId: string
  accountName: string
  key: string
  subject: string
  fromAddress: string
  fromName: string
  receivedAt: string
  unread: boolean
  hasAttachments: boolean
  folder: string
}
interface MailThread {
  threadKey: string
  subject: string
  fromAddress: string
  fromName: string
  accountId: string
  accountName: string
  count: number
  unread: boolean
  lastAt: string
  items: MailIndexItem[]
}
interface MailMessageDetail extends MailIndexItem { text: string }
interface MailAttachment { part: string; name: string; size: number; type: string }
interface MailRule {
  id: string
  accountId: string
  name: string
  matchSender: string
  matchSubject: string
  matchHasAttachment: boolean
  action: 'skip' | 'summary' | 'draft' | 'auto_read'
  enabled: boolean
}
interface MailTemplate { id: string; accountId: string; name: string; subject: string; body: string }
interface MailContact { address: string; name: string; accountId: string; count: number; lastSeenAt: string }

const EMPTY_PAGE: MailPage = { list: [], total: 0, page: 1, pageSize: 10, hasMore: false }
const EMPTY_FORM = {
  name: '', email: '', secret: '', imapHost: '', imapPort: '993', smtpHost: '', smtpPort: '465',
  encryption: 'SSL', protocol: 'IMAP', provider: '',
}
const EMPTY_COMPOSE = {
  accountId: '', to: '', cc: '', bcc: '', subject: '', body: '', scheduleAt: '',
  templateId: '', useSignature: true, serverDraft: false,
}
const EMPTY_RULE = { id: '', name: '', matchSender: '', matchSubject: '', matchHasAttachment: false, action: 'draft', enabled: true }
const EMPTY_TEMPLATE = { id: '', name: '', subject: '', body: '' }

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

/** 宿主可能返回非数组的兜底：列表一律按数组读。 */
async function mailList<T>(action: string, input: Record<string, unknown> = {}): Promise<T[]> {
  const rows = await mail<unknown>(action, input)
  return Array.isArray(rows) ? rows as T[] : []
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className={css.field}>
    <span className={css.fieldLabel}>{label}</span>
    {children}
  </label>
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className={css.empty}>{children}</div>
}

/**
 * 邮箱主面板：左栏为统一收件箱与账号，右侧随选择展示会话列表或账号详情。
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
  const [rules, setRules] = useState<MailRule[]>([])
  const [templates, setTemplates] = useState<MailTemplate[]>([])
  const [contacts, setContacts] = useState<MailContact[]>([])
  const [threads, setThreads] = useState<MailThread[]>([])
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [message, setMessage] = useState<MailMessageDetail | null>(null)
  const [attachments, setAttachments] = useState<MailAttachment[]>([])
  const [folderRows, setFolderRows] = useState<string[]>([])
  const [folderPick, setFolderPick] = useState('')
  const [folderMessages, setFolderMessages] = useState<MailIndexItem[]>([])
  const [showCreate, setShowCreate] = useState(false)
  /** 正在编辑的账号 id；空表示新增。 */
  const [editingId, setEditingId] = useState('')
  const [form, setForm] = useState<Record<string, string>>(EMPTY_FORM)
  const [draftEdit, setDraftEdit] = useState<MailDraft | null>(null)
  const [draftTemplate, setDraftTemplate] = useState('')
  const [compose, setCompose] = useState<Record<string, string | boolean> | null>(null)
  const [ruleDraft, setRuleDraft] = useState<Record<string, string | boolean> | null>(null)
  const [templateDraft, setTemplateDraft] = useState<Record<string, string> | null>(null)
  const [meta, setMeta] = useState({ signature: '', autoSend: false, autoSendDailyLimit: '10' })
  const [twinDraft, setTwinDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const fetchThreads = useCallback(async (nextQuery: string, nextOffset: number): Promise<MailThread[]> =>
    mailList<MailThread>('threads', {
      limit: PAGE, pageSize: 40, offset: nextOffset, ...(nextQuery.trim() === '' ? {} : { query: nextQuery }),
    }), [])

  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const rows = await mailList<MailAccount>('accounts')
      setAccounts(rows)
      const id = selected === ALL || rows.some(item => item.id === selected) ? selected : rows[0]?.id || ''
      setSelected(id)
      const [templateRows, contactRows] = await Promise.all([
        mailList<MailTemplate>('templates', id && id !== ALL ? { accountId: id } : {}),
        mailList<MailContact>('contacts'),
      ])
      setTemplates(templateRows); setContacts(contactRows)
      if (id === ALL) {
        setThreads(await fetchThreads(query, 0))
        setOffset(0)
        setRecords(EMPTY_PAGE); setDrafts([]); setBindings([]); setAutomation(null); setRules([])
        return
      }
      if (id) {
        const [recordPage, draftRows, bindingRows, automationRow, ruleRows] = await Promise.all([
          mail<MailPage>('records', { accountId: id, page: '1', pageSize: '10' }),
          mailList<MailDraft>('drafts', { accountId: id }),
          mailList<MailBinding>('bindings', { id }),
          // 引擎返回单个设置对象；兼容早期返回数组的宿主。
          mail<MailAutomation | MailAutomation[]>('automation', { id }),
          mailList<MailRule>('rules', { id }),
        ])
        setRecords(recordPage); setDrafts(draftRows); setBindings(bindingRows); setRules(ruleRows)
        setAutomation(Array.isArray(automationRow) ? (automationRow[0] ?? null) : automationRow)
        const current = rows.find(item => item.id === id)
        setMeta({
          signature: current?.signature ?? '',
          autoSend: current?.autoSend === true,
          autoSendDailyLimit: String(current?.autoSendDailyLimit ?? 10),
        })
      } else {
        setRecords(EMPTY_PAGE); setDrafts([]); setBindings([]); setAutomation(null); setRules([])
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [selected, query, fetchThreads])

  useEffect(() => { void load() }, [load])

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true); setError(''); setNotice('')
    try { await action(); setNotice(t('mailSuccess')); await load() }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }

  const account = accounts.find(item => item.id === selected)
  const totalUnread = accounts.reduce((sum, item) => sum + (item.unreadCount ?? 0), 0)

  /** 测试连接：把收信/发信两端的实际结果直接显示给用户，而不是只留错误码。 */
  const testAccount = async (item: MailAccount) => {
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await mail('test-account', { id: item.id }) as {
        incoming: boolean
        incomingMessage: string
        outgoing: boolean
        outgoingMessage: string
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

  const search = async (nextOffset = 0, append = false) => {
    setBusy(true); setError('')
    try {
      const rows = await fetchThreads(query, nextOffset)
      setThreads((current) => {
        if (!append) return rows
        const merged = new Map(current.map(thread => [thread.threadKey, thread]))
        for (const thread of rows) merged.set(thread.threadKey, thread)
        return [...merged.values()]
      })
      setOffset(nextOffset)
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }

  const openMessage = async (item: { accountId: string; key: string; folder: string }) => {
    setBusy(true); setError(''); setAttachments([])
    try {
      setMessage(await mail<MailMessageDetail>('message', { id: item.accountId, key: item.key, folder: item.folder }))
      // 归档入口需要文件夹清单；失败不影响正文展示。
      const folders = await mailList<{ path: string }>('folders', { id: item.accountId }).catch(() => [])
      setFolderRows(folders.map(folder => folder.path))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }

  const loadAttachments = async () => {
    if (!message) return
    try {
      setAttachments(await mailList<MailAttachment>('attachments', {
        id: message.accountId, key: message.key, folder: message.folder,
      }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
  }

  const saveAttachment = async (attachment: MailAttachment) => {
    if (!message) return
    setBusy(true); setError(''); setNotice('')
    try {
      const saved = await mail<{ path: string; bytes: number }>('download-attachment', {
        id: message.accountId, key: message.key, folder: message.folder, part: attachment.part, name: attachment.name,
      })
      setNotice(`${t('mailSavedTo')} ${saved.path}`)
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }

  const loadFolders = async (item: MailAccount) => {
    setBusy(true); setError('')
    try {
      const rows = await mailList<{ path: string; name: string }>('folders', { id: item.id })
      setFolderRows(rows.map(folder => folder.path))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }

  const openFolder = async (item: MailAccount, folder: string) => {
    setBusy(true); setError(''); setFolderPick(folder)
    try {
      const rows = await mailList<Record<string, unknown>>('folder-messages', { id: item.id, folder, limit: 20 })
      const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')
      setFolderMessages(rows.map(row => ({
        accountId: item.id,
        accountName: item.name,
        folder,
        key: textOf(row.key),
        subject: textOf(row.subject),
        fromAddress: textOf(row.fromAddress),
        fromName: textOf(row.fromName),
        receivedAt: textOf(row.receivedAt),
        unread: row.unread === true,
        hasAttachments: row.hasAttachments === true,
      })))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }

  const archive = async (to: string) => {
    if (!message) return
    await run(() => mail('archive', { id: message.accountId, key: message.key, folder: message.folder, to }))
    setMessage(null)
  }

  const ruleActionLabel = (action: string): string => {
    const labels: Record<string, string> = {
      skip: t('mailRuleAction_skip'),
      summary: t('mailRuleAction_summary'),
      draft: t('mailRuleAction_draft'),
      auto_read: t('mailRuleAction_auto_read'),
    }
    return labels[action] ?? action
  }

  const fillPlaceholders = (text: string): string => {
    const now = new Date()
    return text
      .replace(/\{\{日期\}\}/g, now.toLocaleDateString())
      .replace(/\{\{时间\}\}/g, now.toLocaleTimeString())
      .replace(/\{\{账号\}\}/g, account?.email ?? '')
  }

  const openCompose = (accountId?: string) => {
    const target = accountId && accountId !== ALL ? accountId : (accounts[0]?.id ?? '')
    if (target === '') { setError(t('mailNoAccounts')); return }
    setCompose({ ...EMPTY_COMPOSE, accountId: target })
  }

  const submitCompose = async (sendNow: boolean) => {
    if (!compose) return
    const scheduled = String(compose.scheduleAt ?? '').trim()
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await mail<MailDraft & { serverDraftError?: string }>('compose', {
        ...compose, sendNow, scheduleAt: sendNow ? '' : scheduled,
      })
      setCompose(null)
      await load()
      if (result.serverDraftError) setError(`${t('mailServerDraftFailed')}：${result.serverDraftError}`)
      else setNotice(t('mailSuccess'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }

  const applyComposeTemplate = (templateId: string) => {
    const template = templates.find(item => item.id === templateId)
    if (!template || !compose) { setCompose(current => current ? { ...current, templateId } : current); return }
    setCompose(current => current ? {
      ...current, templateId, subject: fillPlaceholders(template.subject), body: fillPlaceholders(template.body),
    } : current)
  }

  const applyDraftTemplate = () => {
    const template = templates.find(item => item.id === draftTemplate)
    if (!template || !draftEdit) return
    setDraftEdit({
      ...draftEdit,
      subject: fillPlaceholders(template.subject) || draftEdit.subject,
      body: fillPlaceholders(template.body) || draftEdit.body,
    })
  }

  const accountList = accounts.map(item => {
    const select = () => { setSelected(item.id); setMessage(null); setFolderMessages([]); setFolderPick('') }
    return <div key={item.id} role="button" tabIndex={0} aria-pressed={item.id === selected}
      className={css.accountItem}
      onClick={select}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        select()
      }}>
      <span className={css.accountName}>
        <strong>{item.name}</strong>
        {(item.unreadCount ?? 0) > 0 && <span className={css.badge}>{item.unreadCount}</span>}
      </span>
      <span className={css.accountMeta}>{item.email}</span>
      <span className={`${css.accountMeta} ${css.accountMetaTertiary}`}>{`${item.status} · ${item.processed24h || 0} / 24h`}</span>
      <span className={css.accountActions} onClick={(event) => { event.stopPropagation() }}>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { startEdit(item) }}>{t('edit')}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void removeAccount(item) }}>{t('delete')}</Button>
      </span>
    </div>
  })

  const draftList = drafts.map(draft =>
    <article key={draft.id} className={css.tile}>
      <strong>{draft.subject || t('mailNoSubject')}</strong>
      <p className={css.muted}>
        {`${draft.toAddress}${draft.cc ? ` · CC ${draft.cc}` : ''} · ${draft.status}`}
        {draft.sendAt ? ` · ${t('mailScheduledAt')} ${new Date(draft.sendAt).toLocaleString()}` : ''}
      </p>
      <p className={css.bodyText}>{draft.body}</p>
      {draft.status === 'DRAFT' && <div className={css.row}>
        <Button size="sm" onClick={() => { setDraftEdit(draft); setDraftTemplate('') }}>{t('edit')}</Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(() => mail('send-draft', { id: draft.id }))}>{t('send')}</Button>
        <Button size="sm" disabled={busy} onClick={() => void run(() => mail('delete-draft', { id: draft.id }))}>{t('delete')}</Button>
      </div>}
    </article>)

  const ruleList = rules.map(rule =>
    <article key={rule.id} className={css.tile}>
      <strong>{rule.name}{rule.enabled ? '' : ` ${t('mailRuleDisabled')}`}</strong>
      <p className={css.muted}>{`${rule.matchSender ? `${t('mailRuleSender')}: ${rule.matchSender}` : ''} ${rule.matchSubject ? `${t('mailRuleSubject')}: ${rule.matchSubject}` : ''} ${rule.matchHasAttachment ? t('mailRuleAttachment') : ''}`}</p>
      <p className={css.muted}>{`${t('mailRuleAction')}: ${ruleActionLabel(rule.action)}`}</p>
      <div className={css.row}>
        <Button size="sm" onClick={() => { setRuleDraft({ ...rule }) }}>{t('edit')}</Button>
        <Button size="sm" disabled={busy} onClick={() => void run(() => mail('save-rule', { ...rule, enabled: !rule.enabled }))}>
          {rule.enabled ? t('mailDisable') : t('mailEnable')}
        </Button>
        <Button size="sm" disabled={busy} onClick={() => void run(() => mail('remove-rule', { id: rule.id }))}>{t('delete')}</Button>
      </div>
    </article>)

  const templateList = templates.map(template =>
    <article key={template.id} className={css.tile}>
      <strong>{template.name}</strong>
      <p className={css.muted}>{template.subject}</p>
      <div className={css.row}>
        <Button size="sm" onClick={() => { setTemplateDraft({ ...template }) }}>{t('edit')}</Button>
        <Button size="sm" disabled={busy} onClick={() => void run(() => mail('remove-template', { id: template.id }))}>{t('delete')}</Button>
      </div>
    </article>)

  const messageCard = message ? <div className={css.tile}>
    <div className={`${css.row} ${css.rowBetween}`}>
      <h3 className={css.sectionTitle}>{message.subject || t('mailNoSubject')}</h3>
      <Button size="sm" onClick={() => { setMessage(null); setAttachments([]) }}>{t('cancel')}</Button>
    </div>
    <p className={css.muted}>{`${message.fromName || message.fromAddress} <${message.fromAddress}> · ${new Date(message.receivedAt).toLocaleString()}`}</p>
    <p className={css.bodyText}>{message.text || t('mailMessageEmpty')}</p>
    <div className={css.row}>
      <Button size="sm" disabled={busy} onClick={() => void loadAttachments()}>{t('mailAttachments')}</Button>
      {folderRows.slice(0, 6).map(folder => <Button key={folder} size="sm" disabled={busy} onClick={() => void archive(folder)}>
        {`${t('mailArchive')} ${folder}`}
      </Button>)}
    </div>
    {attachments.map(attachment => <div key={attachment.part} className={`${css.row} ${css.rowBetween}`}>
      <span style={{ fontSize: 12 }}>{`${attachment.name} · ${Math.ceil(attachment.size / 1024)} KB`}</span>
      <Button size="sm" disabled={busy} onClick={() => void saveAttachment(attachment)}>{t('mailSaveAttachment')}</Button>
    </div>)}
  </div> : null

  const threadList = threads.map(thread =>
    <article key={thread.threadKey} className={css.tile}>
      <div className={`${css.row} ${css.rowBetween}`}>
        <strong>{thread.subject || t('mailNoSubject')}</strong>
        <span className={css.muted}>{new Date(thread.lastAt).toLocaleString()}</span>
      </div>
      <p className={css.muted}>
        {`${thread.fromName || thread.fromAddress} · ${thread.accountName} · ${thread.count} 封`}
        {thread.unread ? ` · ${t('mailUnread')}` : ''}
      </p>
      {thread.items.map(item => <button key={`${item.accountId}:${item.key}`} type="button"
        onClick={() => void openMessage(item)} className={css.messageButton}>
        <span className={`${css.row} ${css.rowBetween}`}>
          <span style={{ fontSize: 13 }}>{item.subject || t('mailNoSubject')}</span>
          <span className={css.muted}>{new Date(item.receivedAt).toLocaleString()}</span>
        </span>
        <span className={css.muted}>
          {`${item.fromName || item.fromAddress}${item.hasAttachments ? ` · ${t('mailHasAttachment')}` : ''}${item.unread ? ` · ${t('mailUnread')}` : ''}`}
        </span>
      </button>)}
    </article>)

  const composeCard = compose ? <div className={css.card}>
    <h3 className={css.sectionTitle}>{t('mailCompose')}</h3>
    <div className={css.grid2}>
      <Field label={t('mailAccount')}>
        <select className={css.select} value={String(compose.accountId)} onChange={(event: ChangeEvent<HTMLSelectElement>) => {
          setCompose(current => current ? { ...current, accountId: event.target.value } : current)
        }}>
          {accounts.map(item => <option key={item.id} value={item.id}>{`${item.name} (${item.email})`}</option>)}
        </select>
      </Field>
      <Field label={t('mailTemplate')}>
        <select className={css.select} value={String(compose.templateId)}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => { applyComposeTemplate(event.target.value) }}>
          <option value="">{t('mailTemplateNone')}</option>
          {templates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </Field>
      <Field label={t('mailTo')}>
        <Input value={String(compose.to)}
          onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
            setCompose(current => current ? { ...current, to: event.target.value } : current)
          }} />
      </Field>
      <Field label={t('mailContactPick')}>
        <select className={css.select} value="" onChange={(event: ChangeEvent<HTMLSelectElement>) => {
          const picked = event.target.value
          if (picked === '') return
          setCompose(current => current ? { ...current, to: current.to === '' ? picked : `${current.to}, ${picked}` } : current)
        }}>
          <option value="">{t('mailContactNone')}</option>
          {contacts.map(contact => <option key={contact.address} value={contact.address}>
            {`${contact.name || contact.address} <${contact.address}>`}
          </option>)}
        </select>
      </Field>
      <Field label={t('mailCc')}>
        <Input value={String(compose.cc)}
          onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
            setCompose(current => current ? { ...current, cc: event.target.value } : current)
          }} />
      </Field>
      <Field label={t('mailBcc')}>
        <Input value={String(compose.bcc)}
          onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
            setCompose(current => current ? { ...current, bcc: event.target.value } : current)
          }} />
      </Field>
      <Field label={t('mailScheduleAt')}>
        <Input type="datetime-local" value={String(compose.scheduleAt)}
          onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
            setCompose(current => current ? { ...current, scheduleAt: event.target.value } : current)
          }} />
      </Field>
    </div>
    <Field label={t('subject')}>
      <Input value={String(compose.subject)}
        onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
          setCompose(current => current ? { ...current, subject: event.target.value } : current)
        }} />
    </Field>
    <Field label={t('body')}>
      <textarea value={String(compose.body)} className={css.textarea}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
          setCompose(current => current ? { ...current, body: event.target.value } : current)
        }} />
    </Field>
    <div className={css.checkRow}>
      <Checkbox checked={compose.useSignature === true} label={t('mailUseSignature')} onChange={(next) => {
        setCompose(current => current ? { ...current, useSignature: next } : current)
      }} />
      <Checkbox checked={compose.serverDraft === true} label={t('mailServerDraft')} onChange={(next) => {
        setCompose(current => current ? { ...current, serverDraft: next } : current)
      }} />
    </div>
    <div className={css.row}>
      <Button variant="primary" disabled={busy || String(compose.to).trim() === ''} onClick={() => void submitCompose(true)}>{t('mailSendNow')}</Button>
      <Button disabled={busy || String(compose.to).trim() === ''} onClick={() => void submitCompose(false)}>{t('mailSaveDraft')}</Button>
      <Button onClick={() => { setCompose(null) }}>{t('cancel')}</Button>
    </div>
  </div> : null

  let content: React.ReactNode = <Empty>{t('mailNoAccounts')}</Empty>
  if (loading) content = <div className={css.muted}>{t('loading')}</div>
  else if (selected === ALL && accounts.length) {
    content = <div style={{ display: 'grid', gap: 12, minWidth: 0 }}>
      <div className={css.card}>
        <div className={`${css.row} ${css.rowBetween}`}>
          <h3 className={css.sectionTitle}>{t('mailUnifiedInbox')}</h3>
          <div className={css.actions}>
            <Input className={css.searchInput as string} placeholder={t('mailSearchPlaceholder')} value={query}
              onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
                setQuery(event.target.value)
              }} />
            <Button size="sm" disabled={busy} onClick={() => void search(0, false)}>{t('mailSearch')}</Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => { openCompose() }}>{t('mailCompose')}</Button>
          </div>
        </div>
        <p className={css.muted}>{t('mailUnifiedHint')}</p>
        {threads.length ? threadList : <Empty>{t('mailNoMessages')}</Empty>}
        {threads.length > 0 && <Button size="sm" disabled={busy} onClick={() => void search(offset + PAGE, true)}>{t('mailLoadMore')}</Button>}
      </div>
      {messageCard}
    </div>
  } else if (accounts.length && account) {
    content = <div className={css.layout}>
      <aside className={css.sidebar} aria-label={t('mailAccounts')}>
        <button type="button" aria-pressed={selected === ALL} onClick={() => { setSelected(ALL); setMessage(null) }} className={css.accountItem}>
          <span className={css.accountName}>
            <strong>{t('mailAllAccounts')}</strong>
            {totalUnread > 0 && <span className={css.badge}>{totalUnread}</span>}
          </span>
          <span className={css.muted}>{t('mailUnifiedInbox')}</span>
        </button>
        {accountList}
      </aside>
      <div className={`${css.card} ${css.cardSpacious}`}>
        <div className={`${css.row} ${css.rowBetween}`}>
          <div><h3 className={css.sectionTitle}>{account.name}</h3><p className={css.muted}>{account.email}</p></div>
          <div className={css.actions}>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => { openCompose(account.id) }}>{t('mailCompose')}</Button>
            <Button size="sm" disabled={busy} onClick={() => void testAccount(account)}>{t('testMail')}</Button>
            <Button size="sm" disabled={busy} onClick={() => void run(() => mail('sync', { id: account.id }))}>{t('syncMail')}</Button>
          </div>
        </div>
        {(account.lastErrorText || account.lastErrorCode) && <p className={css.error}>{account.lastErrorText || account.lastErrorCode}</p>}

        <section className={css.section}>
          <div className={`${css.row} ${css.rowBetween}`}>
            <h3 className={css.sectionTitle}>{t('mailAutomation')}</h3>
            <Button size="sm" disabled={busy} onClick={() => void run(async () => {
              const next = automation
                ? { ...automation, id: account.id, autoRead: !automation.autoRead }
                : { autoRead: true, unreadOnly: true, actions: ['DRAFT', 'SUMMARY'], intervalMinutes: 15 }
              await mail('save-automation', { id: account.id, ...next })
            })}>{automation?.autoRead ? t('mailAutoOn') : t('mailAutoOff')}</Button>
          </div>
          <p className={css.muted}>{t('mailAutoHint')}</p>
          {automation && <div className={css.checkRow}>
            <Checkbox checked={automation.unreadOnly} label={t('unreadOnly')}
              onChange={(next) => void run(() => mail('save-automation', { ...automation, id: account.id, unreadOnly: next }))} />
            <Checkbox checked={automation.actions.includes('SUMMARY')} label={t('mailSummary')}
              onChange={(next) => void run(() => mail('save-automation', { ...automation, id: account.id, actions: next ? ['DRAFT', 'SUMMARY'] : ['DRAFT'] }))} />
            <Checkbox checked={automation.actions.includes('DRAFT')} label={t('mailDraft')}
              onChange={(next) => void run(() => mail('save-automation', { ...automation, id: account.id, actions: next ? ['DRAFT', 'SUMMARY'] : ['SUMMARY'] }))} />
          </div>}
        </section>

        <section className={css.section}>
          <h3 className={css.sectionTitle}>{t('mailSignature')}</h3>
          <textarea value={meta.signature} className={css.textarea} style={{ minHeight: 80 }}
            onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
              setMeta(current => ({ ...current, signature: event.target.value }))
            }} />
          <div className={css.row}>
            <Checkbox checked={meta.autoSend} label={t('mailAutoSend')} onChange={(next) => {
              setMeta(current => ({ ...current, autoSend: next }))
            }} />
            <label className={css.inlineLabel}>{t('mailAutoSendLimit')}
              <Input className={css.limitInput as string} type="number" value={meta.autoSendDailyLimit}
                onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
                  setMeta(current => ({ ...current, autoSendDailyLimit: event.target.value }))
                }} />
            </label>
            <Button size="sm" disabled={busy} onClick={() => void run(() => mail('save-account-meta', {
              id: account.id, signature: meta.signature, autoSend: meta.autoSend, autoSendDailyLimit: meta.autoSendDailyLimit,
            }))}>{t('save')}</Button>
            <Button size="sm" disabled={busy} onClick={() => void run(async () => {
              if (!window.confirm(t('mailClearIndexConfirm'))) return
              await mail('clear-index', { accountId: account.id })
            })}>{t('mailClearIndex')}</Button>
          </div>
          <p className={css.muted}>{t('mailAutoSendHint')}</p>
        </section>

        <section className={css.section}>
          <div className={`${css.row} ${css.rowBetween}`}>
            <h3 className={css.sectionTitle}>{t('mailFolders')}</h3>
            <Button size="sm" disabled={busy} onClick={() => void loadFolders(account)}>{t('mailLoadFolders')}</Button>
          </div>
          <div className={css.row}>
            {folderRows.map(folder => <Button key={folder} size="sm" disabled={busy}
              variant={folderPick === folder ? 'primary' : 'ghost'}
              onClick={() => void openFolder(account, folder)}>{folder}</Button>)}
          </div>
          {folderMessages.length > 0 && <div style={{ display: 'grid', gap: 6, minWidth: 0 }}>
            {folderMessages.map(item => <button key={`${item.accountId}:${item.key}`} type="button"
              onClick={() => void openMessage({ accountId: item.accountId, key: item.key, folder: item.folder })}
              className={css.messageButton}>
              <span style={{ fontSize: 13 }}>{item.subject || t('mailNoSubject')}</span>
              <span className={css.muted}>{`${item.fromName || item.fromAddress} · ${new Date(item.receivedAt).toLocaleString()}`}</span>
            </button>)}
          </div>}
          {folderPick !== '' && folderMessages.length === 0 && <Empty>{t('mailFolderEmpty')}</Empty>}
          {messageCard}
        </section>

        <section className={css.section}>
          <div className={`${css.row} ${css.rowBetween}`}>
            <h3 className={css.sectionTitle}>{`${t('mailRules')} · ${rules.length}`}</h3>
            <Button size="sm" onClick={() => { setRuleDraft({ ...EMPTY_RULE }) }}>{t('mailAddRule')}</Button>
          </div>
          <p className={css.muted}>{t('mailRulesHint')}</p>
          {ruleList.length ? ruleList : <Empty>{t('mailNoRules')}</Empty>}
        </section>

        <section className={css.section}>
          <div className={`${css.row} ${css.rowBetween}`}>
            <h3 className={css.sectionTitle}>{`${t('mailTemplates')} · ${templates.length}`}</h3>
            <Button size="sm" onClick={() => { setTemplateDraft({ ...EMPTY_TEMPLATE }) }}>{t('mailAddTemplate')}</Button>
          </div>
          {templateList.length ? templateList : <Empty>{t('mailNoTemplates')}</Empty>}
        </section>

        <section className={css.section}>
          <h3 className={css.sectionTitle}>{`${t('mailContacts')} · ${contacts.length}`}</h3>
          <p className={css.muted}>{t('mailContactsHint')}</p>
          {contacts.length
            ? contacts.map(contact => <div key={contact.address} className={css.listRow}>
              <span>{`${contact.name || contact.address} <${contact.address}> · ${contact.count}`}</span>
              <Button size="sm" disabled={busy} onClick={() => void run(() => mail('remove-contact', { address: contact.address }))}>{t('delete')}</Button>
            </div>)
            : <Empty>{t('mailNoContacts')}</Empty>}
        </section>

        <section className={css.section}>
          <h3 className={css.sectionTitle}>{t('mailAiBinding')}</h3>
          <p className={css.muted}>{t('mailBindingHint')}</p>
          {bindings.length
            ? bindings.map(binding => <p key={binding.id} className={css.bodyText}>{binding.twin?.name || binding.twinId}</p>)
            : <p className={css.muted}>{t('mailNoBinding')}</p>}
          <div className={css.row}>
            <Input className={css.searchInput as string} aria-label={t('twinId')} placeholder={t('twinId')} value={twinDraft}
              onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
                setTwinDraft(event.target.value)
              }} />
            <Button size="sm" disabled={busy || !twinDraft.trim()} onClick={() => void run(async () => {
              await mail('save-binding', { id: account.id, twinId: twinDraft.trim() }); setTwinDraft('')
            })}>{t('save')}</Button>
          </div>
        </section>

        <section className={css.section}>
          <h3 className={css.sectionTitle}>{`${t('mailRecords')} · ${records.total}`}</h3>
          {records.list.length
            ? records.list.map(record => <article key={record.id} className={css.tile}>
              <strong>{record.subject || t('mailNoSubject')}</strong>
              <p className={css.muted}>{`${record.fromAddress} · ${record.action} · ${record.status}`}</p>
              {record.summary && <p className={css.bodyText}>{record.summary}</p>}
              {record.errorCode && <p className={css.muted} style={{ color: 'var(--dsw-alias-state-error-primary)' }}>{record.errorCode}</p>}
            </article>)
            : <Empty>{t('mailNoRecords')}</Empty>}
        </section>

        <section className={css.section}>
          <h3 className={css.sectionTitle}>{`${t('mailDrafts')} · ${drafts.length}`}</h3>
          {draftList.length ? draftList : <Empty>{t('mailNoDrafts')}</Empty>}
        </section>
      </div>
    </div>
  }

  return <section className={css.root}>
    <div className={css.header}>
      <div>
        <h2 className={css.title}>{t('mailbox')}</h2>
        <p className={css.muted}>{t('mailboxHint')}</p>
      </div>
      <div className={css.actions}>
        <Button size="sm" disabled={busy || loading} onClick={() => void run(load)}>{t('refresh')}</Button>
        <Button size="sm" variant="primary" disabled={accounts.length === 0} onClick={() => { openCompose(selected) }}>{t('mailCompose')}</Button>
        <Button size="sm" variant="primary" onClick={() => {
          setShowCreate((value) => { if (value) { setEditingId(''); setForm(EMPTY_FORM) } return !value })
        }}>{showCreate ? t('cancel') : t('addMailAccount')}</Button>
      </div>
    </div>
    {error && <p role="alert" className={css.error}>{error}</p>}
    {notice && <p role="status" className={css.notice}>{notice}</p>}

    {showCreate && <form className={css.card} onSubmit={(event) => {
      event.preventDefault()
      void run(async () => {
        await mail('create-account', form)
        setShowCreate(false)
        setEditingId('')
        setForm(EMPTY_FORM)
      })
    }}>
      <h3 className={css.sectionTitle}>{editingId ? t('mailEditAccount') : t('addMailAccount')}</h3>
      <div className={css.grid2}>
        <Field label={t('mailProvider')}>
          <select className={css.select} value={form.provider || '__custom__'} onChange={(event: ChangeEvent<HTMLSelectElement>) => {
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
              onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
                set(key, event.target.value)
              }} />
          </Field>)}
        <Field label={t('protocol')}>
          <select className={css.select} value={form.protocol} onChange={(event: ChangeEvent<HTMLSelectElement>) => { set('protocol', event.target.value) }}>
            <option value="IMAP">IMAP</option>
          </select>
        </Field>
        <Field label={t('encryption')}>
          <select className={css.select} value={form.encryption} onChange={(event: ChangeEvent<HTMLSelectElement>) => { set('encryption', event.target.value) }}>
            {['SSL', 'STARTTLS'].map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </Field>
      </div>
      {preset && <p className={css.muted}>{preset.hint}</p>}
      <div className={css.row}><Button type="submit" disabled={busy}>{t('saveMailAccount')}</Button></div>
    </form>}

    {composeCard}

    {content}

    {ruleDraft && <div className={css.card}>
      <h3 className={css.sectionTitle}>{ruleDraft.id ? t('mailEditRule') : t('mailAddRule')}</h3>
      <div className={css.grid2}>
        <Field label={t('mailRuleName')}>
          <Input value={String(ruleDraft.name)}
            onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
              setRuleDraft(current => current ? { ...current, name: event.target.value } : current)
            }} />
        </Field>
        <Field label={t('mailRuleAction')}>
          <select className={css.select} value={String(ruleDraft.action)} onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            setRuleDraft(current => current ? { ...current, action: event.target.value } : current)
          }}>
            {(['skip', 'summary', 'draft', 'auto_read'] as const).map(action =>
              <option key={action} value={action}>{ruleActionLabel(action)}</option>)}
          </select>
        </Field>
        <Field label={t('mailRuleSender')}>
          <Input value={String(ruleDraft.matchSender)} placeholder="name@example.com"
            onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
              setRuleDraft(current => current ? { ...current, matchSender: event.target.value } : current)
            }} />
        </Field>
        <Field label={t('mailRuleSubject')}>
          <Input value={String(ruleDraft.matchSubject)}
            onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
              setRuleDraft(current => current ? { ...current, matchSubject: event.target.value } : current)
            }} />
        </Field>
      </div>
      <Checkbox checked={ruleDraft.matchHasAttachment === true} label={t('mailRuleAttachment')}
        onChange={(next) => {
          setRuleDraft(current => current ? { ...current, matchHasAttachment: next } : current)
        }} />
      <div className={css.row}>
        <Button disabled={busy} onClick={() => void run(async () => {
          await mail('save-rule', { ...ruleDraft, accountId: account?.id }); setRuleDraft(null)
        })}>{t('save')}</Button>
        <Button onClick={() => { setRuleDraft(null) }}>{t('cancel')}</Button>
      </div>
    </div>}

    {templateDraft && <div className={css.card}>
      <h3 className={css.sectionTitle}>{templateDraft.id ? t('mailEditTemplate') : t('mailAddTemplate')}</h3>
      <Field label={t('mailTemplateName')}>
        <Input value={templateDraft.name} onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
          setTemplateDraft(current => current ? { ...current, name: event.target.value } : current)
        }} />
      </Field>
      <Field label={t('subject')}>
        <Input value={templateDraft.subject} onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
          setTemplateDraft(current => current ? { ...current, subject: event.target.value } : current)
        }} />
      </Field>
      <Field label={t('body')}>
        <textarea value={templateDraft.body} className={css.textarea}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
            setTemplateDraft(current => current ? { ...current, body: event.target.value } : current)
          }} />
      </Field>
      <p className={css.muted}>{t('mailTemplatePlaceholders')}</p>
      <div className={css.row}>
        <Button disabled={busy} onClick={() => void run(async () => {
          await mail('save-template', { ...templateDraft, accountId: account?.id }); setTemplateDraft(null)
        })}>{t('save')}</Button>
        <Button onClick={() => { setTemplateDraft(null) }}>{t('cancel')}</Button>
      </div>
    </div>}

    {draftEdit && <div className={css.card}>
      <h3 className={css.sectionTitle}>{t('editDraft')}</h3>
      <div className={css.row}>
        <select className={`${css.select} ${css.selectCompact}`} aria-label={t('mailTemplate')}
          value={draftTemplate} onChange={(event: ChangeEvent<HTMLSelectElement>) => { setDraftTemplate(event.target.value) }}>
          <option value="">{t('mailTemplateNone')}</option>
          {templates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <Button size="sm" disabled={draftTemplate === ''} onClick={applyDraftTemplate}>{t('mailApplyTemplate')}</Button>
      </div>
      <Field label={t('subject')}>
        <Input value={draftEdit.subject}
          onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
            setDraftEdit({ ...draftEdit, subject: event.target.value })
          }} />
      </Field>
      <Field label={t('body')}>
        <textarea value={draftEdit.body} className={css.textarea}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
            setDraftEdit({ ...draftEdit, body: event.target.value })
          }} />
      </Field>
      <Field label={t('mailScheduleAt')}>
        <Input type="datetime-local" value={draftEdit.sendAt ?? ''}
          onChange={(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
            setDraftEdit({ ...draftEdit, sendAt: event.target.value })
          }} />
      </Field>
      <div className={css.row}>
        <Button disabled={busy} onClick={() => void run(async () => {
          await mail('update-draft', { id: draftEdit.id, subject: draftEdit.subject, body: draftEdit.body, sendAt: draftEdit.sendAt })
          setDraftEdit(null)
        })}>{t('save')}</Button>
        <Button onClick={() => { setDraftEdit(null) }}>{t('cancel')}</Button>
      </div>
    </div>}
  </section>
}
