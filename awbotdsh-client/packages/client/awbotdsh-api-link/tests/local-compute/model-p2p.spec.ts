import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AipddCliCapability } from '../../src/local-compute/runtime/aipdd-cli.js'
import { MODEL_P2P_PIECE_PREFIX, createModelP2PManager } from '../../src/local-compute/runtime/model-p2p.js'

/** 内存 P2P 网络：模拟 awbotdshP2P 的发布、查找与按名称搜索。 */
class FakeNetwork {
  readonly records: Array<{
    fileSha256: string; version: number; size: number; endpoint: string; name?: string
    manifest?: unknown; piecePath?: string; capability?: string; relativePath?: string
    publisher?: string; expiresAt?: number
  }> = []
  update = 0
  async publishAsset(input: {
    fileSha256: string; version: number; size: number; pieces: number; pieceSize: number
    endpoint: string; name?: string
    extra?: Record<string, unknown>
  }): Promise<unknown> {
    this.records.push({
      fileSha256: input.fileSha256, version: input.version, size: input.size, endpoint: input.endpoint,
      ...(input.name === undefined ? {} : { name: input.name }),
      manifest: input.extra?.manifest,
      ...(input.extra?.piecePath === undefined ? {} : { piecePath: input.extra.piecePath as string }),
      ...(input.extra?.capability === undefined ? {} : { capability: input.extra.capability as string }),
      ...(input.extra?.relativePath === undefined ? {} : { relativePath: input.extra.relativePath as string }),
      publisher: 'self', expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    })
    return { recordKey: input.fileSha256, stored: 1 }
  }
  async findAssets(fileSha256: string, version?: number): Promise<Array<Record<string, unknown>>> {
    return this.records
      .filter(row => row.fileSha256 === fileSha256 && (version === undefined || row.version === version))
      .map(row => ({ ...row }))
  }
  async searchAssets(keyword: string, limit = 50): Promise<Array<Record<string, unknown>>> {
    const tokens = keyword.toLowerCase().split(/\s+/).filter(Boolean)
    return this.records
      .filter(row => row.name && tokens.some(token => row.name?.toLowerCase().includes(token)))
      .slice(0, limit)
      .map(row => ({ fileSha256: row.fileSha256, name: row.name ?? '', version: row.version, size: row.size, endpoint: row.endpoint }))
  }
  node(): { peerId: string; listening: boolean; peers: number } {
    return { peerId: 'peer-1', listening: true, peers: 1 }
  }
  bump(): void { this.update += 1 }
}

function capability(code: string, localModel: string): AipddCliCapability {
  return {
    capability: code, taskType: 'transcription', executor: 'funasr',
    localReady: true, localCode: '', localMessage: '', localMissing: [],
    localPython: '', localModel, localDataDir: '', trial: 'passed', trialId: null,
  }
}

function ctxOf(p2p: FakeNetwork | null): { get: (name: string) => unknown; logger: Record<string, () => void> } {
  return {
    get: (name: string) => name === 'awbotdshP2P' ? p2p ?? undefined : undefined,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  }
}

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  while (cleanup.length > 0) {
    const fn = cleanup.pop()
    if (fn) await fn()
  }
})

