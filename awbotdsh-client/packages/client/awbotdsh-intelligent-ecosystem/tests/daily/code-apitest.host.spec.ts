/**
 * API/UI 测试框架（熔炼自 HttpRunner v5）：
 * - 本地起一个回显 HTTP 服务器，走真实请求验证请求构建、变量插值、内置函数、提取、断言；
 * - 覆盖 request / function / shell / tool / testcase 五类步骤；
 * - 覆盖用例保存 / 读取 / 列表 / 模板与运行记录；
 * - 工具与模型网关作为宿主服务注入：tool 步骤与 tool()/llm() 服务函数可调用 AWBotDSH 的服务。
 */
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTree } from '../helpers/cleanup.host.ts'
import { compareValues } from '../../src/daily/code/apitest/assertions.ts'
import { searchExpression, tokenizeExpression } from '../../src/daily/code/apitest/expression.ts'
import { buildUrl } from '../../src/daily/code/apitest/http.ts'
import { builtinFunctions, TemplateParser, extractVariables } from '../../src/daily/code/apitest/parser.ts'
import { parseSuiteText, runSuite } from '../../src/daily/code/apitest/runner.ts'
import { API_TEST_DIR, ApiTestService, apiTestDir, normalizeCasePath, templateSuiteText } from '../../src/daily/code/apitest/service.ts'
import { CodeService } from '../../src/daily/code/service.ts'
import { CodeStore } from '../../src/daily/code/store.ts'
import { codeTools } from '../../src/daily/code/tools.ts'

let server: Server
let origin = ''

/** 本地回显服务器：/get 回显查询串，/post 回显 JSON 或表单体，/headers 回显请求头，/status/<code> 返回指定状态码。 */
function createEchoServer(): Server {
  return createServer((req: IncomingMessage, res) => {
    void handleEchoRequest(req, res)
  })
}

async function handleEchoRequest(req: IncomingMessage, res: import('node:http').ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  const raw = Buffer.concat(chunks).toString('utf8')
  let body: unknown = raw
  if (raw.trim() !== '') {
    try {
      body = JSON.parse(raw) as unknown
    } catch {
      body = raw
    }
  }
  const reply = (status: number, payload: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'x-echo': 'yes' })
    res.end(JSON.stringify(payload))
  }
  if (url.pathname.startsWith('/status/')) {
    const code = Number(url.pathname.slice('/status/'.length)) || 404
    reply(code, { code })
    return
  }
  if (url.pathname === '/headers') {
    reply(200, { headers: req.headers })
    return
  }
  if (url.pathname === '/redirect') {
    res.writeHead(302, { location: '/get?from=redirect' })
    res.end()
    return
  }
  if (url.pathname === '/post') {
    const contentType = req.headers['content-type'] ?? ''
    reply(200, {
      json: contentType.includes('application/json') ? body : {},
      form: contentType.includes('application/x-www-form-urlencoded')
        ? Object.fromEntries(new URLSearchParams(String(body)))
        : {},
      raw,
      contentType,
    })
    return
  }
  reply(200, {
    method: req.method,
    path: url.pathname,
    args: Object.fromEntries(url.searchParams),
    headers: req.headers,
    body,
  })
}

beforeAll(async () => {
  server = createEchoServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { resolve() })
  })
  const address = server.address()
  origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
})

