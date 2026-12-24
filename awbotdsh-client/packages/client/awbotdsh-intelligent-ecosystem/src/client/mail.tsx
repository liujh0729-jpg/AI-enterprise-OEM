/**
 * AI 邮箱面板（React）：统一收件箱与会话、账号、写信、规则、模板、通讯录、文件夹与附件。
 *
 * 全部读写走本插件自己的 Host 路由 `/api/intelligent-work/mail`（POST，`{ mailAction, ...input }`）；
 * 口令由 Host 写入宿主凭据服务，面板只提交一次、不读回。正文只在打开邮件时实时读取。
 */
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Button, Checkbox, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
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
  lastSyncAt?: string | null
  signature?: string
  unreadCount?: number
  autoSend?: boolean
  autoSendDailyLimit?: number
  /** 收信后保存原文到本地，并把服务器副本移入已删除文件夹。 */
  keepLocal?: boolean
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
interface MailMemory {
  id: string
  accountId: string
  content: string
  kind: 'fact' | 'procedure'
  scope: string
  createdAt: string
}
/** 本地保存的一封邮件：原文 .eml 在磁盘上，这里只有元数据。 */
interface MailLocalEntry {
  accountId: string
  key: string
  subject: string
  fromAddress: string
  fromName: string
  receivedAt: string
  folder: string
  file: string
  savedAt: string
}
interface MailAutomation {
  id: string
  autoRead: boolean
  unreadOnly: boolean
  actions: string[]
  intervalMinutes: number
  replyMode: 'draft' | 'send'
  skills: string[]
  instruction: string
}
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
  /** 待回复 / 等待回复 / 仅知会。 */
  status?: 'toReply' | 'awaiting' | 'fyi'
  items: MailIndexItem[]
}
interface MailMessageDetail extends MailIndexItem {
  text: string
  html?: string
  cc?: string
  uid?: string
  readReceiptRequested?: boolean
}
interface MailFolder { path: string; name: string; unseen?: number }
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
interface MailContact { address: string; name: string; accountId: string; count: number; lastSeenAt: string; group?: string }
/** 异常收件人：退信/投诉或手动加入。 */
interface MailBlockedRecipient { address: string; reason: 'bad' | 'manual'; count: number; note: string; updatedAt: string }
/** AI 生成的规则草案：由 ai-rule 返回，确认后经 save-rule 落库。 */
interface AiRuleDraft {
  name: string
  matchSender: string
  matchSubject: string
  matchHasAttachment: boolean
  action: 'skip' | 'summary' | 'draft' | 'auto_read' | 'move' | 'label' | 'delete' | 'forward'
  target: string
}
/** AI 提议的收件箱拆分视图。 */
interface AiSplitView {
  name: string
  matchAll: boolean
  conditions: Array<{ kind: string; value: string }>
}
/** 一次 AI 邮箱动作的展示结果：摘要类动作只有文本，建议类动作带结构化条目。 */
interface AiMailResult {
  kind: 'rules' | 'views' | 'archive' | 'text'
  text?: string
  rules?: AiRuleDraft[]
  views?: AiSplitView[]
  archive?: Array<{ key: string; subject: string; reason: string }>
}

/** 营销序列中的一封邮件（与 Host 侧 CampaignEmail 同形状，避免跨层运行时 import）。 */
interface CampaignEmail {
  stage: string
  subject: string
  subjectB: string
  body: string
  cta: string
}

const CAMPAIGN_GOALS = ['预约演示', '下载资料', '直接购买', '活动报名'] as const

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
/** 保存的搜索：本地持久化，换会话仍可用。 */
interface SavedSearch { name: string; query: string; filter: 'all' | 'unread' | 'starred' | 'attachments'; sort: 'time' | 'sender' | 'priority' }
const SAVED_SEARCH_KEY = 'awbotdsh.mail.savedSearches'

/** 读保存的搜索；存储不可用时返回空列表。 */
function readSavedSearches(): SavedSearch[] {
  try {
    const raw = window.localStorage.getItem(SAVED_SEARCH_KEY)
    const rows: unknown = raw === null ? [] : JSON.parse(raw)
    if (!Array.isArray(rows)) return []
    return rows.flatMap((row) => {
      if (row === null || typeof row !== 'object') return []
      const item = row as Record<string, unknown>
      if (typeof item.name !== 'string' || typeof item.query !== 'string' || item.query === '') return []
      const saved: SavedSearch = {
        name: item.name.slice(0, 60),
        query: item.query.slice(0, 120),
        filter: item.filter === 'unread' || item.filter === 'starred' || item.filter === 'attachments' ? item.filter : 'all',
        sort: item.sort === 'sender' || item.sort === 'priority' ? item.sort : 'time',
      }
      return [saved]
    }).slice(0, 10)
  } catch {
    return []
  }
}

/** 写保存的搜索；存储不可用时静默失败。 */
function writeSavedSearches(rows: SavedSearch[]): void {
  try {
    window.localStorage.setItem(SAVED_SEARCH_KEY, JSON.stringify(rows.slice(0, 10)))
  } catch {
    // 隐私模式或存储已满：保存搜索只是便利功能。
  }
}

/**
 * 文件夹显示名：服务器常返回英文路径（INBOX、Sent Messages…），按语义映射成中文；
 * 认不出时保留原名。操作始终用真实 path，不用显示名。
 */
function folderLabel(folder: { path: string; name: string; specialUse?: string }, t: Translate): string {
  const probe = `${folder.specialUse ?? ''} ${folder.name} ${folder.path}`.toLowerCase()
  if (/^inbox\b/.test(folder.path.toLowerCase()) || /\binbox\b/.test(probe)) return t('mailFolderInbox')
  if (/draft|草稿/.test(probe)) return t('mailFolderDrafts')
  if (/sent|已发送|发件箱|outbox/.test(probe)) return t('mailFolderSent')
  if (/trash|deleted|已删除|bin\b|垃圾箱/.test(probe)) return t('mailFolderTrash')
  if (/junk|spam|垃圾邮件/.test(probe)) return t('mailFolderJunk')
  if (/archive|存档|归档/.test(probe)) return t('mailFolderArchive')
  return folder.name || folder.path
}

/** 收信间隔候选（分钟）：引擎允许 5–1440。 */
const SYNC_INTERVALS = [5, 10, 15, 30, 60, 120, 240, 720, 1440] as const

/** 间隔显示：不足一小时按分钟，整小时按小时，一天单独说明。 */
function intervalLabel(minutes: number, t: Translate): string {
  if (minutes === 1440) return t('mailIntervalDay')
  if (minutes >= 60) return `${minutes / 60} ${t('mailIntervalHour')}`
  return `${minutes} ${t('mailIntervalMinute')}`
}

/** 信纸：只包一层居中的正文容器，颜色全部取宿主 token。 */
const STATIONERY = [
  { id: 'paper', name: '素纸' },
  { id: 'lined', name: '横线' },
  { id: 'business', name: '商务' },
] as const
const EMPTY_RULE = { id: '', name: '', matchSender: '', matchSubject: '', matchHasAttachment: false, action: 'draft', target: '', enabled: true }

/** 规则动作参数的标签与占位提示。 */
function ruleTargetLabel(action: string, t: Translate): string {
  return action === 'move' ? t('mailRuleMoveTo') : action === 'label' ? t('mailRuleLabel') : t('mailRuleForwardTo')
}

