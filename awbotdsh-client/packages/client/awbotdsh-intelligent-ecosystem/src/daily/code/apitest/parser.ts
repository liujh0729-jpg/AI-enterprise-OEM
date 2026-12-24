/**
 * 模板变量与函数插值（熔炼自 HttpRunner v5 的 Parser）：
 * - `$$` 转义为 `$`；
 * - `${func(arg1, arg2)}` 调用内置函数或注入的服务函数；
 * - `${var}` / `$var` 读取变量；整串只有一个变量时直接返回原值（保留数字/对象类型）；
 * - 变量名以字母或下划线开头，后面的字符可为字母、数字或下划线；
 * - `ParseVariables` 按引用关系逐轮求值，检测自引用与循环引用。
 */
import { createHash, randomInt, randomUUID } from 'node:crypto'

/** 一个函数签名：收原始参数数组，返回任意值（可异步）。 */
export type TemplateFunction = (args: unknown[]) => unknown

/** 插值时使用的函数表：内置函数 + 服务函数（模型网关、浏览器、宿主工具等）。 */
export type FunctionTable = Record<string, TemplateFunction>

const VARIABLE_TOKEN_RE = /\$\{([a-zA-Z_]\w*)\}|\$([a-zA-Z_]\w*)/
/** 全局版本只给 matchAll 用；exec 必须用非全局正则，否则 lastIndex 残留导致错位。 */
const VARIABLE_TOKEN_ALL_RE = /\$\{([a-zA-Z_]\w*)\}|\$([a-zA-Z_]\w*)/g
const FUNCTION_TOKEN_RE = /^\$\{([a-zA-Z_]\w*)\(([^)]*)\)\}/
const NUMBER_RE = /^-?\d+(\.\d+)?$/
const RANDOM_LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890'

/**
 * 把函数参数安全转成文本：字符串原样、null/undefined 为空串、对象用 JSON、其它用 String。
 * @param args - 函数参数数组。
 * @param index - 参数位置。
 * @returns 文本值。
 */
export function argText(args: readonly unknown[], index: number): string {
  return valueText(args[index])
}

/**
 * 把任意值安全转成展示文本（不依赖对象默认的 toString）。
 * @param value - 任意值。
 * @returns 文本值。
 */
export function valueText(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return value.toString()
  try {
    return JSON.stringify(value)
  } catch {
    return Object.prototype.toString.call(value)
  }
}

/**
 * HttpRunner 内置函数表（与 docs/builtin.md 的 Builtin functions 一致）。
 * 服务函数（模型网关 / 浏览器 / 宿主工具 / shell）由运行器在创建解析器时合并进来。
 * @param sleep - 真实的等待函数（测试可替换）。
 * @returns 内置函数表。
 */
export function builtinFunctions(
  sleep: (ms: number) => Promise<void> = ms => new Promise((resolve) => { setTimeout(resolve, ms) }),
): FunctionTable {
  return {
    get_timestamp: () => Date.now(),
    sleep: async (args) => {
      const seconds = Number(args[0] ?? 0)
      if (Number.isFinite(seconds) && seconds > 0) await sleep(seconds * 1000)
      return null
    },
    gen_random_string: (args) => {
      const length = Math.max(0, Math.floor(Number(args[0] ?? 0)))
      let out = ''
      for (let i = 0; i < length; i += 1) out += RANDOM_LETTERS.charAt(randomInt(0, RANDOM_LETTERS.length))
      return out
    },
    random_int: args => randomInt(0, Math.max(1, Math.floor(Number(args[0] ?? 1)))),
    random_range: (args) => {
      const a = Number(args[0] ?? 0)
      const b = Number(args[1] ?? 1)
      return a + Math.random() * (b - a)
    },
    max: args => Math.max(Number(args[0] ?? 0), Number(args[1] ?? 0)),
    md5: args => createHash('md5').update(argText(args, 0)).digest('hex'),
    split_by_comma: args => argText(args, 0).split(',').map(item => item.trim()).filter(Boolean),
    environ: args => process.env[argText(args, 0)] ?? '',
    ENV: args => process.env[argText(args, 0)] ?? '',
    uuid: () => randomUUID(),
  }
}

/**
 * 把字符串参数按字面量求值：数字转 number、`true`/`false` 转 boolean、`null` 转 null，
 * 其余保持字符串（去掉首尾空白）。
 * @param raw - 原始参数字符串。
 * @returns 字面量值。
 */
export function literalEval(raw: string): unknown {
  const value = raw.trim()
  if (value === '') return ''
  if (value === 'null') return null
  if (value === 'true') return true
  if (value === 'false') return false
  if (NUMBER_RE.test(value)) return Number(value)
  if ((value.startsWith('\'') && value.endsWith('\'')) || (value.startsWith('"') && value.endsWith('"'))) {
    return value.slice(1, -1)
  }
  return value
}

/**
 * 拆分函数参数字符串（按逗号，支持带引号的字符串里出现逗号）。
 * @param argsStr - 括号内的原始文本。
 * @returns 参数字面量数组。
 */