describe('表达式求值与断言比较器', () => {
  it('tokenizes and resolves dotted, quoted, indexed and projected paths', () => {
    expect(tokenizeExpression('body.args.foo1')).toEqual(['body', 'args', 'foo1'])
    expect(tokenizeExpression('headers."Content-Type"')).toEqual(['headers', 'Content-Type'])
    expect(tokenizeExpression('body.items[0].id')).toEqual(['body', 'items', 0, 'id'])
    expect(tokenizeExpression('')).toBeNull()
    const source = {
      status_code: 200,
      headers: { 'Content-Type': 'application/json' },
      body: { args: { foo1: 'bar1' }, items: [{ id: 7 }, { id: 8 }] },
    }
    expect(searchExpression('status_code', source)).toEqual({ value: 200, resolved: true })
    expect(searchExpression('headers.Content-Type', source)).toEqual({ value: 'application/json', resolved: true })
    expect(searchExpression('headers."content-type"', source)).toEqual({ value: 'application/json', resolved: true })
    expect(searchExpression('body.items[1].id', source)).toEqual({ value: 8, resolved: true })
    expect(searchExpression('body.items.id', source)).toEqual({ value: [7, 8], resolved: true })
    expect(searchExpression('body.missing.deep', source)).toEqual({ value: undefined, resolved: true })
  })

  it('implements the HttpRunner comparator names', () => {
    expect(compareValues('equals', 1, 1)).toBe(true)
    expect(compareValues('eq', '1', 1)).toBe(false)
    expect(compareValues('str_eq', 1, '1')).toBe(true)
    expect(compareValues('not_equal', 1, 2)).toBe(true)
    expect(compareValues('less_than', 1, 2)).toBe(true)
    expect(compareValues('less_or_equals', 2, 2)).toBe(true)
    expect(compareValues('greater_than', 3, 2)).toBe(true)
    expect(compareValues('greater_or_equals', 2, 2)).toBe(true)
    expect(compareValues('length_equals', [1, 2, 3], 3)).toBe(true)
    expect(compareValues('len_gt', [1, 2, 3], 2)).toBe(true)
    expect(compareValues('len_ge', [1, 2, 3], 3)).toBe(true)
    expect(compareValues('len_lt', [1, 2, 3], 4)).toBe(true)
    expect(compareValues('len_le', [1, 2, 3], 3)).toBe(true)
    expect(compareValues('contains', [1, 2], 2)).toBe(true)
    expect(compareValues('contains', 'abcdef', 'cd')).toBe(true)
    expect(compareValues('contained_by', 'a', 'abc')).toBe(true)
    expect(compareValues('type_match', 1, 2)).toBe(true)
    expect(compareValues('type_match', 1, '1')).toBe(false)
    expect(compareValues('regex_match', 'abcdef', 'a\\w+d')).toBe(true)
    expect(compareValues('startswith', 'abcdef', 'abc')).toBe(true)
    expect(compareValues('endswith', 'abcdef', 'def')).toBe(true)
    expect(compareValues('equal_fold', 'AbC', 'aBc')).toBe(true)
    expect(() => compareValues('unknown_assert', 1, 1)).toThrow(/不支持的断言方法/)
  })
})

describe('URL 构建与模板解析', () => {
  it('joins base_url with relative urls, keeps existing queries and appends params', () => {
    expect(buildUrl('https://example.com/api', '/users', { page: 1, q: 'a b' })).toBe('https://example.com/api/users?page=1&q=a+b')
    expect(buildUrl('https://example.com', 'https://other.test/x?a=1', { b: 2 })).toBe('https://other.test/x?a=1&b=2')
    expect(buildUrl(undefined, 'https://example.com/abs', {})).toBe('https://example.com/abs')
    expect(() => buildUrl(undefined, '/abs', {})).toThrow(/base_url 为空/)
  })

  it('escapes $$, interpolates $var/${var} and keeps raw types for whole-string variables', async () => {
    const parser = new TemplateParser({ add: args => Number(args[0]) + Number(args[1]) })
    const variables = { name: 'demo', count: 3 }
    expect(await parser.parseString('hello $name', variables)).toBe('hello demo')
    expect(await parser.parseString('$$name', variables)).toBe('$name')
    expect(await parser.parseString('$count', variables)).toBe(3)
    expect(await parser.parseString('n=${add(1, 2)}', variables)).toBe('n=3')
    expect(await parser.parseString('${add(2, 3)}', variables)).toBe(5)
    await expect(parser.parseString('$missing', variables)).rejects.toThrow(/变量不存在：missing/)
  })

  it('resolves variables by reference order, rejects self/circular references', async () => {
    const parser = new TemplateParser({})
    expect(await parser.parseVariables({ b: '$a-$c', a: 'A', c: '$d', d: 1 })).toEqual({ b: 'A-1', a: 'A', c: 1, d: 1 })
    await expect(parser.parseVariables({ a: '$a' })).rejects.toThrow(/变量自引用/)
    await expect(parser.parseVariables({ a: '$b', b: '$a' })).rejects.toThrow(/循环引用/)
    expect(extractVariables({ x: 'hello $name ${fn($count, 1)}', y: ['$z'] })).toEqual(new Set(['name', 'count', 'z']))
  })

  it('exposes the HttpRunner builtin functions', async () => {
    const table = builtinFunctions(async () => undefined)
    expect(typeof table.get_timestamp).toBe('function')
    const stringValue = await table.gen_random_string!([8])
    expect(String(stringValue)).toHaveLength(8)
    expect(await table.md5!(['abc'])).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(await table.max!([2, 9])).toBe(9)
    expect(await table.split_by_comma!(['a, b,c'])).toEqual(['a', 'b', 'c'])
  })
})

