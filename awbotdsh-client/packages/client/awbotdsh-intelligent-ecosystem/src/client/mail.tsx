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

/** 面板字典的翻译函数：行组件按同一份命名空间接收入参。 */
type Translate = PropsLocale<typeof InsightNS>['t']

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

/** 账号行：点选切换当前账号，操作区停止冒泡以免触发行选中。 */
function AccountRow(props: {
  item: MailAccount
  active: boolean
  busy: boolean
  t: Translate
  onSelect: (id: string) => void
  onEdit: (item: MailAccount) => void
  onRemove: (item: MailAccount) => void
}): React.ReactNode {
  const { item, active, busy, t, onSelect, onEdit, onRemove } = props
  const select = useCallback((): void => { onSelect(item.id) }, [item.id, onSelect])
  const edit = useCallback((): void => { onEdit(item) }, [item, onEdit])
  const remove = useCallback((): void => { onRemove(item) }, [item, onRemove])
  return <div role="button" tabIndex={0} aria-pressed={active}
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
      <Button size="sm" variant="ghost" disabled={busy} onClick={edit}>{t('edit')}</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={remove}>{t('delete')}</Button>
    </span>
  </div>
}

/** 草稿行：仅 DRAFT 状态可编辑、发送与删除。 */
function DraftRow(props: {
  draft: MailDraft
  busy: boolean
  t: Translate
  onEdit: (draft: MailDraft) => void
  onSend: (draft: MailDraft) => void
  onDelete: (draft: MailDraft) => void
}): React.ReactNode {
  const { draft, busy, t, onEdit, onSend, onDelete } = props
  const edit = useCallback((): void => { onEdit(draft) }, [draft, onEdit])
  const send = useCallback((): void => { onSend(draft) }, [draft, onSend])
  const remove = useCallback((): void => { onDelete(draft) }, [draft, onDelete])
  return <article className={css.tile}>
    <strong>{draft.subject || t('mailNoSubject')}</strong>
    <p className={css.muted}>
      {`${draft.toAddress}${draft.cc ? ` · CC ${draft.cc}` : ''} · ${draft.status}`}
      {draft.sendAt ? ` · ${t('mailScheduledAt')} ${new Date(draft.sendAt).toLocaleString()}` : ''}
    </p>
    <p className={css.bodyText}>{draft.body}</p>
    {draft.status === 'DRAFT' && <div className={css.row}>
      <Button size="sm" onClick={edit}>{t('edit')}</Button>
      <Button size="sm" variant="primary" disabled={busy} onClick={send}>{t('send')}</Button>
      <Button size="sm" disabled={busy} onClick={remove}>{t('delete')}</Button>
    </div>}
  </article>
}

/** 规则行：展示匹配条件与动作，可编辑、启停与删除。 */
function RuleRow(props: {
  rule: MailRule
  busy: boolean
  t: Translate
  actionLabel: string
  onEdit: (rule: MailRule) => void
  onToggle: (rule: MailRule) => void
  onDelete: (rule: MailRule) => void
}): React.ReactNode {
  const { rule, busy, t, actionLabel, onEdit, onToggle, onDelete } = props
  const edit = useCallback((): void => { onEdit(rule) }, [onEdit, rule])
  const toggle = useCallback((): void => { onToggle(rule) }, [onToggle, rule])
  const remove = useCallback((): void => { onDelete(rule) }, [onDelete, rule])
  return <article className={css.tile}>
    <strong>{rule.name}{rule.enabled ? '' : ` ${t('mailRuleDisabled')}`}</strong>
    <p className={css.muted}>{`${rule.matchSender ? `${t('mailRuleSender')}: ${rule.matchSender}` : ''} ${rule.matchSubject ? `${t('mailRuleSubject')}: ${rule.matchSubject}` : ''} ${rule.matchHasAttachment ? t('mailRuleAttachment') : ''}`}</p>
    <p className={css.muted}>{`${t('mailRuleAction')}: ${actionLabel}`}</p>
    <div className={css.row}>
      <Button size="sm" onClick={edit}>{t('edit')}</Button>
      <Button size="sm" disabled={busy} onClick={toggle}>
        {rule.enabled ? t('mailDisable') : t('mailEnable')}
      </Button>
      <Button size="sm" disabled={busy} onClick={remove}>{t('delete')}</Button>
    </div>
  </article>
}

