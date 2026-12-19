/** Token record handling: creation, reuse, permission narrowing, and the failures that must not overwrite. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'

const STORED = 'a'.repeat(64)

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mcp-token-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Context with only the services `apply` reads before and while registering its route. */
function harness(): { ctx: Context; tokenFile: string } {
  const ctx = new Context()
  ctx.provide('webServer', { register: () => () => {} } as never)
  ctx.provide('tools', {} as never)
  ctx.provide('agents', {} as never)
  ctx.provide('attachments', {} as never)
  ctx.provide('systemPrompt', {} as never)
  return { ctx, tokenFile: join(tempDir(), 'mcp-server.json') }
}

async function start(ctx: Context, tokenFile: string, workspace: string): Promise<void> {
  await apply(ctx, { path: '/mcp', consent: 'elicit', workspace, tokenFile })
  await ctx.fiber.dispose()
}

function storedToken(tokenFile: string): string {
  return (JSON.parse(readFileSync(tokenFile, 'utf8')) as { token: string }).token
}

describe('mcp-server token record', () => {
  it('creates the record with the generated token and owner-only permissions', async () => {
    const { ctx, tokenFile } = harness()
    await start(ctx, tokenFile, tempDir())
    expect(storedToken(tokenFile)).toMatch(/^[0-9a-f]{64}$/)
    if (process.platform !== 'win32') expect(statSync(tokenFile).mode & 0o777).toBe(0o600)
  })

  it('reuses a valid record instead of minting a new token', async () => {
    const { ctx, tokenFile } = harness()
    writeFileSync(tokenFile, `${JSON.stringify({ token: STORED })}\n`, { mode: 0o600 })
    await start(ctx, tokenFile, tempDir())
    expect(storedToken(tokenFile)).toBe(STORED)
  })

  it('replaces a malformed record once', async () => {
    const { ctx, tokenFile } = harness()
    writeFileSync(tokenFile, 'not json\n', { mode: 0o600 })
    await start(ctx, tokenFile, tempDir())
    expect(storedToken(tokenFile)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('replaces a record whose token is too short to be a bearer secret', async () => {
    const { ctx, tokenFile } = harness()
    writeFileSync(tokenFile, `${JSON.stringify({ token: 'short' })}\n`, { mode: 0o600 })
    await start(ctx, tokenFile, tempDir())
    expect(storedToken(tokenFile)).toMatch(/^[0-9a-f]{64}$/)
  })

  it.skipIf(process.platform === 'win32')('narrows a group- or world-readable record to 0600 and keeps its token', async () => {
    const { ctx, tokenFile } = harness()
    writeFileSync(tokenFile, `${JSON.stringify({ token: STORED })}\n`, { mode: 0o644 })
    await start(ctx, tokenFile, tempDir())
    expect(storedToken(tokenFile)).toBe(STORED)
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('propagates an unreadable record instead of overwriting it', async () => {
    const { ctx, tokenFile } = harness()
    writeFileSync(tokenFile, `${JSON.stringify({ token: STORED })}\n`, { mode: 0o000 })
    await expect(start(ctx, tokenFile, tempDir())).rejects.toMatchObject({ code: 'EACCES' })
    expect(storedToken(tokenFile)).toBe(STORED)
  })

  it('creates the record inside a missing parent directory', async () => {
    const { ctx } = harness()
    const nested = join(tempDir(), 'nested', 'home', 'mcp-server.json')
    await start(ctx, nested, tempDir())
    expect(storedToken(nested)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('propagates a read failure that is not a missing record', async () => {
    const { ctx, tokenFile } = harness()
    mkdirSync(tokenFile)
    await expect(start(ctx, tokenFile, tempDir())).rejects.toMatchObject({ code: 'EISDIR' })
  })
})
