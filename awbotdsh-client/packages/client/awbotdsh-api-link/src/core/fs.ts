/**
 * Local state files: the DSH home, the plugin state directory and the 0600
 * JSON writers every domain shares.
 *
 * This plugin owns one state root. Paths are defined here so a rename or a
 * migration only touches one module instead of every store.
 */
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** DSH home (`$DSH_HOME` or `~/.dsh`). */
export function dshHome(): string {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

/**
 * Absolute path inside one plugin state directory.
 * @param directory - directory name under DSH home, for example `awbotdsh-link`.
 * @param parts - path segments inside it.
 */
export function statePath(directory: string, ...parts: string[]): string {
  return join(dshHome(), directory, ...parts)
}

/** Read a JSON file; missing, unreadable and malformed files become null. */
export async function readJsonFile(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

/**
 * Write JSON atomically as a 0600 file.
 * The temporary file lives beside the target so the rename stays on one volume.
 */
export async function writeJson0600(file: string, value: unknown): Promise<void> {
  const temp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  // 0700 on the directory is the real protection on Windows (which ignores the file mode):
  // only the owner can traverse into it to read the token files at all.
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 })
  try {
    await renameWithRetry(temp, file)
  } catch (error) {
    // Never leave a token-bearing temp file behind when the rename fails.
    await unlink(temp).catch(() => undefined)
    throw error
  }
  // Windows ignores POSIX modes and inherits the directory ACL instead; there chmod
  // is a no-op rather than a failure. Elsewhere a failed chmod leaves the token file
  // readable by others, so it must not be swallowed.
  if (process.platform !== 'win32') await chmod(file, 0o600)
}

/**
 * Rename with a bounded retry: Windows antivirus and indexers hold target
 * files briefly, and an atomic write should not fail on that transient lock.
 */
export async function renameWithRetry(temp: string, file: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(temp, file)
      return
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '') || attempt >= 20) throw error
      await new Promise((resolve) => { setTimeout(resolve, 150) })
    }
  }
}
