/**
 * 本地存档：SQLite 单文件，独立于生态数据目录；升级与卸载不删档。
 * @module @aipdd/dsh-awbotdsh-secret-realm/store
 */
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { ExpeditionState } from './realm/engine.ts'
import { dailyEnergy, dayNumber, seasonOf, skyOf } from './realm/calendar.ts'
import type { PackCharacter } from './packs.ts'

export interface PlayerRow {
  id: string
  name: string
  realm: string
  spirit: number
  stones: number
  created_at: number
}

export interface DayRow {
  day: number
  season: string
  phase: string
  weather: string
  omen: string
  actions_used: number
  recap: string
}

export interface CharacterRow {
  id: string
  name: string
  persona_json: string
  mood: string
}

export interface FriendRow {
  realmId: string
  peerId: string
  name: string
  endpoint: string
  lastSeen: number
  createdAt: number
}

export interface ExpeditionRow {
  id: string
  seed: number
  state_json: string
  status: string
  result_json: string | null
  created_at: number
}

function rowOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

/**
 * 读 SQLite TEXT 列：只认标量，缺省与结构不符时得到回落值。
 * @param value - 行里读出的原始值。
 * @param fallback - 非标量时的结果。
 * @returns 文本。
 */
function textOf(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return fallback
}

function playerOf(value: unknown): PlayerRow {
  const row = rowOf(value)
  return {
    id: textOf(row.id, 'local'),
    name: textOf(row.name, '守界人'),
    realm: textOf(row.realm, '未名洞府'),
    spirit: Number(row.spirit ?? 0),
    stones: Number(row.stones ?? 0),
    created_at: Number(row.created_at ?? Date.now()),
  }
}

function dayOf(value: unknown): DayRow {
  const row = rowOf(value)
  return {
    day: Number(row.day ?? 1),
    season: textOf(row.season, '春'),
    phase: textOf(row.phase, '晨'),
    weather: textOf(row.weather, '晴'),
    omen: textOf(row.omen, '诸事平常'),
    actions_used: Number(row.actions_used ?? 0),
    recap: textOf(row.recap),
  }
}

function characterOf(value: unknown): CharacterRow {
  const row = rowOf(value)
  return {
    id: textOf(row.id),
    name: textOf(row.name, '无名'),
    persona_json: textOf(row.persona_json, '{}'),
    mood: textOf(row.mood, '平静'),
  }
}

interface OutboxRow {
  id: number
  code: string
  characterId: string
  message: string
  gift: string
  attempts: number
  lastError: string
}

export class RealmStore {
  private db: DatabaseSync | null = null

  constructor(private readonly file: string) {}

