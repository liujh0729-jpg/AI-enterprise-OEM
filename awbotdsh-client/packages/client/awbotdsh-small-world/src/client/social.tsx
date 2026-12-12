import { createElement as h, useEffect, useRef, useState, type ChangeEvent, type ReactNode, type SyntheticEvent } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Input, SegmentedControl, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from './button.js'
import { NS, type SmallWorldKey } from './locales.js'
import { BotGlyph, ChannelGlyph, ChatGlyph, ContactsGlyph, ProfileGlyph, WorldGlyph } from './nav-icons.js'
import { SupplyPanel } from './supply.js'
import styles from './social.module.css'

type Translator = PropsLocale<typeof NS>['t']
type SocialRequest = (action?: string, input?: Record<string, unknown>) => Promise<{ result?: unknown }>
type Identity = { id: string; public_key: string; display_name: string; bio: string }
type Channel = { id: string; name: string; description: string; visibility: string; comment_policy: string }
type Content = {
  id: string
  channel_id: string
  kind: string
  title: string
  summary: string
  body: string
  visibility: string
  revision: number
  updated_at: number
}
type Comment = { id: string; body: string; status: string; identity_id: string; created_at: number }
type ContentDetail = Content & { comments: Comment[]; revisions: { revision: number; event_hash: string; signature: string }[] }
type Subscription = {
  id: string
  channel_address: string
  public_key: string
  name: string
  description: string
  folder: string
  synced_at?: number | null
}
type RemoteContent = {
  remote_id: string
  channel_id: string
  kind: string
  title: string
  summary: string
  body: string
  revision: number
  updated_at: number
  signature: string
}
type Conversation = { id: string; kind: string; peer_identity: string; peer_name: string; bot_id: string | null; updated_at: number }
type Message = {
  id: string
  sender_identity: string
  sender_sequence: number
  body: string
  event_hash: string
  signature: string
  created_at: number
  acked_at: number | null
}
type Bot = { id: string; name: string; description: string; visibility: string; installed: number; manifest_json: string }
type BotAction = { id: string; action: string; target: string; status: string; created_at: number }

async function call(request: SocialRequest, action: string, input: Record<string, unknown> = {}): Promise<unknown> {
  const response = await request('small-world:social', { socialAction: action, ...input })
  return response.result
}
function rows<T>(value: unknown): T[] { return Array.isArray(value) ? value as T[] : [] }
function short(value: string): string { return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value }
function formatTime(value: number): string { return new Date(value).toLocaleString() }
const commentPolicyKeys: Record<string, SmallWorldKey> = { OPEN: 'commentPolicy_OPEN', MODERATED: 'commentPolicy_MODERATED', SUBSCRIBERS: 'commentPolicy_SUBSCRIBERS', CLOSED: 'commentPolicy_CLOSED' }
const kindKeys: Record<string, SmallWorldKey> = { article: 'kind_article', gallery: 'kind_gallery', video: 'kind_video', audio: 'kind_audio', file: 'kind_file', live: 'kind_live', event: 'kind_event' }
const visibilityKeys: Record<string, SmallWorldKey> = { PUBLIC: 'visibility_PUBLIC', FOLLOWERS: 'visibility_FOLLOWERS', FRIENDS: 'visibility_FRIENDS', PRIVATE: 'visibility_PRIVATE' }
const botVisibilityKeys: Record<string, SmallWorldKey> = { PRIVATE: 'botVisibility_PRIVATE', CHANNEL: 'botVisibility_CHANNEL', PUBLIC: 'botVisibility_PUBLIC' }
const capabilityKeys: Record<string, SmallWorldKey> = {
  'chat.draft': 'capability_chat.draft', 'content.draft': 'capability_content.draft', 'comment.draft': 'capability_comment.draft',
  'chat.reply': 'capability_chat.reply', 'content.publish': 'capability_content.publish', 'message.send': 'capability_message.send',
  'file.read': 'capability_file.read', 'tool.execute': 'capability_tool.execute',
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g).map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) return h('strong', { key: index }, part.slice(2, -2))
    if (part.startsWith('*') && part.endsWith('*')) return h('em', { key: index }, part.slice(1, -1))
    return part
  })
}

function RichBody({ body }: { body: string }) {
  return h('div', { className: styles.richBody }, body.split('\n').map((line, index) => {
    const image = line.match(/^!\[([^\]]*)\]\((\/api\/files\/[A-Za-z0-9_-]+)\)$/)
    if (image) return h('img', { key: index, src: image[2], alt: image[1], className: styles.richImage, loading: 'lazy' })
    const video = line.match(/^\[video\]\((\/api\/files\/[A-Za-z0-9_-]+)\)$/)
    if (video) return h('video', { key: index, src: video[1], className: styles.richImage, controls: true, preload: 'metadata' })
    const audio = line.match(/^\[audio\]\((\/api\/files\/[A-Za-z0-9_-]+)\)$/)
    if (audio) return h('audio', { key: index, src: audio[1], controls: true, preload: 'metadata' })
    const file = line.match(/^\[file:([^\]]*)\]\((\/api\/files\/[A-Za-z0-9_-]+)\)$/)
    if (file) return h('a', { key: index, href: `${file[2]}?download=1`, className: styles.fileLink }, file[1] || file[2])
    if (line.startsWith('### ')) return h('h3', { key: index }, inline(line.slice(4)))
    if (line.startsWith('> ')) return h('blockquote', { key: index }, inline(line.slice(2)))
    if (line.startsWith('- ')) return h('div', { key: index, className: styles.listItem }, '• ', inline(line.slice(2)))
    if (!line.trim()) return h('div', { key: index, className: styles.paragraphGap })
    return h('p', { key: index }, inline(line))
  }))
}

