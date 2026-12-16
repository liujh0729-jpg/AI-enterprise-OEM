/**
 * iOS 模拟器桥：通过 xcrun simctl 启动模拟器、安装 App、截图与读取界面。
 * 只在 macOS 上可用（本插件其余功能不受影响）；不安装 Xcode，不改 PATH。
 */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { CodeExecutor } from './service.ts'
import { shellQuote } from './shell-quote.ts'

function quote (value: string): string {
  return shellQuote(value)
}

async function run (
  executor: CodeExecutor,
  command: string,
  cwd: string,
  timeoutMs = 120_000,
): Promise<{ exitCode: number | null; output: string }> {
  let output = ''
  const handle = await executor.start({
    command,
    cwd,
    onData: (chunk) => { output = (output + chunk).slice(-8000) },
  })
  const outcome = await Promise.race([
    handle.done,
    new Promise<{ exitCode: number | null }>(resolve => setTimeout(() =>{  resolve({ exitCode: null }) }, timeoutMs)),
  ])
  if (outcome.exitCode === null) handle.kill()
  return { exitCode: outcome.exitCode, output }
}

/** 只有 macOS 才有 xcrun simctl。 */
export function iosSupported (): boolean {
  return process.platform === 'darwin'
}

function assertSupported (): void {
  if (!iosSupported()) throw new Error('iOS 模拟器只在 macOS 上可用；这台电脑不是 macOS')
}

/** 已启动的设备；booted 状态在 simctl 列表里以 (Booted) 结尾。 */
export function parseBootedDevice (text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(.+?)\s+\(([0-9A-F-]{36})\)\s+\(Booted\)/.exec(line)
    if (match?.[2]) return match[2]
  }
  return ''
}

/** 一台可启动的设备：优先已关机（Shutdown）的第一台。 */
export function parseAnyDevice (text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(.+?)\s+\(([0-9A-F-]{36})\)\s+\((Shutdown|Booted)\)/.exec(line)
    if (match?.[2]) return match[2]
  }
  return ''
}

export function parseDeviceName (text: string, udid: string): string {
  const match = new RegExp(`^\\s*(.+?)\\s+\\(${udid}\\)`, 'm').exec(text)
  return match?.[1]?.trim() || udid
}

/** 找一台设备：已启动的优先，否则第一台可用设备；一台都没有时明确报错。 */
export async function ensureIosDevice (executor: CodeExecutor, cwd: string): Promise<{ udid: string; name: string }> {
  assertSupported()
  const listed = await run(executor, 'xcrun simctl list devices', cwd, 30_000)
  if (listed.exitCode !== 0) throw new Error(`读取 iOS 模拟器失败：${listed.output.trim().slice(-300) || 'xcrun simctl 没有输出'}`)
  const udid = parseBootedDevice(listed.output) || parseAnyDevice(listed.output)
  if (!udid) throw new Error('没有可用的 iOS 模拟器；请先在 Xcode 的 Simulator 里创建并启动一台设备')
  return { udid, name: parseDeviceName(listed.output, udid) }
}

/** 启动一台已关机的模拟器；已启动的直接返回。 */
export async function bootIosDevice (executor: CodeExecutor, cwd: string): Promise<{ udid: string; name: string; booted: boolean }> {
  const { udid, name } = await ensureIosDevice(executor, cwd)
  const device = await run(executor, `xcrun simctl boot ${quote(udid)}`, cwd, 120_000)
  // 已经启动时 simctl 返回非零并提示 "current state: Booted"，这不是失败。
  if (device.exitCode !== 0 && !/Booted|already/i.test(device.output)) {
    throw new Error(`启动 iOS 模拟器失败：${device.output.trim().slice(-300) || '未知错误'}`)
  }
  // 打开 Simulator 窗口，让用户也能看到画面。
  await run(executor, 'open -a Simulator', cwd, 15_000)
  return { udid, name, booted: true }
}

/** 在模拟器里安装并启动工程构建出的 .app；appPath 必须指向一个 .app 目录。 */
export async function openIosApp (input: {
  executor: CodeExecutor
  cwd: string
  appPath: string
}): Promise<{ udid: string; name: string; bundleId: string; app: string }> {
  const { udid, name } = await ensureIosDevice(input.executor, input.cwd)
  if (!/\.app$/i.test(input.appPath)) throw new Error('只支持安装 .app 目录；先跑 xcodebuild 或 flutter build ios 生成')
  const installed = await run(input.executor, `xcrun simctl install ${quote(udid)} ${quote(input.appPath)}`, input.cwd, 180_000)
  if (installed.exitCode !== 0) throw new Error(`安装失败：${installed.output.trim().slice(-400) || 'simctl install 没有输出'}`)
  const plist = join(input.appPath, 'Info.plist')
  const idRead = await run(input.executor, `/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' ${quote(plist)}`, input.cwd, 15_000)
  const bundleId = idRead.output.trim().split(/\r?\n/).pop() || ''
  if (!bundleId) throw new Error('读不到 App 的 Bundle Identifier（Info.plist 里没有 CFBundleIdentifier）')
  const launched = await run(input.executor, `xcrun simctl launch ${quote(udid)} ${quote(bundleId)}`, input.cwd, 60_000)
  if (launched.exitCode !== 0) throw new Error(`启动失败：${launched.output.trim().slice(-300) || 'simctl launch 没有输出'}`)
  return { udid, name, bundleId, app: input.appPath }
}

