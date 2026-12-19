/**
 * 秘境奇遇 Host 服务：本地存档、灵历推进与探索结算。
 * 生态依赖缺失时只保留阻塞状态，不初始化游戏数据、不启动后台任务。
 * @module @aipdd/dsh-awbotdsh-secret-realm/service
 */
import { resolveEcosystem, type EcosystemProblem, type EcosystemResolution, type EcosystemServices } from './contract.ts'
import { ecosystemAppsDir, packsDir, pluginRoot } from './settings.ts'
import { scanPacks } from './packs.ts'
import { RealmStore, type FriendRow } from './store.ts'
import { dailyEnergy, dayRecap, hashText, phaseOf, seasonOf, skyOf } from './realm/calendar.ts'
import { choosePath, createExpedition, expeditionSummary, type CharacterRef, type ExpeditionState } from './realm/engine.ts'
import { dayPrompt, nodePrompt, type Narrator } from './realm/narrator.ts'
import { decodeInvite, encodeInvite, endpointOf, isPublicEndpoint, realmIdOf, type InvitePayload } from './net/invite.ts'
import { envoyOf, receiptOf, type EnvoyPayload, type EnvoyReceipt } from './net/envoy.ts'
import { decodeRoomInvite, encodeRoomInvite, roomJoinOf, type RoomJoinResult } from './net/rooms.ts'
import { randomUUID } from 'node:crypto'

export interface RealmStatus {
  ok: boolean
  /**
   * 生态依赖状态。`ready` 时可能带 `warnings`（契约版本较低或缺能力）：
   * 页面照常可用，只有依赖缺失能力的联网子功能会失败并给出可见错误。
   */
  dependency: { state: 'ready'; warnings?: EcosystemProblem[] } | { state: 'blocked'; problem: EcosystemProblem }
  player?: {
    name: string
    realm: string
    spirit: number
    stones: number
  }
  day?: {
    day: number
    season: string
    phase: string
    weather: string
    omen: string
    actionsUsed: number
    recap: string
  }
  characters?: Array<{ id: string; name: string; mood: string }>
  activeExpedition?: ExpeditionState | null
  ai?: { calls: number; tokens: number }
  friends?: FriendRow[]
  outbox?: number
}

export interface InviteResult {
  code: string
  realmId: string
  endpoint: string
  expiresAt: number
}

export interface PublicSnapshot {
  v: 1
  realmId: string
  name: string
  keeper: string
  day: { day: number; season: string; phase: string; weather: string; omen: string }
  characters: Array<{ name: string; mood: string }>
  expedition: { status: string; index: number; total: number; narration?: string } | null
  generatedAt: number
}

export interface VisitResult {
  remote: InvitePayload
  snapshot: PublicSnapshot
}

export interface PublishResult {
  published: boolean
  worldId: string
  endpoint: string
  version: number
  recordKey: string
}

export interface WorldSearchHit {
  worldId: string
  name: string
  endpoint: string
  visibility: string
  publisher: string
  expiresAt: number
  matched: number
}

export interface ShareResult {
  channelId: string
  contentId: string
  title: string
}

export interface ExportBundle {
  schema: 1
  exportedAt: number
  player: { name: string; realm: string }
  characters: Array<{ id: string; name: string; personaJson: string }>
  friends: Array<{ realmId: string; peerId: string; name: string; endpoint: string }>
}

export interface ImportResult {
  characters: number
  friends: number
}

export interface PacksResult {
  packs: Array<{ id: string; name: string; version: string; characters: number }>
  imported: number
  /** 读取时容忍了未知 schema 的内容包提示；空数组表示全部完全兼容。 */
  warnings: string[]
}

export interface EnvoyResult {
  remote: InvitePayload
  envoy: EnvoyPayload
  receipt: EnvoyReceipt
}

export interface RoomCreated {
  roomId: string
  code: string
  state: ExpeditionState
}

export interface RoomJoined {
  roomId: string
  seat: number
  state: ExpeditionState
}

export interface RemoteRoomOutcome {
  state: ExpeditionState
  migrated: boolean
  room?: RoomCreated
}

interface HostRoom {
  roomId: string
  state: ExpeditionState
  sessions: Map<string, { joinedAt: number }>
  createdAt: number
}

interface RemoteRoom {
  roomId: string
  endpoint: string
  token: string
  state: ExpeditionState
}

export interface ServiceLogger {
  info(message: string): void
  warn(message: string): void
}

export interface ServiceContext {
  get(name: string): unknown
  logger: ServiceLogger
  narrator?: Narrator
}

export class RealmService {
  private store: RealmStore | null = null
  private resolution: EcosystemResolution | null = null
  private readonly hostRooms = new Map<string, HostRoom>()
  private readonly remoteRooms = new Map<string, RemoteRoom>()

  constructor(
    private readonly ctx: ServiceContext,
    initial?: EcosystemResolution,
  ) {
    if (initial) {
      this.resolution = initial
      if (initial.ok) this.store = new RealmStore(`${pluginRoot()}/realm.sqlite`)
    }
  }

  get dependencyProblem(): EcosystemProblem | null {
    const current = this.current()
    return current.ok ? null : current.problem
  }

