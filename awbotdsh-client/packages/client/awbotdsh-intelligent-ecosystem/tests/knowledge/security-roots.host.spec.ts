import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { securityAllowedRoots, securityFilePath } from '../../src/knowledge/security-tools.ts'

const ALLOW_ROOTS_ENV = 'AWBOT_SECURITY_ALLOW_ROOTS'

interface Fixture {
  home: string
  outside: string
  cleanup: () => Promise<void>
}

async function fixture (): Promise<Fixture> {
  const home = await mkdtemp(join(tmpdir(), 'awbotdsh-security-home-'))
  const outside = await mkdtemp(join(tmpdir(), 'awbotdsh-security-out-'))
  await mkdir(join(home, 'awbotdsh-kb'), { recursive: true })
  await mkdir(join(home, 'awbotdsh-ecosystem'), { recursive: true })
  await writeFile(join(home, 'root.bin'), 'root')
  await writeFile(join(home, 'awbotdsh-kb', 'sample.bin'), 'kb')
  await writeFile(join(home, 'awbotdsh-ecosystem', 'eco.bin'), 'eco')
  await writeFile(join(outside, 'evil.bin'), 'evil')
  return {
    home,
    outside,
    cleanup: async () => { await rm(home, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }) },
  }
}

afterEach(() => { Reflect.deleteProperty(process.env, ALLOW_ROOTS_ENV) })

describe('security analysis file scope', () => {
  it('allows $DSH_HOME plus its knowledge and ecosystem directories by default', async () => {
    const { home, cleanup } = await fixture()
    try {
      const roots = await securityAllowedRoots(home)
      expect(roots).toHaveLength(3)
      expect(roots).toContain(await realpath(home))
      expect(roots).toContain(await realpath(join(home, 'awbotdsh-kb')))
      expect(roots).toContain(await realpath(join(home, 'awbotdsh-ecosystem')))
      await expect(securityFilePath(home, join(home, 'root.bin'))).resolves.toBe(await realpath(join(home, 'root.bin')))
      await expect(securityFilePath(home, join(home, 'awbotdsh-kb', 'sample.bin'))).resolves.toBe(await realpath(join(home, 'awbotdsh-kb', 'sample.bin')))
      await expect(securityFilePath(home, join(home, 'awbotdsh-ecosystem', 'eco.bin'))).resolves.toBe(await realpath(join(home, 'awbotdsh-ecosystem', 'eco.bin')))
    } finally {
      await cleanup()
    }
  })

  it('refuses absolute files outside the allowed roots with an actionable error', async () => {
    const { home, outside, cleanup } = await fixture()
    try {
      await expect(securityFilePath(home, join(outside, 'evil.bin'))).rejects.toThrow(ALLOW_ROOTS_ENV)
      await expect(securityFilePath(home, join(outside, 'evil.bin'))).rejects.toThrow(/仅允许分析/)
    } finally {
      await cleanup()
    }
  })

  it('refuses `..` traversal and directories leave the roots', async () => {
    const { home, outside, cleanup } = await fixture()
    try {
      // 保留字面 `..`：realpath 之后仍落在白名单外，必须拒绝。
      const traversal = `${join(home, 'awbotdsh-kb')}${sep}..${sep}..${sep}${basename(outside)}${sep}evil.bin`
      expect(traversal).toContain('..')
      await expect(securityFilePath(home, traversal)).rejects.toThrow(/仅允许分析/)
      await expect(securityFilePath(home, join(home, 'awbotdsh-kb'))).rejects.toThrow(/128MB/)
      await expect(securityFilePath(home, 'relative.bin')).rejects.toThrow(/绝对路径/)
      await expect(securityFilePath(home, join(home, 'missing.bin'))).rejects.toThrow(/无法读取/)
    } finally {
      await cleanup()
    }
  })

  it('refuses a symlinked directory that points outside the roots', async () => {
    const { home, outside, cleanup } = await fixture()
    try {
      // 目录联接在 Windows 上不需要管理员权限，符号目录在 POSIX 上无需额外特权。
      await symlink(outside, join(home, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
      await expect(securityFilePath(home, join(home, 'linked', 'evil.bin'))).rejects.toThrow(/仅允许分析/)
      // realpath 已解开链接，白名单目录本身不受影响。
      await expect(securityFilePath(home, join(home, 'root.bin'))).resolves.toBe(await realpath(join(home, 'root.bin')))
    } finally {
      await cleanup()
    }
  })

  it('adds only explicitly configured roots from AWBOT_SECURITY_ALLOW_ROOTS', async () => {
    const { home, outside, cleanup } = await fixture()
    const second = await mkdtemp(join(tmpdir(), 'awbotdsh-security-extra-'))
    try {
      await writeFile(join(second, 'extra.bin'), 'extra')
      process.env[ALLOW_ROOTS_ENV] = [outside, second].join(delimiter)
      const roots = await securityAllowedRoots(home)
      expect(roots).toHaveLength(5)
      await expect(securityFilePath(home, join(outside, 'evil.bin'))).resolves.toBe(await realpath(join(outside, 'evil.bin')))
      await expect(securityFilePath(home, join(second, 'extra.bin'))).resolves.toBe(await realpath(join(second, 'extra.bin')))
      const unconfigured = await mkdtemp(join(tmpdir(), 'awbotdsh-security-other-'))
      try {
        await writeFile(join(unconfigured, 'other.bin'), 'other')
        await expect(securityFilePath(home, join(unconfigured, 'other.bin'))).rejects.toThrow(/仅允许分析/)
      } finally {
        await rm(unconfigured, { recursive: true, force: true })
      }
    } finally {
      Reflect.deleteProperty(process.env, ALLOW_ROOTS_ENV)
      await rm(second, { recursive: true, force: true })
      await cleanup()
    }
  })
})
