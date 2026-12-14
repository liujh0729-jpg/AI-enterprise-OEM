import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MarketingService } from '../../src/awb-marketing/service.ts'

const directories: string[] = []
const previousHome = process.env.DSH_HOME

function fakeContext (): Context {
  const ctx = new Context()
  ctx.provide('credentials', {
    describe: async () => ({ configured: false, writable: true, masked: '' }),
    resolve: async () => undefined,
    set: async () => undefined,
    unset: async () => undefined,
  } as never)
  ctx.provide('llm', {
    listProviders: () => [],
    listModels: async () => [],
    prepareCall: async () => { throw new Error('unexpected model call') },
  } as never)
  ctx.provide('agentDefaultModel', { currentSelection: () => null } as never)
  return ctx
}

async function marketing (fetchImpl: typeof fetch): Promise<MarketingService> {
  const home = await mkdtemp(join(tmpdir(), 'marketing-seo-'))
  directories.push(home)
  process.env.DSH_HOME = home
  return MarketingService.create(fakeContext(), { fetchImpl })
}

/** 最小响应桩：统一出站出口只读 status/ok/headers/text。 */
function stub (status: number, body: string, contentType = 'text/html'): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => name.toLowerCase() === 'content-type' ? contentType : null },
    text: async () => body,
  } as unknown as Response
}

interface AuditPageRow {
  url: string
  fetchStatus: string
  title: string
}

async function auditPages (app: MarketingService): Promise<AuditPageRow[]> {
  const state = await app.seoState() as { pages: AuditPageRow[] }
  return state.pages
}

afterEach(async () => {
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

/** net 只会把字符串地址交给 fetch；桩里按字符串取地址。 */
function urlOf (input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
}

describe('SEO audit through the outbound net', () => {
  it('keeps BLOCKED and NON_HTML classification for non-2xx and non-HTML answers', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = urlOf(input)
      if (url.startsWith('https://blocked.test/')) return stub(403, '<html><head><title>拒绝</title></head><body>forbidden</body></html>')
      return stub(200, '{"ok":true}', 'application/json')
    })
    const app = await marketing(fetchImpl)
    try {
      const blocked = await app.saveSeoProject({ domain: 'blocked.test' })
      await app.runSeoAudit({ projectId: blocked.id, startUrl: 'https://blocked.test/', maxPages: 1 })
      expect((await auditPages(app))[0]).toMatchObject({ fetchStatus: 'BLOCKED', title: '拒绝' })

      const json = await app.saveSeoProject({ domain: 'json.test' })
      await app.runSeoAudit({ projectId: json.id, startUrl: 'https://json.test/', maxPages: 1 })
      const jsonPage = (await auditPages(app))[0]
      expect(jsonPage?.fetchStatus).toBe('NON_HTML')
    } finally {
      app.dispose()
    }
  })

  it('records transport failures as ERROR and follows same-origin links on success only', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = urlOf(input)
      if (url === 'https://example.test/') {
        return stub(200, '<html><head><title>首页</title></head><body><a href="/about">关于</a><a href="https://other.test/x">外链</a></body></html>')
      }
      if (url === 'https://example.test/about') {
        return stub(200, '<html><head><title>关于</title></head><body>正文</body></html>')
      }
      if (url === 'https://broken.test/') throw new Error('ECONNRESET')
      throw new Error(`unexpected fetch: ${url}`)
    })
    const app = await marketing(fetchImpl)
    try {
      const project = await app.saveSeoProject({ domain: 'example.test' })
      await app.runSeoAudit({ projectId: project.id, startUrl: 'https://example.test/', maxPages: 2 })
      const pages = await auditPages(app)
      expect(pages.map(page => page.url)).toEqual(['https://example.test/', 'https://example.test/about'])
      expect(pages.every(page => page.fetchStatus === 'OK')).toBe(true)

      const broken = await app.saveSeoProject({ domain: 'broken.test' })
      await app.runSeoAudit({ projectId: broken.id, startUrl: 'https://broken.test/', maxPages: 1 })
      expect((await auditPages(app))[0]).toMatchObject({ url: 'https://broken.test/', fetchStatus: 'ERROR' })
    } finally {
      app.dispose()
    }
  })

  it('refuses plain-http and internal audit targets without sending a request or upgrading the scheme', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      throw new Error(`unexpected fetch: ${urlOf(input)}`)
    })
    const app = await marketing(fetchImpl)
    try {
      const project = await app.saveSeoProject({ domain: 'plain.test' })
      await app.runSeoAudit({ projectId: project.id, startUrl: 'http://plain.test/', maxPages: 1 })
      const httpPage = (await auditPages(app))[0]
      expect(httpPage?.fetchStatus).toBe('ERROR')
      expect(httpPage?.url).toBe('http://plain.test/')

      const internal = await app.saveSeoProject({ domain: 'intranet.test' })
      await app.runSeoAudit({ projectId: internal.id, startUrl: 'https://127.0.0.1/', maxPages: 1 })
      expect((await auditPages(app))[0]).toMatchObject({ url: 'https://127.0.0.1/', fetchStatus: 'ERROR' })
      expect(fetchImpl).not.toHaveBeenCalled()
    } finally {
      app.dispose()
    }
  })

  it('sends the audit user agent through the injected fetch', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => stub(200, '<html><head><title>首页</title></head><body></body></html>'))
    const app = await marketing(fetchImpl)
    try {
      const project = await app.saveSeoProject({ domain: 'agent.test' })
      await app.runSeoAudit({ projectId: project.id, startUrl: 'https://agent.test/', maxPages: 1 })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      const init = fetchImpl.mock.calls[0]?.[1]
      expect(init).toMatchObject({ method: 'GET', headers: { 'user-agent': 'awbotdsh-marketing-seo/1.0' } })
    } finally {
      app.dispose()
    }
  })
})