/** 模板行：模板名与主题，可编辑与删除。 */
function TemplateRow(props: {
  template: MailTemplate
  busy: boolean
  t: Translate
  onEdit: (template: MailTemplate) => void
  onDelete: (template: MailTemplate) => void
}): React.ReactNode {
  const { template, busy, t, onEdit, onDelete } = props
  const edit = useCallback((): void => { onEdit(template) }, [onEdit, template])
  const remove = useCallback((): void => { onDelete(template) }, [onDelete, template])
  return <article className={css.tile}>
    <strong>{template.name}</strong>
    <p className={css.muted}>{template.subject}</p>
    <div className={css.row}>
      <Button size="sm" onClick={edit}>{t('edit')}</Button>
      <Button size="sm" disabled={busy} onClick={remove}>{t('delete')}</Button>
    </div>
  </article>
}

/** 归档按钮：邮件卡里的目标文件夹入口。 */
function ArchiveButton(props: {
  folder: string
  busy: boolean
  t: Translate
  onArchive: (folder: string) => void
}): React.ReactNode {
  const { folder, busy, t, onArchive } = props
  const archive = useCallback((): void => { onArchive(folder) }, [folder, onArchive])
  return <Button size="sm" disabled={busy} onClick={archive}>{`${t('mailArchive')} ${folder}`}</Button>
}

/** 附件行：名称与大小，可保存到本地。 */
function AttachmentRow(props: {
  attachment: MailAttachment
  busy: boolean
  t: Translate
  onSave: (attachment: MailAttachment) => void
}): React.ReactNode {
  const { attachment, busy, t, onSave } = props
  const save = useCallback((): void => { onSave(attachment) }, [attachment, onSave])
  return <div className={`${css.row} ${css.rowBetween}`}>
    <span style={{ fontSize: 12 }}>{`${attachment.name} · ${Math.ceil(attachment.size / 1024)} KB`}</span>
    <Button size="sm" disabled={busy} onClick={save}>{t('mailSaveAttachment')}</Button>
  </div>
}

/** 文件夹按钮：点选即读出该文件夹最近邮件，当前选中者高亮。 */
function FolderPickButton(props: {
  folder: string
  busy: boolean
  active: boolean
  onPick: (folder: string) => void
}): React.ReactNode {
  const { folder, busy, active, onPick } = props
  const pick = useCallback((): void => { onPick(folder) }, [folder, onPick])
  return <Button size="sm" disabled={busy} variant={active ? 'primary' : 'ghost'} onClick={pick}>{folder}</Button>
}

/** 账号表单字段：按字段名回写父级表单草稿。 */
function AccountField(props: {
  fieldKey: string
  label: string
  type: 'password' | 'number' | 'text'
  value: string | undefined
  onChange: (key: string, value: string) => void
}): React.ReactNode {
  const { fieldKey, label, type, value, onChange } = props
  const onInput = useCallback((event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>): void => {
    onChange(fieldKey, event.target.value)
  }, [fieldKey, onChange])
  return <Field label={label}>
    <Input type={type} value={value} onChange={onInput} />
  </Field>
}

