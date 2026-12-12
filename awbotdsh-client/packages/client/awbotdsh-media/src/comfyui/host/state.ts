import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { GenerationRecord } from './contracts.js'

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
}

interface SavedTaskFile { version?: number; tasks?: SavedTaskRecord[] }

export class TaskStore {
  file: string
  records: SavedTaskRecord[]
  writes: Promise<void>

  constructor(file: string) { this.file = file; this.records = []; this.writes = Promise.resolve() }
  async start(): Promise<this> {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8')) as SavedTaskFile
      this.records = Array.isArray(data.tasks) ? data.tasks : []
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    return this
  }
  save(server: string, records: readonly GenerationRecord[]): Promise<void> {
    const tasks: SavedTaskRecord[] = [...this.records.filter(task => task.server !== server), ...records.map(record => ({
      server, promptId: record.promptId, sessionId: record.sessionId, status: record.status,
      created: record.created, result: record.result, notificationDelivered: record.notificationDelivered,
      notificationDisabled: record.notificationDisabled, stopMessageId: record.stopMessageId, stopReleased: record.stopReleased,
      galleryHidden: record.galleryHidden, galleryDetails: record.galleryDetails,
    }))].slice(-500)
    this.records = tasks
    const text = JSON.stringify({ version: 1, tasks })
    const next = this.writes.catch(() => {}).then(async () => {
      await mkdir(dirname(this.file), { recursive: true })
      const temp = this.file + '.' + randomUUID() + '.tmp'
      await writeFile(temp, text, { mode: 0o600 }); await rename(temp, this.file)
    })
    this.writes = next
    return next
  }
}
