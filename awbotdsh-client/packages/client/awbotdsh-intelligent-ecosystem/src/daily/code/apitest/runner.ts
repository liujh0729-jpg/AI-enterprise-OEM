/**
 * API/UI 测试执行引擎（熔炼自 HttpRunner v5 的 runner.go / SessionRunner）：
 * - 解析用例的 config（headers、variables、超时）；
 * - 依次执行 teststeps：request / function / shell / tool / testcase；
 * - 每步：合并变量 → 执行 → extract 提取 → validate 断言 → 记录结果；
 * - 任一步失败则标记该步失败并继续记录后续步骤的状态（与 HttpRunner 的步骤级成功口径一致：整体 success 为所有步骤成功）；
 * - 生成带请求/响应/断言明细的汇总，可序列化为 JSON 报告。
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { load as loadYaml } from 'js-yaml'
import { compareValues } from './assertions.ts'
import { searchExpression } from './expression.ts'
import { sendHttpRequest, type HttpRequestInput } from './http.ts'
import { argText, builtinFunctions, TemplateParser, valueText, type FunctionTable } from './parser.ts'
import type {
  ApiTestConfig,
  ApiTestRequestRecord,
  ApiTestResponseRecord,
  ApiTestStep,
  ApiTestStepResult,
  ApiTestStepType,
  ApiTestSuite,
  ApiTestSummary,
  ApiTestValidator,
  ApiTestValidatorResult,
} from './types.ts'

/** 执行器依赖：宿主能力全部通过注入，测试时可替换成假实现。 */
export interface ApiTestRunnerDeps {
  /** 调用 AWBotDSH 已注册工具（Chromium 浏览器、模型/内容、知识库等）；入参 name + args。 */
  callTool?: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>
  /** 调用模型网关：system + user → 文本。 */
  complete?: (input: { system: string; user: string; maxTokens?: number }) => Promise<string>
  /** 执行宿主 shell 命令，返回输出与退出码（仅桌面端有）。 */
  runShell?: (command: string, cwd: string) => Promise<{ exitCode: number | null; output: string }>
  /** 追加的模板函数（模型网关、浏览器、宿主工具等）；与内置函数合并。 */
  functions?: FunctionTable
  /** 步骤里 testcase 引用时的用例根目录；缺省为当前工作目录。 */
  baseDir?: string
  /** 默认工作目录（shell 步骤）。 */
  cwd?: string
  /** 测试运行时使用的取消信号。 */
  signal?: AbortSignal
  /** 额外允许的最大报告体大小（默认 2 MiB）。 */
  maxReportBytes?: number
}

/** 运行一次用例的结果。 */
export interface ApiTestRunResult {
  summary: ApiTestSummary
}

/** 步骤类型的推断顺序：与 HttpRunner 的 TStep 字段一致。 */
export function inferStepType(step: ApiTestStep): ApiTestStepType {
  if (step.type) return step.type
  if (step.request) return 'request'
  if (step.tool) return 'tool'
  if (step.shell !== undefined) return 'shell'
  if (step.testcase !== undefined) return 'testcase'
  return 'function'
}

/**
 * 把 JSON 或 YAML 文本解析成测试用例。
 * @param text - 用例文本。
 * @param hint - 文件扩展名或格式提示（json / yaml / yml）。
 * @returns 用例对象。
 * @throws 文本不是合法用例时抛出可读错误。
 */
export function parseSuiteText(text: string, hint = ''): ApiTestSuite {
  const raw = text.trim()
  if (raw === '') throw new Error('测试用例内容为空')
  const isYaml = /ya?ml/i.test(hint) || (!raw.startsWith('{') && !raw.startsWith('['))
  let parsed: unknown
  if (isYaml) {
    try {
      parsed = loadYaml(text)
    } catch (error) {
      throw new Error('YAML 解析失败：' + (error instanceof Error ? error.message : String(error)))
    }
  } else {
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      throw new Error('JSON 解析失败：' + (error instanceof Error ? error.message : String(error)))
    }
  }
  return normalizeSuite(parsed)
}

/**
 * 规范化并校验用例结构。
 * @param raw - 解析后的对象。
 * @returns 规范化的用例。
 * @throws 缺少 teststeps 或类型不对时抛出可读错误。
 */
