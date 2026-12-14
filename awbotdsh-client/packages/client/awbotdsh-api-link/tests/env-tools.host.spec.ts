/**
 * awbotdsh_env_install：Agent 只在用户确认后安装；未确认时返回缺失清单而不改动本机。
 */
import { describe, expect, it } from 'vitest'
import type { EnvironmentMonitor } from '../src/environment/monitor.ts'
import { envCheckTools } from '../src/environment/tools.ts'
import type { EnvReport } from '../src/environment/types.ts'

type Exec = (args: Record<string, unknown>) => Promise<string>

const report: EnvReport = {
  checkedAt: '2026-01-01T00:00:00.000Z',
  overall: 'warn',
  items: [
    { id: 'ffmpeg', group: 'runtime', status: 'missing', required: true, detail: { zh: '未找到 FFmpeg', en: 'FFmpeg was not found' } },
  ],
  summary: { ok: 0, warn: 0, missing: 1, unsupported: 0, info: 0 },
  capabilities: [],
}

function harness(): { exec: Exec; calls: string[] } {
  const calls: string[] = []
  const monitor = {
    scan: async () => report,
    install: async (id: string) => {
      calls.push(id)
      return {
        result: { id, path: `C:/tools/${id}`, version: '1.0.0', detail: 'installed' },
        report: {
          ...report,
          overall: 'ok',
          items: report.items.map(row => ({ ...row, status: 'ok' as const })),
          summary: { ok: 1, warn: 0, missing: 0, unsupported: 0, info: 0 },
        },
      }
    },
  } as unknown as EnvironmentMonitor
  const definition = envCheckTools(monitor)[1]
  if (!definition) throw new Error('安装工具未定义')
  return { exec: (args: Record<string, unknown>) => (definition as unknown as { execute: Exec }).execute(args), calls }
}

describe('awbotdsh_env_install', () => {
  it('未确认时只返回缺失清单，不安装', async () => {
    const { exec, calls } = harness()
    const result = JSON.parse(await exec({ id: 'ffmpeg' })) as Record<string, unknown>
    expect(result).toMatchObject({ ok: false, requiresConfirm: true })
    expect(result.missing).toEqual([expect.objectContaining({ id: 'ffmpeg', status: 'missing', required: true })])
    expect(calls).toEqual([])
  })

  it('确认后调用安装并返回剩余项', async () => {
    const { exec, calls } = harness()
    const result = JSON.parse(await exec({ id: 'ffmpeg', confirm: true })) as Record<string, unknown>
    expect(result).toMatchObject({ ok: true, installed: expect.objectContaining({ id: 'ffmpeg' }) as unknown, remaining: [] })
    expect(calls).toEqual(['ffmpeg'])
  })

  it('接受微信开发者工具安装项', async () => {
    const { exec, calls } = harness()
    const result = JSON.parse(await exec({ id: 'wechat-devtools', confirm: true })) as Record<string, unknown>
    expect(result).toMatchObject({ ok: true, installed: expect.objectContaining({ id: 'wechat-devtools' }) as unknown })
    expect(calls).toEqual(['wechat-devtools'])
  })

  it('接受 Android SDK 与模拟器安装项', async () => {
    for (const id of ['android-sdk', 'android-emulator']) {
      const { exec, calls } = harness()
      const result = JSON.parse(await exec({ id, confirm: true })) as { ok: boolean; installed: { id: string } }
      expect(result.ok).toBe(true)
      expect(result.installed.id).toBe(id)
      expect(calls).toEqual([id])
    }
  })

  it('不支持的组件在参数校验阶段被拒绝', async () => {
    const { exec, calls } = harness()
    await expect(exec({ id: 'nope', confirm: true })).rejects.toThrow(/must be one of/)
    expect(calls).toEqual([])
  })
})
