import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { provideCapabilities } from '../../src/capabilities/registry.ts'

const sha = 'a'.repeat(64)

function fakes (): Parameters<typeof provideCapabilities>[1] {
  const daily = {
    word: {
      list: () => [{ id: 1, title: 'Word', updatedAt: '2026-01-01' }],
      create: async () => ({ id: 2, title: 'Word 2', updatedAt: '2026-01-02' }),
      export: () => ({ filename: 'word.docx', type: 'application/docx', body: 'docx' }),
    },
    ppt: {
      list: () => [{ id: 3, title: 'Deck', updatedAt: '2026-01-03' }],
      create: async () => ({ id: 4, title: 'Deck 2', updatedAt: '2026-01-04' }),
      export: () => ({ filename: 'deck.pptx', type: 'application/pptx', body: 'pptx' }),
    },
    excel: {
      list: () => [{ id: 5, title: 'Book', updatedAt: '2026-01-05' }],
      importXlsx: async () => ({ id: 6, title: 'Book 2', updatedAt: '2026-01-06' }),
      exportXlsx: () => ({ filename: 'book.xlsx', type: 'application/xlsx', body: 'xlsx' }),
      exportCsv: () => ({ filename: 'book.csv', type: 'text/csv', body: 'csv' }),
    },
    mindmap: {
      list: () => [{ id: 'm1', title: 'Map', updatedAt: '2026-01-07' }],
      create: async () => ({ id: 'm2', title: 'Map 2', updatedAt: '2026-01-08' }),
      importXmindBytes: async () => ({ id: 'm3', title: 'Imported', updatedAt: '2026-01-09' }),
      export: async () => ({ filename: 'map.svg', type: 'image/svg+xml', body: '<svg/>' }),
    },
    flowchart: {
      list: () => [{ id: 'f1', title: 'Flow', updatedAt: '2026-01-10' }],
      create: async () => ({ id: 'f2', title: 'Flow 2', updatedAt: '2026-01-11' }),
      export: async () => ({ filename: 'flow.svg', type: 'image/svg+xml', body: '<svg/>' }),
    },
    prototype: {
      list: () => [{ id: 'p1', title: 'Proto', updatedAt: '2026-01-12' }],
      create: async () => ({ id: 'p2', title: 'Proto 2', updatedAt: '2026-01-13' }),
      importRp: async () => ({ id: 'p3', title: 'Imported', updatedAt: '2026-01-14' }),
      thumbnailSvg: async () => '<svg/>',
      export: async () => ({ filename: 'proto.html', type: 'text/html', body: '<html/>' }),
    },
    code: {
      listProjects: () => [{ id: 7, name: 'app', path: 'C:/app', kind: 'node', updatedAt: '2026-01-15' }],
      state: async () => ({ runs: [{ id: 8, projectId: 7, kind: 'dev', command: 'npm run dev', status: 'running', exitCode: null, startedAt: '2026-01-16' }] }),
      startRun: async () => ({ id: 9, projectId: 7, kind: 'dev', command: 'npm run dev', status: 'running', exitCode: null, startedAt: '2026-01-17' }),
      stopRun: async () => ({ id: 9, projectId: 7, kind: 'dev', command: 'npm run dev', status: 'stopped', exitCode: 0, startedAt: '2026-01-17', endedAt: '2026-01-18' }),
      artifacts: async () => [{ path: '/a', name: 'a', size: 1, updatedAt: '2026-01-19' }],
    },
  } as never
  const knowledge = { context: () => 'ctx', projects: () => [{ name: 'kb', count: 1 }] } as never
  const mail = {
    engine: {
      handle: async (action: string) => action === 'accounts' ? [{ id: 'a1', name: 'Mail', email: 'm@example.com', protocol: 'IMAP', enabled: true }] : {},
      sync: async () => ({ synced: 1 }),
    },
  } as never
  const assets = {
    networkDownload: async () => ({ path: '/tmp/a', sha256: sha, bytes: 1, pieces: 1, endpoint: 'origin' }),
    shareInfo: () => ({ ok: true }),
  } as never
  const p2p = {
    node: () => null,
    publish: async () => 1,
    find: async () => [],
    publishAsset: async () => ({ recordKey: 'k', stored: 1 }),
    findAssets: async () => [],
    searchAssets: async () => [],
    requireNetwork: async () => undefined,
  } as never
  const tickets = { epoch: 0, issue: () => 'ticket', verify: async () => ({ ok: true }), revokeEpoch: () => 1 } as never
  const reciprocity = { require: async () => ({ ready: true }) } as never
  const ledger = { summary: () => ({}) } as never
  const appCenter = { list: () => [{ appId: 'demo', version: '1.0.0', runtime: 'G1', installedAt: '2026-01-20', sourceRepo: 'o/r' }] } as never
  return { daily, knowledge, mail, assets, p2p, tickets, reciprocity, ledger, appCenter }
}

let ctx: Context | null = null
afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = null
})

describe('capability registry', () => {
  it('maps documents and diagrams to stable refs', async () => {
    ctx = new Context()
    const assembly = provideCapabilities(ctx, fakes())
    const word = await assembly.documents.list('word')
    expect(word).toEqual([{ kind: 'word', id: '1', title: 'Word', updatedAt: '2026-01-01' }])
    const created = await assembly.documents.create('ppt', { title: 'Deck 2' })
    expect(created).toMatchObject({ kind: 'ppt', id: '4' })
    const exported = await assembly.documents.export('word', '2', 'docx')
    expect(exported.filename).toBe('word.docx')

    const imported = await assembly.diagrams.import('mindmap', new Uint8Array(), 'a.xmind')
    expect(imported).toMatchObject({ kind: 'mindmap', id: 'm3' })
    expect((await assembly.diagrams.render('prototype', 'p1')).svg).toBe('<svg/>')
  })

  it('exposes runner, content, mail, appcenter and identity', async () => {
    ctx = new Context()
    const assembly = provideCapabilities(ctx, fakes())
    expect(assembly.runner.list()).toEqual([{ id: 7, name: 'app', path: 'C:/app', kind: 'node', updatedAt: '2026-01-15' }])
    expect((await assembly.runner.runs())[0]).toMatchObject({ id: 8, status: 'running' })
    expect((await assembly.runner.start({ projectId: 7, kind: 'dev' })).id).toBe(9)

    const download = await assembly.content.download({ fileSha256: sha })
    expect(download.sha256).toBe(sha)
    expect((await assembly.mail.accounts())[0]).toMatchObject({ id: 'a1', enabled: true })
    expect(await assembly.appCenter.installed()).toEqual([
      { appId: 'demo', version: '1.0.0', runtime: 'G1', installedAt: '2026-01-20', sourceRepo: 'o/r' },
    ])
    expect(assembly.identity.issueTicket('download', 'target', 60)).toBe('ticket')
    expect(await assembly.identity.verifyTicket('ticket', 'download', 'target')).toEqual({ ok: true })
  })

  it('registers every advertised capability service', () => {
    ctx = new Context()
    provideCapabilities(ctx, fakes())
    for (const name of [
      'awbotdshDocuments', 'awbotdshDiagrams', 'awbotdshRunner',
      'awbotdshContent', 'awbotdshMail', 'awbotdshAppCenter', 'awbotdshIdentity',
    ]) {
      expect(ctx.get(name)).toBeDefined()
    }
  })
})
