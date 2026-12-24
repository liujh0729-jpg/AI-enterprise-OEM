/**
 * API/UI 测试框架（熔炼自 HttpRunner v5）的数据模型。
 *
 * 兼容 HttpRunner 的 JSON/YAML 用例结构：
 * - config：用例名、base_url、全局 headers、全局 variables、超时；
 * - teststeps：请求步骤（request）、内置函数步骤（function）、宿主命令步骤（shell）、
 *   AWBotDSH 工具/服务步骤（tool）、嵌套用例步骤（testcase）。
 * - 提取（extract）与断言（validate）沿用 HttpRunner 的 JMESPath 风格表达式与断言名。
 */

/** 步骤类型：与 HttpRunner 的 StepType 对应（本框架只实现本机可执行的部分）。 */
export type ApiTestStepType = 'request' | 'function' | 'shell' | 'tool' | 'testcase'

/** 单条断言的定义：check 取值表达式、assert 断言名、expect 期望值、msg 可选说明。 */
export interface ApiTestValidator {
  check: string
  assert: string
  expect: unknown
  msg?: string
}

/** 断言执行结果。 */
export interface ApiTestValidatorResult {
  check: string
  comparator: string
  expect_value: unknown
  actual_value: unknown
  check_value: unknown
  check_result: boolean
  msg: string
}

/** 测试用例的 config 段。 */
export interface ApiTestConfig {
  name: string
  /** 全局基础地址；步骤里的相对 URL 会拼在它后面。 */
  base_url?: string
  /** 全局请求头，步骤请求头同名时覆盖它。 */
  headers?: Record<string, string>
  /** 全局变量（步骤变量同名时覆盖它）。 */
  variables?: Record<string, unknown>
  /** 单次请求超时（秒），默认 20。 */
  request_timeout?: number
  /** 整个用例超时（秒），默认 600。 */
  case_timeout?: number
}

/** HTTP 请求步骤的 request 段（字段对应 HttpRunner v5 的 Request）。 */
export interface ApiTestRequest {
  method: string
  url: string
  params?: Record<string, unknown>
  headers?: Record<string, string>
  cookies?: Record<string, string>
  /** 请求体：JSON 对象/数组、字符串或表单对象（取决于 Content-Type）。 */
  body?: unknown
  /** HttpRunner 兼容别名：等价于 body。 */
  json?: unknown
  /** HttpRunner 兼容别名：等价于 body（表单）。 */
  data?: unknown
  /** 超时（秒），覆盖 config.request_timeout。 */
  timeout?: number
  /** 是否允许跟随重定向，默认 true。 */
  allow_redirects?: boolean
  /** 是否校验 TLS 证书，默认 true。 */
  verify?: boolean
}

/** 工具/服务调用步骤：调用 AWBotDSH 已注册的工具（如 awbotdsh_browser_*、模型相关工具）。 */
export interface ApiTestToolCall {
  /** 工具名，例如 awbotdsh_browser_capabilities、awbotdsh_browser_read。 */
  name: string
  /** 工具参数；支持 $var / ${func()} 插值。 */
  args?: Record<string, unknown>
}

/** 一个测试步骤。 */
export interface ApiTestStep {
  name?: string
  /** 步骤类型，缺省按出现字段推断（request / function / shell / tool / testcase）。 */
  type?: ApiTestStepType
  request?: ApiTestRequest
  /** 调用内置函数或 AWBotDSH 服务函数，例如 "${md5('abc')}" 或 get_timestamp。 */
  function?: string
  /** 执行宿主 shell 命令（需要宿主 shell 执行器）。 */
  shell?: string
  /** 调用 AWBotDSH 工具（需要宿主工具注册表）。 */
  tool?: ApiTestToolCall
  /** 引用另一个用例文件（相对当前用例文件目录）。 */
  testcase?: string
  /** 步骤级变量，覆盖 config.variables；值支持插值。 */
  variables?: Record<string, unknown>
  /** 从响应或步骤结果里提取变量：变量名 → 取值表达式。 */
  extract?: Record<string, string>
  /** 断言列表。 */
  validate?: ApiTestValidator[]
  /** 循环次数，默认 1。 */
  loops?: number
  /** 步骤结束后导出到后续步骤的变量名列表。 */
  export?: string[]
}

/** 一条用例的完整定义。 */
export interface ApiTestSuite {
  config: ApiTestConfig
  teststeps: ApiTestStep[]
}

/** 步骤里一次 HTTP 请求的留档。 */
export interface ApiTestRequestRecord {
  method: string
  url: string
  headers: Record<string, string>
  body?: unknown
}

/** 步骤里一次 HTTP 响应的留档（有界截断）。 */
export interface ApiTestResponseRecord {
  status_code: number
  headers: Record<string, string>
  cookies: Record<string, string>
  body: unknown
  /** 原始响应文本（有界截断，供非 JSON 响应对照）。 */
  text?: string
  /** 响应耗时（毫秒）。 */
  elapsed_ms: number
  /** 响应体字节数。 */
  content_size: number
  /** 解析失败时的说明（例如非法 JSON）。 */
  error?: string
}

/** 单个步骤的执行结果。 */
export interface ApiTestStepResult {
  name: string
  step_type: ApiTestStepType
  success: boolean
  elapsed_ms: number
  start_time: number
  /** HTTP 请求与响应（仅 request 步骤）。 */
  request?: ApiTestRequestRecord
  response?: ApiTestResponseRecord
  /** 工具/服务调用结果（仅 tool 步骤）。 */
  tool?: { name: string; result?: unknown; error?: string }
  /** shell 步骤输出（仅 shell 步骤）。 */
  shell?: { command: string; exitCode: number | null; output: string }
  /** 内置函数/服务函数的返回值（仅 function 步骤）。 */
  function_result?: unknown
  /** 本步骤提取到的变量。 */
  export_vars?: Record<string, unknown>
  /** 断言明细。 */
  validators?: ApiTestValidatorResult[]
  /** 失败原因。 */
  error?: string
  /** 请求里已解析的变量快照（便于排查）。 */
  variables?: Record<string, unknown>
}

/** 一次完整运行的汇总结果。 */
export interface ApiTestSummary {
  success: boolean
  name: string
  start_time: number
  elapsed_ms: number
  /** 通过的步骤数 / 总步骤数。 */
  passed: number
  total: number
  errors: number
  details: ApiTestStepResult[]
  /** 运行结束时的全局变量（含提取与导出）。 */
  variables: Record<string, unknown>
}

/** 一次运行后保存的报告。 */
export interface ApiTestRunRecord {
  id: number
  projectId: number
  name: string
  success: boolean
  startedAt: string
  endedAt: string
  elapsed_ms: number
  source: 'inline' | 'file'
  /** 用例文件相对路径（source=file 时）。 */
  file?: string
  summary: ApiTestSummary
}