/** 通讯录行：展示来源与来信次数，可移除。 */
function ContactRow(props: {
  contact: MailContact
  busy: boolean
  t: Translate
  onRemove: (contact: MailContact) => void
}): React.ReactNode {
  const { contact, busy, t, onRemove } = props
  const remove = useCallback((): void => { onRemove(contact) }, [contact, onRemove])
  return <div className={css.listRow}>
    <span>{`${contact.name || contact.address} <${contact.address}> · ${contact.count}`}</span>
    <Button size="sm" disabled={busy} onClick={remove}>{t('delete')}</Button>
  </div>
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

  const run = useCallback(async (action: () => Promise<unknown>): Promise<void> => {
    setBusy(true); setError(''); setNotice('')
    try { await action(); setNotice(t('mailSuccess')); await load() }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [load, t])

  const account = accounts.find(item => item.id === selected)
  const totalUnread = accounts.reduce((sum, item) => sum + (item.unreadCount ?? 0), 0)

  /** 测试连接：把收信/发信两端的实际结果直接显示给用户，而不是只留错误码。 */
  const testAccount = useCallback(async (item: MailAccount): Promise<void> => {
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
  }, [load, t])

  /** 预填表单进入编辑态；口令不回显，留空即不改动。 */
  const startEdit = useCallback((item: MailAccount): void => {
    setEditingId(item.id)
    setShowCreate(true)
    setForm({
      ...EMPTY_FORM, id: item.id, provider: '', name: item.name, email: item.email,
      imapHost: item.imapHost ?? '', imapPort: item.imapPort === null ? '' : String(item.imapPort),
      smtpHost: item.smtpHost ?? '', smtpPort: item.smtpPort === null ? '' : String(item.smtpPort),
      encryption: item.encryption, protocol: item.protocol,
    })
  }, [])

  /** 删除账号：二次确认后连口令一起清理。 */
  const removeAccount = useCallback(async (item: MailAccount): Promise<void> => {
    if (!window.confirm(t('mailDeleteConfirm'))) return
    await run(() => mail('remove-account', { id: item.id }))
    if (selected === item.id) setSelected('')
  }, [run, selected, t])
  const set = useCallback((key: string, value: string): void => {
    setForm(current => ({ ...current, [key]: value }))
  }, [])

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

  const search = useCallback(async (nextOffset = 0, append = false): Promise<void> => {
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
  }, [fetchThreads, query])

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

  const loadAttachments = useCallback(async (): Promise<void> => {
    if (!message) return
    try {
      setAttachments(await mailList<MailAttachment>('attachments', {
        id: message.accountId, key: message.key, folder: message.folder,
      }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
  }, [message])

  const saveAttachment = useCallback(async (attachment: MailAttachment): Promise<void> => {
    if (!message) return
    setBusy(true); setError(''); setNotice('')
    try {
      const saved = await mail<{ path: string; bytes: number }>('download-attachment', {
        id: message.accountId, key: message.key, folder: message.folder, part: attachment.part, name: attachment.name,
      })
      setNotice(`${t('mailSavedTo')} ${saved.path}`)
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [message, t])

  const loadFolders = useCallback(async (item: MailAccount): Promise<void> => {
    setBusy(true); setError('')
    try {
      const rows = await mailList<{ path: string; name: string }>('folders', { id: item.id })
      setFolderRows(rows.map(folder => folder.path))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  const openFolder = useCallback(async (item: MailAccount, folder: string): Promise<void> => {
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
  }, [])

  const archive = useCallback(async (to: string): Promise<void> => {
    if (!message) return
    await run(() => mail('archive', { id: message.accountId, key: message.key, folder: message.folder, to }))
    setMessage(null)
  }, [message, run])

  const ruleActionLabel = (action: string): string => {
    const labels: Record<string, string> = {
      skip: t('mailRuleAction_skip'),
      summary: t('mailRuleAction_summary'),
      draft: t('mailRuleAction_draft'),
      auto_read: t('mailRuleAction_auto_read'),
    }
    return labels[action] ?? action
  }

  const fillPlaceholders = useCallback((text: string): string => {
    const now = new Date()
    return text
      .replace(/\{\{日期\}\}/g, now.toLocaleDateString())
      .replace(/\{\{时间\}\}/g, now.toLocaleTimeString())
      .replace(/\{\{账号\}\}/g, account?.email ?? '')
  }, [account])

  const openCompose = useCallback((accountId?: string): void => {
    const target = accountId && accountId !== ALL ? accountId : (accounts[0]?.id ?? '')
    if (target === '') { setError(t('mailNoAccounts')); return }
    setCompose({ ...EMPTY_COMPOSE, accountId: target })
  }, [accounts, t])

  const submitCompose = useCallback(async (sendNow: boolean): Promise<void> => {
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
  }, [compose, load, t])

  const applyComposeTemplate = (templateId: string) => {
    const template = templates.find(item => item.id === templateId)
    if (!template || !compose) { setCompose(current => current ? { ...current, templateId } : current); return }
    setCompose(current => current ? {
      ...current, templateId, subject: fillPlaceholders(template.subject), body: fillPlaceholders(template.body),
    } : current)
  }

  const applyDraftTemplate = useCallback((): void => {
    const template = templates.find(item => item.id === draftTemplate)
    if (!template || !draftEdit) return
    setDraftEdit({
      ...draftEdit,
      subject: fillPlaceholders(template.subject) || draftEdit.subject,
      body: fillPlaceholders(template.body) || draftEdit.body,
    })
  }, [draftEdit, draftTemplate, fillPlaceholders, templates])

  // 下面这些回调直接交给子组件或 JSX：身份稳定，依赖只列本次真正读到的状态。
  const closeMessage = useCallback((): void => { setMessage(null); setAttachments([]) }, [])
  const reloadAttachments = useCallback((): void => { void loadAttachments() }, [loadAttachments])
  const archiveInto = useCallback((folder: string): void => { void archive(folder) }, [archive])
  const saveAttachmentFile = useCallback((attachment: MailAttachment): void => { void saveAttachment(attachment) }, [saveAttachment])

  const refreshAll = useCallback((): void => { void run(load) }, [load, run])
  const toggleCreate = useCallback((): void => {
    setShowCreate((current) => { if (current) { setEditingId(''); setForm(EMPTY_FORM) } return !current })
  }, [])
  const composeInDefault = useCallback((): void => { openCompose() }, [openCompose])
  const composeInAccount = useCallback((): void => { if (account) openCompose(account.id) }, [account, openCompose])
  const composeInSelected = useCallback((): void => { openCompose(selected) }, [openCompose, selected])

  const onQueryInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setQuery(event.target.value) }, [])
  const searchFirst = useCallback((): void => { void search(0, false) }, [search])
  const searchMore = useCallback((): void => { void search(offset + PAGE, true) }, [offset, search])

  const onComposeTo = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setCompose(current => current ? { ...current, to: value } : current)
  }, [])
  const onComposeCc = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setCompose(current => current ? { ...current, cc: value } : current)
  }, [])
  const onComposeBcc = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setCompose(current => current ? { ...current, bcc: value } : current)
  }, [])
  const onComposeScheduleAt = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setCompose(current => current ? { ...current, scheduleAt: value } : current)
  }, [])
  const onComposeSubject = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setCompose(current => current ? { ...current, subject: value } : current)
  }, [])
  const setComposeSignature = useCallback((next: boolean): void => {
    setCompose(current => current ? { ...current, useSignature: next } : current)
  }, [])
  const setComposeServerDraft = useCallback((next: boolean): void => {
    setCompose(current => current ? { ...current, serverDraft: next } : current)
  }, [])
  const cancelCompose = useCallback((): void => { setCompose(null) }, [])
  const sendComposeNow = useCallback((): void => { void submitCompose(true) }, [submitCompose])
  const saveComposeDraft = useCallback((): void => { void submitCompose(false) }, [submitCompose])

  const selectAccount = useCallback((id: string): void => {
    setSelected(id); setMessage(null); setFolderMessages([]); setFolderPick('')
  }, [])
  const editAccount = useCallback((item: MailAccount): void => { startEdit(item) }, [startEdit])
  const removeAccountRow = useCallback((item: MailAccount): void => { void removeAccount(item) }, [removeAccount])
  const editDraftRow = useCallback((draft: MailDraft): void => { setDraftEdit(draft); setDraftTemplate('') }, [])
  const sendDraftRow = useCallback((draft: MailDraft): void => { void run(() => mail('send-draft', { id: draft.id })) }, [run])
  const deleteDraftRow = useCallback((draft: MailDraft): void => { void run(() => mail('delete-draft', { id: draft.id })) }, [run])
  const editRuleRow = useCallback((rule: MailRule): void => { setRuleDraft({ ...rule }) }, [])
  const toggleRuleRow = useCallback((rule: MailRule): void => {
    void run(() => mail('save-rule', { ...rule, enabled: !rule.enabled }))
  }, [run])
  const deleteRuleRow = useCallback((rule: MailRule): void => { void run(() => mail('remove-rule', { id: rule.id })) }, [run])
  const editTemplateRow = useCallback((template: MailTemplate): void => { setTemplateDraft({ ...template }) }, [])
  const deleteTemplateRow = useCallback((template: MailTemplate): void => {
    void run(() => mail('remove-template', { id: template.id }))
  }, [run])
  const removeContactRow = useCallback((contact: MailContact): void => {
    void run(() => mail('remove-contact', { address: contact.address }))
  }, [run])

  const testCurrentAccount = useCallback((): void => { if (account) void testAccount(account) }, [account, testAccount])
  const syncCurrentAccount = useCallback((): void => {
    if (!account) return
    void run(() => mail('sync', { id: account.id }))
  }, [account, run])
  const toggleAutomation = useCallback((): void => {
    if (!account) return
    void run(async () => {
      const next = automation
        ? { ...automation, id: account.id, autoRead: !automation.autoRead }
        : { autoRead: true, unreadOnly: true, actions: ['DRAFT', 'SUMMARY'], intervalMinutes: 15 }
      await mail('save-automation', { id: account.id, ...next })
    })
  }, [account, automation, run])
  const setAutomationUnreadOnly = useCallback((next: boolean): void => {
    if (!account || !automation) return
    void run(() => mail('save-automation', { ...automation, id: account.id, unreadOnly: next }))
  }, [account, automation, run])
  const setAutomationSummary = useCallback((next: boolean): void => {
    if (!account || !automation) return
    void run(() => mail('save-automation', { ...automation, id: account.id, actions: next ? ['DRAFT', 'SUMMARY'] : ['DRAFT'] }))
  }, [account, automation, run])
  const setAutomationDraft = useCallback((next: boolean): void => {
    if (!account || !automation) return
    void run(() => mail('save-automation', { ...automation, id: account.id, actions: next ? ['DRAFT', 'SUMMARY'] : ['SUMMARY'] }))
  }, [account, automation, run])
  const setAutoSend = useCallback((next: boolean): void => {
    setMeta(current => ({ ...current, autoSend: next }))
  }, [])
  const onAutoSendLimitInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setMeta(current => ({ ...current, autoSendDailyLimit: value }))
  }, [])
  const saveAccountMeta = useCallback((): void => {
    if (!account) return
    void run(() => mail('save-account-meta', {
      id: account.id, signature: meta.signature, autoSend: meta.autoSend, autoSendDailyLimit: meta.autoSendDailyLimit,
    }))
  }, [account, meta, run])
  const clearIndex = useCallback((): void => {
    if (!account) return
    void run(async () => {
      if (!window.confirm(t('mailClearIndexConfirm'))) return
      await mail('clear-index', { accountId: account.id })
    })
  }, [account, run, t])
  const loadCurrentFolders = useCallback((): void => { if (account) void loadFolders(account) }, [account, loadFolders])
  const openAccountFolder = useCallback((folder: string): void => {
    if (!account) return
    void openFolder(account, folder)
  }, [account, openFolder])
  const addRule = useCallback((): void => { setRuleDraft({ ...EMPTY_RULE }) }, [])
  const addTemplate = useCallback((): void => { setTemplateDraft({ ...EMPTY_TEMPLATE }) }, [])
  const onTwinInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => { setTwinDraft(event.target.value) }, [])
  const saveBinding = useCallback((): void => {
    if (!account) return
    void run(async () => {
      await mail('save-binding', { id: account.id, twinId: twinDraft.trim() }); setTwinDraft('')
    })
  }, [account, run, twinDraft])

  const onRuleNameInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setRuleDraft(current => current ? { ...current, name: value } : current)
  }, [])
  const onRuleSenderInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setRuleDraft(current => current ? { ...current, matchSender: value } : current)
  }, [])
  const onRuleSubjectInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setRuleDraft(current => current ? { ...current, matchSubject: value } : current)
  }, [])
  const setRuleAttachment = useCallback((next: boolean): void => {
    setRuleDraft(current => current ? { ...current, matchHasAttachment: next } : current)
  }, [])
  const saveRuleDraft = useCallback((): void => {
    if (!ruleDraft) return
    void run(async () => {
      await mail('save-rule', { ...ruleDraft, accountId: account?.id }); setRuleDraft(null)
    })
  }, [account, ruleDraft, run])
  const cancelRuleDraft = useCallback((): void => { setRuleDraft(null) }, [])

  const onTemplateNameInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setTemplateDraft(current => current ? { ...current, name: value } : current)
  }, [])
  const onTemplateSubjectInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setTemplateDraft(current => current ? { ...current, subject: value } : current)
  }, [])
  const saveTemplateDraft = useCallback((): void => {
    if (!templateDraft) return
    void run(async () => {
      await mail('save-template', { ...templateDraft, accountId: account?.id }); setTemplateDraft(null)
    })
  }, [account, run, templateDraft])
  const cancelTemplateDraft = useCallback((): void => { setTemplateDraft(null) }, [])

  const onDraftSubjectInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setDraftEdit(current => current ? { ...current, subject: value } : current)
  }, [])
  const onDraftSendAtInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setDraftEdit(current => current ? { ...current, sendAt: value } : current)
  }, [])
  const saveDraftEdit = useCallback((): void => {
    if (!draftEdit) return
    void run(async () => {
      await mail('update-draft', { id: draftEdit.id, subject: draftEdit.subject, body: draftEdit.body, sendAt: draftEdit.sendAt })
      setDraftEdit(null)
    })
  }, [draftEdit, run])
  const cancelDraftEdit = useCallback((): void => { setDraftEdit(null) }, [])

  const accountList = accounts.map(item => <AccountRow key={item.id} item={item} active={item.id === selected}
    busy={busy} t={t} onSelect={selectAccount} onEdit={editAccount} onRemove={removeAccountRow} />)

  const draftList = drafts.map(draft => <DraftRow key={draft.id} draft={draft} busy={busy} t={t}
    onEdit={editDraftRow} onSend={sendDraftRow} onDelete={deleteDraftRow} />)

  const ruleList = rules.map(rule => <RuleRow key={rule.id} rule={rule} busy={busy} t={t}
    actionLabel={ruleActionLabel(rule.action)}
    onEdit={editRuleRow} onToggle={toggleRuleRow} onDelete={deleteRuleRow} />)

  const templateList = templates.map(template => <TemplateRow key={template.id} template={template} busy={busy} t={t}
    onEdit={editTemplateRow} onDelete={deleteTemplateRow} />)

  const messageCard = message ? <div className={css.tile}>
    <div className={`${css.row} ${css.rowBetween}`}>
      <h3 className={css.sectionTitle}>{message.subject || t('mailNoSubject')}</h3>
      <Button size="sm" onClick={closeMessage}>{t('cancel')}</Button>
    </div>
    <p className={css.muted}>{`${message.fromName || message.fromAddress} <${message.fromAddress}> · ${new Date(message.receivedAt).toLocaleString()}`}</p>
    <p className={css.bodyText}>{message.text || t('mailMessageEmpty')}</p>
    <div className={css.row}>
      <Button size="sm" disabled={busy} onClick={reloadAttachments}>{t('mailAttachments')}</Button>
      {folderRows.slice(0, 6).map(folder => <ArchiveButton key={folder} folder={folder} busy={busy} t={t}
        onArchive={archiveInto} />)}
    </div>
    {attachments.map(attachment => <AttachmentRow key={attachment.part} attachment={attachment} busy={busy} t={t}
      onSave={saveAttachmentFile} />)}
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
        <Input value={String(compose.to)} onChange={onComposeTo} />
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
        <Input value={String(compose.cc)} onChange={onComposeCc} />
      </Field>
      <Field label={t('mailBcc')}>
        <Input value={String(compose.bcc)} onChange={onComposeBcc} />
      </Field>
      <Field label={t('mailScheduleAt')}>
        <Input type="datetime-local" value={String(compose.scheduleAt)} onChange={onComposeScheduleAt} />
      </Field>
    </div>
    <Field label={t('subject')}>
      <Input value={String(compose.subject)} onChange={onComposeSubject} />
    </Field>
    <Field label={t('body')}>
      <textarea value={String(compose.body)} className={css.textarea}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
          setCompose(current => current ? { ...current, body: event.target.value } : current)
        }} />
    </Field>
    <div className={css.checkRow}>
      <Checkbox checked={compose.useSignature === true} label={t('mailUseSignature')} onChange={setComposeSignature} />
      <Checkbox checked={compose.serverDraft === true} label={t('mailServerDraft')} onChange={setComposeServerDraft} />
    </div>
    <div className={css.row}>
      <Button variant="primary" disabled={busy || String(compose.to).trim() === ''} onClick={sendComposeNow}>{t('mailSendNow')}</Button>
      <Button disabled={busy || String(compose.to).trim() === ''} onClick={saveComposeDraft}>{t('mailSaveDraft')}</Button>
      <Button onClick={cancelCompose}>{t('cancel')}</Button>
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
              onChange={onQueryInput} />
            <Button size="sm" disabled={busy} onClick={searchFirst}>{t('mailSearch')}</Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={composeInDefault}>{t('mailCompose')}</Button>
          </div>
        </div>
        <p className={css.muted}>{t('mailUnifiedHint')}</p>
        {threads.length ? threadList : <Empty>{t('mailNoMessages')}</Empty>}
        {threads.length > 0 && <Button size="sm" disabled={busy} onClick={searchMore}>{t('mailLoadMore')}</Button>}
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
            <Button size="sm" variant="primary" disabled={busy} onClick={composeInAccount}>{t('mailCompose')}</Button>
            <Button size="sm" disabled={busy} onClick={testCurrentAccount}>{t('testMail')}</Button>
            <Button size="sm" disabled={busy} onClick={syncCurrentAccount}>{t('syncMail')}</Button>
          </div>
        </div>
        {(account.lastErrorText || account.lastErrorCode) && <p className={css.error}>{account.lastErrorText || account.lastErrorCode}</p>}

        <section className={css.section}>
          <div className={`${css.row} ${css.rowBetween}`}>
            <h3 className={css.sectionTitle}>{t('mailAutomation')}</h3>
            <Button size="sm" disabled={busy} onClick={toggleAutomation}>{automation?.autoRead ? t('mailAutoOn') : t('mailAutoOff')}</Button>
          </div>
          <p className={css.muted}>{t('mailAutoHint')}</p>
          {automation && <div className={css.checkRow}>
            <Checkbox checked={automation.unreadOnly} label={t('unreadOnly')} onChange={setAutomationUnreadOnly} />
            <Checkbox checked={automation.actions.includes('SUMMARY')} label={t('mailSummary')} onChange={setAutomationSummary} />
            <Checkbox checked={automation.actions.includes('DRAFT')} label={t('mailDraft')} onChange={setAutomationDraft} />
          </div>}
        </section>

        <section className={css.section}>
          <h3 className={css.sectionTitle}>{t('mailSignature')}</h3>
          <textarea value={meta.signature} className={css.textarea} style={{ minHeight: 80 }}
            onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
              setMeta(current => ({ ...current, signature: event.target.value }))
            }} />
          <div className={css.row}>
            <Checkbox checked={meta.autoSend} label={t('mailAutoSend')} onChange={setAutoSend} />
            <label className={css.inlineLabel}>{t('mailAutoSendLimit')}
              <Input className={css.limitInput as string} type="number" value={meta.autoSendDailyLimit}
                onChange={onAutoSendLimitInput} />
            </label>
            <Button size="sm" disabled={busy} onClick={saveAccountMeta}>{t('save')}</Button>
            <Button size="sm" disabled={busy} onClick={clearIndex}>{t('mailClearIndex')}</Button>
          </div>
          <p className={css.muted}>{t('mailAutoSendHint')}</p>
        </section>

        <section className={css.section}>
          <div className={`${css.row} ${css.rowBetween}`}>
            <h3 className={css.sectionTitle}>{t('mailFolders')}</h3>
            <Button size="sm" disabled={busy} onClick={loadCurrentFolders}>{t('mailLoadFolders')}</Button>
          </div>
          <div className={css.row}>
            {folderRows.map(folder => <FolderPickButton key={folder} folder={folder} busy={busy}
              active={folderPick === folder} onPick={openAccountFolder} />)}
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
            <Button size="sm" onClick={addRule}>{t('mailAddRule')}</Button>
          </div>
          <p className={css.muted}>{t('mailRulesHint')}</p>
          {ruleList.length ? ruleList : <Empty>{t('mailNoRules')}</Empty>}
        </section>

        <section className={css.section}>
          <div className={`${css.row} ${css.rowBetween}`}>
            <h3 className={css.sectionTitle}>{`${t('mailTemplates')} · ${templates.length}`}</h3>
            <Button size="sm" onClick={addTemplate}>{t('mailAddTemplate')}</Button>
          </div>
          {templateList.length ? templateList : <Empty>{t('mailNoTemplates')}</Empty>}
        </section>

        <section className={css.section}>
          <h3 className={css.sectionTitle}>{`${t('mailContacts')} · ${contacts.length}`}</h3>
          <p className={css.muted}>{t('mailContactsHint')}</p>
          {contacts.length
            ? contacts.map(contact => <ContactRow key={contact.address} contact={contact} busy={busy} t={t}
              onRemove={removeContactRow} />)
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
              onChange={onTwinInput} />
            <Button size="sm" disabled={busy || !twinDraft.trim()} onClick={saveBinding}>{t('save')}</Button>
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
        <Button size="sm" disabled={busy || loading} onClick={refreshAll}>{t('refresh')}</Button>
        <Button size="sm" variant="primary" disabled={accounts.length === 0} onClick={composeInSelected}>{t('mailCompose')}</Button>
        <Button size="sm" variant="primary" onClick={toggleCreate}>{showCreate ? t('cancel') : t('addMailAccount')}</Button>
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
          <AccountField key={key} fieldKey={key} label={t(label)}
            type={key === 'secret' ? 'password' : key.endsWith('Port') ? 'number' : 'text'}
            value={form[key]} onChange={set} />)}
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
          <Input value={String(ruleDraft.name)} onChange={onRuleNameInput} />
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
          <Input value={String(ruleDraft.matchSender)} placeholder="name@example.com" onChange={onRuleSenderInput} />
        </Field>
        <Field label={t('mailRuleSubject')}>
          <Input value={String(ruleDraft.matchSubject)} onChange={onRuleSubjectInput} />
        </Field>
      </div>
      <Checkbox checked={ruleDraft.matchHasAttachment === true} label={t('mailRuleAttachment')}
        onChange={setRuleAttachment} />
      <div className={css.row}>
        <Button disabled={busy} onClick={saveRuleDraft}>{t('save')}</Button>
        <Button onClick={cancelRuleDraft}>{t('cancel')}</Button>
      </div>
    </div>}

    {templateDraft && <div className={css.card}>
      <h3 className={css.sectionTitle}>{templateDraft.id ? t('mailEditTemplate') : t('mailAddTemplate')}</h3>
      <Field label={t('mailTemplateName')}>
        <Input value={templateDraft.name} onChange={onTemplateNameInput} />
      </Field>
      <Field label={t('subject')}>
        <Input value={templateDraft.subject} onChange={onTemplateSubjectInput} />
      </Field>
      <Field label={t('body')}>
        <textarea value={templateDraft.body} className={css.textarea}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
            setTemplateDraft(current => current ? { ...current, body: event.target.value } : current)
          }} />
      </Field>
      <p className={css.muted}>{t('mailTemplatePlaceholders')}</p>
      <div className={css.row}>
        <Button disabled={busy} onClick={saveTemplateDraft}>{t('save')}</Button>
        <Button onClick={cancelTemplateDraft}>{t('cancel')}</Button>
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
        <Input value={draftEdit.subject} onChange={onDraftSubjectInput} />
      </Field>
      <Field label={t('body')}>
        <textarea value={draftEdit.body} className={css.textarea}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
            setDraftEdit({ ...draftEdit, body: event.target.value })
          }} />
      </Field>
      <Field label={t('mailScheduleAt')}>
        <Input type="datetime-local" value={draftEdit.sendAt ?? ''} onChange={onDraftSendAtInput} />
      </Field>
      <div className={css.row}>
        <Button disabled={busy} onClick={saveDraftEdit}>{t('save')}</Button>
        <Button onClick={cancelDraftEdit}>{t('cancel')}</Button>
      </div>
    </div>}
  </section>
}
