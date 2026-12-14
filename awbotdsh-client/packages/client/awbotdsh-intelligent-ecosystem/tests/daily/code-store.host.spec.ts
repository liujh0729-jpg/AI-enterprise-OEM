import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CodeStore } from '../../src/daily/code/store.ts'
import { removeTree } from '../helpers/cleanup.host.ts'

let dir = ''
let file = ''

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'daily-code-store-'))
  file = join(dir, 'code.json')
})

afterEach(async () => {
  await removeTree(dir)
})

describe('code store', () => {
  it('marks runs left running by a previous process as failed on startup', async () => {
    await writeFile(file, JSON.stringify({
      version: 1,
      nextProjectId: 2,
      nextRunId: 2,
      projects: [],
      runs: [{
        id: 1,
        projectId: 1,
        kind: 'dev',
        command: 'npm run dev',
        cwd: dir,
        status: 'running',
        exitCode: null,
        startedAt: new Date().toISOString(),
        logPath: join(dir, 'run-1.log'),
      }],
    }), 'utf8')
    const store = new CodeStore(file, join(dir, 'logs'))
    await store.init()
    const recovered = store.getRun(1)
    expect(recovered.status).toBe('failed')
    expect(recovered.exitCode).toBeNull()
    expect(recovered.endedAt).toBeTruthy()
    const persisted = JSON.parse(await readFile(file, 'utf8')) as { runs: Array<{ status: string }> }
    expect(persisted.runs[0]?.status).toBe('failed')
  })

  it('refuses to clear the store when the file exists but cannot be read', async () => {
    await mkdir(file)
    const store = new CodeStore(file, join(dir, 'logs'))
    await expect(store.init()).rejects.toThrow()
    expect(() => store.listProjects()).toThrow('编程卡片存储尚未初始化')
  })
})
