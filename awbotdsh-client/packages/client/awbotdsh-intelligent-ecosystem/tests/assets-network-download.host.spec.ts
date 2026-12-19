/**
 * 网络资产下载闭环：用本地 HTTP 服务器模拟分片面，覆盖逐片校验、重试、
 * 整包摘要、destination 边界与半成品清理。
 */
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { mkdtemp, readdir, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPieceManifest } from '@deepseek-ai/dsh-p2p-core'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTreeTolerant } from './helpers/cleanup.host.ts'
import { AssetsService, type NetworkDownloadInput, type NetworkDownloadResult } from '../src/assets-service.ts'

const PIECE_SIZE = 4
const roots: string[] = []
const servers: Server[] = []
const originalHome = process.env.DSH_HOME

afterEach(async () => {
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => {
      server.close(() => { resolve() })
      server.closeAllConnections?.()
    })
  }
  for (const root of roots.splice(0)) await removeTreeTolerant(root)
})

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

/** 服务只需 p2p 与 pluginRoot（由 DSH_HOME 决定），不打开云盘库。 */
interface DownloadFace {
  p2p: unknown
  networkDownload(input: NetworkDownloadInput): Promise<NetworkDownloadResult>
  dispatch(action: string, input: Record<string, unknown>): Promise<unknown>
}

