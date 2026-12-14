/**
 * 真实母机联调：拉起 E:\wwwroot\bigdata 的真实 p2p_service 进程，
 * 再用本插件的真实模块（DHT、Registry、Downloader、QueryEngine、IngestQueue、ProtocolClient）
 * 走一遍「入网 → 同步 → 查询 → 上报 → 纠错」的完整链路，并统计同步量。
 *
 * 母机源码不在客户端仓库里时自动跳过（CI 无该路径）。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { QueryEngine } from '../src/bigdata/engine.ts'
import { IngestQueue } from '../src/bigdata/ingest.ts'
import { LicenseGate } from '../src/bigdata/license.ts'
import { Downloader } from '../src/p2p/downloader.ts'
import { DhtNode } from '../src/p2p/dht.ts'
import { httpDhtRpc } from '../src/p2p/dht-rpc.ts'
import { hashOfRecordKey } from '../src/p2p/dht.ts'
import { recordKeyOf } from '../src/p2p/record-store.ts'
import { NodeIdentity } from '../src/p2p/identity.ts'
import { ProtocolClient } from '../src/p2p/protocol-client.ts'
import { PeerServer } from '../src/p2p/server.ts'
import { Watermarker } from '../src/p2p/watermark.ts'
import { RegistryCache } from '../src/bigdata/registry.ts'
import { defaultBigdataSettings, deltasDir, type BigdataSettings } from '../src/bigdata/settings.ts'
import { ShardStore } from '../src/bigdata/shard-store.ts'
import { BigdataState } from '../src/bigdata/state-db.ts'
import { SyncLoop } from '../src/bigdata/sync.ts'
import type { ManifestShard } from '../src/bigdata/types.ts'

const MASTER_ROOT = process.env.AWBOTDSH_MASTER_ROOT ?? 'E:/wwwroot/bigdata'
const available = existsSync(join(MASTER_ROOT, 'p2p_service', '__main__.py'))
const python = process.env.PYTHON ?? 'python'

interface Master {
  proc: ChildProcess
  base: string
  ctl: string
  pairing: string
  home: string
  admin: string
  stop: () => Promise<void>
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port
      server.close(() =>{  resolve(port) })
    })
  })
}

/** 母机应答的 JSON 报文：只保留可判空的报文对象，坏 JSON 与非对象报文按 null 处理。 */
interface MasterReply {
  status: number
  json: Record<string, unknown> | null
}

/** 母机 DHT find_value 应答的一条记录：payload 字段随记录类型变化，取回后按报文对象读取。 */
interface MasterRecord {
  payload: Record<string, unknown>
}

/** 远端报文按 unknown 收口：本测试读取的字段用下面三个窄化函数取，避免 any 扩散。 */
function objOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function recOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function arrOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function strOf(value: unknown): string {
  if (!value) return ''
  if (typeof value === 'string') return value
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

async function http(
  url: string,
  options: { method?: string; token?: string; admin?: string; body?: unknown } = {},
): Promise<MasterReply> {
  const headers: Record<string, string> = {}
  if (options.token) {
    // 控制面写请求要求协议头（防 CSRF），缺了会被中间件 403
    headers.authorization = `Bearer ${options.token}`
    headers['x-p2p-protocol'] = '2'
  }
  if (options.admin) headers['x-p2p-admin-key'] = options.admin
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(url, {
    method: options.method ?? 'GET',
    headers,
    ...options.body === undefined ? {} : { body: JSON.stringify(options.body) },
  })
  const text = await response.text()
  let json: Record<string, unknown> | null = null
  try {
    json = recOf(text ? (JSON.parse(text) as unknown) : null)
  } catch { /* 非 JSON 错误体 */ }
  return { status: response.status, json }
}

async function waitHealth(url: string, timeoutMs = 40_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const { status } = await http(url)
      if (status === 200) return
    } catch { /* 未就绪 */ }
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  throw new Error(`母机未就绪：${url}`)
}

