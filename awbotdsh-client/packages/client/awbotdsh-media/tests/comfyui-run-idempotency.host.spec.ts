import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { GenerationMonitor } from '../src/tools/comfyui/host/generation.js'
import { callComfyTool } from '../src/tools/comfyui/host/mcp.js'
import { FileArtifactStore } from '../src/tools/comfyui/host/artifacts.js'

// Run idempotency, cancel isolation and provenance. The page is faked at the command seam — the
// same seam the runtime uses — so the identity/lease guards above it and the digest logic below it
// are the real code.

const DIGEST = 'wf-hash-in-hash'

interface Harness {
  runtime: Record<string, unknown>
  commands: { action: string; args: Record<string, unknown> }[]
  requests: { path: string; method: string; body?: string }[]
  queue: { running: string[]; pending: string[] }
  submissions: () => number
}

function harness(options: { artifactFile?: string } = {}): Harness {
  const commands: Harness['commands'] = []
  const requests: Harness['requests'] = []
  const queue: Harness['queue'] = { running: [], pending: [] }
  let submitted = 0
  const monitor = new GenerationMonitor({ url: 'http://127.0.0.1:9', request: async () => ({}), tasksChanged() {} })
  // The monitor's socket and reconcile loops are transport work, not the logic under test.
  monitor.connect = async () => {}
  monitor.schedule = () => {}
  const artifacts = options.artifactFile ? new FileArtifactStore(options.artifactFile) : undefined
  if (artifacts) (monitor.runtime as unknown as { artifacts?: FileArtifactStore }).artifacts = artifacts
  const runtime: Record<string, unknown> = {
    url: 'http://127.0.0.1:9', token: 'token', mcpEnabled: true, generations: monitor,
    ...(artifacts ? { artifacts } : {}),
    status: () => ({}), taskResults: () => [],
    leaseState: () => ({ holder: null, held: false }),
    acquireLease: () => ({ holder: 'x' }), releaseLease: () => ({ holder: null }),
    request: async (path: string, init: RequestInit = {}) => {
      requests.push({ path, method: init.method ?? 'GET', ...(typeof init.body === 'string' ? { body: init.body } : {}) })
      if (path === '/queue' && init.method === 'POST') {
        const raw = typeof init.body === 'string' ? init.body : '{}'
        const body = JSON.parse(raw) as { delete?: string[] }
        for (const id of body.delete ?? []) queue.pending = queue.pending.filter(item => item !== id)
        return {}
      }
      if (path === '/queue') return {
        queue_running: queue.running.map(id => [0, id, {}, {}, []]),
        queue_pending: queue.pending.map(id => [0, id, {}, {}, []]),
      }
      if (path.startsWith('/history/')) return {}
      return {}
    },
    command: async (_sessionId: string, action: string, args: Record<string, unknown> = {}) => {
      commands.push({ action, args })
      if (action === 'run' && args.digestOnly === true) {
        return { submitted: false, digest: DIGEST, workflowHash: 'wf-hash', inputHash: 'in-hash', workflowPath: 'workflows/demo.json' }
      }
      if (action === 'run') {
        submitted += 1
        return { submitted: true, prompt_id: `prompt-${submitted}`, digest: DIGEST, workflowHash: 'wf-hash', inputHash: 'in-hash', workflowPath: 'workflows/demo.json' }
      }
      return {}
    },
  }
  return { runtime, commands, requests, queue, submissions: () => submitted }
}

const directories: string[] = []
const tempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-comfy-runs-'))
  directories.push(dir)
  return dir
}
afterEach(async () => {
  while (directories.length) await rm(directories.pop() as string, { force: true, recursive: true })
})

describe('run 幂等', () => {
  it('同一工作流与输入返回同一任务，不重复排队', async () => {
    const { runtime, submissions } = harness()
    const first = await callComfyTool(runtime as never, 'run', {}, { dshSessionId: 'session-a' })
    expect(first.structuredContent.prompt_id).toBe('prompt-1')
    expect(first.structuredContent.duplicate).toBeUndefined()

    const second = await callComfyTool(runtime as never, 'run', {}, { dshSessionId: 'session-a' })
    expect(second.structuredContent.prompt_id).toBe('prompt-1')
    expect(second.structuredContent.duplicate).toBe(true)
    expect(submissions()).toBe(1)
  })

  it('并发重复提交只排队一次', async () => {
    const { runtime, submissions } = harness()
    const [left, right] = await Promise.all([
      callComfyTool(runtime as never, 'run', {}, { dshSessionId: 'session-a' }),
      callComfyTool(runtime as never, 'run', {}, { dshSessionId: 'session-a' }),
    ])
    expect(left.structuredContent.prompt_id).toBe(right.structuredContent.prompt_id)
    expect(submissions()).toBe(1)
  })

  it('另一条会话的相同输入不复用他人的任务', async () => {
    const { runtime, submissions } = harness()
    await callComfyTool(runtime as never, 'run', {}, { dshSessionId: 'session-a' })
    const other = await callComfyTool(runtime as never, 'run', {}, { dshSessionId: 'session-b' })
    expect(other.structuredContent.prompt_id).toBe('prompt-2')
    expect(submissions()).toBe(2)
  })
})