export function normalizeSuite(raw: unknown): ApiTestSuite {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('测试用例必须是对象，包含 config 与 teststeps')
  const record = raw as Record<string, unknown>
  const stepsRaw = record.teststeps
  if (!Array.isArray(stepsRaw)) throw new Error('测试用例缺少 teststeps 数组')
  const configRaw = record.config !== null && typeof record.config === 'object' && !Array.isArray(record.config)
    ? record.config as Record<string, unknown>
    : {}
  const config: ApiTestConfig = {
    name: typeof configRaw.name === 'string' && configRaw.name.trim() ? configRaw.name.trim() : '未命名测试用例',
    ...(typeof configRaw.base_url === 'string' && configRaw.base_url.trim() ? { base_url: configRaw.base_url.trim() } : {}),
    ...(isRecord(configRaw.headers) ? { headers: stringMap(configRaw.headers) } : {}),
    ...(isRecord(configRaw.variables) ? { variables: configRaw.variables } : {}),
    ...(numberOrUndefined(configRaw.request_timeout) !== undefined ? { request_timeout: Number(configRaw.request_timeout) } : {}),
    ...(numberOrUndefined(configRaw.case_timeout) !== undefined ? { case_timeout: Number(configRaw.case_timeout) } : {}),
  }
  const teststeps: ApiTestStep[] = []
  stepsRaw.forEach((item, index) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) throw new Error(`teststeps[${index}] 必须是对象`)
    teststeps.push(item as ApiTestStep)
  })
  if (teststeps.length === 0) throw new Error('测试用例至少需要一个 teststep')
  return { config, teststeps }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stringMap(raw: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined && value !== null) out[key] = valueText(value)
  }
  return out
}

function numberOrUndefined(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

/** 合并变量：后面的覆盖前面的；后表里值为 undefined 的键忽略。 */
function mergeVariables(...sources: Array<Record<string, unknown> | undefined>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const source of sources) {
    if (source === undefined) continue
    for (const [key, value] of Object.entries(source)) {
      if (value !== undefined) out[key] = value
    }
  }
  return out
}

/** 构造函数表：内置函数 + 模型网关 + 浏览器/工具服务函数 + 使用方追加的函数。 */
export function createFunctionTable(deps: ApiTestRunnerDeps = {}): FunctionTable {
  const table: FunctionTable = { ...builtinFunctions() }
  if (deps.complete) {
    const complete = deps.complete
    table.llm = async args => await complete({ system: '你是一个严谨的助手，用简洁的中文回答。', user: argText(args, 0) })
    table.llm_complete = async args => await complete({ system: '你是一个严谨的助手，用简洁的中文回答。', user: argText(args, 0) })
  }
  if (deps.callTool) {
    const callTool = deps.callTool
    // 通用工具调用：tool(name, argsObjectOrJsonString)
    table.tool = async (args) => {
      const name = argText(args, 0).trim()
      if (name === '') throw new Error('tool() 需要工具名')
      const raw = args[1]
      const parsed = typeof raw === 'string' && raw.trim() !== '' ? JSON.parse(raw) as Record<string, unknown> : isRecord(raw) ? raw : {}
      return await callTool(name, parsed, deps.signal)
    }
    table.call_tool = table.tool
    // Chromium 浏览器（受管浏览器工具面）
    table.browser_capabilities = async () => await callTool('awbotdsh_browser_capabilities', {})
    table.browser_read = async args => await callTool('awbotdsh_browser_read', {
      mode: args[0] !== undefined ? argText(args, 0) : 'text',
      ...(args[1] !== undefined ? { selector: argText(args, 1) } : {}),
    })
    table.browser_click = async args => await callTool('awbotdsh_browser_act', { action: 'click', selector: argText(args, 0) })
    table.browser_fill = async args => await callTool('awbotdsh_browser_act', { action: 'fill', selector: argText(args, 0), value: argText(args, 1) })
    table.browser_screenshot = async () => await callTool('awbotdsh_browser_screenshot', {})
  }
  if (deps.runShell) {
    const runShell = deps.runShell
    table.shell = async (args) => {
      const result = await runShell(argText(args, 0), deps.cwd ?? process.cwd())
      return result.output
    }
  }
  return { ...table, ...(deps.functions ?? {}) }
}

