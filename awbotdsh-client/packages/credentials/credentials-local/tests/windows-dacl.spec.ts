// The Windows peer of the owner-only check: there is no POSIX mode to inspect,
// so the document's DACL decides. The native DACL reader is mocked here (its
// own suite covers it); these tests prove the provider runs it on the opened
// document and refuses boot when it rejects.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { LocalCredentialProvider } from '../src/index.ts'

const dacl = vi.hoisted(() => ({
  failure: undefined as Error | undefined,
  checked: [] as string[],
}))

vi.mock('@deepseek-ai/dsh-fs-local/src/win32.ts', () => ({
  assertPrivateFileWin32: async (path: string) => {
    dacl.checked.push(path)
    if (dacl.failure !== undefined) throw dacl.failure
  },
}))

const KEY = credentialRef('DSH_CRED_DACL')

const cleanups: Array<() => Promise<void>> = []

/** Report `win32` for the duration of one callback, as the Windows peer sees it. */
async function asWin32<T>(run: () => Promise<T>): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' })
  try {
    return await run()
  } finally {
    Object.defineProperty(process, 'platform', descriptor)
  }
}

afterEach(async () => {
  dacl.failure = undefined
  dacl.checked = []
  while (cleanups.length > 0) await cleanups.pop()!()
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-cred-dacl-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function boot(config: ConstructorParameters<typeof LocalCredentialProvider>[1]): Promise<Context> {
  const ctx = new Context()
  const fiber = ctx.plugin(LocalCredentialProvider, config)
  cleanups.push(async () => { await fiber.dispose() })
  await fiber
  return ctx
}

describe('Windows DACL check', () => {
  it('checks the opened document DACL and serves it when no broad trustee can write', async () => {
    const dir = await tempDir()
    const path = join(dir, '.credentials.yaml')
    await writeFile(path, `version: 1\nrefs:\n  ${KEY}: good\n`, { mode: 0o600 })

    const ctx = await asWin32(() => boot({ path, watch: false }))

    expect(dacl.checked).toEqual([path])
    expect(await ctx.credentials.resolve(KEY)).toEqual({ value: 'good', source: 'file' })
  })

  it('refuses boot when the document DACL grants write to a broad trustee', async () => {
    const dir = await tempDir()
    const path = join(dir, '.credentials.yaml')
    await writeFile(path, `version: 1\nrefs:\n  ${KEY}: leaked\n`, { mode: 0o600 })
    dacl.failure = new Error(`file is writable beyond its owner (DACL grants write to Everyone): ${path}; run "icacls ..." to restrict it`)

    await expect(asWin32(() => boot({ path, watch: false })))
      .rejects.toThrow(/writable beyond its owner \(DACL grants write to Everyone\)/)
    expect(dacl.checked).toEqual([path])
  })

  it('re-checks the DACL on a live reload and keeps the last good snapshot when it rejects', async () => {
    const dir = await tempDir()
    const path = join(dir, '.credentials.yaml')
    await writeFile(path, `version: 1\nrefs:\n  ${KEY}: good\n`, { mode: 0o600 })

    const ctx = await asWin32(() => boot({ path, watch: false }))
    dacl.failure = new Error('file is writable beyond its owner (DACL grants write to Everyone)')
    // A write re-reads the document under the lock, so the loosened DACL is
    // met by the same check a boot runs, and the write fails loud instead of
    // overwriting a document it could not trust.
    await expect(asWin32(() => ctx.credentials.set(KEY, 'next'))).rejects.toThrow(/writable beyond its owner/)
    expect(await ctx.credentials.resolve(KEY)).toEqual({ value: 'good', source: 'file' })
  })
})