describe('取消隔离', () => {
  it('只能取消本对话排队的任务', async () => {
    const { runtime, requests, queue } = harness()
    await callComfyTool(runtime as never, 'run', {}, { dshSessionId: 'session-a' })
    queue.pending = ['prompt-1', 'other-session-prompt']
    const result = await callComfyTool(runtime as never, 'cancel_task', { promptId: 'prompt-1' }, { dshSessionId: 'session-a' })
    expect(result.structuredContent.cancelled).toBe(true)
    const deletes = requests.filter(item => item.path === '/queue' && item.method === 'POST')
    expect(deletes).toHaveLength(1)
    expect(JSON.parse(String(deletes[0]!.body))).toEqual({ delete: ['prompt-1'] })
    // The other conversation's queued prompt was not named, so it stays queued.
    expect(queue.pending).toEqual(['other-session-prompt'])
  })

  it('别人的任务不可取消', async () => {
    const { runtime, requests } = harness()
    await callComfyTool(runtime as never, 'run', {}, { dshSessionId: 'session-a' })
    await expect(callComfyTool(runtime as never, 'cancel_task', { promptId: 'prompt-1' }, { dshSessionId: 'session-b' }))
      .rejects.toThrow('不属于当前对话')
    expect(requests.filter(item => item.path === '/queue' && item.method === 'POST')).toHaveLength(0)
  })

  it('运行中的任务属于另一条对话时拒绝 interrupt', async () => {
    const { runtime, requests, queue } = harness()
    await callComfyTool(runtime as never, 'run', {}, { dshSessionId: 'session-b' })
    queue.running = ['prompt-1']
    await expect(callComfyTool(runtime as never, 'interrupt', {}, { dshSessionId: 'session-a' }))
      .rejects.toThrow('属于另一条对话')
    expect(requests.some(item => item.path === '/interrupt')).toBe(false)
  })

  it('本对话运行中的任务可以 interrupt', async () => {
    const { runtime, requests, queue } = harness()
    await callComfyTool(runtime as never, 'run', {}, { dshSessionId: 'session-a' })
    queue.running = ['prompt-1']
    const result = await callComfyTool(runtime as never, 'interrupt', {}, { dshSessionId: 'session-a' })
    expect(result.structuredContent.interrupted).toBe(true)
    expect(requests.filter(item => item.path === '/interrupt')).toHaveLength(1)
  })
})

describe('产物 provenance', () => {
  it('提交记录工作流、输入哈希与 jobId，产物落到 artifacts.json', async () => {
    const dir = await tempDir()
    const { runtime } = harness({ artifactFile: join(dir, 'artifacts.json') })
    const store = runtime.artifacts as FileArtifactStore
    const monitor = runtime.generations as GenerationMonitor
    const result = await callComfyTool(runtime as never, 'run', {}, { dshSessionId: 'session-a' })
    const record = monitor.records.get('prompt-1')
    if (record === undefined) throw new Error('提交后应登记生成记录')
    expect(record.provenance).toMatchObject({
      promptId: 'prompt-1', sessionId: 'session-a', workflowPath: 'workflows/demo.json',
      workflowHash: 'wf-hash', inputHash: 'in-hash', digest: DIGEST, jobId: null,
    })
    expect(result.structuredContent.provenance).toMatchObject({ promptId: 'prompt-1', digest: DIGEST })

    monitor.attachJob(record, 'job-42')
    expect(record.provenance?.jobId).toBe('job-42')

    monitor.settle(record, { status: 'completed', finished: true,
      images: [{ filename: 'a.png', subfolder: '', type: 'output', nodeId: '9' }] })
    await store.flush()
    const stored = store.get('prompt-1')
    expect(stored).toMatchObject({ jobId: 'job-42', status: 'completed' })
    expect(stored?.outputs).toEqual([{ filename: 'a.png', subfolder: '', type: 'output', nodeId: '9', kind: 'image' }])
  })
})