  private async open(): Promise<DatabaseSync> {
    if (this.db) return this.db
    const { DatabaseSync } = await import('node:sqlite')
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    const db = new DatabaseSync(this.file)
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec(`
      CREATE TABLE IF NOT EXISTS player (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        realm TEXT NOT NULL,
        spirit INTEGER NOT NULL,
        stones INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS days (
        day INTEGER PRIMARY KEY,
        season TEXT NOT NULL,
        phase TEXT NOT NULL,
        weather TEXT NOT NULL,
        omen TEXT NOT NULL,
        actions_used INTEGER NOT NULL DEFAULT 0,
        recap TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS characters (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        persona_json TEXT NOT NULL,
        mood TEXT NOT NULL DEFAULT '平静'
      );
      CREATE TABLE IF NOT EXISTS expeditions (
        id TEXT PRIMARY KEY,
        seed INTEGER NOT NULL,
        state_json TEXT NOT NULL,
        status TEXT NOT NULL,
        result_json TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ai_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        purpose TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        day INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS friends (
        realm_id TEXT PRIMARY KEY,
        peer_id TEXT NOT NULL,
        name TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        last_seen INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rooms (
        room_id TEXT PRIMARY KEY,
        state_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS room_sessions (
        room_id TEXT NOT NULL,
        token TEXT NOT NULL,
        joined_at INTEGER NOT NULL,
        PRIMARY KEY (room_id, token)
      );
      CREATE TABLE IF NOT EXISTS remote_rooms (
        room_id TEXT PRIMARY KEY,
        endpoint TEXT NOT NULL,
        token TEXT NOT NULL,
        state_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL,
        character_id TEXT NOT NULL,
        message TEXT NOT NULL,
        gift TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
    `)
    const now = Date.now()
    db.prepare('INSERT OR IGNORE INTO player (id,name,realm,spirit,stones,created_at) VALUES (?,?,?,?,?,?)')
      .run('local', '守界人', '未名洞府', dailyEnergy(1), 0, now)
    const first = dayNumber(now)
    const sky = skyOf(first)
    db.prepare('INSERT OR IGNORE INTO days (day,season,phase,weather,omen,actions_used,recap) VALUES (?,?,?,?,?,?,?)')
      .run(first, seasonOf(first), '晨', sky.weather, sky.omen, 0, '')
    db.prepare('INSERT OR IGNORE INTO characters (id,name,persona_json,mood) VALUES (?,?,?,?)')
      .run('char_qingluo', '青萝', JSON.stringify({ role: '药修', likes: ['灵草', '安静'], goals: ['炼成九转丹'], boundaries: ['不喜喧闹'] }), '平静')
    db.prepare('INSERT OR IGNORE INTO characters (id,name,persona_json,mood) VALUES (?,?,?,?)')
      .run('char_zhaoye', '照夜', JSON.stringify({ role: '剑修', likes: ['月光', '切磋'], goals: ['重铸断剑'], boundaries: ['不欠人情'] }), '平静')
    this.db = db
    return db
  }

  async player(): Promise<PlayerRow> {
    const db = await this.open()
    return playerOf(db.prepare('SELECT * FROM player WHERE id=?').get('local'))
  }

  async day(): Promise<DayRow> {
    const db = await this.open()
    const current = db.prepare('SELECT * FROM days ORDER BY day DESC LIMIT 1').get()
    if (current) return dayOf(current)
    const day = dayNumber()
    const sky = skyOf(day)
    const row: DayRow = { day, season: seasonOf(day), phase: '晨', weather: sky.weather, omen: sky.omen, actions_used: 0, recap: '' }
    db.prepare('INSERT INTO days (day,season,phase,weather,omen,actions_used,recap) VALUES (?,?,?,?,?,?,?)')
      .run(row.day, row.season, row.phase, row.weather, row.omen, row.actions_used, row.recap)
    return row
  }

  async characters(): Promise<CharacterRow[]> {
    const db = await this.open()
    return db.prepare('SELECT * FROM characters ORDER BY name').all().map(characterOf)
  }

  async spendSpirit(cost: number): Promise<PlayerRow> {
    const db = await this.open()
    const player = await this.player()
    const next = Math.max(0, player.spirit - Math.max(1, Math.floor(cost)))
    db.prepare('UPDATE player SET spirit=? WHERE id=?').run(next, 'local')
    return { ...player, spirit: next }
  }

  async markAction(day: number, actionsUsed: number, phase: string): Promise<DayRow> {
    const db = await this.open()
    db.prepare('UPDATE days SET actions_used=?, phase=? WHERE day=?').run(actionsUsed, phase, day)
    return dayOf(db.prepare('SELECT * FROM days WHERE day=?').get(day))
  }

  async advanceDay(day: number, recap: string): Promise<DayRow> {
    const db = await this.open()
    const sky = skyOf(day)
    db.prepare('UPDATE days SET recap=? WHERE day=?').run(recap, day)
    const next: DayRow = {
      day,
      season: seasonOf(day),
      phase: '晨',
      weather: sky.weather,
      omen: sky.omen,
      actions_used: 0,
      recap,
    }
    db.prepare('INSERT OR REPLACE INTO days (day,season,phase,weather,omen,actions_used,recap) VALUES (?,?,?,?,?,?,?)')
      .run(next.day, next.season, next.phase, next.weather, next.omen, next.actions_used, next.recap)
    db.prepare('UPDATE player SET spirit=? WHERE id=?').run(dailyEnergy(day), 'local')
    return next
  }