/**
 * 执行一个测试用例。
 * @param suite - 规范化后的用例。
 * @param deps - 宿主能力依赖。
 * @param options - 运行选项：额外变量、用例来源目录。
 * @returns 运行结果（含每步明细）。
 */
export async function runSuite(
  suite: ApiTestSuite,
  deps: ApiTestRunnerDeps = {},
  options: { variables?: Record<string, unknown>; baseDir?: string } = {},
): Promise<ApiTestRunResult> {
  const startTime = Date.now()
  const parser = new TemplateParser(createFunctionTable(deps))
  const baseDir = options.baseDir ?? deps.baseDir ?? process.cwd()
  const config = suite.config
  const timeoutMs = (config.request_timeout ?? 20) * 1000
  const caseTimeoutMs = (config.case_timeout ?? 600) * 1000

  // config.variables 先按引用关系解析，再并入调用方传入的额外变量。
  const parsedConfigVars = await parser.parseVariables(config.variables ?? {})
  const variables: Record<string, unknown> = mergeVariables({ base_url: config.base_url ?? '' }, parsedConfigVars, options.variables)
  const details: ApiTestStepResult[] = []
  let failures = 0

  const runStep = async (step: ApiTestStep, index: number, depth: number): Promise<void> => {
    const stepType = inferStepType(step)
    const stepName = step.name && step.name.trim() ? step.name.trim() : `${stepType}#${index + 1}`
    const stepStart = Date.now()
    const loops = Math.max(1, Math.floor(Number(step.loops) || 1))
    let lastResult: ApiTestStepResult | undefined
    for (let loop = 0; loop < loops; loop += 1) {
      const result: ApiTestStepResult = {
        name: stepName,
        step_type: stepType,
        success: false,
        elapsed_ms: 0,
        start_time: stepStart,
      }
      try {
        if (Date.now() - startTime > caseTimeoutMs) throw new Error(`用例超时（${config.case_timeout ?? 600} 秒）`)
        // 1) 步骤变量：先解析步骤自己的 variables，再并入运行变量。
        const stepVars = step.variables ? await parser.parseVariables(step.variables) : {}
        const scope: Record<string, unknown> = mergeVariables(variables, stepVars)
        // 2) 按类型执行。
        let responseRecord: ApiTestResponseRecord | undefined
        let requestRecord: ApiTestRequestRecord | undefined
        if (stepType === 'request') {
          if (!step.request) throw new Error('request 步骤缺少 request 字段')
          const parsedRequest = await parser.parse({
            method: step.request.method,
            url: step.request.url,
            ...(step.request.params !== undefined ? { params: step.request.params } : {}),
            ...(step.request.headers !== undefined ? { headers: step.request.headers } : {}),
            ...(step.request.cookies !== undefined ? { cookies: step.request.cookies } : {}),
            ...(step.request.body !== undefined ? { body: step.request.body } : {}),
            ...(step.request.json !== undefined ? { json: step.request.json } : {}),
            ...(step.request.data !== undefined ? { data: step.request.data } : {}),
          }, scope) as Record<string, unknown>
          const headers: Record<string, string> = stringMap({
            ...(config.headers ?? {}),
            ...(isRecord(parsedRequest.headers) ? parsedRequest.headers : {}),
          })
          const requestInput: HttpRequestInput = {
            method: valueText(parsedRequest.method || 'GET'),
            url: valueText(parsedRequest.url),
            baseUrl: typeof scope.base_url === 'string' ? scope.base_url : '',
            ...(isRecord(parsedRequest.params) ? { params: parsedRequest.params } : {}),
            ...(Object.keys(headers).length ? { headers } : {}),
            ...(isRecord(parsedRequest.cookies) ? { cookies: stringMap(parsedRequest.cookies) } : {}),
            ...(parsedRequest.body !== undefined ? { body: parsedRequest.body } : {}),
            ...(parsedRequest.data !== undefined && parsedRequest.body === undefined ? { body: parsedRequest.data } : {}),
            ...(parsedRequest.json !== undefined && parsedRequest.body === undefined ? { body: parsedRequest.json } : {}),
            timeoutMs: step.request.timeout !== undefined ? step.request.timeout * 1000 : timeoutMs,
            allowRedirects: step.request.allow_redirects !== false,
            verify: step.request.verify !== false,
          }
          const sent = await sendHttpRequest(requestInput)
          requestRecord = sent.request
          responseRecord = sent.response
          result.request = requestRecord
          result.response = responseRecord
        } else if (stepType === 'tool') {
          if (!step.tool || !step.tool.name) throw new Error('tool 步骤缺少 tool.name')
          if (!deps.callTool) throw new Error('宿主工具调用器未接入，无法执行 tool 步骤')
          const parsedArgs = isRecord(step.tool.args) ? await parser.parse(step.tool.args, scope) as Record<string, unknown> : {}
          const parsedName = String(await parser.parse(step.tool.name, scope))
          try {
            const value = await deps.callTool(parsedName, parsedArgs, deps.signal)
            result.tool = { name: parsedName, result: value }
            responseRecord = { status_code: 0, headers: {}, cookies: {}, body: value, elapsed_ms: 0, content_size: 0 }
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error)
            result.tool = { name: parsedName, error: reason }
            throw error
          }
        } else if (stepType === 'shell') {
          if (step.shell === undefined || step.shell.trim() === '') throw new Error('shell 步骤缺少 shell 命令')
          if (!deps.runShell) throw new Error('宿主 shell 执行器未接入，无法执行 shell 步骤')
          const command = String(await parser.parse(step.shell, scope))
          const shellResult = await deps.runShell(command, deps.cwd ?? process.cwd())
          result.shell = { command, exitCode: shellResult.exitCode, output: shellResult.output }
          if (shellResult.exitCode !== 0 && shellResult.exitCode !== null) {
            throw new Error(`shell 命令退出码 ${shellResult.exitCode}：${shellResult.output.slice(-500)}`)
          }
          responseRecord = {
            status_code: shellResult.exitCode ?? 0, headers: {}, cookies: {},
            body: shellResult.output, elapsed_ms: 0, content_size: 0,
          }
        } else if (stepType === 'function') {
          const expr = step.function !== undefined ? step.function.trim() : ''
          if (expr === '') throw new Error('function 步骤缺少 function 表达式')
          const value = await parser.parse(expr.startsWith('${') ? expr : '${' + expr + '}', scope)
          result.function_result = value
          responseRecord = { status_code: 0, headers: {}, cookies: {}, body: value, elapsed_ms: 0, content_size: 0 }
        } else {
          // testcase：引用另一个用例文件，跑完后把它的 exported 变量合并回来。
          if (step.testcase === undefined || step.testcase.trim() === '') throw new Error('testcase 步骤缺少用例文件路径')
          if (depth >= 3) throw new Error('testcase 嵌套层数超过 3')
          const refPath = String(await parser.parse(step.testcase, scope))
          const fullPath = join(baseDir, refPath)
          const text = await readFile(fullPath, 'utf8')
          const nestedSuite = parseSuiteText(text, basename(fullPath))
          const nested = await runSuite(nestedSuite, deps, { variables: scope, baseDir: dirname(fullPath) })
          result.export_vars = nested.summary.variables
          result.success = nested.summary.success
          responseRecord = {
            status_code: 0, headers: {}, cookies: {},
            body: nested.summary, elapsed_ms: nested.summary.elapsed_ms, content_size: 0,
          }
          Object.assign(variables, nested.summary.variables)
          if (!nested.summary.success) {
            const failed = nested.summary.details.find(item => !item.success)
            throw new Error(`子用例失败：${nested.summary.name}（${failed?.name ?? '未知步骤'}）${failed?.error ? '：' + failed.error : ''}`)
          }
        }
        // 3) 提取变量（extract），表达式基于响应对象。
        if (step.extract && Object.keys(step.extract).length > 0) {
          const responseObject = responseObjectOf(responseRecord)
          const exported: Record<string, unknown> = {}
          for (const [varName, exprRaw] of Object.entries(step.extract)) {
            const expr = String(await parser.parse(exprRaw, scope))
            const found = searchExpression(expr, responseObject)
            if (!found.resolved || found.value === undefined) throw new Error(`extract 失败：${varName} ← ${expr}`)
            exported[varName] = found.value
          }
          Object.assign(variables, exported)
          result.export_vars = { ...(result.export_vars ?? {}), ...exported }
        }
        // 4) 断言（validate）。
        const validators: ApiTestValidatorResult[] = []
        if (step.validate && step.validate.length > 0) {
          const responseObject = responseObjectOf(responseRecord)
          for (const validator of step.validate) {
            const parsedValidator = await resolveValidator(validator, scope, parser)
            const found = searchExpression(parsedValidator.check, responseObject)
            const actual = found.value
            const passed = compareValues(parsedValidator.assert, actual, parsedValidator.expect)
            validators.push({
              check: parsedValidator.check,
              comparator: parsedValidator.assert,
              expect_value: parsedValidator.expect,
              actual_value: actual,
              check_value: actual,
              check_result: passed,
              msg: parsedValidator.msg ?? '',
            })
          }
          result.validators = validators
          const failed = validators.find(item => !item.check_result)
          if (failed) {
            throw new Error(`断言失败：${failed.check} ${failed.comparator} ${JSON.stringify(failed.expect_value)}（实际 ${JSON.stringify(failed.actual_value)}）${failed.msg ? ' ' + failed.msg : ''}`)
          }
        }
        // 5) 导出变量（export）。
        if (step.export && step.export.length > 0) {
          for (const name of step.export) {
            if (name in variables) result.export_vars = { ...(result.export_vars ?? {}), [name]: variables[name] }
          }
        }
        result.success = true
      } catch (error) {
        result.success = false
        result.error = error instanceof Error ? error.message : String(error)
      }
      result.elapsed_ms = Date.now() - stepStart
      result.variables = sanitizeVariables(variables)
      lastResult = result
      if (!result.success) break
    }
    if (lastResult !== undefined) {
      details.push(lastResult)
      if (!lastResult.success) failures += 1
    }
  }

  for (let index = 0; index < suite.teststeps.length; index += 1) {
    const step = suite.teststeps[index]
    if (step !== undefined) await runStep(step, index, 0)
  }
  const elapsed = Date.now() - startTime
  const summary: ApiTestSummary = {
    success: failures === 0,
    name: config.name,
    start_time: startTime,
    elapsed_ms: elapsed,
    passed: details.length - failures,
    total: details.length,
    errors: failures,
    details,
    variables: sanitizeVariables(variables),
  }
  return { summary }
}