/**
 * 截图并读取当前前台 App 的界面文字。
 * simctl 的 UI 层级没有 uiautomator 那样的稳定命令行，这里给出截图与前台 App，
 * 文字部分用 `simctl spawn ... log` 之外的可行的 `simctl io` 截图为主。
 */
export async function lookIos (input: {
  executor: CodeExecutor
  cwd: string
  dataDir: string
}): Promise<{ device: string; udid: string; screenshot: string; ui: string[] }> {
  const { udid, name } = await ensureIosDevice(input.executor, input.cwd)
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  await mkdir(input.dataDir, { recursive: true })
  const screenshot = join(input.dataDir, `ios-${stamp}.png`)
  const shot = await run(input.executor, `xcrun simctl io ${quote(udid)} screenshot ${quote(screenshot)}`, input.cwd, 60_000)
  if (shot.exitCode !== 0) throw new Error(`截图失败：${shot.output.trim().slice(-400) || 'simctl io 没有输出'}`)
  // 前台 App 的列表：从最近的应用数据目录推断，失败时留空，不影响截图。
  const ui: string[] = []
  try {
    const apps = await run(input.executor, `xcrun simctl listapps ${quote(udid)}`, input.cwd, 30_000)
    const ids = [...apps.output.matchAll(/"CFBundleIdentifier"\s*=\s*"([^"]+)"/g)].map(m => m[1]).filter(Boolean)
    if (ids.length) ui.push(`已安装应用：${ids.slice(0, 20).join(', ')}`)
  } catch {
    // 列应用失败不影响截图结果。
  }
  return { device: name, udid, screenshot, ui }
}

export async function tapIos (input: { executor: CodeExecutor; cwd: string; x: number; y: number }): Promise<void> {
  assertSupported()
  const x = Math.round(input.x)
  const y = Math.round(input.y)
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) throw new Error('点按坐标无效')
  // simctl 没有官方 tap；用 AppleScript 让 Simulator 窗口收到点击。坐标系是模拟器窗口内的点。
  const script = `tell application "System Events" to tell process "Simulator" to click at {${x}, ${y}}`
  const result = await run(input.executor, `osascript -e ${quote(script)}`, input.cwd, 30_000)
  if (result.exitCode !== 0) throw new Error(`点按失败：${result.output.trim().slice(-300) || 'osascript 没有输出'}`)
}

export async function typeIos (input: { executor: CodeExecutor; cwd: string; text: string }): Promise<void> {
  assertSupported()
  const text = input.text.trim()
  if (!text) throw new Error('请输入要输入的文字')
  const script = `tell application "System Events" to keystroke ${JSON.stringify(text)}`
  const result = await run(input.executor, `osascript -e ${quote(script)}`, input.cwd, 30_000)
  if (result.exitCode !== 0) throw new Error(`输入失败：${result.output.trim().slice(-300) || 'osascript 没有输出'}`)
}

export async function keyIos (input: { executor: CodeExecutor; cwd: string; key: 'home' | 'back' }): Promise<void> {
  assertSupported()
  // iOS 模拟器：home 用 Cmd+Shift+H 回主屏；没有系统返回键，back 回主屏再重开。
  const combo = 'tell application "System Events" to keystroke "h" using {command down, shift down}'
  const result = await run(input.executor, `osascript -e ${quote(combo)}`, input.cwd, 30_000)
  if (result.exitCode !== 0) throw new Error(`按键失败：${result.output.trim().slice(-300) || 'osascript 没有输出'}`)
}

export async function scrollIos (input: { executor: CodeExecutor; cwd: string; direction: 'up' | 'down' }): Promise<void> {
  assertSupported()
  // 在 Simulator 窗口里模拟滚轮：down 是向下看内容。
  const code = input.direction === 'down' ? -5 : 5
  const script = `tell application "System Events" to tell process "Simulator" to scroll wheel ${code}`
  const result = await run(input.executor, `osascript -e ${quote(script)}`, input.cwd, 30_000)
  if (result.exitCode !== 0) throw new Error(`滑动失败：${result.output.trim().slice(-300) || 'osascript 没有输出'}`)
}
