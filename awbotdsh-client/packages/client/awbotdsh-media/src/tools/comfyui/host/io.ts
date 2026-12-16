// The one place the ComfyUI host touches fs, fetch and spawn.
//
// Everything under src/tools/comfyui/** reads, writes, downloads and launches through the functions
// below instead of importing `node:fs/promises`, calling the process-global `fetch` or starting a
// child process itself. Keeping the node surface here is what makes the port boundary testable
// (`comfyui-ports.host.spec.ts` rejects a business file that reaches around it) and what lets a
// test replace the disk, the network or the spawn without patching module internals.
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { execFile, spawn } from 'node:child_process'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'

const execFileAsync = promisify(execFile)

export const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

/** Read a text file; a missing file is `null`, any other failure is an error. */
export async function readTextFileOrNull(file: string): Promise<string | null> {
  try { return await readFile(file, 'utf8') }
  catch (error) { if (isMissing(error)) return null; throw error }
}

export async function readTextFile(file: string): Promise<string> {
  return await readFile(file, 'utf8')
}

export async function readBytes(file: string): Promise<Buffer> {
  return await readFile(file)
}

/** Write the whole file in one step, creating the parent directory first. */
export async function writeTextFile(file: string, text: string, options: { mode?: number; flag?: string } = {}): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text, { mode: options.mode ?? 0o600, ...(options.flag ? { flag: options.flag } : {}) })
}

/** Write a private file that must not already exist (a key file). */
export async function writeNewFile(file: string, data: string | Uint8Array, mode = 0o600): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, data, { flag: 'wx', mode })
}

export async function appendTextFile(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text, { flag: 'a', mode: 0o600 })
}

/**
 * Replace `file` atomically: the content lands in a sibling temporary file that is then renamed
 * over the target, so a reader (or a crash) never observes a half-written document.
 */
export async function writeTextFileAtomic(file: string, text: string, mode = 0o600): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  await writeFile(temp, text, { mode })
  await rename(temp, file)
}

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
}

export async function fileExists(file: string): Promise<boolean> {
  return await stat(file).then(value => value.isFile(), () => false)
}

export async function directoryExists(dir: string): Promise<boolean> {
  return await stat(dir).then(value => value.isDirectory(), () => false)
}

export async function readDirectory(dir: string): Promise<{ name: string; isDirectory(): boolean; isFile(): boolean }[]> {
  try { return await readdir(dir, { withFileTypes: true }) }
  catch { return [] }
}

export async function removePath(path: string, options: { recursive?: boolean; force?: boolean } = {}): Promise<void> {
  await rm(path, { recursive: options.recursive === true, force: options.force !== false })
}

/** A writable handle, for a caller that streams into a known offset. */
export async function openForWrite(file: string): Promise<FileHandle> {
  return await open(file, 'w')
}

export async function openForAppend(file: string, mode = 0o600): Promise<FileHandle> {
  return await open(file, 'a', mode)
}

/** The process's fetch, referenced rather than called so the network exit is one symbol. */
export function httpFetch(url: string, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(url, init)
}

export function spawnProcess(command: string, args: string[], options: SpawnOptions = {}): ChildProcess {
  return spawn(command, args, options)
}

export async function execProcess(command: string, args: string[], options: { windowsHide?: boolean; timeout?: number; signal?: AbortSignal; maxBuffer?: number; encoding?: 'utf8' } = {}): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync(command, args, options)
  return { stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') }
}
