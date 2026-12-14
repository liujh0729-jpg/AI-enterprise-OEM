/**
 * 安卓模拟器桥：通过 adb 读取当前模拟器画面、界面文字与可点坐标、崩溃日志。
 * 没有模拟器时尝试启动第一个 AVD；不安装 SDK，不修改 PATH。
 */
import { mkdir, readFile } from 'node:fs/promises'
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

export function parseAdbDevices (text: string): string[] {
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /\tdevice$/.test(line))
    .map(line => line.split(/\s+/)[0] || '')
    .filter(Boolean)
}

export function parseUiXml (xml: string): string[] {
  const lines: string[] = []
  for (const match of xml.matchAll(/<node\b([^>]*)\/?>/g)) {
    const attrs = match[1] || ''
    const read = (name: string): string => {
      const found = new RegExp(`${name}="([^"]*)"`).exec(attrs)
      return found?.[1] || ''
    }
    const label = (read('text') || read('content-desc')).replace(/\s+/g, ' ').trim()
    const clickable = read('clickable') === 'true'
    const bounds = read('bounds')
    if (!label && !clickable) continue
    const center = bounds
      ? (() => {
        const numbers = bounds.match(/\d+/g)?.map(Number) ?? []
        if (numbers.length < 4) return ''
        const [left, top, right, bottom] = numbers
        if (left === undefined || top === undefined || right === undefined || bottom === undefined) return ''
        const x = Math.round((left + right) / 2)
        const y = Math.round((top + bottom) / 2)
        return `(${x},${y})`
      })()
      : ''
    lines.push(label ? `「${label}」 ${center}${clickable ? ' 可点' : ''}` : `(可点) ${center}`)
    if (lines.length >= 80) break
  }
  return lines
}

export async function ensureAndroidSerial (executor: CodeExecutor, adb: string, emulator: string, cwd: string): Promise<string> {
  const listed = await run(executor, `${quote(adb)} devices`, cwd, 15_000)
  const serials = parseAdbDevices(listed.output)
  if (serials[0]) return serials[0]
  if (!emulator) throw new Error('没有已连接的安卓设备，也没有找到模拟器；请先在 Android Studio 或命令行启动模拟器')
  const avds = (await run(executor, `${quote(emulator)} -list-avds`, cwd, 15_000)).output
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  if (!avds.length) throw new Error('已安装模拟器，但没有 AVD；请先在 Android Studio Device Manager 创建一个')
  const avd = avds[0]
  if (avd === undefined) throw new Error('已安装模拟器，但没有 AVD；请先在 Android Studio Device Manager 创建一个')
  void executor.start({ command: `${quote(emulator)} -avd ${quote(avd)}`, cwd, onData: () => undefined }).catch(() => undefined)
  for (let index = 0; index < 60; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 2000))
    const next = parseAdbDevices((await run(executor, `${quote(adb)} devices`, cwd, 15_000)).output)
    if (next[0]) return next[0]
  }
  throw new Error(`模拟器 ${avd} 启动超时；请打开模拟器窗口确认后再试`)
}

async function listPackages (executor: CodeExecutor, adb: string, serial: string, cwd: string): Promise<string[]> {
  const result = await run(executor, `${quote(adb)} -s ${quote(serial)} shell pm list packages -3`, cwd, 30_000)
  return result.output
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('package:'))
    .map(line => line.slice('package:'.length))
    .filter(Boolean)
}

export async function androidOpen (input: {
  executor: CodeExecutor
  adb: string
  emulator: string
  cwd: string
  dataDir: string
  apk: string
  serial?: string
}): Promise<{ serial: string; packageName: string; screenshot: string; ui: string[]; crash: string[] }> {
  const serial = input.serial || await ensureAndroidSerial(input.executor, input.adb, input.emulator, input.cwd)
  const before = await listPackages(input.executor, input.adb, serial, input.cwd)
  const install = await run(input.executor, `${quote(input.adb)} -s ${quote(serial)} install -r ${quote(input.apk)}`, input.cwd, 300_000)
  if (install.exitCode !== 0 || !/Success/i.test(install.output)) {
    throw new Error(`安装失败：${install.output.trim().slice(-400) || 'adb install 没有输出'}`)
  }
  const after = await listPackages(input.executor, input.adb, serial, input.cwd)
  const packageName = after.find(name => !before.includes(name)) || ''
  if (!packageName) throw new Error('APK 已安装，但无法确定包名（可能原先已安装）；请在模拟器里手动打开后再看模拟器')
  await run(input.executor, `${quote(input.adb)} -s ${quote(serial)} shell monkey -p ${quote(packageName)} -c android.intent.category.LAUNCHER 1`, input.cwd, 60_000)
  await new Promise(resolve => setTimeout(resolve, 2000))
  const look = await androidLook({
    executor: input.executor,
    adb: input.adb,
    emulator: input.emulator,
    cwd: input.cwd,
    dataDir: input.dataDir,
    serial,
  })
  return { ...look, packageName }
}

export async function androidTap (input: {
  executor: CodeExecutor
  adb: string
  serial: string
  cwd: string
  x: number
  y: number
}): Promise<void> {
  const x = Math.round(input.x)
  const y = Math.round(input.y)
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > 20_000 || y > 20_000) {
    throw new Error('点按坐标无效；请使用「看模拟器」返回的中心坐标')
  }
  const result = await run(input.executor, `${quote(input.adb)} -s ${quote(input.serial)} shell input tap ${x} ${y}`, input.cwd, 30_000)
  if (result.exitCode !== 0) throw new Error(`点按失败：${result.output.trim().slice(-300) || 'adb 没有输出'}`)
}

