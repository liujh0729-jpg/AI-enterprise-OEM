import { mkdtempSync, rmSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * CLI 自动登录：Key 已配置但未登录时，状态读取会自动执行一次 login；
 * 失败后短时间内不重复拉起进程，避免面板轮询造成风暴。
 */
let cliHome = ''
const previousHome = process.env.AIPDD_HOME
beforeEach(() => {
  cliHome = mkdtempSync(join(tmpdir(), 'lc-cli-home-'))
  process.env.AIPDD_HOME = cliHome
})
afterEach(() => {
  if (previousHome === undefined) delete process.env.AIPDD_HOME
  else process.env.AIPDD_HOME = previousHome
  rmSync(cliHome, { recursive: true, force: true })
})
function fakeContext(key: string, calls: string[][]) {
  return {
    get: (name: string) => {
      if (name === 'credentials') {
        return {
          resolve: async () => ({ value: key, source: 'file' }),
          describe: async () => ({ configured: key !== '' }),
        }
      }
      if (name === 'subprocess') {
        return {
          spawn: (spec: { argv: string[] }) => {
            const argv = spec.argv.slice(1)
            calls.push(argv)
            const child = new EventEmitter() as EventEmitter & {
              stdin: { end: () => void }
              stdout: NodeJS.ReadableStream
              stderr: NodeJS.ReadableStream
              collected: { stdout: { readFrom: () => { text: string } }; stderr: { readFrom: () => { text: string } } }
              done: Promise<{ exitCode: number | null; signal: null }>
              terminate: () => void
              waitForExit: () => Promise<boolean>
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
            child.waitForExit = async () => true
            child.done = Promise.resolve({ exitCode: 0, signal: null })
            queueMicrotask(() => {
              if (argv[0] === 'login') {
                // 与真实 CLI 一致：失败也返回退出码 0，以 JSON ok 为准。
                if (key === 'good-key') out.emit('data', 'API Key：\n{"account":"a***","device_id":"d1","ok":true}\n')
                else out.emit('data', 'API Key：\n{"ok":false,"code":"INVALID_KEY","message":"API Key 无效"}\n')
              } else if (argv[0] === 'list') {
                out.emit('data', `{"ok":true,"logged_in":${String(key === 'good-key')},"catalog":{"capabilities":[{"capability":"funasr","local":{"ready":true}}]}}\n`)
              } else if (argv[0] === 'status') {
                out.emit('data', '{"ok":true,"capability":"funasr","status":{"capability":"funasr","phase":"等待任务","last_error":""}}\n')
              } else if (argv[0] === 'start') {
                out.emit('data', '{"ok":true,"capability":"funasr","status":{"capability":"funasr","phase":"等待任务"}}\n')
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

describe('共享算力 CLI 自动登录', () => {
  it('未登录时自动登录一次，并复用登录结果', async () => {
    const calls: string[][] = []
    const { LocalCompute } = await import('../../src/local-compute/service.js')
    const service = new LocalCompute(fakeContext('pending-key', calls) as never, config() as never)
    try {
      await service.aipddCliStatus()
      expect(calls.filter(argv => argv[0] === 'login')).toHaveLength(1)
      // 登录必须带 --json：否则 CLI 只输出「API Key：」提示，失败原因无法解析。
      expect(calls.find(argv => argv[0] === 'login')).toContain('--json')
      // 失败冷却：再次查询不重复登录。
      await service.aipddCliStatus(true)
      expect(calls.filter(argv => argv[0] === 'login')).toHaveLength(1)
    } finally {
      await service.dispose()
    }
  })

  it('登录失败后冷却，不因重复查询反复拉起 CLI', async () => {
    const calls: string[][] = []
    const { LocalCompute } = await import('../../src/local-compute/service.js')
    const service = new LocalCompute(fakeContext('bad-key', calls) as never, config() as never)
    try {
      await service.aipddCliStatus(true)
      await service.aipddCliStatus(true)
      expect(calls.filter(argv => argv[0] === 'login')).toHaveLength(1)
      expect(calls.filter(argv => argv[0] === 'list').length).toBeGreaterThan(0)
    } finally {
      await service.dispose()
    }
  })

  it('开始接单调用 start <能力> --json，并按 CLI 状态更新运行状态与能力', async () => {
    const calls: string[][] = []
    const hidden: string[] = []
    const { LocalCompute } = await import('../../src/local-compute/service.js')
    const service = new LocalCompute(
      fakeContext('good-key', calls) as never,
      config() as never,
      { hideCliWindows: async (exe) => { hidden.push(exe) } },
    )
    try {
      const status = await service.aipddCliStart('funasr')
      expect(calls.some(argv => argv[0] === 'start' && argv[1] === 'funasr' && argv.includes('--json'))).toBe(true)
      expect(status).toMatchObject({ loggedIn: true, capability: 'funasr', phase: '等待任务', running: true })
      await Promise.resolve()
      expect(hidden.length).toBeGreaterThanOrEqual(1)
    } finally {
      await service.dispose()
    }
  })

  it('准备环境调用 setup <能力> --json', async () => {
    const calls: string[][] = []
    const { LocalCompute } = await import('../../src/local-compute/service.js')
    const service = new LocalCompute(fakeContext('good-key', calls) as never, config() as never)
    try {
      await service.aipddCliSetup('funasr')
      expect(calls.some(argv => argv[0] === 'setup' && argv[1] === 'funasr' && argv.includes('--json'))).toBe(true)
    } finally {
      await service.dispose()
    }
  })
})
