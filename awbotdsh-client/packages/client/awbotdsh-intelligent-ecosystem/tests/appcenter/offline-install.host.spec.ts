import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash, generateKeyPairSync, sign as signBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'
import { zipSync, strToU8 } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { registerAppCenterRoutes } from '../../src/appcenter/routes.ts'
import { saveSources } from '../../src/appcenter/config.ts'
import { GitHubAppCenterSource } from '../../src/appcenter/source.ts'
import { canonicalJson } from '../../src/p2p/crypto.ts'

type Handler = WebRoute['handler']
type Peer = Parameters<Handler>[2]

function request(method: string, body?: unknown): IncomingMessage {
  const payload = body === undefined ? [] : [JSON.stringify(body)]
  return Object.assign(Readable.from(payload), { method, url: '/api/awbotdsh/ecosystem/appcenter', headers: {} }) as IncomingMessage
}

function reply() {
  let status = 0
  let text = ''
  const res = {
    writeHead(code: number) { status = code; return this },
    end(chunk?: string) { text += chunk ?? ''; return this },
  } as unknown as ServerResponse
  return { res, status: () => status, json: () => JSON.parse(text) as Record<string, unknown> }
}

function harness(): Handler {
  const routes = new Map<string, WebRoute>()
  const ctx = new Context()
  Object.defineProperty(ctx, 'effect', { value: (callback: () => unknown) => { callback(); return () => {} } })
  Object.defineProperty(ctx, 'webServer', {
    value: { register: (route: WebRoute) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
  })
  registerAppCenterRoutes(ctx)
  const handler = routes.get('/api/awbotdsh/ecosystem/appcenter')?.handler
  if (!handler) throw new Error('route missing')
  return handler
}

const peer = { principal: { kind: 'owner' } } as unknown as Peer

let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ec-appcenter-offline-'))
  process.env.DSH_HOME = root
})
afterEach(async () => {
  delete process.env.DSH_HOME
  await rm(root, { recursive: true, force: true })
})

describe('应用中心离线安装', () => {
  it('预置索引缓存与包缓存即可安装，无需联网', async () => {
    await saveSources([{ owner: 'owner', repo: 'repo' }])
    const market = join(root, 'awbotdsh-ecosystem', 'market')
    const reader = new GitHubAppCenterSource({ cacheDir: join(market, 'index') })
    const spec = { owner: 'owner', repo: 'repo', refKind: 'latest' as const }
    await mkdir(join(market, 'index'), { recursive: true })
    const bytes = zipSync({ 'index.html': strToU8('<h1>hi</h1>') })
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const entry = {
      appId: 'app_demo',
      name: 'Demo',
      version: '1.0.0',
      runtime: 'G1',
      entry: 'index.html',
      size: bytes.byteLength,
      sha256,
      download: 'https://github.com/owner/repo/releases/download/v1/demo.zip',
      permissions: {},
      p2pContribution: 'required' as const,
    }
    await writeFile(reader.cacheFileOf(spec), JSON.stringify({
      schema: 1,
      url: 'https://github.com/owner/repo/releases/latest/download/appcenter-index.json',
      etag: '"1"',
      fetchedAt: new Date().toISOString(),
      index: { schema: 1, apps: [entry] },
    }), 'utf8')
    await mkdir(join(market, 'packages'), { recursive: true })
    await writeFile(join(market, 'packages', `${sha256}.zip`), bytes)

    const handler = harness()
    const list = reply()
    await handler(request('GET'), list.res, peer)
    expect(list.status()).toBe(200)
    expect(list.json()).toMatchObject({ apps: [{ app: { appId: 'app_demo' } }] })

    const installed = reply()
    await handler(request('POST', { action: 'install', appId: 'app_demo' }), installed.res, peer)
    expect(installed.status()).toBe(200)
    const html = await readFile(join(root, 'awbotdsh-ecosystem', 'apps', 'app_demo', '1.0.0', 'index.html'), 'utf8')
    expect(html).toBe('<h1>hi</h1>')

    const after = reply()
    await handler(request('GET'), after.res, peer)
    expect(after.json()).toMatchObject({ installed: [{ appId: 'app_demo', version: '1.0.0' }] })
  })

  it('官方源签名匹配才展示，密钥不匹配则忽略来源', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
    const market = join(root, 'awbotdsh-ecosystem', 'market')
    const reader = new GitHubAppCenterSource({ cacheDir: join(market, 'index') })
    const spec = { owner: 'owner', repo: 'repo', refKind: 'latest' as const }
    await mkdir(join(market, 'index'), { recursive: true })
    const entry = {
      appId: 'app_demo',
      name: 'Demo',
      version: '1.0.0',
      runtime: 'G1',
      entry: 'index.html',
      size: 10,
      sha256: 'a'.repeat(64),
      download: 'https://github.com/owner/repo/releases/download/v1/demo.zip',
      permissions: {},
      p2pContribution: 'required' as const,
    }
    const body = { schema: 1, apps: [entry] }
    const signature = signBytes(null, Buffer.from(canonicalJson(body), 'utf8'), privateKey).toString('base64url')
    await writeFile(reader.cacheFileOf(spec), JSON.stringify({
      schema: 1,
      url: 'https://github.com/owner/repo/releases/latest/download/appcenter-index.json',
      etag: '"1"',
      fetchedAt: new Date().toISOString(),
      index: { ...body, signature },
    }), 'utf8')

    await saveSources([{ owner: 'owner', repo: 'repo', official: true, pubKey: pem }])
    const handler = harness()
    const ok = reply()
    await handler(request('GET'), ok.res, peer)
    expect(ok.json().apps).toHaveLength(1)

    const wrongPem = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }).toString()
    await saveSources([{ owner: 'owner', repo: 'repo', official: true, pubKey: wrongPem }])
    const denied = reply()
    await handler(request('GET'), denied.res, peer)
    expect(denied.json().apps).toHaveLength(0)
    expect((denied.json().sourceErrors as unknown[]).length).toBeGreaterThan(0)
  })
})