type RichEditorProps = {
  value: string
  onChange: (value: string) => void
  placeholder: string
  minRows?: number
  label: string
  imageLabel: string
  videoLabel: string
  audioLabel: string
  fileLabel: string
  textLabel: string
  imagePathLabel: string
}

function RichEditor({
  value, onChange, placeholder, minRows = 5, label,
  imageLabel, videoLabel, audioLabel, fileLabel, textLabel, imagePathLabel,
}: RichEditorProps) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const insert = (before: string, after = '', selection = textLabel) => {
    const element = ref.current
    if (!element) return
    const start = element.selectionStart
    const end = element.selectionEnd
    const selected = value.slice(start, end) || selection
    onChange(`${value.slice(0, start)}${before}${selected}${after}${value.slice(end)}`)
    requestAnimationFrame(() => {
      element.focus()
      element.setSelectionRange(start + before.length, start + before.length + selected.length)
    })
  }
  return h('label', { className: styles.field },
    h('span', null, label),
    h('div', { className: styles.editor },
      h('div', { className: styles.editorToolbar },
        h(Button, { size: 'sm', variant: 'outline', onClick: () => { insert('**', '**') } }, 'B'),
        h(Button, { size: 'sm', variant: 'outline', onClick: () => { insert('*', '*') } }, 'I'),
        h(Button, { size: 'sm', variant: 'outline', onClick: () => { insert('> ') } }, '“'),
        h(Button, {
          size: 'sm',
          variant: 'outline',
          onClick: () => { insert('![', `](/api/files/${imagePathLabel})`, imageLabel) },
        }, imageLabel),
        h(Button, { size: 'sm', variant: 'outline', onClick: () => { insert('[video](', `/api/files/${imagePathLabel})`) } }, videoLabel),
        h(Button, { size: 'sm', variant: 'outline', onClick: () => { insert('[audio](', `/api/files/${imagePathLabel})`) } }, audioLabel),
        h(Button, { size: 'sm', variant: 'outline', onClick: () => { insert('[file:', `](/api/files/${imagePathLabel})`, fileLabel) } }, fileLabel)),
      h('textarea', {
        ref,
        value,
        onChange: (event: ChangeEvent<HTMLTextAreaElement>) => { onChange(event.target.value) },
        placeholder,
        rows: minRows,
        className: styles.textarea,
        'aria-label': label,
      })))
}

/** 公钥等长文本只显示首尾片段，点击复制完整值。 */
function CopyValue({ value, t }: { value: string; t: Translator }) {
  const [copied, setCopied] = useState(false)
  const preview = value.length > 28 ? `${value.slice(0, 18)}…${value.slice(-8)}` : value
  const copy = () => {
    const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard as Clipboard | undefined
    if (!clipboard?.writeText) return
    void clipboard.writeText(value).then(() => {
      setCopied(true)
      window.setTimeout(() => { setCopied(false) }, 1500)
    }).catch(() => {})
  }
  return h('div', { className: styles.keyRow },
    h('code', { className: styles.keyPreview, title: value }, preview),
    h(Button, { size: 'sm', variant: 'outline', onClick: copy }, copied ? t('copied') : t('copy')))
}

function Empty({ children }: { children: ReactNode }) { return h('div', { className: styles.empty }, children) }
function ErrorNotice({ message }: { message: string }) { return message ? h('div', { className: styles.error, role: 'alert' }, message) : null }
function Loading() { return h('div', { className: styles.loading }, h('span', { className: styles.spinner, 'aria-hidden': true }), '…') }

type SocialSection = 'chats' | 'channels' | 'contacts' | 'bots' | 'world' | 'supply' | 'live' | 'profile'

export function SocialPanel({ request, t, renderWorld, renderLive }: {
  request: SocialRequest
  t: Translator
  renderWorld?: () => ReactNode
  renderLive?: () => ReactNode
}) {
  const [section, setSection] = useState<SocialSection>('chats')
  const [chatTarget, setChatTarget] = useState<string | null>(null)
  const openChat = (conversationId: string) => { setChatTarget(conversationId); setSection('chats') }
  const navigation: { key: SocialSection; label: string; glyph: ReactNode }[] = [
    { key: 'chats', label: t('chats'), glyph: <ChatGlyph /> },
    { key: 'channels', label: t('channelFeed'), glyph: <ChannelGlyph /> },
    { key: 'contacts', label: t('contacts'), glyph: <ContactsGlyph /> },
    { key: 'bots', label: t('bots'), glyph: <BotGlyph /> },
    { key: 'world', label: t('world'), glyph: <WorldGlyph /> },
    { key: 'supply', label: t('supply'), glyph: <SupplyMark /> },
    { key: 'profile', label: t('profile'), glyph: <ProfileGlyph /> },
    { key: 'live', label: t('live'), glyph: <LiveMark /> },
  ]
  return h('section', { className: styles.social },
    h('div', { className: styles.productShell },
      h('nav', { className: styles.productNav, 'aria-label': t('socialTitle') },
        h('div', { className: styles.navGroup }, navigation.map(item => h('button', {
          key: item.key,
          type: 'button',
          className: section === item.key ? styles.navButtonActive : styles.navButton,
          'aria-current': section === item.key ? 'page' : undefined,
          onClick: () => { setSection(item.key) },
        }, h('span', { className: styles.navMark, 'aria-hidden': 'true' }, item.glyph), h('span', null, item.label))))),
      h('div', { className: styles.workspace },
        section === 'chats' ? h(ChatPanel, { request, t, initialConversationId: chatTarget })
          : section === 'channels' ? h(ChannelHome, { request, t })
            : section === 'contacts' ? h(FollowingPanel, { request, t })
              : section === 'bots' ? h(BotPanel, { request, t, onChat: openChat })
                : section === 'world' ? (renderWorld ? renderWorld() : null)
                  : section === 'supply' ? h(SupplyPanel, { request, t })
                    : section === 'live' ? (renderLive ? renderLive() : null)
                      : h(ProfilePanel, { request, t }))))
}