async function startMaster(): Promise<Master> {
  const home = await mkdtemp(join(tmpdir(), 'bigdata-live-master-'))
  const data = join(home, 'data')
  await mkdir(data, { recursive: true })
  const pubPort = await freePort()
  const ctlPort = await freePort()
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // 覆盖宿主环境里可能指向常驻母机的地址：否则临时母机会对外宣告别人的地址
    P2P_SVC_PUBLIC_BASE_URL: `http://127.0.0.1:${pubPort}`,
    P2P_SVC_DHT_ADVERTISE: `http://127.0.0.1:${pubPort}`,
    // 母机仓库的 .env 指向常驻母机的签名密钥：联调必须用独立密钥，避免与常驻母机同身份
    P2P_SIGNING_KEY_PATH: join(data, 'signing.pem'),
    P2P_SVC_SIGNING_KEY_PATH: join(data, 'signing.pem'),
    P2P_SVC_STATE_DIR: join(data, 'state'),
    P2P_SVC_REPO_DIR: join(data, 'repo'),
    P2P_SVC_LEGACY_REPO_DIR: join(data, 'legacy'),
    P2P_SVC_PUBLIC_PORT: String(pubPort),
    P2P_SVC_CONTROL_PORT: String(ctlPort),
    P2P_SVC_PUBLIC_HOST: '127.0.0.1',
    P2P_SVC_PIECE_SIZE: '4096',
    P2P_SVC_ALLOW_LOOPBACK_PEERS: '1',
    // 关闭局域网发现：否则本机其它母机会被拉进路由表，同步读到的是邻居的旧数据
    P2P_SVC_LAN_DISCOVERY: '0',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    PYTHONPATH: MASTER_ROOT,
  }
  // 日志落盘便于联调时诊断母机内部状态
  const logFile = await (await import('node:fs/promises')).open(join(home, 'service.log'), 'w')
  const proc = spawn(python, ['-m', 'p2p_service', 'start'], { cwd: MASTER_ROOT, env, stdio: ['ignore', logFile.fd, logFile.fd] })
  const base = `http://127.0.0.1:${pubPort}`
  const ctl = `http://127.0.0.1:${ctlPort}`
  await waitHealth(`${ctl}/health`)
  const pairing = (await readFile(join(data, 'state', 'pairing.key'), 'utf8')).trim()
  const admin = (await readFile(join(data, 'state', 'admin.key'), 'utf8').catch(() => '')).trim()
  return {
    proc, base, ctl, pairing, admin, home,
    stop: async () => {
      const log = await readFile(join(home, 'service.log'), 'utf8').catch(() => '')
      if (process.env.LIVE_MASTER_LOG === '1') console.info('[live-master] service log\n' + log.slice(-4000))
      proc.kill()
      await new Promise(resolve => setTimeout(resolve, 1500))
      await rm(home, { recursive: true, force: true })
    },
  }
}

/**
 * 等母机的目录重发布完成：登记数据集后母机约 1 秒内把新目录写进 DHT，
 * 客户端在此之前同步只能拿到旧目录。这里以母机 DHT 记录包含该数据集为准。
 */
