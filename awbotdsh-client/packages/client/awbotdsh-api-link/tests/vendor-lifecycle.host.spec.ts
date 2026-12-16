import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)

/** proxy-relay.cjs 没有类型声明，这里只声明本用例用到的成员。 */
interface VendorRelay {
  startRelay(options: { mode: string }): Promise<{ port: number; close(): Promise<void> }>
}

/** launch.cjs 交回的服务面：只声明本用例用到的成员。 */
interface VendorLaunch {
  open(id: string): Promise<unknown>
  closeAll(): Promise<void>
  listOpen(): unknown[]
}

/** require.cache 的写入面：CJS 加载器的模块记录，只声明测试替换用到的成员。 */
interface StubModule {
  id: string
  filename: string
  loaded: boolean
  exports: unknown
}

/** 被测 vendor 代码用 require 拿到的 child_process：替换 spawn 才能观察启动时序。 */
interface MutableChildProcess {
  spawn: (...args: never[]) => unknown
}

/** 伪造的浏览器子进程：kill 计数与退出时序由用例自己驱动。 */
interface FakeChild extends EventEmitter {
  pid: number
  exitCode: number | null
  signalCode: string | null
  kill: () => boolean
  kills: () => number
}

const actualRelay = require('../src/browser/vendor/proxy-relay.cjs') as VendorRelay
const moduleCache = require.cache as Record<string, StubModule | undefined>

/** 删除 require.cache 的条目。 */
function dropModule(path: string): void {
  // oxlint-disable-next-line no-dynamic-delete -- CJS 缓存必须删键才会重新加载，留 undefined 会被当成命中
  delete moduleCache[path]
}

describe('browser runtime teardown', () => {
  it('closes windows concurrently and awaits both child exit and relay closure', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'awbotdsh-launch-'))
    const childProcess = require('node:child_process') as MutableChildProcess
    const originalSpawn = childProcess.spawn
    const children: FakeChild[] = []
    const killed = new Set<unknown>()
    const relayClosures: Array<() => void> = []
    childProcess.spawn = () => {
      let kills = 0
      const child: FakeChild = Object.assign(new EventEmitter(), {
        pid: 1000 + children.length,
        exitCode: null as number | null,
        signalCode: null as string | null,
        kill: () => {
          killed.add(child)
          if (children.length === 2 && killed.size === 2) {
            // Both kills must arrive before either exit; a sequential close implementation deadlocks here.
            queueMicrotask(() => {
              for (const item of children) {
                item.exitCode = 0
                item.emit('exit', 0)
              }
            })
          }
          return true
        },
        kills: () => kills,
      })
      const kill = child.kill
      child.kill = () => { kills += 1; return kill() }
      children.push(child)
      return child
    }
    const dependencies: Array<[string, unknown]> = [
      [require.resolve('../src/browser/vendor/config.cjs'), { get: () => ({ dataDir: directory }) }],
      [require.resolve('../src/browser/vendor/kernels.cjs'), { resolve: () => 'C:/fake/chrome.exe' }],
      [require.resolve('../src/browser/vendor/profiles.cjs'), {
        get: (id: string) => ({ id, name: id }), agentProfile: () => ({ id: 'agent' }), list: () => [],
        proxyCredentials: () => ({ host: '127.0.0.1', port: 1 }), markOpened: () => undefined,
      }],
      [require.resolve('../src/browser/vendor/fingerprint.cjs'), { buildArgs: () => [] }],
      [require.resolve('../src/browser/vendor/chrome-extensions.cjs'), { enabledDirs: () => [] }],
      [require.resolve('../src/browser/vendor/ws-client.cjs'), { waitReady: async () => [{}], closeBrowser: async () => undefined, listPages: async () => [] }],
      [require.resolve('../src/browser/vendor/proxy-relay.cjs'), { startRelay: async () => ({
        port: 1234,
        close: () => new Promise<void>(resolve => relayClosures.push(resolve)),
      }) }],
    ]
    const modulePath = require.resolve('../src/browser/vendor/launch.cjs')
    const previous = dependencies.map(([path]) => moduleCache[path])
    const previousLaunch = moduleCache[modulePath]
    for (const [path, exports] of dependencies) moduleCache[path] = { id: path, filename: path, loaded: true, exports }
    dropModule(modulePath)
    try {
      const launch = require(modulePath) as VendorLaunch
      await Promise.all([launch.open('one'), launch.open('two')])
      let finished = false
      const closing = launch.closeAll().then(() => { finished = true })
      await new Promise(resolve => setImmediate(resolve))
      expect(children).toHaveLength(2)
      expect(children.every(child => child.kills() > 0)).toBe(true)
      expect(children.every(child => child.exitCode === 0)).toBe(true)
      expect(relayClosures).toHaveLength(2)
      expect(finished).toBe(false)
      relayClosures.forEach((resolve) =>{  resolve() })
      await closing
      expect(launch.listOpen()).toEqual([])
    } finally {
      childProcess.spawn = originalSpawn
      dropModule(modulePath)
      if (previousLaunch) moduleCache[modulePath] = previousLaunch
      dependencies.forEach(([path], index) => {
        const saved = previous[index]
        if (saved) moduleCache[path] = saved
        else dropModule(path)
      })
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('relay close resolves only after its listener and tracked socket are gone', async () => {
    const relay = await actualRelay.startRelay({ mode: 'direct' })
    const socket = connect(relay.port, '127.0.0.1')
    await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
    const closed = new Promise<void>(resolve => socket.once('close', () =>{  resolve() }))
    await relay.close()
    await closed
    await expect(new Promise<void>((resolve, reject) => {
      const probe = connect(relay.port, '127.0.0.1')
      probe.once('connect', () => { probe.destroy(); reject(new Error('relay still listening')) })
      probe.once('error', () =>{  resolve() })
    })).resolves.toBeUndefined()
  })
})