  /** 非致命依赖提示（版本较低或缺能力）；服务齐备时为空数组。 */
  get dependencyWarnings(): readonly EcosystemProblem[] {
    const current = this.current()
    return current.ok ? current.warnings : []
  }

  /** 每次进入游戏操作时重新解析；生态后加载时无需重启即可恢复。 */
  private current(): EcosystemResolution {
    if (this.resolution?.ok) return this.resolution
    const next = resolveEcosystem(this.ctx)
    this.resolution = next
    if (next.ok && !this.store) this.store = new RealmStore(`${pluginRoot()}/realm.sqlite`)
    return next
  }

  status(): Promise<RealmStatus> {
    const current = this.current()
    if (!current.ok) {
      return Promise.resolve({ ok: false, dependency: { state: 'blocked', problem: current.problem } })
    }
    return this.readyStatus()
  }

  private async readyStatus(): Promise<RealmStatus> {
    const store = this.requireStore()
    const [player, day, characters, expeditions, friends, outbox] = await Promise.all([
      store.player(),
      store.day(),
      store.characters(),
      store.listExpeditions(1),
      store.listFriends(),
      store.outboxCount(),
    ])
    const latest = expeditions[0]
    const ai = await store.aiToday(day.day)
    return {
      ok: true,
      dependency: { state: 'ready', warnings: [...this.dependencyWarnings] },
      player: { name: player.name, realm: player.realm, spirit: player.spirit, stones: player.stones },
      day: {
        day: day.day,
        season: day.season,
        phase: day.phase,
        weather: day.weather,
        omen: day.omen,
        actionsUsed: day.actions_used,
        recap: day.recap,
      },
      characters: characters.map(item => ({ id: item.id, name: item.name, mood: item.mood })),
      activeExpedition: latest ? await store.getExpedition(latest.id) : null,
      ai,
      friends,
      outbox,
    }
  }

  async nextDay(): Promise<RealmStatus> {
    const store = this.requireStore()
    const current = await store.day()
    const nextDay = current.day + 1
    const sky = skyOf(nextDay)
    const fallback = dayRecap(current.day, { weather: current.weather, omen: current.omen, seed: hashText(`${current.day}`) }, current.actions_used)
    const [player, characters] = await Promise.all([store.player(), store.characters()])
    const narrated = await this.narrate('day', dayPrompt({
      day: nextDay,
      season: seasonOf(nextDay),
      phase: '晨',
      weather: sky.weather,
      omen: sky.omen,
      player: player.name,
      realm: player.realm,
      spirit: dailyEnergy(nextDay),
      characters: characters.map(item => item.name),
    }), nextDay)
    await store.advanceDay(nextDay, narrated ?? fallback)
    this.ctx.logger.info(`秘境奇遇：灵历推进到第 ${nextDay} 日（${sky.weather}）`)
    return this.readyStatus()
  }

  async startExpedition(): Promise<ExpeditionState> {
    const store = this.requireStore()
    const day = await store.day()
    const player = await store.player()
    if (player.spirit <= 0) throw new RealmError('SPIRIT_EMPTY', '今日灵息已尽：先闭关进入下一日')
    const characters = await store.characters()
    const refs: CharacterRef[] = characters.map(item => ({ id: item.id, name: item.name }))
    const state = createExpedition(hashText(`${day.day}:${Date.now()}`), day.day, refs)
    const actionsUsed = day.actions_used + 1
    await store.spendSpirit(1)
    await store.markAction(day.day, actionsUsed, phaseOf(actionsUsed))
    const first = state.nodes[0]
    const narrated = first ? await this.narrate('expedition-start', nodePrompt(state, first), day.day) : null
    const withNarration: ExpeditionState = narrated ? { ...state, narration: narrated, log: [...state.log, narrated] } : state
    await store.saveExpedition(withNarration)
    return withNarration
  }

  async choose(expeditionId: string, choiceId: string, characterId?: string): Promise<ExpeditionState> {
    const store = this.requireStore()
    const state = await store.getExpedition(expeditionId)
    if (!state) throw new RealmError('EXPEDITION_NOT_FOUND', `探索不存在：${expeditionId}`)
    if (state.status !== 'active') return state
    const characters = await store.characters()
    const refs: CharacterRef[] = characters.map(item => ({ id: item.id, name: item.name }))
    const next = choosePath(state, choiceId, characterId, refs)
    await store.saveExpedition(next)
    return next
  }

  async expedition(expeditionId: string): Promise<ExpeditionState> {
    const store = this.requireStore()
    const state = await store.getExpedition(expeditionId)
    if (!state) throw new RealmError('EXPEDITION_NOT_FOUND', `探索不存在：${expeditionId}`)
    return state
  }

  summary(state: ExpeditionState): string {
    return expeditionSummary(state)
  }

  private services(): EcosystemServices {
    const current = this.current()
    if (!current.ok) throw new RealmError(current.problem.code, current.problem.message)
    return current.services
  }

  /** 联网消费准入：由生态按公网模式判定，存储与路由达标即可。 */
  private async requireOnline(): Promise<EcosystemServices> {
    const services = this.services()
    try {
      await services.reciprocity.requirePublic('app')
      return services
    } catch (error) {
      throw new RealmError('RECIPROCITY_REQUIRED', error instanceof Error ? error.message : 'P2P 网络尚未开通：请先在智慧生态设置里开通')
    }
  }

