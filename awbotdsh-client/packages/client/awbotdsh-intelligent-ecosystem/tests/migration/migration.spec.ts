import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateEcosystem, type EcosystemMigrationReport } from '../../src/core/migrate/ecosystem-migration.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // Windows 上偶有句柄未释放，交给系统清理临时目录。
    }
  }
})

interface Sandbox {
  base: string
  root: string
  dshHome: string
  legacy: string
  ecosystem: string
}

/** 建一个注入 root 的沙箱：源与目标都在 base 下，base 随用例销毁。 */
function sandbox(): Sandbox {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'ecosystem-migrate-')))
  roots.push(base)
  const root = join(base, 'root')
  const dshHome = join(root, 'dsh-home')
  mkdirSync(dshHome, { recursive: true })
  return { base, root, dshHome, legacy: join(root, 'legacy-appdata', 'xiaoshijie'), ecosystem: join(dshHome, 'awbotdsh-ecosystem') }
}

function write(file: string, body: string): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, body)
}

function sha256(body: string): string {
  return createHash('sha256').update(body).digest('hex')
}

async function run(box: Sandbox): Promise<EcosystemMigrationReport> {
  return migrateEcosystem({ root: box.root, dshHome: box.dshHome, legacyWorldDir: box.legacy, stamp: 'test-run' })
}

