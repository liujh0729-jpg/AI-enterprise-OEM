import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LocalCompute } from '../../src/local-compute/service.js'

/** 服务层接入验证：CLI 正在接单时自动把当前模型发布到 P2P，停止后停止做种。 */
function makeContext(
  modelDir: string,
  p2p: Record<string, unknown> | null,
  phase: { value: string },
  options: { calls?: string[][]; localReady?: () => boolean } = {},
) {
  const calls = options.calls
  const localReady = options.localReady ?? (() => true)
  return {
    get: (name: string) => {
      if (name === 'credentials') {
        return {
          resolve: async () => ({ value: 'good-key', source: 'file' }),
          describe: async () => ({ configured: true }),
          set: async () => undefined,
        }
      }
      if (name === 'awbotdshP2P') return p2p ?? undefined
      if (name === 'webServer') return { getOrigin: () => 'http://127.0.0.1:41000' }
      if (name === 'subprocess') {
        return {
          spawn: (spec: { argv: string[] }) => {
            const argv = spec.argv.slice(1)
            calls?.push(argv)
            const child = new EventEmitter() as EventEmitter & {
              stdin: { end: () => void }
              stdout: NodeJS.ReadableStream
              stderr: NodeJS.ReadableStream
              collected: { stdout: { readFrom: () => { text: string } }; stderr: { readFrom: () => { text: string } } }
              done: Promise<{ exitCode: number | null; signal: null }>
              terminate: () => void
            }
            const out = new EventEmitter()
            const err = new EventEmitter()
            let stdoutText = ''
            let stderrText = ''
            out.on('data', (chunk: Buffer | string) => { stdoutText += String(chunk) })
            err.on('data', (chunk: Buffer | string) => { stderrText += String(chunk) })
            child.stdin = { end: () => undefined }
            child.stdout = out as NodeJS.ReadableStream
            child.stderr = err as NodeJS.ReadableStream
            child.collected = {
              stdout: { readFrom: () => ({ text: stdoutText }) },
              stderr: { readFrom: () => ({ text: stderrText }) },
            }
            child.terminate = () => undefined
            child.done = Promise.resolve({ exitCode: 0, signal: null })
            queueMicrotask(() => {
              const cap = {
                capability: 'funasr', task_type: 'transcription', executor: 'funasr',
                local: { ready: localReady(), model: modelDir, data_dir: modelDir },
                trial: 'passed', trial_id: null,
              }
              if (argv[0] === 'login') out.emit('data', '{"account":"a***","device_id":"d1","ok":true}\n')
              else if (argv[0] === 'list' || argv[0] === 'doctor') {
                out.emit('data', JSON.stringify({ ok: true, logged_in: true, catalog: { account: 'a***', capabilities: [cap] } }) + '\n')
              } else if (argv[0] === 'status') {
                out.emit('data', JSON.stringify({ ok: true, status: { capability: 'funasr', phase: phase.value, last_contact: new Date().toISOString() } }) + '\n')
              } else if (argv[0] === 'logs') {
                out.emit('data', '{"ok":true,"events":[]}\n')
              } else if (argv[0] === 'setup') {
                out.emit('data', '{"ok":true,"source":"cli-setup"}\n')
              } else {
                out.emit('data', '{"ok":true}\n')
              }
              out.emit('end')
              err.emit('end')
            })
            return child
          },
        }
      }
      return undefined
    },
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
  }
}

const config = () => ({
  ollamaUrl: { get: () => 'http://127.0.0.1:11434' },
  comfyuiUrl: { get: () => 'http://127.0.0.1:8188' },
  comfyuiMode: { get: () => 'bundled' },
  funasrUrl: { get: () => 'http://127.0.0.1:8741' },
  lightx2vUrl: { get: () => 'http://127.0.0.1:18752' },
  aipddcutUrl: { get: () => 'http://127.0.0.1:9000' },
  defaultModel: { get: () => 'm' },
  comfyuiDir: { get: () => '' },
})

