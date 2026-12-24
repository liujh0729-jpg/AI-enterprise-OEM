/**
 * 微信开发者工具桥：调用官方 CLI 打开工程并开自动化端口，再用 JSON-RPC over WebSocket
 * 读取模拟器页面、截图和控制台错误。协议来自开发者工具自带的 miniprogram-automator。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createServer, connect } from 'node:net'
import type { CodeExecutor } from './service.ts'
import { shellQuote } from './shell-quote.ts'

interface WebSocketLike {
  addEventListener(type: string, listener: (event: { data?: unknown }) => void, options?: { once?: boolean }): void
  send(data: string): void
  close(): void
}

const WebSocketCtor = (globalThis as unknown as { WebSocket?: new (url: string) => WebSocketLike }).WebSocket

function str (value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function quote (value: string): string {
  return shellQuote(value)
}

function freePort (): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = address && typeof address === 'object' ? address.port : 0
      server.close(() => {
        if (port) resolve(port)
        else reject(new Error('无法分配自动化端口'))
      })
    })
  })
}

function waitPort (port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve) => {
    const attempt = (): void => {
      if (Date.now() > deadline) { resolve(false); return }
      const socket = connect({ host: '127.0.0.1', port })
      socket.once('connect', () => { socket.destroy(); resolve(true) })
      socket.once('error', () => { socket.destroy(); setTimeout(attempt, 1000) })
    }
    attempt()
  })
}

function tail (value: string, max = 1200): string {
  return value.trim().slice(-max)
}

export async function openWechatDevtools (input: {
  executor: CodeExecutor
  cli: string
  projectPath: string
  timeoutMs?: number
}): Promise<{ port: number; output: string }> {
  const port = await freePort()
  const args = `auto --project ${quote(input.projectPath)} --auto-port ${port} --trust-project --lang zh`
  const command = process.platform === 'win32'
    ? `& ${quote(input.cli)} ${args}`
    : `${quote(input.cli)} ${args}`
  let output = ''
  const handle = await input.executor.start({
    command,
    cwd: input.projectPath,
    onData: (chunk) => { output = (output + chunk).slice(-8000) },
  })
  const timeout = input.timeoutMs ?? 180_000
  const outcome = await Promise.race([
    handle.done,
    new Promise<{ exitCode: number | null }>(resolve => setTimeout(() =>{  resolve({ exitCode: null }) }, timeout)),
  ])
  if (outcome.exitCode === null) handle.kill()
  if (outcome.exitCode !== null && outcome.exitCode !== 0 && !/auto/i.test(output)) {
    throw new Error(`开发者工具打开失败（退出码 ${outcome.exitCode}）：${tail(output) || '没有输出'}`)
  }
  const ready = await waitPort(port, 60_000)
  if (!ready) throw new Error(`开发者工具没有打开自动化端口：${tail(output) || '没有输出'}`)
  return { port, output: tail(output) }
}

export class WxAutomation {
  private seq = 0
  private readonly pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()
  readonly events: Array<Record<string, unknown>> = []

  private constructor (private readonly ws: WebSocketLike) {
    ws.addEventListener('message', (event) =>{  this.onMessage(event.data) })
    ws.addEventListener('close', () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer)
        pending.reject(new Error('开发者工具关闭了连接'))
      }
      this.pending.clear()
    })
  }

  static async connect (port: number, timeoutMs = 10_000): Promise<WxAutomation> {
    if (!WebSocketCtor) throw new Error('当前运行时不支持 WebSocket，无法连接微信开发者工具')
    const ws = new WebSocketCtor(`ws://127.0.0.1:${port}/`)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.close() } catch { /* 已经关闭 */ }
        reject(new Error('连接微信开发者工具自动化端口超时'))
      }, timeoutMs)
      ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('连不上微信开发者工具自动化端口')) }, { once: true })
    })
    return new WxAutomation(ws)
  }

  call (method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<Record<string, unknown>> {
    const id = String(++this.seq)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`开发者工具没有响应 ${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve: (value) =>{  resolve(value as Record<string, unknown>) }, reject, timer })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  /**
   * 在模拟器页面里执行一段函数（对应 automator 的 miniProgram.evaluate）：
   * 函数体在页面 JS 环境运行，返回可 JSON 序列化的值。用于注入 wx.request 探针、读取界面状态。
   * @param fn - 要在页面里执行的函数；不能引用闭包变量，参数由 args 传入。
   * @param args - 传给 fn 的参数，必须可 JSON 序列化。
   */
  async evaluate<T = unknown> (fn: (...params: never[]) => T, ...args: unknown[]): Promise<T> {
    const source = `(${fn.toString()}).apply(null, ${JSON.stringify(args)})`
    const result = await this.call('App.callWxMethod', { method: 'evaluate', args: [{ source }] }, 30_000)
    return result.result as T
  }

  /**
   * 通过选择器取页面元素（对应 automator 的 page.$）：返回元素引用与它的文本。
   * @param selector - WXML 选择器，如 `#submit`、`.item`、`view[data-id="1"]`。
   */
  async query (selector: string): Promise<{ selector: string; text: string } | null> {
    const element = await this.call('Page.getElement', { selector }, 15_000).catch(() => null)
    if (!element) return null
    return { selector, text: str(element.text) }
  }

  /**
   * 对页面元素执行一次操作（对应 automator 的 element.tap / input / longpress）。
   * @param selector - 元素选择器。
   * @param action - tap 点按、longpress 长按、input 输入文字。
   * @param value - input 时写入的文字。
   */
  async actOn (selector: string, action: 'tap' | 'longpress' | 'input', value?: string): Promise<void> {
    await this.call('Page.triggerElementAction', {
      selector,
      action,
      ...(value === undefined ? {} : { value }),
    }, 20_000)
  }

  listen (ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  close (): void {
    try { this.ws.close() } catch { /* 已经关闭 */ }
  }

  private onMessage (data: unknown): void {
    let text = ''
    if (typeof data === 'string') text = data
    else if (data instanceof ArrayBuffer) text = Buffer.from(data).toString('utf8')
    else if (ArrayBuffer.isView(data)) text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8')
    if (!text) return
    let message: Record<string, unknown>
    try {
      message = JSON.parse(text) as Record<string, unknown>
    } catch {
      return
    }
    const id = str(message.id)
    if (id && this.pending.has(id)) {
      const pending = this.pending.get(id)
      if (!pending) return
      this.pending.delete(id)
      clearTimeout(pending.timer)
      if (message.error) {
        const error = message.error
        pending.reject(new Error(typeof error === 'string' ? error : JSON.stringify(error)))
      } else {
        pending.resolve((message.result) ?? {})
      }
      return
    }
    if (!id && typeof message.method === 'string') this.events.push(message)
  }
}

function eventLines (events: Array<Record<string, unknown>>): string[] {
  const lines: string[] = []
  for (const event of events) {
    const params = (event.params && typeof event.params === 'object' ? event.params : {}) as Record<string, unknown>
    if (event.method === 'App.logAdded') {
      const type = str(params.type)
      if (type !== 'error' && type !== 'warn') continue
      const args = Array.isArray(params.args) ? params.args.filter(item => item !== null && typeof item !== 'object') : []
      if (!args.length) continue
      lines.push(`${type}: ${args.map(item => String(item)).join(' ')}`.slice(0, 500))
    } else if (event.method === 'App.exceptionThrown') {
      const stack = str(params.stack).split(/\r?\n/).map(line => line.trim()).find(line => line.startsWith('at ')) ?? ''
      lines.push(`error: 没接住的报错 ${str(params.message)} ${stack}`.trim().slice(0, 500))
    }
    if (lines.length >= 50) break
  }
  return lines
}

export async function lookWechatDevtools (input: {
  port: number
  dataDir: string
  page?: string
  waitMs?: number
}): Promise<{ page: string; screenshot: string; errors: string[] }> {
  const conn = await WxAutomation.connect(input.port)
  try {
    await conn.call('App.enableLog')
    const current = input.page || `/${str((await conn.call('App.getCurrentPage')).path)}`
    await conn.call('App.callWxMethod', { method: 'reLaunch', args: [{ url: current }] })
    await conn.listen(input.waitMs ?? 1500)
    const shot = await conn.call('App.captureScreenshot')
    const data = str(shot.data)
    if (!data) throw new Error('开发者工具没有返回模拟器截图')
    await mkdir(input.dataDir, { recursive: true })
    const screenshot = join(input.dataDir, `wechat-${new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)}.png`)
    await writeFile(screenshot, Buffer.from(data, 'base64'))
    return { page: current, screenshot, errors: eventLines(conn.events) }
  } finally {
    conn.close()
  }
}
