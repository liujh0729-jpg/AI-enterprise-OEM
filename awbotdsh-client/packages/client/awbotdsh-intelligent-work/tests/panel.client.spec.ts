// @vitest-environment jsdom
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import ts from 'typescript'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const runScript = (source: string): void => {
  window.eval(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText)
}

const panelDir = resolve(import.meta.dirname, '../panel')

const statePayload = {
  enabled: true,
  origin_base: 'http://origin.test',
  contribute_back: false,
  bootstrap: ['http://seed.test'],
  node: { peer_id: 'a'.repeat(40), public_key: 'k', role: 'partial' },
  dht: { nodes: 3, records: 1 },
  contribution: {
    joined: true,
    token_verdict: 'valid',
    token_seconds_left: 3600,
    shards_held: 1,
    shards_verified: 1,
    held_bytes: 675840,
    facts: [
      { key: 'shards_held', satisfied: true, detail: '持有 1 片' },
      { key: 'seeding_online', satisfied: true, detail: '在线' },
    ],
    guidance_zh: '',
  },
  disk: { used: 675840, limit: 2 * 1024 * 1024 * 1024 },
  listen: { ok: true, port: 47654 },
  queue: [],
  holdings: [{ shard_id: 'demo/city/aaaa/r1', dataset: 'demo', revision: 1, bytes: 675840, status: 'active', declared: true }],
  datasets: [{ dataset: 'demo', label: '演示', shards: 1, bytes: 675840, delta_seq: 0 }],
  registry_version: 2,
  ingestion: { queued: 0, sent: 0, failed: 0 },
  stats: { served_q: 3, sent_bytes: 100, recv_bytes: 200, online_s: 60 },
  last_sync: { at: '2026-12-04T00:00:00.000Z', error: '' },
}

const datasetsPayload = {
  registry_version: 2,
  datasets: [{
    dataset: 'demo', label: '演示', local_shards: 1, manifest_shards: 1, local_bytes: 675840,
    filter_fields: [{ key: 'city', label: '城市' }], manifest_verified: true,
  }],
}

const insightState = {
  scope: 'hotspot',
  settings: { appearance: 'light', collectionEnabled: true, autoCollectEnabled: true, maxItemsPerRun: 10, mediaApiEnabled: false },
  modelCatalog: { providers: [], defaultSelection: null },
  meta: { limits: { maxItemsPerRunLimit: 50 } },
  counts: { contents: 0, products: 0, activeSources: 0 },
  analysis: { contents: 0, days: 7, hotspots: [], stageDistribution: [], platformDistribution: [], newContent24h: 0 },
}

function stubFetch(url: string): Promise<Response> {
  const payload = url.includes('/api/link/')
    ? {}
    : url.includes('/api/intelligent-work/bigdata/datasets')
      ? datasetsPayload
      : url.includes('/api/intelligent-work/bigdata/')
        ? statePayload
        : insightState
  return Promise.resolve({
    ok: true,
    status: 200,
    json: async () => payload,
  } as Response)
}

async function settle(assertion: () => void): Promise<void> {
  await vi.waitFor(assertion, { timeout: 2000, interval: 20 })
}

beforeAll(async () => {
  document.body.innerHTML = '<div id="app"></div><div id="modal-root"></div><div id="toast-root"></div>'
  const locales = await readFile(resolve(panelDir, 'locales.ts'), 'utf8')
  const app = await readFile(resolve(panelDir, 'app.ts'), 'utf8')
  vi.stubGlobal('fetch', vi.fn((input: string | URL) => stubFetch(String(input))))
  runScript(locales)
  runScript(app)
  await new Promise(resolve => setTimeout(resolve, 50))
})

describe('bigdata panel tab', () => {
  it('renders the bigdata navigation entry and its overview', async () => {
    // 首页工具卡片：进入「大数据」
    const card = [...document.querySelectorAll('article.feature-card')].find(item => item.querySelector('h3')?.textContent === '大数据')
    expect(card).toBeTruthy()
    card?.querySelector('button.btn.primary')?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await settle(() => {
      if (!document.body.textContent?.includes('义务履行情况')) throw new Error('overview not rendered yet')
    })
    expect(document.body.textContent).toContain('持有分片')
    expect(document.body.textContent).toContain('http://seed.test')
  })

  it('switches to datasets and shards tabs', async () => {
    const clickTab = async (label: string): Promise<void> => {
      const tab = [...document.querySelectorAll('button.tab')].find(button => button.textContent === label)
      tab?.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    await clickTab('数据集')
    await settle(() => {
      if (!document.body.querySelector('table')) throw new Error('datasets table not rendered yet')
    })
    expect(document.body.textContent).toContain('演示')
    await clickTab('分片')
    await settle(() => {
      if (!document.body.textContent?.includes('demo/city/aaaa/r1')) throw new Error('holdings not rendered yet')
    })
    expect(document.body.textContent).toContain('下载队列')
  })
})

