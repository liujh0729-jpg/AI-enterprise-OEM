/**
 * 编程工具链编目：Git/JDK 等出现在环境监测的 code 分组，并对缺失项给出安装或官方入口。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scanEnvironment } from '../src/environment/scanner.ts'
import { pickCommandLineToolsArchive, pickSystemImage, wechatDevtoolsInstallerFrom } from '../src/environment/install.ts'
import type { CommandResult, CommandRunner } from '../src/environment/probe.ts'

let dir = ''

function ok (stdout = '', stderr = ''): CommandResult {
  return { ok: true, code: 0, stdout, stderr, error: '' }
}

function missing (): CommandResult {
  return { ok: false, code: 1, stdout: '', stderr: '', error: 'not found' }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'env-code-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('environment monitor coding toolchain', () => {
  it('reports detected Git and JDK, and missing items with install or download guidance', async () => {
    const run: CommandRunner = async (command, args) => {
      if (command === 'git' && args[0] === '--version') return ok('git version 2.47.0')
      if (command === 'java' && args[0] === '-version') return ok('', 'openjdk version "17.0.12" 2024-07-16')
      return missing()
    }
    const report = await scanEnvironment({
      dshHome: dir,
      home: dir,
      platform: process.platform,
      env: {
        ProgramFiles: join(dir, 'pf'),
        'ProgramFiles(x86)': join(dir, 'pf86'),
        LOCALAPPDATA: join(dir, 'local'),
      },
      run,
      probe: async () => false,
      hasCredential: async () => false,
      release: async () => null,
      ipv6: async () => null as never,
    })
    const byId = new Map(report.items.map(item => [item.id, item]))
    expect(byId.get('code-git')).toMatchObject({ group: 'code', status: 'ok', version: '2.47.0' })
    expect(byId.get('code-android-jdk')).toMatchObject({ group: 'code', status: 'ok', version: '17' })
    expect(byId.get('code-wechat-devtools')).toMatchObject({ group: 'code', status: 'missing' })
    expect(byId.get('code-wechat-devtools')?.updateUrl).toContain('developers.weixin.qq.com')
    if (process.platform === 'win32') expect(byId.get('code-wechat-devtools')?.installable).toBe('wechat-devtools')
    else expect(byId.get('code-wechat-devtools')?.installable).toBeUndefined()
    expect(byId.get('code-android-sdk')).toMatchObject({ group: 'code', status: 'missing' })
    expect(byId.get('code-android-emulator')).toMatchObject({ group: 'code', status: 'info' })
    expect(byId.get('code-flutter')).toMatchObject({ group: 'code', status: 'missing' })
    if (process.platform === 'win32') expect(byId.get('code-flutter')?.installable).toBe('flutter')
    if (process.platform === 'win32') expect(byId.get('code-android-sdk')?.installable).toBe('android-sdk')
    else expect(byId.get('code-android-sdk')?.installable).toBeUndefined()
    // SDK 缺失时模拟器项只是提示先装 SDK，真正可点的是 SDK 项。
    expect(byId.get('code-android-emulator')?.installable).toBeUndefined()
  })

  it('已装 SDK 但缺 cmdline-tools 时给出 warn 与一键安装；缺模拟器时可一键装模拟器', async () => {
    const sdk = join(dir, 'awbotdsh-link', 'tools', 'android-sdk')
    await mkdir(join(sdk, 'platform-tools'), { recursive: true })
    await writeFile(join(sdk, 'platform-tools', 'adb.exe'), '')
    const report = await scanEnvironment({
      dshHome: dir,
      home: dir,
      platform: process.platform,
      env: {
        ProgramFiles: join(dir, 'pf'),
        'ProgramFiles(x86)': join(dir, 'pf86'),
        LOCALAPPDATA: join(dir, 'local'),
        ANDROID_HOME: sdk,
      },
      run: async () => missing(),
      probe: async () => false,
      hasCredential: async () => false,
      release: async () => null,
      ipv6: async () => null as never,
    })
    const byId = new Map(report.items.map(item => [item.id, item]))
    expect(byId.get('code-android-sdk')).toMatchObject({ group: 'code', status: 'warn', path: sdk })
    expect(byId.get('code-android-emulator')).toMatchObject({ group: 'code', status: 'missing' })
    if (process.platform === 'win32') {
      expect(byId.get('code-android-sdk')?.installable).toBe('android-sdk')
      expect(byId.get('code-android-emulator')?.installable).toBe('android-emulator')
    }
  })
})

/** 官方清单片段：只保留选择逻辑关心的字段，结构与 repository2-3.xml 一致。 */
const REPOSITORY_XML = `<?xml version='1.0' encoding='utf-8'?>
<sdk:sdk-repository xmlns:sdk="http://schemas.android.com/sdk/android/repo/repository2/03">
  <remotePackage path="cmdline-tools;latest">
    <type-details xsi:type="generic:genericDetailsType"/>
    <revision>
      <major>24</major>
      <minor>0</minor>
    </revision>
    <channelRef ref="channel-0"/>
    <archives>
      <archive>
        <complete>
          <size>172115615</size>
          <url>commandlinetools-linux-17093898_latest.zip</url>
        </complete>
        <host-os>linux</host-os>
      </archive>
      <archive>
        <complete>
          <size>148405829</size>
          <url>commandlinetools-win-17093898_latest.zip</url>
        </complete>
        <host-os>windows</host-os>
      </archive>
    </archives>
  </remotePackage>
  <remotePackage path="cmdline-tools;23.0">
    <revision>
      <major>23</major>
      <minor>0</minor>
    </revision>
    <channelRef ref="channel-0"/>
    <archives>
      <archive>
        <complete>
          <size>148000000</size>
          <url>commandlinetools-win-13114758_latest.zip</url>
        </complete>
        <host-os>windows</host-os>
      </archive>
    </archives>
  </remotePackage>
</sdk:sdk-repository>
`

