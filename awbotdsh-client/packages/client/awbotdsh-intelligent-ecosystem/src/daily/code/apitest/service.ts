/**
 * API/UI 测试服务：把测试用例文件保存在工程目录的 `.awbotdsh/apitest/` 下，
 * 支持列出、读取、保存、删除、模板、运行、查看运行记录。
 * 运行结果（含每步请求/响应/断言明细）保存在插件数据目录的 `apitest-runs.json`，最多保留 50 条。
 */
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { pluginRoot } from '../../../settings.ts'
import { readJsonFile, writeJsonFile } from '../../../shared/json-store.ts'
import type { CodeService } from '../service.ts'
import { parseSuiteText, runSuite, type ApiTestRunnerDeps } from './runner.ts'
import type { ApiTestRunRecord } from './types.ts'

/** 用例存放在工程目录下的相对目录。 */
export const API_TEST_DIR = '.awbotdsh/apitest'
const RUNS_FILE = 'apitest-runs.json'
const MAX_RUNS = 50
const MAX_CASE_BYTES = 1024 * 1024
const CASE_EXTENSIONS = ['.json', '.yaml', '.yml']

export interface ApiTestServiceDeps {
  /** 读取工程目录。 */
  code: Pick<CodeService, 'getProject'>
  /** 执行器依赖（工具、模型网关、shell 等宿主能力）。 */
  runner?: ApiTestRunnerDeps
  /** 运行记录所在目录，默认 pluginRoot()。 */
  dataDir?: string
}

/** 工程下的一个测试用例文件。 */
export interface ApiTestCaseFile {
  /** 相对 `.awbotdsh/apitest/` 的路径（用 `/` 分隔）。 */
  path: string
  name: string
  size: number
  updatedAt: string
}

/** 运行测试用例的输入。 */
export interface ApiTestRunInput {
  /** 用例文件相对路径（相对 `.awbotdsh/apitest/`）；与 text 二选一。 */
  path?: string
  /** 用例文本（JSON 或 YAML）；与 path 二选一。 */
  text?: string
  /** 格式提示：json / yaml / yml；text 且不带格式时自动识别。 */
  format?: string
  /** 覆盖 / 追加的变量。 */
  variables?: Record<string, unknown>
}

interface RunsDb {
  version: 1
  nextId: number
  runs: ApiTestRunRecord[]
}

function emptyRuns(): RunsDb {
  return { version: 1, nextId: 1, runs: [] }
}

function normalizeRuns(raw: unknown): RunsDb {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return emptyRuns()
  const record = raw as Record<string, unknown>
  const runs = Array.isArray(record.runs) ? record.runs.filter((item): item is ApiTestRunRecord => item !== null && typeof item === 'object' && !Array.isArray(item)) : []
  const nextId = typeof record.nextId === 'number' && Number.isFinite(record.nextId) && record.nextId > 0
    ? Math.floor(record.nextId)
    : runs.reduce((max, item) => Math.max(max, item.id || 0), 0) + 1
  return { version: 1, nextId, runs: runs.slice(0, MAX_RUNS) }
}

/**
 * 校验并收窄用例相对路径：只允许 `.awbotdsh/apitest/` 下的 .json / .yaml / .yml，禁止目录穿越。
 * @param input - 用户或模型给的相对路径。
 * @returns 规范化后的相对路径（用 `/` 分隔）。
 * @throws 路径非法时抛出可读错误。
 */
export function normalizeCasePath(input: string): string {
  const raw = input.trim().replace(/\\/g, '/')
  if (raw === '') throw new Error('请填写用例文件路径，例如 demo.json')
  if (raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) throw new Error('用例路径必须是相对路径（相对 .awbotdsh/apitest/）')
  const segments = raw.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || segment.includes('\u0000')) throw new Error('用例路径非法：不能包含 .. 或空段')
  }
  const normalized = segments.join('/')
  if (!CASE_EXTENSIONS.some(ext => normalized.toLowerCase().endsWith(ext))) throw new Error('用例文件扩展名只能是 .json / .yaml / .yml')
  return normalized
}

/** 工程下的用例目录绝对路径。 */
export function apiTestDir(projectPath: string): string {
  return join(projectPath, ...API_TEST_DIR.split('/'))
}

/** 解析用例文件的绝对路径并确认仍在用例目录内。 */
function caseFilePath(projectPath: string, relativePath: string): string {
  const dir = apiTestDir(projectPath)
  const target = join(dir, ...relativePath.split('/'))
  const base = dir.endsWith(sep) ? dir : dir + sep
  if (!target.startsWith(base)) throw new Error('用例路径非法：超出工程测试目录')
  return target
}