describe('本地模型 P2P', () => {
  it('只把当前正在接单的能力模型发布为做种资产，停止接单后立即停止提供分片', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lc-model-p2p-'))
    cleanup.push(() => rmSync(root, { recursive: true, force: true }))
    const funasrDir = join(root, 'funasr')
    const llmDir = join(root, 'llm')
    mkdirSync(funasrDir, { recursive: true })
    mkdirSync(llmDir, { recursive: true })
    writeFileSync(join(funasrDir, 'model.pt'), 'funasr-model-bytes')
    writeFileSync(join(funasrDir, 'config.yaml'), 'model_conf: 1')
    writeFileSync(join(llmDir, 'weights.bin'), 'llm-bytes')

    const network = new FakeNetwork()
    const manager = createModelP2PManager(ctxOf(network) as never, { endpoint: () => 'http://127.0.0.1:43210' })
    const status = await manager.sync({
      running: true,
      capability: 'funasr',
      capabilities: [capability('funasr', funasrDir), capability('llm', llmDir)],
    })
    expect(status.seeding).toBe(true)
    expect(status.acceptingCapability).toBe('funasr')
    expect(status.eligibleCapabilities).toEqual(['funasr', 'llm'])
    expect(status.files.map(file => file.relativePath).sort()).toEqual(['config.yaml', 'model.pt'])
    expect(network.records.map(row => row.name).sort()).toEqual(['aipdd-model/funasr/config.yaml', 'aipdd-model/funasr/model.pt'])
    expect(network.records.every(row => row.endpoint === 'http://127.0.0.1:43210')).toBe(true)
    expect(network.records.every(row => String(row.piecePath).startsWith(MODEL_P2P_PIECE_PREFIX))).toBe(true)

    // 同一组文件重复同步不重复发布。
    const again = await manager.sync({
      running: true,
      capability: 'funasr',
      capabilities: [capability('funasr', funasrDir), capability('llm', llmDir)],
    })
    expect(again.seeding).toBe(true)
    expect(network.records).toHaveLength(2)

    // 停止接单后立即停止提供分片。
    const stopped = await manager.sync({
      running: false,
      capability: 'funasr',
      capabilities: [capability('funasr', funasrDir), capability('llm', llmDir)],
    })
    expect(stopped.seeding).toBe(false)
    expect(stopped.files).toHaveLength(0)
    const served = await new Promise<number>((resolvePromise) => {
      const server = createServer((req, res) => { void manager.serve(req, res) })
      server.listen(0, '127.0.0.1', () => {
        const port = (server.address() as AddressInfo).port
        void fetch(`http://127.0.0.1:${port}${MODEL_P2P_PIECE_PREFIX}/${'a'.repeat(64)}/0`)
          .then(response => response.status)
          .then(value => { server.close(); resolvePromise(value) })
      })
    })
    expect(served).toBe(404)
  })

  it('从正在做种的接单节点分片下载模型文件并校验通过', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lc-model-p2p-dl-'))
    cleanup.push(() => rmSync(root, { recursive: true, force: true }))
    const seedDir = join(root, 'seed', 'funasr')
    const targetDir = join(root, 'target')
    mkdirSync(seedDir, { recursive: true })
    writeFileSync(join(seedDir, 'model.pt'), 'funasr-model-bytes')
    writeFileSync(join(seedDir, 'config.yaml'), 'model_conf: 1')

    const network = new FakeNetwork()
    let manager: ReturnType<typeof createModelP2PManager> | null = null
    const server = createServer((req, res) => {
      if (manager === null) { res.writeHead(404); res.end(); return }
      void manager.serve(req, res)
    })
    await new Promise<void>(resolvePromise => { server.listen(0, '127.0.0.1', resolvePromise) })
    cleanup.push(() => new Promise<void>(resolvePromise => { server.close(() => resolvePromise()) }))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    manager = createModelP2PManager(ctxOf(network) as never, { endpoint: () => base })

    const seedCap = capability('funasr', seedDir)
    const seeded = await manager.sync({ running: true, capability: 'funasr', capabilities: [seedCap] })
    expect(seeded.seeding).toBe(true)

    const downloader = createModelP2PManager(ctxOf(network) as never, { endpoint: () => base })
    const result = await downloader.downloadCapability(capability('funasr', targetDir), join(root, 'cli-data'))
    expect(result.ok).toBe(true)
    expect([...result.files].sort()).toEqual(['config.yaml', 'model.pt'])
    expect(readFileSync(join(targetDir, 'model.pt'), 'utf8')).toBe('funasr-model-bytes')
    expect(readFileSync(join(targetDir, 'config.yaml'), 'utf8')).toBe('model_conf: 1')
  })

  it('网络中没有接单节点时给出明确失败，供调用方回退 CLI setup', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lc-model-p2p-miss-'))
    cleanup.push(() => rmSync(root, { recursive: true, force: true }))
    const network = new FakeNetwork()
    const downloader = createModelP2PManager(ctxOf(network) as never, { endpoint: () => 'http://127.0.0.1:43210' })
    const result = await downloader.downloadCapability(capability('funasr', join(root, 'target')), join(root, 'cli-data'))
    expect(result.ok).toBe(false)
    expect(result.error).toContain('没有找到 funasr 的在线接单节点')
  })

  it('P2P 服务不可用时状态如实报告原因，不抛异常', async () => {
    const manager = createModelP2PManager(ctxOf(null) as never, { endpoint: () => 'http://127.0.0.1:43210' })
    const root = mkdtempSync(join(tmpdir(), 'lc-model-p2p-off-'))
    cleanup.push(() => rmSync(root, { recursive: true, force: true }))
    writeFileSync(join(root, 'model.pt'), 'bytes')
    const status = await manager.sync({ running: true, capability: 'funasr', capabilities: [capability('funasr', root)] })
    expect(status.seeding).toBe(false)
    expect(status.error).toContain('P2P 服务未就绪')
  })
})