function service(home: string, p2p: unknown): DownloadFace {
  process.env.DSH_HOME = home
  const svc = Object.create(AssetsService.prototype) as DownloadFace
  svc.p2p = p2p
  return svc
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function slicePiece(data: Buffer, index: number, pieceSize = PIECE_SIZE): Buffer {
  return data.subarray(index * pieceSize, Math.min((index + 1) * pieceSize, data.length))
}

interface PieceReply {
  status?: number
  body: Buffer
  /** 省略时按实际返回字节算摘要；传 null 表示故意不发这个头。 */
  sha?: string | null
  headers?: Record<string, string>
}

/** 本地分片服务器：路径形如 `/api/drive/network/piece/<share>/<version>/<index>`。 */
async function pieceServer(respond: (index: number, hit: number) => PieceReply): Promise<{ origin: string; hits: number[] }> {
  const hits: number[] = []
  const server = createServer((req, res) => {
    const match = /\/piece\/[^/]+\/\d+\/(\d+)(?:[?#]|$)/.exec(req.url ?? '')
    const index = match ? Number(match[1]) : -1
    const hit = index >= 0 ? (hits[index] ?? 0) : 0
    if (index >= 0) hits[index] = hit + 1
    const reply = respond(index, hit)
    const headers: Record<string, string> = { 'content-type': 'application/octet-stream', ...reply.headers }
    if (reply.sha !== null) headers['x-piece-sha256'] = reply.sha ?? sha256(reply.body)
    res.writeHead(reply.status ?? 200, headers)
    res.end(reply.body)
  })
  servers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  const address = server.address()
  return { origin: `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`, hits }
}

/** 一条与做种发布同形的 DHT 资产记录（manifest + piecePath + endpoint）。 */
function recordOf(data: Buffer, origin: string, options: { version?: number; name?: string } = {}) {
  const version = options.version ?? 1
  const manifest = buildPieceManifest(data, { pieceSize: PIECE_SIZE, version: String(version) })
  return {
    fileSha256: sha256(data),
    version,
    size: data.length,
    pieces: manifest.pieces.length,
    pieceSize: manifest.pieceSize,
    endpoint: origin,
    name: options.name ?? 'remote.bin',
    manifest,
    piecePath: `/api/drive/network/piece/share-${version}/${version}/{index}`,
  }
}

interface P2PStub {
  findAssets(fileSha256: string, version?: number): Promise<unknown[]>
  calls: Array<{ fileSha256: string; version?: number }>
}

function p2pOf(records: unknown[]): P2PStub {
  const calls: P2PStub['calls'] = []
  return {
    calls,
    findAssets: async (fileSha256: string, version?: number) => {
      calls.push({ fileSha256, ...(version === undefined ? {} : { version }) })
      return records
    },
  }
}

function downloadsDir(home: string): string {
  return join(home, 'awbotdsh-ecosystem', 'downloads')
}

describe('network asset download protocol', () => {
  it('downloads every piece, retries a failing piece, and lands a verified file', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const payload = Buffer.from('0123456789abcdefghij')
    // 第 1 片首次请求 500，第二次成功：验证重试而不是直接失败。
    const { origin, hits } = await pieceServer((index, hit) => index === 1 && hit === 0
      ? { status: 500, body: Buffer.from('boom') }
      : { body: slicePiece(payload, index) })
    const result = await service(home, p2pOf([recordOf(payload, origin)]))
      .networkDownload({ fileSha256: sha256(payload) })

    expect(result).toMatchObject({ sha256: sha256(payload), bytes: payload.length, pieces: 5, endpoint: origin })
    // 落盘路径是去符号链接后的真实路径（Windows 上临时目录常被解析成短名）。
    expect(result.path).toBe(await realpath(join(downloadsDir(home), 'remote.bin')))
    expect(await readFile(result.path)).toEqual(payload)
    expect(hits).toEqual([1, 2, 1, 1, 1])
    // 校验通过的整包之外不留半成品。
    expect(await readdir(downloadsDir(home))).toEqual(['remote.bin'])
  })

  it('rejects a piece whose bytes disagree with the manifest and removes the partial file', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const payload = Buffer.from('0123456789abcdef')
    const { origin, hits } = await pieceServer(index => ({
      body: index === 2 ? Buffer.from('XXXX') : slicePiece(payload, index),
    }))
    const svc = service(home, p2pOf([recordOf(payload, origin)]))
    await expect(svc.networkDownload({ fileSha256: sha256(payload) })).rejects.toThrow(/网络分片 2 下载失败（已重试 2 次）/u)
    expect(hits[2]).toBe(3)
    expect(await readdir(downloadsDir(home))).toEqual([])
  })

  it('rejects a piece whose x-piece-sha256 header disagrees with the manifest', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const payload = Buffer.from('01234567')
    const { origin } = await pieceServer(index => ({
      body: slicePiece(payload, index),
      ...(index === 0 ? { sha: 'f'.repeat(64) } : {}),
    }))
    const svc = service(home, p2pOf([recordOf(payload, origin)]))
    await expect(svc.networkDownload({ fileSha256: sha256(payload) })).rejects.toThrow(/x-piece-sha256/u)
    expect(await readdir(downloadsDir(home))).toEqual([])
  })

  it('rejects a file whose whole digest does not match the requested fileSha256', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const payload = Buffer.from('01234567')
    const { origin } = await pieceServer(index => ({ body: slicePiece(payload, index) }))
    const svc = service(home, p2pOf([recordOf(payload, origin)]))
    // 记录里的清单与字节自洽，但请求的是另一份内容摘要：整包校验必须拦下。
    await expect(svc.networkDownload({ fileSha256: sha256(Buffer.from('other bytes')) })).rejects.toThrow(/整体校验失败/u)
    expect(await readdir(downloadsDir(home))).toEqual([])
  })

  it('refuses a destination outside the plugin download directory', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const outside = await tempDir('awbotdsh-net-outside-')
    const payload = Buffer.from('01234567')
    const { origin, hits } = await pieceServer(index => ({ body: slicePiece(payload, index) }))
    const svc = service(home, p2pOf([recordOf(payload, origin)]))
    await expect(svc.networkDownload({ fileSha256: sha256(payload), destination: join(outside, 'x.bin') }))
      .rejects.toThrow(/只能下载到插件下载目录/u)
    expect(hits.length).toBe(0)
    await expect(readFile(join(outside, 'x.bin'))).rejects.toThrow()
  })

  it('honours an explicit destination inside the download directory', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const payload = Buffer.from('abcdefgh')
    const { origin } = await pieceServer(index => ({ body: slicePiece(payload, index) }))
    const target = join(downloadsDir(home), 'nested', 'picked.bin')
    const result = await service(home, p2pOf([recordOf(payload, origin)]))
      .networkDownload({ fileSha256: sha256(payload), destination: target })
    expect(result.path).toBe(await realpath(target))
    expect(await readFile(target)).toEqual(payload)
  })

  it('refuses link-local or credential-bearing endpoints without sending a request', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const payload = Buffer.from('01234567')
    const { origin, hits } = await pieceServer(index => ({ body: slicePiece(payload, index) }))
    for (const endpoint of ['http://169.254.169.254', `http://user:pass@127.0.0.1:${new URL(origin).port}`]) {
      const record = { ...recordOf(payload, origin), endpoint }
      await expect(service(home, p2pOf([record])).networkDownload({ fileSha256: sha256(payload) }))
        .rejects.toThrow(/缺少可用的分片清单或分片地址/u)
    }
    // 合法记录与非法记录混在一起时，非法地址仍不会被请求。
    await expect(service(home, p2pOf([
      { ...recordOf(payload, origin), endpoint: 'http://169.254.169.254', version: 9 },
      recordOf(payload, origin, { version: 1 }),
    ])).networkDownload({ fileSha256: sha256(payload) })).resolves.toMatchObject({ endpoint: origin })
    expect(hits.every(count => count === 1)).toBe(true)
  })

  it('refuses a piece path that would retarget the request to another host', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const payload = Buffer.from('01234567')
    const { origin, hits } = await pieceServer(index => ({ body: slicePiece(payload, index) }))
    // `endpoint + '@evil.com/…'` 会把 127.0.0.1:port 变成 userinfo，真正的主机变成 evil.com。
    const record = { ...recordOf(payload, origin), piecePath: '@evil.example/x/{index}' }
    await expect(service(home, p2pOf([record])).networkDownload({ fileSha256: sha256(payload) }))
      .rejects.toThrow(/越出了发布者主机/u)
    expect(hits.length).toBe(0)
    expect(await readdir(downloadsDir(home))).toEqual([])
  })

  it('does not follow redirects from a piece endpoint', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const payload = Buffer.from('01234567')
    const { origin, hits } = await pieceServer(() => ({
      status: 302,
      body: Buffer.alloc(0),
      headers: { location: 'http://169.254.169.254/latest/meta-data/' },
    }))
    const svc = service(home, p2pOf([recordOf(payload, origin)]))
    await expect(svc.networkDownload({ fileSha256: sha256(payload) }))
      .rejects.toThrow(/网络分片 0 下载失败（已重试 2 次）/u)
    expect(hits[0]).toBe(3)
    expect(await readdir(downloadsDir(home))).toEqual([])
  })

  it('prefers the highest version among records that carry a usable manifest', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const payload = Buffer.from('01234567')
    const stale = { fileSha256: sha256(payload), version: 2, size: 8, pieces: 2, pieceSize: 4, endpoint: 'http://127.0.0.1:9', name: 'old.bin' }
    const { origin, hits } = await pieceServer(index => ({ body: slicePiece(payload, index) }))
    const result = await service(home, p2pOf([stale, recordOf(payload, origin, { version: 3 })]))
      .networkDownload({ fileSha256: sha256(payload) })
    expect(result.endpoint).toBe(origin)
    expect(hits).toEqual([1, 1])
    expect(await readdir(downloadsDir(home))).toEqual(['remote.bin'])
  })

  it('explains what is missing when no record can be downloaded', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const payload = Buffer.from('01234567')
    await expect(service(home, null).networkDownload({ fileSha256: sha256(payload) }))
      .rejects.toThrow(/需要 P2P 公共服务/u)
    await expect(service(home, p2pOf([])).networkDownload({ fileSha256: sha256(payload) }))
      .rejects.toThrow(/网络里没有该文件的可用记录/u)
    // 记录存在但没有清单：报错要指向发布者，而不是默默失败。
    const manifestless = { fileSha256: sha256(payload), version: 1, size: 8, pieces: 2, pieceSize: 4, endpoint: 'http://127.0.0.1:9' }
    await expect(service(home, p2pOf([manifestless])).networkDownload({ fileSha256: sha256(payload) }))
      .rejects.toThrow(/缺少可用的分片清单或分片地址/u)
    await expect(service(home, p2pOf([])).networkDownload({ fileSha256: 'not-a-digest' }))
      .rejects.toThrow(/fileSha256 必须是 64 位十六进制/u)
  })
})

describe('network download dispatch', () => {
  it('forwards networkDownload through the explicit action table with coerced fields', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const payload = Buffer.from('01234567')
    const { origin } = await pieceServer(index => ({ body: slicePiece(payload, index) }))
    const p2p = p2pOf([recordOf(payload, origin)])
    const svc = service(home, p2p)
    const result = await svc.dispatch('networkDownload', { fileSha256: sha256(payload).toUpperCase(), version: '1' })
    expect(result).toMatchObject({ sha256: sha256(payload), bytes: payload.length, pieces: 2 })
    expect(p2p.calls).toEqual([{ fileSha256: sha256(payload), version: 1 }])
    // 同一个动作表依旧拒绝表外名字。
    await expect(svc.dispatch('networkDownloadAll', {})).rejects.toThrow(/不支持的数字资产操作/u)
  })

  it('rejects a non-positive version before touching the network', async () => {
    const home = await tempDir('awbotdsh-net-home-')
    const svc = service(home, p2pOf([]))
    await expect(svc.dispatch('networkDownload', { fileSha256: sha256(Buffer.from('x')), version: 0 }))
      .rejects.toThrow(/version 必须是正整数/u)
  })
})