  async saveExpedition(state: ExpeditionState): Promise<void> {
    const db = await this.open()
    db.prepare('INSERT OR REPLACE INTO expeditions (id,seed,state_json,status,result_json,created_at) VALUES (?,?,?,?,?,?)')
      .run(state.id, state.seed, JSON.stringify(state), state.status, state.status === 'active' ? null : JSON.stringify(state), Date.now())
  }

  async getExpedition(id: string): Promise<ExpeditionState | null> {
    const db = await this.open()
    const row = rowOf(db.prepare('SELECT * FROM expeditions WHERE id=?').get(id))
    if (typeof row.state_json !== 'string') return null
    try {
      return JSON.parse(row.state_json) as ExpeditionState
    } catch {
      return null
    }
  }

  async listExpeditions(limit = 20): Promise<ExpeditionRow[]> {
    const db = await this.open()
    return db.prepare('SELECT * FROM expeditions ORDER BY created_at DESC LIMIT ?').all(Math.max(1, Math.min(100, limit))).map((value) => {
      const row = rowOf(value)
      return {
        id: textOf(row.id),
        seed: Number(row.seed ?? 0),
        state_json: textOf(row.state_json, '{}'),
        status: textOf(row.status, 'active'),
        result_json: typeof row.result_json === 'string' ? row.result_json : null,
        created_at: Number(row.created_at ?? 0),
      }
    })
  }

  async importCharacters(packId: string, characters: readonly PackCharacter[]): Promise<number> {
    const db = await this.open()
    let imported = 0
    for (const character of characters) {
      const persona = JSON.stringify({ role: character.role ?? '', likes: character.likes ?? [], goals: character.goals ?? [], boundaries: character.boundaries ?? [], packId })
      const result = db.prepare('INSERT OR IGNORE INTO characters (id,name,persona_json,mood) VALUES (?,?,?,?)')
        .run(character.id, character.name, persona, '平静')
      imported += Number(result.changes) || 0
    }
    return imported
  }

  async enqueueEnvoy(input: { code: string; characterId: string; message: string; gift: string }): Promise<number> {
    const db = await this.open()
    const result = db.prepare('INSERT INTO outbox (code,character_id,message,gift,attempts,last_error,created_at) VALUES (?,?,?,?,0,"",?)')
      .run(input.code, input.characterId, input.message, input.gift, Date.now())
    return Number(result.lastInsertRowid) || 0
  }

  async listOutbox(): Promise<OutboxRow[]> {
    const db = await this.open()
    return db.prepare('SELECT * FROM outbox ORDER BY created_at').all().map((value) => {
      const row = rowOf(value)
      return {
        id: Number(row.id) || 0,
        code: textOf(row.code),
        characterId: textOf(row.character_id),
        message: textOf(row.message),
        gift: textOf(row.gift),
        attempts: Number(row.attempts) || 0,
        lastError: textOf(row.last_error),
      }
    })
  }

  async removeOutbox(id: number): Promise<void> {
    const db = await this.open()
    db.prepare('DELETE FROM outbox WHERE id=?').run(id)
  }

  async bumpOutbox(id: number, error: string): Promise<void> {
    const db = await this.open()
    db.prepare('UPDATE outbox SET attempts=attempts+1,last_error=? WHERE id=?').run(error.slice(0, 300), id)
  }

  async outboxCount(): Promise<number> {
    const db = await this.open()
    return Number(rowOf(db.prepare('SELECT COUNT(*) AS n FROM outbox').get()).n) || 0
  }

  async importCharacterRows(rows: ReadonlyArray<{ id: string; name: string; personaJson: string }>): Promise<number> {
    const db = await this.open()
    let imported = 0
    for (const row of rows) {
      const result = db.prepare('INSERT OR IGNORE INTO characters (id,name,persona_json,mood) VALUES (?,?,?,?)')
        .run(row.id, row.name, row.personaJson, '平静')
      imported += Number(result.changes) || 0
    }
    return imported
  }

  async saveRoom(roomId: string, stateJson: string, createdAt: number): Promise<void> {
    const db = await this.open()
    db.prepare('INSERT OR REPLACE INTO rooms (room_id,state_json,created_at) VALUES (?,?,?)').run(roomId, stateJson, createdAt)
  }

