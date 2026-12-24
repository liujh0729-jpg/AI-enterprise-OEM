import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * 日志读写围绕 DSH_HOME 定位数据目录：每个用例用独立临时目录，
 * 断言追加与尾部读取，不影响真实环境。
 */
let home = ''
const previous = process.env.DSH_HOME

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'lc-logs-'))
  process.env.DSH_HOME = home
})

afterEach(async () => {
  if (previous === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previous
  await rm(home, { recursive: true, force: true })
})

describe('本地日志', () => {
  it('追加后能按尾部读取', async () => {
    const { appendLog, readLogTail } = await import('../../src/local-compute/runtime/logs.js')
    await appendLog('first')
    await appendLog('second')
    await appendLog('third')
    expect(await readLogTail(2)).toEqual(['second', 'third'])
  })

  it('没有日志时返回空数组', async () => {
    const { readLogTail } = await import('../../src/local-compute/runtime/logs.js')
    expect(await readLogTail()).toEqual([])
  })
})
