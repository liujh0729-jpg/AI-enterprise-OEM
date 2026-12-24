/**
 * 小程序运行时探测（probe）：在开发者工具里注入 wx.request 探针，导航到目标页并触发操作，
 * 捕获真实请求与响应，回填到原子接口的响应规格。协议与 miniprogram-automator 一致，
 * 连接复用 wechat.ts 的 WxAutomation，不引入任何 npm 依赖。
 *
 * 只探测用户确认过的接口；命中敏感关键词（注销、删除、解绑等不可逆操作）的一律跳过。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { WxAutomation } from './wechat.ts'

/** 一条探测计划：一个原子能力对应目标页面与触发步骤。 */
export interface ProbePlanItem {
  /** 原子能力名（与 mcp.json apis[].name 对应）。 */
  api_name: string
  /** 目标页面路径，如 /pages/goods/list。 */
  target_page: string
  /** 请求 URL 需包含的关键词；数组表示一条能力对应多个请求（按顺序匹配）。 */
  matchUrlIncludes?: string | string[]
  /** 进页面前的准备步骤（如先登录）。 */
  preSteps?: ProbeStep[]
  /** 进页面后要执行的操作。 */
  trigger?: ProbeStep[]
  /** 等待捕获的最长毫秒数，默认 10 秒。 */
  captureWaitMs?: number
  /** 用户已明确要求探测的敏感接口才写 true。 */
  destructive?: boolean
  /** 敏感接口的原因说明。 */
  destructiveReason?: string
  /** 敏感接口需二次确认。 */
  confirmDestructive?: boolean
}

/** 一个触发步骤。 */
export type ProbeStep =
  | { kind: 'tap'; selector: string; delayAfterMs?: number }
  | { kind: 'longpress'; selector: string; delayAfterMs?: number }
  | { kind: 'input'; selector: string; value: string; delayAfterMs?: number }
  | { kind: 'callMethod'; method: string; args?: unknown[]; delayAfterMs?: number }
  | { kind: 'request'; options: Record<string, unknown>; delayAfterMs?: number }
  | { kind: 'evaluate'; code: string; delayAfterMs?: number }
  | { kind: 'wait'; ms?: number }

/** 一条探测结果。 */
export interface ProbeResult {
  api_name: string
  target_page: string
  status: 'ok' | 'partial' | 'no_request' | 'url_unmatched' | 'skipped_destructive' | 'failed'
  request: unknown
  response: unknown
  requests?: Array<{ matchUrlIncludes: string; request: unknown; response: unknown; matched: boolean }>
  duration_ms: number
  error: string | null
}

/** 整次探测报告。 */
export interface ProbeReport {
  runId: string
  project: string
  mode: 'connect'
  results: ProbeResult[]
}

const COLLECTOR_PREFIX = '__awbotdsh_probe_results__'

/** 不可逆操作的关键词：命中即默认跳过，除非计划项显式确认。 */
const DESTRUCTIVE_KEYWORDS = [
  'logoff', 'logout', '注销', '销户', 'cancel', 'delete', '删除', 'remove', '移除',
  'unbind', '解绑', 'unsubscribe', '退订', 'dissolve', '解散', 'kick', '踢出', 'quit', 'exit', '退出',
]

function destructiveOf (item: ProbePlanItem): { destructive: boolean; reason: string } {
  if (item.destructive === true) return { destructive: true, reason: item.destructiveReason || '标记为敏感接口' }
  if (item.destructive === false) return { destructive: false, reason: '' }
  const name = item.api_name.toLowerCase()
  const hit = DESTRUCTIVE_KEYWORDS.find(keyword => name.includes(keyword.toLowerCase()))
  return hit ? { destructive: true, reason: `接口名含「${hit}」，默认跳过` } : { destructive: false, reason: '' }
}

