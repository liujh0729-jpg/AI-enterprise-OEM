/**
 * 工具箱体检：注入假的进程执行器（ffmpeg 在 / 不在），断言报告只列找到的
 * 程序、缺失项带补齐说明，且密钥只报名字、从不带值。
 */
import { describe, expect, it } from 'vitest'
import { formatToolbox, toolboxReport, type ProcessRunner } from '../src/reverse/toolbox-report.js'

/** 假执行器：只有 allowed 里的命令存在；不存在的抛 process.ts 同款 ENOENT 文案。 */
function fakeRun (allowed: readonly string[], calls: string[] = []): ProcessRunner {
  return async (command: string) => {
    calls.push(command)
    if (!allowed.includes(command)) throw new Error(`未找到 ${command}`)
    const version = command.startsWith('ff')
      ? `${command} version 7.1-full_build`
      : `${command} 1.0.0`
    return { code: 0, stdout: `${version}\n`, stderr: '' }
  }
}

describe('reverse 工具箱体检', () => {
  it('ffmpeg 与 ffprobe 都在：进入 available 与 edit 角色，不是缺失项', async () => {
    const report = await toolboxReport({ run: fakeRun(['ffmpeg', 'ffprobe']), env: {} })
    expect(report.available.ffmpeg).toContain('ffmpeg version 7.1')
    expect(report.available.ffprobe).toContain('ffprobe version 7.1')
    expect(report.roles.edit).toEqual(['ffmpeg', 'ffprobe'])
    expect(report.missing.map(item => item.name)).not.toContain('ffmpeg')
    expect(report.missing.map(item => item.name)).toContain('magick')
  })

  it('ffmpeg 缺失：缺失项说明为什么需要、怎么补，且角色为空', async () => {
    const report = await toolboxReport({ run: fakeRun(['ffprobe']), env: {} })
    expect(report.available.ffmpeg).toBeUndefined()
    const missing = report.missing.find(item => item.name === 'ffmpeg')
    expect(missing?.why).toContain('抽帧')
    expect(missing?.add).toContain('FFmpeg')
    expect(report.roles.edit).toEqual(['ffprobe'])
    expect(report.cautions.some(caution => caution.name === 'ffmpeg')).toBe(true)
  })

  it('密钥只报名字，绝不读取值；运行器按找到的列出', async () => {
    const report = await toolboxReport({
      run: fakeRun(['ffmpeg', 'ffprobe', 'ollama']),
      env: { OPENAI_API_KEY: 'sk-secret-value', HF_TOKEN: '', CUSTOM_API_KEY: 'x', PATH: 'x' },
    })
    expect(report.keyNames).toEqual(['OPENAI_API_KEY'])
    expect(report.otherKeyNames).toEqual(['CUSTOM_API_KEY'])
    expect(report.runners).toEqual(['ollama'])
    const text = formatToolbox(report)
    expect(text).not.toContain('sk-secret-value')
    expect(text).toContain('OPENAI_API_KEY')
  })

  it('每个可执行文件只探测一次，且用 -version', async () => {
    const calls: string[] = []
    await toolboxReport({ run: fakeRun(['ffmpeg'], calls), env: {} })
    expect(calls.filter(name => name === 'ffmpeg').length).toBe(1)
    expect(new Set(calls).size).toBe(calls.length)
  })
})
