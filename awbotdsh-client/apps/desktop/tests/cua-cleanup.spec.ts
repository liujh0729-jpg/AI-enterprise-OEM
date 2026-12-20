import { describe, expect, it } from 'vitest'
import { parseOwnedCuaProcesses, terminateOwnedCuaHelper } from '../src/cua-cleanup.ts'

/**
 * 退出兜底只清理本次安装目录的 CUA 共享服务；
 * 用注入的命令执行器验证，不真的结束进程。
 */
const INSTALL = 'F:\\Program Files\\AWB1'

describe('退出时清理 CUA 共享服务', () => {
  it('只匹配安装目录下的 dsh-cua-windows.exe，大小写与斜杠不敏感', () => {
    const output = [
      '30908\tF:\\Program Files\\AWB1\\resources\\app.asar.unpacked\\dsh\\node_modules\\@deepseek-ai\\dsh-cua-windows\\native\\bin\\win-x64\\dsh-cua-windows.exe',
      '4000\tf:/program files/awb1/resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.exe',
      '5000\tF:\\Program Files\\AWB2\\resources\\app.asar.unpacked\\dsh\\node_modules\\@deepseek-ai\\dsh-cua-windows\\native\\bin\\win-x64\\dsh-cua-windows.exe',
      '6000\tF:\\Program Files\\AWB1\\other.exe',
      'not a row',
    ].join('\r\n')
    expect(parseOwnedCuaProcesses(output, INSTALL)).toEqual([30908, 4000])
  })

  it('Windows 上按 PID 强制结束，且只调用 taskkill 处理匹配项', async () => {
    const calls: Array<{ command: string; args: readonly string[] }> = []
    const run = async (command: string, args: readonly string[]): Promise<string> => {
      calls.push({ command, args })
      if (command === 'powershell.exe') return '123\tF:\\Program Files\\AWB1\\resources\\app.asar.unpacked\\x\\dsh-cua-windows.exe\n'
      return ''
    }
    const killed = await terminateOwnedCuaHelper({ platform: 'win32', installDir: INSTALL, run })
    expect(killed).toEqual([123])
    expect(calls.map(call => call.command)).toEqual(['powershell.exe', 'taskkill.exe'])
    expect(calls[1]?.args).toEqual(['/PID', '123', '/T', '/F'])
  })

  it('非 Windows 或没有安装目录时不执行任何命令', async () => {
    const run = async (): Promise<string> => { throw new Error('should not run') }
    await expect(terminateOwnedCuaHelper({ platform: 'darwin', installDir: INSTALL, run })).resolves.toEqual([])
    await expect(terminateOwnedCuaHelper({ platform: 'win32', installDir: '  ', run })).resolves.toEqual([])
  })

  it('查询或结束失败不抛出，不阻断退出', async () => {
    const run = async (): Promise<string> => { throw new Error('denied') }
    await expect(terminateOwnedCuaHelper({ platform: 'win32', installDir: INSTALL, run })).resolves.toEqual([])
  })
})
