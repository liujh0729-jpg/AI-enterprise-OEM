// The artifact store: what each generated file was made from.
//
// ComfyUI's history says what exists, not what the caller asked for. The workflow path, the hash of
// the inputs and the dsh job that waited for it are facts only this side knows, so they are written
// beside the generation records (one document, atomic replace, bounded) and handed back with every
// task result. A missing file is not an error: a fresh install has no provenance yet.
import type { RunProvenance } from './contracts.js'
import type { ArtifactStore } from './ports.js'
import { readTextFileOrNull, writeTextFileAtomic } from './io.js'

interface ArtifactFile { version?: number; entries?: RunProvenance[] }

const MAX_ENTRIES = 1000

export class FileArtifactStore implements ArtifactStore {
  readonly file: string
  private entries: Map<string, RunProvenance>
  private writes: Promise<void>

  constructor(file: string) { this.file = file; this.entries = new Map(); this.writes = Promise.resolve() }

  async start(): Promise<this> {
    const text = await readTextFileOrNull(this.file)
    if (text !== null) {
      const data = JSON.parse(text) as ArtifactFile
      for (const entry of Array.isArray(data.entries) ? data.entries : []) {
        if (entry && typeof entry.promptId === 'string') this.entries.set(entry.promptId, entry)
      }
    }
    return this
  }

  record(entry: RunProvenance): Promise<void> {
    this.entries.set(entry.promptId, entry)
    // Newest first, bounded: provenance is an audit trail, not the history itself.
    const kept = [...this.entries.values()].sort((left, right) => right.createdAt - left.createdAt).slice(0, MAX_ENTRIES)
    this.entries = new Map(kept.map(item => [item.promptId, item]))
    const text = JSON.stringify({ version: 1, entries: kept })
    const next = this.writes.catch(() => {}).then(() => writeTextFileAtomic(this.file, text))
    this.writes = next
    return next
  }

  get(promptId: string): RunProvenance | undefined { return this.entries.get(promptId) }

  list(sessionId: string): RunProvenance[] {
    return [...this.entries.values()].filter(entry => entry.sessionId === sessionId)
      .sort((left, right) => right.createdAt - left.createdAt)
  }

  /** Resolve once every queued write landed; shutdown and tests read through this. */
  async flush(): Promise<void> { await this.writes }
}