  async loadRoom(roomId: string): Promise<{ stateJson: string; createdAt: number } | null> {
    const db = await this.open()
    const row = rowOf(db.prepare('SELECT * FROM rooms WHERE room_id=?').get(roomId))
    return typeof row.state_json === 'string' ? { stateJson: row.state_json, createdAt: Number(row.created_at) || 0 } : null
  }

  async saveRoomSession(roomId: string, token: string, joinedAt: number): Promise<void> {
    const db = await this.open()
    db.prepare('INSERT OR REPLACE INTO room_sessions (room_id,token,joined_at) VALUES (?,?,?)').run(roomId, token, joinedAt)
  }

  async loadRoomSessions(roomId: string): Promise<Array<{ token: string; joinedAt: number }>> {
    const db = await this.open()
    return db.prepare('SELECT * FROM room_sessions WHERE room_id=?').all(roomId).map((value) => {
      const row = rowOf(value)
      return { token: textOf(row.token), joinedAt: Number(row.joined_at) || 0 }
    }).filter(item => item.token)
  }

  async saveRemoteRoom(roomId: string, endpoint: string, token: string, stateJson: string): Promise<void> {
    const db = await this.open()
    db.prepare('INSERT OR REPLACE INTO remote_rooms (room_id,endpoint,token,state_json,updated_at) VALUES (?,?,?,?,?)').run(roomId, endpoint, token, stateJson, Date.now())
  }

  async loadRemoteRoom(roomId: string): Promise<{ endpoint: string; token: string; stateJson: string } | null> {
    const db = await this.open()
    const row = rowOf(db.prepare('SELECT * FROM remote_rooms WHERE room_id=?').get(roomId))
    return typeof row.endpoint === 'string' && typeof row.token === 'string' && typeof row.state_json === 'string'
      ? { endpoint: row.endpoint, token: row.token, stateJson: row.state_json }
      : null
  }

  async upsertFriend(input: { realmId: string; peerId: string; name: string; endpoint: string }): Promise<void> {
    const db = await this.open()
    const now = Date.now()
    db.prepare('INSERT INTO friends (realm_id,peer_id,name,endpoint,last_seen,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(realm_id) DO UPDATE SET peer_id=excluded.peer_id,name=excluded.name,endpoint=excluded.endpoint,last_seen=excluded.last_seen')
      .run(input.realmId, input.peerId, input.name, input.endpoint, now, now)
  }

  async listFriends(): Promise<FriendRow[]> {
    const db = await this.open()
    return db.prepare('SELECT * FROM friends ORDER BY last_seen DESC').all().map((value) => {
      const row = rowOf(value)
      return {
        realmId: textOf(row.realm_id),
        peerId: textOf(row.peer_id),
        name: textOf(row.name),
        endpoint: textOf(row.endpoint),
        lastSeen: Number(row.last_seen ?? 0),
        createdAt: Number(row.created_at ?? 0),
      }
    })
  }

  async removeFriend(realmId: string): Promise<boolean> {
    const db = await this.open()
    return Number(db.prepare('DELETE FROM friends WHERE realm_id=?').run(realmId).changes) > 0
  }

  async recordAiCall(input: {
    purpose: string
    provider: string
    model: string
    inputTokens: number
    outputTokens: number
    day: number
  }): Promise<void> {
    const db = await this.open()
    db.prepare('INSERT INTO ai_calls (purpose,provider,model,input_tokens,output_tokens,day,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(
        input.purpose.slice(0, 80),
        input.provider.slice(0, 120),
        input.model.slice(0, 160),
        Math.max(0, Math.floor(input.inputTokens)),
        Math.max(0, Math.floor(input.outputTokens)),
        input.day,
        Date.now(),
      )
  }

  async aiToday(day: number): Promise<{ calls: number; tokens: number }> {
    const db = await this.open()
    const row = rowOf(db.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens FROM ai_calls WHERE day=?').get(day))
    return { calls: Number(row.calls ?? 0), tokens: Number(row.tokens ?? 0) }
  }

  close(): void {
    this.db?.close()
    this.db = null
  }
}
