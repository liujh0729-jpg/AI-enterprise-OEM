/**
 * Result parsing and generated-file writes for AIPDD responses.
 *
 * These helpers are shared by the gateway and the tool layer; keeping them
 * out of either side breaks the gateway ↔ toolkit cycle.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { statePath } from '../core/fs.ts'
import { recordOf, strOf } from '../core/json.ts'

export interface ImageResult {
  readonly url?: string
  readonly b64?: string
}

export function imageResults(value: unknown): ImageResult[] {
  const body = recordOf(value)
  const entries = Array.isArray(value) ? value
    : Array.isArray(body.data) && body.data.length ? body.data
      : Array.isArray(body.images) && body.images.length ? body.images
        : [body]
  const results: ImageResult[] = []
  for (const entry of entries) {
    if (typeof entry === 'string') {
      if (/^https?:\/\//i.test(entry)) results.push({ url: entry })
      continue
    }
    const item = recordOf(entry)
    const url = strOf(item.url || item.image_url).trim()
    const b64 = strOf(item.b64_json || item.b64 || item.base64).trim()
    if (/^https?:\/\//i.test(url)) results.push({ url })
    else if (b64) results.push({ b64 })
  }
  return results
}

export function taskIdOf(value: unknown): string | undefined {
  const body = recordOf(value)
  const id = strOf(body.task_id || body.taskId || body.id).trim()
  return id || undefined
}

export function taskStatusOf(value: unknown): string {
  const body = recordOf(value)
  return strOf(body.status || body.state || body.phase).trim().toLowerCase()
}

export function errorOfTask(value: unknown): string {
  const body = recordOf(value)
  return strOf(body.error || body.message || body.reason).trim().slice(0, 400)
}

export function outputsDir(): string {
  return statePath('awbotdsh-aipdd', 'outputs')
}

export async function saveGeneratedBytes(bytes: Uint8Array, extension: string): Promise<string> {
  const dir = outputsDir()
  await mkdir(dir, { recursive: true })
  const path = join(dir, `${randomUUID()}.${extension.replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'bin'}`)
  await writeFile(path, bytes)
  return path
}

export async function saveGeneratedBase64(value: string, extension: string): Promise<string> {
  return saveGeneratedBytes(new Uint8Array(Buffer.from(value, 'base64')), extension)
}

/** MIME type from a file extension; unknown extensions are binary. */
export function mimeOf(path: string): string {
  return MIME_BY_EXTENSION[extname(path).toLowerCase()] ?? 'application/octet-stream'
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
}
