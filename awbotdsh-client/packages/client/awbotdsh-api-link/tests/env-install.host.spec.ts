/**
 * 环境一键安装器：官方下载白名单、取消清理、cmd 参数引用与安装后校验。
 * 安装流程用 fake 下载/解压驱动，不联网、不执行真实安装包。
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  archiveInstallIo,
  buildBatchCommandLine,
  download,
  flutterReleaseUrl,
  githubReleaseDownloadUrl,
  installArchive,
  isOfficialDownloadUrl,
  runBatch,
  wechatDevtoolsInstallerFrom,
  type ArchiveInstallIo,
} from '../src/environment/install.ts'

let dir = ''

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'env-install-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('官方下载白名单', () => {
  it('只接受 https + 预期域名/路径前缀', () => {
    expect(isOfficialDownloadUrl('https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip')).toBe(true)
    expect(isOfficialDownloadUrl('https://github.com/astral-sh/uv/releases/latest/download/uv.zip')).toBe(true)
    expect(isOfficialDownloadUrl('https://dl.google.com/android/repository/commandlinetools-win-17093898_latest.zip')).toBe(true)
    expect(isOfficialDownloadUrl('https://storage.flutter-io.cn/flutter_infra_release/releases/stable/windows/flutter_windows_3.35.0-stable.zip')).toBe(true)
    expect(isOfficialDownloadUrl('https://dldir1.qq.com/WechatWebDev/release/x/wechat_devtools_2.02.2612010_win32_x64.exe')).toBe(true)

    expect(isOfficialDownloadUrl('https://evil.example.com/uv.zip')).toBe(false)
    expect(isOfficialDownloadUrl('http://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip')).toBe(false)
    // 只比主机名与路径前缀，不能靠子域名/路径后缀绕过。
    expect(isOfficialDownloadUrl('https://nodejs.org.evil.com/dist/x.zip')).toBe(false)
    expect(isOfficialDownloadUrl('https://github.com.evil.com/astral-sh/uv/x.zip')).toBe(false)
    expect(isOfficialDownloadUrl('https://dl.google.com/other/x.zip')).toBe(false)
    expect(isOfficialDownloadUrl('https://dldir1.qq.com/other/wechat_devtools_1.0_win32_x64.exe')).toBe(false)
    expect(isOfficialDownloadUrl('not-a-url')).toBe(false)
  })

  it('非白名单地址在联网前就被拒绝', async () => {
    const signal = new AbortController().signal
    await expect(download('https://evil.example.com/uv.zip', join(dir, 'uv.zip'), signal)).rejects.toThrow(/白名单/)
    await expect(download('http://github.com/astral-sh/uv/releases/x.zip', join(dir, 'uv.zip'), signal)).rejects.toThrow(/白名单/)
  })

  it('发布 API 与版本清单给出的地址也要过白名单', () => {
    const repo = 'git-for-windows/git'
    expect(githubReleaseDownloadUrl(repo, 'https://github.com/git-for-windows/git/releases/download/v2.47.0/MinGit-2.47.0-64-bit.zip'))
      .toBe('https://github.com/git-for-windows/git/releases/download/v2.47.0/MinGit-2.47.0-64-bit.zip')
    expect(githubReleaseDownloadUrl(repo, 'https://evil.example.com/MinGit-2.47.0-64-bit.zip')).toBe('')
    expect(githubReleaseDownloadUrl(repo, 'https://github.com/other/repo/releases/download/v1/MinGit.zip')).toBe('')

    const mirror = 'https://storage.flutter-io.cn/flutter_infra_release/releases'
    expect(flutterReleaseUrl(mirror, 'stable/windows/flutter_windows_3.35.0-stable.zip'))
      .toBe('https://storage.flutter-io.cn/flutter_infra_release/releases/stable/windows/flutter_windows_3.35.0-stable.zip')
    expect(() => flutterReleaseUrl(mirror, 'https://evil.example.com/flutter.zip')).toThrow(/官方镜像/)
    expect(() => flutterReleaseUrl(mirror, '../../../../evil/flutter.zip')).toThrow(/官方镜像/)

    expect(wechatDevtoolsInstallerFrom('https://dldir1.qq.com/other/wechat_devtools_1.0_win32_x64.exe')).toBeNull()
  })
})

describe('安装流程（fake 下载/解压）', () => {
  it('临时目录在插件数据目录内，文件名固定', () => {
    const temp = archiveInstallIo.temp('ffmpeg')
    expect(temp).toContain(join('awbotdsh-link', 'downloads'))
    expect(basename(temp)).toMatch(/^ffmpeg-\d+$/)
    expect(archiveInstallIo.target('ffmpeg')).toMatch(/awbotdsh-link[\\/]tools[\\/]ffmpeg$/)
  })

  function uvIo(overrides: Partial<ArchiveInstallIo>): ArchiveInstallIo {
    const temp = join(dir, 'downloads', 'uv-1')
    const target = join(dir, 'tools', 'uv')
    return {
      urls: async () => ['https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip'],
      download: async (_url, destination) => { await writeFile(destination, 'zip-bytes') },
      extract: async () => undefined,
      target: () => target,
      temp: () => temp,
      ...overrides,
    }
  }

  it.skipIf(process.platform !== 'win32')('支持的平台安装成功并清理临时目录', async () => {
    const io = uvIo({
      download: async (_url, destination) => { await writeFile(destination, 'zip-bytes') },
      extract: async (_archive, directory) => { await writeFile(join(directory, 'uv.exe'), 'fake-binary') },
    })
    const result = await installArchive('uv', new AbortController().signal, io)
    expect(result).toMatchObject({ id: 'uv', path: join(io.target('uv'), 'uv.exe') })
    expect((await stat(join(io.target('uv'), 'uv.exe'))).isFile()).toBe(true)
    await expect(stat(io.temp('uv'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.skipIf(process.platform !== 'win32')('安装包里缺可执行文件时报错，不静默成功', async () => {
    const io = uvIo({})
    await expect(installArchive('uv', new AbortController().signal, io)).rejects.toThrow(/没有 uv\.exe/)
    await expect(stat(io.temp('uv'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.skipIf(process.platform !== 'win32')('取消 signal 中止下载并清理半成品', async () => {
    const controller = new AbortController()
    const io = uvIo({
      download: async (_url, destination, signal) => {
        await writeFile(destination, 'partial-bytes')
        controller.abort(new Error('用户取消安装'))
        signal.throwIfAborted()
      },
      extract: async () => { throw new Error('取消后不应解压') },
    })
    await expect(installArchive('uv', controller.signal, io)).rejects.toThrow(/用户取消安装/)
    await expect(stat(io.temp('uv'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.skipIf(process.platform === 'win32')('非 Windows 平台明确拒绝并提示手动安装', async () => {
    const io = uvIo({})
    await expect(installArchive('uv', new AbortController().signal, io)).rejects.toThrow(/暂不支持一键安装/)
  })
})

describe('cmd 命令行参数引用', () => {
  it('含空格的脚本路径与参数各自保留为一个参数', () => {
    const line = buildBatchCommandLine('C:\\Program Files\\Android\\sdk\\cmdline-tools\\latest\\bin\\sdkmanager.bat', [
      '--sdk_root=C:\\Users\\John Doe\\.dsh\\awbotdsh-link\\tools\\android-sdk',
      '--licenses',
    ])
    expect(line).toBe(
      '"C:\\Program Files\\Android\\sdk\\cmdline-tools\\latest\\bin\\sdkmanager.bat" '
      + '"--sdk_root=C:\\Users\\John Doe\\.dsh\\awbotdsh-link\\tools\\android-sdk" "--licenses"',
    )
  })

  it('拒绝会破坏参数边界的引号与换行', () => {
    expect(() => buildBatchCommandLine('a.bat', ['x"\r\nwhoami'])).toThrow(/非法字符/)
  })

  it.skipIf(process.platform !== 'win32')('真实 cmd.exe 里含空格与元字符的参数仍是一个参数', async () => {
    const batDir = join(dir, 'a b')
    await mkdir(batDir, { recursive: true })
    const out = join(batDir, 'out.txt')
    const bat = join(batDir, 'args.bat')
    await writeFile(bat, [
      '@echo off',
      `<nul set /p "=%~1|%~2|%~3" > "${out}"`,
      'exit /b 0',
    ].join('\r\n') + '\r\n')
    const first = 'C:/Users/John Doe/.dsh/tools & echo INJECTED'
    await runBatch(bat, [first, '--licenses'], { timeoutMs: 30_000 })
    expect((await readFile(out, 'utf8')).trim()).toBe(`${first}|--licenses|`)
  })
})