  /** 生成邀请码：先开放洞府，再签发一次性 invite 票据。 */
  async invite(): Promise<InviteResult> {
    await this.requireOnline()
    const services = this.services()
    const store = this.requireStore()
    const node = services.p2p.node()
    if (!node) throw new RealmError('WORLD_CLOSED', 'P2P 尚未启动：请先在智慧生态设置里开通网络')
    try {
      await services.world.open()
    } catch (error) {
      throw new RealmError('WORLD_CLOSED', `洞府未能开放：${error instanceof Error ? error.message : String(error)}`)
    }
    const status = await services.world.diagnose()
    const endpoint = endpointOf(status)
    if (!endpoint || !isPublicEndpoint(endpoint)) {
      throw new RealmError('WORLD_CLOSED', '未检测到公网可达地址：请先完成 IPv6/端口诊断并开放洞府')
    }
    const player = await store.player()
    const realmId = realmIdOf(node.peerId)
    const ttlSec = 3600
    const expiresAt = Date.now() + ttlSec * 1000
    const ticket = services.tickets.issue('invite', realmId, ttlSec)
    return {
      code: encodeInvite({ v: 1, realmId, peerId: node.peerId, name: player.realm, endpoint, ticket, expiresAt }),
      realmId,
      endpoint,
      expiresAt,
    }
  }

