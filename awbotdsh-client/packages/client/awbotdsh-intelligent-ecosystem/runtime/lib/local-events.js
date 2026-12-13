function now() { return Date.now() }
function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : '' }
function id(value) { const result = text(value, 100); if (!/^[a-zA-Z0-9_-]+$/.test(result)) throw new Error('无效 ID'); return result }

export class LocalEvents {
  constructor(store) { this.store = store }

  upsertMany(list) {
    const at = now()
    let count = 0
    this.store.transaction(() => {
      for (const raw of Array.isArray(list) ? list : []) {
        const eventId = text(raw?.id, 100)
        if (!eventId) continue
        const result = this.store.db.prepare('INSERT OR IGNORE INTO world_events(id,event_type,title,summary,url,published_at,fetched_at) VALUES(?,?,?,?,?,?,?)')
          .run(eventId, text(raw.eventType, 32) || 'ANNOUNCEMENT', text(raw.title, 120) || '世界动态', text(raw.summary, 500), text(raw.url, 500) || null, Number(raw.publishedAt) || at, at)
        count += result.changes ? 1 : 0
      }
    })
    return count
  }

  list(viewer) {
    const rows = this.store.db.prepare(`SELECT e.id,e.event_type,e.title,e.summary,e.url,e.published_at,
        (SELECT read_at FROM world_event_reads r WHERE r.event_id=e.id AND r.world_user_id=?) AS read_at
      FROM world_events e ORDER BY e.published_at DESC LIMIT 200`).all(viewer.id)
    return rows.map((row) => ({
      id: row.id,
      eventType: row.event_type,
      title: row.title,
      summary: row.summary,
      url: row.url,
      publishedAt: row.published_at,
      read: !!row.read_at,
    }))
  }

  unreadCount(viewer) {
    return this.store.db.prepare('SELECT COUNT(*) AS n FROM world_events e WHERE NOT EXISTS (SELECT 1 FROM world_event_reads r WHERE r.event_id=e.id AND r.world_user_id=?)').get(viewer.id).n
  }

  markRead(viewer, eventId) {
    const at = now()
    this.store.db.prepare('INSERT INTO world_event_reads(event_id,world_user_id,read_at) VALUES(?,?,?) ON CONFLICT(event_id,world_user_id) DO UPDATE SET read_at=excluded.read_at')
      .run(id(eventId), viewer.id, at)
    return { read: true, id: eventId, readAt: at }
  }

  upsertPublicEvents(list) {
    const at = now()
    let count = 0
    this.store.transaction(() => {
      for (const raw of Array.isArray(list) ? list : []) {
        const eventId = text(raw?.id, 100)
        if (!eventId) continue
        const result = this.store.db.prepare(`INSERT INTO public_events(id,host_world_id,title,summary,start_at,end_at,capacity,entry_url,public_key,signature,payload_json,fetched_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET title=excluded.title,summary=excluded.summary,start_at=excluded.start_at,end_at=excluded.end_at,capacity=excluded.capacity,entry_url=excluded.entry_url,payload_json=excluded.payload_json,fetched_at=excluded.fetched_at`)
          .run(eventId, text(raw.hostWorldId, 80), text(raw.title, 120), text(raw.summary, 500), Number(raw.startAt) || at,
            raw.endAt == null ? null : Number(raw.endAt) || null, Number(raw.capacity) || 0, text(raw.entryUrl, 500) || null,
            text(raw.publicKey, 100), text(raw.signature, 500), typeof raw.payload === 'string' ? raw.payload : JSON.stringify(raw.payload || {}), at)
        count += 1
        if (!result) continue
      }
    })
    return count
  }

  publicEvent(eventId) {
    return this.store.db.prepare('SELECT * FROM public_events WHERE id=?').get(id(eventId)) || null
  }

  listPublicEvents(viewer) {
    return this.store.db.prepare(`SELECT e.*,
        (SELECT created_at FROM event_signups s WHERE s.event_id=e.id AND s.world_user_id=?) AS joined_at
      FROM public_events e ORDER BY e.start_at ASC LIMIT 100`).all(viewer.id).map((row) => ({
      id: row.id,
      hostWorldId: row.host_world_id,
      title: row.title,
      summary: row.summary,
      startAt: row.start_at,
      endAt: row.end_at,
      capacity: row.capacity,
      entryUrl: row.entry_url,
      publicKey: row.public_key,
      signature: row.signature,
      payload: (() => { try { return JSON.parse(row.payload_json) } catch { return null } })(),
      joined: !!row.joined_at,
    }))
  }

  saveSignup(viewer, eventId, ticket) {
    const at = now()
    this.store.db.prepare('INSERT INTO event_signups(event_id,world_user_id,ticket_json,created_at) VALUES(?,?,?,?) ON CONFLICT(event_id,world_user_id) DO UPDATE SET ticket_json=excluded.ticket_json,created_at=excluded.created_at')
      .run(id(eventId), viewer.id, JSON.stringify(ticket), at)
    return { joined: true, eventId, createdAt: at }
  }

  signupTicket(viewer, eventId) {
    const row = this.store.db.prepare('SELECT ticket_json FROM event_signups WHERE event_id=? AND world_user_id=?').get(id(eventId), viewer.id)
    if (!row) return null
    try { return JSON.parse(row.ticket_json) } catch { return null }
  }

  removePublicEvent(eventId) {
    this.store.db.prepare('DELETE FROM public_events WHERE id=?').run(id(eventId))
  }
}
