export interface RealmProblem {
  code: string
  message: string
  missing: readonly string[]
  minVersion: number
}

export interface RealmChoice {
  id: string
  label: string
  risk: number
}

export interface RealmNode {
  id: string
  kind: string
  title: string
  description: string
  choices: readonly RealmChoice[]
}

export interface RealmExpedition {
  id: string
  seed: number
  day: number
  index: number
  hp: number
  spirit: number
  nodes: readonly RealmNode[]
  log: readonly string[]
  status: 'active' | 'won' | 'failed'
  narration?: string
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
  remote: { name: string; endpoint: string }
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

export interface EnvoyReceipt {
  v: 1
  hostName: string
  keeper: string
  day: number
  travelogue: string
  receivedAt: number
}

export interface EnvoyResult {
  remote: { name: string; endpoint: string }
  envoy: { characterName: string; role: string; message: string; gift: string }
  receipt: EnvoyReceipt
}

export interface RoomCreated {
  roomId: string
  code: string
  state: RealmExpedition
}

export interface RoomJoined {
  roomId: string
  seat: number
  state: RealmExpedition
}

export interface PacksResult {
  packs: Array<{ id: string; name: string; version: string; characters: number }>
  imported: number
  warnings?: string[]
}

export interface FriendRow {
  realmId: string
  peerId: string
  name: string
  endpoint: string
  lastSeen: number
  createdAt: number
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

export interface RemoteRoomOutcome {
  state: RealmExpedition
  migrated: boolean
  room?: RoomCreated
}

export interface RealmStatus {
  ok: boolean
  /** `ready` 可带非致命 `warnings`（契约版本较低或缺能力）：页面照常可用。 */
  dependency: { state: 'ready'; warnings?: RealmProblem[] } | { state: 'blocked'; problem: RealmProblem }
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
  activeExpedition?: RealmExpedition | null
  ai?: { calls: number; tokens: number }
  friends?: FriendRow[]
  outbox?: number
}
