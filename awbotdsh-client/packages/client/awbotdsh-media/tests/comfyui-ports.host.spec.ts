import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ComfyRuntime } from '../src/tools/comfyui/host/runtime.js'
import { ComfyHttpGateway } from '../src/tools/comfyui/host/gateway.js'
import * as assets from '../src/tools/comfyui/assets.js'

// The port boundary is a rule about imports, so it is asserted against the source: fs, fetch and
// spawn live in io.ts (plus the adapters that consume it), and business modules reach the network
// through the gateway and the disk through the settings/artifact adapters.

const root = resolve(import.meta.dirname, '../src/tools/comfyui')
const ADAPTER = 'host/io.ts'

async function sources(dir: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...await sources(path))
    else if (/\.(ts|js)$/.test(entry.name)) found.push(path)
  }
  return found
}

describe('ComfyUI 端口边界', () => {
  it('只有 io adapter 直接读磁盘、调用 fetch 或启动子进程', async () => {
    const offenders: string[] = []
    for (const file of await sources(root)) {
      const relative = file.slice(root.length + 1).replaceAll('\\', '/')
      if (relative === ADAPTER) continue
      const source = await readFile(file, 'utf8')
      if (/from ['"]node:fs/.test(source) || /require\(['"]node:fs/.test(source)) offenders.push(relative + ': node:fs')
      // A type-only import names the child-process types; it starts nothing.
      if (/^import (?!type ).*['"]node:child_process/m.test(source)) offenders.push(relative + ': node:child_process')
      // A call to the process-global fetch, not a member declaration named `fetch`.
      if (/(?:\bawait\s+|\breturn\s+|=\s*)fetch\(/.test(source)) offenders.push(relative + ': fetch()')
    }
    expect(offenders).toEqual([])
  })

  it('资源根目录不再有模块级可变 setter', () => {
    expect(Object.keys(assets).filter(key => typeof (assets as Record<string, unknown>)[key] === 'function')).toEqual(['ComfyAssets'])
  })

  it('runtime 既是 HTTP gateway 也是画布 gateway', () => {
    const runtime = new ComfyRuntime(join('nowhere', 'config.json'))
    expect(typeof runtime.request).toBe('function')
    expect(typeof runtime.fetch).toBe('function')
    expect(typeof runtime.command).toBe('function')
    expect(runtime.gateway).toBeInstanceOf(ComfyHttpGateway)
    expect(runtime.gateway.url).toBe(runtime.url)
    // The realtime door belongs to the gateway too.
    expect(typeof runtime.gateway.socket).toBe('function')
  })

  it('控制面 token 是 SecretRef，不进设置文档', async () => {
    const runtime = new ComfyRuntime(join('nowhere', 'config.json'))
    expect(runtime.controlSecret.id).toBe('comfy.control-token')
    expect(await runtime.controlSecret.reveal()).toBe(runtime.token)
    expect(JSON.stringify(await runtime.settings.read())).not.toContain(runtime.token)
  })

  it('任务结果带 provenance', async () => {
    const runtime = new ComfyRuntime(join('nowhere', 'config.json'))
    runtime.generations.schedule = () => {}
    const record = runtime.generations.track('prompt-1', 'session-a', {
      promptId: 'prompt-1', sessionId: 'session-a', jobId: 'job-7', workflowPath: 'workflows/demo.json',
      workflowHash: 'wf', inputHash: 'in', digest: 'wf-in', createdAt: Date.now(), status: 'queued',
    })
    runtime.generations.settle(record, { status: 'completed', finished: true })
    const [task] = runtime.taskResults('session-a') as Array<{ provenance?: Record<string, unknown> }>
    expect(task?.provenance).toMatchObject({ promptId: 'prompt-1', jobId: 'job-7', digest: 'wf-in', status: 'completed' })
  })
})