/** 默认模板：一个可直接运行的 API 用例，展示变量、提取、断言与工具步骤。 */
export function templateSuiteText(format: 'json' | 'yaml' = 'json'): string {
  const suite = {
    config: {
      name: '示例 API 测试',
      base_url: 'https://httpbin.org',
      headers: { 'User-Agent': 'AWBotDSH-ApiTest/1.0' },
      variables: { expectedStatus: 200 },
      request_timeout: 20,
    },
    teststeps: [
      {
        name: 'GET 回显参数',
        request: {
          method: 'GET',
          url: '/get',
          params: { foo1: 'bar1', ts: '${get_timestamp()}' },
        },
        extract: {
          argsFoo: 'body.args.foo1',
        },
        validate: [
          { check: 'status_code', assert: 'equals', expect: '$expectedStatus', msg: '状态码为 200' },
          { check: 'body.args.foo1', assert: 'equals', expect: 'bar1', msg: '回显参数正确' },
        ],
      },
      {
        name: 'POST JSON 并校验',
        request: {
          method: 'POST',
          url: '/anything',
          headers: { 'Content-Type': 'application/json' },
          body: { hello: '$argsFoo', random: '${gen_random_string(6)}' },
        },
        validate: [
          { check: 'status_code', assert: 'equals', expect: 200 },
          { check: 'body.json.hello', assert: 'equals', expect: 'bar1', msg: 'JSON 请求体被正确接收' },
        ],
      },
    ],
  }
  if (format === 'yaml') {
    const lines: string[] = []
    lines.push('config:')
    for (const [key, value] of Object.entries(suite.config)) {
      lines.push(`  ${key}: ${JSON.stringify(value)}`)
    }
    lines.push('teststeps:')
    for (const step of suite.teststeps) {
      lines.push(`  - name: ${JSON.stringify(step.name)}`)
      lines.push(`    request: ${JSON.stringify(step.request)}`)
      lines.push(`    extract: ${JSON.stringify(step.extract)}`)
      lines.push(`    validate: ${JSON.stringify(step.validate)}`)
    }
    return lines.join('\n') + '\n'
  }
  return JSON.stringify(suite, null, 2) + '\n'
}

export class ApiTestService {
  private readonly code: Pick<CodeService, 'getProject'>
  private readonly runner: ApiTestRunnerDeps
  private readonly dataDir: string
  /** 运行记录读写串行化。 */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(deps: ApiTestServiceDeps) {
    this.code = deps.code
    this.runner = deps.runner ?? {}
    this.dataDir = deps.dataDir ?? pluginRoot()
  }

  private runsFile(): string {
    return join(this.dataDir, RUNS_FILE)
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task)
    this.chain = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * 列出工程下的用例文件。
   * @param projectId - 工程 id。
   * @returns 用例文件列表（按相对路径排序）；目录不存在时返回空数组。
   */
  async list(projectId: number): Promise<ApiTestCaseFile[]> {
    const project = this.code.getProject(projectId)
    const dir = apiTestDir(project.path)
    let entries: string[]
    try {
      entries = await readdir(dir, { recursive: true })
    } catch {
      return []
    }
    const files: ApiTestCaseFile[] = []
    for (const entry of entries) {
      const rel = entry.replace(/\\/g, '/')
      if (!CASE_EXTENSIONS.some(ext => rel.toLowerCase().endsWith(ext))) continue
      try {
        const info = await stat(join(dir, ...rel.split('/')))
        if (!info.isFile()) continue
        files.push({ path: rel, name: rel.split('/').pop() ?? rel, size: info.size, updatedAt: new Date(info.mtimeMs).toISOString() })
      } catch {
        // 文件在扫描期间被删除：忽略该条。
      }
    }
    return files.sort((a, b) => a.path.localeCompare(b.path))
  }

  /**
   * 读取一个用例文件的文本。
   * @param projectId - 工程 id。
   * @param path - 相对 `.awbotdsh/apitest/` 的路径。
   * @returns 用例文本。
   */
  async read(projectId: number, path: string): Promise<{ path: string; text: string }> {
    const project = this.code.getProject(projectId)
    const rel = normalizeCasePath(path)
    const text = await readFile(caseFilePath(project.path, rel), 'utf8')
    return { path: rel, text }
  }