describe('用例执行：请求 / 函数 / 工具 / 命令 / 嵌套', () => {
  it('runs request steps with interpolation, extract, validate and reports each step', async () => {
    const suite = parseSuiteText(JSON.stringify({
      config: {
        name: '回显测试',
        base_url: origin,
        headers: { 'User-Agent': 'AWBotDSH-ApiTest' },
        variables: { expected: 200, word: 'hello' },
      },
      teststeps: [
        {
          name: 'GET 参数与提取',
          request: { method: 'GET', url: '/get', params: { foo1: '$word', ts: '${get_timestamp()}' } },
          extract: { echo: 'body.args.foo1' },
          validate: [
            { check: 'status_code', assert: 'equals', expect: '$expected', msg: '状态码 200' },
            { check: 'body.args.foo1', assert: 'equals', expect: 'hello' },
            { check: 'headers."content-type"', assert: 'startswith', expect: 'application/json' },
          ],
        },
        {
          name: 'POST JSON',
          request: { method: 'POST', url: '/post', body: { echo: '$echo', num: '${max(3, 4)}' } },
          validate: [
            { check: 'body.json.echo', assert: 'equals', expect: 'hello' },
            { check: 'body.json.num', assert: 'equals', expect: 4 },
          ],
        },
        {
          name: 'POST 表单',
          request: {
            method: 'POST',
            url: '/post',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: { a: '1', b: '$echo' },
          },
          validate: [
            { check: 'body.form.a', assert: 'equals', expect: '1' },
            { check: 'body.form.b', assert: 'equals', expect: 'hello' },
          ],
        },
        {
          name: '跟随重定向',
          request: { method: 'GET', url: '/redirect' },
          validate: [{ check: 'body.args.from', assert: 'equals', expect: 'redirect' }],
        },
      ],
    }))
    const { summary } = await runSuite(suite, {}, { variables: {} })
    expect(summary.success).toBe(true)
    expect(summary.name).toBe('回显测试')
    expect(summary.total).toBe(4)
    expect(summary.passed).toBe(4)
    expect(summary.errors).toBe(0)
    expect(summary.details[0]?.response?.status_code).toBe(200)
    expect(summary.details[0]?.validators?.every(item => item.check_result)).toBe(true)
    expect(summary.details[0]?.request?.url).toContain('foo1=hello')
    expect(summary.details[0]?.request?.headers['User-Agent']).toBe('AWBotDSH-ApiTest')
    expect(summary.details[1]?.request?.body).toEqual({ echo: 'hello', num: 4 })
    expect(summary.details[0]?.export_vars).toEqual({ echo: 'hello' })
    // 重定向后最终响应是 /get
    expect(summary.details[3]?.response?.body).toMatchObject({ path: '/get' })
  })

  it('marks a step failed when an assertion fails and reports the actual value', async () => {
    const suite = parseSuiteText(JSON.stringify({
      config: { name: '断言失败', base_url: origin },
      teststeps: [
        {
          name: '断言状态码',
          request: { method: 'GET', url: '/get' },
          validate: [{ check: 'status_code', assert: 'greater_than', expect: 500, msg: '故意失败' }],
        },
        {
          name: '后续步骤仍执行',
          request: { method: 'GET', url: '/status/404' },
          validate: [{ check: 'status_code', assert: 'equals', expect: 404 }],
        },
      ],
    }))
    const { summary } = await runSuite(suite)
    expect(summary.success).toBe(false)
    expect(summary.total).toBe(2)
    expect(summary.passed).toBe(1)
    expect(summary.errors).toBe(1)
    expect(summary.details[0]?.success).toBe(false)
    expect(summary.details[0]?.error).toContain('断言失败')
    expect(summary.details[0]?.validators?.[0]).toMatchObject({ check: 'status_code', comparator: 'greater_than', expect_value: 500, actual_value: 200, check_result: false })
    expect(summary.details[1]?.success).toBe(true)
  })

  it('supports function, tool and shell steps plus service functions calling AWBotDSH services', async () => {
    const toolCalls: Array<{ name: string; args: Record<string, unknown> }> = []
    const llmCalls: string[] = []
    const shellCalls: string[] = []
    const suite = parseSuiteText(JSON.stringify({
      config: { name: '服务调用', base_url: origin, variables: { n: 6 } },
      teststeps: [
        { name: '内置函数', function: 'gen_random_string($n)', extract: { rand: 'body' } },
        {
          name: '调用宿主工具（Chromium 浏览器）',
          tool: { name: 'awbotdsh_browser_read', args: { mode: 'text', selector: 'body' } },
          validate: [{ check: 'body.text', assert: 'contains', expect: '浏览器' }],
        },
        {
          name: '浏览器服务函数',
          request: { method: 'GET', url: '/get' },
          validate: [{ check: 'status_code', assert: 'equals', expect: 200 }],
        },
        { name: '模型网关函数', function: "llm('请回复 OK')" },
        { name: 'shell 步骤', shell: 'echo hello-shell' },
        {
          name: '带服务函数的请求',
          request: { method: 'GET', url: '/get', params: { answer: "${llm('ping')}" } },
          validate: [{ check: 'body.args.answer', assert: 'equals', expect: 'pong' }],
        },
      ],
    }))
    const result = await runSuite(suite, {
      callTool: async (name, args) => {
        toolCalls.push({ name, args })
        return { text: '浏览器页面文本' }
      },
      complete: async (input) => {
        llmCalls.push(input.user)
        return input.user.includes('ping') ? 'pong' : 'OK'
      },
      runShell: async (command) => {
        shellCalls.push(command)
        return { exitCode: 0, output: 'hello-shell\n' }
      },
    })
    expect(result.summary.success).toBe(true)
    expect(result.summary.total).toBe(6)
    expect(toolCalls).toEqual([{ name: 'awbotdsh_browser_read', args: { mode: 'text', selector: 'body' } }])
    expect(llmCalls).toEqual(['请回复 OK', 'ping'])
    expect(shellCalls).toEqual(['echo hello-shell'])
    expect(result.summary.details[0]?.function_result).toMatch(/^[a-zA-Z0-9]{6}$/)
    expect(result.summary.details[1]?.tool).toEqual({ name: 'awbotdsh_browser_read', result: { text: '浏览器页面文本' } })
    expect(result.summary.details[4]?.shell).toMatchObject({ command: 'echo hello-shell', exitCode: 0 })
    expect(result.summary.details[5]?.request?.url).toContain('answer=pong')
  })

  it('fails a step with an actionable error when a host capability is not wired', async () => {
    const suite = parseSuiteText(JSON.stringify({
      config: { name: '缺失能力', base_url: origin },
      teststeps: [
        { name: 'missing tool', tool: { name: 'awbotdsh_browser_read', args: { mode: 'text' } } },
        { name: 'missing shell', shell: 'echo x' },
        { name: 'missing service function', function: "llm('hi')" },
      ],
    }))
    const { summary } = await runSuite(suite)
    expect(summary.success).toBe(false)
    expect(summary.details[0]?.error).toContain('宿主工具调用器未接入')
    expect(summary.details[1]?.error).toContain('宿主 shell 执行器未接入')
    expect(summary.details[2]?.error).toContain('函数不存在：llm')
  })

  it('runs a referenced testcase step and merges its exported variables', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'apitest-ref-'))
    try {
      await writeFile(join(dir, 'child.json'), JSON.stringify({
        config: { name: '子用例', base_url: origin, variables: { token: 'child-token' } },
        teststeps: [
          { name: '子步骤', request: { method: 'GET', url: '/get', params: { token: '$token' } }, validate: [{ check: 'body.args.token', assert: 'equals', expect: 'child-token' }] },
        ],
      }), 'utf8')
      const suite = parseSuiteText(JSON.stringify({
        config: { name: '父用例', base_url: origin },
        teststeps: [
          { name: '运行子用例', testcase: 'child.json' },
          { name: '使用子用例变量', request: { method: 'GET', url: '/get', params: { t: '$token' } }, validate: [{ check: 'body.args.t', assert: 'equals', expect: 'child-token' }] },
        ],
      }))
      const { summary } = await runSuite(suite, {}, { baseDir: dir })
      expect(summary.success).toBe(true)
      expect(summary.total).toBe(2)
      expect(summary.variables.token).toBe('child-token')
    } finally {
      await removeTree(dir)
    }
  })

  it('parses YAML suites the same way as JSON', () => {
    const yaml = [
      'config:',
      '  name: YAML 用例',
      '  base_url: https://example.test',
      'teststeps:',
      '  - name: 获取',
      '    request:',
      '      method: GET',
      '      url: /items',
      '      params:',
      '        page: 2',
      '    validate:',
      '      - check: status_code',
      '        assert: equals',
      '        expect: 200',
    ].join('\n')
    const suite = parseSuiteText(yaml, 'demo.yaml')
    expect(suite.config.name).toBe('YAML 用例')
    expect(suite.teststeps[0]?.request?.params).toEqual({ page: 2 })
  })
})