export async function androidType (input: {
  executor: CodeExecutor
  adb: string
  serial: string
  cwd: string
  text: string
}): Promise<void> {
  const text = input.text.trim()
  if (!text) throw new Error('请输入要输入的文字')
  if (!/^[A-Za-z0-9 ._@:/+\-]+$/.test(text)) {
    throw new Error('adb input text 只支持 ASCII 字母、数字和 . _ @ : / + - 与空格；中文请在模拟器输入法里输入')
  }
  const payload = text.slice(0, 200).replace(/ /g, '%s')
  const result = await run(input.executor, `${quote(input.adb)} -s ${quote(input.serial)} shell input text ${payload}`, input.cwd, 30_000)
  if (result.exitCode !== 0) throw new Error(`输入失败：${result.output.trim().slice(-300) || 'adb 没有输出'}`)
}

export async function androidKey (input: {
  executor: CodeExecutor
  adb: string
  serial: string
  cwd: string
  key: 'back' | 'home' | 'enter' | 'delete'
}): Promise<void> {
  const code = input.key === 'back' ? 4 : input.key === 'home' ? 3 : input.key === 'enter' ? 66 : 67
  const result = await run(input.executor, `${quote(input.adb)} -s ${quote(input.serial)} shell input keyevent ${code}`, input.cwd, 30_000)
  if (result.exitCode !== 0) throw new Error(`按键失败：${result.output.trim().slice(-300) || 'adb 没有输出'}`)
}

export async function androidLogcat (input: {
  executor: CodeExecutor
  adb: string
  serial: string
  cwd: string
  lines: number
}): Promise<string[]> {
  const count = Math.min(Math.max(Math.floor(input.lines) || 200, 20), 500)
  const result = await run(input.executor, `${quote(input.adb)} -s ${quote(input.serial)} logcat -d -t ${count}`, input.cwd, 30_000)
  if (result.exitCode !== 0) throw new Error(`读取运行日志失败：${result.output.trim().slice(-300) || 'adb 没有输出'}`)
  return result.output.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-count)
}

export async function androidScroll (input: {
  executor: CodeExecutor
  adb: string
  serial: string
  cwd: string
  direction: 'up' | 'down'
}): Promise<void> {
  const size = await run(input.executor, `${quote(input.adb)} -s ${quote(input.serial)} shell wm size`, input.cwd, 15_000)
  const match = /(\d+)x(\d+)/.exec(size.output)
  const width = match ? Number(match[1]) : 1080
  const height = match ? Number(match[2]) : 1920
  const x = Math.round(width / 2)
  const startY = Math.round(height * (input.direction === 'up' ? 0.75 : 0.25))
  const endY = Math.round(height * (input.direction === 'up' ? 0.25 : 0.75))
  const result = await run(input.executor, `${quote(input.adb)} -s ${quote(input.serial)} shell input swipe ${x} ${startY} ${x} ${endY} 300`, input.cwd, 30_000)
  if (result.exitCode !== 0) throw new Error(`滑动失败：${result.output.trim().slice(-300) || 'adb 没有输出'}`)
}

export async function androidLook (input: {
  executor: CodeExecutor
  adb: string
  emulator: string
  cwd: string
  dataDir: string
  serial?: string
  timeoutMs?: number
}): Promise<{ serial: string; screenshot: string; ui: string[]; crash: string[] }> {
  const serial = input.serial || await ensureAndroidSerial(input.executor, input.adb, input.emulator, input.cwd)
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  await mkdir(input.dataDir, { recursive: true })
  const screenshot = join(input.dataDir, `android-${stamp}.png`)
  const uiFile = join(input.dataDir, `android-${stamp}-ui.xml`)
  const remoteShot = `/sdcard/awbotdsh-${stamp}.png`
  const remoteUi = `/sdcard/awbotdsh-${stamp}.xml`
  await run(input.executor, `${quote(input.adb)} -s ${quote(serial)} shell screencap -p ${quote(remoteShot)}`, input.cwd, 60_000)
  const pullShot = await run(input.executor, `${quote(input.adb)} -s ${quote(serial)} pull ${quote(remoteShot)} ${quote(screenshot)}`, input.cwd, 60_000)
  if (pullShot.exitCode !== 0) throw new Error(`截图失败：${pullShot.output.trim().slice(-400) || 'adb pull 没有输出'}`)
  await run(input.executor, `${quote(input.adb)} -s ${quote(serial)} shell uiautomator dump ${quote(remoteUi)}`, input.cwd, 60_000)
  await run(input.executor, `${quote(input.adb)} -s ${quote(serial)} pull ${quote(remoteUi)} ${quote(uiFile)}`, input.cwd, 60_000)
  let ui: string[] = []
  try {
    ui = parseUiXml(await readFile(uiFile, 'utf8'))
  } catch {
    ui = []
  }
  const crashOutput = (await run(input.executor, `${quote(input.adb)} -s ${quote(serial)} logcat -d -b crash`, input.cwd, 60_000)).output
  const crash = crashOutput.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(-40)
  return { serial, screenshot, ui, crash }
}