  /**
   * 保存用例文件（先校验能解析）。
   * @param projectId - 工程 id。
   * @param path - 相对 `.awbotdsh/apitest/` 的路径。
   * @param text - 用例文本（JSON 或 YAML）。
   * @returns 保存后的路径与用例名。
   */
  async save(projectId: number, path: string, text: string): Promise<{ path: string; name: string }> {
    const project = this.code.getProject(projectId)
    const rel = normalizeCasePath(path)
    const content = text
    if (Buffer.byteLength(content, 'utf8') > MAX_CASE_BYTES) throw new Error('用例文件超过 1 MiB 上限')
    const suite = parseSuiteText(content, rel)
    const target = caseFilePath(project.path, rel)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content, 'utf8')
    return { path: rel, name: suite.config.name }
  }

  /**
   * 删除一个用例文件。
   * @param projectId - 工程 id。
   * @param path - 相对路径。
   * @returns 是否已删除。
   */
  async remove(projectId: number, path: string): Promise<{ removed: boolean }> {
    const project = this.code.getProject(projectId)
    const rel = normalizeCasePath(path)
    try {
      await unlink(caseFilePath(project.path, rel))
      return { removed: true }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { removed: false }
      throw error
    }
  }

  /**
   * 运行一个用例（文本内联或来自工程文件），并保存运行记录。
   * @param projectId - 工程 id。
   * @param input - 用例来源与变量。
   * @returns 运行记录（含每步明细）。
   */
  async run(projectId: number, input: ApiTestRunInput): Promise<ApiTestRunRecord> {
    const project = this.code.getProject(projectId)
    const text = typeof input.text === 'string' && input.text.trim() !== ''
      ? input.text
      : await readFile(caseFilePath(project.path, normalizeCasePath(input.path ?? '')), 'utf8')
    const source: 'inline' | 'file' = typeof input.text === 'string' && input.text.trim() !== '' ? 'inline' : 'file'
    const hint = input.format ?? (source === 'file' ? input.path ?? '' : '')
    const suite = parseSuiteText(text, hint)
    const startedAt = new Date().toISOString()
    const { summary } = await runSuite(suite, { ...this.runner, cwd: project.path, baseDir: source === 'file' ? dirname(caseFilePath(project.path, normalizeCasePath(input.path ?? ''))) : apiTestDir(project.path) }, {
      variables: input.variables ?? {},
    })
    const endedAt = new Date().toISOString()
    return await this.serial(async () => {
      const db = normalizeRuns(await readJsonFile(this.runsFile()))
      const record: ApiTestRunRecord = {
        id: db.nextId,
        projectId,
        name: suite.config.name,
        success: summary.success,
        startedAt,
        endedAt,
        elapsed_ms: summary.elapsed_ms,
        source,
        ...(source === 'file' && input.path ? { file: normalizeCasePath(input.path) } : {}),
        summary,
      }
      db.nextId += 1
      db.runs.unshift(record)
      if (db.runs.length > MAX_RUNS) db.runs.length = MAX_RUNS
      await writeJsonFile(this.runsFile(), db)
      return record
    })
  }

  /**
   * 列出运行记录（按时间倒序，含明细）。
   * @param projectId - 可选：只返回该工程的记录。
   * @returns 运行记录数组。
   */
  async runs(projectId?: number): Promise<ApiTestRunRecord[]> {
    return await this.serial(async () => {
      const db = normalizeRuns(await readJsonFile(this.runsFile()))
      return projectId ? db.runs.filter(item => item.projectId === projectId) : db.runs
    })
  }

  /**
   * 读取一条运行记录。
   * @param id - 运行记录 id。
   * @returns 运行记录。
   * @throws 记录不存在时抛出可读错误。
   */
  async runDetail(id: number): Promise<ApiTestRunRecord> {
    const db = normalizeRuns(await readJsonFile(this.runsFile()))
    const found = db.runs.find(item => item.id === id)
    if (!found) throw new Error(`运行记录不存在：${id}`)
    return found
  }

  /** 清空运行记录（可只清某个工程）。 */
  async clearRuns(projectId?: number): Promise<{ cleared: number }> {
    return await this.serial(async () => {
      const db = normalizeRuns(await readJsonFile(this.runsFile()))
      const before = db.runs.length
      db.runs = projectId ? db.runs.filter(item => item.projectId !== projectId) : []
      await writeJsonFile(this.runsFile(), db)
      return { cleared: before - db.runs.length }
    })
  }

  /** 默认模板文本。 */
  template(format: 'json' | 'yaml' = 'json'): { format: string; text: string } {
    return { format, text: templateSuiteText(format) }
  }
}

/** 把运行记录和用例目录的相对路径展示在进度提示里。 */
export function displayPath(projectPath: string, file: string): string {
  const rel = relative(projectPath, file).split(sep).join('/')
  return rel === '' ? file : rel
}
