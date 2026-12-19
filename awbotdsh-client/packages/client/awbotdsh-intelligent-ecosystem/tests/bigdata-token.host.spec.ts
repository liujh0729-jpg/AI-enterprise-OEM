/**
 * 大数据 Origin 令牌存取边界回归。
 *
 * 令牌只允许经宿主 `ctx.credentials` 读写：状态库（state.db）与状态 JSON 里
 * 不得留下明文；旧版本写在 license 表的 token 启动时迁移到凭据服务并清空；
 * 重启后从凭据服务 hydrate。这里模拟凭据服务并逐字节扫描落盘文件。
 */
import { chmod, mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORIGIN_TOKEN_REF } from '../src/bigdata/constants.ts'
import { LicenseGate } from '../src/bigdata/license.ts'
import { BigDataService } from '../src/bigdata/service.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import { removeTree } from './helpers/cleanup.host.ts'
import { freePort } from './helpers/test-net.host.ts'

interface CredentialCall { op: 'resolve' | 'set' | 'unset' | 'describe'; ref: string; value?: string }

interface Credentials {
  service: {
    resolve(ref: string): Promise<{ value: string; source: string } | undefined>
    set(ref: string, value: string): Promise<void>
    unset(ref: string): Promise<void>
    describe(ref: string): Promise<{ configured: boolean }>
  }
  values: Map<string, string>
  calls: CredentialCall[]
}

/** 记录每一次凭据访问：令牌的读写都必须出现在这里，且不出现第二处来源。 */
function credentials(initial: Record<string, string> = {}): Credentials {
  const values = new Map(Object.entries(initial))
  const calls: CredentialCall[] = []
  return {
    values,
    calls,
    service: {
      resolve: async (ref) => {
        calls.push({ op: 'resolve', ref })
        const value = values.get(ref)
        return value === undefined ? undefined : { value, source: 'test' }
      },
      set: async (ref, value) => {
        calls.push({ op: 'set', ref, value })
        values.set(ref, value)
      },
      unset: async (ref) => {
        calls.push({ op: 'unset', ref })
        values.delete(ref)
      },
      describe: async (ref) => {
        calls.push({ op: 'describe', ref })
        return { configured: values.has(ref) }
      },
    },
  }
}

interface Home { root: string; base: string }

const homes: string[] = []
let service: BigDataService | null = null

async function newHome(): Promise<Home> {
  const root = await mkdtemp(join(tmpdir(), 'bigdata-token-'))
  homes.push(root)
  const base = join(root, 'awbotdsh-ecosystem', 'bigdata')
  await mkdir(base, { recursive: true })
  await writeFile(join(base, 'settings.json'), JSON.stringify({
    enabled: false,
    // 测试不得连真实网络：不监听、不广播局域网发现、种子只指向本机回环。
    lanDiscovery: false,
    peerBind: '127.0.0.1',
    // 随机端口：即便后续用例触发监听也绝不与并行 spec 抢固定端口。
    peerPort: await freePort(),
    bootstrap: ['http://127.0.0.1:9'],
    originBase: 'http://127.0.0.1:9',
  }))
  return { root, base }
}

async function boot(home: Home, creds: Credentials): Promise<BigDataService> {
  process.env.DSH_HOME = home.root
  const ctx = new Context()
  ctx.provide('credentials', creds.service as never)
  service = await BigDataService.create(ctx)
  return service
}

async function shutdown(instance: BigDataService): Promise<void> {
  instance.dispose()
  if (service === instance) service = null
}

afterEach(async () => {
  if (service) {
    // dispose() 是同步的（返回 void），这里不需要也不能接 .catch。
    service.dispose()
    service = null
  }
  delete process.env.DSH_HOME
  await Promise.all(homes.splice(0).map(root => removeTree(root)))
})

/** 状态库里的 license 行：令牌要么不存在，要么是空串。 */
function licenseValue(home: Home, key: string): string {
  const db = new DatabaseSync(join(home.base, 'state.db'))
  try {
    const row = db.prepare('SELECT value FROM license WHERE key = ?').get(key) as { value?: string } | undefined
    return row?.value ?? ''
  } finally {
    db.close()
  }
}