function SupplyMark() {
  return h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': true }, h('path', { d: 'M2 5h9l-2-2m2 2-2 2M14 11H5l2-2m-2 2 2 2', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }))
}

function LiveMark() {
  return h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': true }, h('circle', { cx: 8, cy: 8, r: 3, fill: 'currentColor' }), h('circle', { cx: 8, cy: 8, r: 6, fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, opacity: 0.6 }))
}

function ChannelHome({ request, t }: { request: SocialRequest; t: Translator }) {
  const [axis, setAxis] = useState('mine')
  const [channels, setChannels] = useState<Channel[]>([])
  const [contents, setContents] = useState<Content[]>([])
  const [selectedChannel, setSelectedChannel] = useState('')
  const [detail, setDetail] = useState<ContentDetail | null>(null)
  const [composer, setComposer] = useState(false)
  const [channelCreator, setChannelCreator] = useState(false)
  const [channelForm, setChannelForm] = useState({ name: '', description: '', commentPolicy: 'OPEN' })
  const [contentForm, setContentForm] = useState({ channelId: '', kind: 'article', title: '', summary: '', body: '', visibility: 'PUBLIC' })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = async () => {
    const [channelRows, contentRows] = await Promise.all([call(request, 'channel-list'), call(request, 'content-list')])
    const channelList = rows<Channel>(channelRows)
    setChannels(channelList)
    setContents(rows<Content>(contentRows))
    setSelectedChannel(current => current || channelList[0]?.id || '')
    setContentForm(current => ({ ...current, channelId: current.channelId || channelList[0]?.id || '' }))
  }
  useEffect(() => { void load().catch((cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) }) }, [])
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError('')
    try {
      await fn(); await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  const openContent = async (id: string) => {
    try { setDetail(await call(request, 'content-get', { contentId: id, includeAll: true }) as ContentDetail); setComment('') } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
  }
  const submitChannel = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => { await call(request, 'channel-create', channelForm); setChannelForm({ name: '', description: '', commentPolicy: 'OPEN' }); setChannelCreator(false) })
  }
  const submitContent = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => {
      if (editingId) await call(request, 'content-update', { ...contentForm, contentId: editingId })
      else await call(request, 'content-create', contentForm)
      setEditingId(null); setComposer(false); setDetail(null)
      setContentForm({ channelId: contentForm.channelId, kind: 'article', title: '', summary: '', body: '', visibility: 'PUBLIC' })
    })
  }
  const editContent = (content: Content) => {
    setEditingId(content.id); setComposer(true); setDetail(null)
    setContentForm({
      channelId: content.channel_id,
      kind: content.kind,
      title: content.title,
      summary: content.summary,
      body: content.body,
      visibility: content.visibility,
    })
  }
  const submitComment = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!detail) return
    void run(async () => { await call(request, 'comment-create', { contentId: detail.id, body: comment }); setComment(''); await openContent(detail.id) })
  }
  const feed = contents.filter(content => !selectedChannel || content.channel_id === selectedChannel)
  const channelName = (id: string) => channels.find(channel => channel.id === id)?.name || t('channel')

  return h('div', { className: styles.channelHome },
    h('div', { className: styles.axis }, h(SegmentedControl, { id: 'small-world-social-axis', label: t('socialTitle'), value: axis, onChange: setAxis, options: [
      { value: 'mine', label: t('othersSeeMe') }, { value: 'following', label: t('iSeeOthers') },
    ] })),
    h(ErrorNotice, { message: error }),
    axis === 'following' ? h(FollowingPanel, { request, t }) : h('div', { className: styles.channelWorkspace },
      h('div', { className: styles.workspaceToolbar },
        h('div', { className: styles.channelStrip }, channels.map(channel => h('button', { key: channel.id, type: 'button', className: selectedChannel === channel.id ? styles.channelPillActive : styles.channelPill, onClick: () => { setSelectedChannel(channel.id); setDetail(null) } }, channel.name))),
        h('div', { className: styles.actions },
          !composer ? h(Button, { size: 'sm', variant: 'outline', onClick: () =>{  setChannelCreator(value => !value) } }, t('newChannel')) : null,
          !composer ? h(Button, { size: 'sm', disabled: !channels.length, onClick: () => { setComposer(true); setEditingId(null); setContentForm({ channelId: selectedChannel, kind: 'article', title: '', summary: '', body: '', visibility: 'PUBLIC' }) } }, t('publish')) : null)),
      channelCreator ? h('section', { className: styles.card },
        h('div', { className: styles.cardHead }, h('h2', null, t('newChannel')), h(Button, { size: 'sm', variant: 'outline', onClick: () =>{  setChannelCreator(false) } }, t('cancel'))),
        h('form', { className: styles.form, onSubmit: submitChannel },
          h(Input, { value: channelForm.name, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setChannelForm({ ...channelForm, name: event.target.value }) }, placeholder: t('channelName'), 'aria-label': t('channelName'), required: true }),
          h(Input, { value: channelForm.description, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setChannelForm({ ...channelForm, description: event.target.value }) }, placeholder: t('channelDescription'), 'aria-label': t('channelDescription') }),
          h('select', { value: channelForm.commentPolicy, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setChannelForm({ ...channelForm, commentPolicy: event.target.value }) }, 'aria-label': t('commentPolicy'), className: styles.select }, ['OPEN', 'MODERATED', 'SUBSCRIBERS', 'CLOSED'].map(value => h('option', { key: value, value }, t(commentPolicyKeys[value] ?? 'commentPolicy_OPEN')))),
          h(Button, { type: 'submit', disabled: busy }, t('createChannel')))) : null,
      composer ? h('section', { className: styles.card },
        h('div', { className: styles.cardHead }, h('h2', null, editingId ? t('editContent') : t('publishContent')), h(Button, { size: 'sm', variant: 'outline', onClick: () => { setComposer(false); setEditingId(null) } }, t('cancel'))),
        h('form', { className: styles.form, onSubmit: submitContent },
          h('div', { className: styles.formRow },
            h('select', { value: contentForm.channelId, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setContentForm({ ...contentForm, channelId: event.target.value }) }, className: styles.select, 'aria-label': t('channel'), required: true }, channels.map(channel => h('option', { key: channel.id, value: channel.id }, channel.name))),
            h('select', { value: contentForm.kind, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setContentForm({ ...contentForm, kind: event.target.value }) }, className: styles.select, 'aria-label': t('contentType') }, ['article', 'gallery', 'video', 'audio', 'file', 'live', 'event'].map(value => h('option', { key: value, value }, t(kindKeys[value] ?? 'kind_article')))),
            h('select', { value: contentForm.visibility, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setContentForm({ ...contentForm, visibility: event.target.value }) }, className: styles.select, 'aria-label': t('visibility') }, ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'].map(value => h('option', { key: value, value }, t(visibilityKeys[value] ?? 'visibility_PRIVATE'))))),
          h(Input, { value: contentForm.title, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setContentForm({ ...contentForm, title: event.target.value }) }, placeholder: t('contentTitle'), 'aria-label': t('contentTitle'), required: true }),
          h(Input, { value: contentForm.summary, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setContentForm({ ...contentForm, summary: event.target.value }) }, placeholder: t('contentSummary'), 'aria-label': t('contentSummary') }),
          h(RichEditor, { value: contentForm.body, onChange: (body) =>{  setContentForm({ ...contentForm, body }) }, placeholder: t('contentBody'), label: t('body'), imageLabel: t('insertImage'), videoLabel: t('insertVideo'), audioLabel: t('insertAudio'), fileLabel: t('insertFile'), textLabel: t('editorText'), imagePathLabel: t('editorImagePath') }),
          h('p', { className: styles.hint }, t('mediaHint')),
          h('div', { className: styles.actions }, h(Button, { type: 'submit', disabled: busy || !contentForm.channelId }, editingId ? t('saveRevision') : t('publish')), h('span', { className: styles.hint }, t('revisionHint'))))) : null,
      !composer ? h('div', { className: styles.feedLayout },
        h('section', { className: styles.feed },
          h('div', { className: styles.feedHead }, h('h3', null, t('feedTitle')), h('span', { className: styles.muted }, selectedChannel ? channelName(selectedChannel) : t('allChannels'))),
          feed.length ? feed.map(content => h('article', { key: content.id, className: styles.feedCard },
            h('div', { className: styles.feedMeta }, h('span', { className: styles.feedAvatar }, channelName(content.channel_id).slice(0, 1)), h('div', null, h('strong', null, channelName(content.channel_id)), h('span', null, `${t(kindKeys[content.kind] ?? 'kind_article')} · ${formatTime(content.updated_at)}`))),
            h('button', { type: 'button', className: styles.feedTitle, onClick: () => void openContent(content.id) }, content.title),
            content.summary ? h('p', null, content.summary) : null,
            h('div', { className: styles.actions }, h(Button, { size: 'sm', variant: 'outline', onClick: () => void openContent(content.id) }, t('readMore')), h(Button, { size: 'sm', variant: 'outline', onClick: () =>{  editContent(content) } }, t('edit')))))
            : h(Empty, null, channels.length ? t('channelEmpty') : t('emptyChannelsSocial'))),
        detail ? h('article', { className: styles.card },
          h('div', { className: styles.cardHead }, h('h2', null, detail.title), h(Tag, null, `v${detail.revision}`)),
          h('div', { className: styles.meta }, channelName(detail.channel_id), ' · ', formatTime(detail.updated_at)),
          h(RichBody, { body: detail.body }),
          h('details', { className: styles.securityDetails }, h('summary', null, t('signedVersionChain')), h('div', { className: styles.signatureBox }, detail.revisions.map(revision => h('div', { key: revision.revision }, `v${revision.revision} · ${short(revision.event_hash)} · ${short(revision.signature)}`)))),
          h('h3', { className: styles.subheading }, t('comments')),
          detail.comments.length ? h('div', { className: styles.commentList }, detail.comments.map(item => h('article', { key: item.id, className: styles.comment },
            h('div', { className: styles.meta }, short(item.identity_id), ' · ', formatTime(item.created_at), ' · ', item.status),
            h(RichBody, { body: item.body }),
            item.status === 'PENDING' ? h('div', { className: styles.actions }, h(Button, { size: 'sm', onClick: () => void run(async () => { await call(request, 'comment-moderate', { commentId: item.id, status: 'APPROVED' }); await openContent(detail.id) }) }, t('approve')), h(Button, { size: 'sm', variant: 'outline', onClick: () => void run(async () => { await call(request, 'comment-moderate', { commentId: item.id, status: 'REJECTED' }); await openContent(detail.id) }) }, t('reject'))) : null)))
            : h(Empty, null, t('emptyComments')),
          h('form', { className: styles.form, onSubmit: submitComment }, h(RichEditor, { value: comment, onChange: setComment, placeholder: t('writeComment'), label: t('newComment'), imageLabel: t('insertImage'), videoLabel: t('insertVideo'), audioLabel: t('insertAudio'), fileLabel: t('insertFile'), textLabel: t('editorText'), imagePathLabel: t('editorImagePath'), minRows: 3 }), h(Button, { type: 'submit', disabled: busy || !comment.trim() }, t('submitComment'))))
          : h('div', { className: styles.card }, h(Empty, null, t('chooseChannel')))) : null))
}

