import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/** 每个用例独立 DSH_HOME：验证目录、JSONL 内容、任务号清洗与大小上限轮转。 */
let home = ''
const previous = process.env.DSH_HOME

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'lc-raw-logs-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previous === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous
  await rm(home, { recursive: true, force: true })
})

describe('原始运行日志落盘', () => {
  it('按任务号建目录，每行是 { at, request, response } 的 JSON', async () => {
    const { appendRawLog, rawLogDir, rawLogFile } = await import('../src/session/raw-logs.js')
    const file = await appendRawLog('task-1', 'ollama', { request: { model: 'm' }, response: { status: 200, body: { eval_count: 3 } } })
    expect(file).toBe(rawLogFile('task-1', 'ollama'))
    expect(file.startsWith(rawLogDir('task-1'))).toBe(true)
    const lines = (await readFile(file, 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(1)
    const row = JSON.parse(lines[0] ?? '{}') as { at: string; request: unknown; response: unknown }
    expect(Number.isNaN(Date.parse(row.at))).toBe(false)
    expect(row.request).toEqual({ model: 'm' })
    expect(row.response).toEqual({ status: 200, body: { eval_count: 3 } })
  })

  it('Ollama 与 ComfyUI 各写自己的文件', async () => {
    const { appendRawLog, rawLogDir } = await import('../src/session/raw-logs.js')
    await appendRawLog('task-2', 'ollama', { request: {}, response: {} })
    await appendRawLog('task-2', 'comfyui', { request: {}, response: {} })
    expect((await readdir(rawLogDir('task-2'))).sort()).toEqual(['comfyui.jsonl', 'ollama.jsonl'])
  })

  it('任务号被清洗成安全文件名，不能穿越目录', async () => {
    const { safeAssignmentDir, rawLogDir } = await import('../src/session/raw-logs.js')
    expect(safeAssignmentDir('../../etc/passwd')).toBe('.._.._etc_passwd')
    expect(safeAssignmentDir('a b/c\\d')).toBe('a_b_c_d')
    expect(safeAssignmentDir('')).toBe('unknown-assignment')
    expect(safeAssignmentDir('...')).toBe('unknown-assignment')
    // 清洗后的路径仍在本插件的 raw 目录之下，且没有可穿越的路径分量。
    const dir = rawLogDir('../../evil')
    expect(dir.startsWith(join(home, 'awbotdsh-local-compute'))).toBe(true)
    expect(relative(join(home, 'awbotdsh-local-compute', 'logs', 'raw'), dir)).toBe('.._.._evil')
  })

  it('超过大小上限时轮转成 .1，不会无限增长', async () => {
    const { appendRawLog, rawLogFile } = await import('../src/session/raw-logs.js')
    const file = rawLogFile('task-3', 'comfyui')
    // 预置一个接近上限的文件，下一行必然触发轮转。
    const { mkdir } = await import('node:fs/promises')
    const { dirname } = await import('node:path')
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, 'x'.repeat(8 * 1024 * 1024 - 10), 'utf8')
    await appendRawLog('task-3', 'comfyui', { request: { big: true }, response: { ok: true } })
    const names = await readdir(dirname(file))
    expect(names.sort()).toEqual(['comfyui.jsonl', 'comfyui.jsonl.1'])
  })

  it('单行超长时拒绝写入', async () => {
    const { appendRawLog } = await import('../src/session/raw-logs.js')
    await expect(appendRawLog('task-4', 'ollama', { request: {}, response: 'y'.repeat(2 * 1024 * 1024) })).rejects.toThrow(/超长/)
  })
})
