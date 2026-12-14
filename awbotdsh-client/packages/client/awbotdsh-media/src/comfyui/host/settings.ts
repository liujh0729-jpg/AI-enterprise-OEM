// One settings document, one writer.
//
// config.json used to be read-modify-written in four places (connect, MCP switch, launcher select
// and the launcher's bridge preparation) and each of them wrote its own snapshot back. Two ops that
// overlapped — the panel's connect POST next to a launcher auto-select — silently dropped the
// other's key. This adapter is the only writer: updates queue, every update re-reads the current
// document, and the file is replaced atomically, so no writer can resurrect a stale snapshot.
import type { ComfySettings } from './contracts.js'
import type { ComfySettingsPort } from './ports.js'
import { readTextFileOrNull, writeTextFileAtomic } from './io.js'

const parse = (text: string | null): ComfySettings => {
  if (text === null) return {}
  const value: unknown = JSON.parse(text)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('ComfyUI 配置不是 JSON 对象')
  return value as ComfySettings
}

export class FileSettings implements ComfySettingsPort {
  readonly file: string
  private queue: Promise<unknown>

  constructor(file: string) { this.file = file; this.queue = Promise.resolve() }

  /** Serialize one operation behind the previous one; a failure does not poison the queue. */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => {}).then(work)
    this.queue = next
    return next
  }

  read(): Promise<ComfySettings> {
    return this.enqueue(async () => parse(await readTextFileOrNull(this.file)))
  }

  update(patch: (current: ComfySettings) => ComfySettings): Promise<ComfySettings> {
    return this.enqueue(async () => {
      const current = parse(await readTextFileOrNull(this.file))
      const next = patch({ ...current })
      await writeTextFileAtomic(this.file, JSON.stringify(next, null, 2) + '\n')
      return next
    })
  }
}