function ProfilePanel({ request, t }: { request: SocialRequest; t: Translator }) {
  const [identity, setIdentity] = useState<Identity | null>(null)
  const [form, setForm] = useState({ displayName: '', bio: '' })
  const [counts, setCounts] = useState({ channels: 0, contents: 0, conversations: 0 })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void (async () => {
      try {
        const [status, channels, contents, conversations] = await Promise.all([call(request, 'status'), call(request, 'channel-list'), call(request, 'content-list'), call(request, 'conversation-list')])
        const state = status as { identity: Identity }
        setIdentity(state.identity); setForm({ displayName: state.identity.display_name, bio: state.identity.bio })
        setCounts({
          channels: rows<Channel>(channels).length,
          contents: rows<Content>(contents).length,
          conversations: rows<Conversation>(conversations).length,
        })
      } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    })()
  }, [])
  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError('')
    void (async () => { try { await call(request, 'profile-update', form); const status = await call(request, 'status') as { identity: Identity }; setIdentity(status.identity) } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) } finally { setBusy(false) } })()
  }
  if (!identity) return h(Loading)
  return h('div', { className: styles.profileLayout },
    h('section', { className: styles.card },
      h('div', { className: styles.profileHero }, h('div', { className: styles.profileAvatar }, identity.display_name.slice(0, 1).toUpperCase()), h('div', null, h('h2', null, identity.display_name), h('p', null, identity.bio || t('noBio')), h(Tag, null, t('signed')))),
      h('div', { className: styles.profileStats },
        h('div', null, h('strong', null, counts.channels), h('span', null, t('channels'))),
        h('div', null, h('strong', null, counts.contents), h('span', null, t('publishedContent'))),
        h('div', null, h('strong', null, counts.conversations), h('span', null, t('conversations')))),
      h('form', { className: styles.form, onSubmit: submit },
        h(Input, { value: form.displayName, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setForm({ ...form, displayName: event.target.value }) }, placeholder: t('displayName'), 'aria-label': t('displayName') }),
        h(Input, { value: form.bio, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setForm({ ...form, bio: event.target.value }) }, placeholder: t('bio'), 'aria-label': t('bio') }),
        h(Button, { type: 'submit', disabled: busy }, t('save')))),
    h('section', { className: styles.card },
      h('div', { className: styles.cardHead }, h('h2', null, t('security'))),
      h('p', { className: styles.hint }, t('keyHint')),
      h(CopyValue, { value: identity.public_key, t })),
    h(ErrorNotice, { message: error }))
}

