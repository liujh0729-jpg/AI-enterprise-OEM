import { useCallback, useEffect, useState, type ReactElement } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS } from './locales.ts'
import type { EnvoyResult, ExportBundle, ImportResult, InviteResult, PacksResult, PublishResult, RealmExpedition, RealmStatus, RemoteRoomOutcome, RoomCreated, RoomJoined, ShareResult, VisitResult, WorldSearchHit } from './types.ts'
import css from './panel.module.css'

type PanelProps = PropsLocale<typeof NS>

interface ApiReply {
  result?: unknown
  error?: string
  code?: string
}

async function request(action?: string, input: Record<string, unknown> = {}): Promise<unknown> {
  const init: RequestInit = { method: action ? 'POST' : 'GET', credentials: 'same-origin' }
  if (action) {
    init.headers = { 'content-type': 'application/json' }
    init.body = JSON.stringify({ action, ...input })
  }
  const response = await fetch('/api/awbotdsh/secret-realm', init)
  const reply = await response.json() as ApiReply
  if (!response.ok) throw new Error(reply.error || reply.code || `HTTP ${response.status}`)
  return reply.result
}

/**
 * 秘境奇遇主面板。
 * @param props - 本地化属性。
 * @returns 面板元素。
 */
export function RealmPanel({ t }: PanelProps): ReactElement {
  const [status, setStatus] = useState<RealmStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [invite, setInvite] = useState<InviteResult | null>(null)
  const [inviteBusy, setInviteBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [visitCode, setVisitCode] = useState('')
  const [visitBusy, setVisitBusy] = useState(false)
  const [visit, setVisit] = useState<VisitResult | null>(null)
  const [publishBusy, setPublishBusy] = useState(false)
  const [publishResult, setPublishResult] = useState<PublishResult | null>(null)
  const [searchKeyword, setSearchKeyword] = useState('')
  const [searchBusy, setSearchBusy] = useState(false)
  const [worlds, setWorlds] = useState<WorldSearchHit[] | null>(null)
  const [shareBusy, setShareBusy] = useState(false)
  const [shareResult, setShareResult] = useState<ShareResult | null>(null)
  const [packsBusy, setPacksBusy] = useState(false)
  const [packsResult, setPacksResult] = useState<PacksResult | null>(null)
  const [exportBundle, setExportBundle] = useState<ExportBundle | null>(null)
  const [importText, setImportText] = useState('')
  const [dataBusy, setDataBusy] = useState(false)
  const [importResult, setImportResult] = useState<ImportResult | null>(null)
  const [envoyCharacter, setEnvoyCharacter] = useState('')
  const [envoyCode, setEnvoyCode] = useState('')
  const [envoyMessage, setEnvoyMessage] = useState('')
  const [envoyGift, setEnvoyGift] = useState('')
  const [envoyBusy, setEnvoyBusy] = useState(false)
  const [envoyResult, setEnvoyResult] = useState<EnvoyResult | null>(null)
  const [roomMode, setRoomMode] = useState<'host' | 'guest' | null>(null)
  const [roomId, setRoomId] = useState('')
  const [roomCode, setRoomCode] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [roomState, setRoomState] = useState<RealmExpedition | null>(null)
  const [roomBusy, setRoomBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [activeTab, setActiveTab] = useState<'home' | 'adventure' | 'social' | 'room' | 'settings'>('home')
  const [pendingFriend, setPendingFriend] = useState('')

  const load = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError('')
    try {
      setStatus(await request() as RealmStatus)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    try {
      const raw = localStorage.getItem('awbotdsh.secret-realm.room')
      if (!raw) return
      const saved = JSON.parse(raw) as { roomId?: unknown; mode?: unknown }
      if (typeof saved.roomId !== 'string' || (saved.mode !== 'host' && saved.mode !== 'guest')) return
      setRoomId(saved.roomId)
      setRoomMode(saved.mode)
      void request(saved.mode === 'host' ? 'room-state' : 'room-remote-state', { roomId: saved.roomId })
        .then((value) =>{  setRoomState(value as RealmExpedition) })
        .catch(() => undefined)
    } catch {
      // 本地房间记录损坏时忽略，不阻断面板。
    }
  }, [])

  const act = useCallback(async (action: string, input: Record<string, unknown> = {}): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await request(action, input)
      setStatus(await request() as RealmStatus)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [])

  const createInvite = useCallback(async (): Promise<void> => {
    setInviteBusy(true)
    setError('')
    try {
      setInvite(await request('invite-create') as InviteResult)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setInviteBusy(false)
    }
  }, [])

  const copyInvite = useCallback(async (): Promise<void> => {
    if (!invite) return
    try {
      await navigator.clipboard.writeText(invite.code)
      setCopied(true)
      setTimeout(() =>{  setCopied(false) }, 1500)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [invite])

  const doVisit = useCallback(async (): Promise<void> => {
    if (!visitCode.trim()) return
    setVisitBusy(true)
    setError('')
    try {
      setVisit(await request('visit', { code: visitCode.trim() }) as VisitResult)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setVisitBusy(false)
    }
  }, [visitCode])

  const publishRealm = useCallback(async (): Promise<void> => {
    setPublishBusy(true)
    setError('')
    try {
      setPublishResult(await request('world-publish') as PublishResult)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPublishBusy(false)
    }
  }, [])

  const shareToday = useCallback(async (): Promise<void> => {
    setShareBusy(true)
    setError('')
    try {
      setShareResult(await request('world-share') as ShareResult)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setShareBusy(false)
    }
  }, [])

  const syncPacks = useCallback(async (): Promise<void> => {
    setPacksBusy(true)
    setError('')
    try {
      setPacksResult(await request('packs-sync') as PacksResult)
      setStatus(await request() as RealmStatus)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPacksBusy(false)
    }
  }, [])

  const sendEnvoy = useCallback(async (): Promise<void> => {
    const characterId = envoyCharacter || status?.characters?.[0]?.id || ''
    if (!characterId || !envoyCode.trim()) return
    setEnvoyBusy(true)
    setError('')
    try {
      setEnvoyResult(await request('envoy-send', {
        characterId, code: envoyCode.trim(), message: envoyMessage.trim(), gift: envoyGift.trim(),
      }) as EnvoyResult)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setEnvoyBusy(false)
    }
  }, [envoyCharacter, envoyCode, envoyGift, envoyMessage, status])

  const createRoom = useCallback(async (): Promise<void> => {
    setRoomBusy(true)
    setError('')
    try {
      const created = await request('room-create') as RoomCreated
      setRoomMode('host')
      setRoomId(created.roomId)
      setRoomCode(created.code)
      setRoomState(created.state)
      localStorage.setItem('awbotdsh.secret-realm.room', JSON.stringify({ roomId: created.roomId, mode: 'host' }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRoomBusy(false)
    }
  }, [])

  const joinRoom = useCallback(async (): Promise<void> => {
    if (!joinCode.trim()) return
    setRoomBusy(true)
    setError('')
    try {
      const joined = await request('room-join', { code: joinCode.trim() }) as RoomJoined
      setRoomMode('guest')
      setRoomId(joined.roomId)
      setRoomState(joined.state)
      localStorage.setItem('awbotdsh.secret-realm.room', JSON.stringify({ roomId: joined.roomId, mode: 'guest' }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRoomBusy(false)
    }
  }, [joinCode])

  const applyRemoteOutcome = useCallback((outcome: RemoteRoomOutcome): void => {
    if (outcome.migrated && outcome.room) {
      setRoomMode('host')
      setRoomId(outcome.room.roomId)
      setRoomCode(outcome.room.code)
      setRoomState(outcome.state)
      setNotice(t('migrated'))
      localStorage.setItem('awbotdsh.secret-realm.room', JSON.stringify({ roomId: outcome.room.roomId, mode: 'host' }))
      return
    }
    setRoomState(outcome.state)
  }, [t])

  const roomAct = useCallback(async (choiceId: string): Promise<void> => {
    if (!roomId) return
    setRoomBusy(true)
    setError('')
    try {
      if (roomMode === 'host') setRoomState(await request('room-act', { roomId, choiceId }) as RealmExpedition)
      else applyRemoteOutcome(await request('room-remote-act', { roomId, choiceId }) as RemoteRoomOutcome)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRoomBusy(false)
    }
  }, [applyRemoteOutcome, roomId, roomMode])

  const refreshRoom = useCallback(async (): Promise<void> => {
    if (!roomId || !roomMode) return
    setRoomBusy(true)
    setError('')
    try {
      if (roomMode === 'host') setRoomState(await request('room-state', { roomId }) as RealmExpedition)
      else applyRemoteOutcome(await request('room-remote-state', { roomId }) as RemoteRoomOutcome)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRoomBusy(false)
    }
  }, [applyRemoteOutcome, roomId, roomMode])

  const doExport = useCallback(async (): Promise<void> => {
    setDataBusy(true)
    setError('')
    try {
      setExportBundle(await request('data-export') as ExportBundle)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setDataBusy(false)
    }
  }, [])

  const doImport = useCallback(async (): Promise<void> => {
    if (!importText.trim()) return
    setDataBusy(true)
    setError('')
    try {
      let parsed: unknown
      try { parsed = JSON.parse(importText) } catch { throw new Error('导入内容不是合法 JSON') }
      setImportResult(await request('data-import', { data: parsed }) as ImportResult)
      setStatus(await request() as RealmStatus)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setDataBusy(false)
    }
  }, [importText])

  const takeoverRoom = useCallback(async (): Promise<void> => {
    if (!roomId) return
    setRoomBusy(true)
    setError('')
    try {
      const created = await request('room-takeover', { roomId }) as RoomCreated
      setRoomMode('host')
      setRoomId(created.roomId)
      setRoomCode(created.code)
      setRoomState(created.state)
      localStorage.setItem('awbotdsh.secret-realm.room', JSON.stringify({ roomId: created.roomId, mode: 'host' }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRoomBusy(false)
    }
  }, [roomId])

  const doSearch = useCallback(async (): Promise<void> => {
    if (!searchKeyword.trim()) return
    setSearchBusy(true)
    setError('')
    try {
      setWorlds(await request('world-search', { keyword: searchKeyword.trim() }) as WorldSearchHit[])
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSearchBusy(false)
    }
  }, [searchKeyword])

  if (loading && !status) {
    return (
      <section className={css.root} aria-busy="true">
        <div className={css.skeletonHeader} />
        <div className={css.skeletonGrid}>
          <div className={css.skeletonCard} />
          <div className={css.skeletonCard} />
          <div className={css.skeletonCard} />
        </div>
        <p className={css.muted}>{t('loading')}</p>
      </section>
    )
  }

  if (status && !status.ok) {
    // 生态服务确实缺失：仍然渲染完整面板骨架（只读），让用户看见洞府有哪些分区，
    // 而不是一整页只有提示块；所有动作按钮禁用，联网操作依赖的生态就绪后才能用。
    const problem = status.dependency.state === 'blocked' ? status.dependency.problem : null
    return (
      <section className={css.root}>
        <header className={css.hero}>
          <h1>{t('title')}</h1>
          <p>{t('subtitle')}</p>
        </header>
        <div className={css.blocked} role="alert">
          <strong>{t('blocked')}</strong>
          <p>{problem?.message ?? t('blockedHint')}</p>
          {problem && problem.missing.length > 0 ? <p className={css.muted}>{t('missing', { items: problem.missing.join('、') })}</p> : null}
        </div>
        <nav className={css.tabs} role="tablist" aria-label={t('title')}>
          {[
            { id: 'home', label: t('tabHome') },
            { id: 'adventure', label: t('tabAdventure') },
            { id: 'social', label: t('tabSocial') },
            { id: 'room', label: t('tabRoom') },
            { id: 'settings', label: t('tabSettings') },
          ].map(tab => (
            <button key={tab.id} type="button" role="tab" aria-selected={false} aria-disabled="true" disabled className={css.tab}>
              {tab.label}
            </button>
          ))}
        </nav>
        <div role="tabpanel" className={css.tabPanel}>
          <article className={css.card}>
            <h2>{t('player')}</h2>
            <p className={css.muted}>{t('blockedHint')}</p>
          </article>
        </div>
      </section>
    )
  }

  const dependencyWarnings = status?.dependency.state === 'ready' ? status.dependency.warnings ?? [] : []

  const day = status?.day
  const player = status?.player
  const expedition = status?.activeExpedition
  const currentNode = expedition && expedition.status === 'active' ? expedition.nodes[expedition.index] : null
  const roomNode = roomState && roomState.status === 'active' ? roomState.nodes[roomState.index] : null
  const tabs = [
    { id: 'home' as const, label: t('tabHome'), badge: undefined },
    { id: 'adventure' as const, label: t('tabAdventure'), badge: expedition ? (expedition.status === 'active' ? `${expedition.index + 1}/${expedition.nodes.length}` : '●') : undefined },
    { id: 'social' as const, label: t('tabSocial'), badge: status?.outbox ? String(status.outbox) : undefined },
    { id: 'room' as const, label: t('tabRoom'), badge: roomState ? (roomMode === 'host' ? t('roomHost') : t('roomGuest')) : undefined },
    { id: 'settings' as const, label: t('tabSettings'), badge: undefined },
  ]

  return (
    <section className={css.root}>
      <header className={css.hero}>
        <div>
          <div className={css.titleRow}>
            <h1>{t('title')}</h1>
            <span className={css.statusPill}>{t('connected')}</span>
          </div>
          <p>{t('subtitle')}</p>
        </div>
        <div className={css.actions}>
          <button type="button" className={css.button} disabled={busy} onClick={() => void act('next-day')}>{t('nextDay')}</button>
          <button type="button" className={css.primary} disabled={busy || !player || player.spirit <= 0} onClick={() => void act('expedition-start')}>{t('start')}</button>
        </div>
      </header>

      {error ? (
        <div className={css.error} role="alert">
          <span>{t('error', { message: error })}</span>
          <button type="button" className={css.close} aria-label={t('dismiss')} onClick={() =>{  setError('') }}>×</button>
        </div>
      ) : null}
      {notice ? (
        <div className={css.notice} role="status">
          <span>{notice}</span>
          <button type="button" className={css.close} aria-label={t('dismiss')} onClick={() =>{  setNotice('') }}>×</button>
        </div>
      ) : null}
      {dependencyWarnings.map(warning => (
        <div key={warning.code + warning.message} className={css.blocked} role="status">
          <strong>{t('degraded')}</strong>
          <p>{warning.message}</p>
          {warning.missing.length > 0 ? <p className={css.muted}>{t('missing', { items: warning.missing.join('、') })}</p> : null}
        </div>
      ))}

      <nav className={css.tabs} role="tablist" aria-label={t('title')}>
        {tabs.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={activeTab === tab.id ? css.tabActive : css.tab}
            onClick={() =>{  setActiveTab(tab.id) }}
          >
            {tab.label}
            {tab.badge ? <span className={css.badge}>{tab.badge}</span> : null}
          </button>
        ))}
      </nav>

      {activeTab === 'home' && <div role="tabpanel" className={css.tabPanel}>
        <div className={css.grid}>
          <article className={css.card}>
            <h2>{t('player')}</h2>
            <p className={css.big}>{player?.name ?? '-'}</p>
            <p className={css.muted}>{t('realm')}：{player?.realm ?? '-'}</p>
            <p>{t('spirit')}：{player?.spirit ?? 0}　{t('stones')}：{player?.stones ?? 0}</p>
            <p className={css.muted}>{t('aiUsage', { calls: status?.ai?.calls ?? 0, tokens: status?.ai?.tokens ?? 0 })}</p>
          </article>

          <article className={css.card}>
            <h2>{day ? t('day', { day: day.day }) : t('day', { day: 1 })}</h2>
            <p>{day ? `${t('season', { season: day.season })} · ${t('phase', { phase: day.phase })}` : '-'}</p>
            <p className={css.muted}>{day ? t('weather', { weather: day.weather }) : ''}</p>
            <p className={css.muted}>{day ? t('omen', { omen: day.omen }) : ''}</p>
          </article>

          <article className={css.card}>
            <h2>{t('characters')}</h2>
            <div className={css.chips}>
              {(status?.characters ?? []).map(character => (
                <span key={character.id} className={css.chip}>{character.name}<small>{character.mood}</small></span>
              ))}
            </div>
          </article>
        </div>

        <article className={css.card}>
          <h2>{t('todayRecap')}</h2>
          <p>{day?.recap || t('noRecap')}</p>
          <div className={css.actions}>
            <button type="button" className={css.button} disabled={shareBusy} onClick={() => void shareToday()}>{t('shareToday')}</button>
          </div>
          {shareResult ? <p className={css.muted}>{t('shared', { title: shareResult.title })}</p> : null}
          {!expedition ? (
            <div className={css.onboarding}>
              <h3>{t('startHere')}</h3>
              <p>{t('startHint')}</p>
              <button type="button" className={css.primary} disabled={busy || !player || player.spirit <= 0} onClick={() => void act('expedition-start')}>{t('start')}</button>
            </div>
          ) : null}
        </article>
      </div>}

      {activeTab === 'adventure' && <div role="tabpanel" className={css.tabPanel}>
        <article className={css.card}>
          <div className={css.cardHead}>
            <h2>{t('expedition')}</h2>
            {expedition ? <span className={css.tag}>{expedition.status === 'active' ? t('active', { index: expedition.index + 1, total: expedition.nodes.length }) : expedition.status === 'won' ? t('won') : t('failed')}</span> : null}
          </div>
          {!expedition ? <p className={css.muted}>{t('noExpedition')}</p> : (
            <>
              <p className={css.muted}>{t('hp')}：{expedition.hp}　{t('spirit')}：{expedition.spirit}</p>
              {expedition.narration ? <p className={css.narration}>{expedition.narration}</p> : null}
              {currentNode ? (
                <div className={css.node}>
                  <h3>{currentNode.title}</h3>
                  <p>{currentNode.description}</p>
                  <div className={css.actions}>
                    {currentNode.choices.map(choice => (
                      <button
                        key={choice.id}
                        type="button"
                        className={css.choice}
                        disabled={busy}
                        onClick={() => void act('expedition-choice', { expeditionId: expedition.id, choiceId: choice.id })}
                      >
                        <span>{choice.label}</span>
                        <small>风险 {choice.risk}</small>
                      </button>
                    ))}
                  </div>
                </div>
              ) : <p className={css.result}>{expedition.status === 'won' ? t('won') : t('failed')}</p>}
              <h3 className={css.subhead}>{t('log')}</h3>
              <ol className={css.log}>
                {expedition.log.slice(-6).map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
              </ol>
            </>
          )}
          <p className={css.help}>{t('help')}</p>
        </article>
      </div>}

      {activeTab === 'settings' && <div role="tabpanel" className={css.tabPanel}>
        <article className={css.card}>
          <h2>{t('dataTitle')}</h2>
          <div className={css.actions}>
            <button type="button" className={css.button} disabled={dataBusy} onClick={() => void doExport()}>{t('dataExport')}</button>
          </div>
          {exportBundle ? <textarea className={css.code} readOnly rows={6} value={JSON.stringify(exportBundle, null, 2)} /> : null}
          <textarea className={css.code} rows={4} value={importText} placeholder={t('dataImportPlaceholder')} onChange={(event) =>{  setImportText(event.target.value) }} />
          <div className={css.actions}>
            <button type="button" className={css.button} disabled={dataBusy || !importText.trim()} onClick={() => void doImport()}>{t('dataImport')}</button>
          </div>
          {importResult ? <p className={css.muted}>{t('dataImported', { characters: importResult.characters, friends: importResult.friends })}</p> : null}
        </article>

        <article className={css.card}>
          <h2>{t('syncPacks')}</h2>
          <div className={css.actions}>
            <button type="button" className={css.button} disabled={packsBusy} onClick={() => void syncPacks()}>{t('syncPacks')}</button>
          </div>
          {packsResult ? <p className={css.muted}>{t('packsSynced', { packs: packsResult.packs.length, imported: packsResult.imported })}</p> : null}
          <p className={css.help}>{t('settingsHint')}</p>
        </article>
      </div>}

      {activeTab === 'social' && <div role="tabpanel" className={css.tabPanel}>
        <article className={css.card}>
          <h2>{t('social')}</h2>
          <div className={css.actions}>
            <button type="button" className={css.button} disabled={inviteBusy} onClick={() => void createInvite()}>{t('createInvite')}</button>
          </div>
          {invite ? (
            <div className={css.inviteBox}>
              <textarea className={css.code} readOnly value={invite.code} rows={3} />
              <div className={css.actions}>
                <button type="button" className={css.button} onClick={() => void copyInvite()}>{copied ? t('copied') : t('copy')}</button>
                <span className={css.muted}>{t('inviteExpires', { time: new Date(invite.expiresAt).toLocaleTimeString() })}</span>
              </div>
            </div>
          ) : null}
          <p className={css.help}>{t('inviteHint')}</p>
          <div className={css.actions}>
            <button type="button" className={css.button} disabled={publishBusy} onClick={() => void publishRealm()}>{t('publishWorld')}</button>
          </div>
          {publishResult ? <p className={css.muted}>{t('published', { worldId: publishResult.worldId, version: publishResult.version })}</p> : null}
          <div className={css.actions}>
            <input
              className={css.input}
              value={searchKeyword}
              placeholder={t('searchPlaceholder')}
              onChange={(event) =>{  setSearchKeyword(event.target.value) }}
            />
            <button type="button" className={css.button} disabled={searchBusy || !searchKeyword.trim()} onClick={() => void doSearch()}>{t('search')}</button>
          </div>
          {worlds ? (worlds.length > 0 ? (
            <ul className={css.worldList}>
              {worlds.map(world => <li key={world.worldId}>{t('worldEntry', { name: world.name, endpoint: world.endpoint })}</li>)}
            </ul>
          ) : <p className={css.muted}>{t('noWorlds')}</p>) : null}
          <textarea
            className={css.code}
            rows={3}
            value={visitCode}
            placeholder={t('visitPlaceholder')}
            onChange={(event) =>{  setVisitCode(event.target.value) }}
          />
          <div className={css.actions}>
            <button type="button" className={css.primary} disabled={visitBusy || !visitCode.trim()} onClick={() => void doVisit()}>{t('visit')}</button>
          </div>
          <p className={css.help}>{t('visitHint')}</p>
          <div className={css.envoyBox}>
            <h3>{t('envoyTitle')}</h3>
            <select className={css.input} value={envoyCharacter || status?.characters?.[0]?.id || ''} onChange={(event) =>{  setEnvoyCharacter(event.target.value) }}>
              {(status?.characters ?? []).map(character => <option key={character.id} value={character.id}>{character.name}</option>)}
            </select>
            <input className={css.input} value={envoyCode} placeholder={t('visitPlaceholder')} onChange={(event) =>{  setEnvoyCode(event.target.value) }} />
            <input className={css.input} value={envoyMessage} placeholder={t('envoyMessage')} onChange={(event) =>{  setEnvoyMessage(event.target.value) }} />
            <input className={css.input} value={envoyGift} placeholder={t('envoyGift')} onChange={(event) =>{  setEnvoyGift(event.target.value) }} />
            <div className={css.actions}>
              <button type="button" className={css.primary} disabled={envoyBusy || !envoyCode.trim()} onClick={() => void sendEnvoy()}>{t('envoySend')}</button>
            </div>
            {envoyResult ? (
              <div>
                <h3 className={css.subhead}>{t('envoyResult')}</h3>
                <p className={css.narration}>{envoyResult.receipt.travelogue}</p>
              </div>
            ) : null}
          </div>
          {status?.friends?.length ? (
            <div className={css.roomBox}>
              <h3>{t('friendsTitle')}</h3>
              <ul className={css.worldList}>
                {status.friends.map(friend => (
                  <li key={friend.realmId}>
                    {friend.name} · {friend.endpoint}
                    {pendingFriend === friend.realmId ? (
                      <>
                        <button type="button" className={css.button} disabled={busy} onClick={() => { setPendingFriend(''); void act('friend-remove', { realmId: friend.realmId }) }}>{t('confirmRemove')}</button>
                        <button type="button" className={css.button} onClick={() =>{  setPendingFriend('') }}>{t('cancel')}</button>
                      </>
                    ) : (
                      <button type="button" className={css.button} onClick={() =>{  setPendingFriend(friend.realmId) }}>{t('removeFriend')}</button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : <p className={css.muted}>{t('friendsEmpty')}</p>}
          {status?.outbox ? (
            <p className={css.muted}>
              {t('outboxPending', { count: status.outbox })}
              <button type="button" className={css.button} disabled={busy} onClick={() => void act('outbox-retry')}>{t('retryOutbox')}</button>
            </p>
          ) : null}
          {visit ? (
            <div className={css.visitBox}>
              <strong>{visit.snapshot.name}</strong>
              <span className={css.muted}>{visit.snapshot.keeper}</span>
              <p>{t('remoteDay', { day: visit.snapshot.day.day, season: visit.snapshot.day.season, weather: visit.snapshot.day.weather })}</p>
              <p className={css.muted}>{t('remoteCharacters')}：{visit.snapshot.characters.map(item => item.name).join('、') || '-'}</p>
              {visit.snapshot.expedition?.narration ? <p className={css.narration}>{visit.snapshot.expedition.narration}</p> : null}
            </div>
          ) : null}
        </article>
      </div>}

      {activeTab === 'room' && <div role="tabpanel" className={css.tabPanel}>
        <article className={css.card}>
          <h2>{t('roomTitle')}</h2>
          <div className={css.actions}>
            <button type="button" className={css.button} disabled={roomBusy} onClick={() => void createRoom()}>{t('createRoom')}</button>
          </div>
          {roomCode ? <textarea className={css.code} readOnly rows={2} value={roomCode} /> : null}
          {roomCode ? <p className={css.help}>{t('roomCodeHint')}</p> : null}
          <div className={css.actions}>
            <input className={css.input} value={joinCode} placeholder={t('visitPlaceholder')} onChange={(event) =>{  setJoinCode(event.target.value) }} />
            <button type="button" className={css.button} disabled={roomBusy || !joinCode.trim()} onClick={() => void joinRoom()}>{t('joinRoom')}</button>
            {roomId ? <button type="button" className={css.button} disabled={roomBusy} onClick={() => void refreshRoom()}>{t('refreshRoom')}</button> : null}
            {roomId && roomMode === 'guest' ? <button type="button" className={css.button} disabled={roomBusy} onClick={() => void takeoverRoom()}>{t('takeoverRoom')}</button> : null}
          </div>
          {roomState ? (
            <div>
              <p className={css.muted}>{t('roomState', { index: roomState.index + 1, total: roomState.nodes.length })}</p>
              {roomState.status === 'active' && roomNode ? (
                <div className={css.node}>
                  <h3>{roomNode.title}</h3>
                  <p>{roomNode.description}</p>
                  <div className={css.actions}>
                    {roomNode.choices.map(choice => (
                      <button key={choice.id} type="button" className={css.choice} disabled={roomBusy} onClick={() => void roomAct(choice.id)}>
                        <span>{choice.label}</span>
                        <small>风险 {choice.risk}</small>
                      </button>
                    ))}
                  </div>
                </div>
              ) : <p className={css.result}>{roomState.status === 'won' ? t('won') : t('failed')}</p>}
            </div>
          ) : <p className={css.muted}>{t('startHint')}</p>}
        </article>
      </div>}
    </section>
  )
}
