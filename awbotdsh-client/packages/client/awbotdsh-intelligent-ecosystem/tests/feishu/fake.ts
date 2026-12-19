import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { FeishuFetch, FeishuFetchInit, FeishuFetchResponse, LarkCliChild, LarkCliSpawn, LarkCliSpawnOptions } from '../../src/feishu/cli.ts'
import type { FeishuCredentialStore } from '../../src/feishu/service.ts'

export interface SpawnPlan {
  code?: number | null
  stdout?: string
  stderr?: string
  delayMs?: number
  keepOpen?: boolean
}

export interface SpawnCall {
  binary: string
  args: string[]
  options: LarkCliSpawnOptions
  stdinText: string
  killed: boolean
}

class FakeChild extends EventEmitter implements LarkCliChild {
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly stdin: PassThrough | null
  killed = false
  private readonly onKill: () => void

  constructor(stdinEnabled: boolean, onKill: () => void) {
    super()
    this.stdin = stdinEnabled ? new PassThrough() : null
    this.onKill = onKill
  }

  kill(): boolean {
    this.killed = true
    this.onKill()
    queueMicrotask(() => { this.emit('close', null, 'SIGKILL') })
    return true
  }
}

export interface FakeSpawn {
  spawn: LarkCliSpawn
  calls: SpawnCall[]
  last(): SpawnCall
  find(predicate: (call: SpawnCall) => boolean): SpawnCall | undefined
}

/** 可编程的假 spawn：按 `handler` 计划写 stdout/stderr 并触发 close；不启动真实进程。 */
export function fakeSpawn(handler: (call: SpawnCall) => SpawnPlan | Promise<SpawnPlan>): FakeSpawn {
  const calls: SpawnCall[] = []
  const spawn: LarkCliSpawn = (binary, args, options) => {
    const call: SpawnCall = { binary, args, options, stdinText: '', killed: false }
    const child = new FakeChild(options.stdio[0] !== 'ignore', () => { call.killed = true })
    calls.push(call)
    child.stdin?.on('data', (chunk: Buffer | string) => { call.stdinText += typeof chunk === 'string' ? chunk : chunk.toString('utf8') })
    void Promise.resolve().then(() => handler(call)).then((plan) => {
      const delay = plan.delayMs ?? 0
      setTimeout(() => {
        if (plan.stdout) child.stdout.write(plan.stdout)
        if (plan.stderr) child.stderr.write(plan.stderr)
        child.stdout.end()
        child.stderr.end()
        if (!plan.keepOpen && !call.killed) child.emit('close', plan.code ?? 0, null)
      }, delay)
    })
    return child
  }
  return {
    spawn,
    calls,
    last: () => {
      const last = calls[calls.length - 1]
      if (!last) throw new Error('no spawn call recorded')
      return last
    },
    find: predicate => calls.find(predicate),
  }
}

export interface FakeFetchRoute {
  status?: number
  body?: string
  bytes?: Uint8Array
  json?: unknown
}

export interface FakeFetch {
  fetch: FeishuFetch
  urls: string[]
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

/** 可编程的假 fetch：按 URL 返回 JSON 或字节；记录请求地址。 */
export function fakeFetch(handler: (url: string, init?: FeishuFetchInit) => FakeFetchRoute | Promise<FakeFetchRoute>): FakeFetch {
  const urls: string[] = []
  const impl: FeishuFetch = async (url, init) => {
    urls.push(url)
    const route = await handler(url, init)
    const bytes = route.bytes ?? new TextEncoder().encode(route.body ?? (route.json === undefined ? '' : JSON.stringify(route.json)))
    const status = route.status ?? 200
    const response: FeishuFetchResponse = {
      ok: status >= 200 && status < 300,
      status,
      json: async (): Promise<unknown> => {
        if (route.json !== undefined) return route.json
        const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes))
        return parsed
      },
      arrayBuffer: async () => bytesToArrayBuffer(bytes),
      text: async () => new TextDecoder().decode(bytes),
    }
    return response
  }
  return { fetch: impl, urls }
}

export class MemoryCredentialStore implements FeishuCredentialStore {
  readonly values = new Map<string, string>()

  get(name: string): string | undefined {
    return this.values.get(name)
  }

  set(name: string, value: string): void {
    this.values.set(name, value)
  }

  remove(name: string): void {
    this.values.delete(name)
  }

  exists(name: string): boolean {
    return this.values.has(name)
  }
}

const tempDirs: string[] = []

/** 创建临时目录并在 cleanupTempDirs 里删除。 */
export function tempRoot(prefix = 'feishu-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

export function cleanupTempDirs(): void {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
}

/** 在指定路径写入占位二进制文件。 */
export function touchBinary(path: string, content = 'fake-lark-cli'): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

export function versionText(version: string): string {
  return `lark-cli version ${version}\n`
}

/** 从假二进制路径推断版本：路径包含 `1.0.101` 或 `.staging-1.0.102-` 时返回对应版本。 */
export function versionFromPath(path: string): string {
  const match = /(\d+\.\d+\.\d+)/.exec(path)
  return match?.[1] ?? '1.0.101'
}