function FollowingPanel({ request, t }: { request: SocialRequest; t: Translator }) {
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [form, setForm] = useState({ channelAddress: '', publicKey: '', name: '', folder: '' })
  const [remote, setRemote] = useState<RemoteContent[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = async () => { setSubscriptions(rows<Subscription>(await call(request, 'subscription-list'))) }
  const loadRemote = async (subscriptionId: string) => {
    setRemote(rows<RemoteContent>(await call(request, 'remote-content-list', { subscriptionId })))
  }
  useEffect(() => {
    void load().catch((cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) })
  }, [])
  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true); setError('')
    void (async () => {
      try { await call(request, 'subscribe', form); setForm({ channelAddress: '', publicKey: '', name: '', folder: '' }); setAddOpen(false); await load() }
      catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
      finally { setBusy(false) }
    })()
  }
  const remove = (subscriptionId: string) => {
    void (async () => {
      try { await call(request, 'unsubscribe', { subscriptionId }); setSelected(null); setRemote([]); await load() }
      catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    })()
  }
  const sync = () => {
    if (!selected) return
    setBusy(true); setError('')
    void (async () => {
      try {
        await call(request, 'subscription-sync', { subscriptionId: selected })
        await Promise.all([load(), loadRemote(selected)])
      } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
      finally { setBusy(false) }
    })()
  }
  const select = (subscriptionId: string) => {
    setSelected(subscriptionId)
    void loadRemote(subscriptionId).catch((cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) })
  }
  const current = subscriptions.find(item => item.id === selected) || null
  return h('div', { className: styles.layout },
    h('section', { className: styles.card },
      h('div', { className: styles.cardHead },
        h('div', null, h('h2', null, t('mySubscriptions'))),
        h(Button, { size: 'sm', onClick: () =>{  setAddOpen(value => !value) } }, addOpen ? t('cancel') : t('addSubscription'))),
      addOpen ? h('form', { className: styles.form, onSubmit: submit },
        h(Input, { value: form.channelAddress, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setForm({ ...form, channelAddress: event.target.value }) }, placeholder: t('channelAddress'), 'aria-label': t('channelAddress'), required: true }),
        h(Input, { value: form.publicKey, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setForm({ ...form, publicKey: event.target.value }) }, placeholder: t('channelPublicKey'), 'aria-label': t('channelPublicKey'), required: true }),
        h('div', { className: styles.formRow },
          h(Input, { value: form.name, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setForm({ ...form, name: event.target.value }) }, placeholder: t('subscriptionName'), 'aria-label': t('subscriptionName') }),
          h(Input, { value: form.folder, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setForm({ ...form, folder: event.target.value }) }, placeholder: t('folder'), 'aria-label': t('folder') })),
        h(Button, { type: 'submit', disabled: busy }, t('addSubscription'))) : null,
      subscriptions.length ? h('div', { className: styles.conversationScroll }, subscriptions.map(item => h('button', {
        key: item.id,
        type: 'button',
        className: selected === item.id ? styles.conversationActive : styles.conversation,
        onClick: () =>{  select(item.id) },
      },
      h('span', { className: styles.conversationAvatar }, (item.name || t('unnamedChannel')).slice(0, 1).toUpperCase()),
      h('span', { className: styles.conversationMeta }, h('strong', null, item.name || t('unnamedChannel')), h('span', null, `${item.channel_address}${item.folder ? ` · ${item.folder}` : ''}`)))))
        : h(Empty, null, t('emptySubscriptions')),
      h('p', { className: styles.panelNote }, t('storedLocally'))),
    h('section', { className: styles.card },
      current ? h('div', { className: styles.channelHome },
        h('div', { className: styles.cardHead }, h('div', null, h('h2', null, current.name || t('unnamedChannel')), h('span', { className: styles.muted }, t('subscriptionDetails'))), h('div', { className: styles.actions }, h(Button, { size: 'sm', disabled: busy, onClick: sync }, t('syncNow')), h(Button, { size: 'sm', variant: 'outline', onClick: () =>{  remove(current.id) } }, t('unsubscribe')))),
        h('p', { className: styles.hint }, t('syncHint')),
        h('div', { className: styles.field }, h('span', null, t('localAddress')), h(CopyValue, { value: current.channel_address, t })),
        h('div', { className: styles.field }, h('span', null, t('publicKey')), h(CopyValue, { value: current.public_key, t })),
        h('h3', { className: styles.subheading }, t('remoteContents')),
        remote.length ? h('div', { className: styles.contentList }, remote.map(item => h('article', { key: item.remote_id, className: styles.feedCard },
          h('div', { className: styles.feedMeta }, h('span', { className: styles.feedAvatar }, item.title.slice(0, 1)), h('div', null, h('strong', null, item.title), h('span', null, `${t(kindKeys[item.kind] ?? 'kind_article')} · v${item.revision} · ${formatTime(item.updated_at)}`))),
          h('p', null, item.summary || t('noSummary')),
          h(RichBody, { body: item.body }),
          h('div', { className: styles.meta }, `${t('verifiedSignature')} · ${short(item.signature)}`)))) : h(Empty, null, t('noRemoteContents')))
        : h('div', { className: styles.channelHome }, h('div', { className: styles.cardHead }, h('h2', null, t('subscriptionDetails'))), h('p', { className: styles.hint }, t('subscriptionHint')))),
    h(ErrorNotice, { message: error }))
}

