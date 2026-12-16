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
  html?: boolean
  stationery?: string
  readReceipt?: boolean
  importance?: 'high' | 'normal' | 'low'
  sentAt?: string | null
  messageId?: string
}
interface MailTask {
  id: string
  accountId: string
  key: string
  title: string
  dueAt: string | null
  done: boolean
  createdAt: string
}
interface MailAutomation { id: string; autoRead: boolean; unreadOnly: boolean; actions: string[]; intervalMinutes: number }
interface MailPage { list: MailRecord[]; total: number; page: number; pageSize: number; hasMore: boolean }
interface MailBinding { id: string; twinId: string; twin?: { name: string } | null }
interface MailIndexItem {
  accountId: string
  accountName?: string
  key: string
  subject: string
  fromAddress: string
  fromName: string
  receivedAt: string
  unread: boolean
  starred?: boolean
  labels?: string[]
  priority?: 0 | 1 | 2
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
interface MailMessageDetail extends MailIndexItem {
  text: string
  html?: string
  cc?: string
  uid?: string
  readReceiptRequested?: boolean
}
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
  html: false, stationery: '', readReceipt: false, importance: 'normal',
}
/** 信纸：只包一层居中的正文容器，颜色全部取宿主 token。 */
const STATIONERY = [
  { id: 'paper', name: '素纸' },
  { id: 'lined', name: '横线' },
  { id: 'business', name: '商务' },
] as const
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

/**
 * 邮件 HTML 消毒：去掉脚本、事件属性、iframe/object 等可执行内容，
 * 外链图片与链接保留但统一在新窗口打开。邮件正文永远是不可信输入。
 */
