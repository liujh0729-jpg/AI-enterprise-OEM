import { createHash, generateKeyPairSync, sign as edSign } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bytesOf, canonicalJson, decodeSignature, verifyEd25519 } from '../src/p2p/crypto.ts'
import { LicenseGate } from '../src/bigdata/license.ts'
import { P2PError, failureMessage, toP2PError } from '../src/bigdata/errors.ts'
import { registerBigdataMcp } from '../src/bigdata/mcp.ts'
import { Watermarker } from '../src/p2p/watermark.ts'
import { hasScope, needsRenewal, claimsOf, verifyToken } from '../src/p2p/token.ts'
import { defaultBigdataSettings, normalizeBigdataSettings, overlayFile, saveBigdataSettings, bigdataSettingsFile } from '../src/bigdata/settings.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import { ShardStore } from '../src/bigdata/shard-store.ts'
import { bigdataTools } from '../src/bigdata/tools.ts'
import { BIGDATA_APPLICATION_ID } from '../src/bigdata/constants.ts'

const keyPair = generateKeyPairSync('ed25519')
const privatePem = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const der = Buffer.from(keyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString().replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64')
const RAW = der.subarray(der.length - 32)
const PUBKEY = RAW.toString('base64')

let home = ''
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bigdata-micro-'))
  process.env.DSH_HOME = home
})
afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(home, { recursive: true, force: true })
})

function token(claims: Record<string, unknown>, key = privatePem): string {
  const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', pk: PUBKEY })).toString('base64url')
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return `${header}.${payload}.${edSign(null, Buffer.from(`${header}.${payload}`), key).toString('base64url')}`
}