async function waitForMasterCatalog(master: Master, dataset: string, timeoutMs = 180_000): Promise<void> {
  const registryKey = hashOfRecordKey(recordKeyOf('registry', 'all'))
  const manifestKey = hashOfRecordKey(recordKeyOf('manifest', dataset))
  const probe = async (key: string): Promise<MasterRecord[]> => {
    const answer = await http(`${master.base}/p2p/dht/find_value`, { method: 'POST', body: { from: { peerId: 'a'.repeat(40), endpoint: '', publicKey: '' }, key } })
    return arrOf(answer.json?.records).map((item) => {
      const record = objOf(item)
      return { payload: objOf(record.payload) }
    })
  }
  // 母机按周期把目录/清单/Delta 重发布进 DHT（2 分钟一次），HTTP 接口则即时可见：
  // 以 DHT 记录为准等待，确保客户端拿到的是完整（含最新 Delta）的清单。
  const httpManifest = async (): Promise<Record<string, unknown>> => {
    const answer = await http(`${master.base}/p2p/manifest?dataset=${dataset}`)
    return objOf(answer.json?.data)
  }
  const deadline = Date.now() + timeoutMs
  let lastLog = 0
  while (Date.now() < deadline) {
    const [registry, manifest, direct] = await Promise.all([probe(registryKey), probe(manifestKey), httpManifest()])
    const datasets = objOf(registry[0]?.payload.datasets)
    const dhtDeltas = arrOf(manifest[0]?.payload.deltas).length
    const wantDeltas = arrOf(direct.deltas).length
    if (datasets[dataset] && arrOf(manifest[0]?.payload.shards).length && dhtDeltas >= wantDeltas) return
    if (Date.now() - lastLog > 20_000) {
      console.info('[live-master] waiting dht republish', JSON.stringify({
        dhtDeltas,
        wantDeltas,
        dhtShards: arrOf(manifest[0]?.payload.shards).length,
      }))
      lastLog = Date.now()
    }
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  throw new Error(`母机目录/清单未就绪：${dataset}`)
}

async function buildMasterDataset(master: Master): Promise<{ source: string; rows: number }> {
  const source = join(master.home, 'kb.db')
  const db = new DatabaseSync(source)
  db.exec('CREATE TABLE docs (id INTEGER PRIMARY KEY, industry TEXT, title TEXT, body TEXT)')
  const insert = db.prepare('INSERT INTO docs (id, industry, title, body) VALUES (?, ?, ?, ?)')
  const industries = ['制造', '金融', '农业', '医疗']
  for (let i = 1; i <= 240; i += 1) insert.run(i, industries[i % 4]!, `文档${i}`, `正文-${i}-${'x'.repeat(40)}`)
  db.close()
  const created = await http(`${master.ctl}/sources`, { method: 'POST', token: master.pairing, body: { source_id: 'kb_src', kind: 'sqlite', path: source, table_name: 'docs', shard_policy: { privacy_mode: 'hash' } } })
  expect(created.status).toBe(200)
  const dataset = await http(`${master.ctl}/datasets`, { method: 'POST', token: master.pairing, body: { dataset: 'docs', source_id: 'kb_src', label: '知识文档', shard_policy: { dimensions: ['industry'], max_rows: 60, privacy_mode: 'hash', entry_id_column: 'id', title_column: 'title' } } })
  expect(dataset.status).toBe(200)
  const job = await http(`${master.ctl}/build`, { method: 'POST', token: master.pairing, body: { dataset: 'docs', params: {} } })
  console.info('[live-master] build', job.status, JSON.stringify(job.json).slice(0, 300))
  const jobId = strOf(objOf(job.json?.data).job_id)
  for (let i = 0; i < 200; i += 1) {
    const status = await http(`${master.ctl}/build/${jobId}`, { token: master.pairing })
    const build = objOf(status.json?.data)
    const phase = strOf(build.status)
    if (['done', 'failed', 'cancelled'].includes(phase)) {
      console.info('[live-master] build final', JSON.stringify(build).slice(0, 400))
      expect(phase).toBe('done')
      break
    }
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  const shards = await http(`${master.ctl}/shards?dataset=docs`, { token: master.pairing })
  console.info('[live-master] shards', shards.status, JSON.stringify(shards.json).slice(0, 300))
  return { source, rows: 240 }
}

describe.skipIf(!available)('live master alignment', () => {
  let master: Master
  let home = ''
  let state: BigdataState
  let store: ShardStore
  let settings: BigdataSettings
  let dht: DhtNode
  let identity: NodeIdentity
  let registry: RegistryCache
  let client: ProtocolClient
  let license: LicenseGate
  let downloader: Downloader
  let engine: QueryEngine
  let sync: SyncLoop
  let ingest: IngestQueue
  let peerServer: PeerServer

  beforeAll(async () => {
    master = await startMaster()
    home = await mkdtemp(join(tmpdir(), 'bigdata-live-client-'))
    process.env.DSH_HOME = home
    const base = join(home, 'awbotdsh-ecosystem', 'bigdata')
    await mkdir(base, { recursive: true })
    settings = {
      ...defaultBigdataSettings(),
      enabled: true, originBase: master.base, bootstrap: [master.base],
      peerBind: '127.0.0.1', peerPort: await freePort(), heartbeatMs: 60_000, initialShards: 3,
    }
    // 发布者身份属于母机；客户端是独立节点（共用身份会把自己当成种子，路由表永远为空）
    const publisher = await NodeIdentity.loadOrCreate(join(master.home, 'data', 'signing.pem'))
    identity = await NodeIdentity.loadOrCreate(join(base, 'node-identity.pem'))
    settings.originPubkey = publisher.publicKeyBase64
    state = await BigdataState.open(join(base, 'state.db'))
    store = await ShardStore.create(state, join(base, 'shards'), 64 * 1024 * 1024)
    dht = new DhtNode({ identity, endpoint: () => '', rpc: httpDhtRpc(), bootstrap: [master.base] })
    client = new ProtocolClient({ baseUrl: () => master.base, token: () => state.licenseValue('token'), originPubkey: () => publisher.publicKeyBase64, sign: message => identity.sign(message), nodePublicKey: () => identity.publicKeyBase64 })
    license = new LicenseGate(state, store, () => settings)
    registry = new RegistryCache(dht, () => publisher.publicKeyBase64, { registry: join(base, 'registry.json'), manifests: join(base, 'manifest.json') }, Date.now, () => master.base)
    await registry.load()
    engine = new QueryEngine(state, store, registry)
    downloader = new Downloader({
      state, store, client, deltasDir, settings: () => settings, token: () => state.licenseValue('token'),
      resolveShard: id => resolveShard(registry, id),
      deltaSources: () => [master.base],
    })
    sync = new SyncLoop({
      state, store, license, registry, downloader, client, dht, settings: () => settings,
      readPeerKey: async () => '', writePeerKey: async () => undefined, publisherPubkey: () => identity.publicKeyBase64,
    })
    ingest = new IngestQueue({ state, client, license, contributeBack: () => true })
    // 做种监听是在线义务的一部分：不上报、不下载时也必须在线
    peerServer = new PeerServer({
      state, store, license, engine, deltasDir, settings: () => settings, originPubkey: () => publisher.publicKeyBase64,
      watermark: new Watermarker(join(base, 'watermark.sqlite'), identity.peerId),
    })
    await peerServer.start()
  }, 180_000)

  afterAll(async () => {
    await peerServer?.stop()
    store?.close()
    state?.close()
    delete process.env.DSH_HOME
    if (home) await rm(home, { recursive: true, force: true })
    if (master) await master.stop()
  }, 60_000)

  it('joins, syncs the catalog, and downloads shards + deltas from the real master', async () => {
    await buildMasterDataset(master)
    await waitForMasterCatalog(master, 'docs')
    // 真实同步循环：入网、DHT 引导、目录/清单、下载、声明。首轮建立连接，后续轮完成下载。
    const reports = []
    for (let i = 0; i < 5; i += 1) {
      reports.push(await sync.tick())
      if (store.list('docs', ['active', 'holding']).length) break
    }
    const last = reports[reports.length - 1]!
    expect(last.registered).toBe(true)
    expect(last.error).toBe('')

    const held = store.list('docs', ['active', 'holding', 'swapping'])
    const declared = store.declaredHolds()
    const manifest = registry.manifestSnapshot('docs')
    const downloadedBytes = held.reduce((sum, shard) => sum + shard.bytes, 0)
    // 同步量统计（真实数值输出到测试日志）
    console.info('[live-master] sync volume', JSON.stringify({
      datasets: registry.snapshot().datasets.length,
      manifest_shards: manifest?.shards.length ?? 0,
      manifest_deltas: manifest?.deltas.length ?? 0,
      held_shards: held.length,
      declared: declared.length,
      downloaded_bytes: downloadedBytes,
      deltas_held: state.all("SELECT seq FROM deltas_seen WHERE dataset = 'docs' AND status = 'held'").length,
      report: { queued: last.queued, downloaded: last.downloaded, deltas: last.deltas, declared: last.declared, verified: last.verified },
    }))
    expect(held.length).toBeGreaterThanOrEqual(1)
    expect(manifest?.verified).toBe(true)
    expect(declared.length).toBeGreaterThanOrEqual(1)

    const result = await engine.query({ dataset: 'docs', filters: {}, limit: 50, scene: 'live' })
    expect(result.data.length).toBeGreaterThan(0)
    expect(result.total).toBeGreaterThan(0)
  }, 180_000)

  it('contributes a row, sees the master Delta, then consumes a correction and a tombstone', async () => {
    // 1) 客户端上报增长
    const row = ingest.enqueue({
      dataset: 'docs', op: 'upsert', natural_key: 'live-growth-1',
      payload: { industry: '制造', title: '联调增长', body: 'v1' },
      provenance: { source_type: 'own_business', collection_method: '联调脚本', legal_confirm: true },
    })
    const flushed = await ingest.flush()
    expect(flushed.sent).toBe(1)
    const receipt = ingest.receipts().find(item => item.event_id === row.event_id)
    // 新节点的事件进 staging：客户端只记录母机回执，审核由母机管理员完成
    expect(receipt?.status).toBe('staging')

    // 2) 母机管理员审核（accept + merge + publish）→ 母机合并 + 打包
    const reviewed = await http(`${master.ctl}/ingest/review/${row.event_id}`, { method: 'POST', token: master.pairing, body: { action: 'accept', mode: 'merge' } })
    expect(reviewed.status).toBe(200)
    expect((await http(`${master.ctl}/ingest/process`, { method: 'POST', token: master.pairing })).status).toBe(200)
    const packed = await http(`${master.ctl}/delta/pack`, { method: 'POST', token: master.pairing, body: { priority: 1 } })
    expect(arrOf(packed.json?.data).length).toBeGreaterThan(0)

    // 3) 等母机把新 Delta 重发布进 DHT，强制刷新清单缓存（正常靠 manifestTtlMs 过期），再同步
    await waitForMasterCatalog(master, 'docs')
    await registry.manifest('docs', true)
    let rows: Array<{ id: string; title?: unknown }> = []
    for (let i = 0; i < 4 && !rows.some(item => item.title === '联调增长'); i += 1) {
      await sync.tick()
      rows = (await engine.query({ dataset: 'docs', filters: {}, limit: 200, scene: 'live' })).data
    }
    const grown = rows.find(item => item.title === '联调增长')
    expect(grown).toBeTruthy()

    // 4) 母机纠错 update → 客户端下一次同步后看到新值
    const corrected = await http(`${master.ctl}/correction`, { method: 'POST', token: master.pairing, body: { dataset: 'docs', action: 'update', ids: [Number(grown!.id)], columns: { body: 'fixed-by-master' } } })
    expect(corrected.status).toBe(200)
    await http(`${master.ctl}/delta/pack`, { method: 'POST', token: master.pairing, body: { priority: 1 } })
    await waitForMasterCatalog(master, 'docs')
    await registry.manifest('docs', true)
    let fixed = ''
    for (let i = 0; i < 4 && fixed !== 'fixed-by-master'; i += 1) {
      await sync.tick()
      const found = (await engine.query({ dataset: 'docs', filters: {}, limit: 200, scene: 'live' })).data.find(item => item.id === grown!.id)
      fixed = strOf(found?.body)
    }
    expect(fixed).toBe('fixed-by-master')

    // 5) 母机删除 → 墓碑同步 → 客户端查询不到
    expect((await http(`${master.ctl}/correction`, { method: 'POST', token: master.pairing, body: { dataset: 'docs', action: 'delete', ids: [Number(grown!.id)], reason: 'live delete' } })).status).toBe(200)
    await http(`${master.ctl}/delta/pack`, { method: 'POST', token: master.pairing, body: { priority: 1 } })
    await waitForMasterCatalog(master, 'docs')
    await registry.manifest('docs', true)
    let gone = false
    for (let i = 0; i < 4 && !gone; i += 1) {
      await sync.tick()
      gone = !(await engine.query({ dataset: 'docs', filters: {}, limit: 200, scene: 'live' })).data.some(item => item.id === grown!.id)
    }
    expect(gone).toBe(true)
  }, 600_000)
})

function resolveShard(registry: RegistryCache, shardId: string): ManifestShard | null {
  for (const dataset of registry.snapshot().datasets) {
    const found = registry.manifestSnapshot(dataset.dataset)?.shards.find(shard => shard.shard_id === shardId)
    if (found) return found
  }
  return null
}