  /** 发布洞府到世界目录：先开放洞府，再写自签 world 记录与名称索引。 */
  async publishRealm(): Promise<PublishResult> {
    await this.requireOnline()
    const services = this.services()
    const store = this.requireStore()
    const node = services.p2p.node()
    if (!node) throw new RealmError('WORLD_CLOSED', 'P2P 尚未启动：请先在智慧生态设置里开通网络')
    try {
      await services.world.open()
    } catch (error) {
      throw new RealmError('WORLD_CLOSED', `洞府未能开放：${error instanceof Error ? error.message : String(error)}`)
    }
    const status = await services.world.diagnose()
    const endpoint = endpointOf(status)
    if (!endpoint || !isPublicEndpoint(endpoint)) {
      throw new RealmError('WORLD_CLOSED', '未检测到公网可达地址：请先完成 IPv6/端口诊断并开放洞府')
    }
    const player = await store.player()
    const worldId = realmIdOf(node.peerId)
    try {
      const result = await services.p2p.publishWorld({
        worldId,
        name: player.realm,
        endpoint,
        visibility: 'public',
        tags: ['秘境', '社交'],
        ttlMs: 10 * 60 * 1000,
        extra: { appId: 'awbotdsh-secret-realm', game: 'secret-realm' },
      })
      return { published: true, worldId, endpoint, version: result.version, recordKey: result.recordKey }
    } catch (error) {
      throw new RealmError('WORLD_CLOSED', `世界目录发布失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private async hostRoomOf(roomId: string): Promise<HostRoom> {
    const existing = this.hostRooms.get(roomId)
    if (existing) return existing
    const stored = await this.requireStore().loadRoom(roomId)
    if (!stored) throw new RealmError('ROOM_NOT_FOUND', '房间不存在或已结束')
    let parsed: unknown
    try {
      parsed = JSON.parse(stored.stateJson)
    } catch {
      throw new RealmError('ROOM_NOT_FOUND', '房间存档损坏')
    }
    const state = expeditionOf(parsed)
    if (!state) throw new RealmError('ROOM_NOT_FOUND', '房间存档损坏')
    const sessions = new Map<string, { joinedAt: number }>()
    for (const item of await this.requireStore().loadRoomSessions(roomId)) sessions.set(item.token, { joinedAt: item.joinedAt })
    const room: HostRoom = { roomId, state, sessions, createdAt: stored.createdAt }
    this.hostRooms.set(roomId, room)
    return room
  }

  private async remoteRoomOf(roomId: string): Promise<RemoteRoom> {
    const existing = this.remoteRooms.get(roomId)
    if (existing) return existing
    const stored = await this.requireStore().loadRemoteRoom(roomId)
    if (!stored) throw new RealmError('ROOM_NOT_FOUND', '尚未加入该房间')
    let parsed: unknown
    try {
      parsed = JSON.parse(stored.stateJson)
    } catch {
      throw new RealmError('ROOM_NOT_FOUND', '远端房间存档损坏')
    }
    const state = expeditionOf(parsed)
    if (!state) throw new RealmError('ROOM_NOT_FOUND', '远端房间存档损坏')
    const room: RemoteRoom = { roomId, endpoint: stored.endpoint, token: stored.token, state }
    this.remoteRooms.set(roomId, room)
    return room
  }

  /** 开一间组队秘境房，返回一次性入房码。 */
  async createRoom(): Promise<RoomCreated> {
    await this.requireOnline()
    const services = this.services()
    const store = this.requireStore()
    const node = services.p2p.node()
    if (!node) throw new RealmError('WORLD_CLOSED', 'P2P 尚未启动：请先在智慧生态设置里开通网络')
    try {
      await services.world.open()
    } catch (error) {
      throw new RealmError('WORLD_CLOSED', `洞府未能开放：${error instanceof Error ? error.message : String(error)}`)
    }
    const status = await services.world.diagnose()
    const endpoint = endpointOf(status)
    if (!endpoint || !isPublicEndpoint(endpoint)) throw new RealmError('WORLD_CLOSED', '未检测到公网可达地址')
    const [day, characters] = await Promise.all([store.day(), store.characters()])
    const state = createExpedition(hashText(`${node.peerId}:${Date.now()}`), day.day, characters.map(item => ({ id: item.id, name: item.name })))
    const roomId = `room_${randomUUID().slice(0, 8)}`
    const createdAt = Date.now()
    this.hostRooms.set(roomId, { roomId, state, sessions: new Map(), createdAt })
    await store.saveRoom(roomId, JSON.stringify(state), createdAt)
    const ttlSec = 3600
    const expiresAt = Date.now() + ttlSec * 1000
    const ticket = services.tickets.issue('room', roomId, ttlSec)
    return { roomId, code: encodeRoomInvite({ v: 1, roomId, name: `灵历第 ${day.day} 日同行`, endpoint, ticket, expiresAt }), state }
  }

  async hostRoomState(roomId: string): Promise<ExpeditionState> {
    return (await this.hostRoomOf(roomId)).state
  }

  async hostRoomAct(roomId: string, choiceId: string): Promise<ExpeditionState> {
    const room = await this.hostRoomOf(roomId)
    const characters = await this.requireStore().characters()
    room.state = choosePath(room.state, choiceId, undefined, characters.map(item => ({ id: item.id, name: item.name })))
    await this.requireStore().saveRoom(roomId, JSON.stringify(room.state), room.createdAt)
    return room.state
  }

  /** 访客加入远端房间：由本机 Host 转发，避免浏览器跨域。 */
  /** 房主离线后，访客用已缓存的远端房间状态接管并重开房。 */
  async takeoverRoom(roomId: string): Promise<RoomCreated> {
    await this.requireOnline()
    const remote = await this.remoteRoomOf(roomId)
    const services = this.services()
    const store = this.requireStore()
    const node = services.p2p.node()
    if (!node) throw new RealmError('WORLD_CLOSED', 'P2P 尚未启动')
    try {
      await services.world.open()
    } catch (error) {
      throw new RealmError('WORLD_CLOSED', `洞府未能开放：${error instanceof Error ? error.message : String(error)}`)
    }
    const status = await services.world.diagnose()
    const endpoint = endpointOf(status)
    if (!endpoint || !isPublicEndpoint(endpoint)) throw new RealmError('WORLD_CLOSED', '未检测到公网可达地址')
    const newRoomId = `room_${randomUUID().slice(0, 8)}`
    const createdAt = Date.now()
    this.hostRooms.set(newRoomId, { roomId: newRoomId, state: remote.state, sessions: new Map(), createdAt })
    await store.saveRoom(newRoomId, JSON.stringify(remote.state), createdAt)
    const ttlSec = 3600
    const expiresAt = Date.now() + ttlSec * 1000
    const ticket = services.tickets.issue('room', newRoomId, ttlSec)
    return {
      roomId: newRoomId,
      code: encodeRoomInvite({ v: 1, roomId: newRoomId, name: `接管 · ${remote.roomId}`, endpoint, ticket, expiresAt }),
      state: remote.state,
    }
  }

  async joinRemoteRoom(code: string): Promise<RoomJoined> {
    await this.requireOnline()
    const invite = decodeRoomInvite(code)
    if (!invite || invite.expiresAt <= Date.now()) throw new RealmError('INVITE_INVALID', '组队邀请码无效或已过期')
    const response = await fetchRoom(invite.endpoint, 'join', { code })
    const joined = roomJoinOf(response)
    if (!joined) throw new RealmError('ROOM_FAILED', '房间返回的入房数据无效')
    this.remoteRooms.set(joined.roomId, { roomId: joined.roomId, endpoint: invite.endpoint, token: joined.token, state: joined.state })
    await this.requireStore().saveRemoteRoom(joined.roomId, invite.endpoint, joined.token, JSON.stringify(joined.state))
    return { roomId: joined.roomId, seat: joined.seat, state: joined.state }
  }

  async remoteRoomAct(roomId: string, choiceId: string): Promise<RemoteRoomOutcome> {
    const remote = await this.remoteRoomOf(roomId)
    try {
      const response = await fetchRoom(remote.endpoint, 'action', { roomId, token: remote.token, choiceId })
      const state = expeditionOf(response)
      if (!state) throw new RealmError('ROOM_FAILED', '房间返回的状态无效')
      remote.state = state
      await this.requireStore().saveRemoteRoom(roomId, remote.endpoint, remote.token, JSON.stringify(state))
      return { state, migrated: false }
    } catch (error) {
      if (error instanceof RealmError && error.code === 'ROOM_UNREACHABLE') {
        const room = await this.takeoverRoom(roomId)
        return { state: room.state, migrated: true, room }
      }
      throw error
    }
  }

  async remoteRoomState(roomId: string): Promise<RemoteRoomOutcome> {
    const remote = await this.remoteRoomOf(roomId)
    try {
      const response = await fetchRoom(remote.endpoint, 'state', { roomId, token: remote.token })
      const state = expeditionOf(response)
      if (!state) throw new RealmError('ROOM_FAILED', '房间返回的状态无效')
      remote.state = state
      await this.requireStore().saveRemoteRoom(roomId, remote.endpoint, remote.token, JSON.stringify(state))
      return { state, migrated: false }
    } catch (error) {
      if (error instanceof RealmError && error.code === 'ROOM_UNREACHABLE') {
        const room = await this.takeoverRoom(roomId)
        return { state: room.state, migrated: true, room }
      }
      throw error
    }
  }

  /** 房主侧：校验 room 票据并把访客加入内存房间。 */
  async acceptRoomJoin(code: string): Promise<RoomJoinResult> {
    const invite = decodeRoomInvite(code)
    if (!invite || invite.expiresAt <= Date.now()) throw new RealmError('INVITE_INVALID', '组队邀请码无效或已过期')
    const room = await this.hostRoomOf(invite.roomId)
    const services = this.services()
    const verdict = await services.tickets.verify(invite.ticket, 'room', invite.roomId)
    if (!verdict.ok) throw new RealmError('ROOM_FORBIDDEN', `入房票据无效：${verdict.code}`)
    const token = randomUUID()
    const joinedAt = Date.now()
    room.sessions.set(token, { joinedAt })
    await this.requireStore().saveRoomSession(room.roomId, token, joinedAt)
    return { roomId: room.roomId, token, seat: room.sessions.size, state: room.state }
  }

  /** 房主侧：持有会话 token 的访客提交一次行动。 */
  async acceptRoomAction(roomId: string, token: string, choiceId: string): Promise<ExpeditionState> {
    const room = await this.hostRoomOf(roomId)
    if (!room.sessions.has(token)) throw new RealmError('ROOM_FORBIDDEN', '房间会话无效')
    const characters = await this.requireStore().characters()
    room.state = choosePath(room.state, choiceId, undefined, characters.map(item => ({ id: item.id, name: item.name })))
    await this.requireStore().saveRoom(roomId, JSON.stringify(room.state), room.createdAt)
    return room.state
  }

  async acceptRoomState(roomId: string, token: string): Promise<ExpeditionState> {
    const room = await this.hostRoomOf(roomId)
    if (!room.sessions.has(token)) throw new RealmError('ROOM_FORBIDDEN', '房间会话无效')
    return room.state
  }

  /** 派灵使去好友洞府：只发送角色名片与留言，回执由对方确定性生成。 */
  async sendEnvoy(
    input: { characterId: string; code: string; message?: string; gift?: string },
    queueOnFailure = true,
  ): Promise<EnvoyResult> {
    await this.requireOnline()
    const payload = decodeInvite(input.code)
    if (!payload || payload.expiresAt <= Date.now() || !isPublicEndpoint(payload.endpoint)) {
      throw new RealmError('INVITE_INVALID', '邀请码无效、已过期或指向非公网地址')
    }
    const store = this.requireStore()
    const characters = await store.characters()
    const character = characters.find(item => item.id === input.characterId)
    if (!character) throw new RealmError('REALM_BAD_REQUEST', '找不到要派出的灵契者')
    const services = this.services()
    const node = services.p2p.node()
    if (!node) throw new RealmError('WORLD_CLOSED', 'P2P 尚未启动')
    let role = '散修'
    try {
      const persona: unknown = JSON.parse(character.persona_json)
      if (typeof persona === 'object' && persona !== null) {
        const value = (persona as Record<string, unknown>).role
        if (typeof value === 'string' && value.trim()) role = value.trim().slice(0, 40)
      }
    } catch {
      // 角色卡损坏时使用默认职阶，不阻断派出。
    }
    const envoy: EnvoyPayload = {
      v: 1,
      fromPeerId: node.peerId,
      characterName: character.name,
      role,
      message: (input.message ?? '').trim().slice(0, 500) || '前来拜访，愿与道友一叙。',
      gift: (input.gift ?? '').trim().slice(0, 80) || '一束灵草',
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    }
    let response: Response
    try {
      response = await fetch(`${payload.endpoint}/api/awbotdsh/secret-realm/envoy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ code: input.code, envoy }),
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      })
    } catch (error) {
      if (queueOnFailure) {
        await store.enqueueEnvoy({ code: input.code, characterId: input.characterId, message: envoy.message, gift: envoy.gift })
        throw new RealmError('ENVOY_PENDING', '对方暂时不可达：灵鸽已收下，稍后可在面板重试')
      }
      throw new RealmError('ENVOY_FAILED', `灵使未能抵达：${error instanceof Error ? error.message : String(error)}`)
    }
    if (response.status !== 200) {
      if (queueOnFailure && response.status >= 500) {
        await store.enqueueEnvoy({ code: input.code, characterId: input.characterId, message: envoy.message, gift: envoy.gift })
        throw new RealmError('ENVOY_PENDING', `对方暂时不可达（HTTP ${response.status}）：灵鸽已收下，稍后可在面板重试`)
      }
      throw new RealmError('ENVOY_FAILED', `对方洞府拒绝灵使（HTTP ${response.status}）`)
    }
    const raw = await response.text()
    if (raw.length > 64 * 1024) throw new RealmError('ENVOY_FAILED', '对方回执过大')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new RealmError('ENVOY_FAILED', '对方回执不是合法 JSON')
    }
    const receipt = receiptOf(parsed)
    if (!receipt) throw new RealmError('ENVOY_FAILED', '对方回执无效')
    await store.upsertFriend({ realmId: payload.realmId, peerId: payload.peerId, name: payload.name, endpoint: payload.endpoint })
    return { remote: payload, envoy, receipt }
  }

  /** 重试灵鸽队列；成功的移除，失败的累计次数。 */
  async retryOutbox(): Promise<{ sent: number; failed: number; pending: number }> {
    const store = this.requireStore()
    const pending = await store.listOutbox()
    let sent = 0
    let failed = 0
    for (const item of pending) {
      try {
        await this.sendEnvoy({ characterId: item.characterId, code: item.code, message: item.message, gift: item.gift }, false)
        await store.removeOutbox(item.id)
        sent += 1
      } catch (error) {
        await store.bumpOutbox(item.id, error instanceof Error ? error.message : String(error))
        failed += 1
      }
    }
    return { sent, failed, pending: await store.outboxCount() }
  }

  /** 接收灵使：校验邀请票据后按本地确定性规则生成游记。 */
  async receiveEnvoy(code: string, input: unknown): Promise<EnvoyReceipt> {
    const payload = decodeInvite(code)
    if (!payload || payload.expiresAt <= Date.now()) throw new RealmError('INVITE_INVALID', '邀请码无效或已过期')
    const envoy = envoyOf(input)
    if (!envoy || envoy.expiresAt <= Date.now()) throw new RealmError('INVITE_INVALID', '灵使载荷无效或已过期')
    const services = this.services()
    const node = services.p2p.node()
    if (!node) throw new RealmError('WORLD_CLOSED', 'P2P 尚未启动')
    if (payload.realmId !== realmIdOf(node.peerId)) throw new RealmError('INVITE_INVALID', '邀请码不属于本洞府')
    const verdict = await services.tickets.verify(payload.ticket, 'invite', payload.realmId)
    if (!verdict.ok) throw new RealmError('INVITE_INVALID', `邀请票据无效：${verdict.code}`)
    const store = this.requireStore()
    const [player, day] = await Promise.all([store.player(), store.day()])
    const travelogue = `${envoy.characterName}（${envoy.role}）携${envoy.gift}来到${player.realm}。${day.weather}下，${player.name}与来客叙话。${envoy.message}`.slice(0, 2000)
    return {
      v: 1,
      hostName: player.realm,
      keeper: player.name,
      day: day.day,
      travelogue,
      receivedAt: Date.now(),
    }
  }

  async exportData(): Promise<ExportBundle> {
    const store = this.requireStore()
    const [player, characters, friends] = await Promise.all([store.player(), store.characters(), store.listFriends()])
    return {
      schema: 1,
      exportedAt: Date.now(),
      player: { name: player.name, realm: player.realm },
      characters: characters.map(item => ({ id: item.id, name: item.name, personaJson: item.persona_json })),
      friends: friends.map(item => ({ realmId: item.realmId, peerId: item.peerId, name: item.name, endpoint: item.endpoint })),
    }
  }

  async importData(input: unknown): Promise<ImportResult> {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new RealmError('REALM_BAD_REQUEST', '导入内容必须是对象')
    const row = input as Record<string, unknown>
    if (row.schema !== 1) throw new RealmError('REALM_BAD_REQUEST', '导入版本不支持')
    const characters = Array.isArray(row.characters) ? row.characters : []
    const friends = Array.isArray(row.friends) ? row.friends : []
    const characterRows: Array<{ id: string; name: string; personaJson: string }> = []
    for (const item of characters.slice(0, 200)) {
      if (typeof item !== 'object' || item === null) continue
      const entry = item as Record<string, unknown>
      if (typeof entry.id !== 'string' || typeof entry.name !== 'string' || typeof entry.personaJson !== 'string') continue
      characterRows.push({ id: entry.id.slice(0, 64), name: entry.name.slice(0, 80), personaJson: entry.personaJson.slice(0, 8000) })
    }
    const store = this.requireStore()
    const importedCharacters = await store.importCharacterRows(characterRows)
    let importedFriends = 0
    for (const item of friends.slice(0, 200)) {
      if (typeof item !== 'object' || item === null) continue
      const entry = item as Record<string, unknown>
      if (typeof entry.realmId !== 'string' || typeof entry.peerId !== 'string' || typeof entry.name !== 'string' || typeof entry.endpoint !== 'string') continue
      if (!entry.realmId || !entry.endpoint) continue
      await store.upsertFriend({
        realmId: entry.realmId.slice(0, 80),
        peerId: entry.peerId.slice(0, 64),
        name: entry.name.slice(0, 80),
        endpoint: entry.endpoint.slice(0, 500),
      })
      importedFriends += 1
    }
    return { characters: importedCharacters, friends: importedFriends }
  }

  async friends(): Promise<FriendRow[]> {
    return await this.requireStore().listFriends()
  }

  async removeFriend(realmId: string): Promise<{ removed: boolean }> {
    return { removed: await this.requireStore().removeFriend(realmId) }
  }

  /** 扫描应用中心与本机内容包，导入角色卡；未知 schema 的包按已知字段读取并返回提示。 */
  async syncPacks(): Promise<PacksResult> {
    const store = this.requireStore()
    const packs = await scanPacks([ecosystemAppsDir(), packsDir()])
    let imported = 0
    for (const pack of packs) imported += await store.importCharacters(pack.id, pack.characters)
    return {
      packs: packs.map(pack => ({ id: pack.id, name: pack.name, version: pack.version, characters: pack.characters.length })),
      imported,
      warnings: packs.flatMap(pack => pack.warnings ?? []),
    }
  }

  /** 把今日见闻发到本机小世界的「秘境奇遇」频道。 */
  async shareToWorld(input: { title?: string; body?: string } = {}): Promise<ShareResult> {
    const services = this.services()
    const store = this.requireStore()
    const day = await store.day()
    const player = await store.player()
    const title = (input.title ?? '').trim().slice(0, 120) || `灵历第 ${day.day} 日 · ${player.realm}`
    const body = (input.body ?? '').trim().slice(0, 4000) || `今日${day.weather}，${day.omen}。${day.recap || '洞府无事。'}`
    try {
      const listed = await services.world.social('channel-list', {})
      const channels = Array.isArray(listed) ? listed : []
      let channelId = ''
      for (const item of channels) {
        if (typeof item !== 'object' || item === null) continue
        const row = item as Record<string, unknown>
        if (row.name === '秘境奇遇' && typeof row.id === 'string') { channelId = row.id; break }
      }
      if (!channelId) {
        const created = await services.world.social('channel-create', {
          name: '秘境奇遇', description: '守界人的洞府见闻', visibility: 'PUBLIC', commentPolicy: 'OPEN',
        })
        const row = typeof created === 'object' && created !== null ? created as Record<string, unknown> : {}
        channelId = typeof row.id === 'string' ? row.id : ''
      }
      if (!channelId) throw new Error('未能创建秘境奇遇频道')
      const content = await services.world.social('content-create', {
        channelId, kind: 'event', title, summary: body.slice(0, 300), body, visibility: 'PUBLIC',
      })
      const row = typeof content === 'object' && content !== null ? content as Record<string, unknown> : {}
      return { channelId, contentId: typeof row.id === 'string' ? row.id : '', title }
    } catch (error) {
      throw new RealmError('SOCIAL_FAILED', `发布到小世界失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 按名称搜索世界目录。 */
  async searchWorlds(keyword: string): Promise<WorldSearchHit[]> {
    const services = await this.requireOnline()
    const query = keyword.trim()
    if (!query) throw new RealmError('REALM_BAD_REQUEST', '请输入要搜索的洞府名称')
    return await services.p2p.searchWorlds(query, 20)
  }

  /** 拜访远端洞府：只读取公网快照，不写入对方存档。 */
  async visit(code: string): Promise<VisitResult> {
    await this.requireOnline()
    const payload = decodeInvite(code)
    if (!payload || payload.expiresAt <= Date.now() || !isPublicEndpoint(payload.endpoint)) {
      throw new RealmError('INVITE_INVALID', '邀请码无效、已过期或指向非公网地址')
    }
    let response: Response
    try {
      response = await fetch(`${payload.endpoint}/api/awbotdsh/secret-realm/visit?code=${encodeURIComponent(code)}`, {
        headers: { accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
      })
    } catch (error) {
      throw new RealmError('VISIT_FAILED', `无法连接对方洞府：${error instanceof Error ? error.message : String(error)}`)
    }
    if (response.status !== 200) throw new RealmError('VISIT_FAILED', `对方洞府拒绝拜访（HTTP ${response.status}）`)
    const raw = await response.text()
    if (raw.length > 64 * 1024) throw new RealmError('VISIT_FAILED', '对方返回内容过大')
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new RealmError('VISIT_FAILED', '对方返回的不是合法 JSON')
    }
    const snapshot = publicSnapshotOf(parsed)
    if (!snapshot) throw new RealmError('VISIT_FAILED', '对方返回的洞府快照无效')
    await this.requireStore().upsertFriend({
      realmId: payload.realmId,
      peerId: payload.peerId,
      name: payload.name,
      endpoint: payload.endpoint,
    })
    return { remote: payload, snapshot }
  }

  /** 访客入口：校验邀请票据并返回本洞府公开快照。 */
  async redeemInvite(code: string): Promise<PublicSnapshot> {
    const payload = decodeInvite(code)
    if (!payload || payload.expiresAt <= Date.now()) throw new RealmError('INVITE_INVALID', '邀请码无效或已过期')
    const services = this.services()
    const node = services.p2p.node()
    if (!node) throw new RealmError('WORLD_CLOSED', 'P2P 尚未启动')
    if (payload.realmId !== realmIdOf(node.peerId)) throw new RealmError('INVITE_INVALID', '邀请码不属于本洞府')
    const verdict = await services.tickets.verify(payload.ticket, 'invite', payload.realmId)
    if (!verdict.ok) throw new RealmError('INVITE_INVALID', `邀请票据无效：${verdict.code}`)
    return await this.publicSnapshot()
  }

  /** 公开快照：只包含名片、灵历、灵契者与最近探索摘要，不含存档与日志。 */
  async publicSnapshot(): Promise<PublicSnapshot> {
    const store = this.requireStore()
    const services = this.services()
    const node = services.p2p.node()
    if (!node) throw new RealmError('WORLD_CLOSED', 'P2P 尚未启动')
    const [player, day, characters, expeditions] = await Promise.all([
      store.player(),
      store.day(),
      store.characters(),
      store.listExpeditions(1),
    ])
    const latest = expeditions[0] ? await store.getExpedition(expeditions[0].id) : null
    return {
      v: 1,
      realmId: realmIdOf(node.peerId),
      name: player.realm,
      keeper: player.name,
      day: { day: day.day, season: day.season, phase: day.phase, weather: day.weather, omen: day.omen },
      characters: characters.map(item => ({ name: item.name, mood: item.mood })),
      expedition: latest ? {
        status: latest.status,
        index: latest.index,
        total: latest.nodes.length,
        ...(latest.narration ? { narration: latest.narration } : {}),
      } : null,
      generatedAt: Date.now(),
    }
  }

  private async narrate(purpose: string, prompt: { system: string; user: string }, day: number): Promise<string | null> {
    const narrator = this.ctx.narrator
    if (!narrator?.available()) return null
    try {
      const result = await narrator.narrate(prompt)
      if (this.store) {
        await this.store.recordAiCall({
          purpose,
          provider: result.provider,
          model: result.model,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          day,
        })
      }
      return result.text
    } catch (error) {
      this.ctx.logger.warn(`秘境奇遇叙述失败（${purpose}）：${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  dispose(): void {
    this.store?.close()
  }

  private requireStore(): RealmStore {
    const current = this.current()
    if (!current.ok || !this.store) {
      throw new RealmError(current.ok ? 'ECOSYSTEM_REQUIRED' : current.problem.code, current.ok ? '智慧生态未就绪' : current.problem.message)
    }
    return this.store
  }
}

async function fetchRoom(endpoint: string, action: 'join' | 'action' | 'state', body: Record<string, unknown>): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(`${endpoint}/api/awbotdsh/secret-realm/room/${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    })
  } catch (error) {
    throw new RealmError('ROOM_UNREACHABLE', `房间连接失败：${error instanceof Error ? error.message : String(error)}`)
  }
  if (response.status >= 400 && response.status < 500) throw new RealmError('ROOM_FORBIDDEN', `房间拒绝请求（HTTP ${response.status}）`)
  if (response.status !== 200) throw new RealmError('ROOM_UNREACHABLE', `房间不可达（HTTP ${response.status}）`)
  const raw = await response.text()
  if (raw.length > 64 * 1024) throw new RealmError('ROOM_FAILED', '房间返回内容过大')
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed
  } catch {
    throw new RealmError('ROOM_FAILED', '房间返回的不是合法 JSON')
  }
}

function expeditionOf(value: unknown): ExpeditionState | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || !Array.isArray(row.nodes) || !Array.isArray(row.log)) return null
  if (row.status !== 'active' && row.status !== 'won' && row.status !== 'failed') return null
  if (typeof row.index !== 'number' || typeof row.hp !== 'number' || typeof row.spirit !== 'number') return null
  return value as ExpeditionState
}

function publicSnapshotOf(value: unknown): PublicSnapshot | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (row.v !== 1 || typeof row.realmId !== 'string' || typeof row.name !== 'string' || typeof row.keeper !== 'string') return null
  if (typeof row.day !== 'object' || row.day === null) return null
  const characters = Array.isArray(row.characters) ? row.characters : []
  const validCharacters = characters.filter((item): item is { name: string; mood: string } => {
    if (typeof item !== 'object' || item === null) return false
    const entry = item as Record<string, unknown>
    return typeof entry.name === 'string' && typeof entry.mood === 'string'
  })
  return {
    v: 1,
    realmId: row.realmId,
    name: row.name,
    keeper: row.keeper,
    day: row.day as PublicSnapshot['day'],
    characters: validCharacters,
    expedition: typeof row.expedition === 'object' && row.expedition !== null ? row.expedition as PublicSnapshot['expedition'] : null,
    generatedAt: typeof row.generatedAt === 'number' ? row.generatedAt : Date.now(),
  }
}

export type RealmErrorCode = 'SPIRIT_EMPTY' | 'EXPEDITION_NOT_FOUND' | 'REALM_BAD_REQUEST' | 'ECOSYSTEM_REQUIRED' | 'ECOSYSTEM_INCOMPATIBLE' | 'RECIPROCITY_REQUIRED' | 'WORLD_CLOSED' | 'INVITE_INVALID' | 'VISIT_FAILED' | 'SOCIAL_FAILED' | 'ENVOY_FAILED' | 'ENVOY_PENDING' | 'ROOM_NOT_FOUND' | 'ROOM_FORBIDDEN' | 'ROOM_FAILED' | 'ROOM_UNREACHABLE'

export class RealmError extends Error {
  readonly code: RealmErrorCode

  constructor(code: RealmErrorCode, message: string) {
    super(message)
    this.name = 'RealmError'
    this.code = code
  }
}