function sanitizeMailHtml(html: string): string {
  if (typeof DOMParser === 'undefined') return ''
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('script, iframe, object, embed, link, meta, base, form, input, button').forEach((node) => { node.remove() })
  const ALLOWED = new Set([
    'A', 'P', 'DIV', 'SPAN', 'BR', 'HR', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'SUB', 'SUP', 'SMALL',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'DL', 'DT', 'DD', 'BLOCKQUOTE', 'PRE', 'CODE',
    'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'CAPTION', 'IMG', 'FONT', 'CENTER',
  ])
  for (const element of [...doc.body.querySelectorAll('*')]) {
    if (!ALLOWED.has(element.tagName)) {
      element.replaceWith(...element.childNodes as unknown as Node[])
      continue
    }
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase()
      const value = attribute.value
      const keep = name === 'href' || name === 'src' || name === 'alt' || name === 'title'
        || name === 'width' || name === 'height' || name === 'align' || name === 'colspan' || name === 'rowspan'
        || name === 'style' || name === 'color' || name === 'bgcolor' || name === 'class' || name === 'dir'
      if (!keep || name.startsWith('on')) { element.removeAttribute(attribute.name); continue }
      if ((name === 'href' || name === 'src') && /^\s*(javascript|vbscript|data:text\/html)/i.test(value)) {
        element.removeAttribute(attribute.name)
      }
      if (name === 'style' && /expression|javascript:|url\(\s*['"]?\s*javascript/i.test(value)) {
        element.removeAttribute(attribute.name)
      }
    }
    if (element.tagName === 'A') {
      element.setAttribute('target', '_blank')
      element.setAttribute('rel', 'noreferrer noopener')
    }
  }
  return doc.body.innerHTML
}

/** 纯文本转义成可放进 HTML 的段落；换行保留。 */
function textToHtml(text: string): string {
  const escape = (value: string): string => value
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  return text.split(/\n{2,}/).map(block =>
    `<p>${escape(block).replace(/\n/g, '<br>')}</p>`).join('\n')
}

/** 信纸只决定正文的外框与底色；颜色用中性值，收件人客户端都能显示。 */
function stationeryWrap(html: string, stationery: string): string {
  if (stationery === '') return html
  const style = stationery === 'lined'
    ? 'max-width:640px;margin:0 auto;padding:24px;background:#fdfdf7;background-image:repeating-linear-gradient(#fdfdf7 0 27px,#e8e8dd 27px 28px);border:1px solid #e5e5d8;'
    : stationery === 'business'
      ? 'max-width:640px;margin:0 auto;padding:24px;background:#ffffff;border-top:3px solid #1f3a5f;'
      : 'max-width:640px;margin:0 auto;padding:24px;background:#ffffff;'
  return `<div style="font:14px/1.7 -apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#1f2328;${style}">${html}</div>`
}

/**
 * 邮件 HTML 正文：消毒后放进 sandbox iframe（不给 allow-scripts），
 * 外链在父窗口的默认样式下打开；高度按内容自适应。
 */
function MailHtmlPreview(props: { html: string; t: Translate }): React.ReactNode {
  const { html, t } = props
  const clean = sanitizeMailHtml(html)
  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank">
<style>body{margin:0;font:14px/1.65 -apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#1f2328;overflow-wrap:anywhere;background:transparent}
img{max-width:100%;height:auto}table{max-width:100%}a{color:#2563eb}
blockquote{margin:8px 0;padding-left:10px;border-left:2px solid #d0d7de;color:#57606a}</style></head><body>${clean}</body></html>`
  return <iframe title={t('mailRichBody')} sandbox="allow-popups allow-popups-to-escape-sandbox"
    srcDoc={srcDoc} className={css.mailFrame} />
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


/** 邮件行：Foxmail 式一条一行，未读点、发件人、主题、日期，右侧星标与附件标记。 */
function MessageRow(props: {
  item: MailIndexItem
  active: boolean
  /** 批量操作是否选中了这一行。 */
  picked: boolean
  busy: boolean
  t: Translate
  onOpen: (item: MailIndexItem) => void
  onMark: (item: MailIndexItem, flag: 'read' | 'starred', value: boolean) => void
  onDelete: (item: MailIndexItem) => void
  onPick: (item: MailIndexItem, picked: boolean) => void
}): React.ReactNode {
  const { item, active, picked, busy, t, onOpen, onMark, onDelete, onPick } = props
  const open = useCallback((): void => { onOpen(item) }, [item, onOpen])
  const star = useCallback((event: React.MouseEvent): void => {
    event.stopPropagation(); onMark(item, 'starred', item.starred !== true)
  }, [item, onMark])
  const read = useCallback((event: React.MouseEvent): void => {
    event.stopPropagation(); onMark(item, 'read', !item.unread)
  }, [item, onMark])
  const remove = useCallback((event: React.MouseEvent): void => {
    event.stopPropagation(); onDelete(item)
  }, [item, onDelete])
  const when = new Date(item.receivedAt)
  const stamp = Number.isNaN(when.getTime())
    ? ''
    : when.toLocaleDateString() === new Date().toLocaleDateString()
      ? when.toLocaleTimeString().slice(0, 5)
      : when.toLocaleDateString()
  return <div role="button" tabIndex={0} className={css.mailRow} aria-pressed={active}
    data-unread={item.unread || undefined}
    data-picked={picked || undefined}
    onClick={open}
    onKeyDown={(event) => {
      if (event.target !== event.currentTarget) return
      if (event.key === 'Enter') { event.preventDefault(); open() }
      if (event.key === ' ') { event.preventDefault(); read(event as unknown as React.MouseEvent) }
      if (event.key === 'Delete') { event.preventDefault(); remove(event as unknown as React.MouseEvent) }
    }}>
    <input type="checkbox" className={css.pickBox} checked={picked}
      aria-label={`${t('mailPick')} ${item.subject || t('mailNoSubject')}`}
      onClick={(event) => { event.stopPropagation() }}
      onChange={(event: ChangeEvent<HTMLInputElement>) => { onPick(item, event.target.checked) }} />
    <span className={css.unreadDot} aria-hidden="true" />
    <span className={css.mailSender} title={item.fromAddress}>{item.fromName || item.fromAddress}</span>
    <span className={css.mailMain}>
      <span className={css.mailSubject}>{item.subject || t('mailNoSubject')}</span>
      {item.accountName && <span className={css.mailAccount}>{item.accountName}</span>}
    </span>
    <span className={css.mailMarks}>
      {item.hasAttachments && <span className={css.attachMark} title={t('mailHasAttachment')} aria-hidden="true" />}
      {item.starred === true && <span className={css.starOn} title={t('mailStar')} aria-hidden="true" />}
    </span>
    <span className={css.mailDate}>{stamp}</span>
    <span className={css.mailActions}>
      <button type="button" className={css.iconAction} disabled={busy}
        title={item.starred === true ? t('mailUnstar') : t('mailStar')}
        aria-label={item.starred === true ? t('mailUnstar') : t('mailStar')} onClick={star} />
      <button type="button" className={css.iconAction} disabled={busy}
        title={item.unread ? t('mailMarkRead') : t('mailMarkUnread')}
        aria-label={item.unread ? t('mailMarkRead') : t('mailMarkUnread')} onClick={read} />
      <button type="button" className={css.iconAction} disabled={busy}
        title={t('mailDeleteMessage')} aria-label={t('mailDeleteMessage')} onClick={remove} />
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
export function MailboxPanel(props: PropsLocale<typeof InsightNS> & {
  initialAccountId?: string
  /** 宿主原生目录选择器；写信附件用它选目录再列文件。 */
  pickDirectory?: () => Promise<string | null>
}): React.ReactNode {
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
  /** 列表排序与筛选：只在本地已同步的邮件头上生效。 */
  const [sortBy, setSortBy] = useState<'time' | 'sender' | 'priority'>('time')
  const [filterBy, setFilterBy] = useState<'all' | 'unread' | 'starred' | 'attachments'>('all')
  const [offset, setOffset] = useState(0)
  const [message, setMessage] = useState<MailMessageDetail | null>(null)
  /** 列表里高亮的邮件；阅读区仍由 message 决定。 */
  const [activeKey, setActiveKey] = useState('')
  /** 批量操作选中的邮件键。 */
  const [pickedKeys, setPickedKeys] = useState<string[]>([])
  const [attachments, setAttachments] = useState<MailAttachment[]>([])
  const [folderRows, setFolderRows] = useState<string[]>([])
  const [folderPick, setFolderPick] = useState('')
  const [folderMessages, setFolderMessages] = useState<MailIndexItem[]>([])
  const [showCreate, setShowCreate] = useState(false)
  /** 主视图：Foxmail 式邮件三栏，或账号/自动化设置页。 */
  const [view, setView] = useState<'mail' | 'settings'>('mail')
  /** 正在编辑的账号 id；空表示新增。 */
  const [editingId, setEditingId] = useState('')
  const [form, setForm] = useState<Record<string, string>>(EMPTY_FORM)
  const [draftEdit, setDraftEdit] = useState<MailDraft | null>(null)
  const [draftTemplate, setDraftTemplate] = useState('')
  const [compose, setCompose] = useState<Record<string, string | boolean> | null>(null)
  /** 写信附件：目录里列出的候选文件与已选中的附件。 */
  const [attachCandidates, setAttachCandidates] = useState<Array<{ path: string; name: string; size: number; type: string }>>([])
  const [attachPicked, setAttachPicked] = useState<Array<{ path: string; name: string; size: number; type: string }>>([])
  const [ruleDraft, setRuleDraft] = useState<Record<string, string | boolean> | null>(null)
  const [templateDraft, setTemplateDraft] = useState<Record<string, string> | null>(null)
  const [meta, setMeta] = useState({ signature: '', autoSend: false, autoSendDailyLimit: '10' })
  const [twinDraft, setTwinDraft] = useState('')
  const [labels, setLabels] = useState<string[]>([])
  /** 原文对话框：邮件头 + 纯文本。 */
  const [rawView, setRawView] = useState<{ headers: Record<string, string>; text: string } | null>(null)
  const [tasks, setTasks] = useState<MailTask[]>([])
  const [sentDrafts, setSentDrafts] = useState<MailDraft[]>([])
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const fetchThreads = useCallback(async (
    accountId: string, nextQuery: string, nextOffset: number,
  ): Promise<MailThread[]> =>
    mailList<MailThread>('threads', {
      limit: PAGE, pageSize: 40, offset: nextOffset,
      ...(accountId && accountId !== ALL ? { accountId } : {}),
      ...(nextQuery.trim() === '' ? {} : { query: nextQuery }),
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
      // 邮件列表在三栏视图里对所有选择都加载：统一收件箱跨账号，单账号只看自己。
      setThreads(await fetchThreads(id, query, 0))
      setOffset(0)
      if (id === ALL) {
        setRecords(EMPTY_PAGE); setDrafts([]); setBindings([]); setAutomation(null); setRules([])
        return
      }
      if (id) {
        const [recordPage, draftRows, bindingRows, automationRow, ruleRows, labelRows, taskRows, sentRows] = await Promise.all([
          mail<MailPage>('records', { accountId: id, page: '1', pageSize: '10' }),
          mailList<MailDraft>('drafts', { accountId: id }),
          mailList<MailBinding>('bindings', { id }),
          // 引擎返回单个设置对象；兼容早期返回数组的宿主。
          mail<MailAutomation | MailAutomation[]>('automation', { id }),
          mailList<MailRule>('rules', { id }),
          mailList<string>('labels'),
          mailList<MailTask>('tasks', { id }),
          mailList<MailDraft>('sent', { id }),
        ])
        setRecords(recordPage); setDrafts(draftRows); setBindings(bindingRows); setRules(ruleRows)
        setLabels(labelRows); setTasks(taskRows); setSentDrafts(sentRows)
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
      const rows = await fetchThreads(selected, query, nextOffset)
      setThreads((current) => {
        if (!append) return rows
        const merged = new Map(current.map(thread => [thread.threadKey, thread]))
        for (const thread of rows) merged.set(thread.threadKey, thread)
        return [...merged.values()]
      })
      setOffset(nextOffset)
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [fetchThreads, query, selected])

  const openMessage = async (item: { accountId: string; key: string; folder: string }) => {
    setBusy(true); setError(''); setAttachments([]); setActiveKey(item.key)
    try {
      const detail = await mail<MailMessageDetail>('message', { id: item.accountId, key: item.key, folder: item.folder })
      setMessage(detail)
      // 阅读区像 Foxmail 一样直接列出附件；失败不影响正文展示。
      void mailList<MailAttachment>('attachments', {
        id: item.accountId, key: item.key, folder: item.folder,
      }).then(setAttachments).catch(() => undefined)
      // 归档/移动入口需要文件夹清单；失败不影响正文展示。
      const folders = await mailList<{ path: string }>('folders', { id: item.accountId }).catch(() => [])
      setFolderRows(folders.map(folder => folder.path))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }

  /** 标记一封邮件：已读/未读或星标；成功后刷新列表与阅读区。 */
  const markMessage = useCallback(async (
    item: { accountId: string; key: string; folder: string }, flag: 'read' | 'starred', value: boolean,
  ): Promise<void> => {
    setBusy(true); setError('')
    try {
      await mail('mark', { id: item.accountId, key: item.key, folder: item.folder, flag, value })
      const entry = (entry: MailIndexItem): MailIndexItem => entry.key === item.key
        ? {
          ...entry,
          unread: flag === 'read' ? !value : entry.unread,
          starred: flag === 'starred' ? value : entry.starred === true,
        }
        : entry
      setThreads(current => current.map(thread => ({ ...thread, items: thread.items.map(entry) })))
      setFolderMessages(current => current.map(entry))
      setMessage(current => current && current.key === item.key
        ? {
          ...current,
          unread: flag === 'read' ? !value : current.unread,
          starred: flag === 'starred' ? value : current.starred === true,
        }
        : current)
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  /** 删除一封邮件：服务端优先移到回收站，并把它从列表与阅读区移除。 */
  const removeMessage = useCallback(async (
    item: { accountId: string; key: string; folder: string },
  ): Promise<void> => {
    setBusy(true); setError(''); setNotice('')
    try {
      await mail('delete-message', { id: item.accountId, key: item.key, folder: item.folder })
      setThreads(current => current
        .map(thread => ({ ...thread, items: thread.items.filter(entry => entry.key !== item.key) }))
        .filter(thread => thread.items.length > 0))
      setFolderMessages(current => current.filter(entry => entry.key !== item.key))
      if (message?.key === item.key) { setMessage(null); setAttachments([]); setActiveKey('') }
      setNotice(t('mailSuccess'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [message, t])

  /** 把邮件移到文件夹（归档）；移走后从列表与阅读区移除。 */
  const moveMessage = useCallback(async (
    item: { accountId: string; key: string; folder: string }, to: string,
  ): Promise<void> => {
    setBusy(true); setError(''); setNotice('')
    try {
      await mail('archive', { id: item.accountId, key: item.key, folder: item.folder, to })
      setThreads(current => current
        .map(thread => ({ ...thread, items: thread.items.filter(entry => entry.key !== item.key) }))
        .filter(thread => thread.items.length > 0))
      setFolderMessages(current => current.filter(entry => entry.key !== item.key))
      if (message?.key === item.key) { setMessage(null); setAttachments([]); setActiveKey('') }
      setNotice(t('mailSuccess'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [message, t])

  /** 标签/优先级/待办都是本地归类，失败了只提示原因，不改列表顺序。 */
  const toggleLabel = useCallback(async (
    item: { accountId: string; key: string }, label: string, on: boolean,
  ): Promise<void> => {
    setBusy(true); setError('')
    try {
      const entry = await mail<MailIndexItem>('tag', { id: item.accountId, key: item.key, label, on })
      const patch = (row: MailIndexItem): MailIndexItem => row.key === item.key ? { ...row, labels: entry.labels ?? [] } : row
      setThreads(current => current.map(thread => ({ ...thread, items: thread.items.map(patch) })))
      setFolderMessages(current => current.map(patch))
      setMessage(current => current && current.key === item.key ? { ...current, labels: entry.labels ?? [] } : current)
      setLabels(await mailList<string>('labels'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  const setPriority = useCallback(async (
    item: { accountId: string; key: string }, priority: 0 | 1 | 2,
  ): Promise<void> => {
    setBusy(true); setError('')
    try {
      await mail('priority', { id: item.accountId, key: item.key, priority })
      const patch = (row: MailIndexItem): MailIndexItem => row.key === item.key ? { ...row, priority } : row
      setThreads(current => current.map(thread => ({ ...thread, items: thread.items.map(patch) })))
      setFolderMessages(current => current.map(patch))
      setMessage(current => current && current.key === item.key ? { ...current, priority } : current)
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  /** 撤回：本地恢复为草稿，服务器能撤回时一并撤回，并把结果如实告诉用户。 */
  const withdraw = useCallback(async (sent: MailDraft): Promise<void> => {
    if (!window.confirm(t('mailWithdrawConfirm'))) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await mail<{ withdrawn: boolean; server: boolean; note: string }>('withdraw', { id: sent.id })
      setNotice(result.note)
      await load()
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [load, t])

  const toggleTask = useCallback(async (task: MailTask): Promise<void> => {
    setBusy(true); setError('')
    try {
      const next = await mail<MailTask>('toggle-task', { id: task.id })
      setTasks(current => current.map(row => row.id === next.id ? next : row))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  const removeTask = useCallback(async (task: MailTask): Promise<void> => {
    setBusy(true); setError('')
    try {
      await mail('remove-task', { id: task.id })
      setTasks(current => current.filter(row => row.id !== task.id))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  /** 原文：完整邮件头与纯文本，用于排查投递与反垃圾问题。 */
  const showRaw = useCallback(async (item: MailMessageDetail): Promise<void> => {
    setBusy(true); setError('')
    try {
      setRawView(await mail<{ headers: Record<string, string>; text: string }>('raw', {
        id: item.accountId, key: item.key, folder: item.folder,
      }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  /** 回应阅读收条请求：对方明确请求时才出现这个按钮。 */
  const sendReceipt = useCallback(async (item: MailMessageDetail): Promise<void> => {
    setBusy(true); setError(''); setNotice('')
    try {
      await mail('send-receipt', { id: item.accountId, to: item.fromAddress, subject: item.subject })
      setNotice(t('mailReceiptSent'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [t])

  /** 批量操作：逐个执行，单个失败不中断其余，最后汇总结果。 */
  const runBatch = useCallback(async (action: 'read' | 'starred' | 'delete', value: boolean): Promise<void> => {
    const targets = [...threads.flatMap(thread => thread.items), ...folderMessages]
      .filter(item => pickedKeys.includes(item.key))
    const unique = [...new Map(targets.map(item => [item.key, item])).values()]
    if (unique.length === 0) return
    setBusy(true); setError(''); setNotice('')
    let failed = 0
    for (const item of unique) {
      try {
        if (action === 'delete') {
          await mail('delete-message', { id: item.accountId, key: item.key, folder: item.folder })
        } else {
          await mail('mark', { id: item.accountId, key: item.key, folder: item.folder, flag: action, value })
        }
      } catch { failed += 1 }
    }
    setPickedKeys([])
    setNotice(failed === 0 ? t('mailSuccess') : `${t('mailBatchPartial')}：${unique.length - failed} / ${unique.length}`)
    setBusy(false)
    await load()
  }, [folderMessages, load, pickedKeys, t, threads])

  const pickMessage = useCallback((item: MailIndexItem, picked: boolean): void => {
    setPickedKeys(current => picked ? [...new Set([...current, item.key])] : current.filter(key => key !== item.key))
  }, [])

  const addTaskFromMessage = useCallback(async (item: MailMessageDetail): Promise<void> => {
    setBusy(true); setError(''); setNotice('')
    try {
      await mail('add-task', { id: item.accountId, key: item.key, title: item.subject || t('mailNoSubject') })
      setTasks(await mailList<MailTask>('tasks', { id: item.accountId }))
      setNotice(t('mailSuccess'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [t])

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

  const openCompose = useCallback((accountId?: string, prefill?: { to?: string; cc?: string; subject?: string; body?: string }): void => {
    const target = accountId && accountId !== ALL ? accountId : (accounts[0]?.id ?? '')
    if (target === '') { setError(t('mailNoAccounts')); return }
    setAttachCandidates([]); setAttachPicked([])
    setCompose({
      ...EMPTY_COMPOSE,
      accountId: target,
      to: prefill?.to ?? '',
      cc: prefill?.cc ?? '',
      subject: prefill?.subject ?? '',
      body: prefill?.body ?? '',
    })
  }, [accounts, t])

  /** 回复/全部回复/转发：把原信内容按 Foxmail 的引用格式预填进写信。 */
  const replyTo = useCallback((mode: 'reply' | 'replyAll' | 'forward'): void => {
    if (!message) return
    const prefix = mode === 'forward' ? 'Fwd: ' : 'Re: '
    const subject = message.subject.startsWith(prefix) ? message.subject : `${prefix}${message.subject}`
    const quoted = `\n\n—— 原始邮件 ——\n发件人：${message.fromName || message.fromAddress} <${message.fromAddress}>\n时间：${new Date(message.receivedAt).toLocaleString()}\n\n${message.text}`
    openCompose(message.accountId, {
      to: mode === 'forward' ? '' : message.fromAddress,
      ...(mode === 'replyAll' && message.cc ? { cc: message.cc } : {}),
      subject,
      body: mode === 'forward' ? quoted.trimStart() : quoted,
    })
    // 转发带原附件：原邮件有附件时，直接把同一批 part 列进写信附件区。
    if (mode === 'forward' && message.hasAttachments) {
      void mailList<MailAttachment>('attachments', {
        id: message.accountId, key: message.key, folder: message.folder,
      }).then((files) => {
        setAttachCandidates(files.map(file => ({
          path: `remote:${message.accountId}:${message.folder}:${message.key}:${file.part}`,
          name: file.name, size: file.size, type: file.type,
        })))
        setAttachPicked(files.map(file => ({
          path: `remote:${message.accountId}:${message.folder}:${message.key}:${file.part}`,
          name: file.name, size: file.size, type: file.type,
        })))
      }).catch(() => undefined)
    }
  }, [message, openCompose])

  // 和 Foxmail 一样，打开即已读。只在消息首次出现时触发一次。
  useEffect(() => {
    if (!message || !message.unread) return
    void markMessage(message, 'read', true)
    // markMessage 会同步更新 message.unread，因此不会重复触发。
  }, [message, markMessage])

  /** 阅读区的键盘快捷键：输入框里不拦截，Esc 关闭，Delete 删除，M/S/R 标记与回复。 */
  useEffect(() => {
    if (!message) return
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const key = event.key.toLowerCase()
      if (event.key === 'Escape') { event.preventDefault(); setMessage(null); setAttachments([]); setActiveKey('') }
      else if (event.key === 'Delete') { event.preventDefault(); void removeMessage(message) }
      else if (key === 'm') { event.preventDefault(); void markMessage(message, 'read', !message.unread) }
      else if (key === 's') { event.preventDefault(); void markMessage(message, 'starred', message.starred !== true) }
      else if (key === 'r') { event.preventDefault(); replyTo('reply') }
    }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('keydown', onKey) }
  }, [message, markMessage, removeMessage, replyTo])

  /** 选目录 → Host 列出可作附件的文件 → 用户勾选。 */
  const pickAttachments = useCallback(async (): Promise<void> => {
    if (!props.pickDirectory) { setError(t('mailAttachUnavailable')); return }
    setError('')
    try {
      const dir = await props.pickDirectory()
      if (!dir) return
      setAttachCandidates(await mailList<{ path: string; name: string; size: number; type: string }>(
        'list-attach-dir', { dir }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
  }, [props, t])

  const toggleAttachment = useCallback((file: { path: string; name: string; size: number; type: string }, on: boolean): void => {
    setAttachPicked(current => on
      ? [...current.filter(row => row.path !== file.path), file]
      : current.filter(row => row.path !== file.path))
  }, [])

  const submitCompose = useCallback(async (sendNow: boolean): Promise<void> => {
    if (!compose) return
    const scheduled = String(compose.scheduleAt ?? '').trim()
    setBusy(true); setError(''); setNotice('')
    try {
      // 富文本或信纸需要 HTML 正文；否则保持纯文本，避免改动用户输入。
      const stationery = String(compose.stationery ?? '')
      const wantsHtml = compose.html === true || stationery !== ''
      const body = wantsHtml ? stationeryWrap(textToHtml(String(compose.body)), stationery) : compose.body
      // 延时 1 分钟：当作一分钟后发送的定时草稿，期间可在草稿箱取消。
      const delayed = sendNow && compose.delayMinute === true
      const result = await mail<MailDraft & { serverDraftError?: string }>('compose', {
        ...compose, body, html: wantsHtml,
        sendNow: sendNow && !delayed,
        scheduleAt: sendNow && !delayed ? '' : delayed ? new Date(Date.now() + 60000).toISOString() : scheduled,
        attachments: attachPicked,
      })
      setCompose(null); setAttachCandidates([]); setAttachPicked([])
      await load()
      if (result.serverDraftError) setError(`${t('mailServerDraftFailed')}：${result.serverDraftError}`)
      else setNotice(t('mailSuccess'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [attachPicked, compose, load, t])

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
  const closeMessage = useCallback((): void => { setMessage(null); setAttachments([]); setActiveKey('') }, [])
  const archiveInto = useCallback((folder: string): void => { if (message) void moveMessage(message, folder) }, [message, moveMessage])
  const saveAttachmentFile = useCallback((attachment: MailAttachment): void => { void saveAttachment(attachment) }, [saveAttachment])

  const refreshAll = useCallback((): void => { void run(load) }, [load, run])
  const toggleCreate = useCallback((): void => {
    setShowCreate((current) => { if (current) { setEditingId(''); setForm(EMPTY_FORM) } return !current })
  }, [])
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


  const draftList = drafts.map(draft => <DraftRow key={draft.id} draft={draft} busy={busy} t={t}
    onEdit={editDraftRow} onSend={sendDraftRow} onDelete={deleteDraftRow} />)

  const ruleList = rules.map(rule => <RuleRow key={rule.id} rule={rule} busy={busy} t={t}
    actionLabel={ruleActionLabel(rule.action)}
    onEdit={editRuleRow} onToggle={toggleRuleRow} onDelete={deleteRuleRow} />)

  const templateList = templates.map(template => <TemplateRow key={template.id} template={template} busy={busy} t={t}
    onEdit={editTemplateRow} onDelete={deleteTemplateRow} />)

  const messageCard = message ? <div className={css.reader}>
    <div className={`${css.row} ${css.rowBetween}`}>
      <h3 className={css.readerSubject}>{message.subject || t('mailNoSubject')}</h3>
      <Button size="sm" onClick={closeMessage}>{t('cancel')}</Button>
    </div>
    <p className={css.muted}>{`${message.fromName || message.fromAddress} <${message.fromAddress}> · ${new Date(message.receivedAt).toLocaleString()}`}</p>
    <div className={css.readerToolbar}>
      <Button size="sm" variant="primary" disabled={busy} onClick={() => { replyTo('reply') }}>{t('mailReply')}</Button>
      <Button size="sm" disabled={busy} onClick={() => { replyTo('replyAll') }}>{t('mailReplyAll')}</Button>
      <Button size="sm" disabled={busy} onClick={() => { replyTo('forward') }}>{t('mailForward')}</Button>
      <span className={css.toolbarGap} />
      <Button size="sm" disabled={busy} onClick={() => { void markMessage(message, 'starred', message.starred !== true) }}>
        {message.starred === true ? t('mailUnstar') : t('mailStar')}
      </Button>
      <Button size="sm" disabled={busy} onClick={() => { void markMessage(message, 'read', !message.unread) }}>
        {message.unread ? t('mailMarkRead') : t('mailMarkUnread')}
      </Button>
      {folderRows.slice(0, 4).map(folder => <ArchiveButton key={folder} folder={folder} busy={busy} t={t}
        onArchive={archiveInto} />)}
      <Button size="sm" disabled={busy} onClick={() => { void showRaw(message) }}>{t('mailShowRaw')}</Button>
      {message.readReceiptRequested && <Button size="sm" disabled={busy}
        onClick={() => { void sendReceipt(message) }}>{t('mailSendReceipt')}</Button>}
      <Button size="sm" disabled={busy} onClick={() => { void removeMessage(message) }}>{t('mailDeleteMessage')}</Button>
    </div>
    <div className={css.readerMeta}>
      <label className={css.inlineLabel}>{t('mailPriority')}
        <select className={css.selectCompact} value={String(message.priority ?? 0)}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            void setPriority(message, Number(event.target.value) as 0 | 1 | 2)
          }}>
          <option value="0">{t('mailPriorityNormal')}</option>
          <option value="1">{t('mailPriorityImportant')}</option>
          <option value="2">{t('mailPriorityUrgent')}</option>
        </select>
      </label>
      <label className={css.inlineLabel}>{t('mailLabel')}
        <select className={css.selectCompact} value=""
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            const label = event.target.value
            if (label === '') return
            void toggleLabel(message, label, !(message.labels ?? []).includes(label))
          }}>
          <option value="">{t('mailLabelPick')}</option>
          {labels.map(name => <option key={name} value={name}>
            {`${name}${(message.labels ?? []).includes(name) ? ' ✓' : ''}`}
          </option>)}
        </select>
      </label>
      {(message.labels ?? []).map(name => <span key={name} className={css.labelChip}>
        {name}
        <button type="button" aria-label={`${t('mailLabelRemove')} ${name}`} onClick={() => { void toggleLabel(message, name, false) }}>×</button>
      </span>)}
      <Button size="sm" disabled={busy} onClick={() => { void addTaskFromMessage(message) }}>{t('mailCreateTask')}</Button>
    </div>
    {message.html ? <MailHtmlPreview html={message.html} t={t} /> : <p className={css.bodyText}>{message.text || t('mailMessageEmpty')}</p>}
    {message.html && message.text && <details className={css.plainDetails}>
      <summary>{t('mailPlainText')}</summary>
      <p className={css.bodyText}>{message.text}</p>
    </details>}
    {attachments.length > 0 && <div className={css.attachmentList}>
      <span className={css.muted}>{`${t('mailAttachments')} · ${attachments.length}`}</span>
      {attachments.map(attachment => <AttachmentRow key={attachment.part} attachment={attachment} busy={busy} t={t}
        onSave={saveAttachmentFile} />)}
    </div>}
  </div> : null

  /** 筛选先作用于每封邮件，再丢掉空会话；排序按会话首封。 */
  const visibleThreads = (() => {
    const keep = (item: MailIndexItem): boolean => filterBy === 'all'
      || (filterBy === 'unread' ? item.unread : filterBy === 'starred' ? item.starred === true : item.hasAttachments)
    const rows = threads
      .map(thread => ({ ...thread, items: thread.items.filter(keep) }))
      .filter(thread => thread.items.length > 0)
    if (sortBy === 'time') return rows
    return [...rows].sort((left, right) => {
      const first = (thread: MailThread): MailIndexItem => thread.items[0] as MailIndexItem
      if (sortBy === 'sender') return first(left).fromAddress.localeCompare(first(right).fromAddress)
      return (first(right).priority ?? 0) - (first(left).priority ?? 0)
    })
  })()

  const threadList = visibleThreads.map(thread =>
    <article key={thread.threadKey} className={css.threadGroup}>
      <div className={`${css.row} ${css.rowBetween}`}>
        <strong className={css.threadSubject}>{thread.subject || t('mailNoSubject')}</strong>
        <span className={css.muted}>{`${thread.count} 封 · ${new Date(thread.lastAt).toLocaleString()}`}</span>
      </div>
      {thread.items.map(item => <MessageRow key={`${item.accountId}:${item.key}`} item={item}
        active={activeKey === item.key} picked={pickedKeys.includes(item.key)} busy={busy} t={t}
        onOpen={openMessage} onMark={markMessage} onDelete={removeMessage} onPick={pickMessage} />)}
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
      <Field label={t('mailImportance')}>
        <select className={css.select} value={String(compose.importance ?? 'normal')}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            setCompose(current => current ? { ...current, importance: event.target.value } : current)
          }}>
          <option value="high">{t('mailImportanceHigh')}</option>
          <option value="normal">{t('mailImportanceNormal')}</option>
          <option value="low">{t('mailImportanceLow')}</option>
        </select>
      </Field>
      <Field label={t('mailStationery')}>
        <select className={css.select} value={String(compose.stationery ?? '')}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            setCompose(current => current ? { ...current, stationery: event.target.value } : current)
          }}>
          <option value="">{t('mailStationeryNone')}</option>
          {STATIONERY.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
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
    <div className={css.section}>
      <div className={`${css.row} ${css.rowBetween}`}>
        <strong className={css.fieldLabel}>{`${t('mailAttachFiles')}${attachPicked.length ? ` · ${attachPicked.length}` : ''}`}</strong>
        <Button size="sm" disabled={!props.pickDirectory} onClick={() => { void pickAttachments() }}>{t('mailPickAttachDir')}</Button>
      </div>
      {attachPicked.length > 0 && <div className={css.row}>
        {attachPicked.map(file => <span key={file.path} className={css.labelChip}>{file.name}
          <button type="button" aria-label={`${t('delete')} ${file.name}`} onClick={() => { toggleAttachment(file, false) }}>×</button>
        </span>)}
      </div>}
      {attachCandidates.length > 0 && <div className={css.attachList}>
        {attachCandidates.map(file => <label key={file.path} className={css.attachCandidate}>
          <input type="checkbox" checked={attachPicked.some(row => row.path === file.path)}
            onChange={(event: ChangeEvent<HTMLInputElement>) => { toggleAttachment(file, event.target.checked) }} />
          <span className={css.attachName}>{file.name}</span>
          <span className={css.muted}>{`${Math.ceil(file.size / 1024)} KB`}</span>
        </label>)}
      </div>}
    </div>
    <div className={css.checkRow}>
      <Checkbox checked={compose.useSignature === true} label={t('mailUseSignature')} onChange={setComposeSignature} />
      <Checkbox checked={compose.serverDraft === true} label={t('mailServerDraft')} onChange={setComposeServerDraft} />
      <Checkbox checked={compose.html === true} label={t('mailRichText')} onChange={(next) => {
        setCompose(current => current ? { ...current, html: next } : current)
      }} />
      <Checkbox checked={compose.readReceipt === true} label={t('mailReadReceipt')} onChange={(next) => {
        setCompose(current => current ? { ...current, readReceipt: next } : current)
      }} />
      <Checkbox checked={compose.delayMinute === true} label={t('mailDelayMinute')} onChange={(next) => {
        setCompose(current => current ? { ...current, delayMinute: next } : current)
      }} />
    </div>
    <div className={css.row}>
      <Button variant="primary" disabled={busy || String(compose.to).trim() === ''} onClick={sendComposeNow}>{t('mailSendNow')}</Button>
      <Button disabled={busy || String(compose.to).trim() === ''} onClick={saveComposeDraft}>{t('mailSaveDraft')}</Button>
      <Button onClick={cancelCompose}>{t('cancel')}</Button>
    </div>
  </div> : null

  // 设置区：自动化、签名、规则、模板、通讯录、分身绑定、已发送、记录、草稿与待办。
  const settingsSections = accounts.length && account ? <div className={css.settingsView}>
    <div className={`${css.row} ${css.rowBetween}`}>
      <div><h3 className={css.sectionTitle}>{account.name}</h3><p className={css.muted}>{account.email}</p></div>
      <div className={css.actions}>
        <Button size="sm" disabled={busy} onClick={() => { editAccount(account) }}>{t('edit')}</Button>
        <Button size="sm" disabled={busy} onClick={() => { void removeAccount(account) }}>{t('delete')}</Button>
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
      <h3 className={css.sectionTitle}>{`${t('mailSent')} · ${sentDrafts.length}`}</h3>
      {sentDrafts.length
        ? sentDrafts.slice(0, 20).map(sent => <div key={sent.id} className={css.listRow}>
          <span>{`${sent.subject || t('mailNoSubject')} · ${sent.toAddress}`}</span>
          <span className={css.row}>
            <span className={css.muted}>{sent.sentAt ? new Date(sent.sentAt).toLocaleString() : ''}</span>
            <Button size="sm" disabled={busy} onClick={() => { void withdraw(sent) }}>{t('mailWithdraw')}</Button>
          </span>
        </div>)
        : <Empty>{t('mailNoSent')}</Empty>}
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

    <section className={css.section}>
      <h3 className={css.sectionTitle}>{`${t('mailTasks')} · ${tasks.length}`}</h3>
      {tasks.length
        ? tasks.map(task => <div key={task.id} className={css.listRow}>
          <Checkbox checked={task.done} label={task.title} onChange={() => { void toggleTask(task) }} />
          <span className={css.row}>
            {task.dueAt && <span className={css.muted}>{new Date(task.dueAt).toLocaleDateString()}</span>}
            <Button size="sm" disabled={busy} onClick={() => { void removeTask(task) }}>{t('delete')}</Button>
          </span>
        </div>)
        : <Empty>{t('mailNoTasks')}</Empty>}
    </section>
  </div> : <Empty>{t('mailNoAccounts')}</Empty>

  // Foxmail 式三栏：左侧文件夹与账号、中间邮件列表、右侧阅读区。
  const folderPane = <aside className={css.folderPane} aria-label={t('mailAccounts')}>
    <div className={css.folderGroup}>
      <button type="button" aria-pressed={selected === ALL}
        onClick={() => { setSelected(ALL); setMessage(null); setFolderPick('') }}
        className={css.folderItem}>
        <span className={css.folderName}>{t('mailUnifiedInbox')}</span>
        {totalUnread > 0 && <span className={css.badge}>{totalUnread}</span>}
      </button>
    </div>
    <div className={css.folderGroup}>
      {accounts.map(item => <button key={item.id} type="button" aria-pressed={item.id === selected}
        onClick={() => { selectAccount(item.id); setMessage(null); setFolderPick('') }}
        className={css.folderItem} title={item.email}>
        <span className={css.folderName}>{item.name}</span>
        {(item.unreadCount ?? 0) > 0 && <span className={css.badge}>{item.unreadCount}</span>}
      </button>)}
    </div>
    {account && <div className={css.folderGroup}>
      <span className={css.folderGroupTitle}>{t('mailFolders')}</span>
      {folderRows.map(folder => <button key={folder} type="button" aria-pressed={folderPick === folder}
        onClick={() => { openAccountFolder(folder) }} className={css.folderItem}>
        <span className={css.folderName}>{folder}</span>
      </button>)}
      <Button size="sm" variant="ghost" disabled={busy} onClick={loadCurrentFolders}>{t('mailLoadFolders')}</Button>
    </div>}
  </aside>

  const listPane = <div className={css.listPane}>
    <div className={css.listToolbar}>
      <Input className={css.searchInput as string} placeholder={t('mailSearchPlaceholder')} value={query}
        onChange={onQueryInput} />
      <Button size="sm" disabled={busy} onClick={searchFirst}>{t('mailSearch')}</Button>
      <Button size="sm" variant="primary" disabled={busy} onClick={composeInSelected}>{t('mailCompose')}</Button>
    </div>
    <div className={css.listToolbar}>
      <select className={`${css.select} ${css.selectCompact}`} aria-label={t('mailSort')} value={sortBy}
        onChange={(event: ChangeEvent<HTMLSelectElement>) => { setSortBy(event.target.value as typeof sortBy) }}>
        <option value="time">{t('mailSortTime')}</option>
        <option value="sender">{t('mailSortSender')}</option>
        <option value="priority">{t('mailSortPriority')}</option>
      </select>
      <select className={`${css.select} ${css.selectCompact}`} aria-label={t('mailFilter')} value={filterBy}
        onChange={(event: ChangeEvent<HTMLSelectElement>) => { setFilterBy(event.target.value as typeof filterBy) }}>
        <option value="all">{t('mailFilterAll')}</option>
        <option value="unread">{t('mailFilterUnread')}</option>
        <option value="starred">{t('mailFilterStarred')}</option>
        <option value="attachments">{t('mailFilterAttachments')}</option>
      </select>
    </div>
    {pickedKeys.length > 0 && <div className={css.batchBar}>
      <strong>{`${t('mailPicked')} ${pickedKeys.length}`}</strong>
      <Button size="sm" disabled={busy} onClick={() => { void runBatch('read', true) }}>{t('mailMarkRead')}</Button>
      <Button size="sm" disabled={busy} onClick={() => { void runBatch('starred', true) }}>{t('mailStar')}</Button>
      <Button size="sm" disabled={busy} onClick={() => { void runBatch('delete', true) }}>{t('mailDeleteMessage')}</Button>
      <Button size="sm" onClick={() => { setPickedKeys([]) }}>{t('cancel')}</Button>
    </div>}
    <div className={css.listScroll}>
      {loading
        ? <div className={css.muted}>{t('loading')}</div>
        : folderPick !== ''
          ? folderMessages.length
            ? <div className={css.threadGroup}>
              {folderMessages.map(item => <MessageRow key={`${item.accountId}:${item.key}`} item={item}
                active={activeKey === item.key} picked={pickedKeys.includes(item.key)} busy={busy} t={t}
                onOpen={openMessage} onMark={markMessage} onDelete={removeMessage} onPick={pickMessage} />)}
            </div>
            : <Empty>{t('mailFolderEmpty')}</Empty>
          : threadList.length ? threadList : <Empty>{t('mailNoMessages')}</Empty>}
    </div>
    {folderPick === '' && threads.length > 0 && <Button size="sm" disabled={busy} onClick={searchMore}>{t('mailLoadMore')}</Button>}
  </div>

  const readPane = <div className={css.readPane}>
    {composeCard ?? messageCard ?? <p className={css.muted}>{t('mailReadHint')}</p>}
  </div>

  let content: React.ReactNode
  if (accounts.length === 0) content = <Empty>{t('mailNoAccounts')}</Empty>
  else if (view === 'settings') content = settingsSections
  else content = <div className={css.client}>{folderPane}{listPane}{readPane}</div>

  return <section className={css.root}>
    <div className={css.header}>
      <div>
        <h2 className={css.title}>{t('mailbox')}</h2>
        <p className={css.muted}>{t('mailboxHint')}</p>
      </div>
      <div className={css.actions}>
        <Button size="sm" disabled={busy || loading} onClick={refreshAll}>{t('refresh')}</Button>
        <Button size="sm" variant="primary" disabled={accounts.length === 0} onClick={composeInSelected}>{t('mailCompose')}</Button>
        <Button size="sm" variant={view === 'settings' ? 'primary' : 'outline'}
          onClick={() => { setView(current => current === 'settings' ? 'mail' : 'settings') }}>
          {view === 'settings' ? t('mailBackToMail') : t('mailAccountSettings')}
        </Button>
        <Button size="sm" onClick={toggleCreate}>{showCreate ? t('cancel') : t('addMailAccount')}</Button>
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

    {rawView && <div className={css.card}>
      <div className={`${css.row} ${css.rowBetween}`}>
        <h3 className={css.sectionTitle}>{t('mailRawTitle')}</h3>
        <Button size="sm" onClick={() => { setRawView(null) }}>{t('cancel')}</Button>
      </div>
      <dl className={css.rawHeaders}>
        {Object.entries(rawView.headers).map(([name, value]) => <div key={name}>
          <dt>{name}</dt><dd>{value}</dd>
        </div>)}
      </dl>
      <textarea className={css.textarea} readOnly value={rawView.text} />
    </div>}
  </section>
}