describe('ApiTestService：用例文件管理与运行记录', () => {
  let dir = ''
  let projectPath = ''
  let previousHome: string | undefined
  let service: ApiTestService
  let code: CodeService

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'daily-apitest-'))
    previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = dir
    projectPath = join(dir, 'shop')
    await mkdir(projectPath, { recursive: true })
    await mkdir(apiTestDir(projectPath), { recursive: true })
    code = new CodeService({ store: new CodeStore(join(dir, 'code.json'), join(dir, 'logs')) })
    await code.init()
    service = new ApiTestService({ code, dataDir: dir })
  })

  afterEach(async () => {
    code.dispose()
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    await removeTree(dir)
  })

  it('normalizes case paths and rejects traversal or unsupported extensions', () => {
    expect(normalizeCasePath('demo.json')).toBe('demo.json')
    expect(normalizeCasePath('nested\\api.yaml')).toBe('nested/api.yaml')
    expect(() => normalizeCasePath('../escape.json')).toThrow(/路径非法/)
    expect(() => normalizeCasePath('/abs.json')).toThrow(/相对路径/)
    expect(() => normalizeCasePath('demo.txt')).toThrow(/扩展名/)
    expect(() => normalizeCasePath('')).toThrow(/请填写用例文件路径/)
  })

  it('saves, lists, reads and removes a case file and validates it before saving', async () => {
    const project = await code.openProject({ path: projectPath })
    const template = templateSuiteText('json')
    expect(template).toContain('"teststeps"')
    expect(templateSuiteText('yaml')).toContain('teststeps:')
    await expect(service.save(project.id, 'bad.json', '{ not json')).rejects.toThrow(/JSON 解析失败/)
    const saved = await service.save(project.id, 'demo.json', template)
    expect(saved).toEqual({ path: 'demo.json', name: '示例 API 测试' })
    const listed = await service.list(project.id)
    expect(listed.map(item => item.path)).toEqual(['demo.json'])
    expect(listed[0]?.name).toBe('demo.json')
    const read = await service.read(project.id, 'demo.json')
    expect(read.text).toBe(template)
    expect(await service.remove(project.id, 'demo.json')).toEqual({ removed: true })
    expect(await service.remove(project.id, 'demo.json')).toEqual({ removed: false })
    expect(await service.list(project.id)).toEqual([])
    expect(API_TEST_DIR).toBe('.awbotdsh/apitest')
  })

  it('runs a saved case against the local server and stores a run record with details', async () => {
    const project = await code.openProject({ path: projectPath })
    const text = JSON.stringify({
      config: { name: '本地回显', base_url: origin },
      teststeps: [
        { name: 'GET', request: { method: 'GET', url: '/get', params: { a: '$value' } }, validate: [{ check: 'body.args.a', assert: 'equals', expect: 'v1' }] },
      ],
    })
    await service.save(project.id, 'local.json', text)
    const record = await service.run(project.id, { path: 'local.json', variables: { value: 'v1' } })
    expect(record.name).toBe('本地回显')
    expect(record.success).toBe(true)
    expect(record.source).toBe('file')
    expect(record.file).toBe('local.json')
    expect(record.summary.details[0]?.response?.status_code).toBe(200)
    expect(record.summary.details[0]?.validators?.[0]?.check_result).toBe(true)
    const runs = await service.runs(project.id)
    expect(runs).toHaveLength(1)
    expect((await service.runDetail(record.id)).name).toBe('本地回显')
    // 内联文本运行也可用，并排在新记录前面。
    const inline = await service.run(project.id, {
      text: JSON.stringify({
        config: { name: '内联用例', base_url: origin },
        teststeps: [{ name: 'GET', request: { method: 'GET', url: '/get' }, validate: [{ check: 'status_code', assert: 'equals', expect: 200 }] }],
      }),
    })
    expect(inline.source).toBe('inline')
    expect((await service.runs(project.id)).map(item => item.id)).toEqual([inline.id, record.id])
    expect(await service.clearRuns(project.id)).toEqual({ cleared: 2 })
    expect(await service.runs()).toEqual([])
  })

  it('forwards host tool and model gateway into service runs', async () => {
    const project = await code.openProject({ path: projectPath })
    const callTool = vi.fn(async () => ({ ok: true, text: 'chromium' }))
    const complete = vi.fn(async () => 'gateway-reply')
    const wired = new ApiTestService({ code, dataDir: dir, runner: { callTool, complete } })
    const text = JSON.stringify({
      config: { name: '服务注入', base_url: origin },
      teststeps: [
        { name: 'tool', tool: { name: 'awbotdsh_browser_capabilities', args: {} } },
        { name: 'llm', request: { method: 'GET', url: '/get', params: { q: "${llm('hi')}" } }, validate: [{ check: 'body.args.q', assert: 'equals', expect: 'gateway-reply' }] },
      ],
    })
    await wired.save(project.id, 'wired.json', text)
    const record = await wired.run(project.id, { path: 'wired.json' })
    expect(record.success).toBe(true)
    expect(callTool).toHaveBeenCalledWith('awbotdsh_browser_capabilities', {}, undefined)
    expect(complete).toHaveBeenCalledTimes(1)
  })
})

