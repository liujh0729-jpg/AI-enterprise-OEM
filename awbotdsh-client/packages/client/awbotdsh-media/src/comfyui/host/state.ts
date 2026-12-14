import type { GenerationRecord, RunProvenance } from './contracts.js'
import { readTextFileOrNull, writeTextFileAtomic } from './io.js'

/** One persisted generation record, as written by GenerationMonitor's `changed()`. */
export interface SavedTaskRecord {
  server?: string | undefined
  promptId: string
  sessionId: string
  status?: string | undefined
  created?: number | undefined
  result?: ({ status?: string | undefined } & Record<string, unknown>) | undefined
  notificationDelivered?: boolean | undefined
  notificationDisabled?: boolean | undefined
  stopMessageId?: string | null | undefined
  stopReleased?: boolean | undefined
  galleryHidden?: string[] | undefined
  galleryDetails?: Record<string, unknown> | undefined
  provenance?: RunProvenance | undefined
}

interface SavedTaskFile { version?: number; tasks?: SavedTaskRecord[] }

export class TaskStore {
  file: string
  records: SavedTaskRecord[]
  writes: Promise<void>

  constructor(file: string) { this.file = file; this.records = []; this.writes = Promise.resolve() }
  async start(): Promise<this> {
    const text = await readTextFileOrNull(this.file)
    if (text !== null) {
      const data = JSON.parse(text) as SavedTaskFile
      this.records = Array.isArray(data.tasks) ? data.tasks : []
    }
    return this
  }
  save(server: string, records: readonly GenerationRecord[]): Promise<void> {
    const tasks: SavedTaskRecord[] = [...this.records.filter(task => task.server !== server), ...records.map(record => ({
      server, promptId: record.promptId, sessionId: record.sessionId, status: record.status,
      created: record.created, result: record.result, notificationDelivered: record.notificationDelivered,
      notificationDisabled: record.notificationDisabled, stopMessageId: record.stopMessageId, stopReleased: record.stopReleased,
      galleryHidden: record.galleryHidden, galleryDetails: record.galleryDetails,
      ...(record.provenance ? { provenance: record.provenance } : {}),
    }))].slice(-500)
    this.records = tasks
    const text = JSON.stringify({ version: 1, tasks })
    const next = this.writes.catch(() => {}).then(() => writeTextFileAtomic(this.file, text))
    this.writes = next
    return next
  }
}