/** 官方 sys-img2-3.xml 片段：stable 的 android-35 google_apis x86_64 与一个 dev 渠道包。 */
const SYSTEM_IMAGE_XML = `<?xml version='1.0' encoding='utf-8'?>
<sdk:sdk-addon xmlns:sdk="http://schemas.android.com/sdk/android/repo/sys-img2/03">
  <remotePackage path="system-images;android-35;google_apis;x86_64">
    <revision>
      <major>9</major>
    </revision>
    <channelRef ref="channel-0"/>
    <archives>
      <archive>
        <complete>
          <size>1738815903</size>
          <url>x86_64-35_r09.zip</url>
        </complete>
      </archive>
    </archives>
  </remotePackage>
  <remotePackage path="system-images;android-36;google_apis;x86_64">
    <revision>
      <major>1</major>
    </revision>
    <channelRef ref="channel-2"/>
    <archives>
      <archive>
        <complete>
          <size>1700000000</size>
          <url>x86_64-36_r01.zip</url>
        </complete>
      </archive>
    </archives>
  </remotePackage>
  <remotePackage path="system-images;android-35;google_apis;arm64-v8a">
    <revision>
      <major>9</major>
    </revision>
    <channelRef ref="channel-0"/>
    <archives>
      <archive>
        <complete>
          <size>1600000000</size>
          <url>arm64-v8a-35_r09.zip</url>
        </complete>
      </archive>
    </archives>
  </remotePackage>
</sdk:sdk-addon>
`

describe('Android 官方清单选择', () => {
  it('从 cmdline-tools 里挑 Windows 归档并拼出 dl.google.com 绝对地址', () => {
    expect(pickCommandLineToolsArchive(REPOSITORY_XML)).toEqual({
      url: 'https://dl.google.com/android/repository/commandlinetools-win-17093898_latest.zip',
      revision: '24.0',
    })
  })

  it('没有 latest 的 Windows 归档时退回其它稳定版本，非官方域名一律拒绝', () => {
    const noLatestWindows = REPOSITORY_XML
      .replace(/<archive>\s*<complete>\s*<size>148405829<\/size>\s*<url>[^<]+<\/url>\s*<\/complete>\s*<host-os>windows<\/host-os>\s*<\/archive>/, '')
    expect(pickCommandLineToolsArchive(noLatestWindows)?.url)
      .toBe('https://dl.google.com/android/repository/commandlinetools-win-13114758_latest.zip')
    const foreign = REPOSITORY_XML
      .replace('commandlinetools-win-17093898_latest.zip', 'https://example.com/commandlinetools-win.zip')
      .replace('commandlinetools-win-13114758_latest.zip', 'https://example.com/commandlinetools-win-23.zip')
    expect(pickCommandLineToolsArchive(foreign)).toBeNull()
    expect(pickCommandLineToolsArchive('<sdk:sdk-repository/>')).toBeNull()
  })

  it('只接受 stable 渠道且 abi 匹配的系统镜像', () => {
    expect(pickSystemImage(SYSTEM_IMAGE_XML, 35, 'google_apis', 'x86_64')).toEqual({
      path: 'system-images;android-35;google_apis;x86_64',
      revision: '9',
    })
    // android-36 的 google_apis x86_64 在 dev 渠道，不能选。
    expect(pickSystemImage(SYSTEM_IMAGE_XML, 36, 'google_apis', 'x86_64')).toBeNull()
    expect(pickSystemImage(SYSTEM_IMAGE_XML, 35, 'google_apis', 'armeabi-v7a')).toBeNull()
    expect(pickSystemImage(SYSTEM_IMAGE_XML, 35, 'google_apis_playstore', 'x86_64')).toBeNull()
  })
})

describe('微信开发者工具安装包解析', () => {
  it('接受官方 CDN 上的 Windows x64 安装包并取出版本号', () => {
    const url = 'https://dldir1.qq.com/WechatWebDev/release/be1ec64cf6184b0fa64091919793f068/wechat_devtools_2.02.2612010_win32_x64.exe'
    expect(wechatDevtoolsInstallerFrom(url)).toEqual({ url, version: '2.02.2612010' })
    expect(wechatDevtoolsInstallerFrom('https://devtools.wxqcloud.qq.com.cn/WechatWebDev/release/x/wechat_devtools_2.02.2611301_win32_x64.exe')?.version)
      .toBe('2.02.2611301')
  })

  it('拒绝非官方域名、非 https、非 Windows 包与空值', () => {
    expect(wechatDevtoolsInstallerFrom('https://example.com/wechat_devtools_1.0_win32_x64.exe')).toBeNull()
    expect(wechatDevtoolsInstallerFrom('http://dldir1.qq.com/wechat_devtools_1.0_win32_x64.exe')).toBeNull()
    expect(wechatDevtoolsInstallerFrom('https://dldir1.qq.com/wechat_devtools_1.0_darwin_arm64.pkg')).toBeNull()
    expect(wechatDevtoolsInstallerFrom('')).toBeNull()
    expect(wechatDevtoolsInstallerFrom(undefined)).toBeNull()
  })
})