describe('migrateEcosystem', () => {
  it('空源：建齐目标布局，报告计数全 0 并落盘', async () => {
    const box = sandbox()
    const report = await run(box)

    expect(report.errors).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.counts).toEqual({ moved: 0, skippedConflicts: 0, deduped: 0 })
    expect(report.moved).toBe(0)
    expect(report.deduped).toBe(0)
    expect(report.skippedConflicts).toEqual([])
    expect(report.sources.map(item => item.status)).toEqual(['missing', 'missing', 'missing'])
    expect(report.sources.map(item => item.label)).toEqual(['insight', 'legacy-world', 'supply'])

    for (const dir of ['world', 'social', 'supply', 'assets', 'p2p', 'apps', 'market', 'tickets', 'tasks']) {
      expect(existsSync(join(box.ecosystem, dir))).toBe(true)
    }
    const persisted = JSON.parse(readFileSync(report.reportFile, 'utf8')) as EcosystemMigrationReport
    expect(persisted.counts).toEqual({ moved: 0, skippedConflicts: 0, deduped: 0 })
    expect(persisted.sources.length).toBe(3)
  })

  it('正常迁移：三源按现状合并，小世界 world.sqlite / files / keys 不迁，资产按 sha256 去重', async () => {
    const box = sandbox()
    const asset = sha256('same-asset')
    write(join(box.dshHome, 'awbotdsh-insight', 'mailbox', 'inbox.json'), '{"mail":1}')
    write(join(box.dshHome, 'awbotdsh-insight', 'assets', asset), 'same-asset')
    write(join(box.dshHome, 'awbotdsh-supply', 'drafts.json'), '{"draft":1}')
    // 供需侧同内容资产：目标只该出现一份，其余记为去重。
    write(join(box.dshHome, 'awbotdsh-supply', 'assets', asset), 'same-asset')
    write(join(box.legacy, 'page.json'), '{"pages":1}')
    write(join(box.legacy, 'world.sqlite'), 'sqlite-bytes')
    write(join(box.legacy, 'files', 'blob.bin'), 'blob')
    write(join(box.legacy, 'keys', 'node.key'), 'secret')

    const report = await run(box)

    expect(report.errors).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.skippedConflicts).toEqual([])
    expect(report.moved).toBe(4)
    expect(report.deduped).toBe(1)
    expect(report.counts).toEqual({ moved: 4, skippedConflicts: 0, deduped: 1 })

    expect(readFileSync(join(box.ecosystem, 'mailbox', 'inbox.json'), 'utf8')).toBe('{"mail":1}')
    expect(readFileSync(join(box.ecosystem, 'assets', asset), 'utf8')).toBe('same-asset')
    expect(readFileSync(join(box.ecosystem, 'supply', 'drafts.json'), 'utf8')).toBe('{"draft":1}')
    expect(readFileSync(join(box.ecosystem, 'world', 'page.json'), 'utf8')).toBe('{"pages":1}')

    expect(existsSync(join(box.ecosystem, 'world', 'world.sqlite'))).toBe(false)
    expect(existsSync(join(box.ecosystem, 'world', 'files'))).toBe(false)
    expect(existsSync(join(box.ecosystem, 'world', 'keys'))).toBe(false)
    expect(existsSync(join(box.ecosystem, 'supply', 'assets', asset))).toBe(false)

    const legacySummary = report.sources.find(item => item.label === 'legacy-world')
    expect(legacySummary?.status).toBe('migrated')
    expect(legacySummary?.omitted).toEqual(['world.sqlite', 'files', 'keys'])
    expect(legacySummary?.snapshot).not.toBe('')
    expect(existsSync(join(legacySummary?.snapshot ?? '', 'page.json'))).toBe(true)
    expect(existsSync(join(box.ecosystem, 'backups', 'pre-migrate-test-run', 'insight', 'mailbox', 'inbox.json'))).toBe(true)
  })

  it('幂等：第二次运行零变更', async () => {
    const box = sandbox()
    write(join(box.dshHome, 'awbotdsh-insight', 'mailbox', 'inbox.json'), '{"mail":1}')
    write(join(box.dshHome, 'awbotdsh-supply', 'drafts.json'), '{"draft":1}')
    write(join(box.legacy, 'page.json'), '{"pages":1}')

    const first = await run(box)
    expect(first.counts.moved).toBe(3)

    const second = await run(box)
    expect(second.counts).toEqual({ moved: 0, skippedConflicts: 0, deduped: 0 })
    expect(second.skippedConflicts).toEqual([])
    expect(second.errors).toEqual([])
    expect(second.ok).toBe(true)
    expect(second.sources.every(item => item.status === 'migrated')).toBe(true)
  })

  it('冲突跳过：目标同名文件内容不同时不覆盖，只记录 skippedConflicts', async () => {
    const box = sandbox()
    write(join(box.dshHome, 'awbotdsh-insight', 'mailbox', 'inbox.json'), '{"mail":"new"}')
    write(join(box.ecosystem, 'mailbox', 'inbox.json'), '{"mail":"kept"}')

    const report = await run(box)

    expect(report.skippedConflicts.length).toBe(1)
    expect(report.skippedConflicts[0]?.reason).toBe('content-differs')
    expect(report.skippedConflicts[0]?.target).toBe(join(box.ecosystem, 'mailbox', 'inbox.json'))
    expect(report.counts.skippedConflicts).toBe(1)
    expect(report.counts.moved).toBe(0)
    expect(report.ok).toBe(true)
    expect(readFileSync(join(box.ecosystem, 'mailbox', 'inbox.json'), 'utf8')).toBe('{"mail":"kept"}')
  })

  it('符号链接拒绝：不跟随、不复制、报告记录原因', async (ctx) => {
    const box = sandbox()
    const insight = join(box.dshHome, 'awbotdsh-insight')
    const outside = join(box.base, 'outside')
    write(join(outside, 'secret.txt'), 'secret')
    write(join(insight, 'mailbox', 'inbox.json'), '{"mail":1}')
    try {
      symlinkSync(outside, join(insight, 'escape'), 'dir')
    } catch {
      ctx.skip()
      return
    }

    const report = await run(box)

    expect(report.ok).toBe(false)
    expect(report.errors.join(' ')).toMatch(/符号链接|快照失败/u)
    expect(report.skippedConflicts.some(item => item.reason === 'source-symlink')).toBe(true)
    expect(existsSync(join(box.ecosystem, 'escape'))).toBe(false)
    expect(existsSync(join(box.ecosystem, 'mailbox', 'inbox.json'))).toBe(true)
  })

  it('拒绝在注入的 root 之外建目标目录', async () => {
    const box = sandbox()
    const report = await migrateEcosystem({ root: box.root, dshHome: join(box.base, 'elsewhere'), legacyWorldDir: box.legacy })
    expect(report.ok).toBe(false)
    expect(report.errors.join(' ')).toMatch(/root/u)
    expect(report.reportFile).toBe('')
    expect(existsSync(join(box.base, 'elsewhere', 'awbotdsh-ecosystem'))).toBe(false)
  })
})