export function parseFunctionArguments(argsStr: string): unknown[] {
  const raw = argsStr.trim()
  if (raw === '') return []
  const parts: string[] = []
  let current = ''
  let quote = ''
  for (const char of raw) {
    if (quote !== '') {
      current += char
      if (char === quote) quote = ''
      continue
    }
    if (char === '\'' || char === '"') {
      quote = char
      current += char
      continue
    }
    if (char === ',') {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  parts.push(current)
  return parts.filter(part => part.trim() !== '').map(part => literalEval(part))
}

/**
 * 解析器：持有函数表，负责把字符串 / 对象 / 数组里的变量与函数替换为实际值。
 */
export class TemplateParser {
  private readonly functions: FunctionTable

  constructor(functions: FunctionTable = {}) {
    this.functions = functions
  }

  /**
   * 解析任意值：字符串走 `parseString`，数组/对象递归，其余原样返回。
   * @param raw - 待解析的值。
   * @param variables - 变量表。
   * @returns 解析后的值。
   */
  async parse(raw: unknown, variables: Record<string, unknown>): Promise<unknown> {
    if (typeof raw === 'string') return await this.parseString(raw, variables)
    if (Array.isArray(raw)) {
      const out: unknown[] = []
      for (const item of raw) out.push(await this.parse(item, variables))
      return out
    }
    if (raw !== null && typeof raw === 'object') {
      const out: Record<string, unknown> = {}
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const parsedKey = await this.parseString(key, variables)
        out[String(parsedKey)] = await this.parse(value, variables)
      }
      return out
    }
    return raw
  }

  /**
   * 解析一个字符串里的 `$$`、`${func(...)}`、`${var}`、`$var`。
   * @param raw - 原始字符串。
   * @param variables - 变量表。
   * @returns 解析结果；整串只有一个变量时返回变量的原始类型值。
   * @throws 引用的变量不存在或函数不存在时抛出可读错误。
   */
  async parseString(raw: string, variables: Record<string, unknown>): Promise<unknown> {
    let remainder = raw
    let parsed = ''
    while (remainder.length > 0) {
      const dollar = remainder.indexOf('$')
      if (dollar < 0) {
        parsed += remainder
        break
      }
      parsed += remainder.slice(0, dollar)
      remainder = remainder.slice(dollar)
      // 优先级：$$ > ${func(...)} > ${var} / $var
      if (remainder.startsWith('$$')) {
        parsed += '$'
        remainder = remainder.slice(2)
        continue
      }
      const funcMatch = FUNCTION_TOKEN_RE.exec(remainder)
      if (funcMatch !== null) {
        const funcName = funcMatch[1] ?? ''
        const argsStr = funcMatch[2] ?? ''
        const fn = this.functions[funcName]
        if (fn === undefined) throw new Error(`函数不存在：${funcName}`)
        const rawArgs = parseFunctionArguments(argsStr)
        const parsedArgs: unknown[] = []
        for (const arg of rawArgs) parsedArgs.push(await this.parse(arg, variables))
        const result = await fn(parsedArgs)
        if (funcMatch[0] === raw) return result
        parsed += String(result)
        remainder = remainder.slice(funcMatch[0].length)
        continue
      }
      const varMatch = VARIABLE_TOKEN_RE.exec(remainder)
      if (varMatch !== null && varMatch.index === 0) {
        const varName = varMatch[1] ?? varMatch[2] ?? ''
        if (!(varName in variables)) throw new Error(`变量不存在：${varName}`)
        const value = variables[varName]
        if (varMatch[0] === raw) return value
        parsed += typeof value === 'string' ? value : JSON.stringify(value)
        remainder = remainder.slice(varMatch[0].length)
        continue
      }
      // 不是合法变量或函数：保留 $ 字符原样
      parsed += '$'
      remainder = remainder.slice(1)
    }
    return parsed
  }

  /**
   * 按引用关系逐轮解析变量表（对应 HttpRunner 的 ParseVariables）：
   * 被引用的变量先求值；自引用或循环引用直接报错。
   * @param variables - 原始变量表。
   * @returns 全部解析完成的变量表。
   */
  async parseVariables(variables: Record<string, unknown>): Promise<Record<string, unknown>> {
    const names = Object.keys(variables)
    const resolved: Record<string, unknown> = {}
    let rounds = 0
    while (Object.keys(resolved).length < names.length) {
      let progressed = false
      for (const name of names) {
        if (name in resolved) continue
        const raw = variables[name]
        const refs = extractVariables(raw)
        if (refs.has(name)) throw new Error(`变量自引用：${name}`)
        const missing = [...refs].filter(ref => !(ref in variables))
        if (missing.length > 0) throw new Error(`变量未定义：${missing.join(', ')}`)
        const ready = [...refs].every(ref => ref in resolved)
        if (!ready) continue
        resolved[name] = await this.parse(raw, resolved)
        progressed = true
      }
      rounds += 1
      if (!progressed) {
        if (rounds > names.length) throw new Error('变量循环引用')
        throw new Error('变量存在循环引用，无法解析')
      }
    }
    return resolved
  }
}

/**
 * 提取一个值里引用的变量名（`$var` / `${var}`，不含函数名）。
 * @param raw - 任意值。
 * @returns 引用的变量名集合。
 */
export function extractVariables(raw: unknown): Set<string> {
  const out = new Set<string>()
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      // 先去掉函数名片段 `${fn(...)}`：函数名本身不是变量。
      const withoutFunctions = value.replace(/\$\{[a-zA-Z_]\w*\(([^)]*)\)\}/g, (_m, args: string) => args)
      for (const match of withoutFunctions.matchAll(VARIABLE_TOKEN_ALL_RE)) {
        const name = match[1] ?? match[2]
        if (name) out.add(name)
      }
      return
    }
    if (Array.isArray(value)) { value.forEach(visit); return }
    if (value !== null && typeof value === 'object') {
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) { visit(key); visit(item) }
    }
  }
  visit(raw)
  return out
}

/**
 * 从表达式里读取变量名（供调试/文档使用）。
 * @param value - 字符串值。
 * @returns 匹配到的变量名数组。
 */
export function findallVariables(value: string): string[] {
  return [...value.matchAll(VARIABLE_TOKEN_ALL_RE)].map(match => match[1] ?? match[2] ?? '').filter(Boolean)
}