function ChatPanel({ request, t, initialConversationId }: {
  request: SocialRequest
  t: Translator
  initialConversationId?: string | null
}) {
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [messages, setMessages] = useState<Message[]>([])
  const [activeId, setActiveId] = useState<string | null>(initialConversationId ?? null)
  const [identityId, setIdentityId] = useState('')
  const [search, setSearch] = useState('')
  const [newChat, setNewChat] = useState(false)
  const [form, setForm] = useState({ peerIdentity: '', peerName: '' })
  const [body, setBody] = useState('')
  const [error, setError] = useState('')
  const endRef = useRef<HTMLDivElement>(null)
  const loadConversations = async () => { setConversations(rows<Conversation>(await call(request, 'conversation-list'))) }
  const loadMessages = async (id: string) => { setMessages(rows<Message>(await call(request, 'message-list', { conversationId: id }))) }
  useEffect(() => {
    void (async () => {
      try {
        const status = await call(request, 'status') as { identity: Identity }
        setIdentityId(status.identity.id)
        await loadConversations()
      } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    })()
  }, [])
  useEffect(() => {
    if (initialConversationId) setActiveId(initialConversationId)
  }, [initialConversationId])
  useEffect(() => {
    if (activeId) {
      void loadMessages(activeId).catch((cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)) })
    }
  }, [activeId])
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }) }, [messages.length])
  const create = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault(); setError('')
    void (async () => {
      try {
        const conversation = await call(request, 'conversation-create', form) as Conversation
        setForm({ peerIdentity: '', peerName: '' }); setNewChat(false); await loadConversations(); setActiveId(conversation.id)
      } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    })()
  }
  const send = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault(); if (!activeId || !body.trim()) return
    const conversationId = activeId
    void (async () => {
      try { await call(request, 'message-send', { conversationId, body }); setBody(''); await loadMessages(conversationId); await loadConversations() }
      catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    })()
  }
  const active = conversations.find(conversation => conversation.id === activeId)
  const visible = conversations.filter(conversation => `${conversation.peer_name} ${conversation.peer_identity}`.toLowerCase().includes(search.toLowerCase()))
  return h('div', { className: styles.chatLayout },
    h('aside', { className: `${styles.card} ${styles.conversationList}` },
      h('div', { className: styles.conversationHead },
        h('div', null, h('h2', null, t('conversations'))),
        h(Button, { size: 'sm', onClick: () =>{  setNewChat(value => !value) } }, newChat ? t('cancel') : t('startChat'))),
      h(Input, { value: search, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setSearch(event.target.value) }, placeholder: t('searchConversations'), 'aria-label': t('searchConversations') }),
      newChat ? h('form', { className: styles.form, onSubmit: create },
        h(Input, { value: form.peerIdentity, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setForm({ ...form, peerIdentity: event.target.value }) }, placeholder: t('peerIdentity'), 'aria-label': t('peerIdentity'), required: true }),
        h(Input, { value: form.peerName, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setForm({ ...form, peerName: event.target.value }) }, placeholder: t('peerName'), 'aria-label': t('peerName') }),
        h(Button, { type: 'submit' }, t('newConversation'))) : null,
      h('div', { className: styles.conversationScroll }, visible.length ? visible.map(conversation => h('button', {
        key: conversation.id,
        type: 'button',
        className: activeId === conversation.id ? styles.conversationActive : styles.conversation,
        onClick: () =>{  setActiveId(conversation.id) },
      },
      h('span', { className: styles.conversationAvatar }, (conversation.peer_name || conversation.peer_identity).slice(0, 1).toUpperCase()),
      h('span', { className: styles.conversationMeta }, h('strong', null, conversation.peer_name || conversation.peer_identity), h('span', null, `${conversation.kind === 'BOT' ? t('bots') : t('privateChat')} · ${formatTime(conversation.updated_at)}`))))
        : h(Empty, null, t('selectConversation'))),
      h('p', { className: styles.panelNote }, t('localMessages')),
      h(ErrorNotice, { message: error })),
    h('section', { className: `${styles.card} ${styles.chatMain}` },
      h('div', { className: styles.chatHeader },
        h('div', null, h('h2', null, active?.peer_name || active?.peer_identity || t('chats'))),
        active ? h(Tag, null, active.kind === 'BOT' ? t('bots') : t('privateChat')) : null),
      activeId ? h('div', { className: styles.messages }, messages.length ? messages.map(message => h('article', {
        key: message.id,
        className: message.sender_identity === identityId ? styles.messageOwn : styles.message,
      },
      h('p', null, message.body),
      h('div', { className: styles.messageFoot }, h('span', null, formatTime(message.created_at)), h('span', null, message.sender_identity === identityId ? (message.acked_at ? t('acknowledged') : t('signedMessage')) : short(message.sender_identity))))) : h(Empty, null, t('noMessages')),
      h('div', { ref: endRef })) : h(Empty, null, t('selectConversation')),
      activeId ? h('form', { className: styles.messageForm, onSubmit: send },
        h('textarea', { value: body, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setBody(event.target.value) }, placeholder: t('messagePlaceholder'), 'aria-label': t('messagePlaceholder'), rows: 2, className: styles.textarea }),
        h(Button, { type: 'submit', disabled: !body.trim() }, t('send'))) : null))
}