describe('micro edge coverage', () => {
  it('errors: unknown codes and non-Error messages stay readable', () => {
    expect(toP2PError('', 'boom').message).toBe('P2P_UPSTREAM_UNAVAILABLE: UNKNOWN boom')
    expect(failureMessage('plain')).toBe('plain')
    expect(failureMessage(new Error('e'))).toBe('e')
  })

  it('crypto: rejects malformed signatures, bad keys and undefined canonical values', () => {
    expect(decodeSignature('bad')).toBeNull()
    expect(decodeSignature('')).toBeNull()
    expect(verifyEd25519('m', Buffer.alloc(64).toString('base64'), Buffer.alloc(3))).toBe(false)
    expect(canonicalJson(undefined)).toBe('null')
    expect(canonicalJson('x')).toBe('"x"')
    expect(bytesOf('abc')).toBe(3)
    expect(bytesOf(new Uint8Array([1, 2]))).toBe(2)
  })

  it('token: every malformed payload shape is rejected', () => {
    const now = Date.now()
    const seconds = Math.floor(now / 1000)
    expect(verifyToken('a.!!!.c', PUBKEY, now).verdict).toBe('malformed')
    const notJson = `h.${Buffer.from('x').toString('base64url')}.s`
    expect(verifyToken(notJson, PUBKEY, now).verdict).toBe('malformed')
    expect(verifyToken(token({}), PUBKEY, now).verdict).toBe('malformed')
    expect(verifyToken(token({ sub: 'p', iat: 'x', exp: 1, jti: 'j' }), PUBKEY, now).verdict).toBe('malformed')
    expect(verifyToken(token({ sub: 'p', iat: seconds, exp: seconds + 100, jti: 'j' }), '', now).verdict).toBe('bad_signature')
    const valid = verifyToken(token({ sub: 'p', scope: ['query'], iat: seconds, exp: seconds + 100, jti: 'j' }), PUBKEY, now)
    expect(claimsOf(valid)?.sub).toBe('p')
    expect(hasScope({ verdict: 'expired', claims: null, seconds_left: 0 }, 'query')).toBe(false)
    expect(needsRenewal({ verdict: 'missing', claims: null, seconds_left: 0 })).toBe(true)
    expect(claimsOf({ verdict: 'missing', claims: null, seconds_left: 0 })).toBeNull()
  })

  it('token: self-auth binds sub to the header key and rejects forgery', () => {
    const seconds = Math.floor(Date.now() / 1000)
    const peer = createHash('sha256').update(RAW).digest('hex').slice(0, 40)
    const real = token({ sub: peer, scope: ['query'], verified: 'self', iat: seconds - 1, exp: seconds + 100, jti: 'j' })
    expect(verifyToken(real, '', Date.now(), { allowUnsigned: true }).verdict).toBe('valid')
    // 只改 sub 冒充他人：公钥派生的 peer_id 对不上
    const forged = token({ sub: 'f'.repeat(40), scope: ['query'], verified: 'self', iat: seconds - 1, exp: seconds + 100, jti: 'j' })
    expect(verifyToken(forged, '', Date.now(), { allowUnsigned: true }).verdict).toBe('bad_signature')
    // 无签名段
    expect(verifyToken(real.replace(/\.[^.]+$/, '.'), '', Date.now(), { allowUnsigned: true }).verdict).toBe('bad_signature')
  })

  it('watermark: caches the handle, filters traces and purges safely', async () => {
    const file = join(home, 'wm.sqlite')
    const wm = new Watermarker(file, 'peer-1')
    const code = await wm.record({ dataset: 'd', requester: 'r', scene: 's', filters: { a: 1 }, rows: [{ id: '1' }] })
    await wm.record({ dataset: 'd', requester: 'r2', scene: 's', filters: {}, rows: [] })
    expect(await wm.traces({ code })).toHaveLength(1)
    expect(await wm.traces({ requester: 'r2' })).toHaveLength(1)
    expect(await wm.traces({})).toHaveLength(2)
    // 非法 limit 不能拼进 SQL：NaN/负数一律回落到合法区间
    expect(await wm.traces({ limit: Number.NaN })).toHaveLength(2)
    expect(await wm.traces({ limit: -5 })).toHaveLength(1)
    await wm.purge()
    wm.close()
  })

  it('license: covers revoked flags, missing peer and expired network codes', async () => {
    const state = await BigdataState.open(join(home, 'state.db'))
    const store = await ShardStore.create(state, join(home, 'shards'), 8 * 1024 * 1024)
    const settings = { ...defaultBigdataSettings(), enabled: true, originPubkey: PUBKEY }
    const gate = new LicenseGate(state, store, () => settings)
    try {
      expect(gate.isRevoked('')).toBe(false)
      expect(gate.revocationSeq()).toBe(0)
      state.setLicense('revoked', '1')
      state.setLicense('peer_id', 'p2p_x')
      expect(gate.isRevoked('p2p_x')).toBe(true)
      state.setLicense('revoked', '0')

      state.setLicense('last_heartbeat_at', 'not-a-date')
      const stale = gate.evaluate()
      expect(stale.facts.find(fact => fact.key === 'heartbeat_fresh')?.detail).toContain('尚无心跳')
      expect(() => gate.requireNetwork('query')).toThrow()

      // 过期令牌：本机存储齐备时仍因令牌过期拒绝联机
      const shardPath = join(home, 'shards', 'd', 'city', 'aa', 'r1.sqlite')
      await ShardStore.create(state, join(home, 'shards'), 8 * 1024 * 1024)
      const { mkdir, writeFile } = await import('node:fs/promises')
      await mkdir(join(home, 'shards', 'd', 'city', 'aa'), { recursive: true })
      await writeFile(shardPath, 'x')
      const local = {
        shard_id: 'd/city/aa/r1', dataset: 'd', dim_key: 'city', dim_value: 'c', dim_hash: 'aa', revision: 1,
        rows: 1, bytes: 1, path: shardPath, sqlite_sha256: '', merkle_root: '', piece_size: 1, piece_count: 0,
        status: 'active' as const, declared: 1, last_verified_at: new Date().toISOString(), last_queried_at: '', created_at: new Date().toISOString(),
      }
      state.run(
        `INSERT INTO shards (shard_id, dataset, dim_key, dim_value, dim_hash, revision, row_count, bytes, path, sqlite_sha256, merkle_root, piece_size, piece_count, status, declared, last_verified_at, last_queried_at, created_at)
         VALUES (?, ?, ?, ?, ?, 1, 1, 1, ?, '', '', 1, 0, 'active', 1, ?, '', ?)`,
        local.shard_id, 'd', 'city', 'c', 'aa', shardPath, local.last_verified_at, local.created_at,
      )
      gate.setListening(true)
      gate.markHeartbeat()
      const seconds = Math.floor(Date.now() / 1000)
      // 自认证令牌：header 带公钥并真签名，sub 必须等于 sha256(公钥) 派生的 peer_id
      const selfPeer = createHash('sha256').update(RAW).digest('hex').slice(0, 40)
      const selfToken = (exp: number): string => token({ sub: selfPeer, scope: ['query'], verified: 'self', iat: seconds - 10, exp, jti: 'j' })
      void gate.setToken(selfToken(seconds + 300), '0', ['query'])
      const live = gate.evaluate()
      expect(live.allowed).toBe(true)
      expect(live.token_verdict).toBe('valid')
      // 过期后联机被拒，但本机已持有的数据仍可查
      void gate.setToken(selfToken(seconds - 100), '0', ['query'])
      const expired = gate.evaluate()
      expect(expired.allowed).toBe(true)
      expect(expired.network_error_code).toBe('P2P_TOKEN_EXPIRED')
    } finally {
      store.close()
      state.close()
    }
  })

  it('settings: fallbacks for empty ids and string numbers', async () => {
    expect(overlayFile('///')).toBe(join(home, 'awbotdsh-ecosystem', 'bigdata', 'wm_self.sqlite'))
    const normalized = normalizeBigdataSettings({ bootstrap: 'ftp://x, http://seed.example.com/', peerPort: '47999', originBase: 42 }, defaultBigdataSettings())
    expect(normalized.bootstrap).toEqual(['http://seed.example.com'])
    expect(normalized.peerPort).toBe(47999)
    // 不内置平台域名：非法的 originBase 回落为空串
    expect(normalized.originBase).toBe('')
    // 旧版误存成母机的平台域名同样按未配置处理；母机不是域名入口。
    expect(normalizeBigdataSettings({ originBase: 'https://api.aiworkin.com' }, defaultBigdataSettings()).originBase).toBe('')
    const saved = await saveBigdataSettings({ originPubkey: RAW.toString('base64url') })
    expect(saved.originPubkey).toContain('=')
    expect(saved.originPubkey.length).toBe(44)
    expect(bigdataSettingsFile()).toContain('settings.json')
  })

  it('state-db: binds booleans/objects, prunes old stats and refuses future versions', async () => {
    const state = await BigdataState.open(join(home, 'state.db'))
    state.setMeta('flag', 'x')
    state.run('UPDATE meta SET value = ? WHERE key = ?', true, 'flag')
    expect(['1', '1.0']).toContain(state.metaValue('flag'))
    state.run('UPDATE meta SET value = ? WHERE key = ?', { a: 1 }, 'flag')
    expect(state.metaValue('flag')).toBe('{"a":1}')
    state.run('INSERT INTO stats (day, served_q) VALUES (?, ?)', '2000-01-01', 1)
    expect(state.pruneStats(1)).toBe(1)
    state.close()
    state.close()
    expect(() => { state.checkpoint() }).not.toThrow()

    const future = join(home, 'future.db')
    const raw = new DatabaseSync(future)
    raw.exec(`PRAGMA application_id = ${BIGDATA_APPLICATION_ID}; PRAGMA user_version = 99`)
    raw.close()
    await expect(BigdataState.open(future)).rejects.toThrow(/高于当前插件支持/)
  })

  it('tools: renders escaped json and reports non-protocol failures', async () => {
    const service = {
      datasets: () => ({ html: '<a>&</a>' }),
      shardStatus: () => ({}),
      networkStats: () => ({}),
      query: () => { throw new Error('boom') },
      report: () => { throw new Error('boom') },
    }
    const tools = bigdataTools(service as never)
    const datasets = tools.find(tool => tool.name === 'bigdata_datasets')
    if (!datasets) throw new Error('missing')
    const value = await datasets.execute({}, {} as never) as JsonValue
    const rendered = datasets.output.render({}, value)
    const [block] = rendered
    if (block?.type !== 'text') throw new Error('text block missing')
    expect(block.text).toContain('\\u003c')
    const failed = await tools.find(tool => tool.name === 'bigdata_query')?.execute({ dataset: 'd' }, {} as never) as { error_code: string }
    expect(failed.error_code).toBe('BIGDATA_ERROR')
    const report = await tools.find(tool => tool.name === 'bigdata_report')?.execute({ dataset: 'd', payload: {}, provenance: {} }, {} as never) as { error_code: string }
    expect(report.error_code).toBe('BIGDATA_ERROR')
  })

  it('mcp: rejects oversize bodies and tolerates non-string methods', async () => {
    const service = {
      acceptsToken: () => true,
      datasets: () => ({}),
      query: async () => ({}),
      shardStatus: () => ({}),
      report: async () => ({}),
      networkStats: () => ({}),
    }
    const ctx = new Context()
    Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
    const routes: WebRoute[] = []
    ctx.provide('webServer', { register(route: WebRoute) { routes.push(route); return () => {} } } as never)
    registerBigdataMcp(ctx, service as never)
    const route = routes[0]
    if (!route) throw new Error('missing mcp route')
    const reply = (): {
      res: { writeHead: (s: number) => unknown; end: (b?: string) => void }
      status: () => number
      text: () => string
    } => {
      let status = 0
      let body = ''
      return {
        res: { writeHead(code: number) { status = code; return this }, end(chunk?: string) { body += chunk ?? '' } },
        status: () => status,
        text: () => body,
      }
    }
    const request = (method: string, body: string): never => Object.assign(Readable.from([body]), { method, url: '/intelligent-work/mcp', headers: { authorization: 'Bearer k' } }) as never
    const big = reply()
    await route.handler(request('POST', 'x'.repeat(300 * 1024)), big.res as never)
    expect(big.status()).toBe(400)
    const odd = reply()
    await route.handler(request('POST', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 42 })), odd.res as never)
    expect(odd.text()).toContain('-32601')
    expect(() => new P2PError('P2P_NO_LICENSE')).not.toThrow()
  })

  it('mcp: declares scene required for query and guides non-protocol failures', async () => {
    const service = {
      acceptsToken: () => true,
      query: async () => { throw new Error('boom') },
    }
    const ctx = new Context()
    Object.defineProperty(ctx, 'effect', { value: (fn: () => unknown) => { fn() } })
    const routes: WebRoute[] = []
    ctx.provide('webServer', { register(route: WebRoute) { routes.push(route); return () => {} } } as never)
    registerBigdataMcp(ctx, service as never)
    const route = routes[0]
    if (!route) throw new Error('missing mcp route')
    let body = ''
    const res = { writeHead: () => res, end: (chunk?: string) => { body += chunk ?? '' } }
    const request = (payload: unknown): never => Object.assign(Readable.from([JSON.stringify(payload)]), { method: 'POST', url: '/intelligent-work/mcp', headers: { authorization: 'Bearer k' } }) as never
    // MCP 调用方不是 owner/tool，scene 必须由 schema 声明为必填
    await route.handler(request({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), res as never)
    const tools = (JSON.parse(body) as { result: { tools: Array<{ name: string; inputSchema: { required?: string[] } }> } }).result.tools
    expect(tools.find(tool => tool.name === 'bigdata_query')?.inputSchema.required).toEqual(['dataset', 'scene'])
    body = ''
    await route.handler(request({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'bigdata_query', arguments: { dataset: 'd', scene: 's' } } }), res as never)
    const result = (JSON.parse(body) as { result: { isError: boolean; content: Array<{ text: string }> } }).result
    expect(result.isError).toBe(true)
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toMatchObject({ error_code: 'BIGDATA_ERROR', guidance: expect.stringContaining('P2P 设置') as unknown as string })
  })
})