/** 直接写旧版本的明文令牌，模拟升级前的状态库。 */
async function seedLegacyToken(home: Home, token: string): Promise<void> {
  const state = await BigdataState.open(join(home.base, 'state.db'))
  try {
    state.setLicense('token', token)
  } finally {
    state.close()
  }
}

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...await listFiles(full))
    else out.push(full)
  }
  return out
}

/** 逐字节扫描整个数据目录：任何文件出现令牌明文都算泄漏，不只看 license 表。 */
async function filesContaining(dir: string, needle: string): Promise<string[]> {
  const hits: string[] = []
  for (const file of await listFiles(dir)) {
    const data = await readFile(file)
    if (data.includes(Buffer.from(needle))) hits.push(file)
  }
  return hits
}

function contribution(instance: BigDataService): Record<string, unknown> {
  const status = instance.status() as { contribution: Record<string, unknown> }
  return status.contribution
}

function tokenSetCalls(creds: Credentials): CredentialCall[] {
  return creds.calls.filter(call => call.op === 'set' && call.ref === ORIGIN_TOKEN_REF)
}

function tokenResolveCalls(creds: Credentials): CredentialCall[] {
  return creds.calls.filter(call => call.op === 'resolve' && call.ref === ORIGIN_TOKEN_REF)
}

describe('bigdata origin token storage boundary', () => {
  it('migrates the legacy state token into credentials and deletes the old field', async () => {
    const home = await newHome()
    const creds = credentials()
    const first = await boot(home, creds)
    const token = first.selfToken()
    await shutdown(first)
    // 旧版本把令牌留在 license 表。
    await seedLegacyToken(home, token)

    const second = await boot(home, creds)
    // 迁移：读状态库 → 写凭据服务，且只写这一次。
    expect(tokenResolveCalls(creds).length).toBeGreaterThan(0)
    expect(creds.values.get(ORIGIN_TOKEN_REF)).toBe(token)
    expect(tokenSetCalls(creds)).toEqual([{ op: 'set', ref: ORIGIN_TOKEN_REF, value: token }])
    // 令牌在内存生效（自签令牌可通过本机验签）。
    expect(contribution(second)).toMatchObject({ token_verdict: 'valid' })
    // 旧字段清空。
    expect(licenseValue(home, 'token')).toBe('')

    await shutdown(second)
    // 状态库、WAL 与任何状态 JSON 里都不许出现令牌明文。
    expect(await filesContaining(home.root, token)).toEqual([])

    // 重启：凭据服务已有令牌，直接 hydrate；不再从状态库读，也不再重写。
    const before = creds.calls.length
    const third = await boot(home, creds)
    expect(contribution(third)).toMatchObject({ token_verdict: 'valid' })
    expect(creds.calls.slice(before).filter(call => call.op === 'set' && call.ref === ORIGIN_TOKEN_REF)).toEqual([])
    await shutdown(third)
    expect(await filesContaining(home.root, token)).toEqual([])
  })

  it('writes refreshed tokens to the credentials service only and hydrates them on restart', async () => {
    const home = await newHome()
    const creds = credentials()
    const instance = await boot(home, creds)
    const token = instance.selfToken()
    const expires = new Date(Date.now() + 3_600_000).toISOString()
    // 心跳续期写令牌的唯一入口。
    const gate = (instance as unknown as { license: LicenseGate }).license
    await gate.setToken(token, expires, ['query'])

    expect(tokenSetCalls(creds)).toEqual([{ op: 'set', ref: ORIGIN_TOKEN_REF, value: token }])
    expect(creds.values.get(ORIGIN_TOKEN_REF)).toBe(token)
    expect(contribution(instance)).toMatchObject({ token_verdict: 'valid' })
    expect(contribution(instance).token_scopes).toEqual(['query', 'download', 'ingest', 'seed'])
    // 状态库只保留到期时间与权限，token 行被清空。
    expect(licenseValue(home, 'token')).toBe('')
    expect(licenseValue(home, 'expires_at')).toBe(expires)
    // 面板/MCP 会看到的对外状态与设置也不携带令牌明文。
    expect(JSON.stringify({ status: instance.status(), settings: instance.settings() })).not.toContain(token)

    await shutdown(instance)
    expect(await filesContaining(home.root, token)).toEqual([])

    // 重启后从凭据服务 hydrate，状态库没有可读来源，也不再重写。
    const again = await boot(home, creds)
    expect(contribution(again)).toMatchObject({ token_verdict: 'valid' })
    expect(tokenSetCalls(creds)).toHaveLength(1)
    await shutdown(again)
  })

  it('keeps the legacy token when migrating it to credentials fails', async () => {
    const home = await newHome()
    const initial = credentials()
    const first = await boot(home, initial)
    const token = first.selfToken()
    await shutdown(first)
    await seedLegacyToken(home, token)

    const failing = credentials()
    failing.service.set = async () => { throw new Error('credential vault unavailable') }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const second = await boot(home, failing)
      // 迁移失败不能删掉唯一副本：内存仍可用，旧行保留给下次启动重试，并记一条告警。
      expect(contribution(second)).toMatchObject({ token_verdict: 'valid' })
      expect(licenseValue(home, 'token')).toBe(token)
      expect(warn).toHaveBeenCalled()
      await shutdown(second)
    } finally {
      warn.mockRestore()
    }

    // 凭据服务恢复后，下次启动完成迁移并清空旧行。
    const recovered = credentials()
    const third = await boot(home, recovered)
    expect(recovered.values.get(ORIGIN_TOKEN_REF)).toBe(token)
    expect(contribution(third)).toMatchObject({ token_verdict: 'valid' })
    expect(licenseValue(home, 'token')).toBe('')
    await shutdown(third)
  })

  it('keeps the stored credential when a stale legacy token is also present', async () => {    const home = await newHome()
    const creds = credentials()
    const first = await boot(home, creds)
    const token = first.selfToken()
    await shutdown(first)
    // 凭据服务里已经有有效令牌；状态库里还残留一枚旧明文。
    creds.values.set(ORIGIN_TOKEN_REF, token)
    const stale = 'stale-plaintext-token-must-disappear'
    await seedLegacyToken(home, stale)

    const second = await boot(home, creds)
    // 凭据服务优先：旧值既不覆盖存储值，也不再写一次。
    expect(creds.values.get(ORIGIN_TOKEN_REF)).toBe(token)
    expect(tokenSetCalls(creds)).toEqual([])
    // 旧字段照样删除；内存令牌来自凭据服务（旧明文不可验签，若被采用则为 malformed）。
    expect(licenseValue(home, 'token')).toBe('')
    expect(contribution(second)).toMatchObject({ token_verdict: 'valid' })

    await shutdown(second)
    expect(await filesContaining(home.root, stale)).toEqual([])
  })
})