function ruleTargetPlaceholder(action: string): string {
  return action === 'move' ? 'Archive' : action === 'label' ? '客户' : 'someone@example.com'
}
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
function sanitizeMailHtml(html: string, allowRemoteImages = false): string {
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
      // 外链图片默认不加载：否则对方能用图片地址确认你已读过。
      // CSS 背景图（style 里的 url(...)）同样会发起请求，所以一并剥掉。
      if (!allowRemoteImages && name === 'style') {
        const style = element.getAttribute('style') ?? ''
        const stripped = style.replace(/url\(\s*(['"]?)\s*https?:[^)]*\)/gi, '')
        if (stripped !== style) element.setAttribute('style', stripped)
      }
    }
    if (element.tagName === 'A') {
      element.setAttribute('target', '_blank')
      element.setAttribute('rel', 'noreferrer noopener')
    }
    if (element.tagName === 'IMG' && !allowRemoteImages) {
      const src = element.getAttribute('src') ?? ''
      if (/^https?:/i.test(src.trim())) element.removeAttribute('src')
    }
  }
  return doc.body.innerHTML
}

/** HTML 正文里是否有被拦下的外链图片（img src 或 CSS url()）。 */
function hasRemoteImages(html: string): boolean {
  return /<img[^>]+src\s*=\s*["']?https?:/i.test(html) || /url\(\s*['"]?\s*https?:/i.test(html)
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
  // 每封邮件单独决定是否放行图片；切换邮件时重置。
  const [allowImages, setAllowImages] = useState(false)
  useEffect(() => { setAllowImages(false) }, [html])
  const blocked = !allowImages && hasRemoteImages(html)
  const clean = sanitizeMailHtml(html, allowImages)
  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank">
<style>body{margin:0;font:14px/1.65 -apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;color:#1f2328;overflow-wrap:anywhere;background:transparent}
img{max-width:100%;height:auto}table{max-width:100%}a{color:#2563eb}
blockquote{margin:8px 0;padding-left:10px;border-left:2px solid #d0d7de;color:#57606a}</style></head><body>${clean}</body></html>`
  return <div className={css.mailPreview}>
    {blocked && <div className={`${css.row} ${css.imageNotice}`}>
      <span>{t('mailImagesBlocked')}</span>
      <Button size="sm" onClick={() => { setAllowImages(true) }}>{t('mailShowImages')}</Button>
    </div>}
    <iframe title={t('mailRichBody')} sandbox="allow-popups"
      srcDoc={srcDoc} className={css.mailFrame} />
  </div>
}

/**
 * 富文本正文编辑器：contentEditable + 工具栏（加粗/斜体/下划线/删除线/列表/引用/链接）。
 * 只依赖 Chromium 内核提供的 execCommand；输出 HTML，纯文本由 textContent 派生。
 */
function RichEditor(props: {
  value: string
  onChange: (html: string, text: string) => void
  t: Translate
  minHeight?: number
}): React.ReactNode {
  const { value, onChange, t, minHeight = 160 } = props
  const editor = useRef<HTMLDivElement | null>(null)
  const [focused, setFocused] = useState(false)
  // 只在外部的值变化时写回 DOM；打字时不重写，避免光标跳动。
  // 初值可能来自引用原信或服务器模板，写入主文档前必须消毒（预览 iframe 之外没有沙箱）。
  useEffect(() => {
    const node = editor.current
    if (node === null || focused) return
    const safe = sanitizeMailHtml(value, true)
    if (node.innerHTML !== safe) node.innerHTML = safe
  }, [value, focused])
  const emit = (): void => {
    const node = editor.current
    if (node !== null) onChange(node.innerHTML, node.innerText)
  }
  const command = (name: string, arg?: string): void => {
    editor.current?.focus()
    document.execCommand(name, false, arg)
    emit()
  }
  const tools: Array<{ id: string; label: string; run: () => void }> = [
    { id: 'bold', label: t('mailFmtBold'), run: () => { command('bold') } },
    { id: 'italic', label: t('mailFmtItalic'), run: () => { command('italic') } },
    { id: 'underline', label: t('mailFmtUnderline'), run: () => { command('underline') } },
    { id: 'strike', label: t('mailFmtStrike'), run: () => { command('strikeThrough') } },
    { id: 'ul', label: t('mailFmtBullet'), run: () => { command('insertUnorderedList') } },
    { id: 'ol', label: t('mailFmtNumber'), run: () => { command('insertOrderedList') } },
    { id: 'quote', label: t('mailFmtQuote'), run: () => { command('formatBlock', 'blockquote') } },
    { id: 'link', label: t('mailFmtLink'), run: () => {
      const url = window.prompt(t('mailFmtLinkPrompt'), 'https://')
      if (url !== null && url.trim() !== '') command('createLink', url.trim())
    } },
    { id: 'clear', label: t('mailFmtClear'), run: () => { command('removeFormat') } },
  ]
  return <div className={css.richEditor}>
    <div className={css.richToolbar} role="toolbar" aria-label={t('mailFmtToolbar')}>
      {tools.map(tool => <button key={tool.id} type="button" className={css.richTool} title={tool.label}
        aria-label={tool.label} onClick={tool.run}>
        {tool.label}
      </button>)}
    </div>
    <div ref={editor} className={css.richSurface} contentEditable suppressContentEditableWarning
      role="textbox" aria-multiline="true" aria-label={t('body')}
      style={{ minHeight }}
      onInput={emit}
      onFocus={() => { setFocused(true) }}
      onBlur={() => { setFocused(false); emit() }}
      onPaste={(event: React.ClipboardEvent<HTMLDivElement>) => {
        // 粘贴只取纯文本，避免把外部网页样式带进邮件。
        event.preventDefault()
        const text = event.clipboardData.getData('text/plain')
        document.execCommand('insertText', false, text)
        emit()
      }} />
  </div>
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
  // 外层只是行容器：打开是其中一个按钮，勾选框与行内操作各自独立，
  // 不再把可交互控件嵌在 role=button 里。
  return <div className={css.mailRow} data-active={active || undefined}
    data-unread={item.unread || undefined}
    data-picked={picked || undefined}>
    <input type="checkbox" className={css.pickBox} checked={picked}
      aria-label={`${t('mailPick')} ${item.subject || t('mailNoSubject')}`}
      onChange={(event: ChangeEvent<HTMLInputElement>) => { onPick(item, event.target.checked) }} />
    <button type="button" className={css.mailOpen} onClick={open}
      aria-current={active ? 'true' : undefined}>
      <span className={css.unreadDot} aria-hidden="true" />
      <span className={css.mailSender} title={item.fromAddress}>{item.fromName || item.fromAddress}</span>
      <span className={css.mailMain}>
        <span className={css.mailSubject}>{item.subject || t('mailNoSubject')}</span>
        {item.accountName && <span className={css.mailAccount}>{item.accountName}</span>}
      </span>
    </button>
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
  /** 已有分组名；下拉里可选，也可新建。 */
  groups: string[]
  onGroup: (contact: MailContact, group: string) => void
  onRemove: (contact: MailContact) => void
}): React.ReactNode {
  const { contact, busy, t, groups, onGroup, onRemove } = props
  const remove = useCallback((): void => { onRemove(contact) }, [contact, onRemove])
  return <div className={css.listRow}>
    <span className={css.contactMain}>
      <span>{`${contact.name || contact.address} <${contact.address}> · ${contact.count}`}</span>
      {contact.group ? <span className={css.labelChip}>{contact.group}</span> : null}
    </span>
    <span className={css.row}>
      <select className={css.selectCompact} aria-label={t('mailContactGroup')} value={contact.group ?? ''}
        disabled={busy}
        onChange={(event: ChangeEvent<HTMLSelectElement>) => {
          let group = event.target.value
          if (group === '__new__') {
            const name = window.prompt(t('mailNewContactGroup'))
            if (name === null || name.trim() === '') return
            group = name.trim()
          }
          onGroup(contact, group)
        }}>
        <option value="">{t('mailNoGroup')}</option>
        {groups.map(group => <option key={group} value={group}>{group}</option>)}
        <option value="__new__">{t('mailNewContactGroupOption')}</option>
      </select>
      <Button size="sm" disabled={busy} onClick={remove}>{t('delete')}</Button>
    </span>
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
  /** 提示词的本地编辑值；失焦时才保存，避免每敲一个字发一次请求。 */
  const [automationInstruction, setAutomationInstruction] = useState('')
  const [skillCatalog, setSkillCatalog] = useState<Array<{ name: string; description: string }>>([])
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
  /** 已折叠的会话键；默认全部展开。 */
  const [collapsed, setCollapsed] = useState<string[]>([])
  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>(() => readSavedSearches())
  const [attachments, setAttachments] = useState<MailAttachment[]>([])
  const [folderRows, setFolderRows] = useState<MailFolder[]>([])
  const [folderPick, setFolderPick] = useState('')
  const [folderMessages, setFolderMessages] = useState<MailIndexItem[]>([])
  /** 打开中的文件夹是否仍在读取；失败原因单独记，避免中栏只显示「没有邮件」。 */
  const [folderLoading, setFolderLoading] = useState(false)
  const [folderError, setFolderError] = useState('')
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
  const [meta, setMeta] = useState({ signature: '', autoSend: false, autoSendDailyLimit: '10', keepLocal: false })
  const [twinDraft, setTwinDraft] = useState('')
  const [labels, setLabels] = useState<string[]>([])
  /** 原文对话框：邮件头 + 纯文本。 */
  const [rawView, setRawView] = useState<{ headers: Record<string, string>; text: string } | null>(null)
  const [tasks, setTasks] = useState<MailTask[]>([])
  const [sentDrafts, setSentDrafts] = useState<MailDraft[]>([])
  const [memories, setMemories] = useState<MailMemory[]>([])
  /** 本地保存的邮件（原文在磁盘上）与正在预览的那封。 */
  const [localMails, setLocalMails] = useState<MailLocalEntry[]>([])
  /** 正在预览的本地邮件：按账号 + 去重键定位，删掉后据此收起预览。 */
  const [localPreview, setLocalPreview] = useState<{ entry: MailLocalEntry; subject: string; fromAddress: string; receivedAt: string; text: string } | null>(null)
  /** 异常收件人、联系人分组与 AI 生成 HTML 的输入/结果。 */
  const [blockedList, setBlockedList] = useState<MailBlockedRecipient[]>([])
  const [blockAddress, setBlockAddress] = useState('')
  const [contactGroups, setContactGroups] = useState<string[]>([])
  const [aiHtmlTopic, setAiHtmlTopic] = useState('')
  const [aiHtmlIntent, setAiHtmlIntent] = useState('')
  const [aiHtmlResult, setAiHtmlResult] = useState<{ html: string; subject: string } | null>(null)
  /** 营销邮件序列：主题、受众、目标、结果与每封的收件人。 */
  const [campaignTopic, setCampaignTopic] = useState('')
  const [campaignAudience, setCampaignAudience] = useState('')
  const [campaignGoal, setCampaignGoal] = useState<string>(CAMPAIGN_GOALS[0])
  const [campaignResult, setCampaignResult] = useState<CampaignEmail[] | null>(null)
  const [campaignBusy, setCampaignBusy] = useState(false)
  const [campaignTo, setCampaignTo] = useState<Record<number, string>>({})
  /** AI 辅助：规则描述输入与六种动作的最近结果（规则/视图/清理给条目，摘要/风格/简报给文本）。 */
  const [aiDescription, setAiDescription] = useState('')
  const [aiBriefingSubject, setAiBriefingSubject] = useState('')
  const [aiResult, setAiResult] = useState<AiMailResult | null>(null)
  /** 正在套用的拆分视图名；为空表示按普通筛选。 */
  const [activeSplitView, setActiveSplitView] = useState<string | null>(null)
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
        setLocalMails([]); setLocalPreview(null)
        return
      }
      if (id) {
        const [recordPage, draftRows, bindingRows, automationRow, ruleRows, labelRows, taskRows, sentRows, memoryRows, localRows] = await Promise.all([
          mail<MailPage>('records', { accountId: id, page: '1', pageSize: '10' }),
          mailList<MailDraft>('drafts', { accountId: id }),
          mailList<MailBinding>('bindings', { id }),
          // 引擎返回单个设置对象；兼容早期返回数组的宿主。
          mail<MailAutomation | MailAutomation[]>('automation', { id }),
          mailList<MailRule>('rules', { id }),
          mailList<string>('labels'),
          mailList<MailTask>('tasks', { id }),
          mailList<MailDraft>('sent', { id }),
          mailList<MailMemory>('memories', { id }),
          mailList<MailLocalEntry>('local-mails', { accountId: id }),
        ])
        setRecords(recordPage); setDrafts(draftRows); setBindings(bindingRows); setRules(ruleRows)
        setLabels(labelRows); setTasks(taskRows); setSentDrafts(sentRows); setMemories(memoryRows)
        setLocalMails(localRows)
        // 异常收件人与联系人分组是全局的，与所选账号无关。
        setBlockedList(await mailList<MailBlockedRecipient>('blocked-recipients'))
        setContactGroups(await mailList<string>('contact-groups'))
        const nextAutomation = Array.isArray(automationRow) ? (automationRow[0] ?? null) : automationRow
        setAutomation(nextAutomation)
        setAutomationInstruction(nextAutomation?.instruction ?? '')
        setSkillCatalog(await mailList<{ name: string; description: string }>('skills'))
        const current = rows.find(item => item.id === id)
        setMeta({
          signature: current?.signature ?? '',
          autoSend: current?.autoSend === true,
          autoSendDailyLimit: String(current?.autoSendDailyLimit ?? 10),
          keepLocal: current?.keepLocal === true,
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
    // 先清空旧邮件：否则加载新邮件期间阅读区仍显示上一封，容易误读。
    setMessage(null)
    try {
      const detail = await mail<MailMessageDetail>('message', { id: item.accountId, key: item.key, folder: item.folder })
      setMessage(detail)
      // 阅读区像 Foxmail 一样直接列出附件；失败不影响正文展示。
      void mailList<MailAttachment>('attachments', {
        id: item.accountId, key: item.key, folder: item.folder,
      }).then(setAttachments).catch(() => undefined)
      // 归档/移动入口需要文件夹清单；失败不影响正文展示。
      const folders = await mailList<MailFolder>('folders', { id: item.accountId }).catch(() => [])
      setFolderRows(folders)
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

  /** 异常收件人：增删后刷新列表。 */
  const addBlocked = useCallback(async (): Promise<void> => {
    const address = blockAddress.trim()
    if (address === '') return
    setBusy(true); setError('')
    try {
      await mail('block-recipient', { address })
      setBlockedList(await mailList<MailBlockedRecipient>('blocked-recipients'))
      setBlockAddress('')
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [blockAddress])

  const removeBlocked = useCallback(async (address: string): Promise<void> => {
    setBusy(true); setError('')
    try {
      await mail('unblock-recipient', { address })
      setBlockedList(current => current.filter(row => row.address !== address))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  /** 联系人分组：改一个联系人的分组并刷新分组表。 */
  const changeContactGroup = useCallback(async (contact: MailContact, group: string): Promise<void> => {
    setBusy(true); setError('')
    try {
      await mail('set-contact-group', { address: contact.address, group })
      setContacts(await mailList<MailContact>('contacts'))
      setContactGroups(await mailList<string>('contact-groups'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  /** 主题 + 目的 → HTML 邮件预览；确认后填入写信。 */
  const generateHtmlMail = useCallback(async (): Promise<void> => {
    if (!account || aiHtmlTopic.trim() === '') return
    setBusy(true); setError('')
    try {
      setAiHtmlResult(await mail<{ html: string; subject: string }>('ai-html', {
        id: account.id, topic: aiHtmlTopic, intent: aiHtmlIntent,
      }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [account, aiHtmlIntent, aiHtmlTopic])

  /** 把生成的 HTML 填进写信，并按 HTML 发送。 */
  const useHtmlMail = useCallback((): void => {
    if (!aiHtmlResult || !account) return
    setCompose({
      ...EMPTY_COMPOSE, accountId: account.id, subject: aiHtmlResult.subject,
      body: aiHtmlResult.html, html: true,
    })
    setAiHtmlResult(null)
  }, [account, aiHtmlResult])

  /** 主题 + 受众 + 目标 → 3 封渐进式营销邮件（只生成内容，不创建草稿也不发送）。 */
  const generateCampaign = useCallback(async (): Promise<void> => {
    if (!account) return
    if (campaignTopic.trim() === '') { setError(t('mailCampaignNeedTopic')); return }
    if (campaignAudience.trim() === '') { setError(t('mailCampaignNeedAudience')); return }
    setCampaignBusy(true); setError(''); setNotice('')
    try {
      const result = await mail<{ emails: CampaignEmail[] }>('ai-campaign', {
        id: account.id, topic: campaignTopic, audience: campaignAudience, goal: campaignGoal,
      })
      setCampaignResult(result.emails)
      setCampaignTo({})
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setCampaignBusy(false) }
  }, [account, campaignAudience, campaignGoal, campaignTopic, t])

  /** 把生成的一封营销邮件填进写信框；备选主题 B 附在正文末尾，方便做 A/B 测试。 */
  const useCampaignMail = useCallback((email: CampaignEmail): void => {
    if (!account) return
    const suffix = email.subjectB !== '' ? `\n\n（备选主题 B：${email.subjectB}）` : ''
    setCompose({
      ...EMPTY_COMPOSE, accountId: account.id, subject: email.subject,
      body: `${email.body}${email.cta !== '' ? `\n\n${email.cta}` : ''}${suffix}`, html: false,
    })
    // 写信框只在邮件三栏视图里显示：切回该视图并把当前账号对齐，用户立刻看到填入结果；
    // 生成结果保留，返回设置页仍可继续操作其余邮件。
    setView('mail')
  }, [account])

  /** 把生成的一封营销邮件存为本地草稿（不发送）。 */
  const saveCampaignDraft = useCallback(async (index: number, email: CampaignEmail): Promise<void> => {
    if (!account) return
    const to = String(campaignTo[index] ?? '').trim()
    if (to === '') { setError(t('mailCampaignNeedTo')); return }
    setCampaignBusy(true); setError(''); setNotice('')
    try {
      await mail('compose', {
        accountId: account.id, to, subject: email.subject,
        body: `${email.body}${email.cta !== '' ? `\n\n${email.cta}` : ''}`,
      })
      setNotice(t('mailCampaignSaved'))
      await load()
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setCampaignBusy(false) }
  }, [account, campaignTo, load, t])

  const forgetMemory = useCallback(async (memory: MailMemory): Promise<void> => {
    setBusy(true); setError('')
    try {
      await mail('remove-memory', { id: memory.id })
      setMemories(current => current.filter(row => row.id !== memory.id))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])


  /** 本地保存的邮件：在线读取/导出/删除都走引擎，删除后同步列表。 */
  const previewLocalMail = useCallback(async (entry: MailLocalEntry): Promise<void> => {
    setBusy(true); setError('')
    try {
      const detail = await mail<{ subject: string; fromAddress: string; receivedAt: string; text: string }>(
        'read-local-mail', { id: entry.accountId, key: entry.key })
      setLocalPreview({ entry, ...detail })
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  const exportLocalMail = useCallback(async (entry: MailLocalEntry): Promise<void> => {
    setBusy(true); setError('')
    try {
      const file = await mail<{ name: string; base64: string }>('export-local-mail', { id: entry.accountId, key: entry.key })
      const binary = atob(file.base64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const url = URL.createObjectURL(new Blob([bytes], { type: 'message/rfc822' }))
      const link = document.createElement('a')
      link.href = url
      link.download = file.name
      link.click()
      URL.revokeObjectURL(url)
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  const removeLocalMail = useCallback(async (entry: MailLocalEntry): Promise<void> => {
    if (!window.confirm(t('mailLocalDeleteConfirm'))) return
    setBusy(true); setError('')
    try {
      await mail('remove-local-mail', { id: entry.accountId, key: entry.key })
      setLocalMails(current => current.filter(row => !(row.accountId === entry.accountId && row.key === entry.key)))
      // 预览的正是这封时才收起；按账号 + 键判断，同名不同封的邮件不会被误关。
      setLocalPreview(current => current && current.entry.accountId === entry.accountId && current.entry.key === entry.key ? null : current)
      setNotice(t('mailSuccess'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [t])

  const closeLocalPreview = useCallback((): void => { setLocalPreview(null) }, [])
  /** 本地保存邮件行上的三个按钮共用一个处理器：动作与目标键放在按钮的 data 属性上。 */
  const onLocalAction = useCallback((event: React.MouseEvent<HTMLButtonElement>): void => {
    const data = event.currentTarget.dataset
    const entry = localMails.find(row => row.accountId === data.localAccount && row.key === data.localKey)
    if (entry === undefined) return
    if (data.localAction === 'preview') void previewLocalMail(entry)
    else if (data.localAction === 'export') void exportLocalMail(entry)
    else if (data.localAction === 'remove') void removeLocalMail(entry)
  }, [localMails, previewLocalMail, exportLocalMail, removeLocalMail])

  /** 本地保存邮件的一行：查看、导出、删除都按条目分发到对应回调。 */
  const LocalMailRow = ({ entry }: { entry: MailLocalEntry }): React.ReactNode => <div className={css.listRow}>
    <span className={css.mailMain}>
      <span className={css.mailSubject}>{entry.subject || t('mailNoSubject')}</span>
      <span className={css.muted}>{`${entry.fromName || entry.fromAddress} · ${entry.receivedAt ? new Date(entry.receivedAt).toLocaleString() : ''}`}</span>
    </span>
    <span className={css.row}>
      <Button size="sm" disabled={busy} onClick={onLocalAction} data-local-action="preview" data-local-key={entry.key} data-local-account={entry.accountId}>{t('mailLocalPreview')}</Button>
      <Button size="sm" disabled={busy} onClick={onLocalAction} data-local-action="export" data-local-key={entry.key} data-local-account={entry.accountId}>{t('mailExportEml')}</Button>
      <Button size="sm" disabled={busy} onClick={onLocalAction} data-local-action="remove" data-local-key={entry.key} data-local-account={entry.accountId}>{t('delete')}</Button>
    </span>
  </div>

  const removeTask = useCallback(async (task: MailTask): Promise<void> => {
    setBusy(true); setError('')
    try {
      await mail('remove-task', { id: task.id })
      setTasks(current => current.filter(row => row.id !== task.id))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  /**
   * 六种 AI 辅助动作共用一个执行器：都要求已选账号，结果统一进 aiResult 供下方预览。
   * 规则/拆分/清理只生成建议，不动邮件；摘要/风格/简报直接展示文本。
   */
  const runAi = useCallback(async (action: 'ai-rule' | 'ai-split' | 'ai-clean' | 'ai-digest' | 'ai-style' | 'ai-briefing',
    payload: Record<string, unknown> = {}): Promise<void> => {
    if (selected === ALL) { setError(t('mailPickAccountFirst')); return }
    setBusy(true); setError(''); setNotice(''); setAiResult(null)
    try {
      const id = selected
      if (action === 'ai-rule') {
        const result = await mail<{ rules: AiRuleDraft[] }>(action, { id, description: aiDescription, ...payload })
        setAiResult({ kind: 'rules', rules: result.rules })
      } else if (action === 'ai-split') {
        const result = await mail<{ views: AiSplitView[] }>(action, { id })
        setAiResult({ kind: 'views', views: result.views })
      } else if (action === 'ai-clean') {
        const result = await mail<{ archive: Array<{ key: string; subject: string; reason: string }> }>(action, { id })
        setAiResult({ kind: 'archive', archive: result.archive })
      } else if (action === 'ai-digest') {
        const result = await mail<{ digest: string }>(action, { id })
        setAiResult({ kind: 'text', text: result.digest })
      } else if (action === 'ai-style') {
        const result = await mail<{ style: string }>(action, { id })
        setAiResult({ kind: 'text', text: result.style })
      } else {
        const result = await mail<{ briefing: string }>(action, { id, subject: aiBriefingSubject, ...payload })
        setAiResult({ kind: 'text', text: result.briefing })
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [selected, aiDescription, aiBriefingSubject, t])

  /** 采纳一条 AI 规则草案：按当前账号落库，并从草案列表移除。 */
  const adoptRule = useCallback(async (rule: AiRuleDraft): Promise<void> => {
    setBusy(true); setError('')
    try {
      await mail('save-rule', {
        accountId: selected, name: rule.name, matchSender: rule.matchSender, matchSubject: rule.matchSubject,
        matchHasAttachment: rule.matchHasAttachment, action: rule.action, target: rule.target, enabled: true,
      })
      setAiResult(current => current?.kind === 'rules'
        ? { ...current, rules: (current.rules ?? []).filter(row => row !== rule) }
        : current)
      setNotice(t('mailSuccess'))
      setRules(await mailList<MailRule>('rules', { id: selected }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [selected, t])

  /** 垃圾/非垃圾：成功后从列表移除或刷新。 */
  const markJunk = useCallback(async (item: MailMessageDetail, junk: boolean): Promise<void> => {
    setBusy(true); setError(''); setNotice('')
    try {
      await mail(junk ? 'junk' : 'not-junk', { id: item.accountId, key: item.key, folder: item.folder })
      if (junk) {
        setThreads(current => current
          .map(thread => ({ ...thread, items: thread.items.filter(entry => entry.key !== item.key) }))
          .filter(thread => thread.items.length > 0))
        setMessage(null); setAttachments([]); setActiveKey('')
      }
      setNotice(t('mailSuccess'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [t])

  /** 导出原文 .eml：Host 返回 base64，面板转 Blob 下载。 */
  const exportMessage = useCallback(async (item: MailMessageDetail): Promise<void> => {
    setBusy(true); setError('')
    try {
      const file = await mail<{ name: string; base64: string }>('export-message', {
        id: item.accountId, key: item.key, folder: item.folder,
      })
      const binary = atob(file.base64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const url = URL.createObjectURL(new Blob([bytes], { type: 'message/rfc822' }))
      const link = document.createElement('a')
      link.href = url
      link.download = file.name
      link.click()
      URL.revokeObjectURL(url)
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

  /**
   * 导出本地面板的可读数据为 JSON 下载：账号（去掉口令字段）、线程邮件头、草稿、
   * 规则、模板、标签、待办、已发送与保存的搜索。口令从不进入导出。
   */
  const exportMailboxData = useCallback((): void => {
    if (!window.confirm(t('mailExportConfirm'))) return
    const safeAccounts = accounts.map(({ id, name, email, protocol, enabled, status, imapHost, smtpHost }) =>
      ({ id, name, email, protocol, enabled, status, imapHost, smtpHost }))
    const payload = {
      exportedAt: new Date().toISOString(),
      accounts: safeAccounts,
      threads: threads.map(thread => ({ subject: thread.subject, from: thread.fromAddress, count: thread.count, lastAt: thread.lastAt })),
      drafts, rules, templates, labels, tasks, sent: sentDrafts, savedSearches,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `awbotdsh-mail-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    URL.revokeObjectURL(url)
  }, [accounts, drafts, labels, rules, savedSearches, sentDrafts, t, tasks, templates, threads])

  /** 保存当前搜索条件；同名覆盖。 */
  const saveSearch = useCallback((): void => {
    if (query.trim() === '') return
    const name = window.prompt(t('mailSavedSearchName'), query.trim())
    if (name === null || name.trim() === '') return
    setSavedSearches((current) => {
      const next = [...current.filter(row => row.name !== name.trim()), { name: name.trim().slice(0, 60), query: query.trim(), filter: filterBy, sort: sortBy }]
      writeSavedSearches(next)
      return next
    })
  }, [filterBy, query, sortBy, t])

  /** 套用一条保存的搜索。 */
  const applySavedSearch = useCallback((name: string): void => {
    const row = savedSearches.find(item => item.name === name)
    if (row === undefined) return
    setQuery(row.query); setFilterBy(row.filter); setSortBy(row.sort)
    void search(0, false)
  }, [savedSearches, search])

  const toggleThread = useCallback((threadKey: string): void => {
    setCollapsed(current => current.includes(threadKey)
      ? current.filter(key => key !== threadKey)
      : [...current, threadKey])
  }, [])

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

  const loadFolders = useCallback(async (id: string): Promise<void> => {
    setBusy(true); setError('')
    try {
      setFolderRows(await mailList<MailFolder>('folders', { id }))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [])

  // 选中账号即加载文件夹：左栏默认显示收件箱、已发送、草稿箱等，不必先点「加载文件夹」。
  // 只依赖账号 id 与协议：accounts 每次刷新都是新对象，依赖对象会反复清空已选文件夹。
  const accountId = account?.id ?? ''
  const accountProtocol = account?.protocol ?? ''
  useEffect(() => {
    setFolderRows([])
    setFolderPick(''); setFolderMessages([]); setFolderError(''); setFolderLoading(false)
    if (accountId !== '' && accountProtocol !== 'POP3') void loadFolders(accountId)
  }, [accountId, accountProtocol, loadFolders])

  /** 文件夹增删改：名称用窗口 prompt 输入，成功后用引擎返回的列表刷新左栏。 */
  const mutateFolder = useCallback(async (
    item: MailAccount | undefined, op: 'create' | 'rename' | 'delete', folder?: MailFolder,
  ): Promise<void> => {
    if (item === undefined) return
    let path = ''
    let newPath: string | undefined
    if (op === 'create') {
      path = window.prompt(t('mailFolderName'))?.trim() ?? ''
      if (path === '') return
    } else if (folder === undefined) return
    else if (op === 'rename') {
      path = folder.path
      newPath = window.prompt(t('mailFolderName'), folder.path)?.trim()
      if (newPath === undefined || newPath === '' || newPath === path) return
    } else {
      path = folder.path
      if (!window.confirm(t('mailFolderDeleteConfirm'))) return
    }
    setBusy(true); setError(''); setNotice('')
    try {
      const rows = await mailList<MailFolder>(`${op}-folder`, {
        id: item.id, path, ...(newPath === undefined ? {} : { newPath }),
      })
      setFolderRows(rows)
      if (op !== 'create') setFolderPick(current => (current === path ? '' : current))
      setNotice(op === 'create' ? t('mailFolderCreated') : t('mailSuccess'))
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [t])

  const openFolder = useCallback(async (item: MailAccount, folder: string): Promise<void> => {    setBusy(true); setError(''); setFolderPick(folder)
    setFolderLoading(true); setFolderError(''); setFolderMessages([])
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
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause)
      setError(reason); setFolderError(reason)
    } finally { setFolderLoading(false); setBusy(false) }
  }, [])

  const ruleActionLabel = (action: string): string => {
    const labels: Record<string, string> = {
      skip: t('mailRuleAction_skip'),
      summary: t('mailRuleAction_summary'),
      draft: t('mailRuleAction_draft'),
      auto_read: t('mailRuleAction_auto_read'),
      move: t('mailRuleAction_move'),
      label: t('mailRuleAction_label'),
      delete: t('mailRuleAction_delete'),
      forward: t('mailRuleAction_forward'),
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
      // 编辑器输出 HTML：有格式标签或是信纸时按 HTML 发送，否则退化为纯文本。
      const stationery = String(compose.stationery ?? '')
      const rawBody = String(compose.body ?? '')
      const hasMarkup = /<(?!\/?(?:p|div|br)\b)[a-z][^>]*>/i.test(rawBody)
      const wantsHtml = compose.html === true || stationery !== '' || hasMarkup
      const body = wantsHtml ? stationeryWrap(rawBody, stationery) : rawBody.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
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
  /** 切换视图时收起账号表单：它是独立状态，否则返回邮件后仍留在页面上。 */
  const toggleView = useCallback((): void => {
    setShowCreate(false)
    setEditingId('')
    setForm(EMPTY_FORM)
    setView(current => current === 'settings' ? 'mail' : 'settings')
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
  /** 关闭写信前确认：有输入且没在发送时，避免误点丢掉内容。 */
  const cancelCompose = useCallback((): void => {
    if (compose !== null && String(compose.to).trim() !== '' && !window.confirm(t('mailDiscardConfirm'))) return
    setCompose(null)
  }, [compose, t])
  const sendComposeNow = useCallback((): void => { void submitCompose(true) }, [submitCompose])
  const saveComposeDraft = useCallback((): void => { void submitCompose(false) }, [submitCompose])

  const selectAccount = useCallback((id: string): void => {
    // 切换账号会丢掉打开中的写信内容，先确认。
    if (compose !== null && String(compose.to).trim() !== '' && !window.confirm(t('mailDiscardConfirm'))) return
    setCompose(null)
    setSelected(id); setMessage(null); setFolderMessages([]); setFolderPick('')
    setFolderError(''); setFolderLoading(false)
  }, [compose, t])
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
  /** 启用/停用一个账号：停用后自动收信与 IDLE 都不再处理它。 */
  const setAccountEnabled = useCallback(async (item: MailAccount, enabled: boolean): Promise<void> => {
    setBusy(true); setError(''); setNotice('')
    try {
      await mail('toggle-account', { id: item.id, enabled })
      setNotice(enabled ? t('mailAccountEnabledNotice') : t('mailAccountDisabledNotice'))
      await load()
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }, [load, t])
  const syncCurrentAccount = useCallback((): void => {
    if (!account) return
    void run(() => mail('sync', { id: account.id }))
  }, [account, run])
  /** 同步全部启用账号：汇总每账号结果，失败原因直接提示，不静默失败。 */
  const syncAllAccounts = useCallback((): void => {
    setBusy(true); setError(''); setNotice('')
    void mail<Array<{ name: string; report: { received: number; drafted: number; failed: number }; error: string | null }>>('sync-all')
      .then(async (rows) => {
        const received = rows.reduce((sum, row) => sum + row.report.received, 0)
        const drafted = rows.reduce((sum, row) => sum + row.report.drafted, 0)
        const failures = rows.filter(row => row.error !== null || row.report.failed > 0)
        await load()
        if (failures.length === 0) setNotice(`${t('mailSyncDone')}：${received} ${t('mailReceivedCount')}，${drafted} ${t('mailDraftedCount')}`)
        else setError(failures.map(row => `${row.name}：${row.error ?? `${row.report.failed} ${t('mailFailedCount')}`}`).join('；'))
      })
      .catch((cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) })
      .finally(() => { setBusy(false) })
  }, [load, t])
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
  /** 本地保存会删除云端副本：勾选时先确认，取消勾选不需要。 */
  const setKeepLocal = useCallback((next: boolean): void => {
    if (next && !window.confirm(t('mailKeepLocalConfirm'))) return
    setMeta(current => ({ ...current, keepLocal: next }))
  }, [t])
  const saveAccountMeta = useCallback((): void => {
    if (!account) return
    void run(() => mail('save-account-meta', {
      id: account.id, signature: meta.signature, autoSend: meta.autoSend, autoSendDailyLimit: meta.autoSendDailyLimit,
      keepLocal: meta.keepLocal,
    }))
  }, [account, meta, run])
  const clearIndex = useCallback((): void => {
    if (!account) return
    void run(async () => {
      if (!window.confirm(t('mailClearIndexConfirm'))) return
      await mail('clear-index', { accountId: account.id })
    })
  }, [account, run, t])
  const loadCurrentFolders = useCallback((): void => { if (accountId !== '') void loadFolders(accountId) }, [accountId, loadFolders])
  const openAccountFolder = useCallback((folder: string): void => {
    if (!account) return
    void openFolder(account, folder)
  }, [account, openFolder])
  const retryFolder = useCallback((): void => { openAccountFolder(folderPick) }, [folderPick, openAccountFolder])
  /** 结果弹出层：错误与提示共用一套开合回调。 */
  const dismissError = useCallback((): void => { setError('') }, [])
  const dismissNotice = useCallback((): void => { setNotice('') }, [])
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
  const onRuleTargetInput = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setRuleDraft(current => current ? { ...current, target: value } : current)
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
      {folderRows.slice(0, 4).map(row => <ArchiveButton key={row.path} folder={row.path} busy={busy} t={t}
        onArchive={archiveInto} />)}
      <Button size="sm" disabled={busy} onClick={() => { void showRaw(message) }}>{t('mailShowRaw')}</Button>
      <Button size="sm" disabled={busy} onClick={() => { void exportMessage(message) }}>{t('mailExportEml')}</Button>
      <Button size="sm" disabled={busy} onClick={() => { void markJunk(message, true) }}>{t('mailMarkJunk')}</Button>
      <Button size="sm" disabled={busy} onClick={() => { void markJunk(message, false) }}>{t('mailNotJunk')}</Button>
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

  /**
   * 一份拆分视图是否命中邮件：kind 与引擎 matchesSplit 对齐，
   * from 按地址包含匹配，olderThan 按收信天数。
   */
  const splitMatches = (view: AiSplitView, item: MailIndexItem): boolean => {
    const checks = view.conditions.map((condition) => {
      if (condition.kind === 'unread') return item.unread
      if (condition.kind === 'starred') return item.starred === true
      if (condition.kind === 'hasAttachment') return item.hasAttachments
      if (condition.kind === 'from') {
        return item.fromAddress.toLowerCase().includes(condition.value.toLowerCase().replace(/^@/, ''))
      }
      if (condition.kind === 'olderThan') {
        const days = Number(condition.value) || 0
        return Date.parse(item.receivedAt) <= Date.now() - days * 86400000
      }
      return true
    })
    return view.matchAll ? checks.every(Boolean) : checks.some(Boolean)
  }

  /** 筛选先作用于每封邮件，再丢掉空会话；排序按会话首封。视图筛选按 AI 建议的拆分条件。 */
  const visibleThreads = (() => {
    const view = activeSplitView === null ? null : (aiResult?.views ?? []).find(row => row.name === activeSplitView)
    const keep = (item: MailIndexItem): boolean => (view !== null && view !== undefined
      ? splitMatches(view, item)
      : filterBy === 'all'
        || (filterBy === 'unread' ? item.unread : filterBy === 'starred' ? item.starred === true : item.hasAttachments))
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

  /** 当前列表里可见的邮件键：全选和批量操作都基于它。 */
  const visibleKeys = folderPick !== ''
    ? folderMessages.map(item => item.key)
    : [...new Set(visibleThreads.flatMap(thread => thread.items.map(item => item.key)))]
  const visibleCount = visibleKeys.length

  const threadList = visibleThreads.map(thread =>
    <article key={thread.threadKey} className={css.threadGroup}>
      <div className={`${css.row} ${css.rowBetween}`}>
        <button type="button" className={css.threadToggle} aria-expanded={!collapsed.includes(thread.threadKey)}
          onClick={() => { toggleThread(thread.threadKey) }}>
          <span className={css.threadChevron} aria-hidden="true" />
          <strong className={css.threadSubject}>{thread.subject || t('mailNoSubject')}</strong>
          {thread.status === 'toReply' && <span className={css.statusToReply}>{t('mailThreadToReply')}</span>}
          {thread.status === 'awaiting' && <span className={css.statusAwaiting}>{t('mailThreadAwaiting')}</span>}
        </button>
        <span className={css.muted}>{`${thread.count} 封 · ${new Date(thread.lastAt).toLocaleString()}`}</span>
      </div>
      {!collapsed.includes(thread.threadKey) && thread.items.map(item => <MessageRow key={`${item.accountId}:${item.key}`} item={item}
        active={activeKey === item.key} picked={pickedKeys.includes(item.key)} busy={busy} t={t}
        onOpen={openMessage} onMark={markMessage} onDelete={removeMessage} onPick={pickMessage} />)}
    </article>)

  const composeCard = compose ? <div className={css.card}
    onKeyDown={(event: React.KeyboardEvent<HTMLDivElement>) => {
      // Ctrl/Cmd+Enter 立即发送，与常见邮件客户端一致。
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && String(compose.to).trim() !== '') {
        event.preventDefault()
        void submitCompose(true)
      }
    }}>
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
      <RichEditor value={String(compose.body ?? '')} t={t}
        onChange={(html) => {
          setCompose(current => current ? { ...current, body: html } : current)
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
        <Button size="sm" variant={account.enabled ? 'outline' : 'primary'} disabled={busy}
          onClick={() => { void setAccountEnabled(account, !account.enabled) }}>
          {account.enabled ? t('mailAccountEnabled') : t('mailAccountDisabled')}
        </Button>
        <Button size="sm" disabled={busy} onClick={testCurrentAccount}>{t('testMail')}</Button>
        <Button size="sm" disabled={busy} onClick={syncCurrentAccount}>{t('syncMail')}</Button>
        <Button size="sm" variant="outline" onClick={exportMailboxData}>{t('mailExportData')}</Button>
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
      {automation && <div className={css.grid2}>
        <Field label={t('mailSyncInterval')}>
          <select className={css.select} value={String(automation.intervalMinutes)}
            onChange={(event: ChangeEvent<HTMLSelectElement>) => {
              void run(() => mail('save-automation', { ...automation, id: account.id, intervalMinutes: Number(event.target.value) }))
            }}>
            {SYNC_INTERVALS.map(minutes => <option key={minutes} value={minutes}>{intervalLabel(minutes, t)}</option>)}
          </select>
        </Field>
        <Field label={t('mailReplyMode')}>
          <select className={css.select} value={automation.replyMode}
            onChange={(event: ChangeEvent<HTMLSelectElement>) => {
              void run(() => mail('save-automation', { ...automation, id: account.id, replyMode: event.target.value }))
            }}>
            <option value="draft">{t('mailReplyModeDraft')}</option>
            <option value="send">{t('mailReplyModeSend')}</option>
          </select>
        </Field>
      </div>}
      {automation && <div className={css.row}>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => {
          void run(async () => {
            const result = await mail<{ created: boolean; id: string }>('schedule-sync', {
              id: account.id, intervalMinutes: automation.intervalMinutes,
            })
            setNotice(`${t('mailScheduleCreated')} ${result.id}`)
          })
        }}>{t('mailCreateSyncTask')}</Button>
        <span className={css.muted}>{t('mailCreateSyncTaskHint')}</span>
      </div>}
      {automation && <div className={css.field} role="group" aria-label={t('mailSkillPacks')}>
        <span className={css.fieldLabel}>{t('mailSkillPacks')}</span>
        <div className={css.checkRow}>
          {skillCatalog.length === 0
            ? <span className={css.muted}>{t('mailNoSkillPacks')}</span>
            : skillCatalog.map(skill => <Checkbox key={skill.name} label={skill.name}
              title={skill.description}
              checked={automation.skills.includes(skill.name)}
              onChange={(next) => {
                const skills = next
                  ? [...automation.skills, skill.name]
                  : automation.skills.filter(name => name !== skill.name)
                void run(() => mail('save-automation', { ...automation, id: account.id, skills }))
              }} />)}
        </div>
      </div>}
      {automation && <Field label={t('mailReplyPrompt')}>
        <textarea className={css.textarea} style={{ minHeight: 80 }}
          value={automationInstruction}
          placeholder={t('mailReplyPromptPlaceholder')}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => { setAutomationInstruction(event.target.value) }}
          onBlur={() => {
            if (automationInstruction === automation.instruction) return
            void run(() => mail('save-automation', { ...automation, id: account.id, instruction: automationInstruction }))
          }} />
      </Field>}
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
      <div className={css.row}>
        <Checkbox checked={meta.keepLocal} label={t('mailKeepLocal')} onChange={setKeepLocal} />
      </div>
      <p className={css.muted}>{t('mailKeepLocalHint')}</p>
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
          groups={contactGroups} onGroup={changeContactGroup} onRemove={removeContactRow} />)
        : <Empty>{t('mailNoContacts')}</Empty>}
    </section>

    <section className={css.section}>
      <h3 className={css.sectionTitle}>{`${t('mailBlockedRecipients')} · ${blockedList.length}`}</h3>
      <p className={css.muted}>{t('mailBlockedHint')}</p>
      <div className={css.row}>
        <Input className={css.searchInput as string} placeholder="bad@example.com" aria-label={t('mailBlockedRecipients')}
          value={blockAddress} onChange={(event: ChangeEvent<HTMLInputElement>) => { setBlockAddress(event.target.value) }} />
        <Button size="sm" disabled={busy || blockAddress.trim() === ''} onClick={() => { void addBlocked() }}>{t('save')}</Button>
      </div>
      {blockedList.length
        ? blockedList.map(entry => <div key={entry.address} className={css.listRow}>
          <span>{`${entry.address}${entry.count > 1 ? ` ×${entry.count}` : ''}`}</span>
          <span className={css.row}>
            <span className={css.muted}>{entry.reason === 'manual' ? t('mailBlockedManual') : t('mailBlockedBounce')}</span>
            <Button size="sm" disabled={busy} onClick={() => { void removeBlocked(entry.address) }}>{t('delete')}</Button>
          </span>
        </div>)
        : <Empty>{t('mailNoBlocked')}</Empty>}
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
      <h3 className={css.sectionTitle}>{t('mailAiAssist')}</h3>
      <p className={css.muted}>{t('mailAiAssistHint')}</p>
      <div className={css.row}>
        <Input className={css.searchInput as string} aria-label={t('mailAiRulePrompt')} placeholder={t('mailAiRulePrompt')}
          value={aiDescription} onChange={(event: ChangeEvent<HTMLInputElement>) => { setAiDescription(event.target.value) }} />
        <Button size="sm" disabled={busy || aiDescription.trim() === ''} onClick={() => { void runAi('ai-rule') }}>{t('mailAiRule')}</Button>
      </div>
      <div className={css.row}>
        <Button size="sm" disabled={busy} onClick={() => { void runAi('ai-split') }}>{t('mailAiSplit')}</Button>
        <Button size="sm" disabled={busy} onClick={() => { void runAi('ai-clean') }}>{t('mailAiClean')}</Button>
        <Button size="sm" disabled={busy} onClick={() => { void runAi('ai-digest') }}>{t('mailAiDigest')}</Button>
        <Button size="sm" disabled={busy} onClick={() => { void runAi('ai-style') }}>{t('mailAiStyle')}</Button>
      </div>
      <div className={css.row}>
        <Input className={css.searchInput as string} aria-label={t('mailAiBriefingSubject')} placeholder={t('mailAiBriefingSubject')}
          value={aiBriefingSubject} onChange={(event: ChangeEvent<HTMLInputElement>) => { setAiBriefingSubject(event.target.value) }} />
        <Button size="sm" disabled={busy || aiBriefingSubject.trim() === ''} onClick={() => { void runAi('ai-briefing') }}>{t('mailAiBriefing')}</Button>
      </div>
      {aiResult !== null && <article className={css.tile}>
        {aiResult.kind === 'rules' && (aiResult.rules ?? []).length === 0 && <p className={css.muted}>{t('mailAiNoResult')}</p>}
        {aiResult.kind === 'rules' && (aiResult.rules ?? []).map((rule, index) => <div key={`${rule.name}-${index}`} className={css.listRow}>
          <span>{`${rule.name} · ${rule.action}${rule.target ? ` → ${rule.target}` : ''}`}</span>
          <Button size="sm" disabled={busy} onClick={() => { void adoptRule(rule) }}>{t('mailAiAdopt')}</Button>
        </div>)}
        {aiResult.kind === 'views' && (aiResult.views ?? []).length === 0 && <p className={css.muted}>{t('mailAiNoResult')}</p>}
        {aiResult.kind === 'views' && (aiResult.views ?? []).map((view, index) => <div key={`${view.name}-${index}`} className={css.listRow}>
          <span>{`${view.name}：${view.conditions.map(condition => condition.value === '' ? condition.kind : `${condition.kind}=${condition.value}`).join(view.matchAll ? ' 且 ' : ' 或 ')}`}</span>
          <Button size="sm" {...(activeSplitView === view.name ? { variant: 'primary' as const } : {})}
            onClick={() => { setActiveSplitView(current => current === view.name ? null : view.name) }}>
            {activeSplitView === view.name ? t('cancel') : t('mailAiApplyView')}
          </Button>
        </div>)}
        {aiResult.kind === 'archive' && (aiResult.archive ?? []).length === 0 && <p className={css.muted}>{t('mailAiNoResult')}</p>}
        {aiResult.kind === 'archive' && (aiResult.archive ?? []).map(row => <p key={row.key} className={css.bodyText}>
          {`${row.subject} · ${row.reason}`}
        </p>)}
        {aiResult.kind === 'text' && <pre className={css.bodyText} style={{ whiteSpace: 'pre-wrap' }}>{aiResult.text}</pre>}
      </article>}

      <h4 className={css.sectionTitle}>{t('mailAiHtml')}</h4>
      <div className={css.grid2}>
        <Field label={t('subject')}>
          <Input value={aiHtmlTopic} onChange={(event: ChangeEvent<HTMLInputElement>) => { setAiHtmlTopic(event.target.value) }} />
        </Field>
        <Field label={t('mailAiHtmlIntent')}>
          <Input value={aiHtmlIntent} onChange={(event: ChangeEvent<HTMLInputElement>) => { setAiHtmlIntent(event.target.value) }} />
        </Field>
      </div>
      <div className={css.row}>
        <Button size="sm" disabled={busy || aiHtmlTopic.trim() === ''} onClick={() => { void generateHtmlMail() }}>{t('mailAiHtmlGenerate')}</Button>
        {aiHtmlResult !== null && <>
          <Button size="sm" variant="primary" onClick={useHtmlMail}>{t('mailAiHtmlUse')}</Button>
          <Button size="sm" onClick={() => { setAiHtmlResult(null) }}>{t('cancel')}</Button>
        </>}
      </div>
      {aiHtmlResult !== null && <MailHtmlPreview html={aiHtmlResult.html} t={t} />}

      <h4 className={css.sectionTitle}>{t('mailCampaign')}</h4>
      <p className={css.muted}>{t('mailCampaignHint')}</p>
      <div className={css.grid2}>
        <Field label={t('mailCampaignTopic')}>
          <Input value={campaignTopic} placeholder={t('mailCampaignTopicPlaceholder')}
            onChange={(event: ChangeEvent<HTMLInputElement>) => { setCampaignTopic(event.target.value) }} />
        </Field>
        <Field label={t('mailCampaignAudience')}>
          <Input value={campaignAudience} placeholder={t('mailCampaignAudiencePlaceholder')}
            onChange={(event: ChangeEvent<HTMLInputElement>) => { setCampaignAudience(event.target.value) }} />
        </Field>
      </div>
      <div className={css.grid2}>
        <Field label={t('mailCampaignGoal')}>
          <select className={css.select} value={campaignGoal}
            onChange={(event: ChangeEvent<HTMLSelectElement>) => { setCampaignGoal(event.target.value) }}>
            {CAMPAIGN_GOALS.map(goal => <option key={goal} value={goal}>{goal}</option>)}
          </select>
        </Field>
      </div>
      <div className={css.row}>
        <Button size="sm" disabled={campaignBusy || account === undefined || campaignTopic.trim() === ''}
          onClick={() => { void generateCampaign() }}>
          {campaignBusy ? t('loading') : t('mailCampaignGenerate')}
        </Button>
        {campaignResult !== null && <>
          <Button size="sm" disabled={campaignBusy} onClick={() => { setCampaignResult(null); setCampaignTo({}) }}>{t('cancel')}</Button>
        </>}
      </div>
      {campaignResult !== null && (campaignResult.length === 0
        ? <p className={css.muted}>{t('mailCampaignEmpty')}</p>
        : campaignResult.map((email, index) => <article key={`${email.stage}-${index}`} className={css.tile}>
          <div className={`${css.row} ${css.rowBetween}`}>
            <strong>{`${t('mailCampaignStage')} · ${email.stage || `${index + 1}`}`}</strong>
            <span className={css.row}>
              <Button size="sm" variant="primary" onClick={() => { useCampaignMail(email) }}>{t('mailCampaignFill')}</Button>
              <Button size="sm" disabled={campaignBusy}
                title={t('mailCampaignNeedTo')}
                onClick={() => { void saveCampaignDraft(index, email) }}>{t('mailCampaignSaveDraft')}</Button>
            </span>
          </div>
          <strong>{email.subject}</strong>
          {email.subjectB !== '' && <p className={css.muted}>{`${t('mailCampaignSubjectB')}：${email.subjectB}`}</p>}
          <pre className={css.bodyText} style={{ whiteSpace: 'pre-wrap' }}>{email.body}</pre>
          {email.cta !== '' && <p className={css.bodyText}>{email.cta}</p>}
          <Field label={t('mailCampaignTo')}>
            <Input value={campaignTo[index] ?? ''} placeholder={t('mailCampaignToPlaceholder')}
              onChange={event => setCampaignTo(current => ({ ...current, [index]: event.target.value }))} />
          </Field>
        </article>))}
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
      <h3 className={css.sectionTitle}>{`${t('mailLocalMails')} · ${localMails.length}`}</h3>
      <p className={css.muted}>{t('mailLocalMailsHint')}</p>
      {localMails.length
        ? localMails.slice(0, 50).map(entry => <LocalMailRow key={`${entry.accountId}:${entry.key}`} entry={entry} />)
        : <Empty>{t('mailNoLocalMails')}</Empty>}
      {localPreview && <div className={css.card}>
        <div className={`${css.row} ${css.rowBetween}`}>
          <h4 className={css.sectionTitle}>{`${t('mailLocalPreview')} · ${localPreview.subject || t('mailNoSubject')}`}</h4>
          <span className={css.row}>
            <Button size="sm" disabled={busy} onClick={onLocalAction} data-local-action="export"
              data-local-key={localPreview.entry.key} data-local-account={localPreview.entry.accountId}>{t('mailExportEml')}</Button>
            <Button size="sm" onClick={closeLocalPreview}>{t('cancel')}</Button>
          </span>
        </div>
        <p className={css.muted}>{`${localPreview.fromAddress} · ${localPreview.receivedAt ? new Date(localPreview.receivedAt).toLocaleString() : ''}`}</p>
        <textarea className={css.textarea} readOnly value={localPreview.text} />
      </div>}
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
      <h3 className={css.sectionTitle}>{`${t('mailMemories')} · ${memories.length}`}</h3>
      <p className={css.muted}>{t('mailMemoriesHint')}</p>
      {memories.length
        ? memories.map(memory => <div key={memory.id} className={css.listRow}>
          <span>{memory.content}</span>
          <span className={css.row}>
            {memory.scope !== '' && <span className={css.muted}>{memory.scope}</span>}
            <Button size="sm" disabled={busy} onClick={() => { void forgetMemory(memory) }}>{t('delete')}</Button>
          </span>
        </div>)
        : <Empty>{t('mailNoMemories')}</Empty>}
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
        onClick={() => { selectAccount(ALL) }}
        className={css.folderItem}>
        <span className={css.folderName}>{t('mailUnifiedInbox')}</span>
        {totalUnread > 0 && <span className={css.badge}>{totalUnread}</span>}
      </button>
    </div>
    <div className={css.folderGroup}>
      {accounts.map(item => <button key={item.id} type="button" aria-pressed={item.id === selected}
        onClick={() => { selectAccount(item.id); setMessage(null); setFolderPick('') }}
        className={css.folderItem} title={`${item.email}${item.lastSyncAt ? ` · ${t('mailLastSync')} ${new Date(item.lastSyncAt).toLocaleString()}` : ''}${item.lastErrorText ? ` · ${item.lastErrorText}` : ''}`}>
        <span className={css.folderName}>{item.name}</span>
        {item.status === 'error'
          ? <span className={css.errorDot} aria-label={item.lastErrorText || t('mailSyncFailed')} />
          : (item.unreadCount ?? 0) > 0 && <span className={css.badge}>{item.unreadCount}</span>}
      </button>)}
    </div>
    {account && <div className={css.folderGroup}>
      <span className={css.folderGroupTitle}>{t('mailFolders')}</span>
      <div className={css.folderActions}>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void mutateFolder(account, 'create') }}>
          {t('mailNewFolder')}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy || folderPick === ''}
          onClick={() => { void mutateFolder(account, 'rename', folderRows.find(row => row.path === folderPick)) }}>
          {t('mailRenameFolder')}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy || folderPick === ''}
          onClick={() => { void mutateFolder(account, 'delete', folderRows.find(row => row.path === folderPick)) }}>
          {t('mailDeleteFolder')}
        </Button>
      </div>
      {folderRows.map(row => <button key={row.path} type="button" aria-pressed={folderPick === row.path}
        onClick={() => { openAccountFolder(row.path) }} className={css.folderItem}>
        <span className={css.folderName}>{folderLabel(row, t)}</span>
        {(row.unseen ?? 0) > 0 && <span className={css.badge}>{row.unseen}</span>}
      </button>)}
      {folderRows.length === 0 && <Button size="sm" variant="ghost" disabled={busy} onClick={loadCurrentFolders}>{t('mailLoadFolders')}</Button>}
    </div>}
  </aside>

  const listPane = <div className={css.listPane}>
    <div className={css.listToolbar}>
      <Input className={css.searchInput as string} placeholder={t('mailSearchPlaceholder')} value={query}
        onChange={onQueryInput} />
      <Button size="sm" disabled={busy} onClick={searchFirst}>{t('mailSearch')}</Button>
      <Button size="sm" disabled={busy || query.trim() === ''} onClick={saveSearch}>{t('mailSaveSearch')}</Button>
      {savedSearches.length > 0 && <select className={`${css.select} ${css.selectCompact}`} aria-label={t('mailSavedSearches')}
        value="" onChange={(event: ChangeEvent<HTMLSelectElement>) => { applySavedSearch(event.target.value) }}>
        <option value="">{t('mailSavedSearches')}</option>
        {savedSearches.map(row => <option key={row.name} value={row.name}>{row.name}</option>)}
      </select>}
      <Button size="sm" variant="primary" disabled={busy} onClick={composeInSelected}>{t('mailCompose')}</Button>
    </div>
    <div className={css.listToolbar}>
      <label className={css.inlineLabel}>
        <input type="checkbox" className={css.pickBox}
          checked={visibleCount > 0 && pickedKeys.length >= visibleCount}
          onChange={(event: ChangeEvent<HTMLInputElement>) => {
            setPickedKeys(event.target.checked ? visibleKeys : [])
          }} />
        {t('mailSelectAll')}
      </label>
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
    <div className={css.listScroll} tabIndex={0} role="listbox" aria-label={t('mailMessages')}
      onKeyDown={(event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.target !== event.currentTarget) return
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        if (visibleKeys.length === 0) return
        const current = visibleKeys.indexOf(activeKey)
        const step = event.key === 'ArrowDown' ? 1 : -1
        const next = Math.min(Math.max(current === -1 ? 0 : current + step, 0), visibleKeys.length - 1)
        const key = visibleKeys[next]
        const item = (folderPick !== ''
          ? folderMessages
          : threads.flatMap(thread => thread.items)).find(row => row.key === key)
        if (item !== undefined) void openMessage(item)
      }}>
      {loading
        ? <div className={css.muted}>{t('loading')}</div>
        : folderPick !== ''
          ? folderLoading
            ? <div className={css.muted}>{t('loading')}</div>
            : folderError !== ''
              ? <div className={css.folderFailure}>
                <p className={css.error}>{`${t('mailFolderLoadFailed')}：${folderError}`}</p>
                <Button size="sm" disabled={busy} onClick={retryFolder}>{t('mailFolderRetry')}</Button>
              </div>
              : folderMessages.length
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
    {composeCard ?? messageCard ?? (busy && activeKey !== ''
      ? <p className={css.muted} role="status">{t('loading')}</p>
      : <p className={css.muted}>{t('mailReadHint')}</p>)}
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
        <Button size="sm" disabled={busy || loading || accounts.length === 0} onClick={syncAllAccounts}>{t('syncMail')}</Button>
        <Button size="sm" variant="primary" disabled={accounts.length === 0} onClick={composeInSelected}>{t('mailCompose')}</Button>
        <Button size="sm" variant={view === 'settings' ? 'primary' : 'outline'} onClick={toggleView}>
          {view === 'settings' ? t('mailBackToMail') : t('mailAccountSettings')}
        </Button>
        <Button size="sm" onClick={toggleCreate}>{showCreate ? t('cancel') : t('addMailAccount')}</Button>
      </div>
    </div>
    {error && <Modal open title={t('mailDialogTitle')} tone="warning" closeLabel={t('mailDialogClose')}
      onClose={dismissError}
      footer={<Button variant="primary" onClick={dismissError}>{t('mailDialogClose')}</Button>}>
      <p className={css.bodyText}>{error}</p>
    </Modal>}
    {notice && <Modal open title={t('mailDialogTitle')} closeLabel={t('mailDialogClose')}
      onClose={dismissNotice}
      footer={<Button variant="primary" onClick={dismissNotice}>{t('mailDialogClose')}</Button>}>
      <p className={css.bodyText}>{notice}</p>
    </Modal>}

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
      {['move', 'label', 'forward'].includes(String(ruleDraft.action)) && <Field label={ruleTargetLabel(String(ruleDraft.action), t)}>
        <Input value={String(ruleDraft.target ?? '')} placeholder={ruleTargetPlaceholder(String(ruleDraft.action))}
          onChange={onRuleTargetInput} />
      </Field>}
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