function BotPanel({ request, t, onChat }: { request: SocialRequest; t: Translator; onChat: (conversationId: string) => void }) {
  const [bots, setBots] = useState<Bot[]>([])
  const [actions, setActions] = useState<BotAction[]>([])
  const [form, setForm] = useState({ name: '', description: '', visibility: 'PRIVATE', capabilities: ['chat.draft'] as string[] })
  const [install, setInstall] = useState({ manifest: '', signature: '', publicKey: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = async () => { const [botRows, actionRows] = await Promise.all([call(request, 'bot-list'), call(request, 'bot-action-list')]); setBots(rows<Bot>(botRows)); setActions(rows<BotAction>(actionRows)) }
  useEffect(() => {
    void load().catch((cause: unknown) => {
      setError(cause instanceof Error ? cause.message : String(cause))
    })
  }, [])
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setError(''); try {
    await fn(); await load()
  } catch (cause) {
    setError(cause instanceof Error ? cause.message : String(cause))
  } finally {
    setBusy(false)
  } }
  const capabilities = ['chat.draft', 'content.draft', 'comment.draft', 'chat.reply', 'content.publish', 'message.send', 'file.read', 'tool.execute']
  const create = (event: SyntheticEvent<HTMLFormElement>) => { event.preventDefault(); void run(async () => { await call(request, 'bot-create', form); setForm({ name: '', description: '', visibility: 'PRIVATE', capabilities: ['chat.draft'] }) }) }
  const grant = (bot: Bot) => {
    const manifest = JSON.parse(bot.manifest_json) as { capabilities?: string[]; knowledgeScope?: string[]; tokenBudget?: number }
    void run(() => call(request, 'bot-grant', { botId: bot.id, capabilities: manifest.capabilities || [], knowledgeScope: manifest.knowledgeScope || [], tokenBudget: manifest.tokenBudget || 10000 }))
  }
  const chat = (bot: Bot) => {
    void (async () => {
      try {
        const conversation = await call(request, 'conversation-create', { kind: 'BOT', botId: bot.id, peerName: bot.name }) as Conversation
        onChat(conversation.id)
      } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    })()
  }
  return h('div', { className: styles.layout },
    h('section', { className: styles.card },
      h('div', { className: styles.cardHead }, h('h2', null, t('createBot')), h(Tag, null, t('defaultDeny'))),
      h('form', { className: styles.form, onSubmit: create },
        h(Input, { value: form.name, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setForm({ ...form, name: event.target.value }) }, placeholder: t('botName'), 'aria-label': t('botName'), required: true }),
        h(Input, { value: form.description, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setForm({ ...form, description: event.target.value }) }, placeholder: t('botDescription'), 'aria-label': t('botDescription') }),
        h('select', { value: form.visibility, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setForm({ ...form, visibility: event.target.value }) }, className: styles.select, 'aria-label': t('botVisibility') }, ['PRIVATE', 'CHANNEL', 'PUBLIC'].map(value => h('option', { key: value, value }, t(botVisibilityKeys[value] ?? 'botVisibility_PRIVATE')))),
        h('fieldset', { className: styles.capabilities }, h('legend', null, t('botCapabilities')), capabilities.map(capability => h('label', { key: capability }, h('input', { type: 'checkbox', checked: form.capabilities.includes(capability), onChange: (event: ChangeEvent<HTMLInputElement>) =>{  setForm({ ...form, capabilities: event.target.checked ? [...form.capabilities, capability] : form.capabilities.filter(item => item !== capability) }) } }), t(capabilityKeys[capability] ?? 'capability_chat.draft')))),
        h(Button, { type: 'submit', disabled: busy }, t('createBot')))),
    h('section', { className: styles.card },
      h('div', { className: styles.cardHead }, h('h2', null, t('myBots')), h('span', { className: styles.muted }, bots.length)),
      bots.map(bot => h('article', { key: bot.id, className: styles.botItem },
        h('div', null, h('strong', null, bot.name), h('p', { className: styles.muted }, bot.description || t('noDescription')), h('div', { className: styles.meta }, t(botVisibilityKeys[bot.visibility] ?? 'botVisibility_PRIVATE'), bot.installed ? ` · ${t('installed')}` : '')),
        h('div', { className: styles.actions }, h(Button, { size: 'sm', onClick: () =>{  chat(bot) } }, t('botChat')), h(Button, { size: 'sm', variant: 'outline', onClick: () =>{  grant(bot) } }, t('grant')), h(Button, { size: 'sm', variant: 'outline', onClick: () => void run(() => call(request, 'bot-revoke', { botId: bot.id })) }, t('revoke')))))),
    h('section', { className: styles.card },
      h('h2', null, t('installBot')),
      h('form', { className: styles.form, onSubmit: (event: SyntheticEvent<HTMLFormElement>) => { event.preventDefault(); void run(() => call(request, 'bot-install', install)) } },
        h('textarea', { value: install.manifest, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setInstall({ ...install, manifest: event.target.value }) }, placeholder: t('manifestJson'), 'aria-label': t('manifestJson'), rows: 5, className: styles.textarea }),
        h(Input, { value: install.publicKey, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setInstall({ ...install, publicKey: event.target.value }) }, placeholder: t('botPublicKey'), 'aria-label': t('botPublicKey') }),
        h(Input, { value: install.signature, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>{  setInstall({ ...install, signature: event.target.value }) }, placeholder: t('botSignature'), 'aria-label': t('botSignature') }),
        h(Button, { type: 'submit', disabled: busy }, t('verifyAndInstall')))),
    h('section', { className: styles.card },
      h('div', { className: styles.cardHead }, h('h2', null, t('auditLog')), h(Tag, null, t('appendOnly'))),
      actions.length ? h('div', { className: styles.actionList }, actions.map(action => h('div', { key: action.id, className: styles.actionItem }, h('strong', null, action.action), h('span', { className: styles.meta }, action.status, ' · ', action.target, ' · ', formatTime(action.created_at)), action.status === 'PENDING' ? h(Button, { size: 'sm', onClick: () => void run(() => call(request, 'bot-action-decide', { actionId: action.id, approve: true })) }, t('approve')) : null))) : h(Empty, null, t('emptyActions'))),
    h(ErrorNotice, { message: error }))
}