/** 把响应记录转成表达式求值用的响应对象（字段对齐 HttpRunner 的 respObjMeta）。 */
export function responseObjectOf(response: ApiTestResponseRecord): Record<string, unknown> {
  return {
    status_code: response.status_code,
    headers: response.headers,
    cookies: response.cookies,
    body: response.body,
    elapsed_ms: response.elapsed_ms,
    content_size: response.content_size,
    ...(response.text !== undefined ? { text: response.text } : {}),
  }
}

/** 解析断言里的 check / expect（允许在 check 与 expect 中使用变量与函数）。 */
async function resolveValidator(
  validator: ApiTestValidator,
  variables: Record<string, unknown>,
  parser: TemplateParser,
): Promise<ApiTestValidator> {
  const check = String(await parser.parse(validator.check, variables))
  const expectValue = await parser.parse(validator.expect, variables)
  return {
    check,
    assert: validator.assert,
    expect: expectValue,
    ...(validator.msg !== undefined ? { msg: String(await parser.parse(validator.msg, variables)) } : {}),
  }
}

/** 变量快照：去掉可能过大的对象，保留可读 JSON 值。 */
function sanitizeVariables(variables: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(JSON.stringify(variables)) as Record<string, unknown>
  } catch {
    return {}
  }
}

/**
 * 生成报告文件路径用的安全文件名。
 * @param name - 用例名。
 * @returns 只含字母数字、中文、下划线与短横线的文件名。
 */
export function safeReportName(name: string): string {
  const cleaned = name.replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 60)
  return cleaned || randomUUID()
}