describe('本地算力服务接入模型 P2P', () => {
  it('CLI 正在接单时自动做种，停止后停止做种', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lc-model-p2p-service-'))
    try {
      const modelDir = join(dir, 'models', 'funasr')
      mkdirSync(modelDir, { recursive: true })
      writeFileSync(join(modelDir, 'model.onnx'), 'onnx-bytes')
      const published: Array<Record<string, unknown>> = []
      let ensureNetworkCalls = 0
      const p2p = {
        node: () => ({ peerId: 'p1', listening: true, peers: 1 }),
        ensureNetwork: async () => { ensureNetworkCalls += 1 },
        publishAsset: async (input: Record<string, unknown>) => { published.push(input); return { stored: 1 } },
        findAssets: async () => [],
        searchAssets: async () => [],
      }
      const phase = { value: '等待任务' }
      const service = new LocalCompute(makeContext(modelDir, p2p, phase) as never, config() as never)
      try {
        const running = await service.aipddCliStatus(true)
        expect(running.running).toBe(true)
        expect(running.modelP2P.seeding).toBe(true)
        expect(running.modelP2P.acceptingCapability).toBe('funasr')
        expect(running.modelP2P.eligibleCapabilities).toEqual(['funasr'])
        expect(running.modelP2P.files.map(file => file.relativePath)).toEqual(['model.onnx'])
        expect(published).toHaveLength(1)
        expect(published[0]).toMatchObject({ name: 'aipdd-model/funasr/model.onnx', endpoint: 'http://127.0.0.1:41000' })
        expect(ensureNetworkCalls).toBe(1)

        phase.value = '已停止'
        const stopped = await service.aipddCliStatus(true)
        expect(stopped.running).toBe(false)
        expect(stopped.modelP2P.seeding).toBe(false)
        expect(stopped.modelP2P.files).toHaveLength(0)
        // 已有发布不会因停止接单而被撤回，但本地不再对外提供分片。
        expect(published).toHaveLength(1)
      } finally {
        await service.dispose()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('P2P 网络中没有对应节点时回退当前 CLI setup 下载链路', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lc-model-p2p-fallback-'))
    try {
      const modelDir = join(dir, 'models', 'funasr')
      mkdirSync(modelDir, { recursive: true })
      const calls: string[][] = []
      const order: string[] = []
      const p2p = {
        node: () => ({ peerId: 'p1', listening: true, peers: 1 }),
        ensureNetwork: async () => undefined,
        publishAsset: async () => ({ stored: 1 }),
        findAssets: async () => [],
        searchAssets: async () => { order.push('p2p:search'); return [] },
      }
      const service = new LocalCompute(
        makeContext(modelDir, p2p, { value: '已停止' }, { calls, localReady: () => false }) as never,
        config() as never,
      )
      try {
        const result = await service.aipddCliSetup('funasr')
        const setup = calls.find(argv => argv[0] === 'setup')
        expect(setup).toEqual(['setup', 'funasr', '--json'])
        expect(result).toMatchObject({ ok: true, source: 'cli-setup' })
        expect(order).toEqual(['p2p:search'])
      } finally {
        await service.dispose()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('P2P 服务不可用时同样回退 CLI setup，不阻断下载', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lc-model-p2p-unavailable-'))
    try {
      const modelDir = join(dir, 'models', 'funasr')
      mkdirSync(modelDir, { recursive: true })
      const calls: string[][] = []
      const service = new LocalCompute(
        makeContext(modelDir, null, { value: '已停止' }, { calls, localReady: () => false }) as never,
        config() as never,
      )
      try {
        const result = await service.aipddCliSetup('funasr')
        expect(result).toMatchObject({ ok: true, source: 'cli-setup' })
        expect(calls.some(argv => argv[0] === 'setup' && argv[1] === 'funasr' && argv.includes('--json'))).toBe(true)
      } finally {
        await service.dispose()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