describe('license gate legacy token fallback', () => {
  async function openGate(home: Home): Promise<{ gate: LicenseGate; state: BigdataState }> {
    const state = await BigdataState.open(join(home.base, 'state.db'))
    // tokenValue 不碰分片与设置，这里只关心令牌来源
    const gate = new LicenseGate(state, {} as never, () => ({} as never))
    return { gate, state }
  }

  it('falls back to the legacy row only while migration is pending', async () => {
    const home = await newHome()
    const { gate, state } = await openGate(home)
    try {
      state.setLicense('token', 'legacy-token')
      // 迁移未完成：内存令牌与旧行同值，旧行是唯一副本，继续回退使用。
      gate.hydrateToken('legacy-token')
      expect(gate.tokenValue()).toBe('legacy-token')
      // 凭据服务已给出新令牌、旧行只是残留：不再回退读库。
      gate.hydrateToken('credential-token')
      expect(gate.tokenValue()).toBe('credential-token')
      // 内存无令牌且迁移不待做：不读旧行（旧行留给下次启动迁移）。
      gate.hydrateToken('')
      expect(gate.tokenValue()).toBe('')
    } finally {
      state.close()
    }
  })

  it('tightens the WAL and SHM file permissions', async () => {
    if (process.platform === 'win32') return
    const home = await newHome()
    const file = join(home.base, 'state.db')
    const state = await BigdataState.open(file)
    try {
      await Promise.all([`${file}-wal`, `${file}-shm`].map(sidecar => chmod(sidecar, 0o644)))
      const gate = new LicenseGate(state, {} as never, () => ({} as never))
      gate.hydrateToken('')
      for (const sidecar of [`${file}-wal`, `${file}-shm`]) {
        expect((await stat(sidecar)).mode & 0o777).toBe(0o600)
      }
    } finally {
      state.close()
    }
  })
})
