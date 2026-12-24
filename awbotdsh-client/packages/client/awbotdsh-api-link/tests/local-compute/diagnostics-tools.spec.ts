import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { LocalComputeService } from '../../src/local-compute/service.js'
import { localComputeTools } from '../../src/local-compute/tools.js'

/**
 * 诊断工具只依赖本机数据目录与系统只读命令：每个用例用独立临时 DSH_HOME，
 * 不碰真实用户数据。service 只做占位，诊断动作不经过它。
 */
const exec = { signal: new AbortController().signal } as never
const stub = {} as unknown as LocalComputeService

function diagnosticsTool() {
  const tool = localComputeTools(stub).find(item => item.name === 'awbotdsh_local_compute_diagnostics')
  if (!tool) throw new Error('诊断工具未定义')
  return tool
}

async function run(args: Record<string, unknown>): Promise<string> {
  return await diagnosticsTool().execute(args, exec) as string
}

let home = ''
const previous = process.env.DSH_HOME

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'lc-diagnostics-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previous === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous
  await rm(home, { recursive: true, force: true })
})

describe('awbotdsh_local_compute_diagnostics', () => {
  it('工具名唯一，且诊断描述同时含中文与英文段', () => {
    const names = localComputeTools(stub).map(item => item.name)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toContain('awbotdsh_local_compute_diagnostics')
    const description = diagnosticsTool().description
    expect(description).toMatch(/[\u4e00-\u9fff]/)
    expect(description).toMatch(/[A-Za-z]{4,}/)
    expect(description).toContain('中文：')
    for (const action of ['logs', 'ports', 'storage', 'docker', 'clear_cache', 'data_dir']) {
      expect(description).toContain(action)
    }
    expect(description).toMatch(/confirm=true/)
  })

  it('action 是必填参数', () => {
    const parameters = diagnosticsTool().parameters as { required?: string[]; properties: Record<string, unknown> }
    expect(parameters.required).toEqual(['action'])
    expect(Object.keys(parameters.properties).sort()).toEqual(['action', 'confirm', 'containerId', 'dockerAction', 'lines'])
  })

  it('clear_cache 未确认时拒绝执行且不删除文件', async () => {
    const cache = join(home, 'awbotdsh-local-compute', 'cache')
    await mkdir(cache, { recursive: true })
    await writeFile(join(cache, 'blob.bin'), 'x'.repeat(32))
    const value = JSON.parse(await run({ action: 'clear_cache' })) as Record<string, unknown>
    expect(value).toMatchObject({ ok: false, requiresConfirm: true })
    expect(await readdir(cache)).toEqual(['blob.bin'])
  })

  it('clear_cache 确认后清理缓存目录并报告释放字节数', async () => {
    const cache = join(home, 'awbotdsh-local-compute', 'cache')
    await mkdir(cache, { recursive: true })
    await writeFile(join(cache, 'blob.bin'), 'x'.repeat(32))
    const value = JSON.parse(await run({ action: 'clear_cache', confirm: true })) as Record<string, unknown>
    expect(value).toMatchObject({ ok: true, cleared: ['cache'], freedBytes: 32 })
    await expect(readdir(cache)).rejects.toThrow()
  })

  it('data_dir 返回本机数据目录，只读不创建额外内容', async () => {
    const value = JSON.parse(await run({ action: 'data_dir' })) as { path: string }
    expect(value.path).toBe(join(home, 'awbotdsh-local-compute'))
  })

  it('storage 统计数据目录的字节数与文件数', async () => {
    const root = join(home, 'awbotdsh-local-compute')
    await mkdir(join(root, 'state'), { recursive: true })
    await writeFile(join(root, 'state', 'a.json'), 'abcd')
    const value = JSON.parse(await run({ action: 'storage' })) as { path: string; bytes: number; files: number }
    expect(value.path).toBe(root)
    expect(value.bytes).toBeGreaterThanOrEqual(4)
    expect(value.files).toBe(1)
  })

  it('logs 读取日志尾部并遵守行数参数', async () => {
    const { appendLog } = await import('../../src/local-compute/runtime/logs.js')
    await appendLog('one')
    await appendLog('two')
    await appendLog('three')
    const value = JSON.parse(await run({ action: 'logs', lines: 2 })) as { lines: string[] }
    expect(value.lines).toEqual(['two', 'three'])
    const all = JSON.parse(await run({ action: 'logs' })) as { lines: string[] }
    expect(all.lines).toEqual(['one', 'two', 'three'])
  })

  it('logs 的行数参数被夹到 1..2000', async () => {
    const { appendLog } = await import('../../src/local-compute/runtime/logs.js')
    await appendLog('only')
    const low = JSON.parse(await run({ action: 'logs', lines: 0 })) as { lines: string[] }
    expect(low.lines).toEqual(['only'])
    const high = JSON.parse(await run({ action: 'logs', lines: 99_999 })) as { lines: string[] }
    expect(high.lines).toEqual(['only'])
  })

  it('ports 返回被监视端口列表（只读系统命令，失败时为空）', async () => {
    const value = JSON.parse(await run({ action: 'ports' })) as { watched: unknown[] }
    expect(Array.isArray(value.watched)).toBe(true)
  })

  it('docker start/stop/restart 缺少 containerId 时在调用 Docker 前报错', async () => {
    for (const dockerAction of ['start', 'stop', 'restart']) {
      await expect(run({ action: 'docker', dockerAction })).rejects.toThrow(`docker ${dockerAction} 需要 containerId`)
    }
  })

  it('未知 action 被拒绝', async () => {
    // action 的 enum 在 defineTool 的参数校验里先拦下未知值。
    await expect(run({ action: 'bogus' })).rejects.toThrow(/invalid arguments/)
  })

  it('未知 dockerAction 被拒绝', async () => {
    await expect(run({ action: 'docker', dockerAction: 'remove', containerId: 'abc' })).rejects.toThrow(/invalid arguments/)
  })
})
