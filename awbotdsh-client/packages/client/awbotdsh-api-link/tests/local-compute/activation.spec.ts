import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { activate, activationPaths, recoverIncompleteActivations, writeJournal } from '../../src/local-compute/runtime/activation.js'

/**
 * 每个用例一个临时 runtimes 目录，覆盖换位成功、验证失败回滚、
 * 启动恢复的各崩溃窗口。
 */
let root = ''
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'lc-activation-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const read = (path: string) => readFile(path, 'utf8')
const exists = async (path: string) => readFile(path).then(() => true, () => false)
const validateAlwaysOk = async () => undefined

describe('运行时激活（移植自参考实现）', () => {
  it('首次安装：staging 换位为 active，journal 被清除', async () => {
    const active = join(root, 'ffmpeg')
    const paths = activationPaths(active)
    await mkdir(paths.staging, { recursive: true })
    await writeFile(join(paths.staging, 'tool'), 'new')
    await activate(active, { runtimeId: 'ffmpeg', version: '1', validate: validateAlwaysOk })
    expect(await read(join(active, 'tool'))).toBe('new')
    expect(await exists(paths.journal)).toBe(false)
  })

  it('升级：旧版本备份后换位，成功后备份删除', async () => {
    const active = join(root, 'ffmpeg')
    const paths = activationPaths(active)
    await mkdir(active, { recursive: true })
    await writeFile(join(active, 'tool'), 'old')
    await mkdir(paths.staging, { recursive: true })
    await writeFile(join(paths.staging, 'tool'), 'new')
    await activate(active, { runtimeId: 'ffmpeg', version: '2', validate: validateAlwaysOk })
    expect(await read(join(active, 'tool'))).toBe('new')
    expect(await exists(paths.backup)).toBe(false)
  })

  it('新版本验证失败时回滚旧版本', async () => {
    const active = join(root, 'ffmpeg')
    const paths = activationPaths(active)
    await mkdir(active, { recursive: true })
    await writeFile(join(active, 'tool'), 'old')
    await mkdir(paths.staging, { recursive: true })
    await writeFile(join(paths.staging, 'tool'), 'broken')
    await expect(activate(active, {
      runtimeId: 'ffmpeg', version: '2',
      validate: async () => { throw new Error('健康检查失败') },
    })).rejects.toThrow('健康检查失败')
    expect(await read(join(active, 'tool'))).toBe('old')
    expect(await exists(paths.journal)).toBe(false)
  })

  it('启动恢复：无 journal 时保守恢复 backup', async () => {
    const active = join(root, 'ffmpeg')
    const paths = activationPaths(active)
    await mkdir(active, { recursive: true })
    await writeFile(join(active, 'tool'), 'unverified-new')
    await mkdir(paths.backup, { recursive: true })
    await writeFile(join(paths.backup, 'tool'), 'old')
    await recoverIncompleteActivations(root, validateAlwaysOk)
    expect(await read(join(active, 'tool'))).toBe('old')
    expect(await exists(paths.backup)).toBe(false)
  })

  it('启动恢复：prepared 阶段不把旧 active 误认成新版本', async () => {
    const active = join(root, 'ffmpeg')
    const paths = activationPaths(active)
    await mkdir(active, { recursive: true })
    await writeFile(join(active, 'tool'), 'old')
    await mkdir(paths.staging, { recursive: true })
    await writeFile(join(paths.staging, 'tool'), 'new')
    await writeJournal(paths, { runtimeId: 'ffmpeg', version: '2', phase: 'prepared', hadActive: true })
    await recoverIncompleteActivations(root, async () => { throw new Error('不该验证旧 active') })
    expect(await read(join(active, 'tool'))).toBe('old')
    expect(await exists(paths.staging)).toBe(false)
  })

  it('启动恢复：active_swapped 且新版本无效时回滚', async () => {
    const active = join(root, 'ffmpeg')
    const paths = activationPaths(active)
    await mkdir(active, { recursive: true })
    await writeFile(join(active, 'tool'), 'broken')
    await mkdir(paths.backup, { recursive: true })
    await writeFile(join(paths.backup, 'tool'), 'old')
    await writeJournal(paths, { runtimeId: 'ffmpeg', version: '2', phase: 'active_swapped', hadActive: true })
    await recoverIncompleteActivations(root, async () => { throw new Error('invalid') })
    expect(await read(join(active, 'tool'))).toBe('old')
  })
})
