import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { appendAudit } from '../../src/core/audit.ts'

let root = ''
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'ec-audit-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('审计日志', () => {
  it('超过上限时轮转为 .1，新文件只含新行', async () => {
    const file = join(root, 'audit.jsonl')
    await writeFile(file, 'x'.repeat(2 * 1024 * 1024 + 10), 'utf8')
    await appendAudit(file, { action: 'install', appId: 'app_demo' })
    expect((await stat(`${file}.1`)).size).toBeGreaterThan(2 * 1024 * 1024)
    const lines = (await readFile(file, 'utf8')).trim().split(String.fromCharCode(10))
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? '{}') as { action?: string }).toMatchObject({ action: 'install', appId: 'app_demo' })
  })

  it('未提供文件时静默跳过', async () => {
    await expect(appendAudit(undefined, { action: 'x' })).resolves.toBeUndefined()
  })
})