describe('daily_code_apitest tool', () => {
  const exec = { signal: new AbortController().signal } as never

  it('exposes the tool with the documented actions and parameters, deferred', () => {
    const tool = codeTools({} as never).find(item => item.name === 'daily_code_apitest')
    expect(tool).toBeDefined()
    expect(tool?.deferLoading).toBe(true)
    const properties = (tool?.parameters as { properties?: Record<string, unknown> }).properties ?? {}
    expect(Object.keys(properties).sort()).toEqual(['action', 'format', 'path', 'projectId', 'runId', 'text', 'variables'])
    const required = (tool?.parameters as { required?: string[] }).required ?? []
    expect(required.sort()).toEqual(['action', 'projectId'])
    const actionSchema = properties.action as { enum?: string[] } | undefined
    expect(actionSchema?.enum).toEqual(['list', 'read', 'save', 'run', 'runs', 'run-detail', 'clear-runs', 'template', 'remove'])
  })

  it('runs list / save / read / runs / run-detail / template / remove against a real CodeService', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'daily-apitest-tool-'))
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = dir
    const projectPath = join(dir, 'project')
    await mkdir(projectPath, { recursive: true })
    const service = new CodeService({ store: new CodeStore(join(dir, 'code.json'), join(dir, 'logs')) })
    await service.init()
    try {
      const project = await service.openProject({ path: projectPath })
      const tool = codeTools(service).find(item => item.name === 'daily_code_apitest')
      const template = await tool?.execute({ action: 'template', projectId: project.id }, exec) as { format: string; text: string }
      expect(template.format).toBe('json')
      expect(template.text).toContain('teststeps')
      const suite = JSON.stringify({
        config: { name: '工具用例', base_url: origin },
        teststeps: [{ name: 'GET', request: { method: 'GET', url: '/get' }, validate: [{ check: 'status_code', assert: 'equals', expect: 200 }] }],
      })
      const saved = await tool?.execute({ action: 'save', projectId: project.id, path: 'tool-demo.json', text: suite }, exec) as { path: string; name: string }
      expect(saved).toEqual({ path: 'tool-demo.json', name: '工具用例' })
      const listed = await tool?.execute({ action: 'list', projectId: project.id }, exec) as Array<{ path: string }>
      expect(listed.map(item => item.path)).toEqual(['tool-demo.json'])
      const read = await tool?.execute({ action: 'read', projectId: project.id, path: 'tool-demo.json' }, exec) as { text: string }
      expect(read.text).toBe(suite)
      const run = await tool?.execute({ action: 'run', projectId: project.id, path: 'tool-demo.json' }, exec) as { success: boolean; summary: { details: Array<{ success: boolean }> } }
      expect(run.success).toBe(true)
      expect(run.summary.details[0]?.success).toBe(true)
      const runs = await tool?.execute({ action: 'runs', projectId: project.id }, exec) as Array<{ id: number }>
      expect(runs).toHaveLength(1)
      const detail = await tool?.execute({ action: 'run-detail', projectId: project.id, runId: runs[0]!.id }, exec) as { id: number; summary: { success: boolean } }
      expect(detail.id).toBe(runs[0]!.id)
      expect(detail.summary.success).toBe(true)
      expect(await tool?.execute({ action: 'remove', projectId: project.id, path: 'tool-demo.json' }, exec)).toEqual({ removed: true })
      expect(await tool?.execute({ action: 'clear-runs', projectId: project.id }, exec)).toEqual({ cleared: 1 })
      // 缺少 projectId 或 run 的 path/text 时给出可行动错误。
      await expect(tool?.execute({ action: 'list' }, exec)).rejects.toThrow(/projectId/)
      await expect(tool?.execute({ action: 'run', projectId: project.id }, exec)).rejects.toThrow(/path 或 text/)
    } finally {
      service.dispose()
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      await removeTree(dir)
    }
  })
})