function delay (ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** 注入 wx.request 探针：记录 URL、方法、入参、header 与响应，不影响真实请求。 */
async function injectCapture (conn: WxAutomation, key: string): Promise<void> {
  await conn.evaluate((collectorKey: string) => {
    type WxRequest = (options: Record<string, unknown>) => unknown
    type ProbeRequest = WxRequest & { __probe?: boolean; __original?: WxRequest }
    const scope = globalThis as unknown as {
      [name: string]: unknown
      wx: { request: ProbeRequest }
    }
    const previous = scope.wx.request
    if (previous.__probe && previous.__original) {
      try { Object.defineProperty(scope.wx, 'request', { configurable: true, writable: true, value: previous.__original }) } catch { scope.wx.request = previous.__original }
    }
    scope[collectorKey] = []
    const original = scope.wx.request
    type ProbeWrapper = ((options: Record<string, unknown>) => unknown) & { __probe?: boolean; __original?: typeof original }
    const wrapper: ProbeWrapper = function (options: Record<string, unknown>): unknown {
      const info = { url: options.url, method: options.method || 'GET', data: options.data, header: options.header }
      const success = options.success as ((response: Record<string, unknown>) => void) | undefined
      const fail = options.fail as ((error: unknown) => void) | undefined
      options.success = function (response: Record<string, unknown>) {
        const row = { request: info, response: { statusCode: response.statusCode, header: response.header, data: response.data } }
        try { (scope[collectorKey] as unknown[]).push(row) } catch { /* 记录失败不影响请求 */ }
        if (success) success(response)
      }
      options.fail = function (error: { errMsg?: string }) {
        const row = { request: info, response: { error: error.errMsg } }
        try { (scope[collectorKey] as unknown[]).push(row) } catch { /* 同上 */ }
        if (fail) fail(error)
      }
      return original(options)
    }
    wrapper.__probe = true
    wrapper.__original = original
    try {
      Object.defineProperty(scope.wx, 'request', { configurable: true, writable: true, value: wrapper })
      if (scope.wx.request !== wrapper) scope.wx.request = wrapper
    } catch {
      scope.wx.request = wrapper
    }
  }, key)
}

/** 还原原始 wx.request，并把探针收集的请求取出并清空。 */
async function drainCapture (conn: WxAutomation, key: string): Promise<Array<{ request: { url?: string }; response: unknown }>> {
  const rows = await conn.evaluate((collectorKey: string) => {
    const scope = globalThis as unknown as { [name: string]: unknown }
    const results = scope[collectorKey] as unknown[]
    scope[collectorKey] = []
    return results
  }, key) as Array<{ request: { url?: string }; response: unknown }>
  return rows
}

/** 探测结束后还原探针，避免污染后续请求。 */
async function restoreCapture (conn: WxAutomation): Promise<void> {
  await conn.evaluate(() => {
    type WxRequest = (options: Record<string, unknown>) => unknown
    const scope = globalThis as unknown as { wx: { request: WxRequest & { __probe?: boolean; __original?: WxRequest } } }
    const current = scope.wx.request
    if (current.__probe && current.__original) {
      const original = current.__original
      try {
        Object.defineProperty(scope.wx, 'request', { configurable: true, writable: true, value: original })
        if (scope.wx.request !== original) scope.wx.request = original
      } catch { scope.wx.request = original }
    }
  }).catch(() => undefined)
}

/** 导航到页面：reLaunch → switchTab → navigateTo 依次尝试。 */
async function navigate (conn: WxAutomation, pagePath: string): Promise<void> {
  const attempts: Array<[string, Record<string, unknown>]> = [
    ['App.callWxMethod', { method: 'reLaunch', args: [{ url: pagePath }] }],
    ['App.callWxMethod', { method: 'switchTab', args: [{ url: pagePath }] }],
    ['App.callWxMethod', { method: 'navigateTo', args: [{ url: pagePath }] }],
  ]
  let lastError: unknown
  for (const [method, params] of attempts) {
    try {
      await conn.call(method, params, 20_000)
      return
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(`导航到 ${pagePath} 失败：${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

/**
 * 在模拟器页面里求值一段表达式源码。代码是 Agent 提供的计划内容，
 * 在页面 JS 环境执行，不访问本进程闭包；这是本步骤的定义，不是隐式求值。
 * @param conn - 自动化连接。
 * @param source - 表达式源码，如 `getApp().globalData.token`。
 */
async function evaluateInPage (conn: WxAutomation, source: string): Promise<void> {
  await conn.evaluate((code: string) => {
    // oxlint-disable-next-line typescript/no-implied-eval -- 页面侧求值是探测步骤的定义。
    const run = new Function('return (' + code + ')') as () => unknown
    return run()
  }, source)
}

/** 执行一个触发步骤。 */
async function executeStep (conn: WxAutomation, step: ProbeStep): Promise<void> {
  switch (step.kind) {
    case 'tap':
    case 'longpress':
    case 'input':
      await conn.actOn(step.selector, step.kind, step.kind === 'input' ? step.value : undefined)
      break
    case 'callMethod':
      await conn.call('Page.callMethod', { method: step.method, args: step.args || [] }, 20_000)
      break
    case 'request':
      await conn.evaluate((options: Record<string, unknown>) => {
        (globalThis as unknown as { wx: { request: (options: Record<string, unknown>) => unknown } }).wx.request(options)
      }, step.options)
      break
    case 'evaluate':
      await evaluateInPage(conn, step.code)
      break
    case 'wait':
      await delay(step.ms || 500)
      break
    default:
      throw new Error(`未知的触发步骤：${JSON.stringify(step)}`)
  }
  if ('delayAfterMs' in step && step.delayAfterMs) await delay(step.delayAfterMs)
}

/** 探测一条计划项，返回捕获到的请求与响应。 */
async function probeOne (conn: WxAutomation, item: ProbePlanItem): Promise<ProbeResult> {
  const started = Date.now()
  const key = `${COLLECTOR_PREFIX}${started}`
  const result: ProbeResult = {
    api_name: item.api_name,
    target_page: item.target_page,
    status: 'failed',
    request: null,
    response: null,
    duration_ms: 0,
    error: null,
  }
  try {
    await injectCapture(conn, key)
    for (const step of item.preSteps || []) {
      if (step.kind === 'wait') await executeStep(conn, step)
    }
    if (item.preSteps?.some(step => step.kind !== 'wait')) {
      await navigate(conn, item.target_page)
      await delay(1000)
      for (const step of item.preSteps) if (step.kind !== 'wait') await executeStep(conn, step)
    }
    await drainCapture(conn, key)
    await navigate(conn, item.target_page)
    await delay(800)
    for (const step of item.trigger || []) await executeStep(conn, step)
    const patterns = Array.isArray(item.matchUrlIncludes)
      ? item.matchUrlIncludes
      : item.matchUrlIncludes ? [item.matchUrlIncludes] : []
    const deadline = Date.now() + (item.captureWaitMs || 10_000)
    const captured: Array<{ request: { url?: string }; response: unknown }> = []
    const allHit = (): boolean => patterns.length > 0 && patterns.every(pattern => captured.some(row => (row.request.url || '').includes(pattern)))
    while (Date.now() < deadline) {
      await delay(500)
      captured.push(...await drainCapture(conn, key))
      if (patterns.length ? allHit() : captured.length) break
    }
    const first = captured[0]
    if (!captured.length) {
      result.status = 'no_request'
      result.error = '未捕获到 wx.request 调用'
    } else if (!patterns.length) {
      result.status = 'ok'
      result.request = first?.request ?? null
      result.response = first?.response ?? null
    } else {
      const matched = patterns.map((pattern) => {
        const hit = captured.find(row => (row.request.url || '').includes(pattern))
        return { matchUrlIncludes: pattern, request: hit?.request ?? null, response: hit?.response ?? null, matched: Boolean(hit) }
      })
      const hitCount = matched.filter(entry => entry.matched).length
      if (hitCount === 0) {
        result.status = 'url_unmatched'
        result.error = `${captured.length} 条请求均不匹配 ${JSON.stringify(patterns)}`
        result.request = captured.map(row => row.request)
      } else {
        result.status = hitCount === patterns.length ? 'ok' : 'partial'
        if (Array.isArray(item.matchUrlIncludes)) result.requests = matched
        else {
          result.request = matched[0]?.request ?? null
          result.response = matched[0]?.response ?? null
        }
        if (hitCount < patterns.length) result.error = `部分命中：${hitCount}/${patterns.length}`
      }
    }
  } catch (error) {
    result.status = 'failed'
    result.error = error instanceof Error ? error.message : String(error)
  } finally {
    await restoreCapture(conn)
    result.duration_ms = Date.now() - started
  }
  return result
}

/**
 * 在已连接的自动化端口上执行整份探测计划，并把结果写入 `<project>/.ai-mode-skills/probe/`。
 * @param conn - 已连接到开发者工具自动化端口的会话。
 * @param plan - 探测计划。
 * @param projectPath - 源工程目录，结果落盘位置。
 * @returns 探测报告，含每条结果与落盘路径。
 */
export async function runProbePlan (
  conn: WxAutomation,
  plan: ProbePlanItem[],
  projectPath: string,
): Promise<ProbeReport & { outputPath: string }> {
  const results: ProbeResult[] = []
  for (const item of plan) {
    const verdict = destructiveOf(item)
    if (verdict.destructive && item.confirmDestructive !== true) {
      results.push({ api_name: item.api_name, target_page: item.target_page, status: 'skipped_destructive', request: null, response: null, duration_ms: 0, error: verdict.reason })
      continue
    }
    results.push(await probeOne(conn, item))
  }
  const runId = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 13)
  const report: ProbeReport = { runId, project: projectPath, mode: 'connect', results }
  const dir = join(projectPath, '.ai-mode-skills', 'probe')
  await mkdir(dir, { recursive: true })
  const outputPath = join(dir, `${runId}.json`)
  await writeFile(outputPath, JSON.stringify(report, null, 2), 'utf8')
  return { ...report, outputPath }
}
